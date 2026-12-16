import { type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import type { MeshLink } from "#/lib/mesh";
import { ago } from "#/lib/server";

/** MeshChats pieces shared by My account, a kid's settings and the admin page. */

/** Radio waves: marks chats and replies that went over the mesh. */
export function MeshIcon({
	size = 14,
	color = C.quiet,
}: {
	size?: number;
	color?: string;
}) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke={color}
			strokeWidth="2"
			strokeLinecap="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="1.6" />
			<path d="M8.2 8.2a5.4 5.4 0 000 7.6M15.8 8.2a5.4 5.4 0 010 7.6M5.3 5.3a9.5 9.5 0 000 13.4M18.7 5.3a9.5 9.5 0 010 13.4" />
		</svg>
	);
}

export const meshQuietBtn = {
	border: "1px solid var(--q-c-dcdcd6)",
	background: "var(--q-c-ffffff)",
	borderRadius: 10,
	padding: "0 14px",
	minHeight: 42,
	color: C.ink,
	fontSize: 15,
} as const;

interface Linkable {
	enabled: boolean;
	links: MeshLink[];
}

/**
 * Linking radios by code: the links, a code while one is showing, and a note
 * once the new radio turns up (the list is checked every few seconds while a
 * code shows) or the code runs out.
 */
export function useMeshLinking<T extends Linkable>({
	queryKey,
	load,
	getCode,
	unlink,
}: {
	queryKey: QueryKey;
	load: () => Promise<T>;
	getCode: () => Promise<{ code: string; expires_in: number }>;
	unlink: (key: string) => Promise<unknown>;
}) {
	const qc = useQueryClient();
	const [code, setCode] = useState<{ code: string; until: number } | null>(
		null,
	);
	const [note, setNote] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const { data } = useQuery({
		queryKey,
		queryFn: load,
		refetchInterval: code ? 4000 : false,
	});
	// The radios linked when the code was made, to spot the new one.
	const [known, setKnown] = useState<Set<string> | null>(null);

	useEffect(() => {
		if (!code || !data || !known) return;
		if (data.links.some((l) => !known.has(l.key))) {
			setCode(null);
			setNote("Linked. Send the Quill node a question any time.");
		} else if (Date.now() > code.until) {
			setCode(null);
			setNote("That code ran out. Get a new one when you're ready.");
		}
	}, [code, data, known]);

	async function link() {
		setBusy(true);
		setNote(null);
		try {
			const r = await getCode();
			setKnown(new Set(data?.links.map((l) => l.key)));
			setCode({ code: r.code, until: Date.now() + r.expires_in * 1000 });
		} catch (e) {
			setNote(e instanceof ApiError ? e.message : "Couldn't get a code.");
		} finally {
			setBusy(false);
		}
	}
	async function remove(l: MeshLink) {
		setNote(null);
		try {
			await unlink(l.key);
			await qc.invalidateQueries({ queryKey });
		} catch (e) {
			setNote(e instanceof ApiError ? e.message : "Couldn't unlink it.");
		}
	}
	return { data, code, note, busy, link, remove };
}

/** The linked radios with Unlink buttons, then the code or a Link button. */
export function MeshLinks({
	links,
	code,
	busy,
	onLink,
	onUnlink,
}: {
	links: MeshLink[];
	code: { code: string } | null;
	busy: boolean;
	onLink: () => void;
	onUnlink: (l: MeshLink) => void;
}) {
	return (
		<div style={{ display: "grid", gap: 10 }}>
			{links.map((l) => (
				<div
					key={l.key}
					style={{
						display: "flex",
						gap: 10,
						alignItems: "center",
						flexWrap: "wrap",
					}}
				>
					<span style={{ fontSize: 15 }}>
						Radio{" "}
						<span style={{ fontFamily: "ui-monospace, monospace" }}>
							{l.key}
						</span>
					</span>
					<span style={{ fontSize: 13, color: C.quiet }}>
						{l.last_heard
							? `last heard ${ago(l.last_heard)}`
							: `linked ${ago(l.linked_at)}`}
					</span>
					<button
						type="button"
						className="q-btn"
						style={{ ...meshQuietBtn, minHeight: 36 }}
						onClick={() => onUnlink(l)}
						aria-label={`Unlink radio ${l.key}`}
					>
						Unlink
					</button>
				</div>
			))}
			{code ? (
				<output
					aria-live="polite"
					style={{
						display: "block",
						fontFamily: "ui-monospace, monospace",
						fontSize: 28,
						fontWeight: 600,
						letterSpacing: "0.15em",
						color: C.ink,
					}}
				>
					{code.code}
				</output>
			) : (
				<div>
					<button
						type="button"
						className="q-btn"
						style={meshQuietBtn}
						onClick={onLink}
						disabled={busy}
					>
						{links.length ? "Link another radio" : "Link a radio"}
					</button>
				</div>
			)}
		</div>
	);
}

/** What a reply's `mesh_sent` says: how many parts there were and how many arrived. */
export function parseMeshSent(
	raw: string | null | undefined,
): { parts: number; sent: number } | null {
	if (!raw) return null;
	try {
		const v = JSON.parse(raw) as { parts?: unknown; sent?: unknown };
		if (typeof v.parts === "number" && typeof v.sent === "number")
			return { parts: v.parts, sent: v.sent };
	} catch {}
	return null;
}
