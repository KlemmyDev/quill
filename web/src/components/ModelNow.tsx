import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "#/lib/api";
import { type History, type HistoryItem, modelApi } from "#/lib/model";
import { C } from "./shell";

const card = {
	border: `1px solid ${C.line}`,
	borderRadius: 16,
	padding: "16px 18px",
	boxSizing: "border-box",
} as const;

function since(t: number) {
	const s = Math.max(0, Math.floor(Date.now() / 1000) - t);
	return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m`;
}

/** Who's using each of the model's chats right now, and today's activity. */
export function ModelNow() {
	const { data } = useQuery({
		queryKey: ["model-now"],
		queryFn: modelApi.now,
		refetchInterval: 3000,
	});
	if (!data) return null;
	const free = Math.max(0, data.total - data.holders.length);
	const max = Math.max(1, ...data.today);
	const total = data.today.reduce((a, b) => a + b, 0);
	const busiest = data.today.indexOf(Math.max(...data.today));
	const hour = (h: number) =>
		h === 0
			? "midnight"
			: h === 12
				? "noon"
				: h < 12
					? `${h}am`
					: `${h - 12}pm`;
	const nowH = new Date().getHours();
	return (
		<div
			className="q-model-now"
			style={{
				display: "grid",
				gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
				gap: 14,
			}}
		>
			<section style={card} aria-label="Right now">
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "baseline",
						marginBottom: 10,
					}}
				>
					<b style={{ fontSize: 16, fontWeight: 600 }}>Right now</b>
					<span
						style={{
							fontSize: 13,
							color: data.waiting ? "var(--q-c-9a5b13)" : C.quiet,
						}}
					>
						{data.waiting ? `${data.waiting} waiting` : "Nobody waiting"}
					</span>
				</div>
				<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
					{data.holders.map((h) => (
						<div
							key={`${h.since}-${h.name ?? "quill"}-${h.what}`}
							className="q-rise"
							style={{
								display: "flex",
								alignItems: "center",
								gap: 10,
								background: C.paper,
								borderRadius: 12,
								padding: "9px 11px",
							}}
						>
							<span
								aria-hidden="true"
								style={{
									width: 28,
									height: 28,
									borderRadius: 99,
									flex: "none",
									display: "grid",
									placeItems: "center",
									fontSize: 13,
									fontWeight: 700,
									color: h.name
										? "#fff" /* theme: keep (white on a person's colour) */
										: C.quiet,
									background: h.name ? (h.color ?? C.ink) : "var(--q-c-ecece8)",
								}}
							>
								{h.name ? h.name.slice(0, 1).toUpperCase() : "Q"}
							</span>
							<span style={{ flex: 1, minWidth: 0, fontSize: 14 }}>
								<b style={{ fontWeight: 600 }}>{h.name ?? "Quill"}</b>
								<span style={{ color: C.quiet }}> · </span>
								<span
									style={{
										color: C.ink2,
										whiteSpace: "nowrap",
										overflow: "hidden",
										textOverflow: "ellipsis",
									}}
								>
									{h.what}
								</span>
							</span>
							<span
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: 6,
									fontSize: 12.5,
									color: "var(--q-c-1f7a45)",
									flex: "none",
								}}
							>
								<span className="q-pulse-dot" />
								{since(h.since)}
							</span>
						</div>
					))}
					{Array.from({ length: free }, (_, i) => (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: identical empty rows
							key={i}
							style={{
								border: `1px dashed ${C.line}`,
								borderRadius: 12,
								padding: "9px 11px",
								fontSize: 14,
								color: C.quiet,
							}}
						>
							Free
						</div>
					))}
				</div>
			</section>
			<section style={card} aria-label="Today">
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "baseline",
						marginBottom: 10,
					}}
				>
					<b style={{ fontSize: 16, fontWeight: 600 }}>Today</b>
					<span style={{ fontSize: 13, color: C.quiet }}>
						{total
							? `${total} ${total === 1 ? "reply" : "replies"} · busiest ${hour(busiest)}`
							: "No replies yet"}
					</span>
				</div>
				<div
					role="img"
					aria-label={`Replies by hour today: ${total} in all`}
					style={{
						display: "flex",
						alignItems: "flex-end",
						gap: 3,
						height: 96,
					}}
				>
					{data.today.map((n, h) => (
						<span
							// biome-ignore lint/suspicious/noArrayIndexKey: one bar per hour
							key={h}
							title={`${hour(h)}: ${n}`}
							style={{
								flex: 1,
								height: `${Math.max(n ? 8 : 3, (n / max) * 100)}%`,
								borderRadius: 3,
								background:
									h > nowH
										? "var(--q-c-f1f1ee)"
										: n
											? h === nowH
												? C.ink
												: "var(--q-c-8a8a84)"
											: "var(--q-c-e4e4df)",
								transition: "height .4s var(--q-ease)",
							}}
						/>
					))}
				</div>
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						fontSize: 11.5,
						color: C.quiet,
						marginTop: 6,
					}}
				>
					<span>midnight</span>
					<span>6am</span>
					<span>noon</span>
					<span>6pm</span>
					<span>11pm</span>
				</div>
			</section>
		</div>
	);
}

function what(c: HistoryItem["settings"], now?: HistoryItem["settings"]) {
	const out: string[] = [];
	if (!now || c.base_url !== now.base_url) out.push(c.base_url);
	if (!now || c.model !== now.model) out.push(c.model || "the loaded model");
	if (!now || c.parallel !== now.parallel)
		out.push(`${c.parallel} ${c.parallel === 1 ? "chat" : "chats"} at once`);
	if (!now || c.ctx_size !== now.ctx_size)
		out.push(
			c.ctx_size
				? `${c.ctx_size.toLocaleString()} memory`
				: "memory from llama.cpp",
		);
	return out;
}

/**
 * When the model stops answering after a settings change, offer the
 * settings it last answered with.
 */
export function RollbackBanner({
	running,
	now,
}: {
	running: boolean | undefined;
	now: HistoryItem["settings"] | undefined;
}) {
	const qc = useQueryClient();
	const { data } = useQuery<History>({
		queryKey: ["model-history"],
		queryFn: modelApi.history,
	});
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const good = data?.good;
	if (running !== false || !good || !now) return null;
	const diff = what(good.settings, now);
	async function go() {
		setBusy(true);
		setError(null);
		try {
			const m = await modelApi.rollback();
			qc.setQueryData(["model-settings"], m);
			void qc.invalidateQueries({ queryKey: ["status"] });
			void qc.invalidateQueries({ queryKey: ["model-history"] });
			void qc.invalidateQueries({ queryKey: ["model-stats"] });
			void qc.invalidateQueries({ queryKey: ["model-list"] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<section
			className="q-rise"
			style={{
				background: "var(--q-c-fdf3f1)",
				borderRadius: 16,
				padding: "16px 18px",
				display: "flex",
				gap: 14,
				alignItems: "center",
				flexWrap: "wrap",
			}}
		>
			<div style={{ flex: 1, minWidth: 240 }}>
				<b style={{ fontSize: 16, fontWeight: 600 }}>
					The model stopped answering after a settings change
				</b>
				<p style={{ margin: "4px 0 0", fontSize: 14, color: C.ink2 }}>
					It last worked{" "}
					{new Date(good.at * 1000).toLocaleString(undefined, {
						weekday: "short",
						hour: "numeric",
						minute: "2-digit",
					})}{" "}
					with {diff.join(", ")}. Going back changes only how Quill reaches the
					model.
				</p>
				{error && (
					<p
						role="alert"
						style={{
							margin: "6px 0 0",
							fontSize: 13.5,
							color: "var(--q-c-b42318)",
						}}
					>
						{error}
					</p>
				)}
			</div>
			<button
				type="button"
				onClick={go}
				disabled={busy}
				className="q-btn"
				style={{
					background: C.ink,
					color: "var(--q-c-ffffff)",
					border: 0,
					borderRadius: 12,
					padding: "0 18px",
					minHeight: 44,
					fontSize: 14,
					fontWeight: 600,
					cursor: "pointer",
				}}
			>
				{busy ? "Going back…" : "Go back to the settings that worked"}
			</button>
		</section>
	);
}

/** The last few changes to how Quill reaches the model. */
export function SettingsHistory() {
	const { data } = useQuery<History>({
		queryKey: ["model-history"],
		queryFn: modelApi.history,
	});
	if (!data?.changes.length) return null;
	return (
		<details style={{ ...card, padding: "12px 18px" }}>
			<summary
				style={{
					cursor: "pointer",
					fontSize: 15,
					fontWeight: 600,
					minHeight: 32,
					display: "flex",
					alignItems: "center",
				}}
			>
				Recent changes
			</summary>
			<ul
				style={{
					listStyle: "none",
					margin: "8px 0 0",
					padding: 0,
					display: "flex",
					flexDirection: "column",
					gap: 8,
				}}
			>
				{data.changes.map((c) => (
					<li key={c.at} style={{ fontSize: 13.5, color: C.ink2 }}>
						<span style={{ color: C.quiet }}>
							{new Date(c.at * 1000).toLocaleString(undefined, {
								month: "short",
								day: "numeric",
								hour: "numeric",
								minute: "2-digit",
							})}
						</span>{" "}
						· {c.by} changed it from {what(c.settings).join(", ")}
					</li>
				))}
			</ul>
		</details>
	);
}
