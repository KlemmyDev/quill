import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	Fragment,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { ArtifactPanel } from "#/components/Artifacts";
import { ChangesPanel } from "#/components/ChangesPanel";
import { ContextViewer } from "#/components/ContextViewer";
import {
	chatFolders,
	FolderIcon,
	folderMode,
	useFoldersReady,
} from "#/components/Folders";
import { TalkBar } from "#/components/Kid";
import {
	AssistantMessage,
	CarriedSummary,
	LiveMessage,
	liveStatus,
	Markdown,
	UserBubble,
} from "#/components/Messages";
import { PhoneBar } from "#/components/PhoneBar";
import { C, ChatHeader, Composer, Disclaimer, Icon } from "#/components/shell";
import { ApiError, api, compactionOf } from "#/lib/api";
import { suggestFollowUps } from "#/lib/followups";
import { names, useReads } from "#/lib/kids";
import { usePresence } from "#/lib/motion";
import { findRef, providersApi } from "#/lib/providers";
import { useMe } from "#/lib/session";
import { speak } from "#/lib/speak";
import {
	clearError,
	contextScale,
	startReply,
	stopReply,
	useLiveReply,
	writtenTokens,
} from "#/lib/streams";
import { isEarlyReader } from "#/lib/voice";

/** What Expand asks, from the app, after a short answer over the mesh radio. */
const EXPAND_ASK = "Give me the full answer to that, with all the detail.";

function chatTools(j?: string): string[] {
	try {
		return j ? JSON.parse(j) : [];
	} catch {
		return [];
	}
}

/**
 * A chat: its messages and message box. Build shows the same thing with its
 * own bar on top and the project beside it.
 */
export function ChatView({
	chatId,
	build,
}: {
	chatId: string;
	build?: {
		header: ReactNode;
		aside: ReactNode;
		placeholder: string;
		/** The project carries on in a new chat. */
		onNewChat: () => void;
	};
}) {
	const [changesOpen, setChangesOpenState] = useState(
		() =>
			typeof localStorage !== "undefined" &&
			localStorage.getItem("quill-changes-open") === "1",
	);
	const setChangesOpen = (v: boolean) => {
		setChangesOpenState(v);
		try {
			localStorage.setItem("quill-changes-open", v ? "1" : "0");
		} catch {}
	};
	const me = useMe();
	const reads = useReads(me.role === "kid");
	const qc = useQueryClient();
	const { data, error, isPending } = useQuery({
		queryKey: ["chat", chatId],
		queryFn: () => api.chat(chatId),
	});
	const foldersReady = useFoldersReady();
	const hasFolders =
		foldersReady &&
		!build &&
		me.role !== "kid" &&
		chatFolders(data?.chat.folders).length > 0;
	const { reply, context: liveContext } = useLiveReply(chatId);
	const navigate = useNavigate();
	const [dismissed, setDismissed] = useState<string | null>(null);
	const [summing, setSumming] = useState(false);
	const [sumError, setSumError] = useState<string | null>(null);
	const [showContext, setShowContext] = useState(false);
	const closeContext = useCallback(() => setShowContext(false), []);
	const scroller = useRef<HTMLDivElement>(null);
	const dock = useRef<HTMLDivElement>(null);
	// Phones: the message box floats over the chat, so the chat ends with
	// room for it (--q-dock-h, read by .q-thread::after).
	useEffect(() => {
		const d = dock.current;
		const sc = scroller.current;
		if (!d || !sc) return;
		const ro = new ResizeObserver(() => {
			sc.style.setProperty("--q-dock-h", `${Math.ceil(d.offsetHeight)}px`);
			// Keep the newest message in view when the box changes height.
			if (stick.current) sc.scrollTop = sc.scrollHeight;
		});
		ro.observe(d);
		return () => ro.disconnect();
	}, []);
	// Messages already there when the chat opened don't animate; new ones do.
	const seen = useRef<{ chat: string; ids: Set<string> } | null>(null);
	if (data && seen.current?.chat !== chatId)
		seen.current = {
			chat: chatId,
			ids: new Set(data.messages.map((m) => m.id)),
		};
	const isNew = (id: string) => !seen.current?.ids.has(id);
	const stick = useRef(true);

	// Follow the reply as it streams, unless the reader has scrolled up.
	useLayoutEffect(() => {
		const el = scroller.current;
		if (el && stick.current) el.scrollTop = el.scrollHeight;
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset scrolling when the chat changes
	useEffect(() => {
		stick.current = true;
		setShowContext(false);
		if (typeof window !== "undefined") window.speechSynthesis?.cancel();
	}, [chatId]);

	const messages = data?.messages ?? [];
	const lastAssistant = [...messages]
		.reverse()
		.find((m) => m.role === "assistant");
	// Kids who are just starting to read: replies are read out as they land.
	const early = isEarlyReader(me);
	// The line under the message box says where this chat's model runs.
	const providers = useQuery({
		queryKey: ["providers"],
		queryFn: providersApi.list,
		staleTime: 60_000,
	});
	const other = findRef(providers.data, data?.chat.model_ref ?? null);
	const where = other
		? other.provider.local
			? `Runs on ${other.provider.name}, on your network.`
			: `Sent to ${other.provider.name}, outside your home.`
		: undefined;
	/** Switches the chat's model ("" = home server) and remembers it. */
	async function chooseModel(ref: string) {
		qc.setQueryData<typeof data>(["chat", chatId], (d) =>
			d ? { ...d, chat: { ...d.chat, model_ref: ref || null } } : d,
		);
		try {
			localStorage.setItem("quill:model", ref);
		} catch {}
		// Then fetch the chat again: its size depends on the model.
		await api.updateChat(chatId, { model: ref });
		void qc.invalidateQueries({ queryKey: ["chat", chatId] });
	}
	const [typing, setTyping] = useState(false);
	const heardBefore = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (!data) return;
		if (!heardBefore.current) {
			heardBefore.current = new Set(data.messages.map((m) => m.id));
			return;
		}
		const last = data.messages[data.messages.length - 1];
		if (!last || heardBefore.current.has(last.id)) return;
		heardBefore.current.add(last.id);
		if (early && last.role === "assistant" && last.status === "done")
			speak(last.id, last.content, { rate: 0.95 });
	}, [data, early]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: start fresh per chat
	useEffect(() => {
		heardBefore.current = null;
		setTyping(false);
	}, [chatId]);
	const busy = !!reply && reply.phase !== "error";
	const status = liveStatus(reply);
	// How full this chat is: from the reply just written, the model's own
	// count for the last reply, or (if the model doesn't report counts)
	// Quill's breakdown of what it will send next.
	// The model counts too: each one holds a different amount.
	const ctxVersion = `${messages.length}-${lastAssistant?.tokens ?? 0}-${busy}-${data?.chat.model_ref ?? ""}`;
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
	const context = liveContext
		? { ...liveContext, size: liveContext.size ?? data?.context_size ?? null }
		: lastAssistant?.tokens
			? { used: lastAssistant.tokens, size: data?.context_size ?? null }
			: estimated;
	const pct =
		context?.size && context.size > 0 ? context.used / context.size : 0;
	// Long chats sum themselves up as they go; this only shows if that
	// couldn't keep up (big files, or the summary failed).
	const showLong = pct >= 0.9 && !busy && dismissed !== chatId;
	const compaction = messages
		.map((m) => ({ m, c: compactionOf(m) }))
		.filter((x) => x.c)
		.at(-1);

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
							color: "var(--q-c-ffffff)",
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
			if (build) build.onNewChat();
			else navigate({ to: "/chat/$chatId", params: { chatId: chat.id } });
		} catch (e) {
			setSumError(
				e instanceof ApiError ? e.message : "Couldn't sum up this chat.",
			);
		} finally {
			setSumming(false);
		}
	}

	return (
		<div
			className="q-chat-split"
			style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex" }}
		>
			<main
				style={{
					flex: 1,
					minWidth: 0,
					minHeight: 0,
					display: "flex",
					flexDirection: "column",
					background: "var(--q-c-ffffff)",
					position: "relative",
				}}
			>
				{build ? (
					build.header
				) : (
					<ChatHeader
						right={
							hasFolders && (
								<button
									type="button"
									aria-pressed={changesOpen}
									onClick={() => setChangesOpen(!changesOpen)}
									title="What Quill changed in this chat's folders"
									style={{
										display: "inline-flex",
										alignItems: "center",
										gap: 6,
										border: `1px solid ${changesOpen ? C.ink : C.line}`,
										borderRadius: 999,
										padding: "6px 12px",
										background: "transparent",
										font: "inherit",
										fontSize: 14,
										fontWeight: 600,
										color: C.ink,
										cursor: "pointer",
									}}
								>
									<FolderIcon size={15} />
									Changes
								</button>
							)
						}
					/>
				)}
				{!build && (
					<PhoneBar
						chat={data?.chat}
						onMemory={() => setShowContext(true)}
						context={context}
					/>
				)}
				<div
					ref={scroller}
					// Only a ref here: state set while scrolling would re-render the
					// whole conversation mid-scroll (the Latest button watches for itself).
					onScroll={(e) => {
						const el = e.currentTarget;
						stick.current =
							el.scrollHeight - el.scrollTop - el.clientHeight < 80;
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
								{reads?.[chatId]?.length
									? `${names(reads[chatId].map((r) => r.name))} read this chat`
									: "Mom and Dad can read along with your chats."}
							</div>
						)}
						{messages.map((m, i) =>
							compactionOf(m) ? null : m.role === "system" ? (
								<CarriedSummary key={m.id} m={m} />
							) : m.role === "user" ? (
								<Fragment key={m.id}>
									<UserBubble m={m} animate={isNew(m.id)} />
									{compaction?.c?.through === m.id && (
										<SummedUp m={compaction.m} count={compaction.c.count} />
									)}
								</Fragment>
							) : m.role === "assistant" ? (
								<Fragment key={m.id}>
									<AssistantMessage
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
												? suggestFollowUps(
														m.content,
														lastAsk(messages, i),
														me.role === "kid",
													)
												: undefined
										}
										onFollowUp={(ask) => {
											stick.current = true;
											void startReply(qc, chatId, ask);
										}}
										onExpand={
											m.mesh_sent &&
											m.id === lastAssistant?.id &&
											!busy &&
											!reply &&
											messages[messages.length - 1]?.id === m.id
												? () => {
														stick.current = true;
														void startReply(qc, chatId, EXPAND_ASK);
													}
												: undefined
										}
										onAnswer={
											m.id === lastAssistant?.id &&
											!busy &&
											!reply &&
											messages[messages.length - 1]?.id === m.id
												? (text) => {
														stick.current = true;
														void startReply(qc, chatId, text);
													}
												: undefined
										}
										answered={
											messages[i + 1]?.role === "user"
												? messages[i + 1].content
												: undefined
										}
									/>
									{compaction?.c?.through === m.id && (
										<SummedUp m={compaction.m} count={compaction.c.count} />
									)}
								</Fragment>
							) : null,
						)}
						{reply && (
							<LiveMessage
								chatId={chatId}
								reply={reply}
								onRetry={() => {
									clearError(chatId);
									void startReply(qc, chatId, null);
								}}
								onUseHome={
									other
										? async () => {
												await chooseModel("");
												clearError(chatId);
												void startReply(qc, chatId, null);
											}
										: undefined
								}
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
					ref={dock}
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
									background: "var(--q-c-fdf6ea)",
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
										background: "var(--q-c-ffffff)",
										display: "grid",
										placeItems: "center",
										flex: "none",
									}}
								>
									{Icon.book({
										size: 18,
										color: "var(--q-c-8a5a0b)",
										width: 1.9,
									})}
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
										color: "var(--q-c-ffffff)",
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
								key={chatId}
								scroller={scroller}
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
								writing={busy && reply ? writtenTokens(reply) : undefined}
								scale={contextScale(chatId)}
							/>
							{early && !typing && !build ? (
								<TalkBar
									onSend={(t) => {
										stick.current = true;
										clearError(chatId);
										void startReply(qc, chatId, t, []);
									}}
									lastReply={
										lastAssistant
											? { id: lastAssistant.id, text: lastAssistant.content }
											: null
									}
									onType={() => setTyping(true)}
								/>
							) : (
								<Composer
									key={chatId}
									busy={busy}
									context={context}
									onContext={() => setShowContext((v) => !v)}
									contextOpen={showContext}
									placeholder={
										build
											? build.placeholder
											: me.role === "kid"
												? "Ask Quill a question"
												: "Message Quill"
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
									folders={
										build || me.role === "kid"
											? undefined
											: {
													on: chatFolders(data?.chat.folders),
													onChange: (f) => {
														qc.setQueryData<typeof data>(
															["chat", chatId],
															(d) =>
																d
																	? {
																			...d,
																			chat: {
																				...d.chat,
																				folders: JSON.stringify(f),
																			},
																		}
																	: d,
														);
														void api.updateChat(chatId, { folders: f });
													},
													mode: folderMode(data?.chat.folder_mode),
													onMode: (m) => {
														qc.setQueryData<typeof data>(
															["chat", chatId],
															(d) =>
																d
																	? {
																			...d,
																			chat: { ...d.chat, folder_mode: m },
																		}
																	: d,
														);
														void api.updateChat(chatId, { folder_mode: m });
													},
												}
									}
									tools={
										build
											? undefined
											: {
													on: chatTools(data?.chat.tools),
													onChange: (ids) => {
														qc.setQueryData<typeof data>(
															["chat", chatId],
															(d) =>
																d
																	? {
																			...d,
																			chat: {
																				...d.chat,
																				tools: JSON.stringify(ids),
																			},
																		}
																	: d,
														);
														void api.updateChat(chatId, { tools: ids });
													},
												}
									}
									model={{
										value: data?.chat.model_ref ?? "",
										onChange: (ref) => void chooseModel(ref),
									}}
								/>
							)}
							{!early && <Disclaimer where={where} />}
						</div>
					</div>
				</div>
			</main>
			{hasFolders && changesOpen && (
				<ChangesPanel
					chatId={chatId}
					messages={data?.messages ?? []}
					onClose={() => setChangesOpen(false)}
				/>
			)}
			{build ? build.aside : <ArtifactPanel />}
		</div>
	);
}

/** The person's message that a reply answered. */
function lastAsk(
	messages: { role: string; content: string }[],
	before: number,
) {
	for (let j = before - 1; j >= 0; j--)
		if (messages[j].role === "user") return messages[j].content;
	return "";
}

/** Where Quill summed up the earlier part of a long chat. */
function SummedUp({ m, count }: { m: { content: string }; count: number }) {
	const [open, setOpen] = useState(false);
	return (
		<div
			className="q-rise"
			style={{ margin: "6px 0" }}
			title="Quill summed these up so this chat can keep going"
		>
			<button
				type="button"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				style={{
					display: "flex",
					alignItems: "center",
					gap: 12,
					width: "100%",
					border: 0,
					background: "none",
					padding: "4px 0",
					color: C.quiet,
					fontSize: 13,
					cursor: "pointer",
				}}
			>
				<span style={{ flex: 1, height: 1, background: C.line }} />
				<span style={{ display: "flex", alignItems: "center", gap: 7 }}>
					{Icon.book({ size: 14, color: C.quiet, width: 1.9 })}
					<span style={{ whiteSpace: "nowrap" }}>
						{count} earlier messages summed up
					</span>
					<span style={{ color: C.ink, fontWeight: 600 }}>
						{open ? "Hide" : "Show"}
					</span>
				</span>
				<span style={{ flex: 1, height: 1, background: C.line }} />
			</button>
			<div className="q-collapse" data-open={open}>
				<div style={{ overflow: "hidden" }}>
					<div
						style={{
							marginTop: 8,
							padding: "12px 16px",
							borderRadius: 14,
							background: C.paper,
							fontSize: 14,
							color: C.ink3,
						}}
					>
						<Markdown text={m.content} />
					</div>
				</div>
			</div>
		</div>
	);
}

function LatestButton({
	scroller,
	onClick,
}: {
	scroller: RefObject<HTMLDivElement | null>;
	onClick: () => void;
}) {
	// Shows once the reader is well up the chat. It listens to the scrolling
	// itself, so only this button re-renders, never the messages.
	const [show, setShow] = useState(false);
	useEffect(() => {
		const el = scroller.current;
		if (!el) return;
		const check = () =>
			setShow(el.scrollHeight - el.scrollTop - el.clientHeight > 320);
		el.addEventListener("scroll", check, { passive: true });
		return () => el.removeEventListener("scroll", check);
	}, [scroller]);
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
				background: "var(--q-c-ffffff)",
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
