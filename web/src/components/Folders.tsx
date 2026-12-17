// Folders on this computer a chat works in (desktop app, Quill on this Mac).
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, type FolderCommand } from "#/lib/api";
// Like pointing a coding assistant at a folder: Quill can look around, read
// and search there straight away, and asks before it edits or runs anything.

import { macFolders, thisComputer } from "#/lib/desktop";
import { C } from "./shell";

const FOLDER =
	"M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z";

export function FolderIcon({ size = 16 }: { size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={FOLDER} />
		</svg>
	);
}

/**
 * Whether folders on this computer work right now: in the desktop app, with
 * Quill on this computer, or a home Quill that the app's helper reaches.
 */
export function useFoldersReady(): boolean {
	const q = useQuery({
		queryKey: ["helper"],
		queryFn: api.helper,
		enabled: !!macFolders(),
		refetchInterval: (q) => (q.state.data?.ready ? 30_000 : 4_000),
		staleTime: 3_000,
	});
	return !!q.data?.ready;
}

/** The folder button in the message box; only in the desktop app. */
export function FolderButton({
	on,
	onChange,
}: {
	on: string[];
	onChange: (f: string[]) => void;
}) {
	const d = macFolders();
	const ready = useFoldersReady();
	if (!d) return null;
	const add = async () => {
		if (!ready) return;
		const f = await d.pickFolder();
		if (f && !on.includes(f)) onChange([...on, f].slice(0, 5));
	};
	return (
		<button
			type="button"
			className="q-tap q-btn"
			aria-label={`Work in a folder on ${thisComputer()}`}
			aria-disabled={!ready}
			title={
				ready
					? `Work in a folder on ${thisComputer()}: Quill reads it freely and asks before changing files or running commands`
					: `Connecting to ${thisComputer()}…`
			}
			onClick={add}
			style={{
				cursor: ready ? "pointer" : "progress",
				opacity: ready ? 1 : 0.5,
				flex: "none",
				width: 30,
				height: 30,
				border: 0,
				background: on.length ? C.wash : "transparent",
				color: C.ink,
				borderRadius: "50%",
				display: "grid",
				placeItems: "center",
				padding: 0,
			}}
		>
			<FolderIcon />
		</button>
	);
}

const base = (p: string) =>
	p
		.replace(/[\\/]+$/, "")
		.split(/[\\/]/)
		.pop() || p;

/** What asks first in a folder chat, like a coding assistant's permission modes. */
export type FolderMode = "ask" | "edits" | "all";

const MODES: { id: FolderMode; short: string; label: string; about: string }[] =
	[
		{
			id: "ask",
			short: "Ask first",
			label: "Ask first",
			about: "A card before each edit, new file or command.",
		},
		{
			id: "edits",
			short: "Accept edits",
			label: "Auto-accept edits",
			about: "Edits and new files go ahead. Commands still ask.",
		},
		{
			id: "all",
			short: "Allow all",
			label: "Allow everything",
			about: "Nothing asks, commands included. Only for folders you trust.",
		},
	];

export function folderMode(v: string | undefined): FolderMode {
	return v === "edits" || v === "all" ? v : "ask";
}

const SHIELD = "M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z";

/** The chat's approval mode, next to its folders. */
function ModeButton({
	mode,
	onMode,
}: {
	mode: FolderMode;
	onMode: (m: FolderMode) => void;
}) {
	const [open, setOpen] = useState(false);
	const box = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (!open) return;
		const away = (e: MouseEvent) => {
			if (!box.current?.contains(e.target as Node)) setOpen(false);
		};
		const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
		document.addEventListener("mousedown", away);
		document.addEventListener("keydown", esc);
		return () => {
			document.removeEventListener("mousedown", away);
			document.removeEventListener("keydown", esc);
		};
	}, [open]);
	const now = MODES.find((m) => m.id === mode) ?? MODES[0];
	const loud = mode === "all";
	const tint = loud ? "var(--q-c-b25b14)" : mode === "edits" ? C.ink : C.quiet;
	return (
		<li ref={box} style={{ position: "relative", display: "inline-flex" }}>
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={`Approvals: ${now.label}. Change`}
				title={now.about}
				onClick={() => setOpen((o) => !o)}
				className="q-btn"
				style={{
					display: "inline-flex",
					alignItems: "center",
					gap: 5,
					border: loud ? "1px solid var(--q-c-b25b14)" : 0,
					background: loud ? "var(--q-c-fdf0e3)" : "transparent",
					borderRadius: 999,
					padding: "4px 9px 4px 7px",
					fontFamily: "inherit",
					fontSize: 12.5,
					fontWeight: 600,
					color: tint,
					cursor: "pointer",
				}}
			>
				<svg
					width="13"
					height="13"
					viewBox="0 0 24 24"
					fill={mode === "ask" ? "none" : "currentColor"}
					fillOpacity={mode === "ask" ? 1 : 0.2}
					stroke="currentColor"
					strokeWidth={2}
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d={SHIELD} />
				</svg>
				{now.short}
			</button>
			{open && (
				<div
					role="menu"
					aria-label="What asks first in this chat"
					style={{
						position: "absolute",
						bottom: "calc(100% + 8px)",
						left: -6,
						zIndex: 40,
						width: 280,
						padding: 6,
						borderRadius: 14,
						background: C.surface,
						border: `1px solid ${C.line}`,
						boxShadow: "0 12px 32px rgba(0,0,0,.18)",
					}}
				>
					{MODES.map((m) => (
						<button
							key={m.id}
							type="button"
							role="menuitemradio"
							aria-checked={m.id === mode}
							className="q-menu-item"
							onClick={() => {
								setOpen(false);
								onMode(m.id);
							}}
							style={{
								display: "block",
								width: "100%",
								textAlign: "left",
								border: 0,
								borderRadius: 10,
								padding: "8px 10px",
								background: m.id === mode ? C.wash : "none",
								fontFamily: "inherit",
								cursor: "pointer",
								color: C.ink,
							}}
						>
							<span
								style={{
									display: "block",
									fontSize: 13.5,
									fontWeight: 600,
									color: m.id === "all" ? "var(--q-c-b25b14)" : C.ink,
								}}
							>
								{m.label}
							</span>
							<span
								style={{
									display: "block",
									marginTop: 2,
									fontSize: 12.5,
									color: C.quiet,
								}}
							>
								{m.about}
							</span>
						</button>
					))}
				</div>
			)}
		</li>
	);
}

/** The chat's folders, shown above the controls, each removable, with the approval mode. */
export function FolderChips({
	on,
	onChange,
	mode,
	onMode,
}: {
	on: string[];
	onChange: (f: string[]) => void;
	mode?: FolderMode;
	onMode?: (m: FolderMode) => void;
}) {
	return (
		<ul
			aria-label="Folders this chat works in"
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: 6,
				margin: "6px 0 0",
				padding: 0,
				listStyle: "none",
			}}
		>
			{on.map((f) => (
				<li
					key={f}
					title={f}
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 6,
						maxWidth: "100%",
						padding: "4px 6px 4px 10px",
						borderRadius: 999,
						background: C.wash,
						fontSize: 13,
						fontWeight: 600,
						color: C.ink,
					}}
				>
					<OpenIn path={f} />
					<button
						type="button"
						aria-label={`Stop using ${base(f)}`}
						onClick={() => onChange(on.filter((x) => x !== f))}
						style={{
							border: 0,
							background: "none",
							color: C.quiet,
							cursor: "pointer",
							padding: "0 4px",
							fontSize: 15,
							lineHeight: 1,
						}}
					>
						×
					</button>
				</li>
			))}
			{onMode && <ModeButton mode={mode ?? "ask"} onMode={onMode} />}
		</ul>
	);
}

export function chatFolders(stored?: string): string[] {
	try {
		const v = JSON.parse(stored ?? "[]");
		return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
	} catch {
		return [];
	}
}

/** The folder's name; click for Open in VS Code, Terminal, Finder. */
function OpenIn({ path }: { path: string }) {
	const [open, setOpen] = useState(false);
	const [apps, setApps] = useState<{ id: string; label: string }[]>([]);
	const box = useRef<HTMLSpanElement>(null);
	const d = macFolders();
	useEffect(() => {
		if (!open) return;
		void d?.editors().then(setApps);
		const away = (e: MouseEvent) => {
			if (!box.current?.contains(e.target as Node)) setOpen(false);
		};
		const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
		document.addEventListener("mousedown", away);
		document.addEventListener("keydown", esc);
		return () => {
			document.removeEventListener("mousedown", away);
			document.removeEventListener("keydown", esc);
		};
	}, [open, d]);
	const finder = d?.platform === "win32" ? "Explorer" : "Finder";
	const items = [...apps, { id: "finder", label: finder }];
	return (
		<span
			ref={box}
			style={{ position: "relative", minWidth: 0, display: "inline-flex" }}
		>
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				title={`${path} — open it in another app`}
				onClick={() => setOpen((o) => !o)}
				style={{
					display: "inline-flex",
					alignItems: "center",
					gap: 6,
					minWidth: 0,
					border: 0,
					background: "none",
					padding: 0,
					font: "inherit",
					color: "inherit",
					cursor: "pointer",
				}}
			>
				<FolderIcon size={14} />
				<span
					style={{
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
					}}
				>
					{base(path)}
				</span>
			</button>
			{open && d && (
				<div
					role="menu"
					style={{
						position: "absolute",
						bottom: "calc(100% + 8px)",
						left: -10,
						zIndex: 40,
						minWidth: 200,
						padding: 6,
						borderRadius: 14,
						background: C.surface,
						border: `1px solid ${C.line}`,
						boxShadow: "0 12px 32px rgba(0,0,0,.18)",
					}}
				>
					<div
						style={{
							padding: "6px 10px 8px",
							fontSize: 12,
							fontWeight: 500,
							color: C.quiet,
							wordBreak: "break-all",
						}}
					>
						{path}
					</div>
					{items.map((a) => (
						<button
							key={a.id}
							type="button"
							role="menuitem"
							className="q-menu-item"
							onClick={() => {
								setOpen(false);
								void d.openIn(a.id, path);
							}}
							style={{
								display: "block",
								width: "100%",
								textAlign: "left",
								border: 0,
								background: "none",
								borderRadius: 10,
								padding: "8px 10px",
								font: "inherit",
								fontSize: 14,
								fontWeight: 500,
								color: C.ink,
								cursor: "pointer",
							}}
						>
							Open in {a.label}
						</button>
					))}
				</div>
			)}
		</span>
	);
}

/** Slash commands for the chat's folders, and how to expand one. */
export function useSlash(folders: string[], text: string) {
	const ready = useFoldersReady();
	const q = useQuery({
		queryKey: ["folder-commands", folders],
		queryFn: () => api.folderCommands(folders),
		enabled: folders.length > 0 && ready,
		staleTime: 30_000,
	});
	const all = q.data?.commands ?? [];
	const typed = /^\/([\w-]*)$/.exec(text);
	const matches = typed
		? all.filter((c) => c.name.startsWith(typed[1].toLowerCase())).slice(0, 8)
		: [];
	/** "/fix the login bug" → the fix command's prompt, with the words in. */
	function expand(t: string): string {
		const m = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(t);
		const c = m && all.find((x) => x.name === m[1]);
		if (!c) return t;
		const args = (m?.[2] ?? "").trim();
		return c.prompt.includes("$ARGUMENTS")
			? c.prompt.replace(/\$ARGUMENTS/g, args).trim()
			: [c.prompt, args].filter(Boolean).join("\n\n");
	}
	return { matches, expand };
}

export function SlashMenu({
	items,
	selected,
	onPick,
}: {
	items: FolderCommand[];
	selected: number;
	onPick: (c: FolderCommand) => void;
}) {
	return (
		<div style={{ position: "relative" }}>
			<div
				role="listbox"
				aria-label="Commands"
				style={{
					position: "absolute",
					bottom: 14,
					left: -8,
					right: -8,
					zIndex: 40,
					padding: 6,
					borderRadius: 16,
					background: C.surface,
					border: `1px solid ${C.line}`,
					boxShadow: "0 12px 32px rgba(0,0,0,.18)",
				}}
			>
				{items.map((c, i) => (
					<div
						key={c.name}
						role="option"
						tabIndex={-1}
						aria-selected={i === selected}
						onMouseDown={(e) => {
							e.preventDefault();
							onPick(c);
						}}
						style={{
							display: "flex",
							alignItems: "baseline",
							gap: 10,
							padding: "8px 10px",
							borderRadius: 10,
							cursor: "pointer",
							background: i === selected ? C.wash : "transparent",
						}}
					>
						<span style={{ fontFamily: C.mono, fontSize: 14, color: C.ink }}>
							/{c.name}
						</span>
						<span
							style={{
								flex: 1,
								fontSize: 14,
								color: C.quiet,
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
							}}
						>
							{c.description}
						</span>
						{c.from !== "Quill" && (
							<span style={{ fontSize: 12, color: C.quiet }}>{c.from}</span>
						)}
					</div>
				))}
			</div>
		</div>
	);
}
