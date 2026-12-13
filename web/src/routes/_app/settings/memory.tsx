import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "#/components/Dialog";
import { ErrorBox } from "#/components/form";
import { C, Icon } from "#/components/shell";
import { ApiError, api, type MemoryNote } from "#/lib/api";
import { useMe } from "#/lib/session";
import { TOPICS, topicStyle } from "#/lib/topics";

// Matched to canvas QMemory ("What Quill remembers").

export const Route = createFileRoute("/_app/settings/memory")({
	component: MemoryPage,
});

const TOPIC_LABEL: Record<string, string> = Object.fromEntries(
	Object.entries(TOPICS).map(([k, v]) => [k, v.label]),
);

function TopicPill({ topic }: { topic: string }) {
	const t = topicStyle(topic);
	return (
		<span
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				background: t.soft,
				color: t.ink,
				border: `1px solid ${t.line}`,
				borderRadius: 999,
				padding: "1px 9px 1px 7px",
				fontWeight: 600,
				fontSize: 12,
			}}
		>
			<span
				style={{ width: 7, height: 7, borderRadius: "50%", background: t.dot }}
			/>
			{t.label}
		</span>
	);
}

const iconBtn = {
	width: 34,
	height: 34,
	border: 0,
	background: "none",
	borderRadius: 9,
	display: "grid",
	placeItems: "center",
	padding: 0,
} as const;
const darkBtn = {
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	gap: 6,
	background: C.ink,
	color: "var(--q-c-ffffff)",
	border: 0,
	borderRadius: 12,
	padding: "0 16px",
	minHeight: 44,
	fontSize: 14,
	fontWeight: 600,
	whiteSpace: "nowrap",
} as const;
const field = {
	border: "1px solid var(--q-c-dcdcd6)",
	borderRadius: 10,
	padding: "0 12px",
	minHeight: 40,
	font: "inherit",
	fontSize: 14,
	background: "var(--q-c-ffffff)",
	color: C.ink,
	boxSizing: "border-box",
} as const;

function when(t: number) {
	return new Date(t * 1000).toLocaleDateString(undefined, {
		day: "numeric",
		month: "short",
	});
}

/** First few words, without a dangling "at", "the" or "and" at the end. */
function titleFrom(text: string) {
	const small = new Set([
		"a",
		"an",
		"and",
		"at",
		"for",
		"in",
		"is",
		"of",
		"on",
		"or",
		"the",
		"to",
		"with",
	]);
	const words = text
		.replace(/[.,;:!?]+/g, "")
		.split(/\s+/)
		.slice(0, 6);
	while (words.length > 2 && small.has(words[words.length - 1].toLowerCase()))
		words.pop();
	return words.join(" ");
}

function MemoryPage() {
	const me = useMe();
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ["memory"], queryFn: api.memory });
	const notes = data?.notes ?? [];
	const [text, setText] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
	const refresh = () => qc.invalidateQueries({ queryKey: ["memory"] });

	async function add(e: React.FormEvent) {
		e.preventDefault();
		const t = text.trim();
		if (!t) return;
		setError(null);
		try {
			// A title from the first few words; the server works out the topic and keywords.
			const title = titleFrom(t);
			await api.addNote({ title, text: t });
			setText("");
			await refresh();
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		}
	}

	async function toggleAuto() {
		if (!data) return;
		await api.setMemoryAuto(!data.auto);
		await refresh();
	}

	const [confirmForget, setConfirmForget] = useState(false);
	async function forgetAll() {
		for (const n of notes) await api.deleteNote(n.id);
		await refresh();
	}

	return (
		<main
			className="q-pad q-cards"
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				gap: 28,
				padding: "28px 40px",
				boxSizing: "border-box",
			}}
		>
			<div
				style={{
					flex: 1,
					minWidth: 0,
					display: "flex",
					flexDirection: "column",
					gap: 14,
				}}
			>
				<div>
					<h1
						style={{
							margin: 0,
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 42,
							lineHeight: 1.05,
						}}
					>
						What Quill remembers
					</h1>
					<p
						style={{
							margin: "6px 0 0",
							fontSize: 15,
							lineHeight: 1.5,
							color: C.quiet,
						}}
					>
						Short notes Quill keeps about you, so you don’t have to repeat
						yourself. Only you can see them.
					</p>
				</div>
				<div
					style={{
						border: `1px solid ${C.line}`,
						borderRadius: 16,
						padding: "2px 18px",
					}}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 14,
							padding: "12px 0",
						}}
					>
						<span style={{ flex: 1, lineHeight: 1.4 }}>
							<b style={{ fontWeight: 600, fontSize: 15 }}>
								Remember things from my chats
							</b>
							<br />
							<span style={{ fontSize: 13, color: C.quiet }}>
								After a reply, when the model isn't busy, Quill notes anything
								lasting it learned. Replies show a small “Remembered” label when
								a note was used.
							</span>
						</span>
						<Switch
							on={!!data?.auto}
							label="Remember things from my chats"
							onClick={toggleAuto}
						/>
					</div>
				</div>

				<div
					style={{
						border: `1px solid ${C.line}`,
						borderRadius: 16,
						padding: "12px 18px 4px",
					}}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							marginBottom: 4,
						}}
					>
						<b style={{ fontWeight: 600, fontSize: 15 }}>
							Notes{" "}
							<span style={{ fontWeight: 400, color: C.quiet }}>
								· {notes.length}
							</span>
						</b>
						{notes.length > 0 && (
							<button
								type="button"
								onClick={() => setConfirmForget(true)}
								style={{ ...darkBtn, background: "none", color: C.ink }}
							>
								Forget everything
							</button>
						)}
						<ConfirmDialog
							open={confirmForget}
							onClose={() => setConfirmForget(false)}
							onConfirm={forgetAll}
							title={`Forget all ${notes.length} notes?`}
							body={`Quill will start learning again from your next chats${data?.auto ? "" : " if you turn learning back on"}.`}
							confirm="Forget everything"
							danger
						/>
					</div>
					{data && notes.length === 0 && (
						<p
							style={{
								margin: 0,
								padding: "12px 0",
								borderTop: "1px solid var(--q-c-f0f0ec)",
								fontSize: 14,
								color: C.quiet,
								lineHeight: 1.5,
							}}
						>
							Nothing yet. Notes appear here as you chat, or add one below.
						</p>
					)}
					{notes.map((n) =>
						editing === n.id ? (
							<EditNote
								key={n.id}
								note={n}
								topics={data?.topics ?? []}
								onDone={async () => {
									setEditing(null);
									await refresh();
								}}
							/>
						) : (
							<NoteRow
								key={n.id}
								note={n}
								onEdit={() => setEditing(n.id)}
								onChange={refresh}
							/>
						),
					)}
					<form
						onSubmit={add}
						style={{
							display: "flex",
							gap: 10,
							alignItems: "center",
							padding: "12px 0",
							borderTop: "1px solid var(--q-c-f0f0ec)",
						}}
					>
						<input
							aria-label="Add something for Quill to remember"
							placeholder={
								me.role === "kid"
									? "Something about you, like “I love dinosaurs”"
									: "Add something for Quill to remember"
							}
							value={text}
							onChange={(e) => setText(e.target.value)}
							maxLength={400}
							style={{ ...field, flex: 1, minWidth: 0 }}
						/>
						<button
							type="submit"
							disabled={!text.trim()}
							style={{ ...darkBtn, opacity: text.trim() ? 1 : 0.5 }}
						>
							Add
						</button>
					</form>
					{error && (
						<div style={{ paddingBottom: 12 }}>
							<ErrorBox>{error}</ErrorBox>
						</div>
					)}
				</div>
			</div>

			<div
				className="q-side-card"
				style={{
					width: 300,
					flex: "none",
					display: "flex",
					flexDirection: "column",
					gap: 12,
					paddingTop: 96,
				}}
			>
				<div
					style={{
						background: "var(--q-c-f6f8ff)",
						border: "1px solid var(--q-c-dfe5ff)",
						borderRadius: 16,
						padding: 16,
						fontSize: 14,
						lineHeight: 1.55,
						color: "var(--q-c-33384d)",
					}}
				>
					<b style={{ fontWeight: 600, display: "block", marginBottom: 4 }}>
						How this helps
					</b>
					Quill doesn’t send every note to every chat. Before each reply it
					picks the few that match what you’re asking, so a model running at
					home stays quick and focused. Notes marked “Always” go every time.
				</div>
				<TryIt notes={notes} />
			</div>
		</main>
	);
}

function Switch({
	on,
	label,
	onClick,
}: {
	on: boolean;
	label: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			onClick={onClick}
			style={{
				width: 44,
				height: 26,
				borderRadius: 999,
				background: on ? C.ink : C.line2,
				position: "relative",
				flex: "none",
				border: 0,
				padding: 0,
			}}
		>
			<span
				style={{
					position: "absolute",
					top: 3,
					left: on ? 21 : 3,
					width: 20,
					height: 20,
					borderRadius: "50%",
					// White on the grey track; the page colour on the ink track.
					background: on ? C.surface : "#ffffff", // theme: keep
					transition: "left .15s",
				}}
			/>
		</button>
	);
}

function NoteRow({
	note,
	onEdit,
	onChange,
}: {
	note: MemoryNote;
	onEdit: () => void;
	onChange: () => void;
}) {
	async function forget() {
		await api.deleteNote(note.id);
		onChange();
	}
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				gap: 12,
				padding: "11px 0",
				borderTop: "1px solid var(--q-c-f0f0ec)",
			}}
		>
			<span style={{ flex: 1, lineHeight: 1.4, minWidth: 0 }}>
				<span style={{ fontSize: 15 }}>
					<b style={{ fontWeight: 600 }}>{note.title}</b>
					{note.always && (
						<span
							style={{
								marginLeft: 8,
								fontSize: 12,
								fontWeight: 600,
								background: "var(--q-c-eef1ff)",
								color: "var(--q-c-2840b8)",
								borderRadius: 999,
								padding: "2px 8px",
							}}
						>
							Always
						</span>
					)}
				</span>
				<br />
				<span style={{ fontSize: 14, color: C.ink3 }}>{note.text}</span>
				<br />
				<span
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 8,
						flexWrap: "wrap",
						marginTop: 6,
						fontSize: 12.5,
						color: C.quiet,
					}}
				>
					<TopicPill topic={note.topic} />
					{note.source === "learned" ? "Learned by Quill" : "Added by you"} ·{" "}
					{when(note.updated)}
				</span>
			</span>
			<button
				type="button"
				className="q-row"
				aria-label={`Edit: ${note.title}`}
				onClick={onEdit}
				style={iconBtn}
			>
				{Icon.pen({ size: 16, color: C.quiet })}
			</button>
			<button
				type="button"
				className="q-row"
				aria-label={`Forget: ${note.title}`}
				onClick={forget}
				style={iconBtn}
			>
				{Icon.close({ size: 16, color: C.quiet, width: 2 })}
			</button>
		</div>
	);
}

function EditNote({
	note,
	topics,
	onDone,
}: {
	note: MemoryNote;
	topics: string[];
	onDone: () => void;
}) {
	const [title, setTitle] = useState(note.title);
	const [text, setText] = useState(note.text);
	const [topic, setTopic] = useState(note.topic);
	const [keywords, setKeywords] = useState(note.keywords.join(", "));
	const [always, setAlways] = useState(note.always);
	const [error, setError] = useState<string | null>(null);

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setError(null);
		try {
			await api.updateNote(note.id, {
				title,
				text,
				topic,
				always,
				keywords: keywords
					.split(",")
					.map((k) => k.trim())
					.filter(Boolean),
			});
			onDone();
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		}
	}

	return (
		<form
			onSubmit={save}
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 10,
				padding: "12px 0",
				borderTop: "1px solid var(--q-c-f0f0ec)",
			}}
		>
			<input
				aria-label="Title"
				value={title}
				onChange={(e) => setTitle(e.target.value)}
				style={field}
			/>
			<textarea
				aria-label="Note"
				value={text}
				onChange={(e) => setText(e.target.value)}
				rows={2}
				maxLength={400}
				style={{
					...field,
					padding: "8px 12px",
					lineHeight: 1.5,
					resize: "vertical",
				}}
			/>
			<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
				<select
					aria-label="Topic"
					value={topic}
					onChange={(e) => setTopic(e.target.value)}
					style={field}
				>
					{topics.map((t) => (
						<option key={t} value={t}>
							{TOPIC_LABEL[t] ?? t}
						</option>
					))}
				</select>
				<input
					aria-label="Words that bring this note up"
					placeholder="Words that bring this note up, comma separated"
					value={keywords}
					onChange={(e) => setKeywords(e.target.value)}
					style={{ ...field, flex: 1, minWidth: 200 }}
				/>
			</div>
			<label
				style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}
			>
				<input
					type="checkbox"
					checked={always}
					onChange={(e) => setAlways(e.target.checked)}
					style={{ width: 18, height: 18, accentColor: C.ink, margin: 0 }}
				/>
				Always use this note, in every chat
			</label>
			{error && <ErrorBox>{error}</ErrorBox>}
			<div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
				<button
					type="button"
					onClick={onDone}
					className="q-btn"
					style={{
						...darkBtn,
						minHeight: 40,
						background: "var(--q-c-ffffff)",
						color: C.ink,
						border: "1px solid var(--q-c-dcdcd6)",
					}}
				>
					Cancel
				</button>
				<button type="submit" style={{ ...darkBtn, minHeight: 40 }}>
					Save
				</button>
			</div>
		</form>
	);
}

/** Type a question and see which notes Quill would bring along. */
function TryIt({ notes }: { notes: MemoryNote[] }) {
	const [q, setQ] = useState("");
	const [ids, setIds] = useState<string[] | null>(null);
	useEffect(() => {
		if (!q.trim()) {
			setIds(null);
			return;
		}
		const t = setTimeout(() => {
			api.previewMemory(q).then((r) => setIds(r.ids));
		}, 250);
		return () => clearTimeout(t);
	}, [q]);
	if (notes.length === 0) return null;
	const picked = notes.filter((n) => ids?.includes(n.id));
	return (
		<div
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 16,
				padding: 16,
				fontSize: 14,
				lineHeight: 1.55,
				color: C.ink3,
				display: "flex",
				flexDirection: "column",
				gap: 8,
			}}
		>
			<b style={{ fontWeight: 600, color: C.ink }}>Try it</b>
			<input
				aria-label="Try a question"
				placeholder="Type a question…"
				value={q}
				onChange={(e) => setQ(e.target.value)}
				style={{ ...field, width: "100%" }}
			/>
			{ids !== null &&
				(picked.length ? (
					<span>
						Quill would remember: {picked.map((n) => n.title).join(", ")}
					</span>
				) : (
					<span style={{ color: C.quiet }}>No notes needed for that.</span>
				))}
		</div>
	);
}
