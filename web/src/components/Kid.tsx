import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "#/lib/api";
import { kidsApi } from "#/lib/kids";
import { useMe } from "#/lib/session";
import { speak, stopSpeaking, unlockSpeech, useSpeaking } from "#/lib/speak";
import { isEarlyReader, useTalk, useVoiceMode } from "#/lib/voice";
import { C, Composer, Mark } from "./shell";

// ---------- small shared bits ----------

const SPEAKER =
	"M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13";

function SpeakerIcon({
	size = 14,
	color = "currentColor",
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
			strokeWidth="2.2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={SPEAKER} />
		</svg>
	);
}

function MicIcon({
	size = 30,
	color = "#fff", // theme: keep (white on the kid's colour)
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
			strokeWidth="2.2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<rect x="9" y="3" width="6" height="11" rx="3" />
			<path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
		</svg>
	);
}

/** "Reading to you": shows while Quill is talking, tap to stop. */
export function ReadingChip({ id }: { id: string }) {
	const now = useSpeaking();
	if (now !== id) return null;
	return (
		<button
			type="button"
			onClick={stopSpeaking}
			className="q-scale-in"
			aria-label="Stop reading"
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 7,
				border: 0,
				borderRadius: 999,
				background: "var(--kid-soft)",
				color: "var(--kid)",
				padding: "5px 12px 5px 10px",
				fontSize: 13.5,
				fontWeight: 600,
				cursor: "pointer",
			}}
		>
			<span className="q-bars" aria-hidden="true">
				<i />
				<i />
				<i />
				<i />
			</span>
			Reading to you
		</button>
	);
}

/** Dots to count: 5 shows five dots, so a 7-year-old can see the number. */
export function Dots({ n }: { n: number }) {
	const size = n > 10 ? 7 : 10;
	return (
		<span
			aria-hidden="true"
			style={{
				display: "grid",
				gridTemplateColumns: `repeat(${Math.min(n, n > 10 ? 10 : 5)}, ${size}px)`,
				gap: n > 10 ? 3 : 4,
				justifyContent: "center",
			}}
		>
			{Array.from({ length: n }, (_, i) => `dot${i}`).map((k) => (
				<span
					key={k}
					style={{
						width: size,
						height: size,
						borderRadius: size,
						background: "var(--kid)",
					}}
				/>
			))}
		</span>
	);
}

// ---------- hold to talk ----------

/**
 * The big round button: hold it and talk, let go to send. Also works by
 * tapping once to start and again to send, for little fingers that let go
 * too soon.
 */
export function TalkButton({
	onText,
	size = 132,
	label = true,
}: {
	onText: (t: string) => void;
	size?: number;
	label?: boolean;
}) {
	const mode = useVoiceMode();
	const talk = useTalk(mode, onText);
	const downAt = useRef(0);
	if (mode === "off") return null;
	const listening = talk.state === "listening";
	const hearing = talk.state === "hearing";

	function down(e: React.PointerEvent) {
		e.preventDefault();
		(e.target as Element).setPointerCapture?.(e.pointerId);
		unlockSpeech();
		stopSpeaking();
		if (listening) {
			talk.stop();
			return;
		}
		downAt.current = Date.now();
		void talk.start();
	}
	function up() {
		// A quick tap keeps listening until the next tap; a hold sends on release.
		if (listening && Date.now() - downAt.current > 600) talk.stop();
	}

	const ring = 1 + talk.level * 0.35;
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				alignItems: "center",
				gap: 12,
			}}
		>
			<button
				type="button"
				onPointerDown={down}
				onPointerUp={up}
				onPointerCancel={() => listening && talk.cancel()}
				onContextMenu={(e) => e.preventDefault()}
				aria-label={listening ? "Listening. Let go to send" : "Hold to talk"}
				aria-pressed={listening}
				disabled={hearing}
				className="q-talk"
				data-on={listening ? "" : undefined}
				style={{
					position: "relative",
					width: size,
					height: size,
					borderRadius: "50%",
					border: 0,
					background: "var(--kid)",
					display: "grid",
					placeItems: "center",
					cursor: "pointer",
					touchAction: "none",
					userSelect: "none",
					WebkitUserSelect: "none",
					WebkitTouchCallout: "none",
					boxShadow: `0 0 0 ${listening ? 10 + talk.level * 26 : 14}px var(--kid-mid)`,
					transform: listening ? `scale(${ring})` : undefined,
					transition: "transform .08s linear, box-shadow .12s ease-out",
					opacity: hearing ? 0.7 : 1,
				}}
			>
				{hearing ? (
					<span
						className="q-code-spin"
						style={{
							width: size * 0.26,
							height: size * 0.26,
							borderColor: "#fff", // theme: keep (on the kid's colour)
							borderTopColor: "transparent",
						}}
					/>
				) : (
					<MicIcon size={size * 0.3} />
				)}
			</button>
			{label && (
				<div style={{ minHeight: 48, textAlign: "center", maxWidth: 520 }}>
					<div style={{ fontWeight: 600, fontSize: 19, color: C.ink }}>
						{hearing
							? "Listening back…"
							: listening
								? `Let go to send · 0:${String(talk.seconds).padStart(2, "0")}`
								: "Hold to talk"}
					</div>
					{(talk.heard || talk.error) && (
						<div
							style={{
								marginTop: 6,
								fontSize: 16,
								color: talk.error ? "var(--q-c-b42318)" : C.ink2,
							}}
						>
							{talk.error ?? `"${talk.heard}"`}
						</div>
					)}
				</div>
			)}
		</div>
	);
}

// ---------- start screens ----------

/** Footer for kids: who can see, and time left today. */
function KidFooter({ right }: { right?: React.ReactNode }) {
	const { data: time } = useQuery({
		queryKey: ["myTime"],
		queryFn: api.myTime,
	});
	const left = time?.minutes_left;
	return (
		<footer
			style={{
				display: "flex",
				alignItems: "center",
				gap: 12,
				padding: "12px 24px max(14px, env(safe-area-inset-bottom))",
				fontSize: 13.5,
				color: C.quiet,
				flexWrap: "wrap",
			}}
		>
			<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
				<svg
					width="15"
					height="15"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
					<circle cx="12" cy="12" r="3" />
				</svg>
				Mom or Dad can read your chats
			</span>
			<span style={{ flex: 1 }} />
			{right ??
				(left != null && (
					<span>
						{left <= 0
							? "Time's nearly up"
							: left >= 90
								? `${Math.round(left / 60)} hours left today`
								: `${left} minute${left === 1 ? "" : "s"} left today`}
					</span>
				))}
		</footer>
	);
}

type Start = {
	title: string;
	sub: string;
	prompt: string;
	art: React.ReactNode;
	draft?: boolean;
};

const tile = (d: string) => (
	<span
		aria-hidden="true"
		style={{
			width: 40,
			height: 40,
			borderRadius: 12,
			background: "var(--kid-soft)",
			display: "grid",
			placeItems: "center",
		}}
	>
		<svg
			aria-hidden="true"
			width="20"
			height="20"
			viewBox="0 0 24 24"
			fill="none"
			stroke="var(--kid)"
			strokeWidth="2.1"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={d} />
		</svg>
	</span>
);

const READS: Start[] = [
	{
		title: "Homework help",
		sub: "I'll give you hints",
		prompt:
			"I'm stuck on my homework. Can you give me a hint? Here's the question: ",
		draft: true,
		art: tile("M4 20l4-1 11-11-3-3L5 16zM14 6l3 3"),
	},
	{
		title: "Make a quiz",
		sub: "For you or a friend",
		prompt:
			"Make me a fun quiz game with 8 questions. Ask me what it should be about first.",
		art: tile(
			"M9.1 9a3 3 0 1 1 4 2.8c-.7.3-1.1 1-1.1 1.7V14M12 18h.01M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
		),
	},
	{
		title: "Spelling practice",
		sub: "Words you're learning",
		prompt:
			"Help me practise my spelling words. Ask me which words first, then test me one at a time.",
		art: tile("M4 19l4-14 4 14M5.5 14h5M15 12h5M15 16h5"),
	},
	{
		title: "Ask me anything",
		sub: "Why, how, what if…",
		prompt: "I have a question: ",
		draft: true,
		art: tile(
			"M12 3l2.4 5 5.6.8-4 3.9 1 5.5L12 15.6 7 18.2l1-5.5-4-3.9 5.6-.8z",
		),
	},
];

const EARLY: Start[] = [
	{
		title: "Counting game",
		sub: "Let's count together",
		prompt: "Make me a counting game with big pictures to tap.",
		art: (
			<svg width="92" height="72" viewBox="0 0 92 72" aria-hidden="true">
				{[
					[30, 18],
					[52, 12],
					[72, 24],
					[36, 44],
					[62, 48],
				].map(([x, y]) => (
					<circle
						key={`${x}${y}`}
						cx={x}
						cy={y}
						r="10"
						fill="var(--q-c-e2552d)"
					/>
				))}
			</svg>
		),
	},
	{
		title: "Matching game",
		sub: "Find the pairs",
		prompt: "Make me a matching game with animal pictures.",
		art: (
			<svg width="92" height="72" viewBox="0 0 92 72" aria-hidden="true">
				<rect
					x="16"
					y="12"
					width="30"
					height="44"
					rx="6"
					fill="var(--q-c-3b5bdb)"
					transform="rotate(-10 31 34)"
				/>
				<rect
					x="46"
					y="12"
					width="30"
					height="44"
					rx="6"
					fill="var(--q-c-ffffff)"
					stroke="var(--q-c-3b5bdb)"
					strokeWidth="3"
					transform="rotate(8 61 34)"
				/>
				<circle cx="61" cy="34" r="7" fill="var(--q-c-f2b705)" />
			</svg>
		),
	},
	{
		title: "Story time",
		sub: "A story just for you",
		prompt:
			"Tell me a short story. Ask me who the story should be about first.",
		art: (
			<svg width="92" height="72" viewBox="0 0 92 72" aria-hidden="true">
				<path
					d="M46 18c-8-6-20-7-30-4v42c10-3 22-2 30 4z"
					fill="var(--q-c-2b8a6e)"
				/>
				<path
					d="M46 18c8-6 20-7 30-4v42c-10-3-22-2-30 4z"
					fill="var(--q-c-6cc2a5)"
				/>
			</svg>
		),
	},
	{
		title: "Ask a question",
		sub: "Ask me anything",
		prompt: "I want to ask you a question.",
		art: (
			<svg width="92" height="72" viewBox="0 0 92 72" aria-hidden="true">
				<circle cx="46" cy="36" r="26" fill="var(--q-c-7c4dde)" />
				<text
					x="46"
					y="47"
					textAnchor="middle"
					fontSize="32"
					fontWeight="700"
					fill="var(--q-c-ffffff)"
					fontFamily="system-ui, sans-serif"
				>
					?
				</text>
			</svg>
		),
	},
];

/** The new-chat screen for kids: Emma's (reads) or Leo's (just starting). */
export function KidHome({
	onSend,
	error,
}: {
	onSend: (text: string) => void;
	error: string | null;
}) {
	const me = useMe();
	return (
		<>
			<KidNotes early={isEarlyReader(me)} />
			{isEarlyReader(me) ? (
				<EarlyHome onSend={onSend} error={error} />
			) : (
				<ReadsHome onSend={onSend} error={error} />
			)}
		</>
	);
}

/** Notes from Mom or Dad, at the top of the start screen, with a heart back. */
function KidNotes({ early }: { early: boolean }) {
	const qc = useQueryClient();
	const { data } = useQuery({
		queryKey: ["myNotes"],
		queryFn: kidsApi.myNotes,
	});
	const notes = data?.notes ?? [];
	const [hearted, setHearted] = useState<Set<string>>(new Set());
	// Mark them seen once they're on screen.
	useEffect(() => {
		for (const n of notes)
			if (!n.seen_at) void kidsApi.noteAction(n.id, "seen");
	}, [notes]);
	if (notes.length === 0) return null;
	async function heart(id: string) {
		setHearted((h) => new Set(h).add(id));
		await kidsApi.noteAction(id, "heart");
		setTimeout(
			() => void qc.invalidateQueries({ queryKey: ["myNotes"] }),
			1600,
		);
	}
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 10,
				padding: "16px 24px 0",
				maxWidth: 760,
				width: "100%",
				margin: "0 auto",
				boxSizing: "border-box",
			}}
		>
			{notes.map((n) => {
				const on = hearted.has(n.id);
				const from = n.from_name ?? "Mom or Dad";
				return (
					<div
						key={n.id}
						className="q-rise"
						style={{
							display: "flex",
							alignItems: "center",
							gap: 12,
							background: "var(--kid-soft)",
							borderRadius: 20,
							padding: "12px 14px",
						}}
					>
						<span
							aria-hidden="true"
							style={{
								width: 38,
								height: 38,
								borderRadius: 99,
								background: n.from_color ?? "var(--kid)",
								color: "#fff", // theme: keep (white on a person's colour)
								display: "grid",
								placeItems: "center",
								fontWeight: 700,
								flex: "none",
							}}
						>
							{from.slice(0, 1).toUpperCase()}
						</span>
						<div
							style={{
								flex: 1,
								minWidth: 0,
								fontSize: early ? 19 : 16.5,
								lineHeight: 1.4,
							}}
						>
							<b
								style={{
									fontWeight: 600,
									display: "block",
									fontSize: early ? 15 : 13.5,
									color: C.ink2,
								}}
							>
								Note from {from}
							</b>
							{n.text}
						</div>
						{early && (
							<HearButton
								id={`note-${n.id}`}
								text={`Note from ${from}. ${n.text}`}
								label="Hear it"
							/>
						)}
						<button
							type="button"
							onClick={() => heart(n.id)}
							disabled={on}
							aria-label={on ? "Heart sent" : `Send ${from} a heart`}
							className="q-btn"
							style={{
								width: 48,
								height: 48,
								borderRadius: 99,
								border: 0,
								background: on ? "var(--q-c-e5484d)" : "var(--q-c-ffffff)",
								display: "grid",
								placeItems: "center",
								cursor: on ? "default" : "pointer",
								flex: "none",
								transform: on ? "scale(1.12)" : undefined,
								transition: "transform .3s var(--q-ease), background .2s",
							}}
						>
							<svg
								width="24"
								height="24"
								viewBox="0 0 24 24"
								aria-hidden="true"
								fill={on ? "#fff" /* theme: keep */ : "none"}
								stroke={on ? "#fff" /* theme: keep */ : "var(--q-c-e5484d)"}
								strokeWidth="2"
								strokeLinejoin="round"
							>
								<path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z" />
							</svg>
						</button>
					</div>
				);
			})}
		</div>
	);
}

function ReadsHome({
	onSend,
	error,
}: {
	onSend: (text: string) => void;
	error: string | null;
}) {
	const me = useMe();
	const [draft, setDraft] = useState("");
	return (
		<>
			<div
				className="q-stagger q-start"
				style={{
					flex: 1,
					overflowY: "auto",
					display: "flex",
					flexDirection: "column",
					justifyContent: "center",
					padding: "24px 40px",
					gap: 22,
					width: "100%",
					maxWidth: 960,
					margin: "0 auto",
					boxSizing: "border-box",
				}}
			>
				<h1
					style={{
						margin: 0,
						fontFamily: C.serif,
						fontWeight: 400,
						fontSize: "clamp(34px, 6vw, 52px)",
						lineHeight: 1.05,
					}}
				>
					Hi {me.display_name}! What shall we do?
				</h1>
				<div>
					<Composer
						key={draft}
						initialText={draft}
						big
						placeholder="Ask a question or say what to make"
						onSend={(t) => onSend(t)}
						autoFocus
					/>
					{error && (
						<p
							style={{
								margin: "10px 4px 0",
								fontSize: 15,
								color: "var(--q-c-b42318)",
							}}
						>
							{error}
						</p>
					)}
				</div>
				<div
					className="q-kid-starts"
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
						gap: 14,
					}}
				>
					{READS.map((s) => (
						<button
							key={s.title}
							type="button"
							className="q-card"
							onClick={() => (s.draft ? setDraft(s.prompt) : onSend(s.prompt))}
							style={{
								textAlign: "left",
								border: `1px solid ${C.line}`,
								background: "var(--q-c-ffffff)",
								borderRadius: 20,
								padding: 18,
								display: "flex",
								flexDirection: "column",
								gap: 12,
								minHeight: 132,
								color: C.ink,
								font: "inherit",
								cursor: "pointer",
							}}
						>
							{s.art}
							<span>
								<b style={{ display: "block", fontSize: 17, fontWeight: 600 }}>
									{s.title}
								</b>
								<span
									style={{
										display: "block",
										fontSize: 14.5,
										color: C.quiet,
										marginTop: 3,
									}}
								>
									{s.sub}
								</span>
							</span>
						</button>
					))}
				</div>
			</div>
			<KidFooter />
		</>
	);
}

function EarlyHome({
	onSend,
	error,
}: {
	onSend: (text: string) => void;
	error: string | null;
}) {
	const me = useMe();
	const [typing, setTyping] = useState(false);
	const hello = `Hi ${me.display_name}! What shall we do? Pick a picture, or hold the big button and talk to me.`;
	return (
		<>
			<div
				className="q-stagger q-start"
				style={{
					flex: 1,
					overflowY: "auto",
					display: "flex",
					flexDirection: "column",
					alignItems: "center",
					justifyContent: "center",
					padding: "20px 28px",
					gap: 26,
				}}
			>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 14,
						flexWrap: "wrap",
						justifyContent: "center",
					}}
				>
					<Mark size={46} />
					<h1
						style={{
							margin: 0,
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: "clamp(40px, 7vw, 60px)",
							lineHeight: 1,
						}}
					>
						Hi {me.display_name}!
					</h1>
					<ReadingChip id="hello" />
					<HearButton id="hello" text={hello} label="Hear me" />
				</div>
				<div
					className="q-kid-pics"
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
						gap: 16,
						width: "100%",
						maxWidth: 980,
					}}
				>
					{EARLY.map((s) => (
						// A div, so "Tap to hear" can sit inside without nesting buttons.
						<div
							key={s.title}
							className="q-card q-pic"
							style={{
								position: "relative",
								border: `1px solid ${C.line}`,
								borderRadius: 26,
								background: "var(--q-c-ffffff)",
								padding: "22px 12px 14px",
								display: "flex",
								flexDirection: "column",
								alignItems: "center",
								gap: 10,
							}}
						>
							<button
								type="button"
								onClick={() => {
									unlockSpeech();
									onSend(s.prompt);
								}}
								aria-label={s.title}
								style={{
									position: "absolute",
									inset: 0,
									border: 0,
									background: "transparent",
									borderRadius: 26,
									cursor: "pointer",
								}}
							/>
							{s.art}
							<b
								style={{
									fontSize: 20,
									fontWeight: 700,
									textAlign: "center",
									pointerEvents: "none",
								}}
							>
								{s.title}
							</b>
							<HearButton id={s.title} text={`${s.title}. ${s.sub}.`} />
						</div>
					))}
				</div>
				{typing ? (
					<div style={{ width: "100%", maxWidth: 720 }}>
						<Composer
							big
							placeholder="Type to Quill"
							onSend={(t) => onSend(t)}
							autoFocus
						/>
					</div>
				) : (
					<TalkButton onText={onSend} />
				)}
				{error && (
					<p style={{ margin: 0, fontSize: 16, color: "var(--q-c-b42318)" }}>
						{error}
					</p>
				)}
			</div>
			<KidFooter
				right={
					<button
						type="button"
						onClick={() => setTyping(!typing)}
						style={{
							border: 0,
							background: "none",
							font: "inherit",
							fontSize: 14,
							color: C.ink2,
							cursor: "pointer",
							display: "inline-flex",
							alignItems: "center",
							gap: 6,
							padding: 8,
						}}
					>
						{typing ? (
							<MicIcon size={15} color={C.ink2} />
						) : (
							<span aria-hidden="true">✎</span>
						)}
						{typing ? "Talk instead" : "Type instead"}
					</button>
				}
			/>
		</>
	);
}

function HearButton({
	id,
	text,
	label = "Tap to hear",
}: {
	id: string;
	text: string;
	label?: string;
}) {
	const now = useSpeaking();
	if (now === id && label !== "Tap to hear") return null;
	return (
		<button
			type="button"
			onClick={(e) => {
				e.stopPropagation();
				if (now === id) stopSpeaking();
				else speak(id, text, { rate: 0.95 });
			}}
			style={{
				position: "relative",
				zIndex: 1,
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				border: 0,
				borderRadius: 999,
				background: now === id ? "var(--kid-soft)" : "transparent",
				color: now === id ? "var(--kid)" : C.quiet,
				padding: "6px 12px",
				fontSize: 14,
				fontWeight: 500,
				cursor: "pointer",
			}}
		>
			<SpeakerIcon size={15} />
			{now === id ? "Reading…" : label}
		</button>
	);
}

// ---------- chatting, for kids who are just starting ----------

function SayAgain({
	btn,
	reply,
}: {
	btn: React.CSSProperties;
	reply: { id: string; text: string } | null;
}) {
	const now = useSpeaking();
	const on = !!reply && now === reply.id;
	return (
		<button
			type="button"
			style={{
				...btn,
				visibility: reply ? "visible" : "hidden",
				...(on
					? {
							background: "var(--kid-soft)",
							color: "var(--kid)",
							borderColor: "transparent",
						}
					: {}),
			}}
			onClick={() => {
				if (!reply) return;
				if (on) stopSpeaking();
				else speak(reply.id, reply.text, { rate: 0.95 });
			}}
		>
			{on ? (
				<span className="q-bars" aria-hidden="true">
					<i />
					<i />
					<i />
					<i />
				</span>
			) : (
				<SpeakerIcon size={18} />
			)}
			{on ? "Reading to you" : "Say it again"}
		</button>
	);
}

/** Leo's bottom bar: Say it again · the big mic · Type. */
export function TalkBar({
	onSend,
	lastReply,
	onType,
}: {
	onSend: (t: string) => void;
	lastReply: { id: string; text: string } | null;
	onType: () => void;
}) {
	const btn: React.CSSProperties = {
		display: "inline-flex",
		alignItems: "center",
		gap: 8,
		minHeight: 48,
		padding: "0 18px",
		borderRadius: 999,
		border: `1px solid ${C.line2}`,
		background: "var(--q-c-ffffff)",
		font: "inherit",
		fontSize: 16,
		fontWeight: 600,
		color: C.ink,
		cursor: "pointer",
	};
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				gap: 18,
				padding: "10px 16px max(14px, env(safe-area-inset-bottom))",
			}}
		>
			<SayAgain btn={btn} reply={lastReply} />
			<TalkButton onText={onSend} size={86} label={false} />
			<button type="button" style={btn} onClick={onType}>
				<span aria-hidden="true">✎</span>
				Type
			</button>
		</div>
	);
}
