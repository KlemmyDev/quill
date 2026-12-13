import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "./api";

export type VoiceMode = "server" | "device" | "off";

/** How talking to Quill works here, as an admin set it. */
export function useVoiceMode(): VoiceMode {
	const q = useQuery({
		queryKey: ["voice"],
		queryFn: () => request<{ mode: VoiceMode }>("GET", "/voice"),
		staleTime: 5 * 60_000,
	});
	const mode = q.data?.mode ?? "device";
	if (mode === "device" && !deviceRecognition()) return "off";
	if (mode === "server" && !canRecord()) return "off";
	return mode;
}

// biome-ignore lint/suspicious/noExplicitAny: the Web Speech API isn't in TS's DOM types
type Recognition = any;
function deviceRecognition(): (new () => Recognition) | null {
	if (typeof window === "undefined") return null;
	// biome-ignore lint/suspicious/noExplicitAny: vendor-prefixed in Safari
	const w = window as any;
	return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
function canRecord() {
	return (
		typeof window !== "undefined" &&
		!!navigator.mediaDevices?.getUserMedia &&
		"MediaRecorder" in window
	);
}

export type TalkState = "idle" | "listening" | "hearing" | "error";

/**
 * Hold to talk. start() on press, stop() on release: the words go to onText.
 * "hearing" is the short wait while the home server turns sound into words.
 */
export function useTalk(mode: VoiceMode, onText: (text: string) => void) {
	const [state, setState] = useState<TalkState>("idle");
	const [error, setError] = useState<string | null>(null);
	const [heard, setHeard] = useState("");
	const [level, setLevel] = useState(0);
	const [seconds, setSeconds] = useState(0);
	const rec = useRef<{ stop: (send: boolean) => void } | null>(null);
	const cb = useRef(onText);
	cb.current = onText;

	useEffect(() => () => rec.current?.stop(false), []);

	const start = useCallback(async () => {
		if (rec.current) return;
		setError(null);
		setHeard("");
		setSeconds(0);
		const began = Date.now();
		const tick = setInterval(
			() => setSeconds(Math.floor((Date.now() - began) / 1000)),
			250,
		);
		const done = () => clearInterval(tick);

		if (mode === "device") {
			const R = deviceRecognition();
			if (!R) return;
			const r = new R();
			r.lang = navigator.language || "en-US";
			r.interimResults = true;
			r.continuous = true;
			let text = "";
			let send = true;
			r.onresult = (e: Recognition) => {
				let all = "";
				for (let i = 0; i < e.results.length; i++)
					all += e.results[i][0].transcript;
				text = all;
				setHeard(all);
			};
			r.onerror = (e: Recognition) => {
				if (e.error === "not-allowed" || e.error === "service-not-allowed")
					setError(
						"Quill needs permission to use the microphone. Ask Mom or Dad.",
					);
				else if (e.error !== "no-speech" && e.error !== "aborted")
					setError("I couldn't hear that. Try again?");
			};
			r.onend = () => {
				done();
				rec.current = null;
				setState("idle");
				setLevel(0);
				const t = text.trim();
				if (send && t) cb.current(t);
			};
			rec.current = {
				stop: (s) => {
					send = s;
					try {
						r.stop();
					} catch {
						/* already stopped */
					}
				},
			};
			setState("listening");
			try {
				r.start();
			} catch {
				done();
				rec.current = null;
				setState("idle");
			}
			return;
		}

		// "server": record, turn it into 16 kHz WAV, send it home.
		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
		} catch {
			done();
			setError("Quill needs permission to use the microphone. Ask Mom or Dad.");
			setState("error");
			return;
		}
		const chunks: Blob[] = [];
		const mr = new MediaRecorder(stream);
		mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
		const ctx = new AudioContext();
		const an = ctx.createAnalyser();
		an.fftSize = 512;
		ctx.createMediaStreamSource(stream).connect(an);
		const buf = new Uint8Array(an.fftSize);
		let raf = 0;
		const meter = () => {
			an.getByteTimeDomainData(buf);
			let peak = 0;
			for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
			setLevel(Math.min(1, peak / 64));
			raf = requestAnimationFrame(meter);
		};
		meter();
		let send = true;
		mr.onstop = async () => {
			done();
			cancelAnimationFrame(raf);
			setLevel(0);
			for (const t of stream.getTracks()) t.stop();
			rec.current = null;
			const long = Date.now() - began > 400;
			if (!send || !long || !chunks.length) {
				void ctx.close();
				setState("idle");
				return;
			}
			setState("hearing");
			try {
				const blob = new Blob(chunks, { type: mr.mimeType });
				const wav = await toWav(ctx, await blob.arrayBuffer());
				void ctx.close();
				const res = await fetch("/api/transcribe", {
					method: "POST",
					headers: { "content-type": "audio/wav" },
					body: wav,
					credentials: "same-origin",
				});
				const j = await res.json().catch(() => ({}));
				if (!res.ok)
					throw new Error(
						j?.error?.message ?? "I couldn't hear that. Try again?",
					);
				const t = String(j.text ?? "").trim();
				setState("idle");
				if (t) {
					setHeard(t);
					cb.current(t);
				} else setError("I didn't catch any words. Try again?");
			} catch (e) {
				setState("error");
				setError(
					e instanceof Error ? e.message : "I couldn't hear that. Try again?",
				);
			}
		};
		rec.current = {
			stop: (s) => {
				send = s;
				if (mr.state !== "inactive") mr.stop();
			},
		};
		mr.start();
		setState("listening");
	}, [mode]);

	const stop = useCallback(() => rec.current?.stop(true), []);
	const cancel = useCallback(() => rec.current?.stop(false), []);
	return { state, error, heard, level, seconds, start, stop, cancel };
}

/** Any recording the browser made, as 16 kHz mono 16-bit WAV for whisper. */
async function toWav(ctx: AudioContext, data: ArrayBuffer): Promise<Blob> {
	const audio = await ctx.decodeAudioData(data);
	const rate = 16000;
	const off = new OfflineAudioContext(
		1,
		Math.ceil(audio.duration * rate),
		rate,
	);
	const src = off.createBufferSource();
	src.buffer = audio;
	src.connect(off.destination);
	src.start();
	const pcm = (await off.startRendering()).getChannelData(0);
	const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
	const str = (o: number, s: string) => {
		for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i));
	};
	str(0, "RIFF");
	out.setUint32(4, 36 + pcm.length * 2, true);
	str(8, "WAVE");
	str(12, "fmt ");
	out.setUint32(16, 16, true);
	out.setUint16(20, 1, true);
	out.setUint16(22, 1, true);
	out.setUint32(24, rate, true);
	out.setUint32(28, rate * 2, true);
	out.setUint16(32, 2, true);
	out.setUint16(34, 16, true);
	str(36, "data");
	out.setUint32(40, pcm.length * 2, true);
	for (let i = 0; i < pcm.length; i++) {
		const v = Math.max(-1, Math.min(1, pcm[i]));
		out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
	}
	return new Blob([out], { type: "audio/wav" });
}

/** Leo, Emma: is this person a kid who's just starting to read? */
export function isEarlyReader(u: {
	role: string;
	age: number | null;
	reading?: string | null;
}) {
	if (u.role !== "kid") return false;
	if (u.reading === "early") return true;
	if (u.reading === "reads") return false;
	return (u.age ?? 99) < 8;
}
