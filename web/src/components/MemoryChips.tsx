import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { api, type UsedMemory } from "#/lib/api";
import { useEscape, usePresence } from "#/lib/motion";
import { TOPIC_ICON, topicStyle } from "#/lib/topics";
import { C, Icon } from "./shell";

/** Memory notes have their own colour across Quill (the memory view uses it too). */
const VIOLET = {
	ink: "var(--q-c-5b45b0)",
	soft: "var(--q-c-f3effc)",
	line: "var(--q-c-e4dcf8)",
	dot: "var(--q-c-7b61d1)",
};
const GREEN = {
	ink: "var(--q-c-1f7a4d)",
	soft: "var(--q-c-eaf7f0)",
	line: "var(--q-c-cdebd9)",
	dot: "var(--q-c-2f9e6a)",
};

export type LearnedMemory = UsedMemory & { new?: boolean };
type Tone = typeof VIOLET;

/** Each category has its own colour; older replies saved no category. */
function toneOf(topic: string | undefined, kind: "used" | "learned"): Tone {
	return topic ? topicStyle(topic) : kind === "used" ? VIOLET : GREEN;
}

/** The colours that turn around an aura's edge, as conic-gradient stops. */
function auraStops(tones: Tone[]) {
	const dots = [...new Set(tones.map((t) => t.dot))];
	if (dots.length === 1) return `${dots[0]}, ${tones[0].line}, ${dots[0]}`;
	return [...dots, dots[0]].join(", ");
}

/**
 * Memory on a reply, as glowing capsules. At the top, one capsule for the
 * notes Quill used ("Remembered 3 things"), which opens into the list; at the
 * bottom, one per note it saved afterwards. Any note opens in full on a tap.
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
	if (where === "top") {
		const items = used ?? [];
		if (items.length === 0) return null;
		return (
			<div className="q-rise q-mem-row" style={{ margin: "0 0 12px" }}>
				{items.length === 1 ? (
					<AuraNote item={items[0]} kind="used" />
				) : (
					<Recall items={items} />
				)}
			</div>
		);
	}
	const items = learned ?? [];
	if (items.length === 0) return null;
	return (
		<div
			className="q-rise q-mem-row"
			style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "14px 0 0" }}
		>
			{items.map((it) => (
				<AuraNote key={it.id} item={it} kind="learned" />
			))}
		</div>
	);
}

/** Open/close for a note's popup, shared by the capsules and the list chips. */
function useNotePop() {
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
	function toggle() {
		// Open upward when the message box would cover it.
		const r = box.current?.getBoundingClientRect();
		const dock = document.querySelector(".q-dock")?.getBoundingClientRect();
		const bottom = dock?.top ?? window.innerHeight;
		setUp(!!r && bottom - r.bottom < 300 && r.top > 300);
		setOpen(!open);
	}
	return { open, setOpen, up, box, mounted, state, toggle };
}

function Dot({
	item,
	tone,
	kind,
	overlap,
	ring,
}: {
	item: LearnedMemory;
	tone: Tone;
	kind: "used" | "learned";
	overlap?: boolean;
	ring?: boolean;
}) {
	return (
		<span
			aria-hidden="true"
			className={ring ? "q-aura-ring" : undefined}
			style={
				{
					"--mem": tone.dot,
					width: 24,
					height: 24,
					borderRadius: "50%",
					background: tone.dot,
					display: "grid",
					placeItems: "center",
					flex: "none",
					boxShadow: "0 0 0 2px var(--q-c-ffffff)",
					marginLeft: overlap ? -7 : 0,
					position: "relative",
				} as React.CSSProperties
			}
		>
			{item.topic && TOPIC_ICON[item.topic] ? (
				<TopicIcon d={TOPIC_ICON[item.topic]} />
			) : kind === "used" ? (
				<Bulb />
			) : (
				<Spark />
			)}
		</span>
	);
}

/** The notes Quill used, gathered into one capsule that opens into a list. */
function Recall({ items }: { items: UsedMemory[] }) {
	const [open, setOpen] = useState(false);
	const box = useRef<HTMLDivElement>(null);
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
	const tones = items.map((i) => toneOf(i.topic, "used"));
	const n = items.length;
	const preview =
		n === 2
			? `${items[0].title}, ${items[1].title}`
			: `${items[0].title}, ${items[1].title} +${n - 2}`;
	return (
		<div
			ref={box}
			className={`q-recall${open ? " is-open" : ""}`}
			style={{ position: "relative", display: "inline-flex", maxWidth: "100%" }}
		>
			<button
				type="button"
				className="q-aura"
				aria-expanded={open}
				aria-label={`Remembered ${n} things: ${items.map((i) => i.title).join(", ")}. ${open ? "Hide" : "Show"} them`}
				onClick={() => setOpen(!open)}
				style={{ "--aura": auraStops(tones) } as React.CSSProperties}
			>
				<span className="q-aura-edge" aria-hidden="true" />
				<span className="q-aura-in">
					<span style={{ display: "flex", flex: "none" }}>
						{items.slice(0, 3).map((it, i) => (
							<Dot
								key={it.id}
								item={it}
								tone={tones[i]}
								kind="used"
								overlap={i > 0}
							/>
						))}
					</span>
					<span style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
						Remembered {n} things
					</span>
					<span className="q-aura-preview">{preview}</span>
				</span>
			</button>
			<div className="q-peek">
				{items.map((it, i) => (
					<NoteChip key={it.id} item={it} tone={tones[i]} />
				))}
			</div>
		</div>
	);
}

/** One note in the Recall list; tapping it shows the whole note. */
function NoteChip({ item, tone }: { item: UsedMemory; tone: Tone }) {
	const pop = useNotePop();
	return (
		<span ref={pop.box} style={{ position: "relative", maxWidth: "100%" }}>
			<button
				type="button"
				className="q-note-chip"
				aria-expanded={pop.open}
				aria-label={`${item.title}. Show the note`}
				onClick={pop.toggle}
				style={
					{
						"--mem": tone.dot,
						"--mem-line": tone.line,
						background: tone.soft,
						color: tone.ink,
						border: `1px solid ${tone.line}`,
					} as React.CSSProperties
				}
			>
				<span
					aria-hidden="true"
					style={{
						width: 8,
						height: 8,
						borderRadius: "50%",
						background: tone.dot,
						flex: "none",
					}}
				/>
				<span
					style={{
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
					}}
				>
					{item.title}
				</span>
			</button>
			{pop.mounted && (
				<NotePopover
					id={item.id}
					title={item.title}
					verb="Remembered"
					topic={item.topic}
					tone={tone}
					up={pop.up}
					anchor={pop.box}
					state={pop.state}
					onClose={() => pop.setOpen(false)}
				/>
			)}
		</span>
	);
}

/** A capsule for one note: one Quill used, or one it saved after the reply. */
function AuraNote({
	item,
	kind,
}: {
	item: LearnedMemory;
	kind: "used" | "learned";
}) {
	const pop = useNotePop();
	const tone = toneOf(item.topic, kind);
	const verb =
		kind === "used"
			? "Remembered"
			: item.new === false
				? "Updated memory"
				: "Saved to memory";
	return (
		<span
			ref={pop.box}
			style={{ position: "relative", display: "inline-flex", maxWidth: "100%" }}
		>
			<button
				type="button"
				className="q-aura"
				aria-expanded={pop.open}
				aria-label={`${verb}: ${item.title}. Show the note`}
				onClick={pop.toggle}
				style={{ "--aura": auraStops([tone]) } as React.CSSProperties}
			>
				<span className="q-aura-edge" aria-hidden="true" />
				<span className="q-aura-in" style={{ color: tone.ink }}>
					<Dot item={item} tone={tone} kind={kind} ring={kind === "learned"} />
					<span
						className="q-aura-verb"
						style={{ opacity: 0.8, whiteSpace: "nowrap" }}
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
				</span>
			</button>
			{pop.mounted && (
				<NotePopover
					id={item.id}
					title={item.title}
					verb={verb}
					topic={item.topic}
					tone={tone}
					up={pop.up}
					anchor={pop.box}
					state={pop.state}
					onClose={() => pop.setOpen(false)}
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
	anchor,
	state,
	onClose,
}: {
	id: string;
	title: string;
	verb: string;
	topic?: string;
	tone: typeof VIOLET;
	up: boolean;
	anchor: RefObject<HTMLElement | null>;
	state: "open" | "closed";
	onClose: () => void;
}) {
	// It lives on the page, not inside the chat, so the chat's scrolling and
	// the message box can't clip or cover it. Follow the chip as it moves.
	const [at, setAt] = useState<DOMRect | null>(null);
	useLayoutEffect(() => {
		const measure = () =>
			setAt(anchor.current?.getBoundingClientRect() ?? null);
		measure();
		window.addEventListener("scroll", measure, true);
		window.addEventListener("resize", measure);
		return () => {
			window.removeEventListener("scroll", measure, true);
			window.removeEventListener("resize", measure);
		};
	}, [anchor]);
	const width = Math.min(
		340,
		(typeof window !== "undefined" ? window.innerWidth : 372) - 32,
	);
	const q = useQuery({
		queryKey: ["memory"],
		queryFn: api.memory,
		staleTime: 5_000,
	});
	const note = q.data?.notes.find((n) => n.id === id);
	const card = (
		<div
			role="dialog"
			data-mem-pop
			aria-label={title}
			className="q-pop q-mem-pop"
			data-state={state}
			style={{
				position: "fixed",
				...(up
					? { bottom: at ? window.innerHeight - at.top + 8 : 0 }
					: { top: at ? at.bottom + 8 : 0 }),
				left: at
					? Math.max(16, Math.min(at.left, window.innerWidth - width - 16))
					: 16,
				zIndex: 60,
				width,
				visibility: at ? undefined : "hidden",
				background: "var(--q-c-ffffff)",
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
						background: "var(--q-c-ffffff88)",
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
	// On phones it's a sheet at the bottom of the screen (see styles.css).
	return createPortal(card, document.body);
}

function ago(unix: number) {
	const s = Date.now() / 1000 - unix;
	if (s < 90) return "just now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	const d = Math.round(s / 86400);
	return d === 1 ? "yesterday" : `${d} days ago`;
}

function TopicIcon({ d }: { d: string }) {
	return (
		<svg
			width="12"
			height="12"
			viewBox="0 0 24 24"
			fill="none"
			stroke="var(--q-c-ffffff)"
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
			stroke="var(--q-c-ffffff)"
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
			fill="var(--q-c-ffffff)"
			aria-hidden="true"
		>
			<path d="M12 2l1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9z" />
			<circle cx="19" cy="19" r="2" />
		</svg>
	);
}
