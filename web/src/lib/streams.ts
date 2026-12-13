import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
	ApiError,
	type Chat,
	type Message,
	streamReply,
	type UsedMemory,
} from "./api";

/**
 * Replies being written, kept outside React so a reply keeps streaming when
 * you switch chats, and so the new-chat page can hand off to the chat page.
 */
export interface LiveReply {
	phase: "sending" | "queued" | "waking" | "thinking" | "writing" | "error";
	place?: number;
	text: string;
	reasoning: string;
	memories?: UsedMemory[];
	error?: string;
	controller: AbortController;
}

const live = new Map<string, LiveReply>();
const lastContext = new Map<string, { used: number; size: number | null }>();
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
	return { reply: live.get(chatId), context: lastContext.get(chatId) };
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

	try {
		await streamReply(
			content === null ? `/chats/${chatId}/retry` : `/chats/${chatId}/messages`,
			content === null ? undefined : { content, files },
			(e) => {
				switch (e.type) {
					case "user_message":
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
					case "start":
						patch(chatId, { phase: "thinking" });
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
					case "delta": {
						const cur = live.get(chatId);
						if (cur)
							patch(chatId, { phase: "writing", text: cur.text + e.text });
						break;
					}
					case "done":
						appendMessage(e.message);
						if (e.context) lastContext.set(chatId, e.context);
						live.delete(chatId);
						emit();
						break;
					case "error":
						patch(chatId, { phase: "error", error: e.message });
						void qc.invalidateQueries({ queryKey: key });
						break;
				}
			},
			controller.signal,
		);
		if (controller.signal.aborted) {
			// Stopped: the server saved what was written. Show the saved version.
			live.delete(chatId);
			emit();
			await qc.invalidateQueries({ queryKey: key });
		} else if (live.get(chatId)?.phase !== "error") {
			live.delete(chatId);
			emit();
		}
	} catch (err) {
		// A kid's time ran out: the app switches to "Quill is resting".
		if (err instanceof ApiError && err.code === "resting")
			void qc.invalidateQueries({ queryKey: ["myTime"] });
		patch(chatId, {
			phase: "error",
			error:
				err instanceof ApiError
					? err.message
					: "The reply stopped unexpectedly.",
		});
		void qc.invalidateQueries({ queryKey: key });
	} finally {
		void qc.invalidateQueries({ queryKey: ["chats"] });
	}
}

export function clearError(chatId: string) {
	if (live.get(chatId)?.phase === "error") {
		live.delete(chatId);
		emit();
	}
}
