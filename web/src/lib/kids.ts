// Parents looking after the kids, and the kid's side of it (notes, reads).
import { type Chat, type Message, request, type User } from "./api";

export interface Notice {
	id: string;
	chat_id: string | null;
	message_id: string | null;
	kind: "personal" | "upset" | "unsafe" | string;
	summary: string;
	created_at: number;
	resolved_at: number | null;
}

export interface KidWeek {
	user: User;
	chats: number;
	used_seconds: number;
	allowed_seconds: number;
	made: number;
	topics: string[];
	notices: Notice[];
}

export interface KidChat {
	id: string;
	title: string;
	updated_at: number;
	noticed: boolean;
	made: boolean;
	/** Started from a MeshCore radio. */
	via_mesh?: boolean;
}

export interface KidNote {
	id: string;
	from_name: string | null;
	from_color: string | null;
	text: string;
	created_at: number;
	seen_at: number | null;
	hearted_at: number | null;
}

export interface Care {
	goals: string[];
	steer_away: string;
	safety: boolean;
	artifacts: boolean;
	share: "ask" | "off";
}

export const kidsApi = {
	overview: () => request<{ kids: KidWeek[] }>("GET", "/kids"),
	chats: (id: string) =>
		request<{ kid: User; chats: KidChat[] }>("GET", `/kids/${id}/chats`),
	read: (id: string, chat: string) =>
		request<{ chat: Chat; messages: Message[]; notices: Notice[] }>(
			"GET",
			`/kids/${id}/chats/${chat}`,
		),
	resolve: (notice: string) =>
		request<{ ok: true }>("POST", `/kids/notices/${notice}/resolve`),
	notes: (id: string) =>
		request<{ notes: KidNote[] }>("GET", `/kids/${id}/notes`),
	addNote: (id: string, text: string, quill_hint?: string) =>
		request<{ notes: KidNote[] }>("POST", `/kids/${id}/notes`, {
			text,
			quill_hint,
		}),
	care: (id: string) => request<{ care: Care }>("GET", `/kids/${id}/care`),
	saveCare: (id: string, care: Care) =>
		request<{ care: Care }>("PUT", `/kids/${id}/care`, care),
	// The kid's side.
	myNotes: () => request<{ notes: KidNote[] }>("GET", "/notes/me"),
	noteAction: (id: string, action: "seen" | "heart") =>
		request<{ ok: true }>("POST", `/notes/${id}`, { action }),
	myReads: () =>
		request<{ reads: Record<string, { name: string; at: number }[]> }>(
			"GET",
			"/chats/reads",
		),
};

/** "3h 10m", "45m". */
export function hoursMinutes(seconds: number) {
	const m = Math.round(seconds / 60);
	if (m < 60) return `${m}m`;
	return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

export function shortDay(t: number) {
	const d = new Date(t * 1000);
	const today = new Date();
	if (d.toDateString() === today.toDateString())
		return d.toLocaleTimeString(undefined, {
			hour: "numeric",
			minute: "2-digit",
		});
	const days = (today.getTime() - d.getTime()) / 86_400_000;
	if (days < 6) return d.toLocaleDateString(undefined, { weekday: "short" });
	return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export const NOTICE_LABEL: Record<string, string> = {
	personal: "Personal details",
	upset: "Seemed upset",
	unsafe: "Something unsafe",
};

/** A list of names: "Emma", "Emma and Leo", "Emma, Leo and Kit". */
export function names(list: string[]) {
	if (list.length <= 1) return list[0] ?? "";
	return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

import { useQuery } from "@tanstack/react-query";

/** For a kid: who has read each of their chats. */
export function useReads(enabled: boolean) {
	return useQuery({
		queryKey: ["myReads"],
		queryFn: kidsApi.myReads,
		enabled,
		staleTime: 60_000,
	}).data?.reads;
}
