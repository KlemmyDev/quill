import { useSyncExternalStore } from "react";
import kitCss from "#/kit/kit.css?raw";
import kitJs from "#/kit/kit.js?raw";
import { request } from "./api";

export type ArtifactKind = "html" | "markdown" | "svg";

export interface Artifact {
	id: string;
	chat_id: string | null;
	title: string;
	kind: ArtifactKind;
	created_at: number;
	updated_at: number;
	versions: number;
	share_state: "pending" | "shared" | null;
	share_allow_copy: boolean;
	share_follow: boolean;
	shared_at: number | null;
	shared_with: string[];
	copied_from: string | null;
}

export interface Person {
	id: string;
	display_name: string;
	color: string;
	role: "admin" | "parent" | "kid";
}

export type ShelfItem = Artifact & {
	owner: Person;
	mine: boolean;
	new: boolean;
	shelf_version: number;
	shared_with_names: string[];
	/** Shared with me (or mine). False when a parent sees it as a parent. */
	for_me: boolean;
};

export type ShelfDetail = ShelfItem & {
	content: string;
	version_at: number;
	can_manage: boolean;
};

export const shelfApi = {
	family: () => request<Person[]>("GET", "/family"),
	list: () =>
		request<{ items: ShelfItem[]; requests: ShelfItem[] }>("GET", "/shelf"),
	get: (id: string, peek = false) =>
		request<ShelfDetail>("GET", `/shelf/${id}${peek ? "?peek=1" : ""}`),
	share: (
		id: string,
		body: { with: string[]; allow_copy: boolean; follow: boolean },
	) =>
		request<{ state: "pending" | "shared" }>(
			"PUT",
			`/artifacts/${id}/share`,
			body,
		),
	unshare: (id: string) =>
		request<{ ok: true }>("DELETE", `/artifacts/${id}/share`),
	approve: (id: string) =>
		request<{ ok: true }>("POST", `/artifacts/${id}/share/approve`),
	copy: (id: string) =>
		request<{ id: string }>("POST", `/artifacts/${id}/copy`),
};

export interface ArtifactVersion {
	version: number;
	content: string;
	message_id: string | null;
	created_at: number;
}

export type ArtifactDetail = Artifact & {
	chat_title: string | null;
	history: ArtifactVersion[];
};

export const artifactsApi = {
	list: () => request<{ artifacts: Artifact[] }>("GET", "/artifacts"),
	get: (id: string) => request<ArtifactDetail>("GET", `/artifacts/${id}`),
	rename: (id: string, title: string) =>
		request<{ ok: true }>("PATCH", `/artifacts/${id}`, { title }),
	remove: (id: string) => request<{ ok: true }>("DELETE", `/artifacts/${id}`),
};

export const frameUrl = (id: string, v: number) =>
	`/api/artifacts/${encodeURIComponent(id)}/v/${v}/frame`;

/**
 * The page handed straight to a sandboxed frame (no request, so no cookies
 * and nothing to fetch). A CSP is written in first: no network at all.
 */
const FRAME_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
	"img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; " +
	"form-action 'none'; base-uri 'none'";
const HEAD = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1">`;
/** Quill Kit: styles and helpers every page gets (see src/kit). */
const KIT = `<style>${kitCss}</style><script>${kitJs}</script>`;

export function frameDoc(kind: ArtifactKind, content: string): string {
	if (kind === "svg")
		return `<!doctype html><html><head>${HEAD}<style>html,body{margin:0;height:100%;display:grid;place-items:center;background:#fff}svg{max-width:100%;max-height:100vh;height:auto}</style></head><body>${content}</body></html>`;
	const doctype = content.match(/^\s*<!doctype[^>]*>/i);
	const rest = doctype ? content.slice(doctype[0].length) : content;
	if (/^\s*<html[\s>]/i.test(rest) || /<head[\s>]/i.test(rest)) {
		// Ours goes before anything of the page's, so it applies to every script.
		return `<!doctype html>${HEAD}${KIT}${rest}`;
	}
	return `<!doctype html><html><head>${HEAD}${KIT}</head><body>${rest}</body></html>`;
}

export const KIND_LABEL: Record<ArtifactKind, string> = {
	html: "Interactive page",
	markdown: "Document",
	svg: "Picture",
};

/** A saved reply split into text and the artifacts in it. */
export type Segment =
	| { type: "text"; text: string }
	| { type: "artifact"; id: string; version: number }
	| { type: "building"; title: string; chars: number; done: boolean };

const MARKER = /\[\[artifact:([^\]:]+):(\d+)\]\]/g;

export function segments(text: string): Segment[] {
	const out: Segment[] = [];
	let at = 0;
	for (const m of text.matchAll(MARKER)) {
		const before = text.slice(at, m.index);
		if (before.trim()) out.push({ type: "text", text: before });
		out.push({ type: "artifact", id: m[1], version: Number(m[2]) });
		at = (m.index ?? 0) + m[0].length;
	}
	const rest = text.slice(at);
	if (rest.trim()) out.push({ type: "text", text: rest });
	return out;
}

/** While a reply streams: hide the raw page and show a "building" card. */
export function liveSegments(text: string): Segment[] {
	const out: Segment[] = [];
	let rest = text;
	for (;;) {
		const i = rest.search(/<artifact[\s>]/i);
		if (i < 0) {
			// Hold back a half-typed "<artif…" so it doesn't flash up.
			const tail = rest.match(/<a?r?t?i?f?a?c?t?$/i);
			const show = tail ? rest.slice(0, tail.index) : rest;
			if (show.trim()) out.push({ type: "text", text: show });
			return out;
		}
		const before = rest.slice(0, i);
		if (before.trim()) out.push({ type: "text", text: before });
		const tagEnd = rest.indexOf(">", i);
		const tag = tagEnd < 0 ? rest.slice(i) : rest.slice(i, tagEnd + 1);
		const title =
			tag.match(/title\s*=\s*["']([^"']*)/i)?.[1] || "Something new";
		const close = rest.toLowerCase().indexOf("</artifact>", i);
		const body =
			tagEnd < 0 ? "" : rest.slice(tagEnd + 1, close < 0 ? undefined : close);
		out.push({ type: "building", title, chars: body.length, done: close >= 0 });
		if (close < 0) return out;
		rest = rest.slice(close + "</artifact>".length);
	}
}

/** The artifact open in the side panel, kept outside React so any card can open it. */
type Open = { id: string; version: number } | null;
let open: Open = null;
const listeners = new Set<() => void>();

export function openArtifact(id: string, version: number) {
	open = { id, version };
	for (const l of listeners) l();
}

export function closeArtifact() {
	open = null;
	for (const l of listeners) l();
}

export function useOpenArtifact(): Open {
	return useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		() => open,
		() => null,
	);
}

/** "Make an artifact" is a one-shot switch on the next message. */
let makeNext = false;
export function setMakeArtifact(on: boolean) {
	makeNext = on;
}
export function takeMakeArtifact() {
	const v = makeNext;
	makeNext = false;
	return v;
}
