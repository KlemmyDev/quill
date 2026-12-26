import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	type ApprovalAsk,
	type ConnCard,
	connApi,
	type Kind,
	type ToolStep,
} from "#/lib/connectors";
import { useEscape, usePresence } from "#/lib/motion";
import { C } from "./shell";

/** A plain icon per kind of connector (no product logos). */
export function ConnIcon({
	kind,
	name,
	size = 34,
}: {
	kind: Kind;
	name?: string;
	size?: number;
}) {
	const home = /home assistant/i.test(name ?? "");
	const hub = /home hub/i.test(name ?? "");
	const path =
		kind === "build"
			? "M8 7l-5 5 5 5M16 7l5 5-5 5"
			: kind === "folders"
				? "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
				: kind === "proxmox"
					? "M4 5h16v5H4zM4 14h16v5H4zM8 7.5h.01M8 16.5h.01"
					: kind === "github"
						? "M8 6l-6 6 6 6M16 6l6 6-6 6"
						: hub
							? "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h3M8 17h6"
							: home
								? "M3 11l9-7 9 7M5 10v10h14V10M10 20v-5h4v5"
								: kind === "mcp_stdio"
									? "M4 17l6-5-6-5M12 19h8"
									: "M9 7V3M15 7V3M7 7h10v4a5 5 0 01-10 0zM12 16v5";
	const bg =
		kind === "build"
			? C.accent
			: kind === "folders"
				? "var(--q-c-c9851a)"
				: kind === "proxmox"
					? "var(--q-c-e7612a)"
					: kind === "github"
						? C.rail
						: hub
							? "var(--q-c-2f9e63)"
							: home
								? "var(--q-c-1f8fd6)"
								: "var(--q-c-5b5bd6)";
	return (
		<span
			aria-hidden="true"
			style={{
				width: size,
				height: size,
				borderRadius: size * 0.3,
				background: bg,
				display: "grid",
				placeItems: "center",
				flex: "none",
			}}
		>
			<svg
				aria-hidden="true"
				width={size * 0.5}
				height={size * 0.5}
				viewBox="0 0 24 24"
				fill="none"
				stroke="var(--q-c-ffffff)"
				strokeWidth="2.2"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				<path d={path} />
			</svg>
		</span>
	);
}

// A function, not a constant: shell.tsx imports this file, so C isn't ready
// while this module first loads.
function stateOf(s: ToolStep["state"]): { label: string; color: string } {
	return {
		running: { label: "Working", color: C.quiet },
		waiting: { label: "Waiting for you", color: "var(--q-c-b45309)" },
		done: { label: "", color: C.quiet },
		failed: { label: "Didn't work", color: "var(--q-c-b42318)" },
		denied: { label: "Not run", color: C.quiet },
	}[s];
}

function StepIcon({ s }: { s: ToolStep["state"] }) {
	if (s === "running")
		return (
			<span
				className="q-code-spin"
				style={{ width: 14, height: 14, margin: 3 }}
			/>
		);
	const d =
		s === "done"
			? "M5 12.5l4.5 4.5L19 7.5"
			: s === "failed"
				? "M6 6l12 12M18 6L6 18"
				: s === "waiting"
					? "M12 7v5l3 2"
					: "M5 12h14";
	const color = s === "done" ? "var(--q-c-1c7a45)" : stateOf(s).color;
	return (
		<span
			aria-hidden="true"
			style={{
				width: 20,
				height: 20,
				borderRadius: 10,
				display: "grid",
				placeItems: "center",
				background:
					s === "done"
						? "var(--q-c-e8f5ec)"
						: s === "waiting"
							? "var(--q-c-fdf0e3)"
							: C.wash,
				flex: "none",
			}}
		>
			<svg
				aria-hidden="true"
				width="12"
				height="12"
				viewBox="0 0 24 24"
				fill="none"
				stroke={color}
				strokeWidth="2.8"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				{s === "waiting" && <circle cx="12" cy="12" r="9" />}
				<path d={d} />
			</svg>
		</span>
	);
}

/** The connector steps behind a reply: open while working, folded after. */
export function ToolSteps({
	steps,
	live,
}: {
	steps: ToolStep[];
	live?: boolean;
}) {
	const [open, setOpen] = useState<boolean | null>(null);
	const [peek, setPeek] = useState<number | null>(null);
	if (!steps.length) return null;
	const shown = open ?? !!live;
	const names = [...new Set(steps.map((s) => s.connector))];
	const working = steps.some(
		(s) => s.state === "running" || s.state === "waiting",
	);
	const building = steps[0].kind === "build";
	const title = building
		? live
			? "Building"
			: "What Quill did"
		: live && working
			? `Checking ${names.join(" and ")}`
			: `Used ${names.join(" and ")}`;
	return (
		<div
			className="q-rise"
			style={{
				margin: "2px 0 12px",
				border: `1px solid ${C.line}`,
				borderRadius: 16,
				background: "var(--q-c-ffffff)",
				overflow: "hidden",
			}}
		>
			<button
				type="button"
				onClick={() => setOpen(!shown)}
				aria-expanded={shown}
				className="q-row"
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					width: "100%",
					padding: "10px 14px",
					border: 0,
					background: "transparent",
					font: "inherit",
					cursor: "pointer",
					textAlign: "left",
				}}
			>
				<ConnIcon kind={steps[0].kind} name={steps[0].connector} size={22} />
				<span style={{ flex: 1, fontSize: 14, fontWeight: 600, color: C.ink }}>
					{title}
					<span style={{ fontWeight: 400, color: C.quiet }}>
						{" "}
						· {steps.length} step{steps.length === 1 ? "" : "s"}
					</span>
				</span>
				<span style={{ fontSize: 13, color: C.quiet }}>
					{shown ? "Hide" : "Show"}
				</span>
			</button>
			{shown && (
				<ol
					className="q-fade"
					style={{ listStyle: "none", margin: 0, padding: "0 8px 8px" }}
				>
					{steps.map((s) => (
						<li key={s.id}>
							<button
								type="button"
								disabled={!s.preview}
								onClick={() => setPeek(peek === s.id ? null : s.id)}
								className="q-row"
								style={{
									display: "flex",
									alignItems: "center",
									gap: 10,
									width: "100%",
									padding: "7px 6px",
									border: 0,
									borderRadius: 10,
									background: "transparent",
									font: "inherit",
									cursor: s.preview ? "pointer" : "default",
									textAlign: "left",
								}}
							>
								<StepIcon s={s.state} />
								<span
									style={{ flex: 1, minWidth: 0, fontSize: 14, color: C.ink2 }}
								>
									{s.kind === "build" && s.tool !== "run_command" ? (
										s.summary
									) : (
										<>
											{s.kind !== "build" && (
												<span style={{ color: C.quiet }}>{s.connector} · </span>
											)}
											<code style={{ fontFamily: C.mono, fontSize: 13 }}>
												{s.summary}
											</code>
										</>
									)}
								</span>
								{stateOf(s.state).label && (
									<span
										style={{
											fontSize: 12.5,
											color: stateOf(s.state).color,
											flex: "none",
										}}
									>
										{stateOf(s.state).label}
									</span>
								)}
							</button>
							{peek === s.id && s.preview && (
								<pre
									className="q-fade"
									style={{
										margin: "2px 6px 8px 36px",
										padding: "10px 12px",
										background: "#15161a",
										color: "#e9e9e4", // theme: keep (dark code panel)
										borderRadius: 10,
										fontFamily: C.mono,
										fontSize: 12,
										whiteSpace: "pre-wrap",
										wordBreak: "break-word",
										maxHeight: 220,
										overflow: "auto",
									}}
								>
									{s.preview}
								</pre>
							)}
						</li>
					))}
				</ol>
			)}
		</div>
	);
}

/** "Quill wants to use Proxmox": the yes/no for a step that asks first. */
export function ApprovalCard({
	chatId,
	a,
}: {
	chatId: string;
	a: ApprovalAsk;
}) {
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	async function answer(allow: boolean, always = false) {
		setBusy(true);
		setErr(null);
		try {
			await connApi.approve(chatId, a.id, allow, always);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "That didn't go through.");
			setBusy(false);
		}
	}
	const args = Object.entries(a.args ?? {});
	return (
		<section
			className="q-rise"
			aria-label={`Quill wants to use ${a.connector}`}
			style={{
				margin: "4px 0 14px",
				padding: 16,
				borderRadius: 18,
				background: "var(--q-c-fdf0e3)",
				border: "1px solid var(--q-c-f6d6b4)",
			}}
		>
			<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
				<ConnIcon kind={a.kind} name={a.connector} size={28} />
				<div style={{ fontWeight: 600, fontSize: 15.5 }}>
					{a.kind === "folders"
						? folderTitle(a)
						: `Quill wants to use ${a.connector}`}
				</div>
			</div>
			{a.kind === "folders" ? (
				<FolderPreview a={a} />
			) : (
				<>
					<div style={{ marginTop: 10, fontSize: 15 }}>
						<code
							style={{
								fontFamily: C.mono,
								fontSize: 13.5,
								background: "var(--q-c-ffffff)",
								border: "1px solid var(--q-c-f3dcb8)",
								borderRadius: 8,
								padding: "2px 8px",
							}}
						>
							{a.tool}
						</code>
						{args.length > 0 && (
							<span style={{ color: C.ink2 }}>
								{" "}
								·{" "}
								{args
									.map(
										([k, v]) =>
											`${k} ${typeof v === "string" ? v : JSON.stringify(v)}`,
									)
									.join(", ")}
							</span>
						)}
					</div>
					{a.description && (
						<p
							style={{
								margin: "8px 0 0",
								fontSize: 14,
								color: C.ink2,
								lineHeight: 1.45,
							}}
						>
							{a.description}
						</p>
					)}
				</>
			)}
			<div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
				<button
					type="button"
					className="q-btn"
					disabled={busy}
					onClick={() => answer(true)}
					style={approveBtn(true)}
				>
					Allow once
				</button>
				{a.can_always && (
					<button
						type="button"
						className="q-btn"
						disabled={busy}
						onClick={() => answer(true, true)}
						style={approveBtn(false)}
					>
						{a.kind === "folders"
							? `Always allow ${FOLDER_ALWAYS[a.tool] ?? a.tool.replace(/_/g, " ")} in this chat`
							: `Always allow ${a.tool.replace(/_/g, " ")}`}
					</button>
				)}
				<button
					type="button"
					className="q-btn"
					disabled={busy}
					onClick={() => answer(false)}
					style={{
						...approveBtn(false),
						background: "transparent",
						border: 0,
						color: "var(--q-c-b42318)",
					}}
				>
					Deny
				</button>
			</div>
			{err && (
				<p
					style={{
						margin: "10px 0 0",
						fontSize: 13.5,
						color: "var(--q-c-b42318)",
					}}
				>
					{err}
				</p>
			)}
		</section>
	);
}

function approveBtn(primary: boolean) {
	return {
		display: "inline-flex",
		alignItems: "center",
		minHeight: 38,
		padding: "0 16px",
		borderRadius: 999,
		border: primary ? 0 : `1px solid ${C.line2}`,
		background: primary ? C.ink : "var(--q-c-ffffff)",
		color: primary ? "var(--q-c-ffffff)" : C.ink,
		font: "inherit",
		fontSize: 14.5,
		fontWeight: 600,
		cursor: "pointer",
	} as const;
}

/** The connectors switch list in the message box. */
export function ConnectorPicker({
	on,
	onChange,
}: {
	on: string[];
	onChange: (ids: string[]) => void;
}) {
	const q = useQuery({
		queryKey: ["connectors"],
		queryFn: connApi.list,
		staleTime: 30_000,
	});
	const [open, setOpen] = useState(false);
	const [phone, setPhone] = useState(false);
	const box = useRef<HTMLSpanElement>(null);
	const { mounted, state } = usePresence(open, 180);
	useEscape(open, () => setOpen(false));
	useEffect(() => {
		if (!open) return;
		const h = (e: PointerEvent) => {
			const t = e.target as Element;
			if (box.current?.contains(t) || t.closest?.("[data-conn-menu]")) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", h);
		return () => document.removeEventListener("pointerdown", h);
	}, [open]);
	const all: ConnCard[] = [
		...(q.data?.mine ?? []),
		...(q.data?.shared ?? []),
	].filter((c) => c.status === "ok");
	if (!all.length && !q.data?.can_add) return null;
	const active = all.filter((c) => on.includes(c.id));
	const toggle = (id: string) =>
		onChange(on.includes(id) ? on.filter((x) => x !== id) : [...on, id]);

	const menu = (
		<div
			data-conn-menu
			className={phone ? "q-sheet" : "q-pop"}
			data-state={state}
			style={
				phone
					? {
							position: "fixed",
							left: 0,
							right: 0,
							bottom: 0,
							zIndex: 70,
							background: "var(--q-c-ffffff)",
							borderRadius: "22px 22px 0 0",
							padding: "8px 10px max(14px, env(safe-area-inset-bottom))",
							boxShadow: "0 -12px 40px -10px rgba(20,20,30,.25)",
						}
					: {
							position: "absolute",
							bottom: "calc(100% + 10px)",
							left: 0,
							zIndex: 40,
							width: 320,
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 18,
							padding: 6,
							boxShadow:
								"0 18px 40px -12px rgba(20,20,30,.22), 0 2px 6px rgba(20,20,30,.06)",
							transformOrigin: "bottom left",
						}
			}
		>
			{phone && (
				<div
					style={{
						display: "grid",
						placeItems: "center",
						padding: "4px 0 10px",
					}}
				>
					<span
						style={{
							width: 38,
							height: 5,
							borderRadius: 9,
							background: C.line,
						}}
					/>
				</div>
			)}
			<div
				style={{
					padding: phone ? "0 12px 8px" : "6px 10px",
					fontSize: phone ? 17 : 12,
					fontWeight: 600,
					color: phone ? C.ink : C.quiet,
					letterSpacing: phone ? 0 : ".04em",
					textTransform: phone ? "none" : "uppercase",
				}}
			>
				Connectors in this chat
			</div>
			{all.length === 0 && (
				<p
					style={{
						margin: "4px 10px 10px",
						fontSize: 14,
						color: C.quiet,
						lineHeight: 1.45,
					}}
				>
					Connect things like Proxmox, GitHub or Home Assistant, and Quill can
					check on them for you.
				</p>
			)}
			{all.map((c) => {
				const isOn = on.includes(c.id);
				return (
					<button
						key={c.id}
						type="button"
						role="switch"
						aria-checked={isOn}
						onClick={() => toggle(c.id)}
						className="q-row"
						style={{
							display: "flex",
							alignItems: "center",
							gap: 12,
							width: "100%",
							border: 0,
							borderRadius: 12,
							padding: phone ? "11px 12px" : "8px 10px",
							background: "transparent",
							textAlign: "left",
							cursor: "pointer",
							font: "inherit",
						}}
					>
						<ConnIcon kind={c.kind} name={c.name} size={phone ? 34 : 30} />
						<span style={{ flex: 1, minWidth: 0 }}>
							<span
								style={{
									display: "block",
									fontSize: phone ? 16 : 14.5,
									fontWeight: 600,
									color: C.ink,
								}}
							>
								{c.name}
							</span>
							<span
								style={{
									display: "block",
									fontSize: phone ? 13.5 : 12.5,
									color: C.quiet,
								}}
							>
								{c.tools} tool{c.tools === 1 ? "" : "s"}
								{c.ask ? ` · ${c.ask} ask first` : ""}
								{!c.mine ? ` · from ${c.owner}` : ""}
							</span>
						</span>
						<Switch on={isOn} />
					</button>
				);
			})}
			<Link
				to="/settings/connections"
				onClick={() => setOpen(false)}
				className="q-row"
				style={{
					display: "block",
					margin: "4px 0 0",
					padding: phone ? "12px" : "9px 10px",
					borderTop: `1px solid ${C.line}`,
					fontSize: 14,
					color: C.quiet,
					textDecoration: "none",
				}}
			>
				{q.data?.can_add ? "Manage connectors" : "See connectors"}
			</Link>
		</div>
	);

	return (
		<span ref={box} style={{ position: "relative", display: "inline-flex" }}>
			<button
				type="button"
				className="q-btn"
				aria-haspopup="true"
				aria-expanded={open}
				aria-label={
					active.length
						? `Connectors: ${active.map((c) => c.name).join(", ")}. Change`
						: "Connectors"
				}
				title="Connectors Quill can use in this chat"
				onClick={() => {
					setPhone(window.matchMedia("(max-width: 640px)").matches);
					setOpen(!open);
				}}
				style={{
					display: "flex",
					alignItems: "center",
					gap: 6,
					border: 0,
					background: open || active.length ? C.wash : "transparent",
					borderRadius: 999,
					padding: active.length ? "0 9px 0 5px" : 0,
					width: active.length ? undefined : 30,
					whiteSpace: "nowrap",
					justifyContent: "center",
					minHeight: 30,
					fontSize: 13,
					color: C.ink2,
					cursor: "pointer",
					fontFamily: "inherit",
					transition: "border-color .15s, background .15s",
				}}
			>
				{active.length ? (
					<>
						{active.length === 1 ? (
							<span style={{ display: "flex" }}>
								<ConnIcon
									kind={active[0].kind}
									name={active[0].name}
									size={22}
								/>
							</span>
						) : (
							/* Several on: one icon and a count, so the button stays small. */
							<span className="q-conn-many">
								<span style={{ display: "flex" }}>
									<ConnIcon
										kind={active[0].kind}
										name={active[0].name}
										size={22}
									/>
								</span>
								<span className="q-conn-count">+{active.length - 1}</span>
							</span>
						)}
						{active.length === 1 && (
							<span className="q-hide-phone">{active[0].name}</span>
						)}
					</>
				) : (
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke={C.ink}
						strokeWidth="2"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M9 2.5v4M15 2.5v4M6.5 6.5h11v4.5a5.5 5.5 0 01-11 0zM12 16.5v5" />
					</svg>
				)}
			</button>
			{mounted &&
				(phone
					? createPortal(
							<>
								<div
									className="q-fade"
									data-state={state}
									onClick={() => setOpen(false)}
									aria-hidden="true"
									style={{
										position: "fixed",
										inset: 0,
										zIndex: 69,
										background: "rgba(20,20,25,.35)",
									}}
								/>
								{menu}
							</>,
							document.body,
						)
					: menu)}
		</span>
	);
}

export function Switch({ on }: { on: boolean }) {
	return (
		<span
			aria-hidden="true"
			style={{
				width: 38,
				height: 22,
				borderRadius: 11,
				background: on ? "var(--q-c-1c7a45)" : C.line2,
				position: "relative",
				flex: "none",
				transition: "background .18s",
			}}
		>
			<span
				style={{
					position: "absolute",
					top: 2,
					left: on ? 18 : 2,
					width: 18,
					height: 18,
					borderRadius: 9,
					background: "var(--q-c-ffffff)",
					boxShadow: "0 1px 3px rgba(0,0,0,.2)",
					transition: "left .18s var(--q-ease)",
				}}
			/>
		</span>
	);
}

/** A labelled on/off switch button around `Switch`. */
export function Toggle({
	on,
	onChange,
	label,
}: {
	on: boolean;
	onChange: (v: boolean) => void;
	label: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			onClick={() => onChange(!on)}
			style={{
				border: 0,
				background: "none",
				padding: 4,
				cursor: "pointer",
				display: "grid",
			}}
		>
			<Switch on={on} />
		</button>
	);
}

const FOLDER_ALWAYS: Record<string, string> = {
	edit_file: "edits",
	write_file: "new files",
	run_command: "commands",
};

function folderTitle(a: ApprovalAsk): string {
	const path = String(a.args?.path ?? "");
	if (a.tool === "edit_file") return `Quill wants to edit ${path}`;
	if (a.tool === "write_file") return `Quill wants to write ${path}`;
	if (a.tool === "run_command") return "Quill wants to run a command";
	return `Quill wants to use ${a.tool.replace(/_/g, " ")}`;
}

const MAX_PREVIEW = 60;

/** What a folder step will do: a diff, a new file, or the command. */
function FolderPreview({ a }: { a: ApprovalAsk }) {
	const str = (k: string) => String(a.args?.[k] ?? "");
	let lines: { sign: "-" | "+" | "$" | " "; text: string }[] = [];
	if (a.tool === "edit_file") {
		lines = [
			...str("old_text")
				.split("\n")
				.map((text) => ({ sign: "-" as const, text })),
			...str("new_text")
				.split("\n")
				.map((text) => ({ sign: "+" as const, text })),
		];
	} else if (a.tool === "write_file") {
		lines = str("content")
			.split("\n")
			.map((text) => ({ sign: "+" as const, text }));
	} else if (a.tool === "run_command") {
		lines = [{ sign: "$", text: str("command") }];
		if (a.args?.cwd) lines.push({ sign: " ", text: `in ${str("cwd")}` });
	}
	const more = lines.length - MAX_PREVIEW;
	return (
		<pre
			title="What will change"
			style={{
				margin: "10px 0 0",
				padding: "8px 0",
				maxHeight: 320,
				overflow: "auto",
				borderRadius: 10,
				background: "var(--q-c-ffffff)",
				border: "1px solid var(--q-c-f3dcb8)",
				fontFamily: C.mono,
				fontSize: 13,
				lineHeight: 1.5,
			}}
		>
			{lines.slice(0, MAX_PREVIEW).map((l, i) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: lines have no ids
					key={i}
					style={{
						padding: "0 12px",
						whiteSpace: "pre-wrap",
						wordBreak: "break-word",
						background:
							l.sign === "-"
								? "var(--q-c-fde8e6)"
								: l.sign === "+"
									? "var(--q-c-e6f6ec)"
									: undefined,
						color:
							l.sign === "-"
								? "var(--q-c-b42318)"
								: l.sign === "+"
									? "var(--q-c-1e7a46)"
									: C.ink,
					}}
				>
					<span aria-hidden="true" style={{ opacity: 0.6, marginRight: 8 }}>
						{l.sign}
					</span>
					{l.text || " "}
				</div>
			))}
			{more > 0 && (
				<div style={{ padding: "0 12px", color: C.quiet }}>
					… {more} more lines
				</div>
			)}
		</pre>
	);
}
