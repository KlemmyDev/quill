//! The serial side of MeshChats: talking to a MeshCore companion radio.
//!
//! The radio runs MeshCore's USB companion firmware and speaks the companion
//! protocol (the one the phone apps use) at 115200 baud. Frames from Quill
//! start with `<`, frames from the radio with `>`; each is followed by a
//! 2-byte little-endian length and the payload. Payload layouts follow
//! `examples/companion_radio/MyMesh.cpp` in meshcore-dev/MeshCore.
//!
//! A thread owns the port. [`Bridge`] handles the protocol itself (hello,
//! fetching queued messages) and hands direct messages to the async side in
//! `service.rs`, which sends replies back through an outbox.

use std::{
    io::{self, Read, Write},
    path::PathBuf,
    sync::mpsc::{Receiver, Sender},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// The companion firmware's serial speed.
pub const BAUD: u32 = 115_200;
/// Longest text the firmware carries in one DM (`MAX_TEXT_LEN` = 10 × 16 bytes).
pub const MAX_TEXT: usize = 160;
/// The radio's frames are at most 176 bytes; anything far bigger is line noise.
const MAX_FRAME: usize = 512;
/// Protocol version Quill asks for. Version 3 message frames carry the SNR.
const APP_VERSION: u8 = 3;
/// Name the radio logs for this client.
const APP_NAME: &str = "Quill";
/// Wait between attempts to open the serial port.
const REOPEN_EVERY: Duration = Duration::from_secs(5);
/// Say hello again if the radio hasn't answered, e.g. because opening the
/// port reset the board and it was still booting.
const HELLO_AGAIN: Duration = Duration::from_secs(3);

const CMD_APP_START: u8 = 1;
const CMD_SEND_TXT_MSG: u8 = 2;
const CMD_SET_DEVICE_TIME: u8 = 6;
const CMD_SYNC_NEXT_MESSAGE: u8 = 10;
const CMD_DEVICE_QUERY: u8 = 22;

const RESP_OK: u8 = 0;
const RESP_ERR: u8 = 1;
const RESP_SELF_INFO: u8 = 5;
const RESP_SENT: u8 = 6;
const RESP_CONTACT_MSG: u8 = 7;
const RESP_CHANNEL_MSG: u8 = 8;
const RESP_NO_MORE_MESSAGES: u8 = 10;
const RESP_DEVICE_INFO: u8 = 13;
const RESP_CONTACT_MSG_V3: u8 = 16;
const RESP_CHANNEL_MSG_V3: u8 = 17;
const PUSH_SEND_CONFIRMED: u8 = 0x82;
const PUSH_MSG_WAITING: u8 = 0x83;

const TXT_TYPE_PLAIN: u8 = 0;
/// Plain text with a 4-byte sender prefix in front (room server posts).
const TXT_TYPE_SIGNED_PLAIN: u8 = 2;

/// The first 6 bytes of a public key: how the companion protocol names a contact.
pub type KeyPrefix = [u8; 6];

// ---------- Framing ----------

/// Wraps a payload for the radio: `<`, length (little-endian), payload.
pub fn frame(payload: &[u8]) -> Vec<u8> {
    let len = payload.len() as u16;
    let mut out = Vec::with_capacity(payload.len() + 3);
    out.push(b'<');
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(payload);
    out
}

/// Pulls frames out of the byte stream from the radio. Bytes outside a frame
/// (boot messages, noise) are skipped until the next `>`.
#[derive(Default)]
pub struct FrameReader {
    state: Rx,
    len: usize,
    buf: Vec<u8>,
}

#[derive(Default, Clone, Copy)]
enum Rx {
    #[default]
    Idle,
    Len1,
    Len2,
    Body,
}

impl FrameReader {
    /// Feed one byte; returns a payload when it completes a frame.
    pub fn push(&mut self, byte: u8) -> Option<Vec<u8>> {
        match self.state {
            Rx::Idle => {
                if byte == b'>' {
                    self.state = Rx::Len1;
                }
            }
            Rx::Len1 => {
                self.len = byte as usize;
                self.state = Rx::Len2;
            }
            Rx::Len2 => {
                self.len |= (byte as usize) << 8;
                self.buf.clear();
                self.state = if self.len == 0 || self.len > MAX_FRAME { Rx::Idle } else { Rx::Body };
            }
            Rx::Body => {
                self.buf.push(byte);
                if self.buf.len() == self.len {
                    self.state = Rx::Idle;
                    return Some(std::mem::take(&mut self.buf));
                }
            }
        }
        None
    }
}

// ---------- Commands to the radio ----------

#[derive(Debug, Clone, PartialEq)]
pub enum Cmd {
    /// Says which protocol version Quill speaks; answered with `DeviceInfo`.
    DeviceQuery,
    /// Starts the session; answered with `SelfInfo`.
    AppStart,
    /// Sets the radio's clock (Unix seconds). The radio refuses to go backwards.
    SetTime(u32),
    /// Asks for the next queued message; answered with a message or `NoMoreMessages`.
    SyncNext,
    /// A plain-text DM to a contact the radio already knows. `id` is Quill's
    /// own, to match the radio's reply; a retry keeps the timestamp and counts
    /// `attempt` up, so the other radio can drop a copy it already has.
    SendText { id: u64, to: KeyPrefix, timestamp: u32, attempt: u8, text: String },
}

impl Cmd {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Cmd::DeviceQuery => vec![CMD_DEVICE_QUERY, APP_VERSION],
            Cmd::AppStart => {
                // code, 7 reserved bytes, then the app's name.
                let mut out = vec![CMD_APP_START, 0, 0, 0, 0, 0, 0, 0];
                out.extend_from_slice(APP_NAME.as_bytes());
                out
            }
            Cmd::SetTime(secs) => {
                let mut out = vec![CMD_SET_DEVICE_TIME];
                out.extend_from_slice(&secs.to_le_bytes());
                out
            }
            Cmd::SyncNext => vec![CMD_SYNC_NEXT_MESSAGE],
            Cmd::SendText { to, timestamp, attempt, text, .. } => {
                // code, text type, attempt, timestamp, recipient prefix, text.
                let mut out = vec![CMD_SEND_TXT_MSG, TXT_TYPE_PLAIN, *attempt];
                out.extend_from_slice(&timestamp.to_le_bytes());
                out.extend_from_slice(to);
                out.extend_from_slice(clip(text, MAX_TEXT).as_bytes());
                out
            }
        }
    }
}

// ---------- Events from the radio ----------

/// A direct message from a contact.
#[derive(Debug, Clone, PartialEq)]
pub struct Dm {
    pub from: KeyPrefix,
    /// Hops it took when flooded; `None` when it came by a direct route.
    pub hops: Option<u8>,
    pub txt_type: u8,
    /// The sender's clock, Unix seconds.
    pub timestamp: u32,
    pub text: String,
    /// Signal-to-noise ratio in dB (protocol version 3 and up).
    pub snr: Option<f32>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Ok,
    Err(u8),
    SelfInfo { public_key: [u8; 32], name: String },
    DeviceInfo { firmware: u8 },
    /// A DM left the radio. `ack` is the code a later `SendConfirmed` carries.
    Sent { flood: bool, ack: u32, timeout_ms: u32 },
    Dm(Dm),
    ChannelMsg,
    NoMoreMessages,
    MsgWaiting,
    SendConfirmed { ack: u32, round_trip_ms: u32 },
    /// A frame Quill doesn't use (or one too short to read), by its code.
    Other(u8),
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn prefix_at(b: &[u8], at: usize) -> Option<KeyPrefix> {
    b.get(at..at + 6).map(|s| {
        let mut p = [0u8; 6];
        p.copy_from_slice(s);
        p
    })
}

impl Event {
    pub fn parse(f: &[u8]) -> Event {
        let Some(&code) = f.first() else { return Event::Other(0) };
        let parsed = match code {
            RESP_OK => Some(Event::Ok),
            RESP_ERR => Some(Event::Err(f.get(1).copied().unwrap_or(0))),
            RESP_SELF_INFO => f.get(4..36).map(|k| {
                let mut public_key = [0u8; 32];
                public_key.copy_from_slice(k);
                let name = f.get(58..).map(|n| String::from_utf8_lossy(n).trim_end_matches('\0').to_string()).unwrap_or_default();
                Event::SelfInfo { public_key, name }
            }),
            RESP_DEVICE_INFO => f.get(1).map(|&firmware| Event::DeviceInfo { firmware }),
            RESP_SENT => (|| {
                Some(Event::Sent { flood: *f.get(1)? == 1, ack: u32_at(f, 2)?, timeout_ms: u32_at(f, 6)? })
            })(),
            RESP_CONTACT_MSG_V3 => parse_dm(f, 4, f.get(1).map(|&s| s as i8 as f32 / 4.0)),
            RESP_CONTACT_MSG => parse_dm(f, 1, None),
            RESP_CHANNEL_MSG | RESP_CHANNEL_MSG_V3 => Some(Event::ChannelMsg),
            RESP_NO_MORE_MESSAGES => Some(Event::NoMoreMessages),
            PUSH_MSG_WAITING => Some(Event::MsgWaiting),
            PUSH_SEND_CONFIRMED => (|| Some(Event::SendConfirmed { ack: u32_at(f, 1)?, round_trip_ms: u32_at(f, 5)? }))(),
            _ => None,
        };
        parsed.unwrap_or(Event::Other(code))
    }
}

/// From `at`: sender prefix (6), path length, text type, timestamp (4),
/// a 4-byte extra for signed text, then the text.
fn parse_dm(f: &[u8], at: usize, snr: Option<f32>) -> Option<Event> {
    let from = prefix_at(f, at)?;
    let path_len = *f.get(at + 6)?;
    let txt_type = *f.get(at + 7)?;
    let timestamp = u32_at(f, at + 8)?;
    let mut text_at = at + 12;
    if txt_type == TXT_TYPE_SIGNED_PLAIN {
        text_at += 4;
    }
    // The radio cuts long text at a byte count, which can split a character.
    let text = String::from_utf8_lossy(f.get(text_at..).unwrap_or_default()).into_owned();
    let hops = if path_len == 0xFF { None } else { Some(path_len) };
    Some(Event::Dm(Dm { from, hops, txt_type, timestamp, text, snr }))
}

// ---------- What Quill does with events ----------

pub fn unix_now() -> u32 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as u32).unwrap_or(0)
}

/// Cuts text to at most `max` bytes without splitting a character.
pub fn clip(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn err_meaning(code: u8) -> &'static str {
    match code {
        1 => "unsupported command",
        2 => "not found (the radio doesn't know that contact)",
        3 => "table full",
        4 => "bad state",
        5 => "file error",
        6 => "illegal argument (setting the clock back is refused, which is harmless)",
        _ => "unknown error",
    }
}

/// What the radio thread tells the service.
#[derive(Debug, Clone, PartialEq)]
pub enum RadioEvent {
    Dm(Dm),
    /// The radio took send `id` and will report `ack` when the other radio has it.
    Sent { id: u64, ack: u32, timeout_ms: u32 },
    /// The radio refused send `id` (for example, it doesn't know the contact).
    SendFailed { id: u64, code: u8 },
    /// The other radio acknowledged a message.
    Confirmed { ack: u32 },
    /// The radio answered the hello: it's ready, with this name and public key.
    Ready { name: String, public_key: String },
    /// The radio isn't reachable; the thread keeps retrying.
    Down { problem: String },
}

/// The reply a command waits for. The radio answers commands in order, so
/// the oldest one waiting owns the next reply; pushes (codes 0x80 and up)
/// are not replies.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Waiting {
    Other,
    Send(u64),
}

/// The protocol logic: turns what the radio says into what to send back, and
/// collects what the service needs to hear.
pub struct Bridge {
    clock: fn() -> u32,
    ready: bool,
    inbox: Vec<RadioEvent>,
    waiting: std::collections::VecDeque<Waiting>,
}

impl Default for Bridge {
    fn default() -> Self {
        Self { clock: unix_now, ready: false, inbox: Vec::new(), waiting: Default::default() }
    }
}

impl Bridge {
    /// Events for the service since the last call.
    pub fn take_inbox(&mut self) -> Vec<RadioEvent> {
        std::mem::take(&mut self.inbox)
    }

    /// Call with every command as it's written, so replies can be matched.
    pub fn wrote(&mut self, cmds: &[Cmd]) {
        for c in cmds {
            self.waiting.push_back(match c {
                Cmd::SendText { id, .. } => Waiting::Send(*id),
                _ => Waiting::Other,
            });
        }
    }

    /// For a reply from the radio: the command it answers.
    fn answers(&mut self, ev: &Event) -> Option<Waiting> {
        let push = matches!(ev, Event::MsgWaiting | Event::SendConfirmed { .. })
            || matches!(ev, Event::Other(c) if *c >= 0x80);
        if push { None } else { self.waiting.pop_front() }
    }

    /// True once the radio has answered the hello with its identity.
    pub fn ready(&self) -> bool {
        self.ready
    }

    /// The hello: protocol version, start, clock, and collect anything that
    /// arrived while Quill wasn't listening.
    pub fn on_connect(&mut self) -> Vec<Cmd> {
        self.ready = false;
        self.waiting.clear();
        vec![Cmd::DeviceQuery, Cmd::AppStart, Cmd::SetTime((self.clock)()), Cmd::SyncNext]
    }

    pub fn on_event(&mut self, ev: Event) -> Vec<Cmd> {
        let for_send = match self.answers(&ev) {
            Some(Waiting::Send(id)) => Some(id),
            _ => None,
        };
        match ev {
            Event::MsgWaiting => vec![Cmd::SyncNext],
            Event::Dm(dm) => {
                let route = match dm.hops {
                    Some(1) => "flooded, 1 hop".into(),
                    Some(n) => format!("flooded, {n} hops"),
                    None => "direct route".into(),
                };
                let snr = dm.snr.map(|s| format!(", SNR {s:.1} dB")).unwrap_or_default();
                tracing::info!("mesh: DM from {} ({} bytes, {route}{snr})", hex::encode(dm.from), dm.text.len());
                tracing::debug!("mesh: DM text: {:?}", dm.text);
                // Room-server posts (signed) and CLI traffic aren't for Quill.
                if dm.txt_type == TXT_TYPE_PLAIN {
                    self.inbox.push(RadioEvent::Dm(dm));
                }
                // Keep draining the radio's queue.
                vec![Cmd::SyncNext]
            }
            Event::ChannelMsg => vec![Cmd::SyncNext],
            Event::SelfInfo { public_key, name } => {
                self.ready = true;
                tracing::info!("mesh: radio \"{name}\" is ready, public key {}", hex::encode(public_key));
                self.inbox.push(RadioEvent::Ready { name, public_key: hex::encode(public_key) });
                Vec::new()
            }
            Event::DeviceInfo { firmware } => {
                if firmware < APP_VERSION {
                    tracing::warn!("mesh: radio firmware protocol {firmware} is older than {APP_VERSION}; update the companion firmware");
                } else {
                    tracing::info!("mesh: radio speaks companion protocol {firmware}");
                }
                Vec::new()
            }
            Event::Sent { flood, ack, timeout_ms } => {
                let how = if flood { "flood" } else { "direct" };
                tracing::info!("mesh: sent ({how}), ack {ack:08x}, expect it within {timeout_ms} ms");
                if let Some(id) = for_send {
                    self.inbox.push(RadioEvent::Sent { id, ack, timeout_ms });
                }
                Vec::new()
            }
            Event::SendConfirmed { ack, round_trip_ms } => {
                tracing::info!("mesh: delivered, ack {ack:08x} after {round_trip_ms} ms");
                self.inbox.push(RadioEvent::Confirmed { ack });
                Vec::new()
            }
            Event::Err(code) => {
                tracing::info!("mesh: radio answered error {code}: {}", err_meaning(code));
                if let Some(id) = for_send {
                    self.inbox.push(RadioEvent::SendFailed { id, code });
                }
                Vec::new()
            }
            Event::Ok | Event::NoMoreMessages => Vec::new(),
            Event::Other(code) => {
                tracing::debug!("mesh: ignoring frame {code:#04x}");
                Vec::new()
            }
        }
    }
}

// ---------- Serial loop ----------

fn send<W: Write>(w: &mut W, bridge: &mut Bridge, cmds: &[Cmd]) -> io::Result<()> {
    bridge.wrote(cmds);
    for c in cmds {
        w.write_all(&frame(&c.encode()))?;
    }
    w.flush()
}

/// Talks to an open port until it fails. Reads are expected to time out now
/// and then (that's when the outbox is sent and the hello repeated), not to
/// block forever.
pub fn run_session<P: Read + Write>(port: &mut P, bridge: &mut Bridge, outbox: &Receiver<Cmd>, deliver: &mut dyn FnMut(RadioEvent)) -> io::Result<()> {
    let mut reader = FrameReader::default();
    let mut buf = [0u8; 256];
    let hello = bridge.on_connect();
    send(port, bridge, &hello)?;
    let mut hello_at = Instant::now();
    loop {
        if !bridge.ready() && hello_at.elapsed() >= HELLO_AGAIN {
            let hello = bridge.on_connect();
            send(port, bridge, &hello)?;
            hello_at = Instant::now();
        }
        if bridge.ready() {
            let waiting: Vec<Cmd> = outbox.try_iter().collect();
            send(port, bridge, &waiting)?;
        }
        let n = match port.read(&mut buf) {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(n) => n,
            Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted) => continue,
            Err(e) => return Err(e),
        };
        for &b in &buf[..n] {
            if let Some(f) = reader.push(b) {
                let cmds = bridge.on_event(Event::parse(&f));
                send(port, bridge, &cmds)?;
                for ev in bridge.take_inbox() {
                    deliver(ev);
                }
            }
        }
    }
}

/// Starts the radio thread. It opens the port, and if the radio is unplugged
/// or not there yet, tries again every few seconds. Commands sent to the
/// returned outbox go out once the radio is ready; what the service needs to
/// hear goes to `deliver`.
pub fn spawn(device: PathBuf, deliver: impl FnMut(RadioEvent) + Send + 'static) -> Sender<Cmd> {
    let (outbox_tx, outbox) = std::sync::mpsc::channel::<Cmd>();
    let mut deliver = deliver;
    let started = std::thread::Builder::new().name("mesh".into()).spawn(move || {
        let path = device.to_string_lossy().into_owned();
        let mut bridge = Bridge::default();
        let mut last_problem: Option<String> = None;
        tracing::info!("mesh: using radio at {path}");
        loop {
            let problem = match serialport::new(&path, BAUD).timeout(Duration::from_millis(250)).open() {
                Ok(mut port) => {
                    tracing::info!("mesh: opened {path}");
                    match run_session(&mut port, &mut bridge, &outbox, &mut deliver) {
                        Ok(()) => "the session ended".to_string(),
                        Err(e) => format!("lost the radio: {e}"),
                    }
                }
                Err(e) => format!("can't open {path}: {e}"),
            };
            // Say each problem once, not every few seconds; a working
            // session in between makes it worth saying again.
            if bridge.ready() {
                last_problem = None;
            }
            deliver(RadioEvent::Down { problem: problem.clone() });
            if last_problem.as_deref() != Some(problem.as_str()) {
                tracing::warn!("mesh: {problem}; retrying every {}s", REOPEN_EVERY.as_secs());
                last_problem = Some(problem);
            }
            std::thread::sleep(REOPEN_EVERY);
        }
    });
    if let Err(e) = started {
        tracing::error!("mesh: couldn't start the radio thread: {e}");
    }
    outbox_tx
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALICE: KeyPrefix = [0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6];
    const BOB: KeyPrefix = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06];

    /// What the radio sends: `>`, length, payload.
    fn from_radio(payload: &[u8]) -> Vec<u8> {
        let mut out = vec![b'>'];
        out.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        out.extend_from_slice(payload);
        out
    }

    fn dm_v3(from: KeyPrefix, txt_type: u8, text: &str) -> Vec<u8> {
        let mut f = vec![RESP_CONTACT_MSG_V3, 26u8, 0, 0]; // SNR 6.5 dB
        f.extend_from_slice(&from);
        f.push(2); // flooded, 2 hops
        f.push(txt_type);
        f.extend_from_slice(&1_700_000_000u32.to_le_bytes());
        if txt_type == TXT_TYPE_SIGNED_PLAIN {
            f.extend_from_slice(&[9, 9, 9, 9]);
        }
        f.extend_from_slice(text.as_bytes());
        f
    }

    fn self_info(name: &str) -> Vec<u8> {
        let mut f = vec![RESP_SELF_INFO, 1, 22, 22];
        f.extend_from_slice(&[0x5a; 32]);
        f.extend_from_slice(&[0; 22]); // lat, lon, flags, freq, bw, sf, cr
        f.extend_from_slice(name.as_bytes());
        f
    }

    fn bridge() -> Bridge {
        Bridge { clock: || 1_765_000_000, ..Bridge::default() }
    }

    #[test]
    fn frames_round_trip_and_skip_noise() {
        assert_eq!(frame(&[1, 2, 3]), vec![b'<', 3, 0, 1, 2, 3]);
        let mut r = FrameReader::default();
        let mut stream = b"boot log > junk\r\n".to_vec();
        stream.extend(from_radio(&[RESP_NO_MORE_MESSAGES]));
        stream.extend(from_radio(&[PUSH_MSG_WAITING]));
        let got: Vec<Vec<u8>> = stream.into_iter().filter_map(|b| r.push(b)).collect();
        // "> j" reads as a frame of length 0x6a20, too big, so it is dropped.
        assert_eq!(got, vec![vec![RESP_NO_MORE_MESSAGES], vec![PUSH_MSG_WAITING]]);
    }

    #[test]
    fn encodes_commands_like_the_firmware_expects() {
        assert_eq!(Cmd::DeviceQuery.encode(), vec![22, 3]);
        assert_eq!(Cmd::AppStart.encode(), b"\x01\0\0\0\0\0\0\0Quill".to_vec());
        assert_eq!(Cmd::SetTime(0x01020304).encode(), vec![6, 4, 3, 2, 1]);
        let send = Cmd::SendText { id: 9, to: ALICE, timestamp: 0x0a0b0c0d, attempt: 1, text: "hi".into() }.encode();
        assert_eq!(send, vec![2, 0, 1, 0x0d, 0x0c, 0x0b, 0x0a, 0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, b'h', b'i']);
        // The firmware's minimum for a send is 14 bytes; one character of text meets it.
        assert!(Cmd::SendText { id: 1, to: ALICE, timestamp: 0, attempt: 0, text: "x".into() }.encode().len() >= 14);
    }

    #[test]
    fn parses_direct_messages() {
        let Event::Dm(dm) = Event::parse(&dm_v3(ALICE, TXT_TYPE_PLAIN, "where is camp?")) else { panic!("not a DM") };
        assert_eq!(dm.from, ALICE);
        assert_eq!(dm.hops, Some(2));
        assert_eq!(dm.timestamp, 1_700_000_000);
        assert_eq!(dm.text, "where is camp?");
        assert_eq!(dm.snr, Some(6.5));

        let Event::Dm(signed) = Event::parse(&dm_v3(ALICE, TXT_TYPE_SIGNED_PLAIN, "hi")) else { panic!() };
        assert_eq!(signed.text, "hi");

        // Version 1-2 frames: no SNR, direct route marked 0xFF.
        let mut old = vec![RESP_CONTACT_MSG];
        old.extend_from_slice(&BOB);
        old.extend_from_slice(&[0xFF, TXT_TYPE_PLAIN, 0, 0, 0, 0]);
        old.extend_from_slice(b"yo");
        let Event::Dm(dm) = Event::parse(&old) else { panic!() };
        assert_eq!((dm.from, dm.hops, dm.snr, dm.text.as_str()), (BOB, None, None, "yo"));
    }

    #[test]
    fn parses_other_frames_and_survives_short_ones() {
        assert_eq!(
            Event::parse(&self_info("Quill")),
            Event::SelfInfo { public_key: [0x5a; 32], name: "Quill".into() }
        );
        let mut sent = vec![RESP_SENT, 1];
        sent.extend_from_slice(&0xdeadbeefu32.to_le_bytes());
        sent.extend_from_slice(&12_000u32.to_le_bytes());
        assert_eq!(Event::parse(&sent), Event::Sent { flood: true, ack: 0xdeadbeef, timeout_ms: 12_000 });
        assert_eq!(Event::parse(&[RESP_ERR, 2]), Event::Err(2));
        assert_eq!(Event::parse(&[RESP_CONTACT_MSG_V3, 1, 2]), Event::Other(RESP_CONTACT_MSG_V3));
        assert_eq!(Event::parse(&[RESP_SENT]), Event::Other(RESP_SENT));
        assert_eq!(Event::parse(&[]), Event::Other(0));
    }

    #[test]
    fn hands_plain_dms_to_the_service_and_keeps_draining() {
        let mut b = bridge();
        assert_eq!(b.on_event(Event::parse(&dm_v3(ALICE, TXT_TYPE_PLAIN, "ping"))), vec![Cmd::SyncNext]);
        // Signed (room) posts are logged but not passed on.
        assert_eq!(b.on_event(Event::parse(&dm_v3(BOB, TXT_TYPE_SIGNED_PLAIN, "post"))), vec![Cmd::SyncNext]);
        let inbox = b.take_inbox();
        assert_eq!(inbox.len(), 1);
        let RadioEvent::Dm(dm) = &inbox[0] else { panic!() };
        assert_eq!((dm.from, dm.text.as_str()), (ALICE, "ping"));
        assert!(b.take_inbox().is_empty());
        assert_eq!(b.on_event(Event::MsgWaiting), vec![Cmd::SyncNext]);
    }

    #[test]
    fn outgoing_text_fits_one_message_without_splitting_characters() {
        let long = Cmd::SendText { id: 1, to: ALICE, timestamp: 0, attempt: 0, text: format!("a{}", "é".repeat(100)) };
        let bytes = long.encode();
        assert_eq!(bytes.len(), 13 + MAX_TEXT - 1); // "a" and 79 two-byte characters
        assert!(std::str::from_utf8(&bytes[13..]).is_ok());
    }

    #[test]
    fn matches_replies_to_sends_and_skips_pushes() {
        let mut b = bridge();
        b.wrote(&[Cmd::SyncNext, Cmd::SendText { id: 7, to: ALICE, timestamp: 0, attempt: 0, text: "a".into() }]);
        b.wrote(&[Cmd::SendText { id: 8, to: BOB, timestamp: 0, attempt: 0, text: "b".into() }]);
        b.on_event(Event::NoMoreMessages); // answers the SyncNext
        b.on_event(Event::SendConfirmed { ack: 1, round_trip_ms: 5 }); // a push: answers nothing
        b.on_event(Event::MsgWaiting);
        b.on_event(Event::Sent { flood: false, ack: 42, timeout_ms: 3000 });
        b.on_event(Event::Err(2));
        assert_eq!(b.take_inbox(), vec![
            RadioEvent::Confirmed { ack: 1 },
            RadioEvent::Sent { id: 7, ack: 42, timeout_ms: 3000 },
            RadioEvent::SendFailed { id: 8, code: 2 },
        ]);
        // A fresh hello forgets what the old session was waiting for.
        b.wrote(&[Cmd::SendText { id: 9, to: ALICE, timestamp: 0, attempt: 0, text: "c".into() }]);
        b.on_connect();
        b.on_event(Event::Sent { flood: false, ack: 43, timeout_ms: 0 });
        assert!(b.take_inbox().is_empty());
    }

    /// A pretend radio: plays back a script, records what Quill writes.
    struct FakePort {
        input: io::Cursor<Vec<u8>>,
        written: Vec<u8>,
    }

    impl Read for FakePort {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.input.read(buf)
        }
    }

    impl Write for FakePort {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.written.extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn session_says_hello_delivers_dms_and_sends_the_outbox() {
        let mut script = Vec::new();
        script.extend(from_radio(&[RESP_DEVICE_INFO, 14]));
        script.extend(from_radio(&self_info("Quill")));
        script.extend(from_radio(&[RESP_ERR, 6])); // clock already ahead
        script.extend(from_radio(&dm_v3(ALICE, TXT_TYPE_PLAIN, "ping")));
        script.extend(from_radio(&[RESP_NO_MORE_MESSAGES]));
        let mut port = FakePort { input: io::Cursor::new(script), written: Vec::new() };
        let mut b = bridge();
        let (out_tx, out_rx) = std::sync::mpsc::channel();
        let reply = Cmd::SendText { id: 1, to: ALICE, timestamp: 7, attempt: 0, text: "pong".into() };
        out_tx.send(reply.clone()).unwrap();
        let mut got = Vec::new();

        let end = run_session(&mut port, &mut b, &out_rx, &mut |dm| got.push(dm)).unwrap_err();
        assert_eq!(end.kind(), io::ErrorKind::UnexpectedEof);
        assert!(b.ready());
        assert_eq!(got.len(), 2);
        assert_eq!(got[0], RadioEvent::Ready { name: "Quill".into(), public_key: "5a".repeat(32) });
        assert!(matches!(&got[1], RadioEvent::Dm(dm) if dm.text == "ping"));

        // The hello, one fetch per queued item, and the outbox once the radio is ready.
        let mut expected = Vec::new();
        for c in [Cmd::DeviceQuery, Cmd::AppStart, Cmd::SetTime(1_765_000_000), Cmd::SyncNext, Cmd::SyncNext, reply] {
            expected.extend(frame(&c.encode()));
        }
        assert_eq!(port.written, expected);
    }
}
