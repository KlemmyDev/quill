import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ConnIcon, Switch } from "#/components/Connectors";
import { ConfirmDialog } from "#/components/Dialog";
import { C } from "#/components/shell";
import { ago, type ConnDetail, connApi, type Rule } from "#/lib/connectors";
import { dark, h1, light, page } from "./index";

export const Route = createFileRoute("/_app/settings/connections/$id")({
	component: Detail,
});

const GROUPS = [
	["look", "Look", "Reads things. Changes nothing."],
	["change", "Change", "Starts, stops or writes something."],
	["danger", "Dangerous", "Hard to undo. Off unless you turn it on."],
] as const;

const OUTCOME: Record<string, string> = {
	ran: "Ran",
	allowed: "You allowed it",
	denied: "Turned down",
	failed: "Didn't work",
	blocked: "Blocked",
};

function Detail() {
	const { id } = Route.useParams();
	const qc = useQueryClient();
	const nav = useNavigate();
	const q = useQuery({
		queryKey: ["connector", id],
		queryFn: () => connApi.get(id),
	});
	const [testing, setTesting] = useState<string | null>(null);
	const [removing, setRemoving] = useState(false);
	const [key, setKey] = useState("");
	const [err, setErr] = useState<string | null>(null);
	const d = q.data;
	const mine = d?.connector.mine ?? false;

	async function save(
		b: Parameters<typeof connApi.update>[1],
		optimistic?: (d: ConnDetail) => ConnDetail,
	) {
		setErr(null);
		if (optimistic)
			qc.setQueryData<ConnDetail>(["connector", id], (x) =>
				x ? optimistic(x) : x,
			);
		try {
			await connApi.update(id, b);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't save that.");
		}
		await qc.invalidateQueries({ queryKey: ["connector", id] });
		void qc.invalidateQueries({ queryKey: ["connectors"] });
	}

	async function setAutoOn(on: boolean) {
		setErr(null);
		qc.setQueryData<ConnDetail>(["connector", id], (x) =>
			x ? { ...x, connector: { ...x.connector, auto_on: on } } : x,
		);
		try {
			await connApi.setAutoOn(id, on);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't save that.");
		}
		await qc.invalidateQueries({ queryKey: ["connector", id] });
		void qc.invalidateQueries({ queryKey: ["connectors"] });
	}

	async function refresh() {
		setTesting("Checking…");
		const r = await connApi
			.refresh(id)
			.catch(() => ({ ok: false, error: "Couldn't check." }) as const);
		setTesting(r.ok ? refreshNote(r) : (r.error ?? "Didn't work"));
		await qc.invalidateQueries({ queryKey: ["connector", id] });
		void qc.invalidateQueries({ queryKey: ["connectors"] });
	}

	if (q.isError)
		return (
			<main className="q-pad" style={page}>
				<p style={{ color: C.quiet }}>That connector isn't here any more.</p>
				<Link to="/settings/connections">Back to Connections</Link>
			</main>
		);
	if (!d) return <main style={page} />;
	const c = d.connector;
	const keyField =
		c.kind === "proxmox"
			? "secret"
			: c.kind === "github"
				? "token"
				: c.kind === "mcp_http"
					? "header"
					: null;

	return (
		<main className="q-pad" style={page}>
			<Link
				to="/settings/connections"
				className="q-row q-hide-phone"
				style={{
					display: "inline-flex",
					alignItems: "center",
					gap: 2,
					color: C.quiet,
					textDecoration: "none",
					fontSize: 14,
					padding: "4px 8px 4px 2px",
					borderRadius: 8,
					marginBottom: 10,
				}}
			>
				<svg
					width="18"
					height="18"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2.2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M15 5l-7 7 7 7" />
				</svg>
				Connections
			</Link>
			<header
				style={{
					display: "flex",
					alignItems: "center",
					gap: 16,
					flexWrap: "wrap",
				}}
			>
				<ConnIcon kind={c.kind} name={c.name} size={52} />
				<div style={{ flex: 1, minWidth: 220 }}>
					<h1 style={{ ...h1, fontSize: 38 }}>{c.name}</h1>
					<div
						style={{
							marginTop: 4,
							fontSize: 14,
							color: C.quiet,
							display: "flex",
							gap: 8,
							alignItems: "center",
							flexWrap: "wrap",
						}}
					>
						<span
							style={{
								fontWeight: 600,
								color:
									c.status === "ok" ? "var(--q-c-1c6b3d)" : "var(--q-c-b42318)",
							}}
						>
							{c.status === "ok" ? "Connected" : "Needs fixing"}
						</span>
						{c.place && (
							<span style={{ fontFamily: C.mono, fontSize: 13 }}>
								{c.place}
							</span>
						)}
						{d.config.token_id && (
							<span style={{ fontFamily: C.mono, fontSize: 13 }}>
								· {d.config.token_id}
							</span>
						)}
						{!mine && <span>· shared by {c.owner}, look only</span>}
					</div>
				</div>
				{mine && (
					<div style={{ display: "flex", gap: 8 }}>
						<button
							type="button"
							className="q-btn"
							onClick={refresh}
							disabled={testing === "Checking…"}
							title="Check it still works and load its tools again"
							style={light}
						>
							Refresh
						</button>
						<button
							type="button"
							className="q-btn"
							onClick={() => setRemoving(true)}
							style={{ ...light, color: "var(--q-c-b42318)" }}
						>
							Disconnect
						</button>
					</div>
				)}
			</header>
			{testing && (
				<p
					className="q-fade"
					style={{
						margin: "10px 0 0",
						fontSize: 14,
						color: testing.startsWith("Working")
							? "var(--q-c-1c6b3d)"
							: testing === "Checking…"
								? C.quiet
								: "var(--q-c-b42318)",
					}}
				>
					{testing}
				</p>
			)}
			{c.status !== "ok" && c.error && (
				<p
					style={{
						margin: "10px 0 0",
						fontSize: 14,
						color: "var(--q-c-b42318)",
					}}
				>
					{c.error}
				</p>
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

			<section style={{ marginTop: 26 }}>
				<button
					type="button"
					role="switch"
					aria-checked={c.auto_on}
					onClick={() => void setAutoOn(!c.auto_on)}
					className="q-row"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						width: "100%",
						padding: "13px 16px",
						background: "var(--q-c-ffffff)",
						border: `1px solid ${C.line}`,
						borderRadius: 18,
						font: "inherit",
						cursor: "pointer",
						textAlign: "left",
					}}
				>
					<span style={{ flex: 1, minWidth: 0 }}>
						<span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>
							On in new chats
						</span>
						<span style={{ display: "block", fontSize: 13.5, color: C.quiet }}>
							Your new chats start with it switched on. You can still turn it
							off in any chat. Only your own chats change.
						</span>
					</span>
					<Switch on={c.auto_on} />
				</button>
			</section>

			<section style={{ marginTop: 26 }}>
				<div
					style={{
						display: "flex",
						alignItems: "baseline",
						gap: 8,
						flexWrap: "wrap",
						marginBottom: 10,
					}}
				>
					<h2 style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>Tools</h2>
					<span style={{ fontSize: 13, color: C.quiet }}>
						Allow runs straight away · Ask checks with you · Off is blocked
					</span>
				</div>
				<div
					style={{
						background: "var(--q-c-ffffff)",
						border: `1px solid ${C.line}`,
						borderRadius: 18,
						overflow: "hidden",
					}}
				>
					{GROUPS.map(([g, title, sub]) => {
						const tools = d.tools.filter((t) => t.group === g);
						if (!tools.length) return null;
						return (
							<div key={g}>
								<div
									style={{
										padding: "12px 16px 6px",
										background: C.paper,
										borderTop: g === "look" ? 0 : `1px solid ${C.line}`,
									}}
								>
									<span
										style={{
											fontSize: 12.5,
											fontWeight: 700,
											textTransform: "uppercase",
											letterSpacing: ".06em",
											color: g === "danger" ? "var(--q-c-b42318)" : C.quiet,
										}}
									>
										{title}
									</span>
									<span style={{ fontSize: 12.5, color: C.faint }}>
										{" "}
										· {sub}
									</span>
								</div>
								{tools.map((t) => (
									<div
										key={t.name}
										className="q-conn-tool"
										style={{
											display: "flex",
											alignItems: "center",
											gap: 12,
											padding: "10px 16px",
											borderTop: `1px solid ${C.line}`,
											flexWrap: "wrap",
										}}
									>
										<div style={{ flex: "1 1 220px", minWidth: 0 }}>
											<code
												style={{
													fontFamily: C.mono,
													fontSize: 13.5,
													fontWeight: 600,
												}}
											>
												{t.name}
											</code>
											<div
												style={{ fontSize: 13, color: C.quiet, marginTop: 2 }}
											>
												{t.description}
											</div>
										</div>
										<Segmented
											value={t.rule}
											disabled={!mine}
											onChange={(rule) =>
												save({ policy: { [t.name]: rule } }, (x) => ({
													...x,
													tools: x.tools.map((y) =>
														y.name === t.name ? { ...y, rule } : y,
													),
												}))
											}
										/>
									</div>
								))}
							</div>
						);
					})}
				</div>
			</section>

			{mine && (
				<section style={{ marginTop: 26 }}>
					<h2 style={{ margin: "0 0 4px", fontSize: 17, fontWeight: 600 }}>
						Who can use it
					</h2>
					<p style={{ margin: "0 0 10px", fontSize: 13.5, color: C.quiet }}>
						Shared people get Look tools only, never Change.
					</p>
					<div
						style={{
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 18,
							overflow: "hidden",
						}}
					>
						{d.family.map((p, i) => (
							<button
								key={p.id}
								type="button"
								role="switch"
								aria-checked={p.shared}
								onClick={() => {
									const next = d.family
										.filter((x) => (x.id === p.id ? !x.shared : x.shared))
										.map((x) => x.id);
									save({ shared: next }, (x) => ({
										...x,
										family: x.family.map((y) =>
											y.id === p.id ? { ...y, shared: !y.shared } : y,
										),
									}));
								}}
								className="q-row"
								style={{
									display: "flex",
									alignItems: "center",
									gap: 12,
									width: "100%",
									padding: "11px 16px",
									border: 0,
									borderTop: i ? `1px solid ${C.line}` : 0,
									background: "transparent",
									font: "inherit",
									cursor: "pointer",
									textAlign: "left",
								}}
							>
								<span
									style={{
										width: 30,
										height: 30,
										borderRadius: 15,
										background: p.color,
										color: "var(--q-c-ffffff)",
										display: "grid",
										placeItems: "center",
										fontWeight: 700,
										fontSize: 13,
									}}
								>
									{p.name.slice(0, 1)}
								</span>
								<span style={{ flex: 1, fontSize: 15 }}>{p.name}</span>
								<span style={{ fontSize: 13, color: C.quiet }}>
									{p.shared ? "Look only" : "No access"}
								</span>
								<Switch on={p.shared} />
							</button>
						))}
					</div>
				</section>
			)}

			{mine && c.kind.startsWith("mcp_") && (
				<section style={{ marginTop: 26 }}>
					<button
						type="button"
						role="switch"
						aria-checked={d.config.cloud_pictures === true}
						onClick={() => {
							const on = d.config.cloud_pictures !== true;
							void save({ cloud_pictures: on }, (x) => ({
								...x,
								config: { ...x.config, cloud_pictures: on },
							}));
						}}
						className="q-row"
						style={{
							display: "flex",
							alignItems: "center",
							gap: 12,
							width: "100%",
							padding: "13px 16px",
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 18,
							font: "inherit",
							cursor: "pointer",
							textAlign: "left",
						}}
					>
						<span style={{ flex: 1, minWidth: 0 }}>
							<span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>
								Cloud models can see its pictures
							</span>
							<span
								style={{ display: "block", fontSize: 13.5, color: C.quiet }}
							>
								Off keeps pictures, such as from a home camera, on your network.
								On sends them over the internet when a chat uses a cloud model,
								for everyone you share this with.
							</span>
						</span>
						<Switch on={d.config.cloud_pictures === true} />
					</button>
				</section>
			)}

			{mine && keyField && (
				<section style={{ marginTop: 26 }}>
					<h2 style={{ margin: "0 0 4px", fontSize: 17, fontWeight: 600 }}>
						Key
					</h2>
					<p style={{ margin: "0 0 10px", fontSize: 13.5, color: C.quiet }}>
						{d.saved.length
							? "A key is saved, encrypted. Paste a new one to replace it."
							: "No key saved."}
					</p>
					<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
						<input
							type="password"
							autoComplete="off"
							value={key}
							onChange={(e) => setKey(e.target.value)}
							placeholder="New key"
							aria-label="New key"
							style={{
								flex: "1 1 240px",
								border: `1px solid ${C.line2}`,
								borderRadius: 12,
								padding: "9px 12px",
								fontFamily: C.mono,
								fontSize: 14,
							}}
						/>
						<button
							type="button"
							className="q-btn"
							disabled={!key.trim()}
							onClick={async () => {
								const k = key.trim();
								const secret =
									keyField === "header"
										? {
												headers: {
													Authorization: /^(bearer|basic|token) /i.test(k)
														? k
														: `Bearer ${k}`,
												},
											}
										: { [keyField]: k };
								await save({ secret });
								setKey("");
							}}
							style={{ ...dark, opacity: key.trim() ? 1 : 0.5 }}
						>
							Save key
						</button>
					</div>
				</section>
			)}

			<section style={{ marginTop: 26 }}>
				<h2 style={{ margin: "0 0 10px", fontSize: 17, fontWeight: 600 }}>
					Recent activity
				</h2>
				{d.log.length === 0 ? (
					<p style={{ color: C.quiet, fontSize: 14 }}>
						Not used yet. Switch it on in a chat from the message box.
					</p>
				) : (
					<ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
						{d.log.map((l) => (
							<li
								key={`${l.at}-${l.summary}`}
								style={{
									display: "flex",
									gap: 12,
									padding: "9px 2px",
									borderBottom: `1px solid ${C.line}`,
									fontSize: 14,
									flexWrap: "wrap",
								}}
							>
								<span style={{ width: 90, color: C.quiet, flex: "none" }}>
									{ago(l.at).replace("used ", "")}
								</span>
								<code
									style={{
										fontFamily: C.mono,
										fontSize: 13,
										flex: "1 1 200px",
									}}
								>
									{l.summary}
								</code>
								<span
									style={{
										color:
											l.outcome === "failed" ? "var(--q-c-b42318)" : C.quiet,
									}}
								>
									{OUTCOME[l.outcome] ?? l.outcome}
									{l.chat ? ` · "${l.chat}"` : ""}
								</span>
							</li>
						))}
					</ol>
				)}
			</section>

			<ConfirmDialog
				open={removing}
				onClose={() => setRemoving(false)}
				title={`Disconnect ${c.name}?`}
				body="Quill forgets its key and stops using it in every chat. You can connect it again later."
				confirm="Disconnect"
				danger
				onConfirm={async () => {
					await connApi.remove(id);
					await qc.invalidateQueries({ queryKey: ["connectors"] });
					nav({ to: "/settings/connections" });
				}}
			/>
		</main>
	);
}

function Segmented({
	value,
	onChange,
	disabled,
}: {
	value: Rule;
	onChange: (r: Rule) => void;
	disabled?: boolean;
}) {
	const opts: [Rule, string, string][] = [
		["allow", "Allow", "var(--q-c-1c7a45)"],
		["ask", "Ask", "var(--q-c-b45309)"],
		["off", "Off", C.ink2],
	];
	return (
		<div
			role="radiogroup"
			aria-label="What this tool may do"
			style={{
				display: "inline-flex",
				padding: 3,
				borderRadius: 999,
				background: C.wash,
				flex: "none",
			}}
		>
			{opts.map(([r, label, color]) => {
				const on = value === r;
				return (
					<button
						key={r}
						type="button"
						aria-pressed={on}
						disabled={disabled}
						onClick={() => onChange(r)}
						style={{
							border: 0,
							borderRadius: 999,
							padding: "5px 13px",
							minHeight: 30,
							font: "inherit",
							fontSize: 13.5,
							fontWeight: on ? 600 : 500,
							color: on ? color : C.quiet,
							background: on ? "var(--q-c-ffffff)" : "transparent",
							boxShadow: on ? "0 1px 3px rgba(20,20,30,.12)" : "none",
							cursor: disabled ? "default" : "pointer",
							transition: "background .15s, color .15s",
						}}
					>
						{label}
					</button>
				);
			})}
		</div>
	);
}

/** What a refresh found: the tool count, and any tools new or gone. */
function refreshNote(r: {
	tools?: number;
	added?: string[];
	removed?: string[];
}) {
	const n = r.tools ?? 0;
	const parts = [`Working · ${n} tool${n === 1 ? "" : "s"}`];
	if (r.added?.length) parts.push(`new: ${r.added.join(", ")}`);
	if (r.removed?.length) parts.push(`gone: ${r.removed.join(", ")}`);
	if (!r.added?.length && !r.removed?.length) parts.push("no changes");
	return parts.join(" · ");
}
