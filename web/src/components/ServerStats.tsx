import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { request } from "#/lib/api";
import { C } from "./shell";

/**
 * The model server's own numbers, for the admin's model page. Everything is
 * read from llama-server's HTTP API, so it is the same whether llama.cpp runs
 * on Windows, a Mac or Linux. Parts the server doesn't share are left out.
 */

type Timings = {
	prompt_tps: number | null;
	gen_tps: number | null;
	prompt_n: number | null;
	gen_n: number | null;
	cached_n: number | null;
	at: number;
};

export type ServerStatsData = {
	reachable: boolean;
	error: string | null;
	model: {
		id: string;
		size_bytes: number | null;
		n_params: number | null;
		n_ctx_train: number | null;
	} | null;
	build: string | null;
	ctx_per_slot: number | null;
	/** Whether the model can look at pictures; null when llama.cpp doesn't say. */
	vision: boolean | null;
	slots:
		| {
				id: number;
				busy: boolean;
				n_ctx: number | null;
				decoded: number | null;
		  }[]
		| null;
	metrics: {
		prompt_tps: number | null;
		gen_tps: number | null;
		prompt_tokens_total: number | null;
		gen_tokens_total: number | null;
		requests_processing: number | null;
		requests_deferred: number | null;
		kv_cache_usage: number | null;
		kv_cache_tokens: number | null;
	} | null;
	last_reply: Timings | null;
};

export function ServerStats() {
	const { data, isLoading } = useQuery({
		queryKey: ["model-stats"],
		queryFn: () => request<ServerStatsData>("GET", "/admin/model/stats"),
		refetchInterval: 5_000,
	});

	const m = data?.metrics;
	const last = data?.last_reply;
	const gen = last?.gen_tps ?? m?.gen_tps ?? null;
	const read = last?.prompt_tps ?? m?.prompt_tps ?? null;
	const speedNote = last
		? `last reply, ${ago(last.at)}`
		: m?.gen_tps
			? "average since llama.cpp started"
			: "shows after the next reply";

	return (
		<section
			aria-labelledby="q-server-stats"
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 16,
				padding: "16px 18px",
				boxSizing: "border-box",
			}}
		>
			<div
				style={{
					display: "flex",
					alignItems: "baseline",
					justifyContent: "space-between",
					gap: 12,
					flexWrap: "wrap",
				}}
			>
				<h2
					id="q-server-stats"
					style={{ margin: 0, fontSize: 17, fontWeight: 600, color: C.ink }}
				>
					Model server
				</h2>
				<span style={{ fontSize: 13, color: C.quiet }}>
					{data?.build ? `llama.cpp ${data.build}` : "llama.cpp"}
					{data?.vision === true
						? " · sees pictures"
						: data?.vision === false
							? " · can't see pictures (needs --mmproj)"
							: ""}{" "}
					· updates every few seconds
				</span>
			</div>

			{isLoading ? (
				<p style={{ margin: "14px 0 2px", color: C.quiet, fontSize: 14 }}>
					Asking the model server…
				</p>
			) : !data?.reachable ? (
				<p
					style={{
						margin: "14px 0 2px",
						color: "var(--q-c-912018)",
						fontSize: 14,
					}}
				>
					{data?.error ?? "Can't reach the model server."}
				</p>
			) : (
				<>
					<div
						className="q-cards q-stat-grid"
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
							gap: 20,
							marginTop: 16,
						}}
					>
						<Figure
							value={gen != null ? gen.toFixed(gen < 10 ? 1 : 0) : "–"}
							unit="tokens/s"
							label="Writing speed"
							note={speedNote}
						/>
						<Figure
							value={read != null ? compact(read) : "–"}
							unit="tokens/s"
							label="Reading speed"
							note={
								last?.cached_n
									? `${compact(last.cached_n)} tokens reused from cache`
									: "how fast it takes in a chat"
							}
						/>
						<Figure
							value={
								data.model?.size_bytes != null
									? (data.model.size_bytes / 1024 ** 3).toFixed(1)
									: "–"
							}
							unit="GB"
							label="Model weights"
							note="about this much GPU memory, plus each chat's context"
						/>
						<Figure
							value={
								data.model?.n_params != null ? params(data.model.n_params) : "–"
							}
							label="Parameters"
							note={
								data.model?.n_ctx_train
									? `trained for ${compact(data.model.n_ctx_train)} tokens of context`
									: (data.model?.id ?? "")
							}
						/>
					</div>

					<Slots data={data} />

					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							gap: 6,
							marginTop: 14,
						}}
					>
						{m ? (
							<>
								{m.prompt_tokens_total != null && (
									<Pill>
										{compact(m.prompt_tokens_total)} tokens read since start
									</Pill>
								)}
								{m.gen_tokens_total != null && (
									<Pill>
										{compact(m.gen_tokens_total)} tokens written since start
									</Pill>
								)}
								{m.requests_deferred != null && m.requests_deferred > 0 && (
									<Pill>{m.requests_deferred} waiting inside llama.cpp</Pill>
								)}
								{m.kv_cache_usage != null && (
									<Pill>
										Context cache {Math.round(m.kv_cache_usage * 100)}% full
									</Pill>
								)}
							</>
						) : (
							<span style={{ fontSize: 13, color: C.quiet }}>
								Start llama-server with{" "}
								<code style={{ fontFamily: C.mono, fontSize: 12.5 }}>
									--metrics
								</code>{" "}
								to add totals and average speeds.
							</span>
						)}
					</div>
					<p style={{ margin: "10px 0 0", fontSize: 12.5, color: C.quiet }}>
						llama.cpp doesn't report free RAM or VRAM, so the weights size is
						the best guide to how much memory the model takes.
					</p>
				</>
			)}
		</section>
	);
}

function Slots({ data }: { data: ServerStatsData }) {
	const slots = data.slots;
	return (
		<div
			style={{
				marginTop: 18,
				paddingTop: 14,
				borderTop: "1px solid var(--q-c-f0f0ec)",
			}}
		>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					gap: 12,
					fontSize: 13,
					color: C.quiet,
					marginBottom: 8,
				}}
			>
				<span>Chat slots in llama.cpp</span>
				{slots && (
					<span>
						{slots.filter((s) => s.busy).length} of {slots.length} busy
						{data.ctx_per_slot
							? ` · ${compact(data.ctx_per_slot)} tokens each`
							: ""}
					</span>
				)}
			</div>
			{slots ? (
				<div
					style={{
						display: "grid",
						gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
						gap: 8,
					}}
				>
					{slots.map((s) => (
						<div
							key={s.id}
							className={s.busy ? "q-slot q-slot-busy" : "q-slot"}
							style={{
								position: "relative",
								overflow: "hidden",
								border: `1px solid ${s.busy ? "var(--q-c-cdebd9)" : C.line}`,
								background: s.busy ? "var(--q-c-eaf7f0)" : C.paper,
								borderRadius: 12,
								padding: "9px 12px",
								fontSize: 13.5,
								color: C.ink,
								display: "flex",
								alignItems: "center",
								gap: 8,
							}}
						>
							<span
								aria-hidden="true"
								style={{
									width: 8,
									height: 8,
									borderRadius: "50%",
									background: s.busy
										? "var(--q-c-2f9e6a)"
										: "var(--q-c-c9c9c3)",
									flex: "none",
								}}
							/>
							<span style={{ fontWeight: 600 }}>Slot {s.id + 1}</span>
							<span style={{ color: C.quiet, marginLeft: "auto" }}>
								{s.busy
									? s.decoded
										? `${compact(s.decoded)} written`
										: "working"
									: "free"}
							</span>
						</div>
					))}
				</div>
			) : (
				<span style={{ fontSize: 13, color: C.quiet }}>
					This server doesn't share its slots (it may be running with{" "}
					<code style={{ fontFamily: C.mono, fontSize: 12.5 }}>--no-slots</code>
					, or behind a proxy).
				</span>
			)}
		</div>
	);
}

function Figure({
	value,
	unit,
	label,
	note,
}: {
	value: ReactNode;
	unit?: string;
	label: string;
	note?: string;
}) {
	return (
		<div style={{ minWidth: 0 }}>
			<div style={{ fontSize: 13, color: C.quiet }}>{label}</div>
			<div
				style={{
					fontFamily: C.serif,
					fontSize: 34,
					lineHeight: 1.1,
					margin: "2px 0 2px",
					whiteSpace: "nowrap",
				}}
			>
				{value}
				{unit && value !== "–" && (
					<span
						style={{
							fontFamily: "inherit",
							fontSize: 15,
							color: C.quiet,
							marginLeft: 5,
						}}
					>
						{unit}
					</span>
				)}
			</div>
			{note && (
				<div style={{ fontSize: 12.5, color: C.quiet, lineHeight: 1.35 }}>
					{note}
				</div>
			)}
		</div>
	);
}

function Pill({ children }: { children: ReactNode }) {
	return (
		<span
			style={{
				fontSize: 13,
				background: "var(--q-c-f1f0ec)",
				borderRadius: 999,
				padding: "4px 10px",
			}}
		>
			{children}
		</span>
	);
}

/** 1.3M, 41K, 812: the same letters whatever the browser's language. */
function compact(n: number) {
	const f = (x: number) => x.toFixed(x < 10 ? 1 : 0).replace(/\.0$/, "");
	if (n >= 1e9) return `${f(n / 1e9)}B`;
	if (n >= 1e6) return `${f(n / 1e6)}M`;
	if (n >= 1e3) return `${f(n / 1e3)}K`;
	return String(Math.round(n));
}

function params(n: number) {
	if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`;
	return `${Math.round(n / 1e6)}M`;
}

function ago(unix: number) {
	const s = Date.now() / 1000 - unix;
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	return `${Math.round(s / 86400)} days ago`;
}
