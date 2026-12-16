import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { when } from "#/components/Artifacts";
import {
	card,
	dark,
	light,
	Section,
	TaskBox,
	TaskRow,
} from "#/components/Code";
import { Dialog } from "#/components/Dialog";
import { FloatBack } from "#/components/PageBack";
import { C } from "#/components/shell";
import { ACTIVE, codeApi, WAITING } from "#/lib/code";
import { desktop, thisComputer } from "#/lib/desktop";
import { useMe } from "#/lib/session";

export const Route = createFileRoute("/_app/code/")({ component: CodeHome });

export function CodeShell({
	children,
	home,
	back,
	actions,
}: {
	children: React.ReactNode;
	home?: boolean;
	/** The page's buttons, floating top right on phones. */
	actions?: React.ReactNode;
	/** Where the phone's floating back button goes. Code home goes to Chats;
	 * other pages default to Code. */
	back?: { to: string; label: string; params?: Record<string, string> };
}) {
	const to =
		back ??
		(home ? { to: "/chat", label: "Chats" } : { to: "/code", label: "Code" });
	return (
		<main
			className="q-page-in q-scroll"
			style={{ flex: 1, minWidth: 0, overflowY: "auto", background: C.paper }}
		>
			<FloatBack
				// biome-ignore lint/suspicious/noExplicitAny: a few known routes
				to={to.to as any}
				// biome-ignore lint/suspicious/noExplicitAny: see above
				params={to.params as any}
				label={to.label}
				actions={actions}
				noBack={home && !back}
			/>
			<div
				className="q-lib"
				style={{ maxWidth: 920, margin: "0 auto", padding: "36px 28px 72px" }}
			>
				{children}
			</div>
		</main>
	);
}

function CodeHome() {
	const me = useMe();
	const projects = useQuery({
		queryKey: ["code", "projects"],
		queryFn: codeApi.projects,
	});
	const tasks = useQuery({
		queryKey: ["code", "tasks"],
		queryFn: codeApi.tasks,
		refetchInterval: (q) =>
			q.state.data?.tasks.some((t) => ACTIVE.includes(t.status)) ? 2000 : 15000,
	});
	const [making, setMaking] = useState(false);
	const list = projects.data?.projects ?? [];
	const all = tasks.data?.tasks ?? [];
	const waiting = all.filter((t) => WAITING.includes(t.status));
	const working = all.filter((t) => ACTIVE.includes(t.status));
	const name = me?.display_name?.split(" ")[0] ?? "";

	return (
		<CodeShell home>
			<header
				style={{
					display: "flex",
					alignItems: "flex-end",
					gap: 16,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: 1, minWidth: 240 }}>
					<h1
						style={{
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 44,
							lineHeight: 1.05,
							margin: 0,
						}}
					>
						What should we build{name ? `, ${name}` : ""}?
					</h1>
					<p style={{ color: C.quiet, margin: "8px 0 0", fontSize: 15 }}>
						{desktop()
							? `Projects live on ${thisComputer()}.`
							: "Projects live on the home server."}{" "}
						Quill works on a copy and asks before running commands.
					</p>
				</div>
				<div style={{ display: "flex", gap: 8 }}>
					<Link to="/code/history" style={light}>
						Undo history
					</Link>
				</div>
			</header>

			<div style={{ marginTop: 24 }}>
				{projects.isLoading ? null : list.length === 0 ? (
					<FirstProject onMake={() => setMaking(true)} />
				) : (
					<TaskBox projects={list} autoFocus />
				)}
			</div>

			{waiting.length > 0 && (
				<Section title={`Needs you · ${waiting.length}`}>
					<div style={card}>
						{waiting.map((t) => (
							<TaskRow key={t.id} t={t} showProject />
						))}
					</div>
				</Section>
			)}
			{working.length > 0 && (
				<Section
					title={`Working · ${working.length}`}
					aside={
						<span style={{ fontSize: 13, color: C.quiet }}>
							Quill works on {tasks.data?.at_once ?? 2} at a time so family
							chats stay quick
						</span>
					}
				>
					<div style={card}>
						{working.map((t) => (
							<TaskRow key={t.id} t={t} showProject />
						))}
					</div>
				</Section>
			)}

			{list.length > 0 && (
				<Section
					title="Projects"
					aside={
						<button
							type="button"
							className="q-btn"
							onClick={() => setMaking(true)}
							style={{ ...light, padding: "6px 12px", fontSize: 13 }}
						>
							+ New project
						</button>
					}
				>
					<div
						className="q-lib-grid"
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
							gap: 14,
						}}
					>
						{list.map((p, i) => (
							<Link
								key={p.id}
								to="/code/$projectId"
								params={{ projectId: p.id }}
								className="q-rise q-art-card"
								style={{
									animationDelay: `${Math.min(i, 10) * 30}ms`,
									display: "block",
									padding: 18,
									background: "var(--q-c-ffffff)",
									border: `1px solid ${C.line}`,
									borderRadius: 18,
									textDecoration: "none",
									color: C.ink,
								}}
							>
								<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
									<span
										className="q-fixed"
										aria-hidden="true"
										style={{
											width: 34,
											height: 34,
											borderRadius: 10,
											background: C.rail,
											display: "grid",
											placeItems: "center",
											flex: "none",
										}}
									>
										<svg
											aria-hidden="true"
											width="16"
											height="16"
											viewBox="0 0 24 24"
											fill="none"
											stroke="var(--q-c-ffffff)"
											strokeWidth="2.2"
											strokeLinecap="round"
											strokeLinejoin="round"
										>
											<path d="M8 6l-6 6 6 6M16 6l6 6-6 6" />
										</svg>
									</span>
									<div style={{ minWidth: 0, flex: 1 }}>
										<div
											style={{
												fontWeight: 600,
												fontSize: 16,
												whiteSpace: "nowrap",
												overflow: "hidden",
												textOverflow: "ellipsis",
											}}
										>
											{p.name}
										</div>
										<div style={{ fontSize: 12.5, color: C.quiet }}>
											{p.open
												? `${p.open} open task${p.open === 1 ? "" : "s"}`
												: when(p.updated_at)}
										</div>
									</div>
									{(p.needs_you ?? 0) > 0 && (
										<span
											title={`${p.needs_you} waiting for you`}
											style={{
												minWidth: 20,
												height: 20,
												padding: "0 6px",
												borderRadius: 10,
												background: "var(--q-c-e07a2e)",
												color: "var(--q-c-ffffff)",
												fontSize: 12,
												fontWeight: 700,
												display: "grid",
												placeItems: "center",
											}}
										>
											{p.needs_you}
										</span>
									)}
								</div>
								{p.description && (
									<p
										style={{
											margin: "12px 0 0",
											fontSize: 13.5,
											color: C.quiet,
											lineHeight: 1.45,
											display: "-webkit-box",
											WebkitLineClamp: 2,
											WebkitBoxOrient: "vertical",
											overflow: "hidden",
										}}
									>
										{p.description}
									</p>
								)}
							</Link>
						))}
					</div>
				</Section>
			)}
			<NewProject open={making} onClose={() => setMaking(false)} />
		</CodeShell>
	);
}

function FirstProject({ onMake }: { onMake: () => void }) {
	return (
		<div
			className="q-rise"
			style={{
				textAlign: "center",
				padding: "48px 24px",
				background: "var(--q-c-ffffff)",
				border: `1px dashed ${C.line2}`,
				borderRadius: 24,
			}}
		>
			<h2
				style={{
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: 30,
					margin: 0,
				}}
			>
				Start your first project
			</h2>
			<p
				style={{
					color: C.quiet,
					maxWidth: 440,
					margin: "8px auto 20px",
					lineHeight: 1.5,
				}}
			>
				A project is a folder of code on the home server. Start from scratch, a
				simple web page or script, or copy one from a git link.
			</p>
			<button type="button" className="q-btn" onClick={onMake} style={dark}>
				+ New project
			</button>
		</div>
	);
}

const STARTS = [
	["empty", "An empty folder", "Describe what you want and Quill sets it up."],
	["web", "A web page", "HTML, CSS and JavaScript. Opens on any home device."],
	["python", "A Python script", "For automating things around the house."],
	["git", "Copy from a git link", "Bring in a project you already have."],
] as const;

/** Only in the desktop app: work on a folder that's already on the computer. */
function starts() {
	if (!desktop()) return STARTS;
	return [
		[
			"folder",
			`A folder on ${thisComputer()}`,
			"Work on code you already have. Quill only changes it when you press Apply.",
		] as const,
		...STARTS,
	];
}

export function NewProject({
	open,
	onClose,
}: {
	open: boolean;
	onClose: () => void;
}) {
	const nav = useNavigate();
	const qc = useQueryClient();
	const [name, setName] = useState("");
	const [desc, setDesc] = useState("");
	const [start, setStart] = useState<string>("empty");
	const [url, setUrl] = useState("");
	const [folder, setFolder] = useState("");
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	async function make() {
		setBusy(true);
		setErr(null);
		try {
			const r = await codeApi.createProject({
				name,
				description: desc,
				start,
				git_url: start === "git" ? url : undefined,
				folder: start === "folder" ? folder : undefined,
			});
			await qc.invalidateQueries({ queryKey: ["code"] });
			onClose();
			setName("");
			setDesc("");
			setUrl("");
			setFolder("");
			nav({ to: "/code/$projectId", params: { projectId: r.id } });
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't make the project.");
		} finally {
			setBusy(false);
		}
	}
	const field = {
		width: "100%",
		border: `1px solid ${C.line2}`,
		borderRadius: 12,
		padding: "10px 12px",
		font: "inherit",
		fontSize: 16,
		background: "var(--q-c-ffffff)",
		color: C.ink,
		boxSizing: "border-box" as const,
	};
	return (
		<Dialog
			open={open}
			onClose={onClose}
			title="New project"
			actions={
				<>
					<button
						type="button"
						className="q-btn"
						onClick={onClose}
						style={{ ...light, border: 0, background: C.wash }}
					>
						Cancel
					</button>
					<button
						type="button"
						className="q-btn"
						onClick={make}
						disabled={
							busy ||
							!name.trim() ||
							(start === "git" && !url.trim()) ||
							(start === "folder" && !folder)
						}
						style={{ ...dark, opacity: busy || !name.trim() ? 0.5 : 1 }}
					>
						{busy ? (start === "git" ? "Copying…" : "Making…") : "Make project"}
					</button>
				</>
			}
		>
			<label
				style={{
					display: "block",
					fontSize: 14,
					fontWeight: 600,
					marginBottom: 6,
				}}
			>
				Name
				<input
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder="chore-tracker"
					maxLength={60}
					style={{ ...field, marginTop: 6, fontWeight: 400 }}
				/>
			</label>
			<label
				style={{
					display: "block",
					fontSize: 14,
					fontWeight: 600,
					margin: "14px 0 6px",
				}}
			>
				What it's for{" "}
				<span style={{ color: C.quiet, fontWeight: 400 }}>(optional)</span>
				<input
					value={desc}
					onChange={(e) => setDesc(e.target.value)}
					placeholder="A chart the kids tick off each day"
					style={{ ...field, marginTop: 6, fontWeight: 400 }}
				/>
			</label>
			<div style={{ fontSize: 14, fontWeight: 600, margin: "14px 0 8px" }}>
				Start from
			</div>
			<div style={{ display: "grid", gap: 8 }}>
				{starts().map(([k, t, d]) => (
					<button
						key={k}
						type="button"
						aria-pressed={start === k}
						onClick={() => setStart(k)}
						className="q-btn"
						style={{
							display: "flex",
							gap: 12,
							alignItems: "flex-start",
							textAlign: "left",
							padding: "11px 14px",
							borderRadius: 14,
							border: `1.5px solid ${start === k ? C.ink : C.line}`,
							background: "var(--q-c-ffffff)",
							font: "inherit",
							cursor: "pointer",
						}}
					>
						<span
							aria-hidden="true"
							style={{
								width: 18,
								height: 18,
								marginTop: 1,
								borderRadius: "50%",
								flex: "none",
								border: `1.5px solid ${start === k ? C.ink : C.line2}`,
								display: "grid",
								placeItems: "center",
							}}
						>
							{start === k && (
								<span
									style={{
										width: 9,
										height: 9,
										borderRadius: "50%",
										background: C.ink,
									}}
								/>
							)}
						</span>
						<span>
							<span
								style={{ display: "block", fontWeight: 600, fontSize: 14.5 }}
							>
								{t}
							</span>
							<span
								style={{
									display: "block",
									color: C.quiet,
									fontSize: 13.5,
									marginTop: 2,
								}}
							>
								{d}
							</span>
						</span>
					</button>
				))}
			</div>
			{start === "folder" && (
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 10,
						marginTop: 10,
					}}
				>
					<button
						type="button"
						className="q-btn"
						onClick={async () => {
							const f = await desktop()?.pickFolder();
							if (!f) return;
							setFolder(f);
							if (!name.trim())
								setName(f.split(/[\\/]/).filter(Boolean).pop() ?? "");
						}}
						style={{ ...light, flex: "none" }}
					>
						{folder ? "Change folder…" : "Choose folder…"}
					</button>
					{folder && (
						<span
							style={{
								fontFamily: C.mono,
								fontSize: 12.5,
								color: C.quiet,
								wordBreak: "break-all",
							}}
						>
							{folder}
						</span>
					)}
				</div>
			)}
			{start === "git" && (
				<input
					value={url}
					onChange={(e) => setUrl(e.target.value)}
					placeholder="https://github.com/you/project.git"
					aria-label="Git link"
					style={{ ...field, marginTop: 10, fontFamily: C.mono, fontSize: 14 }}
				/>
			)}
			{err && (
				<p
					style={{
						color: "var(--q-c-b42318)",
						fontSize: 14,
						margin: "12px 0 0",
					}}
				>
					{err}
				</p>
			)}
		</Dialog>
	);
}
