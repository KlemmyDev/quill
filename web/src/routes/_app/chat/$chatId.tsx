import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { ContextViewer } from "#/components/ContextViewer";
import {
	AssistantMessage,
	CarriedSummary,
	LiveMessage,
	liveStatus,
	UserBubble,
} from "#/components/Messages";
import { C, ChatHeader, Composer, Disclaimer, Icon } from "#/components/shell";
import { ApiError, api } from "#/lib/api";
import { usePresence } from "#/lib/motion";
import { useMe } from "#/lib/session";
import { clearError, startReply, stopReply, useLiveReply } from "#/lib/streams";

export const Route = createFileRoute("/_app/chat/$chatId")({
	component: ChatPage,
});

function ChatPage() {
	const { chatId } = Route.useParams();
	const me = useMe();
	const qc = useQueryClient();
	const { data, error, isPending } = useQuery({
		queryKey: ["chat", chatId],
		queryFn: () => api.chat(chatId),
	});
	const { reply, context: liveContext } = useLiveReply(chatId);
	const navigate = useNavigate();
	const [dismissed, setDismissed] = useState<string | null>(null);
	const [summing, setSumming] = useState(false);
	const [sumError, setSumError] = useState<string | null>(null);
	const [showContext, setShowContext] = useState(false);
	const closeContext = useCallback(() => setShowContext(false), []);
	const scroller = useRef<HTMLDivElement>(null);
	// Messages already there when the chat opened don't animate; new ones do.
	const seen = useRef<{ chat: string; ids: Set<string> } | null>(null);
	if (data && seen.current?.chat !== chatId)
		seen.current = {
			chat: chatId,
			ids: new Set(data.messages.map((m) => m.id)),
		};
	const isNew = (id: string) => !seen.current?.ids.has(id);
	const stick = useRef(true);
	const [away, setAway] = useState(false);

	// Follow the reply as it streams, unless the reader has scrolled up.
	useLayoutEffect(() => {
		const el = scroller.current;
		if (el && stick.current) el.scrollTop = el.scrollHeight;
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset scrolling when the chat changes
	useEffect(() => {
		stick.current = true;
		setShowContext(false);
		setAway(false);
		if (typeof window !== "undefined") window.speechSynthesis?.cancel();
	}, [chatId]);

	const messages = data?.messages ?? [];
	const lastAssistant = [...messages]
		.reverse()
		.find((m) => m.role === "assistant");
	const busy = !!reply && reply.phase !== "error";
	const status = liveStatus(reply);
	// How full this chat is: from the reply just written, the model's own
	// count for the last reply, or (if the model doesn't report counts)
	// Quill's breakdown of what it will send next.
	const ctxVersion = `${messages.length}-${lastAssistant?.tokens ?? 0}-${busy}`;
	const breakdown = useQuery({
		queryKey: ["context", chatId, ctxVersion],
		queryFn: () => api.chatContext(chatId),
		enabled: messages.length > 0 && !busy && !lastAssistant?.tokens,
		staleTime: 15_000,
	});
	const estimated = breakdown.data
		? {
				used: breakdown.data.parts
					.filter((p) => p.kept)
					.reduce((n, p) => n + p.tokens, 0),
				size: breakdown.data.size,
			}
		: undefined;
	const context =
		liveContext ??
		(lastAssistant?.tokens
			? { used: lastAssistant.tokens, size: data?.context_size ?? null }
			: estimated);
	const pct =
		context?.size && context.size > 0 ? context.used / context.size : 0;
	const showLong = pct >= 0.8 && !busy && dismissed !== chatId;

	if (error) {
		return (
			<main
				style={{
					flex: 1,
					display: "grid",
					placeItems: "center",
					padding: 32,
					textAlign: "center",
				}}
			>
				<div>
					<p style={{ fontFamily: C.serif, fontSize: 36, margin: 0 }}>
						{error instanceof ApiError && error.status === 404
							? "That chat isn't here."
							: "Couldn't open this chat."}
					</p>
					<Link
						to="/chat"
						style={{
							display: "inline-grid",
							placeItems: "center",
							marginTop: 18,
							textDecoration: "none",
							background: C.ink,
							color: "#fff",
							borderRadius: 12,
							minHeight: 44,
							padding: "0 18px",
							fontWeight: 600,
						}}
					>
						Start a new chat
					</Link>
				</div>
			</main>
		);
	}

	async function summarize() {
		setSumming(true);
		setSumError(null);
		try {
			const chat = await api.summarizeChat(chatId);
			void qc.invalidateQueries({ queryKey: ["chats"] });
			navigate({ to: "/chat/$chatId", params: { chatId: chat.id } });
		} catch (e) {
			setSumError(
				e instanceof ApiError ? e.message : "Couldn't sum up this chat.",
			);
		} finally {
			setSumming(false);
		}
	}

	return (
		<main
			style={{
				flex: 1,
				minWidth: 0,
				minHeight: 0,
				display: "flex",
				flexDirection: "column",
				background: "#fff",
			}}
		>
			<ChatHeader />
			<div
				ref={scroller}
				onScroll={(e) => {
					const el = e.currentTarget;
					const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
					stick.current = near;
					const far = el.scrollHeight - el.scrollTop - el.clientHeight > 320;
					if (far !== away) setAway(far);
				}}
				className="q-thread"
				style={{ flex: 1, overflowY: "auto", padding: "12px 40px 24px" }}
			>
				<div
					style={{
						maxWidth: 720,
						margin: "0 auto",
						display: "flex",
						flexDirection: "column",
						gap: 20,
					}}
				>
					{isPending && <p style={{ color: C.quiet }}>Opening…</p>}
					{me.role === "kid" && (
						<div
							style={{
								alignSelf: "center",
								fontSize: 13,
								color: C.quiet,
								background: C.paper,
								border: `1px solid ${C.line}`,
								borderRadius: 999,
								padding: "6px 12px",
							}}
						>
							Mom and Dad can read along with your chats.
						</div>
					)}
					{messages.map((m) =>
						m.role === "system" ? (
							<CarriedSummary key={m.id} m={m} />
						) : m.role === "user" ? (
							<UserBubble key={m.id} m={m} animate={isNew(m.id)} />
						) : m.role === "assistant" ? (
							<AssistantMessage
								key={m.id}
								m={m}
								onRetry={
									m.id === lastAssistant?.id && !busy
										? () => startReply(qc, chatId, null)
										: undefined
								}
								followUps={
									m.id === lastAssistant?.id &&
									!busy &&
									!reply &&
									messages[messages.length - 1]?.id === m.id
										? me.role === "kid"
											? KID_FOLLOW_UPS
											: FOLLOW_UPS
										: undefined
								}
								onFollowUp={(ask) => {
									stick.current = true;
									void startReply(qc, chatId, ask);
								}}
							/>
						) : null,
					)}
					{reply && (
						<LiveMessage
							reply={reply}
							onRetry={() => {
								clearError(chatId);
								void startReply(qc, chatId, null);
							}}
						/>
					)}
				</div>
			</div>
			<div
				style={{
					padding: "0 40px 14px",
					paddingBottom: "max(14px, env(safe-area-inset-bottom))",
				}}
				className="q-dock"
			>
				<div
					style={{
						maxWidth: 720,
						margin: "0 auto",
						display: "flex",
						flexDirection: "column",
						gap: 10,
					}}
				>
					{showLong && (
						<div
							className="q-rise"
							style={{
								display: "flex",
								gap: 14,
								alignItems: "center",
								background: "#fdf6ea",
								borderRadius: 16,
								padding: "14px 16px",
								flexWrap: "wrap",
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
								{Icon.book({ size: 18, color: "#8a5a0b", width: 1.9 })}
							</span>
							<span style={{ flex: 1, minWidth: 220, lineHeight: 1.45 }}>
								<b style={{ fontWeight: 600, fontSize: 15 }}>
									This chat is getting long
								</b>
								<br />
								<span style={{ fontSize: 14, color: C.ink3 }}>
									{sumError ??
										"Quill can only hold so much of one chat in mind, so it may start to forget the beginning."}
								</span>
							</span>
							<button
								type="button"
								onClick={summarize}
								disabled={summing}
								style={{
									border: 0,
									background: C.ink,
									color: "#fff",
									borderRadius: 10,
									padding: "0 14px",
									minHeight: 40,
									fontSize: 14,
									fontWeight: 600,
									whiteSpace: "nowrap",
									cursor: summing ? "wait" : "pointer",
									opacity: summing ? 0.7 : 1,
								}}
							>
								{summing ? "Summing up…" : "New chat with a summary"}
							</button>
							<button
								type="button"
								data-context-ring
								onClick={() => setShowContext(true)}
								style={{
									border: 0,
									background: "none",
									fontSize: 14,
									fontWeight: 600,
									color: C.ink3,
									minHeight: 40,
									padding: "0 6px",
									cursor: "pointer",
									textDecoration: "underline",
									textUnderlineOffset: 3,
								}}
							>
								See what's using it
							</button>
							<button
								type="button"
								onClick={() => setDismissed(chatId)}
								style={{
									border: 0,
									background: "none",
									fontSize: 14,
									fontWeight: 600,
									color: C.ink,
									minHeight: 40,
									padding: "0 6px",
									cursor: "pointer",
								}}
							>
								Keep going
							</button>
						</div>
					)}
					{status && (
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 8,
								fontSize: 13,
								color: C.quiet,
							}}
						>
							<span
								style={{
									width: 7,
									height: 7,
									borderRadius: "50%",
									background: status.color,
								}}
							/>
							{status.text}
						</div>
					)}
					<div style={{ position: "relative" }}>
						<LatestButton
							show={away}
							onClick={() => {
								const el = scroller.current;
								if (!el) return;
								stick.current = true;
								el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
							}}
						/>
						<ContextViewer
							chatId={chatId}
							version={ctxVersion}
							open={showContext}
							onClose={closeContext}
							onSummarize={summarize}
							onJump={() => {
								stick.current = false;
							}}
							summing={summing}
						/>
						<Composer
							key={chatId}
							busy={busy}
							context={context}
							onContext={() => setShowContext((v) => !v)}
							contextOpen={showContext}
							placeholder={
								me.role === "kid" ? "Ask Quill a question" : "Message Quill"
							}
							onSend={(t, files) => {
								stick.current = true;
								clearError(chatId);
								void startReply(
									qc,
									chatId,
									t,
									files.map((f) => f.id),
								);
							}}
							onStop={() => stopReply(chatId)}
							autoFocus
						/>
						<Disclaimer />
					</div>
				</div>
			</div>
		</main>
	);
}

const FOLLOW_UPS = [
	{ label: "Shorter", ask: "Make that shorter." },
	{ label: "More detail", ask: "Go into more detail." },
	{ label: "As a list", ask: "Put that as a short list." },
];

const KID_FOLLOW_UPS = [
	{ label: "Explain it more simply", ask: "Can you explain that more simply?" },
	{ label: "Give me an example", ask: "Can you give me an example?" },
	{ label: "Quiz me", ask: "Can you ask me a question to check I understand?" },
];

function LatestButton({
	show,
	onClick,
}: {
	show: boolean;
	onClick: () => void;
}) {
	const { mounted, state } = usePresence(show, 200);
	if (!mounted) return null;
	return (
		<button
			type="button"
			className="q-latest"
			data-state={state}
			onClick={onClick}
			aria-label="Jump to the newest message"
			style={{
				position: "absolute",
				left: "50%",
				bottom: "calc(100% + 12px)",
				zIndex: 5,
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				border: `1px solid ${C.line}`,
				background: "#fff",
				color: C.ink,
				borderRadius: 999,
				padding: "0 14px 0 10px",
				minHeight: 36,
				fontSize: 13.5,
				fontWeight: 600,
				boxShadow: "0 8px 24px -10px rgba(0,0,0,.25)",
				cursor: "pointer",
			}}
		>
			{Icon.down({ size: 15, width: 2.2 })}
			Latest
		</button>
	);
}
