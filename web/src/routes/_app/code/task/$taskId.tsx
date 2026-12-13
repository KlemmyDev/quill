import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { when } from "#/components/Artifacts";
import {
	DiffView,
	dark,
	light,
	pill,
	StatusPill,
	Steps,
} from "#/components/Code";
import { ConnIcon } from "#/components/Connectors";
import { ConfirmDialog } from "#/components/Dialog";
import { C } from "#/components/shell";
import { ACTIVE, codeApi, type TaskDetail } from "#/lib/code";
import { BackLink } from "../$projectId/index";
import { CodeShell } from "../index";

export const Route = createFileRoute("/_app/code/task/$taskId")({
	component: TaskPage,
});

function TaskPage() {
	const { taskId } = Route.useParams();
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: ["code", "task", taskId],
		queryFn: () => codeApi.task(taskId),
		refetchInterval: (q) =>
			q.state.data && ACTIVE.includes(q.state.data.task.status) ? 1200 : false,
	});
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	const d = q.data;
	async function act(fn: () => Promise<unknown>) {
		setBusy(true);
		setErr(null);
		try {
			await fn();
			await qc.invalidateQueries({ queryKey: ["code"] });
		} catch (e) {
			setErr(e instanceof Error ? e.message : "That didn't work.");
		} finally {
			setBusy(false);
		}
	}
	if (q.isError)
		return (
			<CodeShell>
				<p style={{ color: C.quiet }}>That task isn't here any more.</p>
				<Link to="/code">Back to Code</Link>
			</CodeShell>
		);
	if (!d) return <CodeShell>{null}</CodeShell>;
	const t = d.task;
	const live = ACTIVE.includes(t.status);
	return (
		<CodeShell
			back={{
				to: "/code/$projectId",
				params: { projectId: d.project.id },
				label: d.project.name,
			}}
		>
			<BackLink
				to="/code/$projectId"
				params={{ projectId: d.project.id }}
				label={d.project.name}
			/>
			<header
				style={{
					display: "flex",
					alignItems: "flex-start",
					gap: 12,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: 1, minWidth: 240 }}>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 10,
							flexWrap: "wrap",
						}}
					>
						<StatusPill status={t.status} />
						<span style={{ fontSize: 13, color: C.quiet }}>
							{when(t.created_at)} · on {d.project.branch}
						</span>
						<Memory used={t.prompt_tokens} size={d.context_size} />
					</div>
					<h1
						style={{
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 36,
							lineHeight: 1.1,
							margin: "10px 0 0",
						}}
					>
						{t.title}
					</h1>
				</div>
				{live && (
					<button
						type="button"
						className="q-btn"
						disabled={busy}
						onClick={() => act(() => codeApi.stop(t.id))}
						style={light}
					>
						<span
							aria-hidden="true"
							style={{
								width: 9,
								height: 9,
								borderRadius: 2,
								background: C.ink,
							}}
						/>
						Stop
					</button>
				)}
			</header>
			{t.prompt !== t.title && (
				<p
					style={{
						margin: "14px 0 0",
						padding: "12px 16px",
						background: C.bubble,
						borderRadius: 16,
						fontSize: 15,
						lineHeight: 1.5,
						whiteSpace: "pre-wrap",
					}}
				>
					{t.prompt}
				</p>
			)}
			{err && (
				<p
					role="alert"
					style={{
						color: "var(--q-c-b42318)",
						fontSize: 14.5,
						margin: "14px 0 0",
					}}
				>
					{err}
				</p>
			)}

			<div style={{ marginTop: 20, display: "grid", gap: 16 }}>
				<Now d={d} busy={busy} act={act} />
				<section
					style={{
						background: "var(--q-c-ffffff)",
						border: `1px solid ${C.line}`,
						borderRadius: 18,
						padding: "10px 12px",
					}}
				>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							padding: "4px 4px 6px",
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
							What Quill did
						</h2>
						<span style={{ flex: 1 }} />
						<span style={{ fontSize: 12.5, color: C.faint }}>
							{t.steps} steps
						</span>
					</div>
					{d.events.length === 0 && !live ? (
						<p style={{ color: C.quiet, fontSize: 14, margin: "4px 4px 8px" }}>
							Nothing yet.
						</p>
					) : (
						<Steps events={d.events} live={live} />
					)}
				</section>
			</div>
		</CodeShell>
	);
}

function Memory({ used, size }: { used: number | null; size: number | null }) {
	if (!used || !size) return null;
	const pct = Math.min(100, Math.round((used / size) * 100));
	return (
		<span
			title={`${used.toLocaleString()} of ${size.toLocaleString()} tokens`}
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 6,
				fontSize: 12.5,
				color: C.quiet,
			}}
		>
			<span
				style={{
					width: 48,
					height: 5,
					borderRadius: 3,
					background: C.wash,
					overflow: "hidden",
				}}
			>
				<span
					style={{
						display: "block",
						height: "100%",
						width: `${pct}%`,
						background: pct > 80 ? "var(--q-c-d97706)" : C.ink2,
						transition: "width .4s",
					}}
				/>
			</span>
			Memory {pct}%
		</span>
	);
}

/** The card for whatever the task needs right now. */
function Now({
	d,
	busy,
	act,
}: {
	d: TaskDetail;
	busy: boolean;
	act: (fn: () => Promise<unknown>) => void;
}) {
	const t = d.task;
	const [discarding, setDiscarding] = useState(false);
	const discard = (
		<>
			<button
				type="button"
				className="q-btn"
				disabled={busy}
				onClick={() => setDiscarding(true)}
				style={{ ...pill, background: "transparent", color: C.quiet }}
			>
				Discard
			</button>
			<ConfirmDialog
				open={discarding}
				onClose={() => setDiscarding(false)}
				title="Discard this task?"
				body="Its changes are thrown away. The project stays exactly as it is."
				confirm="Discard"
				danger
				onConfirm={async () => act(() => codeApi.discard(t.id))}
			/>
		</>
	);
	switch (t.status) {
		case "plan_ready": {
			const steps: string[] = t.plan ? JSON.parse(t.plan) : [];
			return (
				<Card
					tone="var(--q-c-f1ebfd)"
					edge="var(--q-c-dccdfa)"
					title="Here's the plan"
					sub="Nothing has changed yet. Start it, or say what to do differently."
				>
					{t.summary && (
						<p style={{ margin: "0 0 12px", fontSize: 15, lineHeight: 1.5 }}>
							{t.summary}
						</p>
					)}
					<ol
						style={{
							margin: 0,
							padding: 0,
							listStyle: "none",
							display: "grid",
							gap: 8,
						}}
					>
						{steps.map((s, i) => (
							<li
								key={s}
								style={{
									display: "flex",
									gap: 12,
									alignItems: "flex-start",
									fontSize: 15,
								}}
							>
								<span
									style={{
										width: 24,
										height: 24,
										flex: "none",
										borderRadius: 12,
										background: "var(--q-c-ffffff)",
										border: "1px solid var(--q-c-dccdfa)",
										color: "var(--q-c-6b3fc4)",
										fontSize: 12.5,
										fontWeight: 700,
										display: "grid",
										placeItems: "center",
									}}
								>
									{i + 1}
								</span>
								<span style={{ paddingTop: 2 }}>{s}</span>
							</li>
						))}
					</ol>
					<Reply
						placeholder="Change something in the plan…"
						busy={busy}
						onSend={(text) => act(() => codeApi.reply(t.id, text))}
					>
						<button
							type="button"
							className="q-btn"
							disabled={busy}
							onClick={() => act(() => codeApi.start(t.id))}
							style={dark}
						>
							Start
						</button>
					</Reply>
				</Card>
			);
		}
		case "needs_you": {
			const cmd = d.pending?.args?.command ?? "";
			const conn = d.pending?.connector;
			if (conn) {
				const danger = conn.group === "danger";
				return (
					<Card
						tone={danger ? "var(--q-c-fdecec)" : "var(--q-c-fdf0e3)"}
						edge={danger ? "var(--q-c-f3c7c3)" : "var(--q-c-f6d6b4)"}
						title={`Quill wants to use ${conn.connector}`}
						sub={conn.description}
					>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 12,
								padding: "12px 14px",
								background: "var(--q-c-ffffff)",
								border: `1px solid ${C.line}`,
								borderRadius: 12,
							}}
						>
							<ConnIcon kind={conn.kind} name={conn.connector} size={32} />
							<span style={{ fontWeight: 600, fontSize: 15, color: C.ink }}>
								{conn.summary || conn.tool}
							</span>
						</div>
						<div
							style={{
								display: "flex",
								gap: 8,
								flexWrap: "wrap",
								marginTop: 14,
							}}
						>
							<button
								type="button"
								className="q-btn"
								disabled={busy}
								onClick={() => act(() => codeApi.approve(t.id, true))}
								style={dark}
							>
								Allow once
							</button>
							{conn.can_always && !danger && (
								<button
									type="button"
									className="q-btn"
									disabled={busy}
									onClick={() => act(() => codeApi.approve(t.id, true, true))}
									style={light}
								>
									Always allow {conn.tool.replace(/_/g, " ")}
								</button>
							)}
							<button
								type="button"
								className="q-btn"
								disabled={busy}
								onClick={() => act(() => codeApi.approve(t.id, false))}
								style={{
									...pill,
									background: "transparent",
									color: "var(--q-c-b42318)",
								}}
							>
								Deny
							</button>
						</div>
					</Card>
				);
			}
			return (
				<Card
					tone="var(--q-c-fdf0e3)"
					edge="var(--q-c-f6d6b4)"
					title="Quill wants to run a command"
					sub="It runs in this task's copy of the project, on the home server."
				>
					<pre
						style={{
							margin: 0,
							padding: "12px 14px",
							background: "#15161a",
							color: "#e9e9e4", // theme: keep (dark code panel)
							borderRadius: 12,
							fontFamily: C.mono,
							fontSize: 13.5,
							whiteSpace: "pre-wrap",
							wordBreak: "break-word",
						}}
					>
						<span
							style={{ color: "#8b8f9a" /* theme: keep (dark code panel) */ }}
						>
							${" "}
						</span>
						{cmd}
					</pre>
					<div
						style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}
					>
						<button
							type="button"
							className="q-btn"
							disabled={busy}
							onClick={() => act(() => codeApi.approve(t.id, true))}
							style={dark}
						>
							Allow once
						</button>
						<button
							type="button"
							className="q-btn"
							disabled={busy}
							onClick={() => act(() => codeApi.approve(t.id, true, true))}
							style={light}
						>
							Always allow in this project
						</button>
						<button
							type="button"
							className="q-btn"
							disabled={busy}
							onClick={() => act(() => codeApi.approve(t.id, false))}
							style={{
								...pill,
								background: "transparent",
								color: "var(--q-c-b42318)",
							}}
						>
							Don't run it
						</button>
					</div>
				</Card>
			);
		}
		case "stuck":
			return (
				<Card
					tone="var(--q-c-fdf4ec)"
					edge="var(--q-c-f4dcc4)"
					title="Quill has a question"
					sub="It stopped rather than guess."
				>
					<p style={{ margin: 0, fontSize: 15.5, lineHeight: 1.5 }}>
						{t.question}
					</p>
					<Reply
						placeholder="Your answer…"
						busy={busy}
						autoFocus
						onSend={(text) => act(() => codeApi.reply(t.id, text))}
					>
						{discard}
					</Reply>
				</Card>
			);
		case "ready":
			return <Review d={d} busy={busy} act={act} discard={discard} />;
		case "applied":
			return (
				<Card
					tone="var(--q-c-f4f4f1)"
					edge={C.line}
					title={t.undone ? "Applied, then undone" : "Applied"}
					sub={
						t.undone
							? "The project is back how it was before this task."
							: t.applied_commit
								? "An undo point was saved first."
								: "There was nothing to change."
					}
				>
					{t.summary && (
						<p style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>
							{t.summary}
						</p>
					)}
					{t.applied_commit && !t.undone && (
						<div
							style={{
								display: "flex",
								gap: 8,
								alignItems: "center",
								marginTop: 14,
							}}
						>
							<button
								type="button"
								className="q-btn"
								disabled={busy}
								onClick={() => act(() => codeApi.undo(t.id))}
								style={light}
							>
								Undo this change
							</button>
							<span
								style={{ fontFamily: C.mono, fontSize: 12.5, color: C.quiet }}
							>
								{t.applied_commit.slice(0, 7)}
							</span>
						</div>
					)}
				</Card>
			);
		case "failed":
		case "stopped":
			return (
				<Card
					tone="var(--q-c-f4f4f1)"
					edge={C.line}
					title={t.status === "failed" ? "This didn't finish" : "Stopped"}
					sub={t.error ?? "You can carry on from where it got to."}
				>
					<Reply
						placeholder="Add a hint, or just press Continue…"
						busy={busy}
						onSend={(text) => act(() => codeApi.reply(t.id, text))}
					>
						<button
							type="button"
							className="q-btn"
							disabled={busy}
							onClick={() => act(() => codeApi.carryOn(t.id))}
							style={dark}
						>
							Continue
						</button>
						{discard}
					</Reply>
				</Card>
			);
		case "discarded":
			return (
				<Card
					tone="var(--q-c-f4f4f1)"
					edge={C.line}
					title="Discarded"
					sub="Nothing in the project changed."
				/>
			);
		default:
			return null;
	}
}

function Review({
	d,
	busy,
	act,
	discard,
}: {
	d: TaskDetail;
	busy: boolean;
	act: (fn: () => Promise<unknown>) => void;
	discard: ReactNode;
}) {
	const t = d.task;
	const [message, setMessage] = useState(t.title);
	return (
		<Card
			tone="var(--q-c-ecf6f0)"
			edge="var(--q-c-c9e6d4)"
			title={t.files ? "Ready to review" : "Done, with no changes"}
			sub={
				t.files
					? `${t.files} file${t.files === 1 ? "" : "s"} · +${t.adds} −${t.dels}. The project hasn't changed yet.`
					: undefined
			}
		>
			{t.summary && (
				<p style={{ margin: "0 0 14px", fontSize: 15.5, lineHeight: 1.5 }}>
					{t.summary}
				</p>
			)}
			{d.diff.length > 0 && <DiffView files={d.diff} />}
			{t.files > 0 ? (
				<div style={{ marginTop: 16, display: "grid", gap: 10 }}>
					<label
						style={{ fontSize: 13, color: C.quiet, display: "grid", gap: 6 }}
					>
						Saved in the project's history as
						<input
							value={message}
							onChange={(e) => setMessage(e.target.value)}
							style={{
								border: `1px solid ${C.line2}`,
								borderRadius: 12,
								padding: "9px 12px",
								font: "inherit",
								fontSize: 16,
								color: C.ink,
								background: "var(--q-c-ffffff)",
							}}
						/>
					</label>
					<div
						style={{
							display: "flex",
							gap: 8,
							flexWrap: "wrap",
							alignItems: "center",
						}}
					>
						<button
							type="button"
							className="q-btn"
							disabled={busy}
							onClick={() => act(() => codeApi.apply(t.id, message))}
							style={{ ...dark, background: C.good }}
						>
							Apply changes
						</button>
						{discard}
						<span style={{ fontSize: 13, color: C.quiet }}>
							Apply saves an undo point first.
						</span>
					</div>
				</div>
			) : (
				<div style={{ display: "flex", gap: 8, marginTop: 4 }}>
					<button
						type="button"
						className="q-btn"
						disabled={busy}
						onClick={() => act(() => codeApi.apply(t.id))}
						style={dark}
					>
						Close task
					</button>
				</div>
			)}
			<Reply
				placeholder="Ask for changes before applying…"
				busy={busy}
				onSend={(text) => act(() => codeApi.reply(t.id, text))}
			/>
		</Card>
	);
}

function Card({
	tone,
	edge,
	title,
	sub,
	children,
}: {
	tone: string;
	edge: string;
	title: string;
	sub?: string;
	children?: ReactNode;
}) {
	return (
		<section
			className="q-rise"
			style={{
				background: tone,
				border: `1px solid ${edge}`,
				borderRadius: 20,
				padding: 18,
			}}
		>
			<h2 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{title}</h2>
			{sub && (
				<p style={{ margin: "3px 0 0", fontSize: 13.5, color: C.quiet }}>
					{sub}
				</p>
			)}
			{children && <div style={{ marginTop: 14 }}>{children}</div>}
		</section>
	);
}

function Reply({
	placeholder,
	busy,
	onSend,
	children,
	autoFocus,
}: {
	placeholder: string;
	busy: boolean;
	onSend: (t: string) => void;
	children?: ReactNode;
	autoFocus?: boolean;
}) {
	const [text, setText] = useState("");
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (autoFocus) ref.current?.focus();
	}, [autoFocus]);
	const send = () => {
		if (!text.trim()) return;
		onSend(text.trim());
		setText("");
	};
	return (
		<div
			style={{
				display: "flex",
				gap: 8,
				marginTop: 14,
				flexWrap: "wrap",
				alignItems: "center",
			}}
		>
			{children}
			<div
				style={{
					flex: "1 1 240px",
					display: "flex",
					alignItems: "center",
					background: "var(--q-c-ffffff)",
					border: `1px solid ${C.line2}`,
					borderRadius: 999,
					padding: "3px 3px 3px 14px",
				}}
			>
				<input
					ref={ref}
					value={text}
					onChange={(e) => setText(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") send();
					}}
					placeholder={placeholder}
					aria-label={placeholder}
					style={{
						flex: 1,
						minWidth: 0,
						border: 0,
						outline: "none",
						font: "inherit",
						fontSize: 16,
						background: "transparent",
					}}
				/>
				<button
					type="button"
					aria-label="Send"
					disabled={busy || !text.trim()}
					onClick={send}
					style={{
						...pill,
						padding: 0,
						width: 34,
						height: 34,
						background: text.trim() ? C.ink : C.wash,
					}}
				>
					<svg
						width="15"
						height="15"
						viewBox="0 0 24 24"
						fill="none"
						stroke={text.trim() ? "var(--q-c-ffffff)" : C.faint}
						strokeWidth="2.4"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M12 19V5M5 12l7-7 7 7" />
					</svg>
				</button>
			</div>
		</div>
	);
}
