import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ModelHeader } from "#/components/ModelHeader";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import {
	type Kind,
	type Live,
	type ModelInfo,
	modelName,
	type Offered,
	PRESETS,
	type Provider,
	providersApi,
	tokens,
	type UsageRow,
	usd,
} from "#/lib/providers";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/model_/apis")({
	component: ApisPage,
});

const card = {
	border: `1px solid ${C.line}`,
	borderRadius: 16,
	padding: "18px 20px",
	boxSizing: "border-box",
	minWidth: 0,
} as const;
const h2 = { margin: 0, fontSize: 16, fontWeight: 650 } as const;
const h3 = { margin: 0, fontSize: 14, fontWeight: 650 } as const;
const quiet = {
	margin: 0,
	fontSize: 13.5,
	color: C.quiet,
	lineHeight: 1.5,
} as const;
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
const warnBox = {
	...quiet,
	background: "var(--q-c-fdf1e4)",
	color: "var(--q-c-b25b14)",
	borderRadius: 12,
	padding: "10px 12px",
} as const;
const errText = { ...quiet, color: "var(--q-c-b42318)" } as const;

/** "On your network" or "Leaves your network", next to each API. */
export function WherePill({ local }: { local: boolean }) {
	return (
		<span
			style={{
				fontSize: 12,
				fontWeight: 600,
				borderRadius: 999,
				padding: "2px 9px",
				whiteSpace: "nowrap",
				color: local ? "var(--q-c-1f7a45)" : "var(--q-c-b25b14)",
				background: local ? "var(--q-c-eef7f1)" : "var(--q-c-fdf1e4)",
			}}
		>
			{local ? "On your network" : "Leaves your network"}
		</span>
	);
}

const KIND_NAME: Record<Kind, string | null> = {
	openai: null,
	opencode: "OpenCode",
	openrouter: "OpenRouter",
};

function price(i?: ModelInfo) {
	if (i?.input_price == null || i.output_price == null) return null;
	if (i.input_price === 0 && i.output_price === 0) return "Free";
	const f = (n: number) => (n < 1 ? n.toFixed(2) : String(+n.toFixed(2)));
	return `$${f(i.input_price)} in · $${f(i.output_price)} out per 1M`;
}

function ApisPage() {
	const q = useQuery({ queryKey: ["providers"], queryFn: providersApi.list });
	const usage = useQuery({
		queryKey: ["provider-usage"],
		queryFn: providersApi.usage,
		refetchInterval: 60_000,
	});
	const [editing, setEditing] = useState<Provider | "new" | null>(null);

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
				gap: 14,
			}}
		>
			<ModelHeader tab="/settings/model/apis" />
			<section
				style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}
			>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						flexWrap: "wrap",
					}}
				>
					<div style={{ flex: 1, minWidth: 240 }}>
						<h2 style={h2}>Other APIs</h2>
						<p style={quiet}>
							Offer models from other places alongside the home server:
							OpenCode, OpenRouter, or Ollama and LM Studio on another computer.
							Everyone in the family can pick them in the message box. Chat
							summaries, memory notes and the kids' safety check always stay on
							the home server.
						</p>
					</div>
					{editing === null && (
						<button
							type="button"
							style={dark}
							onClick={() => setEditing("new")}
						>
							Add an API
						</button>
					)}
				</div>
			</section>

			{editing !== null && (
				<Editor
					key={editing === "new" ? "new" : editing.id}
					existing={editing === "new" ? null : editing}
					onDone={() => setEditing(null)}
				/>
			)}

			{q.data?.length === 0 && editing === null && (
				<p style={{ ...quiet, padding: "4px 2px" }}>
					No other APIs yet. Chats use the home server.
				</p>
			)}
			{q.data?.map((p) => (
				<ProviderCard
					key={p.id}
					p={p}
					usage={usage.data}
					onEdit={() => setEditing(p)}
				/>
			))}
		</main>
	);
}

function ProviderCard({
	p,
	usage,
	onEdit,
}: {
	p: Provider;
	usage?: { today: UsageRow[]; week: UsageRow[]; month: UsageRow[] };
	onEdit: () => void;
}) {
	const mine = (rows?: UsageRow[]) =>
		(rows ?? []).filter((r) => r.provider_id === p.id);
	const sum = (
		rows: UsageRow[],
		k: "tokens" | "cost_usd" | "list_cost_usd" | "replies",
	) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
	const today = mine(usage?.today);
	const week = mine(usage?.week);
	const month = mine(usage?.month);
	// Money is the headline only when something was charged; on a plan like
	// OpenCode Go, replies cost nothing extra, so tokens say more.
	const anyCost = month.some((r) => (r.cost_usd ?? 0) > 0);
	const worth = sum(month, "list_cost_usd");

	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 14 }}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 14,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: 1, minWidth: 220 }}>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 8,
							flexWrap: "wrap",
						}}
					>
						<h2 style={h2}>{p.name}</h2>
						<WherePill local={p.local} />
						{p.go && (
							<span style={{ ...quiet, fontSize: 12, fontWeight: 600 }}>
								Go plan
							</span>
						)}
					</div>
					<p
						style={{
							...quiet,
							fontFamily: C.mono,
							fontSize: 12.5,
							wordBreak: "break-all",
						}}
					>
						{p.base_url}
					</p>
					<p style={{ ...quiet, marginTop: 4 }}>
						{p.models.length === 0
							? "No models picked yet, so it isn't offered in chats."
							: `Offers ${p.models.map((m) => modelName(m, p.model_info[m])).join(", ")}`}
					</p>
					{p.kid_daily_tokens != null && (
						<p style={{ ...quiet, marginTop: 2 }}>
							Kids: up to {tokens(p.kid_daily_tokens)} tokens a day each.
						</p>
					)}
					{p.kid_models && (
						<p style={{ ...quiet, marginTop: 2 }}>
							{p.kid_models.length === 0
								? "Kids can't pick these models."
								: `Kids can pick ${p.kid_models.map((m) => modelName(m, p.model_info[m])).join(", ")}.`}
						</p>
					)}
					{p.new_models.length > 0 && (
						<p
							style={{
								marginTop: 6,
								fontSize: 13,
								fontWeight: 600,
								color: C.ink,
							}}
						>
							New from {p.name}: {p.new_models.slice(0, 4).join(", ")}
							{p.new_models.length > 4
								? ` and ${p.new_models.length - 4} more`
								: ""}
							.{" "}
							<span style={{ ...quiet, fontWeight: 400 }}>
								Edit to add them.
							</span>
						</p>
					)}
				</div>
				<button type="button" style={light} onClick={onEdit}>
					Edit
				</button>
			</div>

			<div
				style={{
					background: C.wash,
					borderRadius: 14,
					padding: "14px 16px",
					display: "grid",
					gap: 12,
				}}
			>
				<div>
					<h3 style={h3}>Used through Quill</h3>
					{month.length === 0 && (
						<p style={{ ...quiet, marginTop: 4 }}>
							Nothing in the last 30 days.
						</p>
					)}
					{month.length > 0 && (
						<div
							style={{
								display: "grid",
								gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
								gap: 10,
								marginTop: 8,
							}}
						>
							{(
								[
									["Today", today],
									["Last 7 days", week],
									["Last 30 days", month],
								] as const
							).map(([name, rows]) => (
								<div key={name}>
									<div style={{ ...quiet, fontSize: 12.5 }}>{name}</div>
									<div style={{ fontSize: 18, fontWeight: 650 }}>
										{anyCost
											? usd(sum(rows, "cost_usd"))
											: tokens(sum(rows, "tokens"))}
									</div>
									<div style={{ ...quiet, fontSize: 12.5 }}>
										{anyCost
											? `${tokens(sum(rows, "tokens"))} tokens · `
											: "tokens · "}
										{sum(rows, "replies")} replies
									</div>
								</div>
							))}
						</div>
					)}
					{!anyCost && worth > 0 && (
						<p style={{ ...quiet, marginTop: 8 }}>
							{p.go
								? `Covered by your Go plan. At pay-as-you-go prices this would have cost ${usd(worth)}.`
								: `Nothing charged. At list prices this would have cost ${usd(worth)}.`}
						</p>
					)}
					{month.length > 0 && (
						<table
							style={{
								width: "100%",
								borderCollapse: "collapse",
								fontSize: 13.5,
								marginTop: 10,
							}}
						>
							<caption style={{ ...quiet, fontSize: 12.5, textAlign: "left" }}>
								By person, last 30 days
							</caption>
							<tbody>
								{month.map((r) => (
									<tr
										key={r.user_id}
										style={{ borderTop: `1px solid ${C.line}` }}
									>
										<td style={{ padding: "6px 0" }}>
											{r.display_name ?? "Someone who left"}
										</td>
										<td style={{ textAlign: "right", color: C.quiet }}>
											{tokens(r.tokens)} tokens
										</td>
										<td style={{ textAlign: "right", width: 80 }}>
											{anyCost && r.cost_usd != null ? usd(r.cost_usd) : ""}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</div>
				{p.kind !== "openai" && <LivePanel p={p} />}
			</div>
		</section>
	);
}

/** What OpenCode or OpenRouter itself reports. Fetched when asked. */
function LivePanel({ p }: { p: Provider }) {
	const [on, setOn] = useState(false);
	const live = useQuery({
		queryKey: ["provider-live", p.id],
		queryFn: () => providersApi.live(p.id),
		enabled: on,
		staleTime: 60_000,
	});
	const kindName = KIND_NAME[p.kind] ?? "the API";

	return (
		<div style={{ borderTop: `1px solid ${C.line}`, paddingTop: 12 }}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					flexWrap: "wrap",
				}}
			>
				<h3 style={{ ...h3, flex: 1 }}>From {kindName}</h3>
				<button
					type="button"
					style={{ ...light, minHeight: 32, fontSize: 13.5 }}
					onClick={() => (on ? live.refetch() : setOn(true))}
					disabled={live.isFetching}
				>
					{live.isFetching ? "Checking…" : on ? "Check again" : "Check now"}
				</button>
			</div>
			{!on && (
				<p style={{ ...quiet, marginTop: 4 }}>
					{p.kind === "opencode"
						? p.go
							? "See how much of your Go allowance is used."
							: p.has_usage_key
								? "See what your OpenCode workspace has spent."
								: "Add a usage key (Edit) to see what your workspace has spent. OpenCode doesn't report the balance itself."
						: "See what this key has spent, and its limit."}
				</p>
			)}
			{live.error && (
				<p style={{ ...errText, marginTop: 6 }}>
					{live.error instanceof ApiError
						? live.error.message
						: "Couldn't check."}
				</p>
			)}
			{live.data && <LiveData d={live.data} p={p} />}
		</div>
	);
}

function LiveData({ d, p }: { d: Live; p: Provider }) {
	if (d.kind === "openrouter") {
		const k = d.key;
		if (!k.ok) return <p style={{ ...errText, marginTop: 6 }}>{k.error}</p>;
		return (
			<Stats
				items={[
					["Today", usd(k.today_usd)],
					["This week", usd(k.week_usd)],
					["This month", usd(k.month_usd)],
					[
						"Left of limit",
						k.limit_usd == null ? "No limit" : usd(k.remaining_usd),
					],
				]}
			/>
		);
	}
	if (d.kind !== "opencode") return null;
	return (
		<div style={{ display: "grid", gap: 12, marginTop: 8 }}>
			{d.allowance &&
				(d.allowance.ok ? (
					<div style={{ display: "grid", gap: 8 }}>
						<Meter name="Next 5 hours" m={d.allowance.rolling} />
						<Meter name="This week" m={d.allowance.weekly} />
						<Meter name="This month" m={d.allowance.monthly} />
					</div>
				) : (
					<p style={errText}>{d.allowance.error}</p>
				))}
			{d.workspace &&
				(d.workspace.ok ? (
					<div>
						<Stats
							items={[
								["Workspace today", usd(d.workspace.today_usd)],
								["Last 7 days", usd(d.workspace.week_usd)],
								["Last 30 days", usd(d.workspace.month_usd)],
								["Requests, 30 days", String(d.workspace.requests)],
							]}
						/>
						{d.workspace.by_model.length > 0 && (
							<p style={{ ...quiet, marginTop: 6 }}>
								Top models:{" "}
								{d.workspace.by_model
									.slice(0, 4)
									.map((m) => `${m.name} ${usd(m.cost_usd)}`)
									.join(" · ")}
							</p>
						)}
						<p style={{ ...quiet, marginTop: 2, fontSize: 12.5 }}>
							Includes use outside Quill, such as OpenCode in a terminal.
						</p>
					</div>
				) : (
					<p style={errText}>{d.workspace.error}</p>
				))}
			{!d.allowance && !d.workspace && (
				<p style={quiet}>
					{p.has_usage_key
						? "Nothing to show."
						: "Add a usage key (Edit) to see what your workspace has spent."}
				</p>
			)}
		</div>
	);
}

function Stats({ items }: { items: [string, string][] }) {
	return (
		<div
			style={{
				display: "grid",
				gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
				gap: 10,
				marginTop: 8,
			}}
		>
			{items.map(([k, v]) => (
				<div key={k}>
					<div style={{ ...quiet, fontSize: 12.5 }}>{k}</div>
					<div style={{ fontSize: 18, fontWeight: 650 }}>{v}</div>
				</div>
			))}
		</div>
	);
}

function Meter({
	name,
	m,
}: {
	name: string;
	m: {
		percent: number | null;
		status: string | null;
		resets_at: string | null;
	};
}) {
	const pct = Math.max(0, Math.min(100, m.percent ?? 0));
	const full = m.status === "rate-limited" || pct >= 100;
	const resets = m.resets_at
		? new Date(m.resets_at).toLocaleString(undefined, {
				weekday: "short",
				hour: "numeric",
				minute: "2-digit",
			})
		: null;
	return (
		<div>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					fontSize: 13.5,
				}}
			>
				<span style={{ fontWeight: 600 }}>{name}</span>
				<span style={{ color: full ? "var(--q-c-b42318)" : C.quiet }}>
					{full ? "Used up" : `${pct}% used`}
					{resets ? ` · resets ${resets}` : ""}
				</span>
			</div>
			{/* The words above say the same thing for screen readers. */}
			<div
				aria-hidden="true"
				style={{
					height: 8,
					borderRadius: 99,
					background: C.line,
					marginTop: 4,
					overflow: "hidden",
				}}
			>
				<div
					style={{
						width: `${pct}%`,
						height: "100%",
						borderRadius: 99,
						background: full
							? "var(--q-c-b42318)"
							: pct > 75
								? "var(--q-c-b25b14)"
								: C.ink,
					}}
				/>
			</div>
		</div>
	);
}

function Editor({
	existing,
	onDone,
}: {
	existing: Provider | null;
	onDone: () => void;
}) {
	const qc = useQueryClient();
	const first = PRESETS[0];
	const [preset, setPreset] = useState<string>(
		existing
			? (PRESETS.find((p) => p.kind === existing.kind && p.kind !== "openai")
					?.key ?? "custom")
			: first.key,
	);
	const [kind, setKind] = useState<Kind>(existing?.kind ?? first.kind);
	const [name, setName] = useState(existing?.name ?? first.name);
	const [url, setUrl] = useState(existing?.base_url ?? first.url);
	const [go, setGo] = useState(existing?.go ?? false);
	const [key, setKey] = useState("");
	const [usageKey, setUsageKey] = useState("");
	const [ctx, setCtx] = useState(existing?.ctx ? String(existing.ctx) : "");
	const [kidCap, setKidCap] = useState(
		existing?.kid_daily_tokens != null ? String(existing.kid_daily_tokens) : "",
	);
	const [picked, setPicked] = useState<string[]>(existing?.models ?? []);
	// null: kids can pick every offered model.
	const [kidModels, setKidModels] = useState<string[] | null>(
		existing?.kid_models ?? null,
	);
	const fresh = new Set(existing?.new_models ?? []);
	function toggleKid(id: string) {
		setKidModels((k) => {
			const now = k ?? picked;
			return now.includes(id) ? now.filter((m) => m !== id) : [...now, id];
		});
	}
	const [offered, setOffered] = useState<Offered[] | null>(null);
	const [local, setLocal] = useState<boolean | null>(existing?.local ?? null);
	const [filter, setFilter] = useState("");
	const [busy, setBusy] = useState<"find" | "save" | "remove" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const hint = PRESETS.find((p) => p.key === preset)?.hint;
	const fixedUrl = kind !== "openai";
	const address =
		kind === "opencode"
			? go
				? "https://opencode.ai/inference/go"
				: "https://opencode.ai/inference"
			: url;

	function choose(k: string) {
		const p = PRESETS.find((x) => x.key === k);
		if (!p) return;
		setPreset(k);
		setKind(p.kind);
		setName(p.name);
		setUrl(p.url);
		setGo(false);
		setOffered(null);
		setPicked([]);
		setLocal(null);
		setError(null);
	}

	async function find() {
		setBusy("find");
		setError(null);
		try {
			const r = await providersApi.models({
				kind,
				base_url: address,
				...(key.trim()
					? { api_key: key }
					: existing
						? { id: existing.id }
						: {}),
			});
			if (r.ok) {
				if (!fixedUrl) setUrl(r.base_url);
				setLocal(r.local);
				setOffered(r.models);
				if (r.models.length === 0)
					setError("The API answered, but lists no chat models.");
			} else {
				setError(r.error);
			}
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't ask that API.");
		}
		setBusy(null);
	}

	const num = (s: string) => {
		const n = Number(s.replace(/[,_\s]/g, ""));
		return s.trim() && Number.isFinite(n) ? n : null;
	};

	async function save() {
		setBusy("save");
		setError(null);
		const body = {
			kind,
			name,
			base_url: address,
			...(key.trim() || !existing ? { api_key: key } : {}),
			...(usageKey.trim() || !existing ? { usage_key: usageKey } : {}),
			models: picked,
			ctx: num(ctx),
			kid_daily_tokens: num(kidCap),
			kid_models: kidModels,
		};
		try {
			if (existing) await providersApi.update(existing.id, body);
			else await providersApi.create(body);
			await qc.invalidateQueries({ queryKey: ["providers"] });
			onDone();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't save that.");
		}
		setBusy(null);
	}

	async function remove() {
		if (!existing) return;
		setBusy("remove");
		try {
			await providersApi.remove(existing.id);
			await qc.invalidateQueries({ queryKey: ["providers"] });
			onDone();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't remove it.");
			setBusy(null);
		}
	}

	// Picked models first, then the rest of what the API offers.
	const shown = useMemo(() => {
		const known = existing?.model_info ?? {};
		const fromApi = new Map((offered ?? []).map((o) => [o.id, o]));
		const all: Offered[] = [
			...picked.map((id) => fromApi.get(id) ?? { id, ...known[id] }),
			...(offered ?? []).filter((o) => !picked.includes(o.id)),
		];
		const f = filter.trim().toLowerCase();
		return f
			? all.filter(
					(o) =>
						o.id.toLowerCase().includes(f) ||
						(o.name ?? "").toLowerCase().includes(f),
				)
			: all;
	}, [picked, offered, filter, existing]);
	const toggle = (id: string) =>
		setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

	return (
		<section style={{ ...card, display: "flex", flexDirection: "column" }}>
			<h2 style={{ ...h2, marginBottom: 12 }}>
				{existing ? `Edit ${existing.name}` : "Add an API"}
			</h2>
			{!existing && (
				<fieldset
					aria-label="Kind of API"
					style={{
						display: "flex",
						gap: 8,
						flexWrap: "wrap",
						border: 0,
						padding: 0,
						margin: "0 0 14px",
					}}
				>
					{PRESETS.map((p) => (
						<button
							key={p.key}
							type="button"
							aria-pressed={preset === p.key}
							onClick={() => choose(p.key)}
							style={{
								...light,
								minHeight: 34,
								padding: "0 14px",
								fontSize: 13.5,
								...(preset === p.key
									? { background: C.ink, color: "var(--q-c-ffffff)" }
									: {}),
							}}
						>
							{p.name || "Something else"}
						</button>
					))}
				</fieldset>
			)}
			{hint && !existing && (
				<p style={{ ...quiet, marginBottom: 14 }}>{hint}</p>
			)}
			<label style={label}>
				Name
				<input
					style={field}
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder="Ollama on the PC"
				/>
			</label>
			{kind === "opencode" && (
				<fieldset style={{ border: 0, padding: 0, margin: "0 0 12px" }}>
					<legend style={{ fontSize: 14, fontWeight: 600, padding: 0 }}>
						Plan
					</legend>
					<div style={{ display: "flex", gap: 8, marginTop: 6 }}>
						{(
							[
								[false, "Pay as you go"],
								[true, "Go plan"],
							] as const
						).map(([v, text]) => (
							<button
								key={text}
								type="button"
								aria-pressed={go === v}
								onClick={() => {
									setGo(v);
									setOffered(null);
								}}
								style={{
									...light,
									minHeight: 34,
									padding: "0 14px",
									fontSize: 13.5,
									...(go === v
										? { background: C.ink, color: "var(--q-c-ffffff)" }
										: {}),
								}}
							>
								{text}
							</button>
						))}
					</div>
					<span style={help}>
						{go
							? "Uses your Go allowance. Quill shows how much of it is left."
							: "Paid from your workspace balance."}
					</span>
				</fieldset>
			)}
			{!fixedUrl && (
				<label style={label}>
					Address
					<input
						style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
						value={url}
						onChange={(e) => {
							setUrl(e.target.value);
							setLocal(null);
						}}
						placeholder="http://192.168.1.10:11434/v1"
					/>
				</label>
			)}
			<label style={label}>
				API key
				<input
					style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
					type="password"
					autoComplete="off"
					value={key}
					onChange={(e) => setKey(e.target.value)}
					placeholder={
						existing?.has_key
							? "Saved. Type a new one to replace it."
							: kind === "openai"
								? "Leave empty if it needs none"
								: kind === "opencode"
									? "oc_sk_…"
									: "sk-or-…"
					}
				/>
			</label>
			{kind === "opencode" && (
				<label style={label}>
					Usage key (optional)
					<input
						style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
						type="password"
						autoComplete="off"
						value={usageKey}
						onChange={(e) => setUsageKey(e.target.value)}
						placeholder={
							existing?.has_usage_key
								? "Saved. Type a new one to replace it."
								: "oc_sk_… with Usage > Read"
						}
					/>
					<span style={help}>
						Lets Quill show what your OpenCode workspace has spent. Use a key
						with "Read only" access, or a custom key with Usage: Read, from an
						owner or admin. It's never used to chat.
					</span>
				</label>
			)}
			{(local === false || (fixedUrl && local === null)) && (
				<p style={{ ...warnBox, marginBottom: 12 }}>
					This API is on the internet. Chats that use it, including the kids',
					are sent there.
				</p>
			)}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					marginBottom: 12,
				}}
			>
				<button
					type="button"
					style={light}
					onClick={find}
					disabled={busy !== null || !address.trim()}
				>
					{busy === "find" ? "Asking…" : offered ? "Find again" : "Find models"}
				</button>
				<span style={quiet}>
					{picked.length === 0
						? "Pick the models to offer in chats."
						: `${picked.length} picked`}
				</span>
			</div>
			{shown.length > 0 || filter ? (
				<div
					style={{
						border: `1px solid ${C.line}`,
						borderRadius: 12,
						marginBottom: 12,
						overflow: "hidden",
					}}
				>
					{(offered?.length ?? 0) > 8 && (
						<input
							style={{
								...field,
								marginTop: 0,
								border: 0,
								borderBottom: `1px solid ${C.line}`,
								borderRadius: 0,
								fontSize: 14,
							}}
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
							placeholder="Search models"
							aria-label="Search models"
						/>
					)}
					<div style={{ maxHeight: 320, overflowY: "auto" }}>
						{shown.map((o) => {
							const cost = price(o);
							return (
								<label
									key={o.id}
									style={{
										display: "flex",
										alignItems: "center",
										gap: 10,
										padding: "9px 12px",
										fontSize: 14,
										borderBottom: `1px solid ${C.line}`,
										cursor: "pointer",
									}}
								>
									<input
										type="checkbox"
										checked={picked.includes(o.id)}
										onChange={() => toggle(o.id)}
									/>
									<span style={{ flex: 1, minWidth: 0 }}>
										<span style={{ display: "block", fontSize: 14 }}>
											{modelName(o.id, o)}
											{fresh.has(o.id) && (
												<span
													style={{
														marginLeft: 8,
														fontSize: 11,
														fontWeight: 700,
														color: C.ink,
														background: C.wash,
														borderRadius: 6,
														padding: "1px 6px",
													}}
												>
													New
												</span>
											)}
										</span>
										<span style={{ ...quiet, fontSize: 12 }}>
											<span
												style={{ fontFamily: C.mono, wordBreak: "break-all" }}
											>
												{o.id}
											</span>
											{cost && ` · ${cost}`}
										</span>
									</span>
									{o.ctx ? (
										<span style={{ ...quiet, fontSize: 12 }}>
											{o.ctx >= 1_000_000
												? `${o.ctx / 1_000_000}M`
												: `${Math.round(o.ctx / 1000)}k`}
										</span>
									) : null}
									{picked.includes(o.id) && (
										<button
											type="button"
											aria-pressed={(kidModels ?? picked).includes(o.id)}
											aria-label={`Kids can pick ${modelName(o.id, o)}`}
											title="Whether kids can pick this model"
											onClick={(e) => {
												e.preventDefault();
												toggleKid(o.id);
											}}
											style={{
												border: `1px solid ${C.line}`,
												background: (kidModels ?? picked).includes(o.id)
													? C.wash
													: "transparent",
												color: (kidModels ?? picked).includes(o.id)
													? C.ink
													: C.quiet,
												textDecoration: (kidModels ?? picked).includes(o.id)
													? "none"
													: "line-through",
												borderRadius: 8,
												fontSize: 12,
												fontWeight: 600,
												padding: "3px 8px",
												cursor: "pointer",
											}}
										>
											Kids
										</button>
									)}
								</label>
							);
						})}
					</div>
				</div>
			) : null}
			<label style={label}>
				Kids' daily cap, in tokens (optional)
				<input
					style={{ ...field, display: "block", maxWidth: 220 }}
					inputMode="numeric"
					value={kidCap}
					onChange={(e) => setKidCap(e.target.value)}
					placeholder="No cap"
				/>
				<span style={help}>
					Each kid can use this many tokens a day on this API, counted by Quill.
					After that their chats here pause until tomorrow, and the home server
					still works. A short chat is a few thousand tokens. To keep kids off a
					model altogether, switch off Kids next to it in the list above.
				</span>
			</label>
			<label style={label}>
				Room for one chat, in tokens (optional)
				<input
					style={{ ...field, display: "block", maxWidth: 220 }}
					inputMode="numeric"
					value={ctx}
					onChange={(e) => setCtx(e.target.value)}
					placeholder={kind === "openai" ? "32768" : "What the model allows"}
				/>
				<span style={help}>
					Long chats are trimmed to fit.{" "}
					{kind === "openai"
						? "Leave it empty for 32,768, or what the API says."
						: "Leave it empty to use each model's own size."}
				</span>
			</label>
			{error && (
				<p role="alert" style={{ ...errText, marginBottom: 12 }}>
					{error}
				</p>
			)}
			<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
				<button
					type="button"
					style={dark}
					onClick={save}
					disabled={busy !== null || !name.trim() || !address.trim()}
				>
					{busy === "save" ? "Saving…" : "Save"}
				</button>
				<button
					type="button"
					style={light}
					onClick={onDone}
					disabled={busy !== null}
				>
					Cancel
				</button>
				{existing && (
					<button
						type="button"
						style={{
							...light,
							marginLeft: "auto",
							color: "var(--q-c-b42318)",
						}}
						onClick={remove}
						disabled={busy !== null}
					>
						{busy === "remove" ? "Removing…" : "Remove"}
					</button>
				)}
			</div>
		</section>
	);
}
