import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type UsedMemory } from "#/lib/api";
import { useEscape, usePresence } from "#/lib/motion";
import { TOPIC_ICON, topicStyle } from "#/lib/topics";
import { C, Icon } from "./shell";

/** Memory notes have their own colour across Quill (the memory view uses it too). */
const VIOLET = {
	ink: "#5b45b0",
	soft: "#f3effc",
	line: "#e4dcf8",
	dot: "#7b61d1",
};
const GREEN = {
	ink: "#1f7a4d",
	soft: "#eaf7f0",
	line: "#cdebd9",
	dot: "#2f9e6a",
};

export type LearnedMemory = UsedMemory & { new?: boolean };

/**
 * Coloured chips on a reply: the notes Quill used ("Remembered") and the ones
 * it saved afterwards ("Saved to memory"). Tapping one shows the whole note.
 */
export function MemoryChips({
	used,
	learned,
	where,
}: {
	used?: UsedMemory[];
	learned?: LearnedMemory[];
	where: "top" | "bottom";
}) {
	const items =
		where === "top"
			? (used ?? []).map((u) => ({ ...u, kind: "used" as const }))
			: (learned ?? []).map((u) => ({ ...u, kind: "learned" as const }));
	if (items.length === 0) return null;
	return (
		<div
			className="q-rise"
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: 6,
				margin: where === "top" ? "0 0 10px" : "12px 0 0",
			}}
		>
			{items.map((it) => (
				<Chip key={`${it.kind}-${it.id}`} item={it} />
			))}
		</div>
	);
}

function Chip({
	item,
}: {
	item: LearnedMemory & { kind: "used" | "learned" };
}) {
	const [open, setOpen] = useState(false);
	const [up, setUp] = useState(false);
	const box = useRef<HTMLSpanElement>(null);
	const { mounted, state } = usePresence(open, 160);
	useEscape(open, () => setOpen(false));
	useEffect(() => {
		if (!open) return;
		const h = (e: PointerEvent) => {
			const t = e.target as Element;
			if (box.current?.contains(t) || t.closest?.("[data-mem-pop]")) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", h);
		return () => document.removeEventListener("pointerdown", h);
	}, [open]);
	// Each category has its own colour; older replies saved no category.
	const t = item.topic
		? topicStyle(item.topic)
		: item.kind === "used"
			? VIOLET
			: GREEN;
	const verb =
		item.kind === "used"
			? "Remembered"
			: item.new === false
				? "Updated memory"
				: "Saved to memory";
	return (
		<span ref={box} style={{ position: "relative", maxWidth: "100%" }}>
			<button
				type="button"
				className={`q-mem q-mem-${item.kind}${item.kind === "learned" ? " q-mem-new" : ""}`}
				onClick={() => {
					// Open upward when the message box would cover it.
					const r = box.current?.getBoundingClientRect();
					const dock = document
						.querySelector(".q-dock")
						?.getBoundingClientRect();
					const bottom = dock?.top ?? window.innerHeight;
					setUp(!!r && bottom - r.bottom < 300 && r.top > 300);
					setOpen(!open);
				}}
				aria-expanded={open}
				aria-label={`${verb}: ${item.title}. Show the note`}
				style={
					{
						"--mem": t.dot,
						"--mem-soft": t.soft,
						"--mem-line": t.line,
						display: "inline-flex",
						alignItems: "center",
						gap: 4,
						maxWidth: "100%",
						border: `1px solid ${t.line}`,
						color: t.ink,
						borderRadius: 999,
						padding: "4px 12px 4px 5px",
						fontSize: 13,
						cursor: "pointer",
						font: "inherit",
						lineHeight: 1.3,
					} as React.CSSProperties
				}
			>
				<span
					className="q-mem-node"
					style={{
						width: 20,
						height: 20,
						borderRadius: "50%",
						background: t.dot,
						display: "grid",
						placeItems: "center",
						flex: "none",
						position: "relative",
					}}
				>
					{item.kind === "learned" && item.topic && (
						<span
							aria-hidden="true"
							style={{
								position: "absolute",
								right: -3,
								top: -3,
								width: 10,
								height: 10,
								borderRadius: "50%",
								background: "#fff",
								display: "grid",
								placeItems: "center",
							}}
						>
							<svg
								width="8"
								height="8"
								viewBox="0 0 24 24"
								fill={t.dot}
								aria-hidden="true"
							>
								<path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z" />
							</svg>
						</span>
					)}
					{item.topic && TOPIC_ICON[item.topic] ? (
						<TopicIcon d={TOPIC_ICON[item.topic]} />
					) : item.kind === "used" ? (
						<Bulb />
					) : (
						<Spark />
					)}
				</span>
				<Strand />
				<span
					className="q-mem-verb"
					style={{ fontWeight: 500, opacity: 0.85, whiteSpace: "nowrap" }}
				>
					{verb}
				</span>
				<span
					style={{
						fontWeight: 600,
						minWidth: "4em",
						textAlign: "left",
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
					}}
				>
					{item.title}
				</span>
			</button>
			{mounted && (
				<NotePopover
					id={item.id}
					title={item.title}
					verb={verb}
					topic={item.topic}
					tone={t}
					up={up}
					state={state}
					onClose={() => setOpen(false)}
				/>
			)}
		</span>
	);
}

function NotePopover({
	id,
	title,
	verb,
	topic,
	tone,
	up,
	state,
	onClose,
}: {
	id: string;
	title: string;
	verb: string;
	topic?: string;
	tone: typeof VIOLET;
	up: boolean;
	state: "open" | "closed";
	onClose: () => void;
}) {
	const q = useQuery({
		queryKey: ["memory"],
		queryFn: api.memory,
		staleTime: 5_000,
	});
	const note = q.data?.notes.find((n) => n.id === id);
	const phone =
		typeof window !== "undefined" &&
		window.matchMedia("(max-width: 640px)").matches;
	const card = (
		<div
			role="dialog"
			data-mem-pop
			aria-label={title}
			className="q-pop q-mem-pop"
			data-state={state}
			style={{
				position: "absolute",
				...(up ? { bottom: "calc(100% + 8px)" } : { top: "calc(100% + 8px)" }),
				left: 0,
				zIndex: 30,
				width: "min(340px, calc(100vw - 32px))",
				background: "#fff",
				border: `1px solid ${C.line}`,
				borderRadius: 18,
				boxShadow:
					"0 18px 40px -12px rgba(20,20,30,.22), 0 2px 6px rgba(20,20,30,.06)",
				overflow: "hidden",
				transformOrigin: up ? "bottom left" : "top left",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					padding: "12px 14px",
					background: tone.soft,
					borderBottom: `1px solid ${tone.line}`,
				}}
			>
				<span style={{ flex: 1, minWidth: 0 }}>
					<span
						style={{
							display: "block",
							fontSize: 11.5,
							fontWeight: 600,
							letterSpacing: ".04em",
							textTransform: "uppercase",
							color: tone.ink,
							opacity: 0.8,
						}}
					>
						{verb}
						{(note?.topic ?? topic) &&
							` · ${topicStyle(note?.topic ?? topic).label}`}
					</span>
					<span
						style={{
							display: "block",
							fontSize: 15.5,
							fontWeight: 600,
							color: C.ink,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{note?.title ?? title}
					</span>
				</span>
				<button
					type="button"
					onClick={onClose}
					aria-label="Close"
					className="q-btn"
					style={{
						border: 0,
						background: "#fff8",
						width: 30,
						height: 30,
						borderRadius: "50%",
						display: "grid",
						placeItems: "center",
						cursor: "pointer",
						flex: "none",
					}}
				>
					{Icon.close({ size: 14, color: C.ink3, width: 2.2 })}
				</button>
			</div>
			<div
				style={{
					padding: "12px 14px 4px",
					fontSize: 14.5,
					lineHeight: 1.55,
					color: C.ink2,
				}}
			>
				{q.isLoading ? (
					<span style={{ color: C.quiet }}>Opening the note…</span>
				) : note ? (
					<>
						<p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{note.text}</p>
						<p style={{ margin: "10px 0 0", fontSize: 12.5, color: C.quiet }}>
							{note.source === "learned"
								? "Quill noted this"
								: "You wrote this"}
							{note.topic ? ` · ${note.topic}` : ""}
							{note.updated ? ` · ${ago(note.updated)}` : ""}
						</p>
					</>
				) : (
					<span style={{ color: C.quiet }}>
						This note has since been changed or forgotten.
					</span>
				)}
			</div>
			<Link
				to="/settings/memory"
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					margin: "10px 14px 14px",
					padding: "10px 12px",
					borderRadius: 12,
					background: C.paper,
					color: C.ink,
					fontSize: 14,
					fontWeight: 600,
					textDecoration: "none",
				}}
			>
				Everything Quill remembers about you
				<span aria-hidden="true">→</span>
			</Link>
		</div>
	);
	// On phones it's a sheet at the bottom of the screen, outside the chat.
	return phone ? createPortal(card, document.body) : card;
}

function ago(unix: number) {
	const s = Date.now() / 1000 - unix;
	if (s < 90) return "just now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	const d = Math.round(s / 86400);
	return d === 1 ? "yesterday" : `${d} days ago`;
}

/**
 * A short double helix between the note's icon and its words. A glowing pulse
 * runs along it: out of memory for "Remembered", into memory for "Saved".
 * The direction and colour come from the chip's CSS (.q-mem-used / -learned).
 */
function Strand() {
	const a =
		"M1 11C4.8 3.5 8.7 3.5 12.5 11S20.2 18.5 24 11S31.7 3.5 35.5 11S43.2 18.5 47 11";
	const b =
		"M1 11C4.8 18.5 8.7 18.5 12.5 11S20.2 3.5 24 11S31.7 18.5 35.5 11S43.2 3.5 47 11";
	return (
		<svg
			className="q-strand"
			width="48"
			height="22"
			viewBox="0 0 48 22"
			fill="none"
			aria-hidden="true"
			style={{ flex: "none", overflow: "visible" }}
		>
			<path className="q-strand-a" d={a} />
			<path className="q-strand-b" d={b} />
			<path className="q-strand-pulse" d={a} pathLength={100} />
			<path className="q-strand-pulse" d={b} pathLength={100} />
			<circle className="q-strand-bead q-bead-1" cx="12.5" cy="11" r="1.7" />
			<circle className="q-strand-bead q-bead-2" cx="24" cy="11" r="1.7" />
			<circle className="q-strand-bead q-bead-3" cx="35.5" cy="11" r="1.7" />
		</svg>
	);
}

function TopicIcon({ d }: { d: string }) {
	return (
		<svg
			width="12"
			height="12"
			viewBox="0 0 24 24"
			fill="none"
			stroke="#fff"
			strokeWidth="2.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={d} />
		</svg>
	);
}

function Bulb() {
	return (
		<svg
			width="12"
			height="12"
			viewBox="0 0 24 24"
			fill="none"
			stroke="#fff"
			strokeWidth="2.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" />
		</svg>
	);
}

function Spark() {
	return (
		<svg
			width="12"
			height="12"
			viewBox="0 0 24 24"
			fill="#fff"
			aria-hidden="true"
		>
			<path d="M12 2l1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9z" />
			<circle cx="19" cy="19" r="2" />
		</svg>
	);
}
