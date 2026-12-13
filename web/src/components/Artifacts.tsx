import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
	type Artifact,
	type ArtifactDetail,
	type ArtifactKind,
	artifactsApi,
	closeArtifact,
	frameDoc,
	KIND_LABEL,
	openArtifact,
	type Segment,
	shelfApi,
	useOpenArtifact,
} from "#/lib/artifacts";
import { useEscape, usePresence } from "#/lib/motion";
import { Markdown } from "./Messages";
import { ShareDialog } from "./Sharing";
import { C, Icon } from "./shell";

/** Each kind of artifact has its own tile colour. */
export const KIND_TONE: Record<ArtifactKind, { bg: string; ink: string }> = {
	html: { bg: "var(--q-c-fdf1e7)", ink: "var(--q-c-c2611f)" },
	markdown: { bg: "var(--q-c-ebf3fd)", ink: "var(--q-c-1d5fb8)" },
	svg: { bg: "var(--q-c-f3effc)", ink: "var(--q-c-5b45b0)" },
};

export function KindIcon({
	kind,
	size = 20,
}: {
	kind: ArtifactKind;
	size?: number;
}) {
	const t = KIND_TONE[kind];
	const d =
		kind === "markdown"
			? "M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5"
			: kind === "svg"
				? "M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15.5 9.5a1 1 0 1 0 0-.1"
				: "M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14";
	return (
		<span
			aria-hidden="true"
			style={{
				width: size * 2,
				height: size * 2,
				borderRadius: size * 0.6,
				background: t.bg,
				display: "grid",
				placeItems: "center",
				flex: "none",
			}}
		>
			<svg
				width={size}
				height={size}
				viewBox="0 0 24 24"
				fill="none"
				stroke={t.ink}
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<path d={d} />
			</svg>
		</span>
	);
}

/** A reply's text with its artifacts shown as cards. */
export function RichText({
	parts,
	skills,
}: {
	parts: Segment[];
	skills?: string[];
}) {
	return (
		<>
			{parts.map((p, i) =>
				p.type === "text" ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: parts keep their order
					<Markdown key={i} text={p.text} />
				) : p.type === "artifact" ? (
					<ArtifactCard
						key={`${p.id}-${p.version}`}
						id={p.id}
						version={p.version}
					/>
				) : (
					<BuildingCard
						// biome-ignore lint/suspicious/noArrayIndexKey: parts keep their order
						key={i}
						title={p.title}
						chars={p.chars}
						done={p.done}
						skills={skills}
					/>
				),
			)}
		</>
	);
}

const card = {
	display: "flex",
	alignItems: "center",
	gap: 14,
	width: "100%",
	maxWidth: 440,
	margin: "12px 0",
	padding: "12px 14px",
	borderRadius: 18,
	border: `1px solid ${C.line}`,
	background: "var(--q-c-ffffff)",
	textAlign: "left" as const,
	font: "inherit",
	color: C.ink,
};

export function ArtifactCard({ id, version }: { id: string; version: number }) {
	const q = useQuery({
		queryKey: ["artifact", id],
		queryFn: () => artifactsApi.get(id),
		staleTime: 30_000,
	});
	const openNow = useOpenArtifact();
	const active = openNow?.id === id;
	if (q.isError)
		return (
			<div style={{ ...card, color: C.quiet, fontSize: 14 }}>
				This artifact was deleted.
			</div>
		);
	const a = q.data;
	return (
		<button
			type="button"
			className="q-btn q-rise q-art-card"
			onClick={() => openArtifact(id, version)}
			style={{
				...card,
				cursor: "pointer",
				borderColor: active ? C.ink : C.line,
				boxShadow: active
					? `0 0 0 1px ${C.ink}`
					: "0 1px 2px rgba(20,20,30,.04)",
			}}
		>
			<KindIcon kind={a?.kind ?? "html"} />
			<span style={{ flex: 1, minWidth: 0 }}>
				<span
					style={{
						display: "block",
						fontWeight: 600,
						fontSize: 15.5,
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
					}}
				>
					{a?.title ?? "Opening…"}
				</span>
				<span
					style={{
						display: "block",
						fontSize: 13,
						color: C.quiet,
						marginTop: 1,
					}}
				>
					{a ? `${KIND_LABEL[a.kind]} · v${version}` : " "}
				</span>
			</span>
			<span
				style={{
					fontSize: 13.5,
					fontWeight: 600,
					padding: "7px 12px",
					borderRadius: 999,
					background: active ? C.ink : C.wash,
					color: active ? "var(--q-c-ffffff)" : C.ink,
					flex: "none",
				}}
			>
				{active ? "Open" : "Open"}
			</span>
		</button>
	);
}

function BuildingCard({
	title,
	chars,
	done,
	skills,
}: {
	title: string;
	chars: number;
	done: boolean;
	skills?: string[];
}) {
	// A rough sense of progress: most pages Quill writes are a few thousand characters.
	const pct = done ? 100 : Math.min(92, Math.round((chars / 6000) * 100));
	return (
		<div
			className="q-rise"
			style={{
				...card,
				flexDirection: "column",
				alignItems: "stretch",
				gap: 10,
			}}
		>
			<div style={{ display: "flex", alignItems: "center", gap: 14 }}>
				<span className="q-art-spark">
					<KindIcon kind="html" />
				</span>
				<span style={{ flex: 1, minWidth: 0 }}>
					<span style={{ display: "block", fontWeight: 600, fontSize: 15.5 }}>
						{title}
					</span>
					<span style={{ display: "block", fontSize: 13, color: C.quiet }}>
						{done
							? "Saving…"
							: `Building it · ${Math.max(1, Math.round(chars / 1000))}k characters`}
					</span>
				</span>
			</div>
			<span
				style={{
					height: 4,
					borderRadius: 4,
					background: C.wash,
					overflow: "hidden",
				}}
			>
				<span
					style={{
						display: "block",
						height: "100%",
						width: `${pct}%`,
						borderRadius: 4,
						background:
							"linear-gradient(90deg,var(--q-c-e07a2e),var(--q-c-f2b04a))",
						transition: "width .4s var(--q-ease)",
					}}
				/>
			</span>
			{!!skills?.length && (
				<span
					style={{
						display: "flex",
						flexWrap: "wrap",
						gap: 6,
						alignItems: "center",
					}}
					title="Design and writing guides Quill is following for this"
				>
					<span style={{ fontSize: 12, color: C.quiet }}>Following</span>
					{skills.map((s) => (
						<span key={s} className="q-skill-pill">
							{s}
						</span>
					))}
				</span>
			)}
		</div>
	);
}

/** Preview, code or document view of one version. */
export function ArtifactBody({
	a,
	version,
	view,
}: {
	a: ArtifactDetail;
	version: number;
	view: "preview" | "code";
}) {
	const v = a.history.find((h) => h.version === version) ?? a.history.at(-1);
	if (!v) return null;
	if (view === "code")
		return (
			<pre
				style={{
					margin: 0,
					height: "100%",
					overflow: "auto",
					padding: "16px 18px",
					background: "var(--q-c-1d1d1b)",
					color: "var(--q-c-e9e7e1)",
					fontSize: 12.5,
					lineHeight: 1.55,
					fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
					whiteSpace: "pre-wrap",
					wordBreak: "break-word",
				}}
			>
				{v.content}
			</pre>
		);
	if (a.kind === "markdown")
		return (
			<div
				style={{
					height: "100%",
					overflow: "auto",
					padding: "22px 26px",
					background: "var(--q-c-ffffff)",
				}}
			>
				<div
					style={{
						maxWidth: 720,
						margin: "0 auto",
						fontSize: 16,
						lineHeight: 1.65,
					}}
				>
					<Markdown text={v.content} />
				</div>
			</div>
		);
	return (
		<iframe
			key={`${a.id}-${v.version}`}
			title={a.title}
			srcDoc={frameDoc(a.kind, v.content)}
			// No same-origin: the page can't see Quill, its cookies or the network.
			sandbox="allow-scripts allow-modals"
			referrerPolicy="no-referrer"
			style={{
				border: 0,
				width: "100%",
				height: "100%",
				background: "var(--q-c-ffffff)",
				display: "block",
			}}
		/>
	);
}

function Seg({
	value,
	onChange,
}: {
	value: "preview" | "code";
	onChange: (v: "preview" | "code") => void;
}) {
	return (
		<span
			role="tablist"
			aria-label="View"
			style={{
				display: "inline-flex",
				background: C.wash,
				borderRadius: 999,
				padding: 3,
			}}
		>
			{(["preview", "code"] as const).map((v) => (
				<button
					key={v}
					type="button"
					role="tab"
					aria-selected={value === v}
					onClick={() => onChange(v)}
					style={{
						border: 0,
						borderRadius: 999,
						padding: "5px 12px",
						fontSize: 13,
						fontWeight: 600,
						cursor: "pointer",
						font: "inherit",
						background: value === v ? "var(--q-c-ffffff)" : "transparent",
						color: value === v ? C.ink : C.quiet,
						boxShadow: value === v ? "0 1px 3px rgba(20,20,30,.12)" : "none",
					}}
				>
					{v === "preview" ? "Preview" : "Code"}
				</button>
			))}
		</span>
	);
}

/** "v2 of 3" with arrows to step through versions. */
export function VersionStepper({
	version,
	count,
	onChange,
}: {
	version: number;
	count: number;
	onChange: (v: number) => void;
}) {
	if (count <= 1)
		return (
			<span style={{ fontSize: 13, color: C.quiet, padding: "0 6px" }}>v1</span>
		);
	const btn = (dir: -1 | 1) => (
		<button
			type="button"
			className="q-btn"
			aria-label={dir < 0 ? "Older version" : "Newer version"}
			disabled={dir < 0 ? version <= 1 : version >= count}
			onClick={() => onChange(version + dir)}
			style={{
				border: 0,
				background: "none",
				width: 28,
				height: 28,
				borderRadius: "50%",
				display: "grid",
				placeItems: "center",
				cursor: "pointer",
				opacity: (dir < 0 ? version <= 1 : version >= count) ? 0.3 : 1,
			}}
		>
			<svg
				width="14"
				height="14"
				viewBox="0 0 24 24"
				fill="none"
				stroke={C.ink}
				strokeWidth="2.4"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<path d={dir < 0 ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} />
			</svg>
		</button>
	);
	return (
		<span style={{ display: "inline-flex", alignItems: "center" }}>
			{btn(-1)}
			<span
				className="q-stepper-label"
				style={{
					fontSize: 13,
					fontWeight: 600,
					minWidth: 54,
					textAlign: "center",
					fontVariantNumeric: "tabular-nums",
				}}
			>
				v{version}
				<span className="q-hide-phone"> of {count}</span>
			</span>
			{btn(1)}
		</span>
	);
}

/**
 * The open artifact beside the chat. Docked on wide screens; on phones and
 * narrow windows it slides up over the chat.
 */
export function ArtifactPanel() {
	const open = useOpenArtifact();
	const [docked, setDocked] = useState(
		() =>
			typeof window !== "undefined" &&
			window.matchMedia("(min-width: 1100px)").matches,
	);
	useEffect(() => {
		const mq = window.matchMedia("(min-width: 1100px)");
		const h = () => setDocked(mq.matches);
		mq.addEventListener("change", h);
		return () => mq.removeEventListener("change", h);
	}, []);
	// Close when leaving the chat page.
	useEffect(() => () => closeArtifact(), []);
	const { mounted, state } = usePresence(!!open, 260);
	useEscape(!!open, closeArtifact);
	const [last, setLast] = useState(open);
	useEffect(() => {
		if (open) setLast(open);
	}, [open]);
	const shown = open ?? last;
	if (!mounted || !shown) return null;
	const panel = (
		<Panel
			id={shown.id}
			version={shown.version}
			docked={docked}
			state={state}
		/>
	);
	return docked ? panel : createPortal(panel, document.body);
}

function Panel({
	id,
	version: start,
	docked,
	state,
}: {
	id: string;
	version: number;
	docked: boolean;
	state: "open" | "closed";
}) {
	const q = useQuery({
		queryKey: ["artifact", id],
		queryFn: () => artifactsApi.get(id),
	});
	const [view, setView] = useState<"preview" | "code">("preview");
	const [version, setVersion] = useState(start);
	useEffect(() => setVersion(start), [start]);
	const a = q.data;
	return (
		<aside
			aria-label={a?.title ?? "Artifact"}
			className={docked ? "q-art-dock" : "q-art-sheet"}
			data-state={state}
			style={
				docked
					? {
							// Leaves the chat about 570px or more wherever it docks (1100px+).
							width: "clamp(380px, 42vw, 720px)",
							flex: "none",
							display: "flex",
							flexDirection: "column",
							borderLeft: `1px solid ${C.line}`,
							background: "var(--q-c-ffffff)",
							minHeight: 0,
						}
					: {
							position: "fixed",
							inset: 0,
							zIndex: 80,
							display: "flex",
							flexDirection: "column",
							background: "var(--q-c-ffffff)",
						}
			}
		>
			<header
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					padding: docked
						? "12px 14px"
						: "max(10px, env(safe-area-inset-top)) 12px 10px",
					borderBottom: `1px solid ${C.line}`,
				}}
			>
				{a && <KindIcon kind={a.kind} size={14} />}
				<span style={{ flex: 1, minWidth: 0 }}>
					<span
						style={{
							display: "block",
							fontWeight: 600,
							fontSize: 15,
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
						}}
					>
						{a?.title ?? "Opening…"}
					</span>
					<span
						style={{
							display: "block",
							fontSize: 12,
							color: C.quiet,
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
						}}
					>
						{a ? `${KIND_LABEL[a.kind]} · saved to your artifacts` : " "}
					</span>
				</span>
				<button
					type="button"
					className="q-btn"
					aria-label="Close"
					onClick={closeArtifact}
					style={{
						border: 0,
						background: C.wash,
						width: 34,
						height: 34,
						borderRadius: "50%",
						display: "grid",
						placeItems: "center",
						cursor: "pointer",
						flex: "none",
					}}
				>
					{Icon.close({ size: 15, color: C.ink, width: 2.2 })}
				</button>
			</header>
			{a && (
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						padding: "8px 12px",
						borderBottom: `1px solid ${C.line}`,
					}}
				>
					<Seg value={view} onChange={setView} />
					<VersionStepper
						version={version}
						count={a.history.length}
						onChange={setVersion}
					/>
					<span style={{ flex: 1 }} />
					<ShareButton a={a} />
					<Link
						to="/artifacts/$artifactId"
						aria-label="Full screen"
						params={{ artifactId: a.id }}
						search={{ v: version }}
						onClick={() => closeArtifact()}
						className="q-btn"
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 6,
							fontSize: 13,
							fontWeight: 600,
							color: C.ink,
							textDecoration: "none",
							padding: "6px 10px",
							borderRadius: 999,
						}}
					>
						<span className="q-hide-phone">Full screen</span>
						<svg
							width="13"
							height="13"
							viewBox="0 0 24 24"
							fill="none"
							stroke={C.ink}
							strokeWidth="2.2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
						</svg>
					</Link>
				</div>
			)}
			<div style={{ flex: 1, minHeight: 0, background: C.paper }}>
				{a ? (
					<ArtifactBody a={a} version={version} view={view} />
				) : (
					<div style={{ padding: 24, color: C.quiet }}>Opening…</div>
				)}
			</div>
		</aside>
	);
}

/** Refresh artifact data after a reply saves a new version. */
export function useRefreshArtifacts() {
	const qc = useQueryClient();
	return () => {
		void qc.invalidateQueries({ queryKey: ["artifact"] });
		void qc.invalidateQueries({ queryKey: ["artifacts"] });
	};
}

export function when(t: number) {
	const d = new Date(t * 1000);
	const mins = Math.round((Date.now() - d.getTime()) / 60000);
	if (mins < 1) return "Just now";
	if (mins < 60) return `${mins} min ago`;
	const now = new Date();
	if (d.toDateString() === now.toDateString())
		return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	const y = new Date(now);
	y.setDate(now.getDate() - 1);
	if (d.toDateString() === y.toDateString()) return "Yesterday";
	return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function BackToChats({
	to = "/chat",
	label = "Chats",
	compact = false,
}: {
	to?: "/chat" | "/artifacts";
	label?: string;
	/** Arrow only on phones. */
	compact?: boolean;
}) {
	return (
		<Link
			to={to}
			className={compact ? "q-row q-viewer-back" : "q-row"}
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 2,
				color: C.ink,
				textDecoration: "none",
				fontSize: 16,
				padding: "8px 10px 8px 4px",
				borderRadius: 10,
			}}
		>
			<svg
				width="22"
				height="22"
				viewBox="0 0 24 24"
				fill="none"
				stroke={C.ink}
				strokeWidth="2.2"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<path d="M15 5l-7 7 7 7" />
			</svg>
			{compact ? <span className="q-hide-phone">{label}</span> : label}
		</Link>
	);
}

/** Opens the share dialog; shows where it stands on the shelf. */
export function ShareButton({
	a,
	label = true,
}: {
	a: ArtifactDetail;
	label?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const on = !!a.share_state;
	return (
		<>
			<button
				type="button"
				className="q-btn"
				onClick={() => setOpen(true)}
				aria-label={on ? "Sharing settings" : "Share with the family"}
				style={{
					display: "inline-flex",
					alignItems: "center",
					gap: 6,
					border: `1px solid ${on ? "var(--q-c-b7e0c8)" : C.line}`,
					background: on ? "var(--q-c-e8f5ee)" : "var(--q-c-ffffff)",
					color: on ? "var(--q-c-1f7a4a)" : C.ink,
					borderRadius: 999,
					padding: "6px 12px",
					font: "inherit",
					fontSize: 13,
					fontWeight: 600,
					cursor: "pointer",
					whiteSpace: "nowrap",
				}}
			>
				<svg
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2.2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M16 8a3 3 0 1 0-2.8-4M8 12a3 3 0 1 0 0 .1M16 16a3 3 0 1 0 2.8 4M10.7 10.6l2.6-1.4M10.7 13.4l2.6 1.4" />
				</svg>
				{label && (
					<span className={on ? undefined : "q-hide-phone"}>
						{a.share_state === "pending" ? "Waiting" : on ? "Shared" : "Share"}
					</span>
				)}
			</button>
			<ShareDialog a={a} open={open} onClose={() => setOpen(false)} />
		</>
	);
}

/** A live, shrunken preview of an artifact for library tiles. */
export function Thumb({ a, shelf = false }: { a: Artifact; shelf?: boolean }) {
	const tone = KIND_TONE[a.kind];
	const d = useQuery({
		queryKey: ["thumb", a.id, a.versions, shelf],
		queryFn: async () =>
			shelf
				? (await shelfApi.get(a.id, true)).content
				: ((await artifactsApi.get(a.id)).history.at(-1)?.content ?? ""),
		enabled: a.kind !== "markdown",
		staleTime: 60_000,
	});
	if (a.kind === "markdown") {
		return (
			<div
				style={{
					position: "absolute",
					inset: 0,
					background: tone.bg,
					padding: "18px 18px 0",
				}}
			>
				<div
					style={{
						background: "var(--q-c-ffffff)",
						borderRadius: "10px 10px 0 0",
						height: "100%",
						padding: "14px 16px",
						boxShadow: "0 2px 8px rgba(20,40,80,.08)",
					}}
				>
					<div
						style={{
							height: 9,
							width: "62%",
							borderRadius: 4,
							background: "var(--q-c-d5e2f4)",
							marginBottom: 10,
						}}
					/>
					{[90, 80, 86, 70, 78].map((w) => (
						<div
							key={w}
							style={{
								height: 6,
								width: `${w}%`,
								borderRadius: 3,
								background: "var(--q-c-ebf0f7)",
								marginBottom: 7,
							}}
						/>
					))}
				</div>
			</div>
		);
	}
	// A live, shrunken copy of the page. It can't be clicked or reach anything.
	const doc = d.data;
	if (!doc)
		return (
			<div style={{ position: "absolute", inset: 0, background: tone.bg }} />
		);
	return (
		<div
			style={{
				position: "absolute",
				inset: 0,
				background: tone.bg,
				overflow: "hidden",
			}}
		>
			<iframe
				title={`Preview of ${a.title}`}
				aria-hidden="true"
				tabIndex={-1}
				loading="lazy"
				srcDoc={frameDoc(a.kind, doc)}
				sandbox="allow-scripts"
				referrerPolicy="no-referrer"
				style={{
					border: 0,
					width: "400%",
					height: "400%",
					transform: "scale(.25)",
					transformOrigin: "0 0",
					pointerEvents: "none",
					background: "var(--q-c-ffffff)",
				}}
			/>
		</div>
	);
}
