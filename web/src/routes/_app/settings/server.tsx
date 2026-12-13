import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import qrcode from "qrcode-generator";
import { useMemo, useState } from "react";
import { Toggle } from "#/components/Connectors";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import {
	ACTION,
	ago,
	type BackupPlan,
	downloadUrl,
	type ServerView,
	serverApi,
	size,
} from "#/lib/server";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/server")({
	component: ServerPage,
});

const card = {
	border: `1px solid ${C.line}`,
	borderRadius: 16,
	padding: "18px 20px",
	boxSizing: "border-box",
	minWidth: 0,
} as const;

const h2 = { margin: 0, fontSize: 16, fontWeight: 650 } as const;
const quiet = {
	margin: 0,
	fontSize: 13.5,
	color: C.quiet,
	lineHeight: 1.5,
} as const;
const GOOD = { bg: "var(--q-c-eef7f1)", ink: "var(--q-c-1f7a45)" };
const WARN = { bg: "var(--q-c-fdf4e7)", ink: "var(--q-c-7a4a12)" };

function ServerPage() {
	const q = useQuery({
		queryKey: ["server"],
		queryFn: serverApi.view,
		refetchInterval: (query) => (query.state.data?.running ? 2000 : 30_000),
	});
	const s = q.data;
	return (
		<main
			className="q-pad"
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				flexDirection: "column",
				padding: "26px 40px 40px",
				boxSizing: "border-box",
				gap: 16,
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
					Home server
				</h1>
				<p style={{ margin: "4px 0 0", fontSize: 14, color: C.quiet }}>
					Where Quill lives, how the family reaches it, and keeping everyone's
					things safe. Admins only.
				</p>
			</div>
			{q.isError && (
				<p role="alert" style={{ ...quiet, color: "var(--q-c-b42318)" }}>
					Couldn't load the server details.
				</p>
			)}
			{s && (
				<>
					<AddressCard s={s} />
					<div
						className="q-perf-grid"
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
							gap: 14,
						}}
					>
						<Tile
							title="Secure address (HTTPS)"
							good={s.https}
							state={s.https ? "On" : "Off"}
							text={
								s.https
									? "Your proxy serves Quill over HTTPS, so the microphone and Home Screen app work on iPads."
									: "Opened without HTTPS. iPads only allow the microphone on a secure address, so serve Quill through your nginx with a certificate."
							}
						/>
						<Tile
							title="Signed-in cookies"
							good={!s.https || s.cookie_secure}
							state={s.cookie_secure ? "Secure only" : "Any connection"}
							text={
								s.https && !s.cookie_secure
									? "You're on HTTPS: set QUILL_COOKIE_SECURE=true in /etc/quill/quill.env and restart Quill, so sign-ins never travel unencrypted."
									: s.cookie_secure
										? "Sign-ins are only sent over HTTPS."
										: "Fine on the home network. Turn on secure cookies once Quill is on HTTPS."
							}
						/>
						<Tile
							title="Away from home"
							good
							state="Through NetBird"
							text="Quill opens no ports to the internet. On your NetBird network, phones reach it at the same address while you're out."
						/>
					</div>
					<div
						className="q-perf-grid"
						style={{
							display: "grid",
							gridTemplateColumns: "minmax(0, 1.25fr) minmax(0, 1fr)",
							gap: 14,
							alignItems: "start",
						}}
					>
						<BackupCard s={s} />
						<StorageCard s={s} />
					</div>
					<MoveCard s={s} />
					<div
						className="q-perf-grid"
						style={{
							display: "grid",
							gridTemplateColumns: "minmax(0, 1.25fr) minmax(0, 1fr)",
							gap: 14,
							alignItems: "start",
						}}
					>
						<ActivityCard />
						<AboutCard s={s} />
					</div>
				</>
			)}
		</main>
	);
}

function AddressCard({ s }: { s: ServerView }) {
	const qc = useQueryClient();
	const url = s.public_url || s.seen_url;
	const [qr, setQr] = useState(false);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(s.public_url ?? s.seen_url);
	const [copied, setCopied] = useState(false);
	const [error, setError] = useState<string | null>(null);
	async function save() {
		setError(null);
		try {
			await serverApi.setAddress(draft);
			setEditing(false);
			await qc.invalidateQueries({ queryKey: ["server"] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't save that.");
		}
	}
	return (
		<section
			className="q-fixed"
			style={{
				...card,
				background: C.ink,
				color: "var(--q-c-ffffff)",
				border: 0,
				display: "flex",
				gap: 22,
				alignItems: "center",
				flexWrap: "wrap",
				padding: "22px 24px",
			}}
		>
			<div style={{ flex: "1 1 320px", minWidth: 0 }}>
				<p style={{ margin: 0, fontSize: 13.5, opacity: 0.7 }}>
					Open Quill on any home device at
				</p>
				{editing ? (
					<form
						onSubmit={(e) => {
							e.preventDefault();
							void save();
						}}
						style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}
					>
						<input
							value={draft}
							onChange={(e) => setDraft(e.target.value)}
							aria-label="Quill's address"
							placeholder="https://quill.home"
							style={{
								flex: "1 1 240px",
								minWidth: 0,
								minHeight: 42,
								borderRadius: 10,
								border: 0,
								padding: "0 12px",
								font: "inherit",
								fontSize: 16,
							}}
						/>
						<button type="submit" style={{ ...light, border: 0 }}>
							Save
						</button>
						<button
							type="button"
							style={{ ...light, background: "transparent", color: "inherit" }}
							onClick={() => setEditing(false)}
						>
							Cancel
						</button>
					</form>
				) : (
					<div
						style={{
							fontFamily: C.mono,
							fontSize: "clamp(20px, 3.4vw, 30px)",
							margin: "6px 0 2px",
							overflowWrap: "anywhere",
						}}
					>
						{url.replace(/^https?:\/\//, "")}
					</div>
				)}
				{error && (
					<p
						role="alert"
						style={{
							margin: "6px 0 0",
							fontSize: 13.5,
							color: "var(--q-c-ffb4a8)",
						}}
					>
						{error}
					</p>
				)}
				<p style={{ margin: "6px 0 14px", fontSize: 13, opacity: 0.6 }}>
					{s.public_url
						? "The address you set for the family."
						: "The address this page is open on. Set your nginx address so the QR code points there."}
				</p>
				{!editing && (
					<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
						<button
							type="button"
							style={{ ...light, border: 0 }}
							onClick={() => {
								void navigator.clipboard?.writeText(url);
								setCopied(true);
								setTimeout(() => setCopied(false), 1500);
							}}
						>
							{copied ? "Copied" : "Copy"}
						</button>
						<button
							type="button"
							aria-expanded={qr}
							style={{
								...light,
								background: "transparent",
								color: "inherit",
								borderColor: "rgba(255,255,255,.3)",
							}}
							onClick={() => setQr(!qr)}
						>
							{qr ? "Hide QR code" : "Show QR code for iPads"}
						</button>
						<button
							type="button"
							style={{
								...light,
								background: "transparent",
								color: "inherit",
								borderColor: "rgba(255,255,255,.3)",
							}}
							onClick={() => {
								setDraft(s.public_url ?? s.seen_url);
								setEditing(true);
							}}
						>
							Change address
						</button>
					</div>
				)}
			</div>
			{qr && (
				<div
					className="q-rise"
					style={{
						background: "var(--q-c-ffffff)",
						borderRadius: 16,
						padding: 14,
						display: "grid",
						justifyItems: "center",
						gap: 6,
					}}
				>
					<Qr text={url} />
					<span style={{ fontSize: 12.5, color: C.quiet }}>
						Point the iPad's camera here
					</span>
				</div>
			)}
		</section>
	);
}

function Qr({ text }: { text: string }) {
	const { n, d } = useMemo(() => {
		const q = qrcode(0, "M");
		q.addData(text);
		q.make();
		const n = q.getModuleCount();
		let d = "";
		for (let r = 0; r < n; r++)
			for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
		return { n, d };
	}, [text]);
	return (
		<svg
			viewBox={`-2 -2 ${n + 4} ${n + 4}`}
			width={176}
			height={176}
			role="img"
			aria-label={`QR code for ${text}`}
			shapeRendering="crispEdges"
		>
			<path d={d} fill="var(--q-c-1a1a17)" />
		</svg>
	);
}

function Tile({
	title,
	text,
	state,
	good,
}: {
	title: string;
	text: string;
	state: string;
	good: boolean;
}) {
	const t = good ? GOOD : WARN;
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 8 }}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 8,
					flexWrap: "wrap",
				}}
			>
				<h2 style={{ ...h2, flex: 1, minWidth: 120 }}>{title}</h2>
				<span
					style={{
						fontSize: 12.5,
						fontWeight: 600,
						borderRadius: 999,
						padding: "3px 10px",
						background: t.bg,
						color: t.ink,
						whiteSpace: "nowrap",
					}}
				>
					{state}
				</span>
			</div>
			<p style={quiet}>{text}</p>
		</section>
	);
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) =>
	h === 0 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h}am` : `${h - 12}pm`;

function BackupCard({ s }: { s: ServerView }) {
	const qc = useQueryClient();
	const [busy, setBusy] = useState(false);
	const [sure, setSure] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const running = busy || s.running;
	async function run(f: () => Promise<unknown>) {
		setError(null);
		try {
			await f();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Something went wrong.");
		}
		await qc.invalidateQueries({ queryKey: ["server"] });
	}
	const plan = (p: Partial<BackupPlan>) =>
		run(() => serverApi.setPlan({ ...s.plan, ...p }));
	const last = s.last;
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 12 }}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: 1, minWidth: 200 }}>
					<h2 style={h2}>Nightly backup</h2>
					<p style={quiet}>
						{running
							? "Backing up now…"
							: last
								? last.ok
									? `Last one worked ${ago(last.at)} · ${size(last.bytes)}`
									: `Last one failed ${ago(last.at)}: ${last.error}`
								: "No backups yet."}
					</p>
				</div>
				<button
					type="button"
					style={{ ...dark, opacity: running ? 0.6 : 1 }}
					disabled={running}
					onClick={async () => {
						setBusy(true);
						await run(serverApi.backupNow);
						setBusy(false);
					}}
				>
					{running ? "Backing up…" : "Back up now"}
				</button>
			</div>
			{running && <div className="q-indeterminate" aria-hidden="true" />}
			{error && (
				<p role="alert" style={{ ...quiet, color: "var(--q-c-b42318)" }}>
					{error}
				</p>
			)}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					flexWrap: "wrap",
					fontSize: 14,
					background: C.wash,
					borderRadius: 12,
					padding: "10px 12px",
				}}
			>
				<Toggle
					on={s.plan.on}
					onChange={(on) => plan({ on })}
					label="Back up every night"
				/>
				<span>Every night at</span>
				<select
					value={s.plan.hour}
					disabled={!s.plan.on}
					onChange={(e) => plan({ hour: Number(e.target.value) })}
					aria-label="Backup time"
					style={selectStyle}
				>
					{HOURS.map((h) => (
						<option key={h} value={h}>
							{hourLabel(h)}
						</option>
					))}
				</select>
				<span>keep the last</span>
				<select
					value={s.plan.keep}
					onChange={(e) => plan({ keep: Number(e.target.value) })}
					aria-label="How many backups to keep"
					style={selectStyle}
				>
					{[3, 5, 7, 14, 30].map((k) => (
						<option key={k} value={k}>
							{k}
						</option>
					))}
				</select>
			</div>
			{s.backups.length > 0 && (
				<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
					{s.backups.map((b, i) => (
						<li
							key={b.name}
							style={{
								display: "flex",
								alignItems: "center",
								gap: 10,
								padding: "9px 0",
								borderTop: i ? `1px solid ${C.line}` : 0,
								fontSize: 14,
							}}
						>
							<span style={{ flex: 1, minWidth: 0 }}>
								{new Date(b.at * 1000).toLocaleString(undefined, {
									weekday: "short",
									day: "numeric",
									month: "short",
									hour: "numeric",
									minute: "2-digit",
								})}
								<span style={{ color: C.quiet }}> · {size(b.bytes)}</span>
							</span>
							<a className="q-link" href={downloadUrl(b.name)} download>
								Download
							</a>
							{sure === b.name ? (
								<>
									<button
										type="button"
										className="q-link"
										style={{ color: "var(--q-c-b42318)", fontWeight: 600 }}
										onClick={() => {
											setSure(null);
											void run(() => serverApi.remove(b.name));
										}}
									>
										Delete for good
									</button>
									<button
										type="button"
										className="q-link"
										onClick={() => setSure(null)}
									>
										Keep
									</button>
								</>
							) : (
								<button
									type="button"
									className="q-link"
									style={{ color: "var(--q-c-b42318)" }}
									onClick={() => setSure(b.name)}
								>
									Delete
								</button>
							)}
						</li>
					))}
				</ul>
			)}
			<p style={{ ...quiet, fontSize: 12.5 }}>
				Saved in {s.data_dir}/backups on the server. For a copy off the server,
				download one now and then, or point another backup tool at that folder.
			</p>
		</section>
	);
}

const selectStyle = {
	font: "inherit",
	fontSize: 14,
	borderRadius: 8,
	border: `1px solid ${C.line2}`,
	padding: "4px 8px",
	background: "var(--q-c-ffffff)",
	color: C.ink,
} as const;

function StorageCard({ s }: { s: ServerView }) {
	const people = s.people.reduce((a, p) => a + p.bytes, 0);
	const backups = s.backups.reduce((a, b) => a + b.bytes, 0);
	const quill = people + backups + s.db_bytes;
	const [free, total] = s.disk ?? [0, 0];
	const most = Math.max(1, ...s.people.map((p) => p.bytes));
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 12 }}
		>
			<div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
				<h2 style={{ ...h2, flex: 1 }}>Storage</h2>
				{s.disk && (
					<span style={{ fontSize: 14, color: C.quiet }}>
						{size(free)} free
					</span>
				)}
			</div>
			{s.disk && total > 0 && (
				<div>
					<div
						style={{
							display: "flex",
							height: 12,
							borderRadius: 999,
							overflow: "hidden",
							background: C.wash,
						}}
						role="img"
						aria-label={`Quill uses ${size(quill)}, other files ${size(total - free - quill)}, ${size(free)} free of ${size(total)}`}
					>
						<span
							style={{
								width: `${Math.max(1, (quill / total) * 100)}%`,
								background: C.ink,
							}}
						/>
						<span
							style={{
								width: `${Math.max(0, ((total - free - quill) / total) * 100)}%`,
								background: "var(--q-c-c9c9c2)",
							}}
						/>
					</div>
					<div
						style={{
							display: "flex",
							gap: 14,
							marginTop: 6,
							fontSize: 12.5,
							color: C.quiet,
							flexWrap: "wrap",
						}}
					>
						<Legend color={C.ink} label={`Quill ${size(quill)}`} />
						<Legend color="var(--q-c-c9c9c2)" label="Other files" />
						<Legend color={C.wash} label={`Free of ${size(total)}`} />
					</div>
				</div>
			)}
			<ul
				style={{
					listStyle: "none",
					margin: 0,
					padding: 0,
					display: "grid",
					gap: 10,
				}}
			>
				{s.people.map((p) => (
					<li
						key={p.name}
						style={{ display: "flex", alignItems: "center", gap: 10 }}
					>
						<span
							aria-hidden="true"
							style={{
								width: 30,
								height: 30,
								borderRadius: "50%",
								background: p.color,
								color: "var(--q-c-ffffff)",
								display: "grid",
								placeItems: "center",
								fontSize: 13,
								fontWeight: 650,
								flex: "none",
							}}
						>
							{p.name[0]}
						</span>
						<span style={{ flex: 1, minWidth: 0 }}>
							<span style={{ display: "flex", gap: 8, fontSize: 14 }}>
								<b style={{ fontWeight: 600, flex: 1 }}>{p.name}</b>
								<span>{size(p.bytes)}</span>
							</span>
							<span
								style={{
									display: "block",
									height: 5,
									borderRadius: 5,
									background: C.wash,
									margin: "5px 0 3px",
									overflow: "hidden",
								}}
							>
								<span
									style={{
										display: "block",
										height: "100%",
										width: `${Math.max(2, (p.bytes / most) * 100)}%`,
										background: p.color,
										borderRadius: 5,
									}}
								/>
							</span>
							<span style={{ fontSize: 12.5, color: C.quiet }}>
								{[
									`${p.chats} chat${p.chats === 1 ? "" : "s"}`,
									`${p.artifacts} artifact${p.artifacts === 1 ? "" : "s"}`,
									p.projects
										? `${p.projects} code project${p.projects === 1 ? "" : "s"}`
										: null,
								]
									.filter(Boolean)
									.join(" · ")}
							</span>
						</span>
					</li>
				))}
			</ul>
			<p style={{ ...quiet, fontSize: 12.5 }}>
				Chats and artifacts are in the database ({size(s.db_bytes)}); files,
				memory notes and code projects are in each person's folder under{" "}
				{s.data_dir}/users. Model files live on the model computer.
			</p>
		</section>
	);
}

function Legend({ color, label }: { color: string; label: string }) {
	return (
		<span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
			<span
				style={{
					width: 9,
					height: 9,
					borderRadius: 3,
					background: color,
					border: `1px solid ${C.line}`,
				}}
			/>
			{label}
		</span>
	);
}

function MoveCard({ s }: { s: ServerView }) {
	const newest = s.backups[0];
	const steps = [
		{
			title: "Make a moving file",
			text: newest
				? `Your newest backup (${ago(newest.at)}, ${size(newest.bytes)}) is a moving file. Make a fresh one first so nothing is left behind.`
				: "Press Back up now above: a backup is the moving file.",
			action: newest && (
				<a className="q-link" href={downloadUrl(newest.name)} download>
					Download it
				</a>
			),
		},
		{
			title: "Install Quill on the new computer",
			text: "Run the one-line installer there (Proxmox: the same command as before). Don't set it up yet.",
		},
		{
			title: "Open it during setup",
			text: 'On the first setup screen choose "Moving from another computer?" and pick the file. Everyone signs in as before, with their chats, artifacts, notes, projects and connectors.',
		},
	];
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 14 }}
		>
			<div>
				<h2 style={h2}>Getting a new computer?</h2>
				<p style={quiet}>
					Move everyone's accounts and things to it in one go. The moving file
					holds the keys for saved connectors, so keep it private and delete
					spare copies once you've moved.
				</p>
			</div>
			<ol
				className="q-perf-grid"
				style={{
					listStyle: "none",
					margin: 0,
					padding: 0,
					display: "grid",
					gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
					gap: 12,
				}}
			>
				{steps.map((st, i) => (
					<li
						key={st.title}
						style={{
							background: C.wash,
							borderRadius: 14,
							padding: "14px 16px",
							display: "flex",
							flexDirection: "column",
							gap: 6,
						}}
					>
						<span
							aria-hidden="true"
							style={{
								width: 26,
								height: 26,
								borderRadius: "50%",
								background: C.ink,
								color: "var(--q-c-ffffff)",
								display: "grid",
								placeItems: "center",
								fontSize: 13,
								fontWeight: 650,
							}}
						>
							{i + 1}
						</span>
						<b style={{ fontWeight: 600, fontSize: 14.5 }}>{st.title}</b>
						<span style={{ fontSize: 13.5, color: C.ink2, lineHeight: 1.5 }}>
							{st.text}
						</span>
						{st.action}
					</li>
				))}
			</ol>
		</section>
	);
}

function ActivityCard() {
	const q = useQuery({
		queryKey: ["server-activity"],
		queryFn: serverApi.activity,
		refetchInterval: 30_000,
	});
	const [all, setAll] = useState(false);
	const rows = (q.data ?? []).slice(0, all ? 60 : 8);
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 8 }}
		>
			<h2 style={h2}>Recent activity</h2>
			<p style={quiet}>
				Changes and sign-ins, newest first. Useful when something's changed and
				nobody remembers doing it.
			</p>
			<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
				{rows.map((r) => (
					<li
						key={`${r.at}-${r.action}-${r.detail ?? ""}`}
						style={{
							display: "flex",
							gap: 10,
							alignItems: "baseline",
							padding: "7px 0",
							borderTop: `1px solid ${C.line}`,
							fontSize: 14,
						}}
					>
						<span
							aria-hidden="true"
							style={{
								width: 8,
								height: 8,
								borderRadius: "50%",
								background: r.color ?? C.quiet,
								flex: "none",
								transform: "translateY(-1px)",
							}}
						/>
						<span style={{ flex: 1, minWidth: 0 }}>
							<b style={{ fontWeight: 600 }}>{r.who ?? "Quill"}</b>{" "}
							{ACTION[r.action] ?? r.action.replace(/[._]/g, " ")}
						</span>
						<span
							style={{ fontSize: 12.5, color: C.quiet, whiteSpace: "nowrap" }}
						>
							{ago(r.at)}
						</span>
					</li>
				))}
			</ul>
			{(q.data?.length ?? 0) > 8 && (
				<button
					type="button"
					className="q-link"
					style={{ alignSelf: "flex-start", fontSize: 13.5 }}
					onClick={() => setAll(!all)}
				>
					{all ? "Show less" : "Show more"}
				</button>
			)}
		</section>
	);
}

function AboutCard({ s }: { s: ServerView }) {
	const up = Math.max(0, Date.now() / 1000 - s.started);
	const upText =
		up < 3600
			? `${Math.round(up / 60)} minutes`
			: up < 172800
				? `${Math.round(up / 3600)} hours`
				: `${Math.round(up / 86400)} days`;
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}
		>
			<h2 style={h2}>This Quill</h2>
			<dl
				style={{
					margin: 0,
					display: "grid",
					gridTemplateColumns: "auto 1fr",
					gap: "6px 14px",
					fontSize: 14,
				}}
			>
				<dt style={{ color: C.quiet }}>Running for</dt>
				<dd style={{ margin: 0 }}>{upText}</dd>
				<dt style={{ color: C.quiet }}>Data folder</dt>
				<dd
					style={{
						margin: 0,
						fontFamily: C.mono,
						fontSize: 13,
						overflowWrap: "anywhere",
					}}
				>
					{s.data_dir}
				</dd>
				<dt style={{ color: C.quiet }}>Server logs</dt>
				<dd
					style={{
						margin: 0,
						fontFamily: C.mono,
						fontSize: 13,
						overflowWrap: "anywhere",
					}}
				>
					journalctl -u quill -f
				</dd>
			</dl>
			<Link to="/settings/updates" className="q-link" style={{ fontSize: 14 }}>
				Updates →
			</Link>
		</section>
	);
}
