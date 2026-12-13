import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { C, Icon } from "#/components/shell";
import { api, type ContextPart, type ContextView } from "#/lib/api";
import { useEscape, usePresence, useTween } from "#/lib/motion";
import { useMe } from "#/lib/session";

// What Quill has in mind for this chat, laid out so you can see it: a bar of
// where the memory goes, a map of every message (forgotten ones faded), and
// what each piece is. Opens from the ring in the message box.

type Group = {
	key: "setup" | "summary" | "notes" | "files" | "messages";
	name: string;
	color: string;
	help: string;
};

const GROUPS: Group[] = [
	{
		key: "setup",
		name: "Instructions",
		color: "var(--q-c-9a9a94)",
		help: "How Quill should behave, plus anything you've told it about you.",
	},
	{
		key: "summary",
		name: "Summary",
		color: "var(--q-c-c48a2c)",
		help: "The gist of earlier messages, so a long chat can keep going.",
	},
	{
		key: "notes",
		name: "Memory notes",
		color: "var(--q-c-7b61d1)",
		help: "Notes Quill picked for this chat because they seemed relevant.",
	},
	{
		key: "files",
		name: "Files",
		color: "var(--q-c-2f6fde)",
		help: "The text of files added to this chat.",
	},
	{
		key: "messages",
		name: "Messages",
		color: C.ink,
		help: "What you and Quill have said, newest first to be kept.",
	},
];

function groupOf(p: ContextPart): Group["key"] {
	if (p.kind === "note") return "notes";
	if (p.kind === "summary") return "summary";
	if (p.kind === "file") return "files";
	if (p.kind === "message") return "messages";
	return "setup";
}

const fmt = (n: number) => Math.round(n).toLocaleString();

export function ContextViewer({
	chatId,
	version,
	open,
	onClose,
	onSummarize,
	onJump,
	summing,
	writing,
	scale = 1,
}: {
	chatId: string;
	/** Brings Quill's rough counts in line with the model's (see contextScale). */
	scale?: number;
	/** Tokens of the reply written so far, while one is streaming. */
	writing?: number;
	/** Changes when the chat does, so the view refreshes. */
	version: string;
	open: boolean;
	onClose: () => void;
	onSummarize: () => void;
	/** Called before scrolling to a message, so the page stops following the end. */
	onJump?: () => void;
	summing: boolean;
}) {
	const { mounted, state } = usePresence(open, 180);
	useEscape(open, onClose);
	const panel = useRef<HTMLDivElement>(null);
	const { data, isError } = useQuery({
		queryKey: ["context", chatId, version],
		queryFn: () => api.chatContext(chatId),
		enabled: open,
		staleTime: 15_000,
		// Keep showing the last view while the next one loads, so it doesn't blink.
		placeholderData: (prev) => prev,
	});

	// Click outside closes, but not the ring that opened it.
	useEffect(() => {
		if (!open) return;
		const h = (e: PointerEvent) => {
			const t = e.target as HTMLElement;
			if (panel.current?.contains(t) || t.closest("[data-context-ring]"))
				return;
			onClose();
		};
		window.addEventListener("pointerdown", h);
		return () => window.removeEventListener("pointerdown", h);
	}, [open, onClose]);

	if (!mounted) return null;
	return (
		<div
			ref={panel}
			role="dialog"
			aria-label="Memory for this chat"
			className="q-pop q-ctx-pop"
			data-state={state}
			style={{
				position: "absolute",
				right: 0,
				bottom: "calc(100% + 10px)",
				width: "min(440px, calc(100vw - 32px))",
				maxHeight: "min(640px, calc(100vh - 140px))",
				overflowY: "auto",
				background: "var(--q-c-ffffff)",
				border: `1px solid ${C.line}`,
				borderRadius: 20,
				boxShadow: "0 24px 60px -20px rgba(0,0,0,.28)",
				padding: "18px 20px 16px",
				boxSizing: "border-box",
				transformOrigin: "bottom right",
				zIndex: 30,
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "flex-start",
					justifyContent: "space-between",
					gap: 12,
				}}
			>
				<div>
					<div style={{ fontSize: 16, fontWeight: 600 }}>
						Memory for this chat
					</div>
					<div style={{ fontSize: 13, color: C.quiet, marginTop: 2 }}>
						{data?.size
							? `Quill can keep about ${fmt(data.size)} tokens of one chat in mind.`
							: "Everything Quill is given before it replies."}
					</div>
				</div>
				<button
					type="button"
					aria-label="Close"
					onClick={onClose}
					className="q-btn"
					style={{
						width: 32,
						height: 32,
						border: 0,
						borderRadius: "50%",
						background: "none",
						display: "grid",
						placeItems: "center",
						flex: "none",
						padding: 0,
					}}
				>
					{Icon.close({ size: 16 })}
				</button>
			</div>
			{data ? (
				<Body
					writing={(writing ?? 0) * scale}
					data={data.measured ? data : scaled(data, scale)}
					onClose={onClose}
					onJump={() => {
						onJump?.();
						onClose();
					}}
					onSummarize={onSummarize}
					summing={summing}
				/>
			) : (
				<div
					style={{
						padding: "28px 0 18px",
						fontSize: 14,
						color: isError ? "var(--q-c-912018)" : C.quiet,
					}}
				>
					{isError ? "Couldn't work out this chat's memory." : "Adding it up…"}
				</div>
			)}
		</div>
	);
}

function Body({
	data,
	onClose,
	onJump,
	onSummarize,
	summing,
	writing = 0,
}: {
	data: ContextView;
	writing?: number;
	onClose: () => void;
	onJump: () => void;
	onSummarize: () => void;
	summing: boolean;
}) {
	const [hot, setHot] = useState<Group["key"] | null>(null);
	const [openGroup, setOpenGroup] = useState<Group["key"] | null>(null);

	const kept = data.parts.filter((p) => p.kept);
	const used = kept.reduce((n, p) => n + p.tokens, 0) + writing;
	const size = data.size ?? 0;
	const shownUsed = useTween(used, 600);
	const pct = size ? Math.min(100, Math.round((shownUsed / size) * 100)) : null;
	const totals = useMemo(() => {
		const t = { setup: 0, summary: 0, notes: 0, files: 0, messages: 0 };
		for (const p of kept) t[groupOf(p)] += p.tokens;
		return t;
	}, [kept]);
	const summed = data.parts.filter((p) => p.folded).length;
	const forgotten = data.parts.filter(
		(p) => !p.kept && !p.folded && p.kind === "message",
	).length;
	// The reply being written comes out of the room kept for it.
	const room = Math.max(0, data.reply_room - writing);
	const free = size ? Math.max(0, size - used - room) : 0;
	const turnsLeft =
		size && data.per_turn && data.per_turn > 0
			? Math.floor(free / data.per_turn)
			: null;
	const warn = pct !== null && pct >= 80;

	return (
		<>
			{/* the number */}
			<div
				style={{
					display: "flex",
					alignItems: "baseline",
					gap: 10,
					marginTop: 14,
				}}
			>
				<span
					style={{
						fontFamily: C.serif,
						fontSize: 46,
						lineHeight: 1,
						color: warn ? "var(--q-c-b45309)" : C.ink,
						fontVariantNumeric: "tabular-nums",
					}}
				>
					<CountUp value={used} />
				</span>
				<span style={{ fontSize: 14, color: C.quiet }}>
					{size ? `of ${fmt(size)} used · ${pct}%` : "tokens"}
				</span>
			</div>

			{!size && <UnknownSize />}

			{/* where it goes */}
			<div
				role="img"
				aria-label={GROUPS.map((g) => `${g.name} ${fmt(totals[g.key])}`).join(
					", ",
				)}
				style={{
					display: "flex",
					gap: 2,
					height: 14,
					borderRadius: 7,
					overflow: "hidden",
					marginTop: 12,
					background: "var(--q-c-ffffff)",
					boxShadow: `inset 0 0 0 1px ${C.line}`,
				}}
			>
				{GROUPS.map((g) =>
					totals[g.key] > 0 ? (
						<span
							key={g.key}
							className="q-seg"
							onPointerEnter={() => setHot(g.key)}
							onPointerLeave={() => setHot(null)}
							style={{
								flexGrow: totals[g.key],
								flexBasis: 4,
								background: g.color,
								opacity: hot && hot !== g.key ? 0.25 : 1,
							}}
						/>
					) : null,
				)}
				{writing > 0 && (
					<span
						title={`Being written now · ${fmt(writing)}`}
						className="q-seg q-seg-live"
						style={{
							flexGrow: writing,
							flexBasis: 4,
							background: "var(--q-c-e07a2e)",
							opacity: hot ? 0.4 : 1,
						}}
					/>
				)}
				{size > 0 && (
					<span
						title="Kept free for Quill's reply"
						className="q-seg"
						style={{
							flexGrow: room,
							flexBasis: 4,
							background:
								"repeating-linear-gradient(135deg, var(--q-c-c9c9c3) 0 3px, var(--q-c-ffffff) 3px 7px)",
							opacity: hot ? 0.4 : 1,
						}}
					/>
				)}
				{free > 0 && <span style={{ flexGrow: free }} />}
			</div>

			{size > 0 && (
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						fontSize: 12,
						color: C.quiet,
						marginTop: 6,
					}}
				>
					<span
						style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
					>
						{writing > 0 ? (
							<>
								<span
									className="q-seg-live"
									style={{
										width: 8,
										height: 8,
										borderRadius: 4,
										background: "var(--q-c-e07a2e)",
									}}
								/>
								Writing now · {fmt(writing)}
							</>
						) : (
							"Used"
						)}
					</span>
					<span
						style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
					>
						<span
							style={{
								width: 14,
								height: 8,
								borderRadius: 2,
								background:
									"repeating-linear-gradient(135deg, var(--q-c-c9c9c3) 0 3px, var(--q-c-ffffff) 3px 7px)",
								boxShadow: `inset 0 0 0 1px ${C.line}`,
							}}
						/>
						Kept for Quill's reply · {fmt(free)} free
					</span>
				</div>
			)}

			{/* the chat, message by message */}
			<ChatMap parts={data.parts} onJump={onJump} />

			{/* what each colour is */}
			<ul style={{ listStyle: "none", margin: "14px 0 0", padding: 0 }}>
				{GROUPS.map((g) => {
					const items = data.parts.filter(
						(p) => groupOf(p) === g.key && (p.kept || g.key !== "messages"),
					);
					if (totals[g.key] === 0 && g.key !== "notes") return null;
					const expanded = openGroup === g.key;
					return (
						<li
							key={g.key}
							onPointerEnter={() => setHot(g.key)}
							onPointerLeave={() => setHot(null)}
							style={{
								borderTop: `1px solid ${C.line3}`,
								background: hot === g.key ? C.paper : undefined,
								transition: "background .15s",
								borderRadius: 10,
							}}
						>
							<button
								type="button"
								aria-expanded={expanded}
								onClick={() => setOpenGroup(expanded ? null : g.key)}
								style={{
									display: "flex",
									alignItems: "center",
									gap: 10,
									width: "100%",
									border: 0,
									background: "none",
									padding: "10px 4px",
									font: "inherit",
									color: C.ink,
									cursor: "pointer",
									textAlign: "left",
								}}
							>
								<span
									style={{
										width: 10,
										height: 10,
										borderRadius: 3,
										background: g.color,
										flex: "none",
									}}
								/>
								<span style={{ flex: 1, fontSize: 14 }}>
									{g.name}
									<span style={{ color: C.faint, marginLeft: 6 }}>
										{countLabel(g.key, items.length)}
									</span>
								</span>
								<span
									style={{
										fontSize: 14,
										fontWeight: 600,
										fontVariantNumeric: "tabular-nums",
									}}
								>
									{fmt(totals[g.key])}
								</span>
								<span
									aria-hidden="true"
									style={{
										color: C.faint,
										transition: "transform .25s",
										transform: expanded ? "rotate(90deg)" : "none",
									}}
								>
									›
								</span>
							</button>
							<div
								className="q-collapse"
								data-open={expanded}
								aria-hidden={!expanded}
							>
								<div>
									<GroupDetail group={g} items={items} onClose={onClose} />
								</div>
							</div>
						</li>
					);
				})}
			</ul>

			{/* what happens next */}
			<div
				style={{
					display: "flex",
					gap: 10,
					alignItems: "flex-start",
					marginTop: 12,
					padding: "12px 14px",
					borderRadius: 14,
					background: forgotten || warn ? "var(--q-c-fdf6ea)" : C.paper,
					fontSize: 13.5,
					lineHeight: 1.5,
					color: C.ink3,
				}}
			>
				<span style={{ flex: "none", marginTop: 1 }}>
					{Icon.book({
						size: 16,
						color: forgotten || warn ? "var(--q-c-8a5a0b)" : C.quiet,
						width: 1.9,
					})}
				</span>
				<span>
					{summed > 0 && forgotten === 0
						? `Quill summed up the first ${summed} messages to keep this chat going, so it remembers the important parts without them taking up room. ${turnsLeft !== null && turnsLeft > 0 ? `Room for about ${turnsLeft} more back-and-forth${turnsLeft === 1 ? "" : "s"} before it sums up again.` : "It sums up again as needed."}`
						: forgotten > 0
							? `The oldest ${forgotten === 1 ? "message no longer fits" : `${forgotten} messages no longer fit`}, so Quill can't see ${forgotten === 1 ? "it" : "them"} now. A new chat with a summary keeps the important parts.`
							: turnsLeft !== null
								? turnsLeft <= 0
									? "This chat is full. Quill will start forgetting the oldest messages."
									: `Room for about ${turnsLeft} more back-and-forth${turnsLeft === 1 ? "" : "s"} like the ones so far. After that, Quill starts forgetting the oldest messages.`
								: "When it fills up, Quill starts to forget the oldest messages."}
				</span>
			</div>

			<button
				type="button"
				className="q-btn"
				onClick={onSummarize}
				disabled={summing}
				style={{
					width: "100%",
					marginTop: 12,
					minHeight: 42,
					borderRadius: 12,
					border: `1px solid ${warn || forgotten ? C.ink : C.line2}`,
					background: warn || forgotten ? C.ink : "var(--q-c-ffffff)",
					color: warn || forgotten ? "var(--q-c-ffffff)" : C.ink,
					fontSize: 14,
					fontWeight: 600,
					cursor: summing ? "wait" : "pointer",
				}}
			>
				{summing ? "Summing up…" : "New chat with a summary"}
			</button>
			<div
				style={{
					fontSize: 12,
					color: C.faint,
					textAlign: "center",
					marginTop: 8,
				}}
			>
				{data.measured
					? "Sizes are matched to the model's own count from its last reply."
					: "Sizes are estimates until Quill's first reply."}
			</div>
		</>
	);
}

function countLabel(key: Group["key"], n: number) {
	if (key === "setup" || key === "summary") return "";
	if (key === "notes") return n === 0 ? "none picked" : `${n}`;
	return `${n}`;
}

/** Every message as a tile, oldest to newest; width follows its size. */
function ChatMap({
	parts,
	onJump,
}: {
	parts: ContextPart[];
	onJump: () => void;
}) {
	const msgs = parts.filter((p) => p.kind === "message" || p.kind === "file");
	const [tip, setTip] = useState<{ p: ContextPart; x: number } | null>(null);
	const row = useRef<HTMLDivElement>(null);
	if (msgs.length === 0) return null;
	const gone = msgs.filter((p) => !p.kept && !p.folded).length;
	const folded = msgs.filter((p) => p.folded).length;

	function jump(id?: string) {
		if (!id) return;
		const el = document.querySelector<HTMLElement>(
			`[data-mid="${CSS.escape(id)}"]`,
		);
		if (!el) return;
		onJump();
		el.scrollIntoView({ behavior: "smooth", block: "center" });
		el.classList.remove("q-spot");
		void el.offsetWidth;
		el.classList.add("q-spot");
	}

	return (
		<div style={{ marginTop: 18 }}>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					fontSize: 11.5,
					fontWeight: 600,
					letterSpacing: ".05em",
					textTransform: "uppercase",
					color: C.faint,
					marginBottom: 6,
				}}
			>
				<span>{gone ? "Forgotten" : folded ? "Summed up" : "Oldest"}</span>
				<span>This chat, message by message</span>
				<span>Newest</span>
			</div>
			<div
				ref={row}
				style={{ display: "flex", gap: 3, position: "relative", height: 34 }}
				onPointerLeave={() => setTip(null)}
			>
				{msgs.map((p, i) => {
					const color =
						p.kind === "file"
							? "var(--q-c-2f6fde)"
							: p.role === "user"
								? "var(--q-c-c9c4bb)"
								: C.ink;
					return (
						<button
							// biome-ignore lint/suspicious/noArrayIndexKey: a message can have several files
							key={`${p.id}-${p.kind}-${i}`}
							type="button"
							className="q-tile"
							aria-label={`${p.label}: ${fmt(p.tokens)} tokens${p.kept ? "" : p.folded ? ", summed up" : ", forgotten"}. Show it`}
							onPointerEnter={(e) => {
								const r = row.current?.getBoundingClientRect();
								const b = e.currentTarget.getBoundingClientRect();
								if (r) setTip({ p, x: b.left - r.left + b.width / 2 });
							}}
							onFocus={(e) => {
								const r = row.current?.getBoundingClientRect();
								const b = e.currentTarget.getBoundingClientRect();
								if (r) setTip({ p, x: b.left - r.left + b.width / 2 });
							}}
							onBlur={() => setTip(null)}
							onClick={() => jump(p.id)}
							style={{
								flexGrow: Math.sqrt(p.tokens),
								flexBasis: 6,
								minWidth: 6,
								border: 0,
								padding: 0,
								borderRadius: 6,
								cursor: "pointer",
								background: p.kept
									? color
									: p.folded
										? `color-mix(in srgb, ${color} 25%, transparent)`
										: `repeating-linear-gradient(135deg, color-mix(in srgb, ${color} 33%, transparent) 0 3px, transparent 3px 6px)`,
								outline:
									p.kept || p.folded
										? undefined
										: `1px dashed color-mix(in srgb, ${color} 53%, transparent)`,
								outlineOffset: -1,
								opacity: p.kept ? 1 : p.folded ? 0.85 : 0.7,
								animation: `q-scale-in .35s var(--q-ease) ${Math.min(i, 30) * 15}ms both`,
							}}
						/>
					);
				})}
				{tip && <Tip tip={tip} width={row.current?.clientWidth ?? 400} />}
			</div>
			<div
				style={{
					display: "flex",
					gap: 14,
					marginTop: 8,
					fontSize: 12,
					color: C.quiet,
					flexWrap: "wrap",
				}}
			>
				<Key color="var(--q-c-c9c4bb)">You</Key>
				<Key color={C.ink}>Quill</Key>
				{msgs.some((p) => p.kind === "file") && (
					<Key color="var(--q-c-2f6fde)">File</Key>
				)}
				{folded > 0 && <Key color="var(--q-c-c9c4bb66)">Summed up</Key>}
				{gone > 0 && (
					<Key
						color="transparent"
						style={{ outline: `1px dashed ${C.quiet}`, outlineOffset: -1 }}
					>
						No longer fits
					</Key>
				)}
				<span style={{ marginLeft: "auto", color: C.faint }}>
					Tap one to see it
				</span>
			</div>
		</div>
	);
}

function Tip({
	tip,
	width,
}: {
	tip: { p: ContextPart; x: number };
	width: number;
}) {
	const w = 240;
	const left = Math.max(0, Math.min(width - w, tip.x - w / 2));
	return (
		<div
			className="q-pop q-fixed"
			data-state="open"
			style={{
				position: "absolute",
				bottom: "calc(100% + 8px)",
				left,
				width: w,
				background: C.rail,
				color: "var(--q-c-ffffff)",
				borderRadius: 12,
				padding: "10px 12px",
				fontSize: 12.5,
				lineHeight: 1.45,
				pointerEvents: "none",
				boxShadow: "0 10px 30px -10px rgba(0,0,0,.4)",
				zIndex: 2,
			}}
		>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					gap: 8,
					fontWeight: 600,
				}}
			>
				<span
					style={{
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
					}}
				>
					{tip.p.kind === "file" ? `File · ${tip.p.label}` : tip.p.label}
				</span>
				<span style={{ flex: "none", opacity: 0.7 }}>{fmt(tip.p.tokens)}</span>
			</div>
			{tip.p.preview && (
				<div style={{ opacity: 0.8, marginTop: 3 }}>{tip.p.preview}</div>
			)}
			{tip.p.folded ? (
				<div style={{ color: "var(--q-c-a7c7f0)", marginTop: 4 }}>
					Summed up. Quill remembers the gist.
				</div>
			) : (
				!tip.p.kept && (
					<div style={{ color: "var(--q-c-f5c46b)", marginTop: 4 }}>
						Too old to fit. Quill can't see this now.
					</div>
				)
			)}
		</div>
	);
}

function Key({
	color,
	children,
	style,
}: {
	color: string;
	children: ReactNode;
	style?: CSSProperties;
}) {
	return (
		<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
			<span
				style={{
					width: 10,
					height: 10,
					borderRadius: 3,
					background: color,
					...style,
				}}
			/>
			{children}
		</span>
	);
}

function GroupDetail({
	group,
	items,
	onClose,
}: {
	group: Group;
	items: ContextPart[];
	onClose: () => void;
}) {
	return (
		<div style={{ padding: "0 4px 12px 24px" }}>
			<p
				style={{
					margin: "0 0 8px",
					fontSize: 12.5,
					color: C.quiet,
					lineHeight: 1.45,
				}}
			>
				{group.help}
			</p>
			{group.key === "messages" ? (
				<div style={{ fontSize: 13, color: C.ink3 }}>
					{items.filter((p) => p.role === "user").length} from you,{" "}
					{items.filter((p) => p.role === "assistant").length} from Quill.
					Biggest: {(() => {
						const big = [...items].sort((a, b) => b.tokens - a.tokens)[0];
						return big
							? `${big.label === "Quill" ? "a reply from Quill" : "one of yours"} (${fmt(big.tokens)})`
							: "none";
					})()}
				</div>
			) : (
				<ul
					style={{
						listStyle: "none",
						margin: 0,
						padding: 0,
						display: "flex",
						flexDirection: "column",
						gap: 6,
					}}
				>
					{items.map((p, i) => (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: labels can repeat
							key={i}
							style={{
								display: "flex",
								justifyContent: "space-between",
								gap: 10,
								fontSize: 13,
							}}
						>
							<span style={{ minWidth: 0 }}>
								<span style={{ fontWeight: 600 }}>{p.label}</span>
								{p.preview && (
									<span
										style={{
											display: "block",
											color: C.quiet,
											overflow: "hidden",
											textOverflow: "ellipsis",
											whiteSpace: "nowrap",
										}}
									>
										{p.preview}
									</span>
								)}
							</span>
							<span
								style={{
									flex: "none",
									color: C.quiet,
									fontVariantNumeric: "tabular-nums",
								}}
							>
								{fmt(p.tokens)}
							</span>
						</li>
					))}
					{group.key === "notes" && items.length === 0 && (
						<li style={{ fontSize: 13, color: C.quiet }}>
							None of your notes matched this chat.
						</li>
					)}
				</ul>
			)}
			{group.key === "notes" && (
				<Link
					to="/settings/memory"
					onClick={onClose}
					style={{
						display: "inline-block",
						marginTop: 8,
						fontSize: 13,
						fontWeight: 600,
						color: C.ink,
					}}
				>
					Manage what Quill remembers →
				</Link>
			)}
		</div>
	);
}

/** Counts up to a number the first time it shows, then eases between values. */
function CountUp({ value }: { value: number }) {
	return <>{fmt(useTween(value, 600))}</>;
}

/**
 * Before the model has counted anything in this chat the breakdown is
 * Quill's rough estimate: bring it in line with the ring. (Once it has,
 * the server already matches the sizes to the model's count.)
 */
function scaled(data: ContextView, k: number): ContextView {
	if (k === 1) return data;
	const r = (n: number) => Math.round(n * k);
	return {
		...data,
		parts: data.parts.map((p) => ({ ...p, tokens: r(p.tokens) })),
		reply_room: r(data.reply_room),
		per_turn: data.per_turn ? r(data.per_turn) : data.per_turn,
	};
}

/** The model didn't say how much one chat holds: explain, and let an admin set it. */
function UnknownSize() {
	const me = useMe();
	const qc = useQueryClient();
	const [value, setValue] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const admin = me.role === "admin";

	async function save() {
		const n = Number.parseInt(value.replace(/[^0-9]/g, ""), 10);
		if (!n || n < 512) {
			setError("Enter the number llama-server was started with, like 32768.");
			return;
		}
		setSaving(true);
		setError(null);
		try {
			const m = await api.modelSettings();
			await api.saveModelSettings({
				base_url: m.base_url,
				model: m.model,
				parallel: m.parallel,
				ctx_size: n,
			});
			await qc.invalidateQueries({ queryKey: ["context"] });
			await qc.invalidateQueries({ queryKey: ["chat"] });
		} catch {
			setError("Couldn't save that. Try Settings, then Model and server.");
		} finally {
			setSaving(false);
		}
	}

	return (
		<div
			style={{
				marginTop: 12,
				padding: "12px 14px",
				borderRadius: 14,
				background: "var(--q-c-fdf6ea)",
				fontSize: 13.5,
				lineHeight: 1.5,
				color: C.ink3,
			}}
		>
			<b style={{ color: C.ink, fontWeight: 600 }}>
				Quill doesn't know how much this model can hold.
			</b>{" "}
			{admin
				? "The model server didn't say. Enter llama-server's context size (its -c or --ctx-size value) and Quill will show how full each chat is."
				: "So it can't show how full this chat is yet. An admin can set it in Model and server."}
			{admin && (
				<div style={{ display: "flex", gap: 8, marginTop: 10 }}>
					<input
						inputMode="numeric"
						aria-label="Context size in tokens"
						placeholder="e.g. 32768"
						value={value}
						onChange={(e) => setValue(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") void save();
						}}
						className="q-field"
						style={{
							flex: 1,
							minWidth: 0,
							border: `1px solid ${C.field}`,
							borderRadius: 10,
							padding: "0 12px",
							minHeight: 38,
							font: "inherit",
							fontSize: 14,
							background: "var(--q-c-ffffff)",
						}}
					/>
					<button
						type="button"
						onClick={() => void save()}
						disabled={saving}
						style={{
							border: 0,
							background: C.ink,
							color: "var(--q-c-ffffff)",
							borderRadius: 10,
							padding: "0 14px",
							minHeight: 38,
							fontSize: 14,
							fontWeight: 600,
							cursor: saving ? "wait" : "pointer",
						}}
					>
						{saving ? "Saving…" : "Save"}
					</button>
				</div>
			)}
			{error && (
				<div style={{ color: "var(--q-c-912018)", marginTop: 6, fontSize: 13 }}>
					{error}
				</div>
			)}
		</div>
	);
}
