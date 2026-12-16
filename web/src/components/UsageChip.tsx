import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscape, usePresence } from "#/lib/motion";
import {
	findRef,
	type Meter,
	type Mine,
	modelName,
	type Provider,
	providersApi,
	source,
	tokens,
	usd,
} from "#/lib/providers";
import { SourceChip } from "./ModelPicker";
import { C } from "./shell";

/** "in 3h 20m", "in 2 days". */
function resets(at: string | null) {
	if (!at) return null;
	const ms = new Date(at).getTime() - Date.now();
	if (!Number.isFinite(ms) || ms <= 0) return "soon";
	const m = Math.round(ms / 60_000);
	if (m < 60) return `in ${m}m`;
	const h = Math.floor(m / 60);
	if (h < 48) return `in ${h}h ${m % 60}m`;
	return `in ${Math.round(h / 24)} days`;
}

function highest(m: Mine) {
	if (m.allowance?.ok !== true) return null;
	const a = m.allowance;
	const all = [a.rolling, a.weekly, a.monthly]
		.map((x) => x.percent)
		.filter((n): n is number => n != null);
	return all.length ? Math.max(...all) : null;
}

/** The few words on the chip. */
function summary(p: Provider | null, m: Mine | undefined) {
	if (!p || p.local) return "Unlimited";
	if (!m) return "…";
	if (m.cap != null)
		return `${tokens(Math.max(0, m.cap - m.today.tokens))} left today`;
	const pct = highest(m);
	if (pct != null) return `${pct}% used`;
	if (m.today.cost_usd > 0) return `${usd(m.today.cost_usd)} today`;
	return `${tokens(m.today.tokens)} today`;
}

function Bar({
	label,
	pct,
	note,
}: {
	label: string;
	pct: number;
	note?: string | null;
}) {
	const p = Math.max(0, Math.min(100, pct));
	return (
		<div style={{ marginTop: 10 }}>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					fontSize: 13,
					color: C.ink,
				}}
			>
				<span>{label}</span>
				<span style={{ fontVariantNumeric: "tabular-nums" }}>
					{Math.round(p)}%
				</span>
			</div>
			<div
				aria-hidden="true"
				style={{
					height: 6,
					borderRadius: 999,
					background: C.wash,
					marginTop: 4,
					overflow: "hidden",
				}}
			>
				<div
					style={{
						width: `${p}%`,
						height: "100%",
						borderRadius: 999,
						background: p >= 90 ? "var(--q-c-b25b14)" : C.ink3,
					}}
				/>
			</div>
			{note && (
				<div style={{ fontSize: 12, color: C.quiet, marginTop: 3 }}>{note}</div>
			)}
		</div>
	);
}

function meter(label: string, m: Meter) {
	if (m.percent == null) return null;
	const r = resets(m.resets_at);
	return (
		<Bar key={label} label={label} pct={m.percent} note={r && `Resets ${r}`} />
	);
}

/**
 * Next to the model button: where this chat's model runs and how much is left.
 * The home server and other computers at home are unlimited. Cloud APIs show
 * your use today, a kid's daily cap, or OpenCode Go's allowance.
 */
export function UsageChip({ value, busy }: { value: string; busy?: boolean }) {
	const providers = useQuery({
		queryKey: ["providers"],
		queryFn: providersApi.list,
		staleTime: 60_000,
	});
	const found = findRef(providers.data, value);
	const p = found?.provider ?? null;
	const cloud = !!p && !p.local;
	const mine = useQuery({
		queryKey: ["provider-mine", p?.id],
		queryFn: () => providersApi.mine(p?.id ?? ""),
		enabled: cloud,
		staleTime: 30_000,
	});
	// Check again when a reply finishes.
	const wasBusy = useRef(busy);
	useEffect(() => {
		if (wasBusy.current && !busy && cloud) void mine.refetch();
		wasBusy.current = busy;
	}, [busy, cloud, mine]);

	const [open, setOpen] = useState(false);
	const [phone, setPhone] = useState(false);
	const box = useRef<HTMLSpanElement>(null);
	const { mounted, state } = usePresence(open, 180);
	useEscape(open, () => setOpen(false));
	useEffect(() => {
		if (!open) return;
		const h = (e: PointerEvent) => {
			const t = e.target as Element;
			if (box.current?.contains(t) || t.closest?.("[data-usage-pop]")) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", h);
		return () => document.removeEventListener("pointerdown", h);
	}, [open]);

	// Like the model button, only shown once there's another API to pick.
	if (!(providers.data ?? []).some((x) => x.models.length > 0)) return null;

	const label = source(p);
	const text = summary(p, mine.data);
	const m = mine.data;
	const a = m?.allowance;

	const body = !cloud ? (
		<p
			style={{
				margin: "8px 0 0",
				fontSize: 13.5,
				color: C.ink2,
				lineHeight: 1.45,
			}}
		>
			{p ? `Runs on ${p.name}, on your network.` : "Runs on your home server."}{" "}
			No limits and nothing to pay.
		</p>
	) : !m ? (
		<p style={{ margin: "8px 0 0", fontSize: 13.5, color: C.quiet }}>
			{mine.isError ? "Couldn't load usage." : "Loading…"}
		</p>
	) : (
		<>
			{m.cap != null && (
				<Bar
					label="Your daily allowance"
					pct={(m.today.tokens / Math.max(1, m.cap)) * 100}
					note={`${tokens(m.today.tokens)} of ${tokens(m.cap)} tokens. Starts again tomorrow.`}
				/>
			)}
			{a?.ok === true && (
				<>
					{meter("Next 5 hours", a.rolling)}
					{meter("This week", a.weekly)}
					{meter("This month", a.monthly)}
				</>
			)}
			{a && a.ok === false && (
				<p style={{ margin: "10px 0 0", fontSize: 13, color: C.quiet }}>
					Plan allowance: {a.error}
				</p>
			)}
			<div
				style={{
					marginTop: 12,
					paddingTop: 10,
					borderTop: `1px solid ${C.line}`,
					fontSize: 13,
					color: C.ink2,
					lineHeight: 1.5,
				}}
			>
				<div style={{ fontWeight: 600, color: C.ink }}>You today</div>
				{m.today.replies} {m.today.replies === 1 ? "reply" : "replies"} ·{" "}
				{tokens(m.today.tokens)} tokens
				{m.today.cost_usd > 0
					? ` · ${usd(m.today.cost_usd)}`
					: m.go && m.today.list_cost_usd > 0
						? ` · covered by Go (${usd(m.today.list_cost_usd)} at pay-as-you-go prices)`
						: ""}
			</div>
		</>
	);

	const pop = (
		<div
			data-usage-pop
			role="dialog"
			aria-label="Usage"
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
							padding: "18px 20px max(20px, env(safe-area-inset-bottom))",
							boxShadow: "0 -12px 40px -10px rgba(20,20,30,.25)",
						}
					: {
							position: "absolute",
							bottom: "calc(100% + 10px)",
							left: 0,
							zIndex: 40,
							width: 280,
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 18,
							padding: "14px 16px",
							boxShadow:
								"0 18px 40px -12px rgba(20,20,30,.22), 0 2px 6px rgba(20,20,30,.06)",
							transformOrigin: "bottom left",
						}
			}
		>
			<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
				<span
					style={{ fontWeight: 600, fontSize: 14.5, color: C.ink, flex: 1 }}
				>
					{found
						? modelName(found.model, found.provider.model_info[found.model])
						: "Home server"}
				</span>
				<SourceChip label={label} cloud={cloud} />
			</div>
			{body}
		</div>
	);

	return (
		<span ref={box} style={{ position: "relative", display: "inline-flex" }}>
			<button
				type="button"
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label={`${label}: ${text}. Show usage`}
				title="Where this chat's model runs, and how much is left"
				onClick={() => {
					setPhone(window.matchMedia("(max-width: 640px)").matches);
					setOpen(!open);
					if (!open && cloud) void mine.refetch();
				}}
				className="q-btn"
				style={{
					display: "flex",
					alignItems: "center",
					gap: 7,
					border: `1px solid ${open ? C.ink : C.line}`,
					background: open ? C.wash : "var(--q-c-ffffff)",
					borderRadius: 999,
					padding: "0 10px 0 6px",
					minHeight: 36,
					fontSize: 13,
					color: C.ink2,
					cursor: "pointer",
					font: "inherit",
					whiteSpace: "nowrap",
					flex: "none",
					transition: "border-color .15s, background .15s",
				}}
			>
				<span className="q-usage-src" style={{ display: "inline-flex" }}>
					<SourceChip label={label} cloud={cloud} />
				</span>
				<span style={{ fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
					{text}
				</span>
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
								{pop}
							</>,
							document.body,
						)
					: pop)}
		</span>
	);
}
