import { useEffect, useState } from "react";

// Read aloud with the device's own voices: nothing leaves the house.

let speaking: string | null = null;
const listeners = new Set<() => void>();
function set(id: string | null) {
	speaking = id;
	for (const l of listeners) l();
}

export function canSpeak() {
	return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** Markdown (and Quill's own blocks) to plain sentences for the voice. */
export function forSpeech(md: string) {
	return md
		.replace(/<artifact[\s\S]*?(<\/artifact>|$)/g, " ")
		.replace(
			/<ask\s+question="([^"]*)"[^>]*>([\s\S]*?)(<\/ask>|$)/g,
			(_m, q: string, body: string) => {
				const opts = body
					.split("\n")
					.map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
					.filter(Boolean);
				return ` ${q} ${opts.length ? `${opts.slice(0, -1).join(", ")}${opts.length > 1 ? ", or " : ""}${opts[opts.length - 1]}?` : ""} `;
			},
		)
		.replace(/```[\s\S]*?```/g, " (code) ")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^\s*[|:-]+\s*$/gm, "")
		.replace(/[|#>*_~]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * iPads only let a page talk after a tap. Call this inside a tap or press, so
 * a reply that arrives later can still be read out.
 */
export function unlockSpeech() {
	if (!canSpeak()) return;
	const u = new SpeechSynthesisUtterance(" ");
	u.volume = 0;
	window.speechSynthesis.speak(u);
}

export function speak(id: string, text: string, opts: { rate?: number } = {}) {
	if (!canSpeak()) return;
	const synth = window.speechSynthesis;
	synth.cancel();
	const words = forSpeech(text);
	if (!words) return;
	const u = new SpeechSynthesisUtterance(words);
	u.rate = opts.rate ?? 1;
	u.onend = () => speaking === id && set(null);
	u.onerror = () => speaking === id && set(null);
	set(id);
	synth.speak(u);
}

export function stopSpeaking() {
	if (!canSpeak()) return;
	window.speechSynthesis.cancel();
	set(null);
}

/** Which thing is being read right now (re-renders when it changes). */
export function useSpeaking(): string | null {
	const [, force] = useState(0);
	useEffect(() => {
		const l = () => force((n) => n + 1);
		listeners.add(l);
		return () => {
			listeners.delete(l);
		};
	}, []);
	return speaking;
}
