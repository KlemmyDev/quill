//! Sending one radio message and finding out whether it arrived.
//!
//! The radio answers a send with an ACK code, and reports the code again when
//! the other radio confirms it. [`Courier::deliver`] waits for that, and sends
//! again (same timestamp, attempt counted up) when it doesn't come in time.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::Sender,
        Mutex,
    },
    time::Duration,
};

use tokio::sync::oneshot;

use super::radio::{clip, unix_now, Cmd, KeyPrefix, RadioEvent, MAX_TEXT};

/// Tries after the first, when no ACK comes back.
pub const RETRIES: u8 = 2;
/// How long the radio may take to take a message. Longer means it's gone
/// (unplugged, or still reconnecting), and retrying wouldn't help.
const ACCEPT_WAIT: Duration = Duration::from_secs(10);
/// Bounds on the radio's own estimate of when the ACK is due.
#[cfg(not(test))]
const ACK_WAIT: (Duration, Duration) = (Duration::from_secs(5), Duration::from_secs(60));
#[cfg(test)]
const ACK_WAIT: (Duration, Duration) = (Duration::from_millis(50), Duration::from_millis(200));
/// When the radio gives no estimate.
const ACK_WAIT_DEFAULT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Delivered,
    /// No ACK after every try, or the radio isn't there.
    Lost,
    /// The radio refused it, for example because it doesn't know the contact.
    Refused,
}

enum Accepted {
    Sent { ack: u32, wait: Duration, confirmed: oneshot::Receiver<()> },
    Refused,
}

pub struct Courier {
    outbox: Sender<Cmd>,
    next_id: AtomicU64,
    /// Sends waiting for the radio to take them, by Quill's id.
    accepting: Mutex<HashMap<u64, oneshot::Sender<Accepted>>>,
    /// Sends waiting for the other radio's ACK, by ACK code.
    confirming: Mutex<HashMap<u32, oneshot::Sender<()>>>,
}

fn ack_wait(timeout_ms: u32) -> Duration {
    if timeout_ms == 0 {
        return ACK_WAIT_DEFAULT.clamp(ACK_WAIT.0, ACK_WAIT.1);
    }
    Duration::from_millis(timeout_ms.into()).clamp(ACK_WAIT.0, ACK_WAIT.1)
}

impl Courier {
    pub fn new(outbox: Sender<Cmd>) -> Self {
        Self { outbox, next_id: AtomicU64::new(1), accepting: Mutex::default(), confirming: Mutex::default() }
    }

    /// What the radio said about a send. DMs aren't the courier's business.
    pub fn on_event(&self, ev: &RadioEvent) {
        match *ev {
            RadioEvent::Sent { id, ack, timeout_ms } => {
                if let Some(tx) = self.accepting.lock().unwrap().remove(&id) {
                    // Listen for the ACK before anyone can see it, so it can't slip past.
                    let (ctx, confirmed) = oneshot::channel();
                    self.confirming.lock().unwrap().insert(ack, ctx);
                    let _ = tx.send(Accepted::Sent { ack, wait: ack_wait(timeout_ms), confirmed });
                }
            }
            RadioEvent::SendFailed { id, .. } => {
                if let Some(tx) = self.accepting.lock().unwrap().remove(&id) {
                    let _ = tx.send(Accepted::Refused);
                }
            }
            RadioEvent::Confirmed { ack } => {
                if let Some(tx) = self.confirming.lock().unwrap().remove(&ack) {
                    let _ = tx.send(());
                }
            }
            RadioEvent::Dm(_) | RadioEvent::Ready { .. } | RadioEvent::Down { .. } => {}
        }
    }

    /// Sends one message and waits until it's acknowledged, trying again
    /// [`RETRIES`] times.
    pub async fn deliver(&self, to: KeyPrefix, text: &str) -> Delivery {
        let text = clip(text, MAX_TEXT).to_string();
        let timestamp = unix_now();
        for attempt in 0..=RETRIES {
            let id = self.next_id.fetch_add(1, Ordering::Relaxed);
            let (tx, rx) = oneshot::channel();
            self.accepting.lock().unwrap().insert(id, tx);
            let cmd = Cmd::SendText { id, to, timestamp, attempt, text: text.clone() };
            if self.outbox.send(cmd).is_err() {
                self.accepting.lock().unwrap().remove(&id);
                return Delivery::Lost;
            }
            match tokio::time::timeout(ACCEPT_WAIT, rx).await {
                Ok(Ok(Accepted::Sent { ack, wait, confirmed })) => {
                    if let Ok(Ok(())) = tokio::time::timeout(wait, confirmed).await {
                        return Delivery::Delivered;
                    }
                    self.confirming.lock().unwrap().remove(&ack);
                    tracing::info!("mesh: no ACK from {} after {} ms (try {} of {})", hex::encode(to), wait.as_millis(), attempt + 1, RETRIES + 1);
                }
                Ok(Ok(Accepted::Refused)) => return Delivery::Refused,
                _ => {
                    self.accepting.lock().unwrap().remove(&id);
                    tracing::warn!("mesh: the radio didn't take a message for {}", hex::encode(to));
                    return Delivery::Lost;
                }
            }
        }
        Delivery::Lost
    }
}

/// What the pretend radio was asked to send: (attempt, text).
#[cfg(test)]
pub type SendLog = std::sync::Arc<Mutex<Vec<(u8, String)>>>;

/// A pretend radio for tests: takes every send, and confirms the ones `ack`
/// allows. Returns the courier and a log of each send.
#[cfg(test)]
pub fn fake_radio(ack: impl Fn(u8, &str) -> bool + Send + 'static) -> (std::sync::Arc<Courier>, SendLog) {
    use std::sync::{mpsc, Arc};
    let (tx, rx) = mpsc::channel::<Cmd>();
    let courier = Arc::new(Courier::new(tx));
    let sent = Arc::new(Mutex::new(Vec::new()));
    let (c, log) = (courier.clone(), sent.clone());
    let rt = tokio::runtime::Handle::current();
    std::thread::spawn(move || {
        for (n, cmd) in rx.into_iter().enumerate() {
            let Cmd::SendText { id, attempt, text, .. } = cmd else { continue };
            log.lock().unwrap().push((attempt, text.clone()));
            let code = n as u32 + 100;
            c.on_event(&RadioEvent::Sent { id, ack: code, timeout_ms: 1 });
            if ack(attempt, &text) {
                let c = c.clone();
                rt.spawn(async move { c.on_event(&RadioEvent::Confirmed { ack: code }) });
            }
        }
    });
    (courier, sent)
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{mpsc, Arc};

    const ALICE: KeyPrefix = [0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6];

    #[tokio::test]
    async fn delivers_retries_and_gives_up() {
        let (c, sent) = fake_radio(|attempt, text| text != "never" && (text != "second try" || attempt == 1));
        assert_eq!(c.deliver(ALICE, "hello").await, Delivery::Delivered);
        assert_eq!(c.deliver(ALICE, "second try").await, Delivery::Delivered);
        assert_eq!(c.deliver(ALICE, "never").await, Delivery::Lost);
        let log = sent.lock().unwrap().clone();
        let tries = |t: &str| log.iter().filter(|(_, x)| x == t).map(|(a, _)| *a).collect::<Vec<_>>();
        assert_eq!(tries("hello"), vec![0]);
        assert_eq!(tries("second try"), vec![0, 1]);
        assert_eq!(tries("never"), vec![0, 1, 2]);
        assert!(c.confirming.lock().unwrap().is_empty() && c.accepting.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_refused_send_or_a_missing_radio_is_not_retried() {
        let (tx, rx) = mpsc::channel::<Cmd>();
        let c = Arc::new(Courier::new(tx));
        let c2 = c.clone();
        std::thread::spawn(move || {
            for cmd in rx {
                if let Cmd::SendText { id, .. } = cmd {
                    c2.on_event(&RadioEvent::SendFailed { id, code: 2 });
                }
            }
        });
        assert_eq!(c.deliver(ALICE, "x").await, Delivery::Refused);

        let (tx, rx) = mpsc::channel::<Cmd>();
        drop(rx);
        assert_eq!(Courier::new(tx).deliver(ALICE, "x").await, Delivery::Lost);
    }

    #[test]
    fn ack_wait_follows_the_radio_within_bounds() {
        assert_eq!(ack_wait(0), ACK_WAIT_DEFAULT.clamp(ACK_WAIT.0, ACK_WAIT.1));
        assert_eq!(ack_wait(1), ACK_WAIT.0);
        assert_eq!(ack_wait(u32::MAX), ACK_WAIT.1);
    }
}
