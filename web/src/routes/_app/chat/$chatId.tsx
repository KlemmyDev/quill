import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
	AssistantMessage,
	LiveMessage,
	liveStatus,
	UserBubble,
} from "#/components/Messages";
import { C, ChatHeader, Composer, Disclaimer } from "#/components/shell";
import { ApiError, api } from "#/lib/api";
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
	const { reply, context } = useLiveReply(chatId);
	const scroller = useRef<HTMLDivElement>(null);
	const stick = useRef(true);

	// Follow the reply as it streams, unless the reader has scrolled up.
	useLayoutEffect(() => {
		const el = scroller.current;
		if (el && stick.current) el.scrollTop = el.scrollHeight;
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset scrolling when the chat changes
	useEffect(() => {
		stick.current = true;
	}, [chatId]);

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

	const messages = data?.messages ?? [];
	const lastAssistant = [...messages]
		.reverse()
		.find((m) => m.role === "assistant");
	const busy = !!reply && reply.phase !== "error";
	const status = liveStatus(reply);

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
					stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
				}}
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
						m.role === "user" ? (
							<UserBubble key={m.id} m={m} />
						) : m.role === "assistant" ? (
							<AssistantMessage
								key={m.id}
								m={m}
								onRetry={
									m.id === lastAssistant?.id && !busy
										? () => startReply(qc, chatId, null)
										: undefined
								}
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
					<div>
						<Composer
							key={chatId}
							busy={busy}
							context={context}
							placeholder={
								me.role === "kid" ? "Ask Quill a question" : "Message Quill"
							}
							onSend={(t) => {
								stick.current = true;
								clearError(chatId);
								void startReply(qc, chatId, t);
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
