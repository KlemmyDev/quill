import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { FolderMode } from "#/components/Folders";
import { KidHome } from "#/components/Kid";
import { TimeRequests } from "#/components/KidTime";
import { PhoneBar } from "#/components/PhoneBar";
import { C, ChatHeader, Composer, Mark } from "#/components/shell";
import { ApiError, type Attachment, api } from "#/lib/api";
import { connApi } from "#/lib/connectors";
import { useMe } from "#/lib/session";
import { startReply } from "#/lib/streams";

/** How recent a chat has to be for Chats to reopen it instead of starting fresh. */
const RESUME_WITHIN_SECS = 2 * 60 * 60;

export const Route = createFileRoute("/_app/chat/")({
	// `?new` comes from the New chat buttons: always start fresh.
	validateSearch: (s: Record<string, unknown>): { new?: boolean } =>
		s.new ? { new: true } : {},
	beforeLoad: async ({ search, context }) => {
		if (search.new) return;
		// Otherwise pick up where you left off, if it was recent.
		const chats = await context.queryClient
			.fetchQuery({
				queryKey: ["chats", ""],
				queryFn: () => api.chats(""),
				staleTime: 10_000,
			})
			.catch(() => []);
		const last = chats.reduce<(typeof chats)[number] | null>(
			(a, c) => (!a || c.updated_at > a.updated_at ? c : a),
			null,
		);
		if (last && Date.now() / 1000 - last.updated_at < RESUME_WITHIN_SECS)
			throw redirect({
				to: "/chat/$chatId",
				params: { chatId: last.id },
				replace: true,
			});
	},
	component: NewChat,
});

// Starter cards, as on the canvas. A prompt ending in a space fills the box
// for the person to finish; the rest send straight away.
const STARTERS = {
	grownUp: [
		{
			title: "Plan this week's dinners",
			sub: "Meals, a shopping list, quick nights marked",
			prompt:
				"Plan dinners for this week, Monday to Friday, with a shopping list grouped by aisle. Mark the quick nights.",
		},
		{
			title: "Help me write an email",
			sub: "To school, a club, or a neighbour",
			prompt: "Help me write a short, friendly email to ",
		},
		{
			title: "Explain it for the kids",
			sub: "Turn a big topic into a 9-year-old's answer",
			prompt: "Explain this so a 9-year-old understands: ",
		},
		{
			title: "Make a chore chart",
			sub: "A printable weekly chart",
			prompt:
				"Make a simple weekly chore chart for two kids aged 7 and 9, as a table I can print.",
		},
	],
	kid: [
		{
			title: "Help with my homework",
			sub: "I'll give you hints, not answers",
			prompt:
				"I'm stuck on my homework. Can you give me a hint? Here's the question: ",
		},
		{
			title: "Quiz me",
			sub: "Five fun questions on any topic",
			prompt: "Quiz me with 5 fun questions about animals, one at a time.",
		},
		{
			title: "Tell me a story",
			sub: "You pick the hero",
			prompt: "Tell me a short story about a dragon who is scared of the dark.",
		},
		{
			title: "Why does…?",
			sub: "Ask about anything",
			prompt: "Why is the sky blue?",
		},
	],
};

function greeting(name: string, kid: boolean) {
	const h = new Date().getHours();
	const part =
		h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
	return kid
		? `${part}, ${name}! What shall we do?`
		: `${part}, ${name}. What's on your mind?`;
}

function NewChat() {
	const me = useMe();
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [error, setError] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [tools, setTools] = useState<string[]>([]);
	const [folders, setFolders] = useState<string[]>([]);
	const [folderMode, setFolderMode] = useState<FolderMode>("ask");
	// A new chat starts on the model picked last time.
	const [model, setModelState] = useState(() =>
		typeof localStorage === "undefined"
			? ""
			: (localStorage.getItem("quill:model") ?? ""),
	);
	const setModel = (ref: string) => {
		setModelState(ref);
		try {
			localStorage.setItem("quill:model", ref);
		} catch {}
	};
	const kid = me.role === "kid";
	// Connectors this person set to "On in new chats" start switched on, once
	// the list arrives; after that the message box's picker is in charge.
	const conns = useQuery({ queryKey: ["connectors"], queryFn: connApi.list });
	const [seeded, setSeeded] = useState(false);
	useEffect(() => {
		if (seeded || !conns.data) return;
		setSeeded(true);
		const auto = [...conns.data.mine, ...conns.data.shared]
			.filter((c) => c.auto_on && c.status === "ok")
			.map((c) => c.id);
		if (auto.length) setTools((t) => [...new Set([...t, ...auto])]);
	}, [conns.data, seeded]);

	async function send(text: string, files: Attachment[] = []) {
		setError(null);
		try {
			let chat = await api.createChat();
			// Connectors and a model picked before the first message come with it.
			if (tools.length || model || folders.length)
				chat = await api.updateChat(chat.id, {
					...(tools.length ? { tools } : {}),
					...(model ? { model } : {}),
					...(folders.length ? { folders, folder_mode: folderMode } : {}),
				});
			qc.setQueryData(["chat", chat.id], {
				chat,
				messages: [],
				context_size: null,
			});
			void startReply(
				qc,
				chat.id,
				text,
				files.map((f) => f.id),
			);
			void qc.invalidateQueries({ queryKey: ["chats"] });
			navigate({ to: "/chat/$chatId", params: { chatId: chat.id } });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Something went wrong.");
		}
	}

	return (
		<main
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				flexDirection: "column",
				background: "var(--q-c-ffffff)",
				position: "relative",
			}}
		>
			<ChatHeader />
			<PhoneBar />
			{kid ? (
				<KidHome onSend={(t) => void send(t)} error={error} />
			) : (
				<div
					className="q-stagger q-start"
					style={{
						flex: 1,
						overflowY: "auto",
						display: "flex",
						flexDirection: "column",
						alignItems: "center",
						justifyContent: "center",
						padding: "0 40px 40px",
						gap: 26,
					}}
				>
					{!kid && (
						<div style={{ width: "100%", maxWidth: 720 }}>
							<TimeRequests />
						</div>
					)}
					<Mark size={56} />
					<h1
						style={{
							margin: "-6px 0 0",
							fontSize: "clamp(30px, 8vw, 42px)",
							lineHeight: 1.1,
							textAlign: "center",
							fontFamily: C.serif,
							fontWeight: 400,
						}}
					>
						{greeting(me.display_name, kid)}
					</h1>
					<div style={{ width: "100%", maxWidth: 720 }}>
						<Composer
							tools={{ on: tools, onChange: setTools }}
							model={{ value: model, onChange: setModel }}
							folders={
								kid
									? undefined
									: {
											on: folders,
											onChange: setFolders,
											mode: folderMode,
											onMode: setFolderMode,
										}
							}
							key={draft}
							initialText={draft}
							big
							placeholder={
								kid
									? "Ask Quill a question"
									: "Ask anything, or describe something to make"
							}
							onSend={send}
							autoFocus
						/>
						{error && (
							<p
								style={{
									margin: "10px 4px 0",
									fontSize: 14,
									color: "var(--q-c-b42318)",
								}}
							>
								{error}
							</p>
						)}
					</div>
					<div
						style={{
							width: "100%",
							maxWidth: 720,
							display: "grid",
							gridTemplateColumns: "repeat(2,minmax(0,1fr))",
							gap: 12,
						}}
						className="q-starters"
					>
						{(kid ? STARTERS.kid : STARTERS.grownUp).map((s) => (
							<button
								key={s.title}
								type="button"
								className="q-card"
								onClick={() =>
									s.prompt.endsWith(" ") ? setDraft(s.prompt) : send(s.prompt)
								}
								style={{
									textAlign: "left",
									border: `1px solid ${C.line}`,
									background: "var(--q-c-ffffff)",
									borderRadius: 16,
									padding: "14px 16px",
									color: C.ink,
									minHeight: 84,
									display: "flex",
									flexDirection: "column",
									gap: 4,
								}}
							>
								<b style={{ fontWeight: 600 }}>{s.title}</b>
								<span
									style={{ fontSize: 14, color: C.quiet, lineHeight: 1.35 }}
								>
									{s.sub}
								</span>
							</button>
						))}
					</div>
				</div>
			)}
		</main>
	);
}
