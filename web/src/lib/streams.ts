import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
	ApiError,
	type Chat,
	type Message,
	streamReply,
	type UsedMemory,
} from "./api";
import { openArtifact, segments } from "./artifacts";
import type { ApprovalAsk, ToolStep } from "./connectors";
import { shellNotify } from "./desktop";
import { getEffort } from "./effort";

/**
 * Replies being written, kept outside React so a reply keeps streaming when
 * you switch chats, and so the new-chat page can hand off to the chat page.
 */
export interface LiveReply {
	phase:
		| "sending"
		| "queued"
		| "waking"
		| "retrying"
		| "thinking"
		| "writing"
		| "error";
	place?: number;
	text: string;
	reasoning: string;
	memories?: UsedMemory[];
	/** Artifact skills Quill added for this reply. */
	skills?: string[];
	/** Tokens the prompt took, and how many one chat can hold (from "start"). */
	prompt?: number;
	size?: number | null;
	error?: string;
	/** Connector steps so far, and a step waiting for the person's yes. */
	steps?: ToolStep[];
	approval?: ApprovalAsk | null;
	controller: AbortController;
}

const live = new Map<string, LiveReply>();
const lastContext = new Map<string, { used: number; size: number | null }>();
/**
 * Quill counts tokens roughly (characters / 3); the model counts them for
 * real when a reply finishes. Per chat, how far off the rough count was last
 * time, so live counts land close to the real one instead of jumping at the end.
 */
const scale = new Map<string, number>();
/** The latest from any chat: same model, so a fair first guess for a new one. */
let lastScale = 1;

/** Rough tokens of the reply written so far (its thinking included). */
export function writtenTokens(reply: LiveReply) {
	return Math.ceil((reply.text.length + reply.reasoning.length) / 3);
}

/** Multiply Quill's rough token counts by this to match the model's for a chat. */
export function contextScale(chatId: string) {
	return scale.get(chatId) ?? lastScale;
}
const listeners = new Set<() => void>();
let version = 0;

function emit() {
	version++;
	for (const l of listeners) l();
}

function subscribe(l: () => void) {
	listeners.add(l);
	return () => listeners.delete(l);
}

export function useLiveReply(chatId: string) {
	useSyncExternalStore(
		subscribe,
		() => version,
		() => version,
	);
	const reply = live.get(chatId);
	// While a reply is being written, fill the ring as the words arrive.
	if (reply && reply.phase !== "error" && reply.prompt !== undefined) {
		const rough = reply.prompt + writtenTokens(reply);
		return {
			reply,
			context: {
				used: Math.round(rough * contextScale(chatId)),
				size: reply.size ?? null,
			},
		};
	}
	return { reply, context: lastContext.get(chatId) };
}

export function useAnyLive() {
	useSyncExternalStore(
		subscribe,
		() => version,
		() => version,
	);
	return live;
}

function patch(chatId: string, p: Partial<LiveReply>) {
	const cur = live.get(chatId);
	if (!cur) return;
	live.set(chatId, { ...cur, ...p });
	emit();
}

type ChatData = { chat: Chat; messages: Message[] };

export function stopReply(chatId: string) {
	live.get(chatId)?.controller.abort();
}

/** Send a message (or retry with no content) and stream the answer into the cache. */
export async function startReply(
	qc: QueryClient,
	chatId: string,
	content: string | null,
	files: string[] = [],
) {
	if (live.get(chatId) && live.get(chatId)?.phase !== "error") return;
	const controller = new AbortController();
	live.set(chatId, { phase: "sending", text: "", reasoning: "", controller });
	emit();

	const key = ["chat", chatId];
	const appendMessage = (m: Message) =>
		qc.setQueryData<ChatData>(key, (d) =>
			d
				? { ...d, messages: [...d.messages.filter((x) => x.id !== m.id), m] }
				: d,
		);

	if (content === null) {
		// Try again: drop the last reply locally right away.
		qc.setQueryData<ChatData>(key, (d) => {
			if (!d) return d;
			const last = d.messages.at(-1);
			return last?.role === "assistant"
				? { ...d, messages: d.messages.slice(0, -1) }
				: d;
		});
	}

	// A first message after a quiet spell sometimes fails where pressing Try
	// again works, so try again quietly (twice) before showing an error. Only
	// when nothing was written yet: a half-written reply is never thrown away.
	let ask = content;
	const effort = getEffort();
	try {
		for (let attempt = 0; ; attempt++) {
			let saved = false;
			let failure: { message: string; retryable: boolean } | null = null;
			try {
				await streamReply(
					ask === null
						? `/chats/${chatId}/retry?effort=${effort}`
						: `/chats/${chatId}/messages`,
					ask === null ? undefined : { content: ask, files, effort },
					(e) => {
						switch (e.type) {
							case "user_message":
								saved = true;
								appendMessage(e.message);
								break;
							case "title":
								qc.setQueryData<ChatData>(key, (d) =>
									d ? { ...d, chat: { ...d.chat, title: e.title } } : d,
								);
								void qc.invalidateQueries({ queryKey: ["chats"] });
								break;
							case "queued":
								patch(chatId, { phase: "queued", place: e.place });
								break;
							case "waking":
								patch(chatId, { phase: "waking" });
								break;
							case "memories":
								patch(chatId, { memories: e.memories });
								break;
							case "skills":
								patch(chatId, { skills: e.skills });
								break;
							case "start":
								// The server's measure of how far rough counts are off for
								// this chat (after a reload, this is all there is).
								if (typeof e.scale === "number" && e.scale > 0) {
									lastScale = e.scale;
									scale.set(chatId, e.scale);
								}
								patch(chatId, {
									phase: "thinking",
									prompt: typeof e.prompt === "number" ? e.prompt : undefined,
									size: typeof e.size === "number" ? e.size : null,
								});
								break;
							case "reasoning": {
								const cur = live.get(chatId);
								if (cur)
									patch(chatId, {
										phase: "thinking",
										reasoning: cur.reasoning + e.text,
									});
								break;
							}
							case "step": {
								const cur = live.get(chatId);
								if (cur) {
									const steps = [...(cur.steps ?? [])];
									const i = steps.findIndex((s) => s.id === e.id);
									if (i >= 0) steps[i] = e;
									else steps.push(e);
									patch(chatId, { phase: "thinking", steps });
								}
								break;
							}
							case "approval":
								patch(chatId, { approval: e });
								shellNotify(
									"Quill needs your OK",
									e.summary ?? "A step is waiting for you.",
									`/chat/${chatId}`,
								);
								break;
							case "approved": {
								const cur = live.get(chatId);
								if (cur?.approval?.id === e.id)
									patch(chatId, { approval: null });
								break;
							}
							case "delta": {
								const cur = live.get(chatId);
								if (cur)
									patch(chatId, { phase: "writing", text: cur.text + e.text });
								break;
							}
							case "done":
								appendMessage(e.message);
								shellNotify(
									qc.getQueryData<{ chat?: { title?: string } }>(key)?.chat
										?.title || "Quill replied",
									plain(e.message.content ?? ""),
									`/chat/${chatId}`,
								);
								// A new artifact (or version) opens beside the chat straight away.
								{
									const made = segments(e.message.content).filter(
										(p) => p.type === "artifact",
									);
									const newest = made.at(-1);
									if (newest?.type === "artifact") {
										void qc.invalidateQueries({ queryKey: ["artifact"] });
										void qc.invalidateQueries({ queryKey: ["artifacts"] });
										openArtifact(newest.id, newest.version);
									}
								}
								// Quill may save a memory note once the reply is in: look again
								// shortly so "Saved to memory" appears on this reply.
								for (const ms of [4000, 12000])
									setTimeout(
										() => void qc.invalidateQueries({ queryKey: key }),
										ms,
									);
								if (e.context) {
									lastContext.set(chatId, e.context);
									const cur = live.get(chatId);
									const rough =
										cur?.prompt !== undefined
											? cur.prompt + writtenTokens(cur)
											: 0;
									if (rough > 0 && e.context.used > 0) {
										lastScale = Math.min(
											2.5,
											Math.max(0.4, e.context.used / rough),
										);
										scale.set(chatId, lastScale);
									}
								}
								live.delete(chatId);
								emit();
								break;
							case "error":
								failure = { message: e.message, retryable: true };
								break;
						}
					},
					controller.signal,
				);
			} catch (err) {
				// A kid's time ran out: the app switches to "Quill is resting".
				if (err instanceof ApiError && err.code === "resting") {
					void qc.invalidateQueries({ queryKey: ["myTime"] });
					patch(chatId, { phase: "error", error: err.message });
					return;
				}
				failure = {
					message:
						err instanceof ApiError
							? err.message
							: "The reply stopped unexpectedly.",
					// Quill itself said no (a bad request, not signed in): don't repeat it.
					retryable: !(
						err instanceof ApiError &&
						err.status >= 400 &&
						err.status < 500 &&
						err.status !== 408 &&
						err.status !== 429
					),
				};
			}
			if (controller.signal.aborted) {
				// Stopped: the server saved what was written. Show the saved version.
				live.delete(chatId);
				emit();
				await qc.invalidateQueries({ queryKey: key });
				return;
			}
			if (!failure) {
				if (live.has(chatId)) {
					live.delete(chatId);
					emit();
				}
				return;
			}
			const wrote = !!live.get(chatId)?.text;
			if (failure.retryable && !wrote && attempt < AUTO_RETRIES) {
				// The message itself is saved: from now on just ask for the reply.
				if (saved) ask = null;
				patch(chatId, { phase: "retrying", reasoning: "", text: "" });
				await sleep(1500 * (attempt + 1), controller.signal);
				if (controller.signal.aborted) {
					live.delete(chatId);
					emit();
					await qc.invalidateQueries({ queryKey: key });
					return;
				}
				continue;
			}
			patch(chatId, { phase: "error", error: failure.message });
			void qc.invalidateQueries({ queryKey: key });
			return;
		}
	} finally {
		void qc.invalidateQueries({ queryKey: ["chats"] });
	}
}

/** Quiet tries before an error is shown. */
const AUTO_RETRIES = 2;

function sleep(ms: number, signal: AbortSignal) {
	return new Promise<void>((done) => {
		const t = setTimeout(done, ms);
		signal.addEventListener("abort", () => {
			clearTimeout(t);
			done();
		});
	});
}

export function clearError(chatId: string) {
	if (live.get(chatId)?.phase === "error") {
		live.delete(chatId);
		emit();
	}
}

/** A reply as one short line for a notification. */
function plain(md: string): string {
	return md
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/<artifact[\s\S]*?<\/artifact>/g, " ")
		.replace(/[#*_`>[\]()|-]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 160);
}
