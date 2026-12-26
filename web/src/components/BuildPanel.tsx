// Beside the chat in Build: a website's live preview, or an app's changes.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "#/lib/api";
import { type Build, buildsApi } from "#/lib/builds";
import { useEscape, usePresence } from "#/lib/motion";
import { useLiveReply } from "#/lib/streams";
import { DiffCard } from "./ChangesPanel";
import { C, Icon } from "./shell";

const WIDE = "(min-width: 1000px)";

/** Whether there's room for the project beside the chat. */
export function useBeside() {
	const [wide, setWide] = useState(
		() => typeof window !== "undefined" && window.matchMedia(WIDE).matches,
	);
	useEffect(() => {
		const mq = window.matchMedia(WIDE);
		const h = () => setWide(mq.matches);
		mq.addEventListener("change", h);
		return () => mq.removeEventListener("change", h);
	}, []);
	return wide;
}

/** Tools that change what the page looks like. */
const CHANGES = ["write_file", "edit_file", "delete_file", "use_picture"];

/** Beside the chat on wide screens; over it, when asked for, on phones. */
export function BuildPanel({
	b,
	version,
	open,
	onClose,
}: {
	b: Build;
	/** Goes up when something other than a reply changed the project (Undo). */
	version: number;
	open: boolean;
	onClose: () => void;
}) {
	const beside = useBeside();
	const { mounted, state } = usePresence(beside || open, 260);
	useEscape(!beside && open, onClose);
	const { reply } = useLiveReply(b.chat_id);
	const done = (reply?.steps ?? []).filter(
		(s) => s.state === "done" && CHANGES.includes(s.tool),
	).length;
	if (!mounted) return null;
	const label = b.kind === "site" ? "Preview" : "Changes";
	const panel = (
		<aside
			aria-label={label}
			className={beside ? undefined : "q-art-sheet"}
			data-state={state}
			style={{
				display: "flex",
				flexDirection: "column",
				minHeight: 0,
				background: "var(--q-c-ffffff)",
				...(beside
					? { flex: "1.25 1 0", minWidth: 0, borderLeft: `1px solid ${C.line}` }
					: { position: "fixed", inset: 0, zIndex: 80 }),
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 8,
					minHeight: 56,
					boxSizing: "border-box",
					padding: beside
						? "8px 12px 8px 18px"
						: "max(8px, env(safe-area-inset-top)) 12px 8px 18px",
					borderBottom: `1px solid ${C.line}`,
				}}
			>
				<b style={{ fontWeight: 600, fontSize: 15, flex: 1 }}>{label}</b>
				{b.kind === "site" && !b.empty && (
					<a
						href={b.page}
						target="_blank"
						rel="noreferrer"
						className="q-row"
						style={{
							fontSize: 14,
							fontWeight: 600,
							color: C.ink,
							textDecoration: "none",
							borderRadius: 10,
							padding: "10px 12px",
						}}
					>
						Open in a new tab
					</a>
				)}
				{!beside && (
					<button
						type="button"
						onClick={onClose}
						aria-label="Back to the chat"
						className="q-row"
						style={{
							width: 44,
							height: 44,
							border: 0,
							borderRadius: 12,
							background: "none",
							display: "grid",
							placeItems: "center",
						}}
					>
						{Icon.close({ size: 20 })}
					</button>
				)}
			</div>
			{b.kind === "site" ? (
				<Preview b={b} version={`${version}.${done}`} working={!!reply} />
			) : (
				<Changes b={b} version={version} working={!!reply} />
			)}
		</aside>
	);
	return beside ? panel : createPortal(panel, document.body);
}

function Preview({
	b,
	version,
	working,
}: {
	b: Build;
	/** Differs after every change, and again when the reply ends. */
	version: string;
	working: boolean;
}) {
	// Several files often change in a row: show them together, a moment later.
	const [shown, setShown] = useState(version);
	useEffect(() => {
		const t = setTimeout(() => setShown(version), 700);
		return () => clearTimeout(t);
	}, [version]);
	if (b.empty)
		return (
			<Middle>
				{working
					? "Quill is making your page. It shows up here."
					: "Your page shows up here. Say what you want to make."}
			</Middle>
		);
	return (
		<iframe
			// A new key loads the page again.
			key={`${b.page}${shown}`}
			src={b.page}
			title={`Preview of ${b.name}`}
			sandbox="allow-scripts allow-modals"
			referrerPolicy="no-referrer"
			style={{
				flex: 1,
				minHeight: 0,
				width: "100%",
				border: 0,
				background: "#fff", // theme: keep (pages draw on white)
			}}
		/>
	);
}

function Changes({
	b,
	version,
	working,
}: {
	b: Build;
	version: number;
	working: boolean;
}) {
	const q = useQuery({
		queryKey: ["buildChanges", b.id, version],
		queryFn: () => buildsApi.changes(b.id),
		retry: false,
	});
	const qc = useQueryClient();
	const was = useRef(working);
	useEffect(() => {
		if (was.current && !working)
			void qc.invalidateQueries({ queryKey: ["buildChanges", b.id] });
		was.current = working;
	}, [working, b.id, qc]);
	const files = q.data?.files ?? [];
	if (q.isPending) return <Middle>Getting the code…</Middle>;
	if (q.isError)
		return (
			<Middle>
				{q.error instanceof ApiError
					? q.error.message
					: "Couldn't load the changes."}
			</Middle>
		);
	if (!files.length)
		return (
			<Middle>
				{working
					? "Quill is working on it. What changed shows up here."
					: "Nothing has changed yet. Say what you'd like to change."}
			</Middle>
		);
	return (
		<div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 12 }}>
			{files.map((f) => (
				<DiffCard
					key={f.path}
					path={f.path}
					added={f.adds}
					removed={f.dels}
					diff={f.patch.slice(Math.max(0, f.patch.indexOf("@@")))}
					startOpen={files.length <= 6}
				/>
			))}
		</div>
	);
}

function Middle({ children }: { children: ReactNode }) {
	return (
		<div
			style={{
				flex: 1,
				display: "grid",
				placeItems: "center",
				padding: 32,
				background: C.paper,
			}}
		>
			<p
				style={{
					margin: 0,
					maxWidth: 320,
					textAlign: "center",
					fontSize: 16,
					lineHeight: 1.5,
					color: C.quiet,
				}}
			>
				{children}
			</p>
		</div>
	);
}
