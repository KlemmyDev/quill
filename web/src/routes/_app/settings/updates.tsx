import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "#/components/Dialog";
import { C, Icon } from "#/components/shell";
import {
	ApiError,
	api,
	type Change,
	type UpdateStatus,
	type Version,
} from "#/lib/api";
import { meQuery } from "#/lib/session";

// Admin only. Quill can't rebuild itself (it runs unprivileged), so
// "Install" leaves a request that the root updater on the server picks up
// straight away. See server/src/updates.rs.

export const Route = createFileRoute("/_app/settings/updates")({
	beforeLoad: async ({ context }) => {
		const me = await context.queryClient.ensureQueryData(meQuery);
		if (me?.user.role !== "admin") throw redirect({ to: "/settings/account" });
	},
	component: UpdatesPage,
});

type Channel = "main" | "stable";
const CHANNELS: { id: Channel; name: string; help: string }[] = [
	{
		id: "stable",
		name: "Stable",
		help: "Tagged releases only. Fewer surprises.",
	},
	{
		id: "main",
		name: "Main",
		help: "Every change as soon as it lands. Best while Quill is new.",
	},
];

const STEPS = [
	{ id: "fetch", name: "Download", hint: "Getting the new code" },
	{ id: "build", name: "Build", hint: "Usually 5 to 15 minutes" },
	{ id: "backup", name: "Back up", hint: "Saving a copy of the database" },
	{ id: "restart", name: "Restart", hint: "A few seconds offline" },
] as const;

const card: CSSProperties = {
	border: `1px solid ${C.line}`,
	borderRadius: 18,
	background: "var(--q-c-ffffff)",
};

// ---------- small helpers ----------

function ago(t: number | null | undefined, now = Date.now() / 1000) {
	if (!t) return "never";
	const s = Math.max(0, now - t);
	if (s < 45) return "just now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	if (s < 2 * 86400) return "yesterday";
	if (s < 7 * 86400) return `${Math.round(s / 86400)} days ago`;
	return new Date(t * 1000).toLocaleDateString(undefined, {
		day: "numeric",
		month: "short",
	});
}

function dayLabel(t: number | null) {
	if (!t) return "Undated";
	const d = new Date(t * 1000);
	const today = new Date();
	const y = new Date();
	y.setDate(today.getDate() - 1);
	if (d.toDateString() === today.toDateString()) return "Today";
	if (d.toDateString() === y.toDateString()) return "Yesterday";
	return d.toLocaleDateString(undefined, {
		weekday: "long",
		day: "numeric",
		month: "long",
	});
}

function clock(seconds: number) {
	const m = Math.floor(seconds / 60);
	const s = Math.floor(seconds % 60);
	return `${m}:${String(s).padStart(2, "0")}`;
}

const short = (sha: string | null | undefined) => (sha ?? "").slice(0, 7);

function versionName(v: Version | null | undefined) {
	if (!v) return "Unknown";
	if (v.describe && /^v\d/.test(v.describe)) return v.describe.split("-")[0];
	return short(v.commit);
}

/** Commit bodies are "- point" lists; turn them into readable bullets. */
function bullets(body: string): string[] {
	const out: string[] = [];
	for (const raw of body.split("\n")) {
		const line = raw.trimEnd();
		if (!line.trim()) continue;
		if (/^\s*[-*] /.test(line)) out.push(line.replace(/^\s*[-*] /, ""));
		else if (out.length > 0 && /^\s+/.test(raw))
			out[out.length - 1] += ` ${line.trim()}`;
		else out.push(line.trim());
	}
	return out;
}

// ---------- page ----------

function UpdatesPage() {
	const qc = useQueryClient();
	const [channel, setChannel] = useState<Channel | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [confirmBack, setConfirmBack] = useState(false);
	const [reloading, setReloading] = useState(false);
	const startedOn = useRef<string | null>(null);

	const key = ["updates", channel ?? "saved"];
	const { data, isError } = useQuery({
		queryKey: key,
		queryFn: () => api.updates(channel ?? undefined),
		refetchInterval: (q) => {
			const st = q.state.data?.install.state;
			return st === "requested" || st === "running" || startedOn.current
				? 2000
				: 60_000;
		},
		retry: false,
	});

	const view: Channel = channel ?? data?.channel ?? "main";
	const install = data?.install;
	const active = install?.state === "requested" || install?.state === "running";

	// Remember what we were on when an update started; when the server comes
	// back on a different build, it's done: reload to get the new web app.
	useEffect(() => {
		if (active && data?.current && !startedOn.current)
			startedOn.current = data.current.commit;
	}, [active, data?.current]);
	useEffect(() => {
		const was = startedOn.current;
		if (!was || !data?.current || active) return;
		if (data.current.commit !== was && !reloading) {
			setReloading(true);
			setTimeout(() => window.location.reload(), 2500);
		} else if (install?.state === "failed" || install?.state === "expired") {
			startedOn.current = null;
		} else if (install?.state === "done" && data.current.commit === was) {
			startedOn.current = null; // already on the newest: nothing changed
		}
	}, [data, active, install?.state, reloading]);

	async function run(label: string, fn: () => Promise<UpdateStatus>) {
		setBusy(label);
		setError(null);
		try {
			const next = await fn();
			qc.setQueryData(key, next);
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		} finally {
			setBusy(null);
		}
	}

	const check = data?.check;
	const restarting = isError && !!startedOn.current;

	return (
		<main
			className="q-pad"
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				flexDirection: "column",
				padding: "26px 40px 48px",
				boxSizing: "border-box",
				gap: 18,
				maxWidth: 1120,
			}}
		>
			<header
				style={{
					display: "flex",
					alignItems: "flex-end",
					justifyContent: "space-between",
					gap: 16,
					flexWrap: "wrap",
				}}
			>
				<div>
					<h1
						style={{
							margin: 0,
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 40,
							lineHeight: 1.05,
						}}
					>
						Updates
					</h1>
					<p style={{ margin: "4px 0 0", fontSize: 14, color: C.quiet }}>
						New versions are built on this server. Chats, files and settings
						stay where they are.
					</p>
				</div>
				{data?.current && (
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 10,
							fontSize: 13,
							color: C.quiet,
						}}
					>
						<span>Checked {ago(check?.checked_at)}</span>
						<button
							type="button"
							className="q-btn"
							disabled={!!busy || active}
							onClick={() => run("check", () => api.checkUpdates(view))}
							style={ghostBtn}
						>
							<span
								className={busy === "check" ? "q-spin" : undefined}
								style={{ display: "inline-flex" }}
							>
								{Icon.retry({ size: 15 })}
							</span>
							{busy === "check" ? "Checking…" : "Check now"}
						</button>
					</div>
				)}
			</header>

			{!data && !isError && <Skeleton />}
			{!data && isError && (
				<Notice tone="bad">Couldn't load updates. Is Quill running?</Notice>
			)}

			{data && (
				<>
					<Hero
						data={data}
						view={view}
						busy={busy}
						restarting={restarting}
						reloading={reloading}
						onInstall={() => run("install", () => api.installUpdate(view))}
						onRetry={() => run("install", () => api.installUpdate(view))}
					/>
					{error && <Notice tone="bad">{error}</Notice>}

					<div
						className="q-cards"
						style={{
							display: "grid",
							gridTemplateColumns: "minmax(0, 1.65fr) minmax(280px, 1fr)",
							gap: 18,
							alignItems: "start",
						}}
					>
						<WhatsNew data={data} />
						<div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
							<ThisServer
								data={data}
								disabled={!!busy || active}
								onRollback={() => setConfirmBack(true)}
							/>
							<ChannelCard
								view={view}
								saved={data.channel}
								disabled={!!busy || active}
								onPick={(c) => {
									setChannel(c);
									setError(null);
								}}
								auto={data.auto_check}
								onAuto={(on) => run("auto", () => api.saveUpdatePrefs(on))}
							/>
						</div>
					</div>

					<History data={data} />
				</>
			)}

			<ConfirmDialog
				open={confirmBack}
				onClose={() => setConfirmBack(false)}
				onConfirm={() => run("rollback", () => api.rollbackUpdate())}
				title="Go back to the previous version?"
				body={
					<>
						Quill switches back to{" "}
						<b style={{ color: C.ink, fontWeight: 600 }}>
							{data?.previous?.title || short(data?.previous?.commit)}
						</b>{" "}
						and restarts for a few seconds. The database goes back to the copy
						saved before the last update, so chats from since then are set aside
						(a copy is kept on the server).
					</>
				}
				confirm="Go back"
				danger
			/>
		</main>
	);
}

const ghostBtn: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: 7,
	border: `1px solid ${C.line2}`,
	background: "var(--q-c-ffffff)",
	borderRadius: 999,
	padding: "0 14px",
	minHeight: 36,
	fontSize: 14,
	fontWeight: 600,
	color: C.ink,
};

const primaryBtn: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	gap: 8,
	border: 0,
	background: C.ink,
	color: "var(--q-c-ffffff)",
	borderRadius: 999,
	padding: "0 22px",
	minHeight: 46,
	fontSize: 15,
	fontWeight: 600,
};

// ---------- hero: the state of things, big ----------

function Hero({
	data,
	view,
	busy,
	restarting,
	reloading,
	onInstall,
	onRetry,
}: {
	data: UpdateStatus;
	view: Channel;
	busy: string | null;
	restarting: boolean;
	reloading: boolean;
	onInstall: () => void;
	onRetry: () => void;
}) {
	const { install, check, current } = data;
	const active =
		install.state === "requested" || install.state === "running" || restarting;

	if (reloading)
		return (
			<HeroShell tone="good">
				<BigMark tone="good" />
				<div>
					<HeroTitle>Updated</HeroTitle>
					<HeroSub>
						Now on {data.current?.title || short(data.current?.commit)}. Loading
						the new version…
					</HeroSub>
				</div>
			</HeroShell>
		);

	if (active) return <Installing data={data} restarting={restarting} />;

	if (install.state === "failed" || install.state === "expired")
		return (
			<HeroShell tone="bad">
				<BigMark tone="bad" />
				<div style={{ flex: 1, minWidth: 0 }}>
					<HeroTitle>
						{install.action === "rollback"
							? "Going back didn't finish"
							: "The update didn't finish"}
					</HeroTitle>
					<HeroSub>
						{install.error ?? "Something stopped it part-way."} The version that
						was running kept running, so nothing is lost.
					</HeroSub>
					<div style={{ display: "flex", gap: 10, marginTop: 14 }}>
						<button
							type="button"
							className="q-btn"
							style={primaryBtn}
							disabled={!!busy || !install.ready}
							onClick={onRetry}
						>
							Try again
						</button>
					</div>
					{install.log.length > 0 && <Log lines={install.log} />}
				</div>
			</HeroShell>
		);

	if (!current || !install.ready)
		return (
			<HeroShell>
				<BigMark tone="quiet" />
				<div>
					<HeroTitle>Updates are installed from the server</HeroTitle>
					<HeroSub>
						{install.why ??
							"This copy of Quill can't update itself from the browser."}{" "}
						On the server, run <code style={codeStyle}>quill-update</code>
						{current ? "" : " after installing with install.sh"}.
					</HeroSub>
				</div>
			</HeroShell>
		);

	if (view === "stable" && check && !check.latest && check.move === "none")
		return (
			<HeroShell>
				<BigMark tone="quiet" />
				<div>
					<HeroTitle>No stable releases yet</HeroTitle>
					<HeroSub>
						Stable only gets tagged releases, and none are published yet. Main
						has every change in the meantime.
					</HeroSub>
				</div>
			</HeroShell>
		);

	if (check?.error && !check.latest)
		return (
			<HeroShell>
				<BigMark tone="quiet" />
				<div>
					<HeroTitle>Couldn't check for updates</HeroTitle>
					<HeroSub>{check.error}</HeroSub>
				</div>
			</HeroShell>
		);

	const just =
		install.state === "done" && install.finished_at
			? install.action === "rollback"
				? "Went back to the previous version"
				: "Updated"
			: null;

	if (!check || check.move === "none" || check.move === "")
		return (
			<HeroShell tone="good">
				<BigMark tone="good" />
				<div style={{ flex: 1, minWidth: 0 }}>
					<HeroTitle>{just ?? "Quill is up to date"}</HeroTitle>
					<HeroSub>
						Running {current.title ? <b style={bold}>{current.title}</b> : null}
						{current.title ? ", " : ""}
						the newest on the {view} channel.
						{just && install.finished_at
							? ` Finished ${ago(install.finished_at)}.`
							: ""}
					</HeroSub>
				</div>
				<VersionPath current={current} latest={null} count={0} />
			</HeroShell>
		);

	const n = check.ahead;
	const older = check.move === "older";
	return (
		<HeroShell tone="accent">
			<div style={{ flex: 1, minWidth: 260 }}>
				<span
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 7,
						fontSize: 12.5,
						fontWeight: 600,
						letterSpacing: ".04em",
						textTransform: "uppercase",
						color: C.accent,
					}}
				>
					<span
						className="q-pulse"
						style={{
							width: 8,
							height: 8,
							borderRadius: "50%",
							background: C.accent,
						}}
					/>
					{older ? "Different version" : "Update ready"}
				</span>
				<HeroTitle>
					{older
						? `The ${view} channel is behind this server`
						: n === 1
							? "1 new change"
							: `${n} new changes`}
				</HeroTitle>
				<HeroSub>
					{older
						? `Installing goes back to ${check.latest?.title || versionName(check.latest)}.`
						: check.tag
							? `Release ${check.tag} is ready to install.`
							: `Newest: ${check.latest?.title ?? short(check.latest?.commit)}.`}{" "}
					Quill keeps working while it builds, then restarts for a few seconds.
				</HeroSub>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						marginTop: 16,
						flexWrap: "wrap",
					}}
				>
					<button
						type="button"
						className="q-btn"
						style={primaryBtn}
						disabled={!!busy}
						onClick={onInstall}
					>
						{busy === "install" ? (
							<span className="q-spin" style={{ display: "inline-flex" }}>
								{Icon.retry({ size: 16, color: "var(--q-c-ffffff)" })}
							</span>
						) : (
							Icon.down({ size: 16, color: "var(--q-c-ffffff)" })
						)}
						{older ? "Switch version" : "Install update"}
					</button>
					<span style={{ fontSize: 13, color: C.quiet }}>
						Takes about 5 to 15 minutes · a database copy is saved first
					</span>
				</div>
			</div>
			<VersionPath current={current} latest={check.latest} count={n} />
		</HeroShell>
	);
}

const bold: CSSProperties = { color: C.ink, fontWeight: 600 };
const codeStyle: CSSProperties = {
	fontFamily: C.mono,
	fontSize: 13,
	background: C.wash,
	borderRadius: 6,
	padding: "1px 6px",
	color: C.ink,
};

function HeroShell({
	tone,
	children,
}: {
	tone?: "good" | "bad" | "accent";
	children: ReactNode;
}) {
	const wash =
		tone === "good"
			? "linear-gradient(135deg, var(--q-c-f1f8f3) 0%, var(--q-c-ffffff) 60%)"
			: tone === "bad"
				? "linear-gradient(135deg, var(--q-c-fdf3f1) 0%, var(--q-c-ffffff) 60%)"
				: tone === "accent"
					? "linear-gradient(135deg, var(--q-c-fdf1ec) 0%, var(--q-c-ffffff) 55%)"
					: "var(--q-c-ffffff)";
	return (
		<section
			className="q-rise q-card-pad"
			style={{
				...card,
				background: wash,
				padding: "26px 28px",
				display: "flex",
				alignItems: "center",
				gap: 24,
				flexWrap: "wrap",
				position: "relative",
				overflow: "hidden",
			}}
		>
			{children}
		</section>
	);
}

function HeroTitle({ children }: { children: ReactNode }) {
	return (
		<h2
			style={{
				margin: "6px 0 0",
				fontFamily: C.serif,
				fontWeight: 400,
				fontSize: 34,
				lineHeight: 1.08,
				color: C.ink,
			}}
		>
			{children}
		</h2>
	);
}

function HeroSub({ children }: { children: ReactNode }) {
	return (
		<p
			style={{
				margin: "8px 0 0",
				fontSize: 15,
				lineHeight: 1.5,
				color: C.ink3,
				maxWidth: 560,
			}}
		>
			{children}
		</p>
	);
}

function BigMark({ tone }: { tone: "good" | "bad" | "quiet" }) {
	const bg =
		tone === "good" ? C.good : tone === "bad" ? "var(--q-c-b42318)" : C.wash;
	return (
		<span
			className="q-pop-check"
			style={{
				width: 64,
				height: 64,
				flex: "none",
				borderRadius: "50%",
				background: bg,
				display: "grid",
				placeItems: "center",
				boxShadow:
					tone === "good"
						? "0 0 0 8px rgba(28,122,69,.10)"
						: tone === "bad"
							? "0 0 0 8px rgba(180,35,24,.08)"
							: "none",
			}}
			aria-hidden="true"
		>
			{tone === "good" ? (
				Icon.check({ size: 30, color: "var(--q-c-ffffff)", width: 2.6 })
			) : tone === "bad" ? (
				<span
					style={{ color: "var(--q-c-ffffff)", fontSize: 32, fontWeight: 600 }}
				>
					!
				</span>
			) : (
				Icon.down({ size: 26, color: C.quiet })
			)}
		</span>
	);
}

/** Two version tags joined by a track with a dot per change. */
function VersionPath({
	current,
	latest,
	count,
}: {
	current: Version;
	latest: Version | null;
	count: number;
}) {
	const dots = Math.min(count, 10);
	return (
		<div
			aria-hidden="true"
			className="q-vpath"
			style={{
				display: "flex",
				alignItems: "center",
				gap: 0,
				minWidth: latest ? 340 : 160,
				flex: latest ? "1 1 340px" : "none",
				maxWidth: 460,
			}}
		>
			<VersionTag v={current} label="Running" />
			{latest && (
				<>
					<div
						style={{
							flex: 1,
							position: "relative",
							height: 30,
							display: "flex",
							alignItems: "center",
							margin: "0 -2px",
						}}
					>
						<div
							className="q-flow"
							style={{
								position: "absolute",
								left: 0,
								right: 0,
								height: 3,
								borderRadius: 3,
								opacity: 0.85,
							}}
						/>
						<div
							style={{
								position: "relative",
								display: "flex",
								justifyContent: "space-evenly",
								width: "100%",
							}}
						>
							{Array.from({ length: dots }, (_, i) => (
								<span
									// biome-ignore lint/suspicious/noArrayIndexKey: decorative dots
									key={i}
									className="q-scale-in"
									style={{
										width: 9,
										height: 9,
										borderRadius: "50%",
										background: "var(--q-c-ffffff)",
										border: `2px solid ${C.accent}`,
										animationDelay: `${120 + i * 50}ms`,
									}}
								/>
							))}
						</div>
						{count > 10 && (
							<span
								style={{
									position: "absolute",
									top: -16,
									right: 8,
									fontSize: 11.5,
									fontWeight: 600,
									color: C.accent,
								}}
							>
								+{count - 10}
							</span>
						)}
					</div>
					<VersionTag v={latest} label="New" accent />
				</>
			)}
		</div>
	);
}

function VersionTag({
	v,
	label,
	accent,
}: {
	v: Version;
	label: string;
	accent?: boolean;
}) {
	return (
		<div
			style={{
				flex: "none",
				border: `1px solid ${accent ? C.accent : C.line2}`,
				background: accent ? C.accent : "var(--q-c-ffffff)",
				color: accent ? "var(--q-c-ffffff)" : C.ink,
				borderRadius: 14,
				padding: "8px 12px",
				display: "flex",
				flexDirection: "column",
				gap: 1,
				minWidth: 92,
				boxShadow: accent
					? "0 6px 18px rgba(226,85,45,.25)"
					: "0 1px 2px rgba(0,0,0,.04)",
			}}
		>
			<span
				style={{
					fontSize: 11,
					fontWeight: 600,
					letterSpacing: ".05em",
					textTransform: "uppercase",
					opacity: accent ? 0.85 : 0.55,
				}}
			>
				{label}
			</span>
			<span style={{ fontFamily: C.mono, fontSize: 15, fontWeight: 600 }}>
				{versionName(v)}
			</span>
			{v.date && (
				<span style={{ fontSize: 11.5, opacity: accent ? 0.85 : 0.6 }}>
					{ago(v.date)}
				</span>
			)}
		</div>
	);
}

// ---------- installing: the pipeline ----------

function Installing({
	data,
	restarting,
}: {
	data: UpdateStatus;
	restarting: boolean;
}) {
	const { install } = data;
	const [now, setNow] = useState(Date.now() / 1000);
	const [showLog, setShowLog] = useState(false);
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now() / 1000), 1000);
		return () => clearInterval(t);
	}, []);

	const stage = restarting
		? "restart"
		: install.stage === "tools"
			? "build"
			: install.stage;
	const order = STEPS.map((s) => s.id as string);
	const at =
		install.state === "requested"
			? -1
			: stage === "done"
				? STEPS.length
				: Math.max(0, order.indexOf(stage ?? "fetch"));
	const started = install.started_at ?? install.requested_at ?? now;
	const rollback = install.action === "rollback";
	const toolsNote =
		install.stage === "tools"
			? "Installing build tools (first time only)"
			: null;

	return (
		<section
			className="q-rise q-card-pad"
			aria-live="polite"
			style={{
				...card,
				padding: "26px 28px 22px",
				background:
					"radial-gradient(120% 140% at 0% 0%, var(--q-c-fdf1ec) 0%, var(--q-c-ffffff) 55%)",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "flex-start",
					justifyContent: "space-between",
					gap: 16,
					flexWrap: "wrap",
				}}
			>
				<div>
					<span
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 7,
							fontSize: 12.5,
							fontWeight: 600,
							letterSpacing: ".04em",
							textTransform: "uppercase",
							color: C.accent,
						}}
					>
						<span
							className="q-pulse"
							style={{
								width: 8,
								height: 8,
								borderRadius: "50%",
								background: C.accent,
							}}
						/>
						{rollback ? "Going back" : "Updating"}
					</span>
					<HeroTitle>
						{install.state === "requested"
							? "Starting the updater…"
							: restarting
								? "Restarting Quill…"
								: rollback
									? "Switching to the previous version"
									: "Installing the update"}
					</HeroTitle>
					<HeroSub>
						{restarting
							? "Quill is offline for a few seconds. This page comes back by itself."
							: "Everyone can keep chatting while it builds. You can leave this page; it carries on."}
					</HeroSub>
				</div>
				<div style={{ textAlign: "right" }}>
					<div
						style={{
							fontFamily: C.mono,
							fontSize: 30,
							fontWeight: 500,
							color: C.ink,
							fontVariantNumeric: "tabular-nums",
						}}
					>
						{clock(now - started)}
					</div>
					<div style={{ fontSize: 12.5, color: C.quiet }}>elapsed</div>
				</div>
			</div>

			<ol
				style={{
					listStyle: "none",
					margin: "26px 0 6px",
					padding: 0,
					display: "grid",
					gridTemplateColumns: `repeat(${STEPS.length}, 1fr)`,
					position: "relative",
				}}
			>
				{/* the rail behind the steps */}
				<div
					aria-hidden="true"
					style={{
						position: "absolute",
						top: 19,
						left: `${50 / STEPS.length}%`,
						right: `${50 / STEPS.length}%`,
						height: 3,
						borderRadius: 3,
						background: C.line,
					}}
				>
					<div
						className="q-fill"
						style={{
							height: "100%",
							borderRadius: 3,
							background: C.ink,
							width: `${(Math.max(0, Math.min(at, STEPS.length - 1)) / (STEPS.length - 1)) * 100}%`,
						}}
					/>
				</div>
				{STEPS.map((s, i) => {
					const done = i < at;
					const now_ = i === at;
					return (
						<li
							key={s.id}
							style={{
								display: "flex",
								flexDirection: "column",
								alignItems: "center",
								gap: 8,
								position: "relative",
								textAlign: "center",
							}}
						>
							<span
								className={now_ ? "q-pulse" : undefined}
								style={{
									width: 40,
									height: 40,
									borderRadius: "50%",
									display: "grid",
									placeItems: "center",
									background: done
										? C.ink
										: now_
											? C.accent
											: "var(--q-c-ffffff)",
									border: `2px solid ${done ? C.ink : now_ ? C.accent : C.line2}`,
									color: done || now_ ? "var(--q-c-ffffff)" : C.faint,
									transition: "background .3s, border-color .3s",
									fontWeight: 600,
									fontSize: 15,
								}}
							>
								{done ? (
									Icon.check({
										size: 18,
										color: "var(--q-c-ffffff)",
										width: 2.6,
									})
								) : now_ ? (
									<span className="q-spin" style={{ display: "inline-flex" }}>
										{Icon.retry({ size: 17, color: "var(--q-c-ffffff)" })}
									</span>
								) : (
									i + 1
								)}
							</span>
							<span
								style={{
									fontSize: 14,
									fontWeight: 600,
									color: done || now_ ? C.ink : C.quiet,
								}}
							>
								{s.name}
							</span>
							<span
								className="q-hide-phone"
								style={{ fontSize: 12, color: C.quiet, maxWidth: 150 }}
							>
								{now_ && s.id === "build" && toolsNote ? toolsNote : s.hint}
							</span>
						</li>
					);
				})}
			</ol>
			{STEPS[at] && (
				<p
					className="q-show-phone"
					style={{
						margin: "12px 0 0",
						fontSize: 13.5,
						color: C.quiet,
						textAlign: "center",
					}}
				>
					<b style={{ color: C.ink, fontWeight: 600 }}>{STEPS[at].name}:</b>{" "}
					{STEPS[at].id === "build" && toolsNote ? toolsNote : STEPS[at].hint}
				</p>
			)}

			<div style={{ marginTop: 14 }}>
				<button
					type="button"
					onClick={() => setShowLog((v) => !v)}
					aria-expanded={showLog}
					style={{
						border: 0,
						background: "none",
						padding: "4px 0",
						fontSize: 13.5,
						fontWeight: 600,
						color: C.ink3,
						cursor: "pointer",
						display: "inline-flex",
						alignItems: "center",
						gap: 6,
					}}
				>
					<span
						style={{
							display: "inline-block",
							transition: "transform .25s",
							transform: showLog ? "rotate(90deg)" : "none",
						}}
					>
						›
					</span>
					{showLog ? "Hide details" : "Show details"}
				</button>
				<div className="q-collapse" data-open={showLog} aria-hidden={!showLog}>
					<div>
						<Log lines={install.log} />
					</div>
				</div>
			</div>
		</section>
	);
}

function Log({ lines }: { lines: string[] }) {
	const ref = useRef<HTMLPreElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll on new lines
	useEffect(() => {
		ref.current?.scrollTo({ top: ref.current.scrollHeight });
	}, [lines.length]);
	return (
		<pre
			ref={ref}
			className="q-log q-fixed"
			style={{
				margin: "10px 0 0",
				background: C.rail,
				color: "var(--q-c-d9dae0)",
				borderRadius: 12,
				padding: "12px 14px",
				fontFamily: C.mono,
				fontSize: 12.5,
				lineHeight: 1.6,
				maxHeight: 240,
				overflow: "auto",
				whiteSpace: "pre-wrap",
				wordBreak: "break-word",
			}}
		>
			{lines.length === 0
				? "Waiting for output…"
				: lines.map((l, i) => (
						<span
							// biome-ignore lint/suspicious/noArrayIndexKey: log lines repeat
							key={i}
							style={{
								display: "block",
								color: l.startsWith("==>")
									? "var(--q-c-ffffff)"
									: l.startsWith("xx")
										? "var(--q-c-ff8a7a)"
										: l.startsWith("!!")
											? "var(--q-c-f5c46b)"
											: undefined,
								fontWeight: l.startsWith("==>") ? 600 : 400,
							}}
						>
							{l}
						</span>
					))}
		</pre>
	);
}

// ---------- what's new ----------

function WhatsNew({ data }: { data: UpdateStatus }) {
	const check = data.check;
	const changes = check?.changes ?? [];
	const groups: [string, Change[]][] = [];
	for (const c of changes) {
		const day = dayLabel(c.date);
		const g = groups.find((x) => x[0] === day);
		if (g) g[1].push(c);
		else groups.push([day, [c]]);
	}
	return (
		<section style={{ ...card, padding: "20px 22px 10px" }}>
			<div
				style={{
					display: "flex",
					alignItems: "baseline",
					justifyContent: "space-between",
					gap: 12,
				}}
			>
				<h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>What's new</h3>
				{changes.length > 0 && (
					<span style={{ fontSize: 13, color: C.quiet }}>
						{changes.length} change{changes.length === 1 ? "" : "s"} since your
						version
					</span>
				)}
			</div>
			{changes.length === 0 ? (
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 14,
						padding: "26px 0 22px",
						color: C.quiet,
						fontSize: 14.5,
					}}
				>
					<span
						style={{
							width: 40,
							height: 40,
							borderRadius: 12,
							background: C.wash,
							display: "grid",
							placeItems: "center",
							flex: "none",
						}}
					>
						{Icon.check({ size: 18, color: C.quiet })}
					</span>
					{check?.error
						? check.error
						: data.current
							? "Nothing new yet. New changes show up here as soon as they're published."
							: "Install Quill with install.sh to see what's new here."}
				</div>
			) : (
				<div style={{ marginTop: 6 }}>
					{groups.map(([day, list]) => (
						<div key={day}>
							<div
								style={{
									fontSize: 12,
									fontWeight: 600,
									letterSpacing: ".05em",
									textTransform: "uppercase",
									color: C.faint,
									margin: "16px 0 6px 30px",
								}}
							>
								{day}
							</div>
							<ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
								{list.map((c, i) => (
									<ChangeRow
										key={c.sha}
										c={c}
										last={i === list.length - 1}
										index={i}
									/>
								))}
							</ol>
						</div>
					))}
				</div>
			)}
		</section>
	);
}

function ChangeRow({
	c,
	last,
	index,
}: {
	c: Change;
	last: boolean;
	index: number;
}) {
	const [open, setOpen] = useState(false);
	const points = bullets(c.body);
	return (
		<li
			className="q-rise"
			style={{
				display: "grid",
				gridTemplateColumns: "20px 1fr",
				columnGap: 10,
				animationDelay: `${Math.min(index, 8) * 40}ms`,
			}}
		>
			<div
				aria-hidden="true"
				style={{
					display: "flex",
					flexDirection: "column",
					alignItems: "center",
				}}
			>
				<span
					style={{
						width: 11,
						height: 11,
						borderRadius: "50%",
						background: "var(--q-c-ffffff)",
						border: `2.5px solid ${C.accent}`,
						marginTop: 6,
						flex: "none",
					}}
				/>
				{!last && (
					<span
						style={{ flex: 1, width: 2, background: C.line, marginTop: 3 }}
					/>
				)}
			</div>
			<div style={{ paddingBottom: 14, minWidth: 0 }}>
				<button
					type="button"
					onClick={() => points.length && setOpen((o) => !o)}
					aria-expanded={points.length ? open : undefined}
					style={{
						border: 0,
						background: "none",
						padding: 0,
						textAlign: "left",
						cursor: points.length ? "pointer" : "default",
						font: "inherit",
						color: C.ink,
						width: "100%",
					}}
				>
					<div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.4 }}>
						{c.title}
					</div>
					<div
						style={{
							display: "flex",
							gap: 10,
							fontSize: 12.5,
							color: C.quiet,
							marginTop: 2,
						}}
					>
						<span style={{ fontFamily: C.mono }}>{short(c.sha)}</span>
						<span>{ago(c.date)}</span>
						{points.length > 0 && (
							<span style={{ color: C.ink3, fontWeight: 600 }}>
								{open ? "Hide details" : `${points.length} details`}
							</span>
						)}
					</div>
				</button>
				{points.length > 0 && (
					<div className="q-collapse" data-open={open} aria-hidden={!open}>
						<div>
							<ul
								style={{
									margin: "8px 0 2px",
									paddingLeft: 18,
									fontSize: 14,
									lineHeight: 1.55,
									color: C.ink3,
									display: "flex",
									flexDirection: "column",
									gap: 4,
								}}
							>
								{points.map((p, i) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: static text
									<li key={i}>
										<Inline text={p} />
									</li>
								))}
							</ul>
						</div>
					</div>
				)}
			</div>
		</li>
	);
}

/** Commit notes use `code`; show it in the mono face. */
function Inline({ text }: { text: string }) {
	const parts = text.split("`");
	return (
		<>
			{parts.map((part, i) =>
				i % 2 === 1 ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: static text
					<code key={i} style={{ ...codeStyle, fontSize: 12.5 }}>
						{part}
					</code>
				) : (
					part
				),
			)}
		</>
	);
}

// ---------- side cards ----------

function ThisServer({
	data,
	disabled,
	onRollback,
}: {
	data: UpdateStatus;
	disabled: boolean;
	onRollback: () => void;
}) {
	const { current, previous } = data;
	return (
		<section style={{ ...card, padding: "18px 20px" }}>
			<h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>This server</h3>
			<Row label="Running">
				{current ? (
					<>
						<div style={{ fontWeight: 600, fontSize: 14.5 }}>
							{current.title || "Built before version notes"}
						</div>
						<div style={{ fontSize: 12.5, color: C.quiet }}>
							<span style={{ fontFamily: C.mono }}>{versionName(current)}</span>
							{current.date ? ` · ${ago(current.date)}` : ""}
						</div>
					</>
				) : (
					<span style={{ fontSize: 14, color: C.quiet }}>
						A development build
					</span>
				)}
			</Row>
			<Row label="Previous">
				{previous ? (
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 10,
						}}
					>
						<div style={{ minWidth: 0 }}>
							<div
								style={{
									fontWeight: 600,
									fontSize: 14.5,
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
								}}
							>
								{previous.title || "Earlier version"}
							</div>
							<div style={{ fontSize: 12.5, color: C.quiet }}>
								<span style={{ fontFamily: C.mono }}>
									{versionName(previous)}
								</span>
							</div>
						</div>
						<button
							type="button"
							className="q-btn"
							disabled={disabled || !data.install.ready}
							onClick={onRollback}
							style={{ ...ghostBtn, flex: "none" }}
						>
							Go back
						</button>
					</div>
				) : (
					<span style={{ fontSize: 14, color: C.quiet }}>
						None yet. After an update you can go back with one click.
					</span>
				)}
			</Row>
			<Row label="Code" last>
				<a
					href={`https://github.com/${data.repo}`}
					target="_blank"
					rel="noreferrer"
					style={{ fontSize: 14, color: C.ink, fontWeight: 600 }}
				>
					{data.repo}
				</a>
			</Row>
		</section>
	);
}

function Row({
	label,
	children,
	last,
}: {
	label: string;
	children: ReactNode;
	last?: boolean;
}) {
	return (
		<div
			style={{
				padding: "12px 0",
				borderBottom: last ? 0 : `1px solid ${C.line3}`,
			}}
		>
			<div
				style={{
					fontSize: 12,
					fontWeight: 600,
					letterSpacing: ".05em",
					textTransform: "uppercase",
					color: C.faint,
					marginBottom: 4,
				}}
			>
				{label}
			</div>
			{children}
		</div>
	);
}

function ChannelCard({
	view,
	saved,
	disabled,
	onPick,
	auto,
	onAuto,
}: {
	view: Channel;
	saved: Channel;
	disabled: boolean;
	onPick: (c: Channel) => void;
	auto: boolean;
	onAuto: (on: boolean) => void;
}) {
	return (
		<section style={{ ...card, padding: "18px 20px" }}>
			<h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Channel</h3>
			<div
				role="radiogroup"
				aria-label="Update channel"
				style={{
					display: "grid",
					gridTemplateColumns: "1fr 1fr",
					gap: 4,
					background: C.wash,
					borderRadius: 12,
					padding: 4,
					marginTop: 12,
				}}
			>
				{CHANNELS.map((c) => {
					const on = view === c.id;
					return (
						// biome-ignore lint/a11y/useSemanticElements: styled segmented control
						<button
							key={c.id}
							type="button"
							role="radio"
							aria-checked={on}
							disabled={disabled}
							onClick={() => onPick(c.id)}
							style={{
								border: 0,
								borderRadius: 9,
								minHeight: 36,
								fontSize: 14,
								fontWeight: 600,
								background: on ? "var(--q-c-ffffff)" : "transparent",
								color: on ? C.ink : C.quiet,
								boxShadow: on ? "0 1px 3px rgba(0,0,0,.08)" : "none",
								transition: "background .2s, color .2s, box-shadow .2s",
								cursor: disabled ? "default" : "pointer",
							}}
						>
							{c.name}
						</button>
					);
				})}
			</div>
			<p
				style={{
					margin: "10px 0 0",
					fontSize: 13.5,
					color: C.quiet,
					lineHeight: 1.5,
				}}
			>
				{CHANNELS.find((c) => c.id === view)?.help}
				{view !== saved
					? ` This server follows ${saved} now; installing switches it to ${view}.`
					: ""}
			</p>
			<label
				htmlFor="auto-check"
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 12,
					marginTop: 14,
					paddingTop: 14,
					borderTop: `1px solid ${C.line3}`,
					fontSize: 14,
					cursor: "pointer",
				}}
			>
				<span>
					<span style={{ fontWeight: 600, display: "block" }}>
						Check automatically
					</span>
					<span style={{ fontSize: 12.5, color: C.quiet }}>
						Asks GitHub every 6 hours. Never installs on its own.
					</span>
				</span>
				<Switch id="auto-check" on={auto} onChange={onAuto} />
			</label>
		</section>
	);
}

function Switch({
	id,
	on,
	onChange,
}: {
	id: string;
	on: boolean;
	onChange: (on: boolean) => void;
}) {
	return (
		<span style={{ position: "relative", flex: "none" }}>
			<input
				id={id}
				type="checkbox"
				role="switch"
				aria-checked={on}
				checked={on}
				onChange={(e) => onChange(e.target.checked)}
				style={{
					position: "absolute",
					inset: 0,
					opacity: 0,
					margin: 0,
					cursor: "pointer",
				}}
			/>
			<span
				aria-hidden="true"
				style={{
					display: "block",
					width: 42,
					height: 24,
					borderRadius: 999,
					background: on ? C.good : C.line2,
					transition: "background .2s",
					position: "relative",
				}}
			>
				<span
					style={{
						position: "absolute",
						top: 3,
						left: on ? 21 : 3,
						width: 18,
						height: 18,
						borderRadius: "50%",
						background: "#ffffff", // theme: keep (white knob in both themes)
						boxShadow: "0 1px 3px rgba(0,0,0,.2)",
						transition: "left .25s var(--q-spring, ease)",
					}}
				/>
			</span>
		</span>
	);
}

// ---------- history ----------

function History({ data }: { data: UpdateStatus }) {
	if (data.history.length === 0) return null;
	return (
		<section style={{ ...card, padding: "18px 22px 8px" }}>
			<h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
				Recent updates
			</h3>
			<ol style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
				{data.history.map((h, i) => (
					<li
						// biome-ignore lint/suspicious/noArrayIndexKey: history rows can repeat
						key={i}
						style={{
							display: "flex",
							alignItems: "flex-start",
							gap: 14,
							padding: "12px 0",
							borderTop: i ? `1px solid ${C.line3}` : 0,
						}}
					>
						<span
							style={{
								width: 30,
								height: 30,
								borderRadius: "50%",
								flex: "none",
								display: "grid",
								placeItems: "center",
								background: h.ok ? "var(--q-c-eef7f1)" : "var(--q-c-fdf3f1)",
							}}
						>
							{h.ok ? (
								Icon.check({ size: 15, color: C.good, width: 2.6 })
							) : (
								<span style={{ color: "var(--q-c-b42318)", fontWeight: 700 }}>
									!
								</span>
							)}
						</span>
						<div style={{ flex: 1, minWidth: 0 }}>
							<div style={{ fontSize: 14.5, fontWeight: 600 }}>
								{h.action === "rollback"
									? h.ok
										? "Went back to the previous version"
										: "Going back failed"
									: h.ok
										? h.from === h.to
											? "Checked: already up to date"
											: h.to_title || "Updated"
										: "Update failed"}
							</div>
							<div style={{ fontSize: 12.5, color: C.quiet }}>
								<span style={{ fontFamily: C.mono }}>
									{short(h.from)}
									{h.to && h.to !== h.from ? ` → ${short(h.to)}` : ""}
								</span>
								{h.by ? ` · by ${h.by}` : ""}
								<span className="q-show-phone">
									{" · "}
									{ago(h.finished_at)}
									{h.started_at && h.finished_at
										? ` · took ${clock(h.finished_at - h.started_at)}`
										: ""}
								</span>
							</div>
							{h.error && (
								<div
									style={{
										marginTop: 6,
										fontSize: 12.5,
										color: "var(--q-c-b42318)",
										fontFamily: C.mono,
										wordBreak: "break-word",
									}}
								>
									{h.error}
								</div>
							)}
						</div>
						<span
							className="q-hide-phone"
							style={{ fontSize: 13, color: C.quiet, flex: "none" }}
						>
							{ago(h.finished_at)}
							{h.started_at && h.finished_at
								? ` · ${clock(h.finished_at - h.started_at)}`
								: ""}
						</span>
					</li>
				))}
			</ol>
		</section>
	);
}

// ---------- bits ----------

function Notice({
	tone,
	children,
}: {
	tone: "bad" | "good";
	children: ReactNode;
}) {
	return (
		<div
			role={tone === "bad" ? "alert" : undefined}
			className="q-rise"
			style={{
				borderRadius: 12,
				padding: "12px 16px",
				fontSize: 14,
				background: tone === "bad" ? "var(--q-c-fdf3f1)" : "var(--q-c-eef7f1)",
				color: tone === "bad" ? "var(--q-c-912018)" : C.good,
			}}
		>
			{children}
		</div>
	);
}

function Skeleton() {
	return (
		<div
			aria-hidden="true"
			style={{
				...card,
				height: 170,
				background:
					"linear-gradient(90deg, var(--q-c-f6f6f3) 0%, var(--q-c-fbfbfa) 50%, var(--q-c-f6f6f3) 100%)",
			}}
		/>
	);
}
