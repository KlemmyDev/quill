import { Link } from "@tanstack/react-router";
import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
	attachmentsOf,
	carriedFrom,
	type Message,
	type UsedMemory,
	usedMemories,
} from "#/lib/api";
import type { LiveReply } from "#/lib/streams";
import { attachmentDetail, C, FileChip, Icon } from "./shell";

export const Markdown = memo(function Markdown({ text }: { text: string }) {
	return (
		<div className="prose-quill">
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				components={{
					a: ({ node: _n, ...p }) => (
						<a {...p} target="_blank" rel="noreferrer noopener" />
					),
				}}
			>
				{text}
			</ReactMarkdown>
		</div>
	);
});

export function UserBubble({ m, animate }: { m: Message; animate?: boolean }) {
	const files = attachmentsOf(m);
	return (
		<div
			className={animate ? "q-rise" : undefined}
			style={{
				alignSelf: "flex-end",
				maxWidth: "78%",
				display: "flex",
				flexDirection: "column",
				alignItems: "flex-end",
				gap: 8,
			}}
		>
			{files.length > 0 && (
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						gap: 8,
						justifyContent: "flex-end",
					}}
				>
					{files.map((f) => (
						<FileChip
							key={f.id}
							name={f.name}
							detail={attachmentDetail(f)}
							href={`/api/files/${f.id}`}
						/>
					))}
				</div>
			)}
			{m.content && <BubbleText text={m.content} />}
		</div>
	);
}

function BubbleText({ text }: { text: string }) {
	return (
		<div
			style={{
				maxWidth: "78%",
				background: C.bubble,
				borderRadius: 20,
				padding: "12px 16px",
				fontSize: 16,
				lineHeight: 1.5,
				whiteSpace: "pre-wrap",
				overflowWrap: "anywhere",
			}}
		>
			{text}
		</div>
	);
}

/** The summary a chat carried on from, shown at the top of the new chat. */
export function CarriedSummary({ m }: { m: Message }) {
	const [open, setOpen] = useState(false);
	const from = carriedFrom(m);
	return (
		<div
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 16,
				padding: "12px 16px",
				background: C.paper,
				fontSize: 14,
				lineHeight: 1.5,
			}}
		>
			<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
				{Icon.book({ size: 16, color: C.quiet, width: 1.9 })}
				<span style={{ flex: 1, color: C.ink3 }}>
					Carried on from{" "}
					{from ? (
						<Link
							to="/chat/$chatId"
							params={{ chatId: from.from }}
							style={{ color: C.ink, fontWeight: 600 }}
						>
							{from.title}
						</Link>
					) : (
						"an earlier chat"
					)}
					. Quill remembers this summary.
				</span>
				<button
					type="button"
					onClick={() => setOpen(!open)}
					aria-expanded={open}
					style={{
						border: 0,
						background: "none",
						fontWeight: 600,
						fontSize: 14,
						color: C.ink,
						cursor: "pointer",
						minHeight: 36,
						padding: "0 4px",
					}}
				>
					{open ? "Hide summary" : "Show summary"}
				</button>
			</div>
			<div className="q-collapse" data-open={open} aria-hidden={!open}>
				<div>
					<div style={{ paddingTop: 8 }}>
						<Markdown text={m.content} />
					</div>
				</div>
			</div>
		</div>
	);
}

export function AssistantMessage({
	m,
	onRetry,
}: {
	m: Message;
	onRetry?: () => void;
}) {
	return (
		<div style={{ fontSize: 16, lineHeight: 1.6 }}>
			<MemoryLine used={usedMemories(m)} />
			{m.reasoning && <Thought text={m.reasoning} />}
			{m.content && <Markdown text={m.content} />}
			{m.status === "stopped" && (
				<p style={{ margin: "8px 0 0", fontSize: 13, color: C.quiet }}>
					You stopped this reply.
				</p>
			)}
			{m.status === "error" && (
				<p style={{ margin: "8px 0 0", fontSize: 13, color: "#b42318" }}>
					The reply was cut off.
				</p>
			)}
			<div style={{ display: "flex", gap: 2, marginTop: 10 }}>
				<CopyButton text={m.content} />
				{onRetry && (
					<IconButton label="Try again" onClick={onRetry}>
						{Icon.retry({ size: 16, color: C.quiet, width: 2 })}
					</IconButton>
				)}
			</div>
		</div>
	);
}

/** The reply being written, with the status line the canvas shows above the composer. */
export function LiveMessage({
	reply,
	onRetry,
}: {
	reply: LiveReply;
	onRetry: () => void;
}) {
	if (reply.phase === "error") {
		const offline =
			!reply.error ||
			reply.error.startsWith("Can't reach") ||
			reply.error.startsWith("The model stopped");
		return (
			<div
				role="alert"
				className="q-rise"
				style={{
					display: "flex",
					gap: 14,
					alignItems: "flex-start",
					background: "#fdf1ef",
					borderRadius: 16,
					padding: "16px 18px",
				}}
			>
				<span
					style={{
						width: 34,
						height: 34,
						borderRadius: "50%",
						background: "#fff",
						display: "grid",
						placeItems: "center",
						flex: "none",
					}}
				>
					<svg
						width="18"
						height="18"
						viewBox="0 0 24 24"
						fill="none"
						stroke="#b42318"
						strokeWidth="1.9"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M12 3l10 18H2z" />
						<path d="M12 10v5M12 18v.5" />
					</svg>
				</span>
				<span style={{ flex: 1, lineHeight: 1.5 }}>
					<b style={{ fontWeight: 600, fontSize: 16, color: "#b42318" }}>
						{offline ? "Can't reach the model" : reply.error}
					</b>
					<br />
					<span style={{ fontSize: 15, color: C.ink3 }}>
						{offline
							? "The model computer might be asleep, restarting or still loading. Your message is saved here and won't be lost."
							: "Your message is saved here and won't be lost."}
					</span>
					<span
						style={{
							display: "flex",
							gap: 10,
							marginTop: 12,
							flexWrap: "wrap",
						}}
					>
						<button
							type="button"
							onClick={onRetry}
							style={{
								border: 0,
								background: C.ink,
								color: "#fff",
								borderRadius: 10,
								padding: "0 16px",
								minHeight: 40,
								fontWeight: 600,
								cursor: "pointer",
							}}
						>
							Try again
						</button>
						{offline && (
							<Link
								to="/settings/status"
								style={{
									display: "grid",
									placeItems: "center",
									textDecoration: "none",
									border: "1px solid #d8d8d3",
									background: "#fff",
									color: C.ink,
									borderRadius: 10,
									padding: "0 16px",
									minHeight: 40,
									fontWeight: 600,
								}}
							>
								Check the server
							</Link>
						)}
					</span>
				</span>
			</div>
		);
	}
	return (
		<div
			aria-live="polite"
			className="q-in"
			style={{ fontSize: 16, lineHeight: 1.6 }}
		>
			<MemoryLine used={reply.memories ?? []} />
			{reply.reasoning && <Thought text={reply.reasoning} live={!reply.text} />}
			{reply.text ? (
				<div className="caret">
					<Markdown text={reply.text} />
				</div>
			) : (
				!reply.reasoning && <Dots />
			)}
		</div>
	);
}

export function liveStatus(reply: LiveReply | undefined) {
	if (!reply || reply.phase === "error") return null;
	if (reply.phase === "queued") {
		const n =
			reply.place && reply.place > 1
				? `${reply.place} other chats`
				: "another chat";
		return {
			color: "#b45309",
			text: `Quill is answering ${n} in the family right now. You're next.`,
		};
	}
	if (reply.phase === "writing")
		return {
			color: C.good,
			text: "Quill is writing. You can stop it at any time.",
		};
	return { color: C.good, text: "Quill is thinking…" };
}

function Thought({ text, live }: { text: string; live?: boolean }) {
	const [open, setOpen] = useState(false);
	return (
		<div style={{ marginBottom: 10 }}>
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-expanded={open}
				style={{
					display: "flex",
					alignItems: "center",
					gap: 6,
					border: 0,
					background: "none",
					padding: 0,
					fontSize: 14,
					color: C.quiet,
				}}
			>
				<svg
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke={C.quiet}
					strokeWidth="2.4"
					strokeLinecap="round"
					aria-hidden="true"
					style={{
						transform: open ? "rotate(90deg)" : undefined,
						transition: "transform .25s cubic-bezier(.2,.8,.2,1)",
					}}
				>
					<path d="M9 6l6 6-6 6" />
				</svg>
				{live ? "Thinking it through…" : "Thought it through"}
			</button>
			<div className="q-collapse" data-open={open} aria-hidden={!open}>
				<div>
					<div
						style={{
							marginTop: 8,
							borderLeft: `2px solid ${C.line}`,
							paddingLeft: 12,
							fontSize: 14,
							lineHeight: 1.55,
							color: C.quiet,
							whiteSpace: "pre-wrap",
						}}
					>
						{text}
					</div>
				</div>
			</div>
		</div>
	);
}

function Dots() {
	return (
		<output
			style={{ display: "inline-flex", gap: 5, padding: "8px 0" }}
			aria-label="Quill is thinking"
		>
			{[0, 1, 2].map((i) => (
				<span
					key={i}
					style={{
						width: 7,
						height: 7,
						borderRadius: "50%",
						background: C.faint,
						animation: `qdot 1.2s ${i * 0.15}s infinite ease-in-out`,
					}}
				/>
			))}
		</output>
	);
}

function CopyButton({ text }: { text: string }) {
	const [done, setDone] = useState(false);
	return (
		<IconButton
			label={done ? "Copied" : "Copy"}
			onClick={() => {
				void navigator.clipboard?.writeText(text);
				setDone(true);
				setTimeout(() => setDone(false), 1500);
			}}
		>
			{done
				? Icon.check({ size: 16, color: C.good, width: 2.2 })
				: Icon.copy({ size: 16, color: C.quiet, width: 2 })}
		</IconButton>
	);
}

function IconButton({
	label,
	onClick,
	children,
}: {
	label: string;
	onClick: () => void;
	children: React.ReactNode;
}) {
	return (
		<button
			type="button"
			className="q-row"
			onClick={onClick}
			title={label}
			aria-label={label}
			style={{
				width: 36,
				height: 36,
				border: 0,
				background: "none",
				borderRadius: 8,
				display: "grid",
				placeItems: "center",
				padding: 0,
			}}
		>
			{children}
		</button>
	);
}

/** "Used 2 memories: Dinner preferences, Soccer days", linking to the notes. */
function MemoryLine({ used }: { used: UsedMemory[] }) {
	if (used.length === 0) return null;
	return (
		<Link
			to="/settings/memory"
			title="Notes Quill remembered for this reply. Open to see or change them."
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				marginBottom: 8,
				fontSize: 13,
				color: C.quiet,
				textDecoration: "none",
				background: C.paper,
				border: `1px solid ${C.line}`,
				borderRadius: 999,
				padding: "3px 10px 3px 8px",
				maxWidth: "100%",
			}}
		>
			<svg
				width="14"
				height="14"
				viewBox="0 0 24 24"
				fill="none"
				stroke={C.quiet}
				strokeWidth="2"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
				style={{ flex: "none" }}
			>
				<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" />
			</svg>
			<span
				style={{
					whiteSpace: "nowrap",
					overflow: "hidden",
					textOverflow: "ellipsis",
				}}
			>
				Remembered {used.map((u) => u.title).join(", ")}
			</span>
		</Link>
	);
}
