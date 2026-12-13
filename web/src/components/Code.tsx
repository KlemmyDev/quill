import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import {
	type CodeEvent,
	codeApi,
	type FileDiff,
	type Project,
	STATUS,
	type Task,
	type TaskStatus,
	taskLine,
} from "#/lib/code";
import { when } from "./Artifacts";
import { C } from "./shell";

export const pill = {
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	gap: 6,
	border: 0,
	borderRadius: 999,
	padding: "9px 16px",
	font: "inherit",
	fontSize: 14,
	fontWeight: 600,
	cursor: "pointer",
	textDecoration: "none",
	whiteSpace: "nowrap" as const,
};
export const dark = { ...pill, background: C.ink, color: "var(--q-c-ffffff)" };
export const light = {
	...pill,
	background: "var(--q-c-ffffff)",
	color: C.ink,
	border: `1px solid ${C.line}`,
};

export function StatusPill({ status }: { status: TaskStatus }) {
	const s = STATUS[status];
	const live = status === "working" || status === "planning";
	return (
		<span
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				fontSize: 12,
				fontWeight: 600,
				padding: "3px 9px",
				borderRadius: 999,
				background: s.bg,
				color: s.fg,
				whiteSpace: "nowrap",
			}}
		>
			<span
				className={live ? "q-code-live" : undefined}
				style={{
					width: 6,
					height: 6,
					borderRadius: 3,
					background: s.fg,
					opacity: 0.8,
				}}
			/>
			{s.label}
		</span>
	);
}

/** "What should we build?": the box that starts a task. */
export function TaskBox({
	projects,
	projectId,
	placeholder = "Describe what to build or change",
	autoFocus,
}: {
	projects: Project[];
	projectId?: string;
	placeholder?: string;
	autoFocus?: boolean;
}) {
	const nav = useNavigate();
	const qc = useQueryClient();
	const [text, setText] = useState("");
	const [pid, setPid] = useState(projectId ?? projects[0]?.id ?? "");
	const [plan, setPlan] = useState(true);
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	const target = projectId ?? pid;
	async function go() {
		if (!text.trim() || !target) return;
		setBusy(true);
		setErr(null);
		try {
			const r = await codeApi.createTask(target, {
				prompt: text,
				plan_first: plan,
			});
			void qc.invalidateQueries({ queryKey: ["code"] });
			nav({ to: "/code/task/$taskId", params: { taskId: r.id } });
		} catch (e) {
			setErr(e instanceof Error ? e.message : "That didn't start. Try again.");
			setBusy(false);
		}
	}
	return (
		<div
			className="q-composer"
			style={{
				background: "var(--q-c-ffffff)",
				border: `1px solid ${C.line2}`,
				borderRadius: 22,
				padding: "14px 14px 10px 18px",
				boxShadow:
					"0 1px 2px rgba(20,20,30,.04), 0 8px 24px rgba(20,20,30,.05)",
			}}
		>
			<textarea
				value={text}
				// biome-ignore lint/a11y/noAutofocus: the page exists to type this
				autoFocus={autoFocus}
				onChange={(e) => setText(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void go();
				}}
				placeholder={
					projects.length === 0 && !projectId
						? "Make a project first"
						: placeholder
				}
				disabled={projects.length === 0 && !projectId}
				rows={3}
				aria-label="Describe the task"
				style={{
					width: "100%",
					border: 0,
					outline: "none",
					resize: "none",
					font: "inherit",
					fontSize: 16,
					lineHeight: 1.5,
					background: "transparent",
					color: C.ink,
				}}
			/>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 8,
					flexWrap: "wrap",
				}}
			>
				{!projectId && projects.length > 0 && (
					<label
						style={{
							...light,
							padding: "6px 10px",
							fontWeight: 500,
							gap: 4,
							position: "relative",
						}}
					>
						<span style={{ color: C.quiet }}>Project</span>
						<select
							value={pid}
							onChange={(e) => setPid(e.target.value)}
							style={{
								border: 0,
								font: "inherit",
								fontWeight: 600,
								background: "transparent",
								color: C.ink,
								maxWidth: 180,
								cursor: "pointer",
							}}
						>
							{projects.map((p) => (
								<option key={p.id} value={p.id}>
									{p.name}
								</option>
							))}
						</select>
					</label>
				)}
				<button
					type="button"
					aria-pressed={plan}
					onClick={() => setPlan(!plan)}
					className="q-btn"
					title="Quill shows you a plan before changing anything"
					style={{
						...pill,
						padding: "6px 12px",
						fontWeight: 500,
						background: plan ? "var(--q-c-f1ebfd)" : "var(--q-c-ffffff)",
						color: plan ? "var(--q-c-6b3fc4)" : C.quiet,
						border: `1px solid ${plan ? "var(--q-c-dccdfa)" : C.line}`,
					}}
				>
					<span
						aria-hidden="true"
						style={{
							width: 14,
							height: 14,
							borderRadius: 4,
							border: `1.5px solid ${plan ? "var(--q-c-6b3fc4)" : C.faint}`,
							background: plan ? "var(--q-c-6b3fc4)" : "transparent",
							display: "grid",
							placeItems: "center",
						}}
					>
						{plan && (
							<svg
								width="9"
								height="9"
								viewBox="0 0 24 24"
								fill="none"
								stroke="var(--q-c-ffffff)"
								strokeWidth="4"
								aria-hidden="true"
							>
								<path d="M5 12.5l4.5 4.5L19 7.5" />
							</svg>
						)}
					</span>
					Plan first
				</button>
				<span style={{ flex: 1 }} />
				<button
					type="button"
					className="q-btn"
					onClick={go}
					disabled={busy || !text.trim() || !target}
					style={{
						...dark,
						opacity: busy || !text.trim() || !target ? 0.4 : 1,
					}}
				>
					{busy ? "Starting…" : "Start task"}
				</button>
			</div>
			{err && (
				<p
					style={{
						color: "var(--q-c-b42318)",
						fontSize: 14,
						margin: "8px 0 0",
					}}
				>
					{err}
				</p>
			)}
		</div>
	);
}

export function TaskRow({
	t,
	showProject,
}: {
	t: Task;
	showProject?: boolean;
}) {
	return (
		<Link
			to="/code/task/$taskId"
			params={{ taskId: t.id }}
			className="q-row"
			style={{
				display: "flex",
				alignItems: "center",
				gap: 12,
				padding: "12px 14px",
				borderRadius: 14,
				textDecoration: "none",
				color: C.ink,
			}}
		>
			<div style={{ flex: 1, minWidth: 0 }}>
				<div
					style={{
						fontWeight: 600,
						fontSize: 15,
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
						textDecoration:
							t.status === "discarded" ? "line-through" : undefined,
						opacity: t.status === "discarded" ? 0.6 : 1,
					}}
				>
					{t.title}
				</div>
				<div
					style={{
						fontSize: 13,
						color: C.quiet,
						marginTop: 2,
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
					}}
				>
					{showProject && t.project_name ? `${t.project_name} · ` : ""}
					{taskLine(t) || when(t.updated_at)}
				</div>
			</div>
			<StatusPill status={t.status} />
		</Link>
	);
}

export function Section({
	title,
	aside,
	children,
}: {
	title: string;
	aside?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section style={{ marginTop: 28 }}>
			<div
				style={{
					display: "flex",
					alignItems: "baseline",
					gap: 10,
					marginBottom: 8,
				}}
			>
				<h2
					style={{
						margin: 0,
						fontSize: 12.5,
						fontWeight: 600,
						textTransform: "uppercase",
						letterSpacing: ".06em",
						color: C.quiet,
					}}
				>
					{title}
				</h2>
				<span style={{ flex: 1 }} />
				{aside}
			</div>
			{children}
		</section>
	);
}

export const card = {
	background: "var(--q-c-ffffff)",
	border: `1px solid ${C.line}`,
	borderRadius: 18,
	padding: 6,
};

// ---------- Steps ----------

const TOOL_LABEL: Record<string, (a: Record<string, unknown>) => string> = {
	list_files: (a) =>
		a.folder ? `Looked through ${a.folder}` : "Looked through the files",
	read_file: (a) => `Read ${a.path}`,
	search: (a) => `Searched for “${a.text}”`,
	write_file: (a) => `Wrote ${a.path}${a.lines ? ` · ${a.lines} lines` : ""}`,
	edit_file: (a) => `Edited ${a.path}`,
	run_command: (a) => `Ran ${a.command}`,
};

/** A connector step reads "Proxmox · shut down VM 112". */
function stepLabel(name: string, data: Record<string, any>): string {
	if (name === "connector")
		return `${data.connector} · ${data.args?.summary || data.tool}`;
	return (TOOL_LABEL[name] ?? (() => name))(data.args ?? {});
}

function ToolIcon({ name, ok }: { name: string; ok: boolean }) {
	const color = ok ? C.good : "var(--q-c-b42318)";
	const d: Record<string, string> = {
		list_files: "M4 6h16M4 12h16M4 18h10",
		read_file: "M6 3h9l4 4v14H6zM14 3v5h5",
		search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
		write_file: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
		edit_file: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
		run_command: "M4 17l6-5-6-5M12 19h8",
		connector: "M9 2.5v4M15 2.5v4M6.5 6.5h11v4.5a5.5 5.5 0 01-11 0zM12 16.5v5",
	};
	return (
		<span
			aria-hidden="true"
			style={{
				width: 26,
				height: 26,
				borderRadius: 8,
				flex: "none",
				display: "grid",
				placeItems: "center",
				background: ok ? "var(--q-c-eef6f1)" : "var(--q-c-fdecec)",
			}}
		>
			<svg
				aria-hidden="true"
				width="14"
				height="14"
				viewBox="0 0 24 24"
				fill="none"
				stroke={color}
				strokeWidth="2.2"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				<path d={d[name] ?? "M12 5v14M5 12h14"} />
			</svg>
		</span>
	);
}

export function Steps({
	events,
	live,
}: {
	events: CodeEvent[];
	live: boolean;
}) {
	const [open, setOpen] = useState<number | null>(null);
	const shown = events.filter(
		(e) =>
			e.kind === "tool" ||
			e.kind === "say" ||
			e.kind === "note" ||
			e.kind === "reply" ||
			e.kind === "warn" ||
			e.kind === "error",
	);
	return (
		<ol
			style={{
				listStyle: "none",
				margin: 0,
				padding: 0,
				display: "grid",
				gap: 2,
			}}
		>
			{shown.map((e) => {
				if (e.kind === "say")
					return (
						<li
							key={e.id}
							style={{
								padding: "8px 4px 8px 38px",
								fontSize: 14.5,
								color: C.ink2,
								lineHeight: 1.5,
							}}
						>
							{e.data.text}
						</li>
					);
				if (e.kind === "reply")
					return (
						<li
							key={e.id}
							style={{
								display: "flex",
								justifyContent: "flex-end",
								padding: "6px 0",
							}}
						>
							<span
								style={{
									background: C.bubble,
									borderRadius: 16,
									padding: "8px 14px",
									fontSize: 14.5,
									maxWidth: "80%",
								}}
							>
								{e.data.text}
							</span>
						</li>
					);
				if (e.kind === "warn")
					return (
						<li
							key={e.id}
							role="note"
							style={{
								margin: "4px 0",
								padding: "10px 12px",
								borderRadius: 12,
								background: "var(--q-c-fdf4e7)",
								border: "1px solid var(--q-c-f3dcb8)",
								fontSize: 13.5,
								lineHeight: 1.45,
								color: "var(--q-c-7a4a12)",
								display: "flex",
								gap: 10,
								alignItems: "flex-start",
							}}
						>
							<svg
								aria-hidden="true"
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="var(--q-c-c27a1e)"
								strokeWidth="2.2"
								strokeLinecap="round"
								strokeLinejoin="round"
								style={{ flex: "none", marginTop: 1 }}
							>
								<path d="M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
							</svg>
							<span>{e.data.text}</span>
						</li>
					);
				if (e.kind === "note" || e.kind === "error")
					return (
						<li
							key={e.id}
							style={{
								padding: "6px 4px 6px 38px",
								fontSize: 13,
								color: e.kind === "error" ? "var(--q-c-b42318)" : C.quiet,
							}}
						>
							{e.data.text}
						</li>
					);
				const name: string = e.data.name;
				const label = stepLabel(name, e.data);
				const out: string = e.data.output ?? "";
				const isOpen = open === e.id;
				const detail = name === "edit_file" ? editPreview(e.data.args) : out;
				return (
					<li key={e.id} className="q-rise">
						<button
							type="button"
							onClick={() => setOpen(isOpen ? null : e.id)}
							aria-expanded={isOpen}
							className="q-row"
							style={{
								display: "flex",
								alignItems: "center",
								gap: 12,
								width: "100%",
								padding: "6px 4px",
								border: 0,
								background: "transparent",
								font: "inherit",
								fontSize: 14,
								color: C.ink,
								textAlign: "left",
								cursor: "pointer",
								borderRadius: 10,
							}}
						>
							<ToolIcon name={name} ok={!!e.data.ok} />
							<span
								style={{
									flex: 1,
									minWidth: 0,
									whiteSpace: "nowrap",
									overflow: "hidden",
									textOverflow: "ellipsis",
									fontFamily: name === "run_command" ? C.mono : undefined,
									fontSize: name === "run_command" ? 13 : 14,
								}}
							>
								{label}
							</span>
							{!e.data.ok && (
								<span
									style={{
										fontSize: 12.5,
										color: "var(--q-c-b42318)",
										flex: "none",
									}}
								>
									Didn't work
								</span>
							)}
							{e.data.approved && (
								<span style={{ fontSize: 12.5, color: C.quiet, flex: "none" }}>
									You allowed it
								</span>
							)}
							<svg
								width="14"
								height="14"
								viewBox="0 0 24 24"
								fill="none"
								stroke={C.faint}
								strokeWidth="2.2"
								aria-hidden="true"
								style={{
									flex: "none",
									transform: isOpen ? "rotate(90deg)" : undefined,
									transition: "transform .2s",
								}}
							>
								<path d="M9 6l6 6-6 6" />
							</svg>
						</button>
						{isOpen && detail && (
							<pre
								className="q-fade"
								style={{
									margin: "4px 0 8px 38px",
									padding: "10px 12px",
									background: "#15161a",
									color: "#e9e9e4", // theme: keep (dark code panel)
									borderRadius: 12,
									fontFamily: C.mono,
									fontSize: 12.5,
									lineHeight: 1.55,
									whiteSpace: "pre-wrap",
									wordBreak: "break-word",
									maxHeight: 320,
									overflow: "auto",
								}}
							>
								{detail}
							</pre>
						)}
					</li>
				);
			})}
			{live && (
				<li
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						padding: "8px 4px",
						color: C.quiet,
						fontSize: 14,
					}}
				>
					<span className="q-code-spin" aria-hidden="true" />
					Working…
				</li>
			)}
		</ol>
	);
}

function editPreview(a: { old_text?: string; new_text?: string } | undefined) {
	if (!a) return "";
	const minus = (a.old_text ?? "").split("\n").map((l) => `- ${l}`);
	const plus = (a.new_text ?? "").split("\n").map((l) => `+ ${l}`);
	return [...minus, ...plus].join("\n");
}

// ---------- Diff ----------

export function DiffView({ files }: { files: FileDiff[] }) {
	const [open, setOpen] = useState<string | null>(files[0]?.path ?? null);
	return (
		<div style={{ display: "grid", gap: 10 }}>
			{files.map((f) => {
				const isOpen = open === f.path;
				return (
					<div
						key={f.path}
						style={{
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							overflow: "hidden",
							background: "var(--q-c-ffffff)",
						}}
					>
						<button
							type="button"
							onClick={() => setOpen(isOpen ? null : f.path)}
							aria-expanded={isOpen}
							style={{
								display: "flex",
								alignItems: "center",
								gap: 10,
								width: "100%",
								padding: "10px 14px",
								border: 0,
								background: C.paper,
								font: "inherit",
								cursor: "pointer",
								textAlign: "left",
							}}
						>
							<span
								style={{
									fontFamily: C.mono,
									fontSize: 13,
									flex: 1,
									minWidth: 0,
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
								}}
							>
								{f.path}
							</span>
							<span
								style={{ fontFamily: C.mono, fontSize: 12.5, color: C.good }}
							>
								+{f.adds}
							</span>
							<span
								style={{
									fontFamily: C.mono,
									fontSize: 12.5,
									color: "var(--q-c-b42318)",
								}}
							>
								−{f.dels}
							</span>
						</button>
						{isOpen && <Patch text={f.patch} />}
					</div>
				);
			})}
		</div>
	);
}

function Patch({ text }: { text: string }) {
	const lines = text.split("\n");
	const start = lines.findIndex((l) => l.startsWith("@@"));
	const body = start >= 0 ? lines.slice(start) : lines;
	let oldN = 0;
	let newN = 0;
	return (
		<div
			style={{
				overflowX: "auto",
				fontFamily: C.mono,
				fontSize: 12.5,
				lineHeight: 1.6,
			}}
		>
			{body.map((l, i) => {
				const key = `${i}`;
				if (l.startsWith("@@")) {
					const m = /-(\d+)(?:,\d+)? \+(\d+)/.exec(l);
					oldN = m ? Number(m[1]) : 0;
					newN = m ? Number(m[2]) : 0;
					return (
						<div
							key={key}
							style={{
								padding: "2px 14px",
								background: "var(--q-c-f2f4fb)",
								color: "var(--q-c-5a6480)",
							}}
						>
							{l.replace(/^@@[^@]*@@\s?/, "") || "…"}
						</div>
					);
				}
				if (l.startsWith("\\")) return null;
				const kind = l[0];
				const add = kind === "+";
				const del = kind === "-";
				const n = del ? oldN++ : add ? newN++ : (oldN++, newN++);
				return (
					<div
						key={key}
						style={{
							display: "flex",
							background: add
								? "var(--q-c-ecf8f0)"
								: del
									? "var(--q-c-fdf0f0)"
									: "transparent",
							whiteSpace: "pre",
						}}
					>
						<span
							style={{
								width: 44,
								flex: "none",
								textAlign: "right",
								paddingRight: 10,
								color: C.faint,
								userSelect: "none",
							}}
						>
							{n || ""}
						</span>
						<span
							style={{
								width: 16,
								flex: "none",
								color: add ? C.good : del ? "var(--q-c-b42318)" : C.faint,
								userSelect: "none",
							}}
						>
							{add ? "+" : del ? "−" : " "}
						</span>
						<span style={{ paddingRight: 14 }}>{l.slice(1)}</span>
					</div>
				);
			})}
		</div>
	);
}
