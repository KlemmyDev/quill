import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Toggle } from "#/components/Connectors";
import { ModelHeader } from "#/components/ModelHeader";
import { C } from "#/components/shell";
import {
	ApiError,
	api,
	type ModelSettings,
	type ReplyStyle,
	type ServerFlags,
	type Thinking,
} from "#/lib/api";
import { command, estimate, gb, modelApi, perChat, words } from "#/lib/model";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/model_/performance")({
	component: PerformancePage,
});

type Draft = {
	parallel: number;
	ctx: number;
	thinking: Thinking;
	reply_style: ReplyStyle;
	flags: ServerFlags;
};

const CTX = [8192, 16384, 32768, 65536, 131072];

function draftOf(s: ModelSettings): Draft {
	return {
		parallel: s.parallel,
		ctx: perChat(s),
		thinking: s.thinking,
		reply_style: s.reply_style,
		flags: s.flags,
	};
}

const card = {
	border: `1px solid ${C.line}`,
	borderRadius: 16,
	padding: "16px 18px",
	boxSizing: "border-box",
} as const;

function PerformancePage() {
	const qc = useQueryClient();
	const { data: s } = useQuery({
		queryKey: ["model-settings"],
		queryFn: api.modelSettings,
	});
	const { data: models } = useQuery({
		queryKey: ["model-list"],
		queryFn: modelApi.models,
	});
	const { data: status } = useQuery({
		queryKey: ["status"],
		queryFn: api.status,
		refetchInterval: 10_000,
	});
	const [d, setD] = useState<Draft | null>(null);
	const [busy, setBusy] = useState(false);
	const [saved, setSaved] = useState(false);
	const [copied, setCopied] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (s && !d) setD(draftOf(s));
	}, [s, d]);
	if (!s || !d)
		return <main className="q-pad" style={{ padding: "26px 40px" }} />;

	const meta = models?.find((m) => m.id === s.model) ?? models?.[0];
	const maxCtx = meta?.n_ctx_train ?? 131072;
	const fit = estimate(meta, d.ctx, d.parallel, d.flags, s.gpu_gb);
	const dirty = JSON.stringify(d) !== JSON.stringify(draftOf(s));
	const cmd = command(
		meta?.id ?? s.model,
		{ parallel: d.parallel, flags: d.flags },
		d.ctx,
		s.has_api_key,
	);
	const server = status?.detail?.server;
	// What llama.cpp is actually running with, if it says.
	const live =
		server?.ctx_per_slot && server.total_slots
			? { ctx: server.ctx_per_slot, parallel: server.total_slots }
			: null;
	const mismatch =
		live && (live.ctx !== perChat(s) || live.parallel !== s.parallel);
	const set = (p: Partial<Draft>) => {
		setSaved(false);
		setD({ ...d, ...p });
	};

	async function save() {
		if (!d) return;
		setBusy(true);
		setError(null);
		try {
			const m = await api.saveModelSettings({
				parallel: d.parallel,
				ctx_size: d.ctx * d.parallel,
				thinking: d.thinking,
				reply_style: d.reply_style,
				flags: d.flags,
			});
			qc.setQueryData(["model-settings"], m);
			setD(draftOf(m));
			setSaved(true);
			void qc.invalidateQueries({ queryKey: ["status"] });
			void qc.invalidateQueries({ queryKey: ["model-history"] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	}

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
			<ModelHeader tab="/settings/model/performance" />
			<div
				className="q-perf-grid"
				style={{
					display: "grid",
					gridTemplateColumns: "minmax(0, 1.25fr) minmax(0, 1fr)",
					gap: 14,
					alignItems: "start",
				}}
			>
				<div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
					<Setting
						title="Chats at once"
						hint="When all are busy, the next person waits a few seconds and sees “You're next”."
					>
						<Segments
							label="Chats at once"
							value={d.parallel}
							options={[1, 2, 3, 4, 5, 6].map((n) => ({
								value: n,
								label: String(n),
							}))}
							onChange={(parallel) => set({ parallel })}
						/>
					</Setting>
					<Setting
						title="Memory per chat"
						right={
							<span style={{ fontFamily: C.serif, fontSize: 24 }}>
								{d.ctx.toLocaleString()}
							</span>
						}
						hint={`About ${words(d.ctx)} words before a chat starts summing up its beginning.`}
					>
						<Segments
							label="Memory per chat"
							value={d.ctx}
							options={CTX.map((c) => ({
								value: c,
								label: `${c / 1024}k`,
								disabled: c > maxCtx,
							}))}
							onChange={(ctx) => set({ ctx })}
						/>
					</Setting>
					<Setting
						title="Thinking"
						hint={
							d.thinking === "auto"
								? "The model decides. People can still pick a level in the message box."
								: d.thinking === "off"
									? "Answers straight away unless someone picks a level. Fastest."
									: "Thinks before every answer unless someone picks Fast. Slower, more careful."
						}
					>
						<Segments
							label="Thinking"
							value={d.thinking}
							options={[
								{ value: "off", label: "Off" },
								{ value: "auto", label: "Auto" },
								{ value: "on", label: "On" },
							]}
							onChange={(thinking) => set({ thinking })}
						/>
					</Setting>
					<Setting
						title="Reply style"
						hint={
							d.reply_style === "precise"
								? "Steadier, more predictable answers. Good for homework and code."
								: d.reply_style === "creative"
									? "More varied and playful. Good for stories and ideas."
									: "The model's own default."
						}
					>
						<Segments
							label="Reply style"
							value={d.reply_style}
							options={[
								{ value: "precise", label: "Precise" },
								{ value: "balanced", label: "Balanced" },
								{ value: "creative", label: "Creative" },
							]}
							onChange={(reply_style) => set({ reply_style })}
						/>
					</Setting>
					<section style={card}>
						<b style={{ fontSize: 15, fontWeight: 600 }}>llama.cpp options</b>
						<p style={{ margin: "2px 0 6px", fontSize: 13, color: C.quiet }}>
							These change the command below and the estimate.
						</p>
						{(
							[
								[
									"flash_attn",
									"Flash attention",
									"Faster, and uses less memory",
								],
								[
									"kv_q8",
									"Squeeze chat memory to 8-bit",
									"About half the size, barely noticeable",
								],
								[
									"all_gpu",
									"Keep the whole model on the graphics card",
									"Much faster when it fits",
								],
							] as const
						).map(([k, t, h]) => (
							<div
								key={k}
								style={{
									display: "flex",
									alignItems: "center",
									gap: 10,
									padding: "6px 0",
								}}
							>
								<div style={{ flex: 1 }}>
									<div style={{ fontSize: 14.5 }}>{t}</div>
									<div style={{ fontSize: 12.5, color: C.quiet }}>{h}</div>
								</div>
								<Toggle
									on={d.flags[k]}
									label={t}
									onChange={(v) => set({ flags: { ...d.flags, [k]: v } })}
								/>
							</div>
						))}
					</section>
				</div>
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 14,
						position: "sticky",
						top: 16,
					}}
				>
					<FitCard fit={fit} gpu={s.gpu_gb} parallel={d.parallel} />
					<section style={card}>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
							}}
						>
							<b style={{ fontSize: 15, fontWeight: 600 }}>
								Start llama.cpp with
							</b>
							<button
								type="button"
								className="q-btn"
								style={{ ...light, minHeight: 34, fontSize: 13 }}
								onClick={() => {
									void navigator.clipboard?.writeText(
										cmd.replace(/ \\\n {2}/g, " "),
									);
									setCopied(true);
									setTimeout(() => setCopied(false), 1600);
								}}
							>
								{copied ? "Copied" : "Copy"}
							</button>
						</div>
						<pre
							className="q-fixed"
							style={{
								margin: "10px 0 0",
								background: "var(--q-c-1a1a18)",
								color: "var(--q-c-e8e8e2)",
								borderRadius: 12,
								padding: "12px 14px",
								fontSize: 12.5,
								lineHeight: 1.55,
								whiteSpace: "pre-wrap",
								overflowWrap: "anywhere",
							}}
						>
							{cmd}
						</pre>
						<p style={{ margin: "8px 0 0", fontSize: 12.5, color: C.quiet }}>
							Quill can't restart llama.cpp on the other computer. After saving,
							restart llama-server there with this command. The model file name
							may need its folder in front.
						</p>
					</section>
				</div>
			</div>
			{mismatch && live && (
				<p
					className="q-rise"
					style={{
						margin: 0,
						background: "var(--q-c-fdf4e7)",
						color: "var(--q-c-7a4a12)",
						borderRadius: 12,
						padding: "10px 14px",
						fontSize: 14,
					}}
				>
					llama.cpp is still running with {live.parallel}{" "}
					{live.parallel === 1 ? "chat" : "chats"} of{" "}
					{live.ctx.toLocaleString()} memory each. Restart it with the command
					above so it matches.
				</p>
			)}
			{error && (
				<p
					role="alert"
					style={{ margin: 0, color: "var(--q-c-b42318)", fontSize: 14 }}
				>
					{error}
				</p>
			)}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					flexWrap: "wrap",
				}}
			>
				<button
					type="button"
					className="q-btn"
					disabled={!dirty || busy}
					onClick={save}
					style={{ ...dark, opacity: !dirty || busy ? 0.45 : 1 }}
				>
					{busy ? "Saving…" : "Save"}
				</button>
				<button
					type="button"
					className="q-btn"
					disabled={!dirty || busy}
					onClick={() => setD(draftOf(s))}
					style={{ ...light, opacity: !dirty || busy ? 0.45 : 1 }}
				>
					Undo changes
				</button>
				{saved && !dirty && (
					<output style={{ fontSize: 14, color: "var(--q-c-1c7a45)" }}>
						Saved. Chats use it straight away.
					</output>
				)}
			</div>
		</main>
	);
}

function Setting({
	title,
	hint,
	right,
	children,
}: {
	title: string;
	hint?: string;
	right?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section style={card}>
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					alignItems: "baseline",
					gap: 8,
					marginBottom: 10,
				}}
			>
				<b style={{ fontSize: 15, fontWeight: 600 }}>{title}</b>
				{right}
			</div>
			{children}
			{hint && (
				<p style={{ margin: "8px 0 0", fontSize: 13, color: C.quiet }}>
					{hint}
				</p>
			)}
		</section>
	);
}

function Segments<T extends string | number>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: T;
	options: { value: T; label: string; disabled?: boolean }[];
	onChange: (v: T) => void;
}) {
	return (
		<fieldset
			aria-label={label}
			style={{
				display: "flex",
				background: C.wash,
				borderRadius: 12,
				padding: 3,
				gap: 2,
			}}
		>
			{options.map((o) => {
				const on = o.value === value;
				return (
					<button
						key={String(o.value)}
						type="button"
						aria-pressed={on}
						disabled={o.disabled}
						title={
							o.disabled ? "Longer than this model was trained for" : undefined
						}
						onClick={() => onChange(o.value)}
						style={{
							flex: 1,
							minHeight: 38,
							border: 0,
							borderRadius: 10,
							font: "inherit",
							fontSize: 14,
							fontWeight: on ? 600 : 400,
							cursor: o.disabled ? "not-allowed" : "pointer",
							color: o.disabled ? C.faint : C.ink,
							background: on ? "var(--q-c-ffffff)" : "transparent",
							boxShadow: on ? "0 1px 3px rgba(0,0,0,.12)" : undefined,
							transition: "background .2s var(--q-ease), box-shadow .2s",
						}}
					>
						{o.label}
					</button>
				);
			})}
		</fieldset>
	);
}

function FitCard({
	fit,
	gpu,
	parallel,
}: {
	fit: ReturnType<typeof estimate>;
	gpu: number | null;
	parallel: number;
}) {
	if (!gpu || !fit) {
		return (
			<section style={card}>
				<b style={{ fontSize: 15, fontWeight: 600 }}>Will it fit?</b>
				<p style={{ margin: "6px 0 0", fontSize: 14, color: C.ink2 }}>
					{!gpu ? (
						<>
							Add the model computer's graphics memory on the{" "}
							<Link to="/settings/model/models" style={{ color: C.ink }}>
								Models
							</Link>{" "}
							tab to see an estimate.
						</>
					) : (
						"llama.cpp didn't share the model's size, so Quill can't estimate this."
					)}
				</p>
			</section>
		);
	}
	const scale = Math.max(gpu, fit.total);
	const pct = (n: number) => `${(n / scale) * 100}%`;
	const verdict = {
		comfortable: {
			text: "Fits comfortably",
			c: "var(--q-c-1c6b3d)",
			bg: "var(--q-c-e8f5ec)",
		},
		tight: {
			text: "Fits, but only just",
			c: "var(--q-c-7a4a12)",
			bg: "var(--q-c-fdf4e7)",
		},
		too_big: {
			text: "Too big: try fewer chats or less memory",
			c: "var(--q-c-b42318)",
			bg: "var(--q-c-fdf3f1)",
		},
		unknown: { text: "", c: C.quiet, bg: C.wash },
	}[fit.verdict];
	return (
		<section style={card} aria-label="Will it fit?">
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					alignItems: "baseline",
				}}
			>
				<b style={{ fontSize: 15, fontWeight: 600 }}>Will it fit?</b>
				<span style={{ fontSize: 13, color: C.quiet }}>
					{gb(fit.total)} of {gb(gpu)} GB
				</span>
			</div>
			<div
				role="img"
				aria-label={`Model ${gb(fit.weights)} GB, chats ${gb(fit.chats)} GB, of ${gb(gpu)} GB`}
				style={{
					display: "flex",
					height: 18,
					borderRadius: 6,
					overflow: "hidden",
					background: C.wash,
					margin: "12px 0 8px",
					position: "relative",
				}}
			>
				<span
					style={{
						width: pct(fit.weights),
						background: C.ink,
						transition: "width .35s var(--q-ease)",
					}}
				/>
				<span
					style={{
						width: pct(fit.chats),
						background: "var(--q-c-8a8a84)",
						transition: "width .35s var(--q-ease)",
					}}
				/>
				{fit.total > gpu && (
					<span
						style={{
							position: "absolute",
							left: pct(gpu),
							top: 0,
							bottom: 0,
							width: 2,
							background: "var(--q-c-b42318)",
						}}
					/>
				)}
			</div>
			<div
				style={{
					display: "flex",
					gap: 14,
					flexWrap: "wrap",
					fontSize: 12.5,
					color: C.ink2,
				}}
			>
				<span>
					<i
						style={{
							display: "inline-block",
							width: 9,
							height: 9,
							borderRadius: 2,
							background: C.ink,
							marginRight: 5,
						}}
					/>
					Model {gb(fit.weights)} GB
				</span>
				<span>
					<i
						style={{
							display: "inline-block",
							width: 9,
							height: 9,
							borderRadius: 2,
							background: "var(--q-c-8a8a84)",
							marginRight: 5,
						}}
					/>
					{parallel} {parallel === 1 ? "chat" : "chats"} × {gb(fit.perChat)} GB
				</span>
				{fit.spare != null && fit.spare >= 0 && (
					<span>Spare {gb(fit.spare)} GB</span>
				)}
			</div>
			<div
				style={{
					marginTop: 12,
					fontSize: 14,
					fontWeight: 600,
					color: verdict.c,
					background: verdict.bg,
					borderRadius: 10,
					padding: "8px 12px",
				}}
			>
				{verdict.text}
			</div>
			<p style={{ margin: "8px 0 0", fontSize: 12, color: C.quiet }}>
				An estimate from the model's size. Chat memory depends on the model's
				design, so it can be off by about a fifth.
			</p>
		</section>
	);
}
