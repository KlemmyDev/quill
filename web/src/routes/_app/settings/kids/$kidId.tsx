import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Dialog, PromptDialog } from "#/components/Dialog";
import { MeshIcon } from "#/components/MeshRadio";
import { AssistantMessage, UserBubble } from "#/components/Messages";
import { Avatar, C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import {
	type KidChat,
	kidsApi,
	NOTICE_LABEL,
	type Notice,
	shortDay,
} from "#/lib/kids";
import { useMe } from "#/lib/session";
import { dark, light } from "../connections/index";

export const Route = createFileRoute("/_app/settings/kids/$kidId")({
	validateSearch: (s: Record<string, unknown>): { chat?: string } => ({
		chat: typeof s.chat === "string" ? s.chat : undefined,
	}),
	component: KidChats,
});

type Filter = "all" | "noticed" | "made";

function KidChats() {
	const { kidId } = Route.useParams();
	const { chat } = Route.useSearch();
	const nav = useNavigate();
	const q = useQuery({
		queryKey: ["kidChats", kidId],
		queryFn: () => kidsApi.chats(kidId),
	});
	const [filter, setFilter] = useState<Filter>("all");
	const kid = q.data?.kid;
	const all = q.data?.chats ?? [];
	const shown = all.filter((c) =>
		filter === "noticed" ? c.noticed : filter === "made" ? c.made : true,
	);
	const open = (id?: string) =>
		nav({
			to: "/settings/kids/$kidId",
			params: { kidId },
			search: { chat: id },
			replace: true,
		});

	return (
		<main
			className="q-kid-review"
			data-reading={chat ? "" : undefined}
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				minHeight: 0,
				height: "100%",
			}}
		>
			<aside
				className="q-kid-list"
				style={{
					width: 300,
					flex: "none",
					borderRight: `1px solid ${C.line}`,
					display: "flex",
					flexDirection: "column",
					minHeight: 0,
				}}
			>
				<div style={{ padding: "22px 18px 10px" }}>
					<Link
						to="/settings/kids"
						className="q-hide-phone"
						style={{ fontSize: 13.5, color: C.quiet, textDecoration: "none" }}
					>
						‹ Kids
					</Link>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 10,
							marginTop: 10,
						}}
					>
						{kid && (
							<Avatar name={kid.display_name} color={kid.color} size={34} />
						)}
						<h1
							style={{
								margin: 0,
								fontFamily: C.serif,
								fontWeight: 400,
								fontSize: 28,
							}}
						>
							{kid ? `${kid.display_name}'s chats` : "Chats"}
						</h1>
					</div>
					<div
						style={{ display: "flex", gap: 6, marginTop: 14, flexWrap: "wrap" }}
					>
						{(
							[
								["all", `All ${all.length}`],
								["noticed", `Noticed ${all.filter((c) => c.noticed).length}`],
								["made", `Made something ${all.filter((c) => c.made).length}`],
							] as const
						).map(([k, label]) => (
							<button
								key={k}
								type="button"
								className="q-btn"
								aria-pressed={filter === k}
								onClick={() => setFilter(k)}
								style={{
									border: `1px solid ${filter === k ? C.ink : C.line2}`,
									background: filter === k ? C.ink : "var(--q-c-ffffff)",
									color: filter === k ? "var(--q-c-ffffff)" : C.ink,
									borderRadius: 999,
									padding: "0 11px",
									minHeight: 32,
									fontSize: 13,
									cursor: "pointer",
								}}
							>
								{label}
							</button>
						))}
					</div>
				</div>
				<ul
					style={{
						listStyle: "none",
						margin: 0,
						padding: "4px 10px 20px",
						overflowY: "auto",
						flex: 1,
					}}
				>
					{shown.map((c) => (
						<ChatRow
							key={c.id}
							c={c}
							on={c.id === chat}
							onOpen={() => open(c.id)}
						/>
					))}
					{!q.isLoading && shown.length === 0 && (
						<li style={{ padding: 12, color: C.quiet, fontSize: 14 }}>
							{filter === "all" ? "No chats yet." : "Nothing here."}
						</li>
					)}
				</ul>
				<div
					style={{
						padding: "10px 18px 18px",
						borderTop: `1px solid ${C.line}`,
					}}
				>
					<Link
						to="/settings/kids/$kidId/limits"
						params={{ kidId }}
						style={{
							...light,
							width: "100%",
							justifyContent: "center",
							boxSizing: "border-box",
						}}
					>
						{kid ? `${kid.display_name}'s limits` : "Limits"}
					</Link>
				</div>
			</aside>
			<section
				className="q-kid-reader"
				style={{
					flex: 1,
					minWidth: 0,
					display: "flex",
					flexDirection: "column",
					minHeight: 0,
				}}
			>
				{chat && kid ? (
					<Reader
						kidId={kidId}
						kidName={kid.display_name}
						chatId={chat}
						onBack={() => open(undefined)}
					/>
				) : (
					<div
						style={{
							flex: 1,
							display: "grid",
							placeItems: "center",
							color: C.quiet,
							padding: 30,
							textAlign: "center",
						}}
					>
						<p style={{ maxWidth: 340, lineHeight: 1.5 }}>
							Pick a chat to read it. {kid?.display_name ?? "They"} will see a
							small note that you read it.
						</p>
					</div>
				)}
			</section>
		</main>
	);
}

function ChatRow({
	c,
	on,
	onOpen,
}: {
	c: KidChat;
	on: boolean;
	onOpen: () => void;
}) {
	return (
		<li>
			<button
				type="button"
				onClick={onOpen}
				aria-current={on ? "true" : undefined}
				className="q-row"
				style={{
					width: "100%",
					display: "flex",
					alignItems: "center",
					gap: 8,
					textAlign: "left",
					border: 0,
					background: on ? C.wash : "transparent",
					borderRadius: 10,
					padding: "10px 10px",
					font: "inherit",
					fontSize: 14,
					color: C.ink,
					cursor: "pointer",
				}}
			>
				{c.noticed && (
					<span
						title="Quill noticed something"
						style={{
							width: 8,
							height: 8,
							borderRadius: 99,
							background: "var(--q-c-b45309)",
							flex: "none",
						}}
					/>
				)}
				<span
					style={{
						flex: 1,
						minWidth: 0,
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
					}}
				>
					{c.title}
				</span>
				{c.via_mesh && (
					<span
						role="img"
						title="Started on the mesh radio"
						aria-label="Started on the mesh radio"
						style={{ display: "grid", flex: "none" }}
					>
						<MeshIcon />
					</span>
				)}
				{c.made && (
					<span
						role="img"
						title="Made something"
						aria-label="Made something"
						style={{ fontSize: 12, color: C.quiet }}
					>
						◆
					</span>
				)}
				<span style={{ fontSize: 12.5, color: C.quiet, flex: "none" }}>
					{shortDay(c.updated_at)}
				</span>
			</button>
		</li>
	);
}

function Reader({
	kidId,
	kidName,
	chatId,
	onBack,
}: {
	kidId: string;
	kidName: string;
	chatId: string;
	onBack: () => void;
}) {
	const qc = useQueryClient();
	const me = useMe();
	const q = useQuery({
		queryKey: ["kidChat", kidId, chatId],
		queryFn: () => kidsApi.read(kidId, chatId),
	});
	const [noting, setNoting] = useState(false);
	const [goal, setGoal] = useState(false);
	const [sent, setSent] = useState<string | null>(null);
	const d = q.data;
	const notices = d?.notices ?? [];
	const byMessage = useMemo(() => {
		const m = new Map<string, Notice[]>();
		for (const n of notices) {
			const k = n.message_id ?? "";
			m.set(k, [...(m.get(k) ?? []), n]);
		}
		return m;
	}, [notices]);

	async function resolve(id: string) {
		await kidsApi.resolve(id);
		await qc.invalidateQueries({ queryKey: ["kidChat", kidId, chatId] });
		void qc.invalidateQueries({ queryKey: ["kidChats", kidId] });
		void qc.invalidateQueries({ queryKey: ["kids"] });
	}

	async function addGoal(text: string) {
		const t = text.trim();
		if (!t) return;
		const { care } = await kidsApi.care(kidId);
		await kidsApi.saveCare(kidId, { ...care, goals: [...care.goals, t] });
		setGoal(false);
		setSent(`Added "${t}" to ${kidName}'s learning goals.`);
	}

	return (
		<>
			<header
				style={{
					padding: "18px 24px 12px",
					borderBottom: `1px solid ${C.line}`,
					display: "flex",
					gap: 12,
					alignItems: "flex-start",
				}}
			>
				<button
					type="button"
					className="q-show-phone q-btn"
					onClick={onBack}
					aria-label="Back to the list"
					style={{
						border: 0,
						background: "none",
						fontSize: 22,
						cursor: "pointer",
						padding: "0 6px 0 0",
						color: C.ink,
					}}
				>
					‹
				</button>
				<div style={{ flex: 1, minWidth: 0 }}>
					<h2
						style={{
							margin: 0,
							fontSize: 19,
							fontWeight: 600,
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
						}}
					>
						{d?.chat.title ?? "…"}
					</h2>
					{d && (
						<span style={{ fontSize: 13, color: C.quiet }}>
							{new Date(d.chat.updated_at * 1000).toLocaleString(undefined, {
								weekday: "short",
								hour: "numeric",
								minute: "2-digit",
							})}
							<span className="q-show-phone">
								{" "}
								· {kidName} will see you read it
							</span>
						</span>
					)}
				</div>
				<span
					className="q-hide-phone"
					style={{
						fontSize: 12.5,
						color: C.quiet,
						background: C.wash,
						borderRadius: 999,
						padding: "5px 11px",
						flex: "none",
					}}
				>
					Read only · {kidName} will see "{me.display_name} read this"
				</span>
			</header>
			<div style={{ flex: 1, overflowY: "auto", padding: "18px 24px 10px" }}>
				<div
					style={{
						maxWidth: 720,
						margin: "0 auto",
						display: "flex",
						flexDirection: "column",
						gap: 14,
					}}
				>
					{(byMessage.get("") ?? []).map((n) => (
						<NoticeCard
							key={n.id}
							n={n}
							kidName={kidName}
							onFine={() => resolve(n.id)}
						/>
					))}
					{d?.messages.map((m) => (
						<div
							key={m.id}
							style={{ display: "flex", flexDirection: "column", gap: 10 }}
						>
							{m.role === "user" ? (
								<UserBubble m={m} />
							) : (
								<AssistantMessage m={m} />
							)}
							{(byMessage.get(m.id) ?? []).map((n) => (
								<NoticeCard
									key={n.id}
									n={n}
									kidName={kidName}
									onFine={() => resolve(n.id)}
								/>
							))}
						</div>
					))}
					{q.isLoading && <p style={{ color: C.quiet }}>Loading…</p>}
				</div>
			</div>
			<footer
				style={{
					padding: "12px 24px max(16px, env(safe-area-inset-bottom))",
					borderTop: `1px solid ${C.line}`,
					display: "flex",
					gap: 8,
					flexWrap: "wrap",
					alignItems: "center",
				}}
			>
				<button type="button" style={dark} onClick={() => setNoting(true)}>
					Leave {kidName} a note
				</button>
				<button type="button" style={light} onClick={() => setGoal(true)}>
					Add a learning goal
				</button>
				{sent && (
					<output style={{ fontSize: 13.5, color: "var(--q-c-1c7a45)" }}>
						{sent}
					</output>
				)}
			</footer>
			<NoteDialog
				open={noting}
				onClose={() => setNoting(false)}
				kidId={kidId}
				kidName={kidName}
				onSent={() => {
					setNoting(false);
					setSent(
						`Sent. ${kidName} will see it at the start of their next chat.`,
					);
				}}
			/>
			<PromptDialog
				open={goal}
				onClose={() => setGoal(false)}
				onSave={addGoal}
				title={`Add to ${kidName}'s learning goals`}
				label="Something to practise"
				initial=""
			/>
		</>
	);
}

function NoticeCard({
	n,
	kidName,
	onFine,
}: {
	n: Notice;
	kidName: string;
	onFine: () => void;
}) {
	const done = !!n.resolved_at;
	return (
		<div
			role="note"
			style={{
				border: `1px solid ${done ? C.line : "var(--q-c-f1d8a8)"}`,
				background: done ? "transparent" : "var(--q-c-fdf6ea)",
				borderRadius: 16,
				padding: "12px 14px",
				display: "flex",
				flexDirection: "column",
				gap: 8,
				opacity: done ? 0.75 : 1,
			}}
		>
			<b
				style={{
					fontWeight: 600,
					fontSize: 14.5,
					display: "flex",
					gap: 8,
					alignItems: "center",
				}}
			>
				<span
					aria-hidden="true"
					style={{
						width: 8,
						height: 8,
						borderRadius: 99,
						background: done ? C.faint : "var(--q-c-b45309)",
					}}
				/>
				Quill noticed: {(NOTICE_LABEL[n.kind] ?? "worth a look").toLowerCase()}
			</b>
			<span style={{ fontSize: 14, lineHeight: 1.45, color: C.ink2 }}>
				{n.summary}
			</span>
			{done ? (
				<span style={{ fontSize: 13, color: C.quiet }}>Marked as fine.</span>
			) : (
				<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
					<button
						type="button"
						style={{ ...dark, minHeight: 34, fontSize: 13.5 }}
						onClick={onFine}
					>
						That's fine
					</button>
					<a
						href={TIPS[n.kind] ?? TIPS.other}
						target="_blank"
						rel="noreferrer"
						style={{ ...light, minHeight: 34, fontSize: 13.5 }}
					>
						Tips for talking to {kidName}
					</a>
				</div>
			)}
		</div>
	);
}

// Plain, reputable guides for parents.
const TIPS: Record<string, string> = {
	upset: "https://kidshelpline.com.au/parents",
	other: "https://www.esafety.gov.au/parents",
};

function NoteDialog({
	open,
	onClose,
	kidId,
	kidName,
	onSent,
}: {
	open: boolean;
	onClose: () => void;
	kidId: string;
	kidName: string;
	onSent: () => void;
}) {
	const me = useMe();
	const [text, setText] = useState("");
	const [tellQuill, setTellQuill] = useState(false);
	const [hint, setHint] = useState("");
	const [err, setErr] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function send() {
		setErr(null);
		setBusy(true);
		try {
			await kidsApi.addNote(kidId, text, tellQuill ? hint : undefined);
			setText("");
			setHint("");
			setTellQuill(false);
			onSent();
		} catch (e) {
			setErr(e instanceof ApiError ? e.message : "Couldn't send that.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={`Leave ${kidName} a note`}
			actions={
				<>
					<button type="button" style={light} onClick={onClose}>
						Cancel
					</button>
					<button
						type="button"
						style={dark}
						disabled={busy || !text.trim()}
						onClick={send}
					>
						{busy ? "Sending…" : "Send note"}
					</button>
				</>
			}
		>
			<div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
				<label
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 6,
						fontSize: 13.5,
						fontWeight: 600,
					}}
				>
					Your note
					<textarea
						value={text}
						onChange={(e) => setText(e.target.value)}
						rows={3}
						maxLength={500}
						placeholder="Great work today! …"
						style={{
							font: "inherit",
							fontSize: 16,
							fontWeight: 400,
							border: `1px solid ${C.line2}`,
							borderRadius: 12,
							padding: "10px 12px",
							resize: "vertical",
							background: "var(--q-c-ffffff)",
							color: C.ink,
						}}
					/>
				</label>
				{text.trim() && (
					<div>
						<span style={{ fontSize: 12.5, color: C.quiet, fontWeight: 600 }}>
							What {kidName} will see
						</span>
						<div
							style={{
								marginTop: 6,
								display: "flex",
								gap: 10,
								alignItems: "flex-start",
								background: C.wash,
								borderRadius: 14,
								padding: "10px 12px",
							}}
						>
							<Avatar name={me.display_name} color={me.color} size={28} />
							<div style={{ fontSize: 14.5, lineHeight: 1.45 }}>
								<b style={{ fontWeight: 600 }}>Note from {me.display_name}</b>
								<div>{text}</div>
							</div>
						</div>
						<span
							style={{
								display: "block",
								marginTop: 6,
								fontSize: 12.5,
								color: C.quiet,
							}}
						>
							It appears at the top of their next chat. They can send back a
							heart.
						</span>
					</div>
				)}
				<label
					style={{
						display: "flex",
						gap: 10,
						alignItems: "flex-start",
						fontSize: 14,
					}}
				>
					<input
						type="checkbox"
						checked={tellQuill}
						onChange={(e) => setTellQuill(e.target.checked)}
						style={{ marginTop: 3 }}
					/>
					<span>
						<b style={{ fontWeight: 600 }}>Also tell Quill</b>
						<span style={{ display: "block", color: C.quiet, fontSize: 13 }}>
							Only Quill sees this, for the next week. {kidName} doesn't.
						</span>
					</span>
				</label>
				{tellQuill && (
					<input
						value={hint}
						onChange={(e) => setHint(e.target.value)}
						maxLength={300}
						placeholder={`Give ${kidName} some harder problems next time.`}
						style={{
							font: "inherit",
							fontSize: 16,
							border: `1px solid ${C.line2}`,
							borderRadius: 12,
							padding: "10px 12px",
							background: "var(--q-c-ffffff)",
							color: C.ink,
						}}
					/>
				)}
				{err && (
					<p style={{ margin: 0, color: "var(--q-c-b42318)", fontSize: 14 }}>
						{err}
					</p>
				)}
			</div>
		</Dialog>
	);
}
