import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ConnIcon } from "#/components/Connectors";
import { Dialog } from "#/components/Dialog";
import { C } from "#/components/shell";
import {
	ago,
	type ConnCard,
	connApi,
	DIRECTORY,
	type FindableApp,
	type FoundApp,
} from "#/lib/connectors";
import { desktop } from "#/lib/desktop";

export const Route = createFileRoute("/_app/settings/connections/")({
	component: Connections,
});

export const page = {
	flex: 1,
	minWidth: 0,
	padding: "28px 40px 60px",
	boxSizing: "border-box" as const,
	maxWidth: 900,
};
export const h1 = {
	margin: 0,
	fontFamily: C.serif,
	fontWeight: 400,
	fontSize: 42,
	lineHeight: 1.05,
};
export const dark = {
	display: "inline-flex",
	alignItems: "center",
	gap: 6,
	minHeight: 40,
	padding: "0 16px",
	borderRadius: 999,
	border: 0,
	background: C.ink,
	color: "var(--q-c-ffffff)",
	font: "inherit",
	fontSize: 14.5,
	fontWeight: 600,
	cursor: "pointer",
	textDecoration: "none",
} as const;
export const light = {
	...dark,
	background: "var(--q-c-ffffff)",
	color: C.ink,
	border: `1px solid ${C.line2}`,
} as const;

function Connections() {
	const q = useQuery({ queryKey: ["connectors"], queryFn: connApi.list });
	const [browsing, setBrowsing] = useState(false);
	const d = q.data;
	return (
		<main className="q-pad" style={page}>
			<header
				style={{
					display: "flex",
					alignItems: "flex-end",
					gap: 12,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: 1, minWidth: 240 }}>
					<h1 style={h1}>Connections</h1>
					<p style={{ margin: "8px 0 0", color: C.quiet, fontSize: 15 }}>
						Tools Quill can use for you in chats: checking the server, reading
						code, switching lights.
					</p>
				</div>
				{d?.can_add && (
					<button
						type="button"
						className="q-btn"
						onClick={() => setBrowsing(true)}
						style={dark}
					>
						+ Add a connector
					</button>
				)}
			</header>

			<div
				className="q-conn-grid q-cards"
				style={{
					display: "grid",
					gridTemplateColumns: "minmax(0,1fr) 280px",
					gap: 24,
					marginTop: 26,
					alignItems: "start",
				}}
			>
				<div>
					{d && d.mine.length === 0 && d.shared.length === 0 && (
						<div
							className="q-rise"
							style={{
								padding: "36px 24px",
								textAlign: "center",
								background: "var(--q-c-ffffff)",
								border: `1px dashed ${C.line2}`,
								borderRadius: 22,
							}}
						>
							<h2
								style={{
									fontFamily: C.serif,
									fontWeight: 400,
									fontSize: 28,
									margin: 0,
								}}
							>
								Nothing connected yet
							</h2>
							<p
								style={{
									color: C.quiet,
									margin: "8px auto 18px",
									maxWidth: 420,
									lineHeight: 1.5,
								}}
							>
								{d.can_add
									? "Connect Proxmox, GitHub, Home Assistant, WattsMyPower, Outpost, Home Hub or any MCP server, then switch it on in a chat."
									: "When a parent shares a connector with you, it shows up here."}
							</p>
							{d.can_add && (
								<button
									type="button"
									className="q-btn"
									onClick={() => setBrowsing(true)}
									style={dark}
								>
									Browse connectors
								</button>
							)}
						</div>
					)}
					{d && d.mine.length > 0 && (
						<Group title={`Mine · ${d.mine.length}`} items={d.mine} />
					)}
					{d && d.shared.length > 0 && (
						<Group title="Shared with me" items={d.shared} />
					)}
					<AppKey />
				</div>
				<aside
					style={{
						background: C.wash,
						borderRadius: 18,
						padding: 18,
						fontSize: 14,
						lineHeight: 1.5,
						color: C.ink2,
					}}
				>
					<h2
						style={{
							margin: "0 0 8px",
							fontSize: 15,
							fontWeight: 600,
							color: C.ink,
						}}
					>
						How connectors work
					</h2>
					<p style={{ margin: "0 0 8px" }}>
						Each connector gives Quill a few tools, like "list VMs" or "open an
						issue". It runs from the home server.
					</p>
					<p style={{ margin: "0 0 8px" }}>
						You choose which tools run straight away, which ask you first, and
						which are off.
					</p>
					<p style={{ margin: "0 0 8px" }}>
						Keys are stored encrypted. Nobody else can use your connections
						unless you share one.
					</p>
					<p style={{ margin: 0 }}>
						Kids can't add connectors. Parents can share one with them as look
						only.
					</p>
				</aside>
			</div>
			{d && (
				<Browse
					open={browsing}
					onClose={() => setBrowsing(false)}
					canRun={d.can_run_commands}
					githubDevice={d.github_device}
				/>
			)}
		</main>
	);
}

/** Lets Command Centre ask the home model about its cameras. Only admins get an
 * answer from the server, so nobody else sees this. */
function AppKey() {
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: ["app-key"],
		queryFn: () => connApi.appKey("GET"),
		retry: false,
	});
	const [key, setKey] = useState<string | null>(null);
	const [err, setErr] = useState<string | null>(null);
	if (!q.data) return null;
	const on = q.data.made !== null;

	async function change(method: "POST" | "DELETE") {
		setErr(null);
		try {
			setKey((await connApi.appKey(method)).key ?? null);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't save that.");
		}
		await qc.invalidateQueries({ queryKey: ["app-key"] });
	}

	async function allow(cloud: boolean) {
		setErr(null);
		try {
			await connApi.appKeyCloud(cloud);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't save that.");
		}
		await qc.invalidateQueries({ queryKey: ["app-key"] });
	}

	return (
		<section
			style={{
				background: "var(--q-c-ffffff)",
				border: `1px solid ${C.line}`,
				marginTop: 16,
				borderRadius: 18,
				padding: "14px 16px",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 12,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: "1 1 240px", minWidth: 0 }}>
					<h2 style={{ margin: 0, fontSize: 15.5, fontWeight: 600 }}>
						Let Command Centre ask Quill
					</h2>
					<p style={{ margin: "2px 0 0", fontSize: 13.5, color: C.quiet }}>
						{on
							? "On. It can ask about its camera pictures, and nothing else. Choose the model in Command Centre."
							: "Makes a key it can use to ask about its camera pictures. It can't read chats."}
					</p>
				</div>
				{on && (
					<button
						type="button"
						className="q-btn"
						onClick={() => void change("DELETE")}
						style={light}
					>
						Turn off
					</button>
				)}
				<button
					type="button"
					className="q-btn"
					onClick={() => void change("POST")}
					style={on ? light : dark}
				>
					{on ? "New key" : "Make a key"}
				</button>
			</div>
			{on && (
				<label
					style={{
						display: "flex",
						gap: 12,
						alignItems: "flex-start",
						marginTop: 14,
						cursor: "pointer",
					}}
				>
					<input
						type="checkbox"
						checked={q.data.cloud === true}
						onChange={(e) => void allow(e.target.checked)}
						style={{ width: 18, height: 18, marginTop: 2 }}
					/>
					<span style={{ fontSize: 14.5 }}>
						Allow cloud models
						<span style={{ display: "block", fontSize: 13.5, color: C.quiet }}>
							Command Centre can then pick one, such as from OpenCode. Pictures
							from your cameras are sent to it over the internet, every few
							minutes while notes are on.
						</span>
					</span>
				</label>
			)}
			{key && (
				<label style={{ display: "block", marginTop: 12, fontSize: 13.5 }}>
					Copy this key into Command Centre now. It's only shown once.
					<input
						readOnly
						value={key}
						onFocus={(e) => e.target.select()}
						style={{
							display: "block",
							width: "100%",
							boxSizing: "border-box",
							marginTop: 6,
							border: `1px solid ${C.line2}`,
							borderRadius: 12,
							padding: "9px 12px",
							fontFamily: C.mono,
							fontSize: 14,
						}}
					/>
				</label>
			)}
			{err && (
				<p
					role="alert"
					style={{
						margin: "10px 0 0",
						fontSize: 14,
						color: "var(--q-c-b42318)",
					}}
				>
					{err}
				</p>
			)}
		</section>
	);
}

function Group({ title, items }: { title: string; items: ConnCard[] }) {
	return (
		<section style={{ marginBottom: 22 }}>
			<h2
				style={{
					margin: "0 0 10px",
					fontSize: 12.5,
					fontWeight: 600,
					textTransform: "uppercase",
					letterSpacing: ".06em",
					color: C.quiet,
				}}
			>
				{title}
			</h2>
			<div
				style={{
					background: "var(--q-c-ffffff)",
					border: `1px solid ${C.line}`,
					borderRadius: 18,
					overflow: "hidden",
				}}
			>
				{items.map((c, i) => (
					<Link
						key={c.id}
						to="/settings/connections/$id"
						params={{ id: c.id }}
						className="q-row q-rise"
						style={{
							animationDelay: `${i * 30}ms`,
							display: "flex",
							alignItems: "center",
							gap: 14,
							padding: "14px 16px",
							borderTop: i ? `1px solid ${C.line}` : 0,
							textDecoration: "none",
							color: C.ink,
						}}
					>
						<ConnIcon kind={c.kind} name={c.name} size={38} />
						<div style={{ flex: 1, minWidth: 0 }}>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: 8,
									flexWrap: "wrap",
								}}
							>
								<span style={{ fontWeight: 600, fontSize: 15.5 }}>
									{c.name}
								</span>
								<span
									style={{
										fontSize: 12,
										fontWeight: 600,
										padding: "2px 8px",
										borderRadius: 999,
										background:
											c.status === "ok"
												? "var(--q-c-e8f5ec)"
												: "var(--q-c-fdecea)",
										color:
											c.status === "ok"
												? "var(--q-c-1c6b3d)"
												: "var(--q-c-b42318)",
									}}
								>
									{c.status === "ok" ? "Connected" : "Needs fixing"}
								</span>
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
								{c.place && (
									<span style={{ fontFamily: C.mono, fontSize: 12.5 }}>
										{c.place}
									</span>
								)}
								{c.place ? " · " : ""}
								{c.mine
									? `${c.tools} tools${c.ask ? `, ${c.ask} ask first` : ""}`
									: `shared by ${c.owner} · look only`}{" "}
								· {ago(c.last_used)}
							</div>
						</div>
						<span style={{ fontSize: 14, color: C.quiet }}>
							{c.status === "ok" ? (c.mine ? "Manage" : "View") : "Fix"} ›
						</span>
					</Link>
				))}
			</div>
		</section>
	);
}

type Entry = (typeof DIRECTORY)[number];

function Browse({
	open,
	onClose,
	canRun,
	githubDevice,
}: {
	open: boolean;
	onClose: () => void;
	canRun: boolean;
	githubDevice: boolean;
}) {
	const [pick, setPick] = useState<Entry | null>(null);
	useEffect(() => {
		if (!open) setPick(null);
	}, [open]);
	const list = DIRECTORY.filter(
		(e) =>
			(e.kind !== "mcp_stdio" || canRun) && (!e.desktopOnly || !!desktop()),
	);
	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={pick ? `Connect ${pick.name}` : "Add a connector"}
			actions={
				pick ? undefined : (
					<button
						type="button"
						className="q-btn"
						onClick={onClose}
						style={{ ...light, border: 0, background: C.wash }}
					>
						Close
					</button>
				)
			}
		>
			{pick ? (
				<ConnectForm
					entry={pick}
					githubDevice={githubDevice}
					onBack={() => setPick(null)}
					onDone={onClose}
				/>
			) : (
				<div style={{ display: "grid", gap: 8 }}>
					{list.map((e) => (
						<button
							key={e.key}
							type="button"
							onClick={() => setPick(e)}
							className="q-row"
							style={{
								display: "flex",
								gap: 12,
								alignItems: "center",
								textAlign: "left",
								padding: "12px 14px",
								borderRadius: 16,
								border: `1px solid ${C.line}`,
								background: "var(--q-c-ffffff)",
								font: "inherit",
								cursor: "pointer",
							}}
						>
							<ConnIcon kind={e.kind} name={e.name} size={36} />
							<span style={{ flex: 1, minWidth: 0 }}>
								<span
									style={{
										display: "flex",
										alignItems: "baseline",
										flexWrap: "wrap",
										columnGap: 8,
										rowGap: 2,
									}}
								>
									<span style={{ fontWeight: 600, fontSize: 15 }}>
										{e.name}
									</span>
									<span
										style={{
											fontSize: 12,
											color:
												e.where === "internet" ? "var(--q-c-9a5b13)" : C.faint,
										}}
									>
										{e.where === "internet"
											? "Uses the internet"
											: "On your network"}
									</span>
								</span>
								<span
									style={{
										display: "block",
										fontSize: 13.5,
										color: C.quiet,
										marginTop: 2,
										lineHeight: 1.4,
									}}
								>
									{e.blurb}
								</span>
							</span>
						</button>
					))}
				</div>
			)}
		</Dialog>
	);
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
	marginTop: 6,
};
const label = {
	display: "block",
	fontSize: 14,
	fontWeight: 600,
	margin: "0 0 12px",
} as const;
const help = {
	display: "block",
	fontSize: 12.5,
	fontWeight: 400,
	color: C.quiet,
	marginTop: 4,
	lineHeight: 1.4,
} as const;

function ConnectForm({
	entry,
	githubDevice,
	onBack,
	onDone,
}: {
	entry: Entry;
	githubDevice: boolean;
	onBack: () => void;
	onDone: () => void;
}) {
	const qc = useQueryClient();
	const nav = useNavigate();
	const [v, setV] = useState<Record<string, string>>({
		name: entry.kind.startsWith("mcp")
			? entry.key === "homeassistant" ||
				entry.key === "wattsmypower" ||
				entry.key === "outpost" ||
				entry.key === "homehub" ||
				entry.desktopOnly
				? entry.name
				: ""
			: entry.name,
		url: entry.preset?.url ?? "",
		header: entry.preset?.header ?? "Authorization",
		command: entry.preset?.command ?? "",
		args: entry.preset?.args ?? "",
		insecure: "yes",
	});
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) =>
		setV({ ...v, [k]: e.target.value });

	async function connect() {
		setBusy(true);
		setErr(null);
		try {
			let body: Parameters<typeof connApi.create>[0];
			if (entry.kind === "proxmox") {
				body = {
					kind: "proxmox",
					name: v.name,
					config: {
						url: v.url,
						token_id: v.token_id,
						insecure: v.insecure === "yes",
					},
					secret: { secret: v.secret },
				};
			} else if (entry.kind === "github") {
				body = { kind: "github", secret: { token: v.token } };
			} else if (entry.kind === "mcp_http") {
				const token = (v.token ?? "").trim();
				const headerVal =
					token &&
					v.header.toLowerCase() === "authorization" &&
					!/^(bearer|basic|token) /i.test(token)
						? `Bearer ${token}`
						: token;
				let url = v.url.trim();
				if (entry.key === "homehub") {
					// The hub's MCP address is /mcp on the hub; take the hub's own address too.
					if (url && !/^https?:\/\//i.test(url)) url = `http://${url}`;
					url = url.replace(/\/+$/, "");
					if (url && !/\/mcp$/i.test(url)) url = `${url}/mcp`;
				}
				body = {
					kind: "mcp_http",
					name: v.name,
					config: { url },
					secret: token
						? { headers: { [v.header || "Authorization"]: headerVal } }
						: {},
				};
			} else {
				const env: Record<string, string> = {};
				for (const line of (v.env ?? "").split("\n")) {
					const i = line.indexOf("=");
					if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
				}
				body = {
					kind: "mcp_stdio",
					name: v.name,
					config: {
						command: v.command,
						args: (v.args ?? "").split(/\s+/).filter(Boolean),
					},
					secret: { env },
				};
			}
			const r = await connApi.create(body);
			await qc.invalidateQueries({ queryKey: ["connectors"] });
			onDone();
			nav({ to: "/settings/connections/$id", params: { id: r.id } });
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't connect.");
		} finally {
			setBusy(false);
		}
	}

	if (entry.kind === "github" && githubDevice && !v.useToken) {
		return (
			<GitHubDevice
				onBack={onBack}
				onDone={onDone}
				onToken={() => setV({ ...v, useToken: "1" })}
			/>
		);
	}

	return (
		<div>
			{entry.kind === "proxmox" && (
				<>
					<p
						style={{
							margin: "0 0 14px",
							fontSize: 14,
							color: C.ink2,
							lineHeight: 1.5,
						}}
					>
						In Proxmox, go to Datacenter → Permissions → API Tokens and add one
						for Quill. Give it the PVEAuditor role to only look, or PVEVMUser to
						start and stop things too.
					</p>
					<label style={label}>
						Address
						<input
							style={field}
							value={v.url}
							onChange={set("url")}
							placeholder="https://pve.home:8006"
						/>
					</label>
					<label style={label}>
						Token ID
						<input
							style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
							value={v.token_id ?? ""}
							onChange={set("token_id")}
							placeholder="quill@pve!quill"
						/>
					</label>
					<label style={label}>
						Secret
						<input
							style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
							type="password"
							autoComplete="off"
							value={v.secret ?? ""}
							onChange={set("secret")}
							placeholder="xxxxxxxx-xxxx-…"
						/>
					</label>
					<label
						style={{
							...label,
							display: "flex",
							gap: 8,
							alignItems: "center",
							fontWeight: 400,
						}}
					>
						<input
							type="checkbox"
							checked={v.insecure === "yes"}
							onChange={(e) =>
								setV({ ...v, insecure: e.target.checked ? "yes" : "no" })
							}
						/>
						Proxmox uses its own certificate (the usual setup)
					</label>
				</>
			)}
			{entry.kind === "github" && (
				<label style={label}>
					Personal access token
					<input
						style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
						type="password"
						autoComplete="off"
						value={v.token ?? ""}
						onChange={set("token")}
						placeholder="github_pat_…"
					/>
					<span style={help}>
						On GitHub: Settings → Developer settings → Fine-grained tokens. Pick
						the repositories Quill may see; give Contents and Issues read access
						(and write if Quill may open issues).
					</span>
				</label>
			)}
			{(entry.key === "wattsmypower" || entry.key === "outpost") && (
				<FindApp
					app={entry.key}
					chosen={v.url}
					onChoose={(f) => setV((was) => ({ ...was, url: f.mcp ?? "" }))}
				/>
			)}
			{entry.kind === "mcp_http" && (
				<>
					<label style={label}>
						Name
						<input
							style={field}
							value={v.name}
							onChange={set("name")}
							placeholder="Docker"
						/>
					</label>
					<label style={label}>
						Address
						<input
							style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
							value={v.url}
							onChange={set("url")}
							placeholder={
								entry.key === "homehub"
									? "http://192.168.1.20:8787/mcp"
									: "http://nas.local:8000/mcp"
							}
						/>
						{entry.key === "wattsmypower" && (
							<span style={help}>
								Its address with /api/v1/mcp on the end, like
								http://192.168.1.20:8080/api/v1/mcp.
							</span>
						)}
						{entry.key === "outpost" && (
							<span style={help}>
								Its address with /api/mcp on the end, like
								http://192.168.1.50:3000/api/mcp.
							</span>
						)}
						{entry.key === "homehub" && (
							<span style={help}>
								On the hub: Settings → Apps → AI assistant → Turn on. It shows
								this address and a key.
							</span>
						)}
						{entry.key === "homeassistant" && (
							<span style={help}>
								Turn on the "Model Context Protocol Server" integration in Home
								Assistant first.
							</span>
						)}
					</label>
					<label style={label}>
						{entry.key === "homehub" ? (
							"Key"
						) : (
							<>
								Token{" "}
								<span style={{ fontWeight: 400, color: C.quiet }}>
									{entry.key === "wattsmypower" || entry.key === "outpost"
										? "(its key)"
										: "(if it needs one)"}
								</span>
							</>
						)}
						<input
							style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
							type="password"
							autoComplete="off"
							value={v.token ?? ""}
							onChange={set("token")}
						/>
						<span style={help}>
							{entry.key === "homeassistant"
								? "A long-lived access token from your Home Assistant profile."
								: entry.key === "wattsmypower"
									? "A key from WattsMyPower's Settings → Developers (it starts wmp_). Keys there can only read."
									: entry.key === "outpost"
										? "The key from Outpost's Settings → Connections (it starts outpost_). Outpost's tools can only read."
										: entry.key === "homehub"
											? "The key the hub showed when you turned the AI assistant on. Make a new one there if you've lost it."
											: `Sent as the ${v.header} header.`}
						</span>
					</label>
				</>
			)}
			{entry.kind === "mcp_stdio" && (
				<>
					<label style={label}>
						Name
						<input
							style={field}
							value={v.name}
							onChange={set("name")}
							placeholder="Notes folder"
						/>
					</label>
					<label style={label}>
						Command
						<input
							style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
							value={v.command ?? ""}
							onChange={set("command")}
							placeholder="npx"
						/>
					</label>
					<label style={label}>
						Arguments
						<input
							style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
							value={v.args ?? ""}
							onChange={set("args")}
							placeholder="-y @modelcontextprotocol/server-filesystem /srv/notes"
						/>
					</label>
					<label style={label}>
						Settings it needs{" "}
						<span style={{ fontWeight: 400, color: C.quiet }}>
							(one NAME=value per line, kept secret)
						</span>
						<textarea
							style={{
								...field,
								fontFamily: C.mono,
								fontSize: 13.5,
								minHeight: 70,
								resize: "vertical",
							}}
							value={v.env ?? ""}
							onChange={(e) => setV({ ...v, env: e.target.value })}
							placeholder="API_TOKEN=…"
						/>
						<span style={help}>
							It runs inside the Quill container as Quill's user, started fresh
							for each step.
						</span>
					</label>
				</>
			)}
			{err && (
				<p
					role="alert"
					style={{
						color: "var(--q-c-b42318)",
						fontSize: 14,
						margin: "0 0 12px",
					}}
				>
					{err}
				</p>
			)}
			<div
				style={{
					display: "flex",
					gap: 8,
					justifyContent: "flex-end",
					flexWrap: "wrap",
				}}
			>
				<button
					type="button"
					className="q-btn"
					onClick={onBack}
					style={{ ...light, border: 0, background: C.wash }}
				>
					Back
				</button>
				<button
					type="button"
					className="q-btn"
					onClick={connect}
					disabled={busy}
					style={{ ...dark, opacity: busy ? 0.6 : 1 }}
				>
					{busy ? "Checking…" : "Connect"}
				</button>
			</div>
		</div>
	);
}

function GitHubDevice({
	onBack,
	onDone,
	onToken,
}: {
	onBack: () => void;
	onDone: () => void;
	onToken: () => void;
}) {
	const qc = useQueryClient();
	const nav = useNavigate();
	const [flow, setFlow] = useState<{
		flow: string;
		user_code: string;
		verification_uri: string;
		interval: number;
	} | null>(null);
	const [err, setErr] = useState<string | null>(null);
	useEffect(() => {
		connApi
			.githubStart()
			.then(setFlow, (e) =>
				setErr(e instanceof Error ? e.message : "Couldn't start."),
			);
	}, []);
	useEffect(() => {
		if (!flow) return;
		let stop = false;
		const tick = async () => {
			if (stop) return;
			try {
				const r = await connApi.githubPoll(flow.flow);
				if (r.state === "connected" && r.id) {
					await qc.invalidateQueries({ queryKey: ["connectors"] });
					onDone();
					nav({ to: "/settings/connections/$id", params: { id: r.id } });
					return;
				}
			} catch (e) {
				setErr(e instanceof Error ? e.message : "Sign-in failed.");
				return;
			}
			setTimeout(tick, (flow.interval + 1) * 1000);
		};
		const t = setTimeout(tick, flow.interval * 1000);
		return () => {
			stop = true;
			clearTimeout(t);
		};
	}, [flow, qc, nav, onDone]);
	return (
		<div>
			<ol
				style={{
					margin: "0 0 14px",
					paddingLeft: 20,
					fontSize: 15,
					lineHeight: 1.7,
				}}
			>
				<li>
					Open{" "}
					<a
						href={flow?.verification_uri ?? "https://github.com/login/device"}
						target="_blank"
						rel="noreferrer"
					>
						github.com/login/device
					</a>{" "}
					on any device
				</li>
				<li>Type this code</li>
				<li>Approve Quill. This page carries on by itself.</li>
			</ol>
			<div
				style={{
					fontFamily: C.mono,
					fontSize: 32,
					letterSpacing: ".12em",
					textAlign: "center",
					padding: "18px 0",
					background: C.wash,
					borderRadius: 16,
					userSelect: "all",
				}}
			>
				{flow?.user_code ?? "…"}
			</div>
			{!err && flow && (
				<p
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						justifyContent: "center",
						color: C.quiet,
						fontSize: 14,
						margin: "12px 0 0",
					}}
				>
					<span className="q-code-spin" style={{ width: 14, height: 14 }} />
					Waiting for GitHub…
				</p>
			)}
			{err && (
				<p role="alert" style={{ color: "var(--q-c-b42318)", fontSize: 14 }}>
					{err}
				</p>
			)}
			<div
				style={{
					display: "flex",
					gap: 8,
					justifyContent: "space-between",
					marginTop: 16,
					flexWrap: "wrap",
				}}
			>
				<button
					type="button"
					className="q-btn"
					onClick={onBack}
					style={{ ...light, border: 0, background: C.wash }}
				>
					Back
				</button>
				<button
					type="button"
					onClick={onToken}
					style={{
						border: 0,
						background: "none",
						font: "inherit",
						fontSize: 14,
						color: C.quiet,
						cursor: "pointer",
					}}
				>
					Use a token instead
				</button>
			</div>
		</div>
	);
}

const FINDABLE: Record<
	FindableApp,
	{ name: string; makeKey: string; tooOld: string }
> = {
	wattsmypower: {
		name: "WattsMyPower",
		makeKey: "Make a key for Quill in WattsMyPower",
		tooOld: "Update it (Manage → System → Updates), then look again.",
	},
	outpost: {
		name: "Outpost",
		makeKey: "Make a key in Outpost's Settings → Connections",
		tooOld: "Update it (Settings → Updates), then look again.",
	},
};

/** Looks for WattsMyPower or Outpost on the home network and fills in its address. */
function FindApp({
	app,
	chosen,
	onChoose,
}: {
	app: FindableApp;
	chosen: string;
	onChoose: (f: FoundApp) => void;
}) {
	const { name, makeKey, tooOld } = FINDABLE[app];
	const q = useQuery({
		queryKey: ["connectors", "find", app],
		queryFn: () => connApi.find(app),
		staleTime: 60_000,
		retry: false,
	});
	const found = q.data?.found ?? [];
	const ready = found.filter((f) => f.ready);
	// One ready install and nothing typed yet: use it.
	useEffect(() => {
		if (ready.length === 1 && !chosen) onChoose(ready[0]);
	}, [ready, chosen, onChoose]);

	const box = {
		margin: "0 0 16px",
		padding: "12px 14px",
		borderRadius: 12,
		background: "var(--q-c-f6f6f3)",
		fontSize: 14,
		color: C.ink2,
		lineHeight: 1.5,
	} as const;

	if (q.isPending) {
		return <p style={box}>Looking for {name} on your network…</p>;
	}
	if (q.isError || found.length === 0) {
		return (
			<p style={box}>
				Couldn't find {name}
				{q.data?.looked ? ` on ${q.data.looked}` : " on your network"}. Type its
				address below.{" "}
				<button type="button" style={linkish} onClick={() => q.refetch()}>
					Look again
				</button>
			</p>
		);
	}
	return (
		<div style={box}>
			{found.map((f) => (
				<div key={f.url} style={{ marginBottom: found.length > 1 ? 10 : 0 }}>
					{f.ready ? (
						<>
							<strong style={{ color: C.ink }}>
								Found {name} at {f.url.replace("http://", "")}
							</strong>{" "}
							<span style={{ color: C.quiet }}>(version {f.version})</span>
							<br />
							{chosen === f.mcp ? (
								<a
									href={f.keys}
									target="_blank"
									rel="noreferrer"
									style={{ ...linkish, color: C.ink, fontWeight: 600 }}
								>
									{makeKey}
								</a>
							) : (
								<button
									type="button"
									style={linkish}
									onClick={() => onChoose(f)}
								>
									Use this one
								</button>
							)}
							{chosen === f.mcp && ", then paste it below."}
						</>
					) : (
						<>
							Found {name} {f.version} at {f.url.replace("http://", "")}, but
							it's too old to talk to Quill. {tooOld}
						</>
					)}
				</div>
			))}
		</div>
	);
}

const linkish = {
	border: 0,
	padding: 0,
	background: "none",
	color: "inherit",
	font: "inherit",
	textDecoration: "underline",
	cursor: "pointer",
} as const;
