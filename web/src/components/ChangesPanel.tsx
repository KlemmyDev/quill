// The coding side panel for chats that work in folders (desktop app): what's
// changed in each folder since its last commit, shown as diffs, with commit
// and per-file undo; and the commands Quill ran in this chat.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, type FolderChanges, type Message } from "#/lib/api";
import type { ToolStep } from "#/lib/connectors";
import { C } from "./shell";

type File = FolderChanges["files"][number];

const STATUS: Record<File["status"], { label: string; color: string }> = {
	modified: { label: "M", color: "var(--q-c-c9851a)" },
	added: { label: "A", color: "var(--q-c-1e7a46)" },
	untracked: { label: "U", color: "var(--q-c-1e7a46)" },
	deleted: { label: "D", color: "var(--q-c-b42318)" },
	renamed: { label: "R", color: "var(--q-c-5b5bd6)" },
};

export function ChangesPanel({
	chatId,
	messages,
	onClose,
}: {
	chatId: string;
	messages: Message[];
	onClose: () => void;
}) {
	const [tab, setTab] = useState<"changes" | "commands">("changes");
	const q = useQuery({
		queryKey: ["changes", chatId],
		queryFn: () => api.chatChanges(chatId),
		refetchInterval: 4000,
	});
	const folders = q.data?.folders ?? [];
	const count = folders.reduce((n, f) => n + f.files.length, 0);
	const commands = messages.flatMap((m) => {
		try {
			return (JSON.parse(m.steps ?? "[]") as ToolStep[]).filter(
				(s) => s.kind === "folders" && s.tool === "run_command",
			);
		} catch {
			return [];
		}
	});
	return (
		<aside
			aria-label="Changes"
			className="q-changes"
			style={{
				width: 460,
				flex: "none",
				minHeight: 0,
				display: "flex",
				flexDirection: "column",
				borderLeft: `1px solid ${C.line}`,
				background: C.surface,
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 4,
					padding: "12px 12px 10px 16px",
					borderBottom: `1px solid ${C.line}`,
				}}
			>
				{(
					[
						["changes", `Changes${count ? ` ${count}` : ""}`],
						[
							"commands",
							`Commands${commands.length ? ` ${commands.length}` : ""}`,
						],
					] as const
				).map(([id, label]) => (
					<button
						key={id}
						type="button"
						aria-pressed={tab === id}
						onClick={() => setTab(id)}
						style={{
							border: 0,
							borderRadius: 999,
							padding: "6px 12px",
							font: "inherit",
							fontSize: 14,
							fontWeight: 600,
							cursor: "pointer",
							background: tab === id ? C.wash : "transparent",
							color: tab === id ? C.ink : C.quiet,
						}}
					>
						{label}
					</button>
				))}
				<span style={{ flex: 1 }} />
				<button
					type="button"
					aria-label="Hide the changes panel"
					onClick={onClose}
					style={{
						border: 0,
						background: "none",
						color: C.quiet,
						cursor: "pointer",
						fontSize: 20,
						lineHeight: 1,
						padding: "4px 8px",
					}}
				>
					×
				</button>
			</div>
			<div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 12 }}>
				{tab === "changes" ? (
					q.isLoading ? (
						<Quiet>Looking for changes…</Quiet>
					) : (
						folders.map((f) => (
							<FolderSection key={f.folder} chatId={chatId} f={f} />
						))
					)
				) : commands.length === 0 ? (
					<Quiet>Commands Quill runs in this chat show here.</Quiet>
				) : (
					commands.map((c, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: steps have no ids across replies
						<Command key={i} s={c} />
					))
				)}
			</div>
		</aside>
	);
}

function Quiet({ children }: { children: React.ReactNode }) {
	return (
		<p
			style={{
				margin: "8px 4px",
				color: C.quiet,
				fontSize: 14,
				lineHeight: 1.5,
			}}
		>
			{children}
		</p>
	);
}

function FolderSection({ chatId, f }: { chatId: string; f: FolderChanges }) {
	const qc = useQueryClient();
	const [msg, setMsg] = useState("");
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<string | null>(null);
	async function commit() {
		setBusy(true);
		setNote(null);
		try {
			const r = await api.commitFolder(chatId, f.folder, msg);
			setMsg("");
			setNote(`Committed ${r.commit}.`);
			await qc.invalidateQueries({ queryKey: ["changes", chatId] });
		} catch (e) {
			setNote(e instanceof ApiError ? e.message : "That didn't work.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<section style={{ marginBottom: 18 }}>
			<div
				style={{
					display: "flex",
					alignItems: "baseline",
					gap: 8,
					padding: "4px 4px 8px",
				}}
			>
				<span style={{ fontWeight: 700, fontSize: 15 }}>{f.name}</span>
				{f.branch && (
					<span style={{ fontFamily: C.mono, fontSize: 12.5, color: C.quiet }}>
						{f.branch}
					</span>
				)}
			</div>
			{!f.git ? (
				<Quiet>
					This folder isn't a git repository, so Quill can't show what changed.
					Ask Quill to "set up git here" to start tracking it.
				</Quiet>
			) : f.files.length === 0 ? (
				<Quiet>Nothing changed since the last commit.</Quiet>
			) : (
				<>
					{f.files.map((file) => (
						<FileDiff
							key={file.path}
							chatId={chatId}
							folder={f.folder}
							file={file}
						/>
					))}
					<div style={{ display: "flex", gap: 8, marginTop: 10 }}>
						<input
							value={msg}
							onChange={(e) => setMsg(e.target.value)}
							onKeyDown={(e) => e.key === "Enter" && msg.trim() && commit()}
							placeholder="Commit message"
							aria-label={`Commit message for ${f.name}`}
							style={{
								flex: 1,
								minWidth: 0,
								border: `1px solid ${C.line}`,
								borderRadius: 999,
								padding: "8px 14px",
								font: "inherit",
								fontSize: 14,
								background: "var(--q-c-ffffff)",
								color: C.ink,
							}}
						/>
						<button
							type="button"
							className="q-btn"
							disabled={busy || !msg.trim()}
							onClick={commit}
							style={{
								border: 0,
								borderRadius: 999,
								padding: "8px 16px",
								font: "inherit",
								fontSize: 14,
								fontWeight: 600,
								background: C.ink,
								color: "var(--q-c-ffffff)",
								cursor: "pointer",
								opacity: busy || !msg.trim() ? 0.5 : 1,
							}}
						>
							Commit all
						</button>
					</div>
				</>
			)}
			{note && <Quiet>{note}</Quiet>}
		</section>
	);
}

function FileDiff({
	chatId,
	folder,
	file,
}: {
	chatId: string;
	folder: string;
	file: File;
}) {
	const qc = useQueryClient();
	const [err, setErr] = useState<string | null>(null);
	async function undo() {
		if (!window.confirm(`Put ${file.path} back as it was at the last commit?`))
			return;
		setErr(null);
		try {
			await api.undoFile(chatId, folder, file.path);
			await qc.invalidateQueries({ queryKey: ["changes", chatId] });
		} catch (e) {
			setErr(e instanceof ApiError ? e.message : "That didn't work.");
		}
	}
	return (
		<DiffCard
			path={file.path}
			status={file.status}
			added={file.added}
			removed={file.removed}
			diff={file.diff}
			onUndo={file.status === "untracked" ? undefined : undo}
			error={err}
		/>
	);
}

/** One changed file: its name, how much changed, and the lines. */
export function DiffCard({
	path,
	status,
	added,
	removed,
	diff,
	onUndo,
	error,
	startOpen = true,
}: {
	path: string;
	status?: File["status"];
	added: number;
	removed: number;
	diff: string;
	onUndo?: () => void;
	error?: string | null;
	startOpen?: boolean;
}) {
	const [open, setOpen] = useState(startOpen);
	const s = status && STATUS[status];
	const lines = diff.split("\n");
	return (
		<div
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 12,
				marginBottom: 8,
				overflow: "hidden",
				background: "var(--q-c-ffffff)",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 8,
					padding: "8px 10px",
					fontSize: 13.5,
				}}
			>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((o) => !o)}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						flex: 1,
						minWidth: 0,
						border: 0,
						background: "none",
						padding: 0,
						font: "inherit",
						color: C.ink,
						cursor: "pointer",
						textAlign: "left",
					}}
				>
					{s && (
						<span
							title={status}
							style={{
								fontFamily: C.mono,
								fontWeight: 700,
								color: s.color,
								width: 12,
							}}
						>
							{s.label}
						</span>
					)}
					<span
						style={{
							fontFamily: C.mono,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{path}
					</span>
				</button>
				<span style={{ fontFamily: C.mono, fontSize: 12.5 }}>
					<span style={{ color: "var(--q-c-1e7a46)" }}>+{added}</span>{" "}
					<span style={{ color: "var(--q-c-b42318)" }}>−{removed}</span>
				</span>
				{onUndo && (
					<button
						type="button"
						onClick={onUndo}
						title="Put this file back as it was at the last commit"
						style={{
							border: 0,
							background: "none",
							color: C.quiet,
							cursor: "pointer",
							font: "inherit",
							fontSize: 13,
							padding: "2px 4px",
						}}
					>
						Undo
					</button>
				)}
			</div>
			{error && <Quiet>{error}</Quiet>}
			{open && diff && (
				<pre
					style={{
						margin: 0,
						padding: "6px 0",
						borderTop: `1px solid ${C.line}`,
						maxHeight: 360,
						overflow: "auto",
						fontFamily: C.mono,
						fontSize: 12.5,
						lineHeight: 1.5,
					}}
				>
					{lines.slice(0, 400).map((l, i) => {
						const kind = l.startsWith("@@")
							? "hunk"
							: l.startsWith("+")
								? "add"
								: l.startsWith("-")
									? "del"
									: "same";
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no ids
								key={i}
								style={{
									padding: "0 12px",
									whiteSpace: "pre-wrap",
									wordBreak: "break-word",
									background:
										kind === "add"
											? "var(--q-c-e6f6ec)"
											: kind === "del"
												? "var(--q-c-fde8e6)"
												: undefined,
									color:
										kind === "add"
											? "var(--q-c-1e7a46)"
											: kind === "del"
												? "var(--q-c-b42318)"
												: kind === "hunk"
													? C.quiet
													: C.ink,
								}}
							>
								{l || " "}
							</div>
						);
					})}
				</pre>
			)}
		</div>
	);
}

function Command({ s }: { s: ToolStep }) {
	const cmd = s.summary.replace(/^run_command · /, "").replace(/^command /, "");
	return (
		<div
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 12,
				marginBottom: 8,
				overflow: "hidden",
				background: "var(--q-c-ffffff)",
			}}
		>
			<div
				style={{
					padding: "8px 12px",
					fontFamily: C.mono,
					fontSize: 13,
					color: C.ink,
					display: "flex",
					gap: 8,
				}}
			>
				<span style={{ color: C.quiet }}>$</span>
				<span style={{ flex: 1, wordBreak: "break-word" }}>{cmd}</span>
				<span
					style={{
						fontFamily: C.sans,
						fontSize: 12,
						color:
							s.state === "done"
								? "var(--q-c-1e7a46)"
								: s.state === "denied" || s.state === "failed"
									? "var(--q-c-b42318)"
									: C.quiet,
					}}
				>
					{s.state === "done" ? "ran" : s.state}
				</span>
			</div>
			{s.preview && (
				<pre
					style={{
						margin: 0,
						padding: "8px 12px",
						borderTop: `1px solid ${C.line}`,
						fontFamily: C.mono,
						fontSize: 12.5,
						lineHeight: 1.5,
						whiteSpace: "pre-wrap",
						wordBreak: "break-word",
						color: C.ink,
						maxHeight: 240,
						overflow: "auto",
					}}
				>
					{s.preview}
				</pre>
			)}
		</div>
	);
}
