import { Link } from "@tanstack/react-router";
import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
	attachmentsOf,
	carriedFrom,
	isPicture,
	learnedMemories,
	type Message,
	usedMemories,
} from "#/lib/api";
import { liveSegments, segments } from "#/lib/artifacts";
import { liveAsks, splitAsks } from "#/lib/asks";
import type { ToolStep } from "#/lib/connectors";
import { canSpeak, speak, stopSpeaking, useSpeaking } from "#/lib/speak";
import type { LiveReply } from "#/lib/streams";
import { RichText } from "./Artifacts";
import { AskCard } from "./AskCard";
import { ApprovalCard, ToolSteps } from "./Connectors";
import { MemoryChips } from "./MemoryChips";
import { MeshIcon, parseMeshSent } from "./MeshRadio";
import { attachmentDetail, C, FileChip, Icon, SentPicture } from "./shell";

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
	const all = attachmentsOf(m);
	const pictures = all.filter(isPicture);
	const files = all.filter((f) => !isPicture(f));
	return (
		<div
			data-mid={m.id}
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
			{pictures.length > 0 && (
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						gap: 8,
						justifyContent: "flex-end",
					}}
				>
					{pictures.map((f) => (
						<SentPicture key={f.id} file={f} />
					))}
				</div>
			)}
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
			className="q-bubble"
			style={{
				background: C.bubble,
				borderRadius: 20,
				padding: "12px 16px",
				fontSize: 16,
				lineHeight: 1.5,
				whiteSpace: "pre-wrap",
				// Break long links or words only when they can't fit; short
				// messages keep their natural width.
				overflowWrap: "break-word",
				wordBreak: "normal",
				maxWidth: "100%",
				minWidth: 0,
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
	onExpand,
	followUps,
	onFollowUp,
	onAnswer,
	answered,
}: {
	m: Message;
	onRetry?: () => void;
	/** For the newest reply sent over the mesh: ask again here, in full. */
	onExpand?: () => void;
	/** Set while this reply's questions can still be answered. */
	onAnswer?: (text: string) => void;
	/** The person's message after this reply, to show what they picked. */
	answered?: string;
	/** Quick next steps, shown under the newest reply only. */
	followUps?: { label: string; ask: string }[];
	onFollowUp?: (ask: string) => void;
}) {
	const { text, asks } = splitAsks(m.content);
	const plain = text.replace(/\[\[artifact:[^\]]+\]\]/g, "").trim();
	return (
		<div data-mid={m.id} style={{ fontSize: 16, lineHeight: 1.6 }}>
			<MemoryChips used={usedMemories(m)} where="top" />
			{m.steps && <ToolSteps steps={parseSteps(m.steps)} />}
			{m.reasoning && <Thought text={m.reasoning} />}
			{text && <RichText parts={segments(text)} />}
			{asks.length > 0 && (
				<AskCard
					asks={asks}
					onAnswer={m.status === "done" ? onAnswer : undefined}
					answered={answered}
				/>
			)}
			<MemoryChips learned={learnedMemories(m)} where="bottom" />
			<MeshNote raw={m.mesh_sent} onExpand={onExpand} />
			{m.status === "stopped" && (
				<p style={{ margin: "8px 0 0", fontSize: 13, color: C.quiet }}>
					You stopped this reply.
				</p>
			)}
			{m.status === "error" && (
				<p
					style={{
						margin: "8px 0 0",
						fontSize: 13,
						color: "var(--q-c-b42318)",
					}}
				>
					The reply was cut off.
				</p>
			)}
			<div
				style={{ display: "flex", gap: 2, marginTop: 10, alignItems: "center" }}
			>
				<CopyButton text={plain} />
				{plain && <ReadAloud id={m.id} text={plain} />}
				{onRetry && (
					<IconButton label="Try again" onClick={onRetry}>
						{Icon.retry({ size: 16, color: C.quiet, width: 2 })}
					</IconButton>
				)}
			</div>
			{followUps &&
				onFollowUp &&
				m.content &&
				m.status === "done" &&
				asks.length === 0 && (
					<div
						className="q-rise"
						style={{
							display: "flex",
							gap: 8,
							flexWrap: "wrap",
							marginTop: 12,
							animationDelay: "120ms",
						}}
					>
						{followUps.map((f) => (
							<button
								key={f.label}
								type="button"
								className="q-btn q-chip"
								onClick={() => onFollowUp(f.ask)}
								style={{
									border: `1px solid ${C.line2}`,
									background: "var(--q-c-ffffff)",
									borderRadius: 999,
									padding: "0 14px",
									minHeight: 36,
									fontSize: 14,
									color: C.ink,
									cursor: "pointer",
								}}
							>
								{f.label}
							</button>
						))}
					</div>
				)}
		</div>
	);
}

/** "Sent over the mesh radio", how much of it went, and Expand. */
function MeshNote({
	raw,
	onExpand,
}: {
	raw: string | null | undefined;
	onExpand?: () => void;
}) {
	const sent = parseMeshSent(raw);
	if (!sent) return null;
	const whole = sent.sent >= sent.parts;
	const text = whole
		? sent.parts === 1
			? "Sent over the mesh radio"
			: `Sent over the mesh radio in ${sent.parts} parts`
		: sent.sent === 0
			? "This didn't go over the mesh radio. The whole answer is here."
			: `${sent.sent} of ${sent.parts} parts went over the mesh radio. The whole answer is here.`;
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				gap: 8,
				flexWrap: "wrap",
				marginTop: 10,
				fontSize: 13,
				color: C.quiet,
			}}
		>
			<MeshIcon />
			<span>{text}</span>
			{onExpand && (
				<button
					type="button"
					className="q-btn q-chip"
					onClick={onExpand}
					style={{
						border: `1px solid ${C.line2}`,
						background: "var(--q-c-ffffff)",
						borderRadius: 999,
						padding: "0 12px",
						minHeight: 32,
						fontSize: 13,
						color: C.ink,
						cursor: "pointer",
					}}
				>
					Expand
				</button>
			)}
		</div>
	);
}

function ReadAloud({ id, text }: { id: string; text: string }) {
	const now = useSpeaking();
	if (!canSpeak()) return null;
	const on = now === id;

	function toggle() {
		if (on) stopSpeaking();
		else speak(id, text);
	}

	if (!on)
		return (
			<IconButton label="Read aloud" onClick={toggle}>
				<svg
					width="17"
					height="17"
					viewBox="0 0 24 24"
					fill="none"
					stroke={C.quiet}
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M11 5 6 9H3v6h3l5 4z" />
					<path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
				</svg>
			</IconButton>
		);
	return (
		<button
			type="button"
			onClick={toggle}
			aria-label="Stop reading aloud"
			className="q-scale-in"
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 8,
				border: 0,
				background: C.ink,
				color: "var(--q-c-ffffff)",
				borderRadius: 999,
				padding: "0 12px 0 10px",
				minHeight: 32,
				fontSize: 13,
				fontWeight: 600,
				cursor: "pointer",
				margin: "0 4px",
			}}
		>
			<svg
				width="12"
				height="12"
				viewBox="0 0 24 24"
				fill="var(--q-c-ffffff)"
				aria-hidden="true"
			>
				<rect x="6" y="5" width="4" height="14" rx="1" />
				<rect x="14" y="5" width="4" height="14" rx="1" />
			</svg>
			Reading aloud
			<span aria-hidden="true" className="q-bars">
				<i />
				<i />
				<i />
				<i />
			</span>
		</button>
	);
}

/** The reply being written, with the status line the canvas shows above the composer. */
function parseSteps(j: string): ToolStep[] {
	try {
		return JSON.parse(j);
	} catch {
		return [];
	}
}

export function LiveMessage({
	reply,
	onRetry,
	onUseHome,
	chatId,
}: {
	reply: LiveReply;
	onRetry: () => void;
	/** The chat uses another API: switch it to the home server and try again. */
	onUseHome?: () => void;
	chatId: string;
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
					background: "var(--q-c-faf6ef)",
					border: "1px solid var(--q-c-efe6d6)",
					borderRadius: 18,
					padding: "16px 18px",
				}}
			>
				<span
					style={{
						width: 34,
						height: 34,
						borderRadius: "50%",
						background: "var(--q-c-ffffff)",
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
						stroke="var(--q-c-b45309)"
						strokeWidth="1.9"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M20 12a8 8 0 11-2.4-5.7" />
						<path d="M20 4v5h-5" />
					</svg>
				</span>
				<span style={{ flex: 1, lineHeight: 1.5 }}>
					<b style={{ fontWeight: 600, fontSize: 16, color: C.ink }}>
						{offline ? "Quill couldn't answer just now" : reply.error}
					</b>
					<br />
					<span style={{ fontSize: 15, color: C.ink3 }}>
						{offline && onUseHome
							? "It couldn't reach the API. Your message is saved: try again, or use the home server for now."
							: offline
								? "It tried a few times. The model computer might be asleep or still loading. Your message is saved, so just try again in a moment."
								: "Your message is saved, so nothing is lost."}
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
								color: "var(--q-c-ffffff)",
								borderRadius: 10,
								padding: "0 16px",
								minHeight: 40,
								fontWeight: 600,
								cursor: "pointer",
							}}
						>
							Try again
						</button>
						{onUseHome && (
							<button
								type="button"
								onClick={onUseHome}
								style={{
									border: "1px solid var(--q-c-d8d8d3)",
									background: "var(--q-c-ffffff)",
									color: C.ink,
									borderRadius: 10,
									padding: "0 16px",
									minHeight: 40,
									fontWeight: 600,
									cursor: "pointer",
								}}
							>
								Use Home server
							</button>
						)}
						{offline && !onUseHome && (
							<Link
								to="/settings/status"
								style={{
									display: "grid",
									placeItems: "center",
									textDecoration: "none",
									border: "1px solid var(--q-c-d8d8d3)",
									background: "var(--q-c-ffffff)",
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
	const live = liveAsks(reply.text ?? "");
	return (
		<div
			aria-live="polite"
			className="q-in"
			style={{ fontSize: 16, lineHeight: 1.6 }}
		>
			<MemoryChips used={reply.memories ?? []} where="top" />
			{reply.steps && reply.steps.length > 0 && (
				<ToolSteps steps={reply.steps} live />
			)}
			{reply.approval && <ApprovalCard chatId={chatId} a={reply.approval} />}
			{reply.reasoning && <Thought text={reply.reasoning} live={!reply.text} />}
			{reply.text ? (
				<>
					{live.text.trim() && (
						<div
							className={live.asks.length || live.pending ? undefined : "caret"}
						>
							<RichText parts={liveSegments(live.text)} skills={reply.skills} />
						</div>
					)}
					{live.asks.length > 0 && <AskCard asks={live.asks} />}
					{live.pending && (
						<p style={{ margin: "10px 0 0", fontSize: 14, color: C.quiet }}>
							Writing a question…
						</p>
					)}
				</>
			) : (
				!reply.reasoning && !reply.approval && <Dots />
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
			color: "var(--q-c-b45309)",
			text: `Quill is answering ${n} in the family right now. You're next.`,
		};
	}
	if (reply.phase === "retrying")
		return {
			color: "var(--q-c-b45309)",
			text: "That didn't go through, so Quill is trying again. No need to do anything.",
		};
	if (reply.phase === "waking")
		return {
			color: "var(--q-c-b45309)",
			text: "Waking up the model. After a quiet spell this can take up to a minute; your message will send by itself.",
		};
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
					minHeight: 32,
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
			className="q-row q-icon-btn"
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
