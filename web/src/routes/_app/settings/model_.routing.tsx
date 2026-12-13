import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Toggle } from "#/components/Connectors";
import { ModelHeader } from "#/components/ModelHeader";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import { type Routing, tuningApi } from "#/lib/tuning";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/model_/routing")({
	component: RoutingPage,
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

const REASON: Record<string, string> = {
	"everyday question": "Everyday questions",
	maths: "Maths",
	homework: "Homework",
	planning: "Planning",
	code: "Code",
	"long file": "Long files",
	"long question": "Long questions",
	"tried again": "Try again",
	"making an artifact": "Artifacts",
};

function RoutingPage() {
	const qc = useQueryClient();
	const { data: v } = useQuery({
		queryKey: ["routing"],
		queryFn: tuningApi.routing,
	});
	const [d, setD] = useState<Routing | null>(null);
	const [busy, setBusy] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (v && !d) setD(v.routing);
	}, [v, d]);

	const wrap = (body: ReactNode) => (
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
			<ModelHeader tab="/settings/model/routing" />
			{body}
		</main>
	);
	if (!v || !d) return wrap(null);

	const dirty = JSON.stringify(d) !== JSON.stringify(v.routing);
	const set = (p: Partial<Routing>) => {
		setSaved(false);
		setD({ ...d, ...p });
	};
	async function save() {
		if (!d) return;
		setBusy(true);
		setError(null);
		try {
			await tuningApi.saveRouting(d);
			await qc.invalidateQueries({ queryKey: ["routing"] });
			setD(null);
			setSaved(true);
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't save that.");
		}
		setBusy(false);
	}

	const total = v.quick + v.think;
	const quickPct = total ? Math.round((v.quick / total) * 100) : 0;
	const thinkingOff = v.thinking === "off";

	return wrap(
		<>
			<section
				style={{ ...card, display: "flex", flexDirection: "column", gap: 14 }}
			>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						flexWrap: "wrap",
					}}
				>
					<div style={{ flex: 1, minWidth: 220 }}>
						<h2 style={h2}>How Auto decides</h2>
						<p style={quiet}>
							When the message box is on Auto, Quill reads each message and
							picks a quick answer or a careful one. It's a look at the words,
							so it adds no time.
						</p>
					</div>
					<Toggle
						on={d.auto}
						onChange={(auto) => set({ auto })}
						label="Let Auto choose"
					/>
				</div>
				{d.auto ? (
					<div
						style={{
							background: C.wash,
							borderRadius: 14,
							padding: "14px 16px",
							display: "grid",
							gap: 10,
						}}
					>
						<div
							style={{
								display: "flex",
								alignItems: "baseline",
								gap: 10,
								flexWrap: "wrap",
							}}
						>
							<b style={{ fontWeight: 600, fontSize: 14.5, flex: 1 }}>
								Last 7 days
							</b>
							<span style={{ fontSize: 13.5, color: C.quiet }}>
								{total
									? `${total} replies · ${quickPct}% quick`
									: "No Auto replies yet"}
							</span>
						</div>
						<div
							role="img"
							aria-label={`${quickPct}% quick, ${100 - quickPct}% thought through`}
							style={{
								display: "flex",
								height: 10,
								borderRadius: 999,
								overflow: "hidden",
								background: "var(--q-c-ffffff)",
							}}
						>
							{total > 0 && (
								<>
									<span
										style={{
											width: `${quickPct}%`,
											background: "var(--q-c-8fc9a8)",
										}}
									/>
									<span style={{ flex: 1, background: C.ink }} />
								</>
							)}
						</div>
						{v.reasons.length > 0 && (
							<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
								{v.reasons.map((r) => (
									<span
										key={`${r.mode}-${r.reason}`}
										style={{
											display: "inline-flex",
											alignItems: "center",
											gap: 6,
											fontSize: 12.5,
											borderRadius: 999,
											padding: "3px 10px",
											background: "var(--q-c-ffffff)",
											border: `1px solid ${C.line}`,
										}}
									>
										<span
											aria-hidden="true"
											style={{
												width: 7,
												height: 7,
												borderRadius: "50%",
												background:
													r.mode === "quick" ? "var(--q-c-8fc9a8)" : C.ink,
											}}
										/>
										{REASON[r.reason] ?? r.reason} · {r.n}
									</span>
								))}
							</div>
						)}
					</div>
				) : (
					<p style={quiet}>
						Auto is following the thinking setting on the{" "}
						<Link to="/settings/model/performance" className="q-link">
							Performance
						</Link>{" "}
						tab for every message.
					</p>
				)}
			</section>

			<section
				style={{ ...card, display: "flex", flexDirection: "column", gap: 4 }}
			>
				<h2 style={h2}>Which model does each job</h2>
				<p style={{ ...quiet, marginBottom: 6 }}>
					A smaller model answers everyday questions faster and frees the
					graphics card; the bigger one takes the careful work.
				</p>
				<JobRow
					title="Quick answers"
					hint="Everyday questions, and Fast in the message box. No thinking."
					value={d.quick_model}
					onChange={(quick_model) => set({ quick_model })}
					main={v.main_model}
					models={v.models}
				/>
				<JobRow
					title="Think it through"
					hint={
						thinkingOff
							? "Maths, homework, planning, code and artifacts. Thinking is off on the Performance tab, so it answers without thinking."
							: "Maths, homework, planning, code and artifacts, and Light, Balanced or Deep in the message box."
					}
					value={d.think_model}
					onChange={(think_model) => set({ think_model })}
					main={v.main_model}
					models={v.models}
				/>
				{v.models.length <= 1 && (
					<p
						style={{
							...quiet,
							marginTop: 8,
							background: "var(--q-c-fdf4e7)",
							color: "var(--q-c-7a4a12)",
							borderRadius: 12,
							padding: "10px 12px",
						}}
					>
						llama-server is offering one model, so both jobs use it. To offer
						several, run llama.cpp in router mode or put llama-swap in front;
						the{" "}
						<Link to="/settings/model/models" className="q-link">
							Models
						</Link>{" "}
						tab explains how.
					</p>
				)}
			</section>

			<section
				style={{
					...card,
					display: "flex",
					flexDirection: "column",
					gap: 4,
					opacity: d.auto ? 1 : 0.55,
				}}
				aria-disabled={!d.auto}
			>
				<h2 style={h2}>When Auto thinks it through</h2>
				<p style={{ ...quiet, marginBottom: 6 }}>
					Everything else gets a quick answer.
				</p>
				<RuleRow
					title="Maths, homework and planning"
					hint="Sums like 5/6 + 1/3, worksheets, schedules, budgets, comparisons."
					on={d.maths}
					onChange={(maths) => set({ maths })}
					disabled={!d.auto}
				/>
				<RuleRow
					title="Long files"
					hint="A long attachment, or more than one file."
					on={d.long_files}
					onChange={(long_files) => set({ long_files })}
					disabled={!d.auto}
				/>
				<RuleRow
					title="Try again"
					hint="If someone taps Try again, the next answer takes more care."
					on={d.step_up}
					onChange={(step_up) => set({ step_up })}
					disabled={!d.auto}
				/>
				<RuleRow
					title="Kids' homework, always"
					hint="Kids get the careful path for anything that looks like schoolwork."
					on={d.kids_homework}
					onChange={(kids_homework) => set({ kids_homework })}
					disabled={!d.auto}
				/>
				<p style={{ ...quiet, fontSize: 12.5, marginTop: 6 }}>
					Code, artifacts and very long questions always get the careful path.
				</p>
			</section>

			<section
				style={{ ...card, display: "flex", flexDirection: "column", gap: 4 }}
			>
				<h2 style={h2}>Speed and reliability</h2>
				<InfoRow
					title="Keep instructions ready"
					state="Always on"
					text="Quill asks llama.cpp to keep the start of each chat (instructions and memory notes) ready, so the next reply starts sooner."
				/>
				<InfoRow
					title="Read tool calls written as text"
					state="Always on"
					text="If the model writes a tool call as plain text instead of the proper format, Quill still understands it. Adding --jinja to llama-server makes this rarer."
				/>
				<InfoRow
					title="Draft with a tiny model"
					state="llama-server option"
					text="A tiny model guesses ahead and the main one checks it, often making replies 1.5 to 2 times faster. Start llama-server with --model-draft and a small model from the same family."
				/>
			</section>

			<div
				style={{
					position: "sticky",
					bottom: 12,
					display: "flex",
					alignItems: "center",
					gap: 10,
					flexWrap: "wrap",
					justifyContent: "flex-end",
				}}
			>
				{error && (
					<span
						role="alert"
						style={{ fontSize: 13.5, color: "var(--q-c-b42318)" }}
					>
						{error}
					</span>
				)}
				{saved && !dirty && (
					<span style={{ fontSize: 13.5, color: "var(--q-c-1f7a45)" }}>
						Saved. The next message uses it.
					</span>
				)}
				{dirty && (
					<>
						<button type="button" style={light} onClick={() => setD(v.routing)}>
							Undo changes
						</button>
						<button
							type="button"
							style={{ ...dark, opacity: busy ? 0.6 : 1 }}
							disabled={busy}
							onClick={() => void save()}
						>
							{busy ? "Saving…" : "Save routing"}
						</button>
					</>
				)}
			</div>
		</>,
	);
}

function Row({
	title,
	hint,
	children,
}: {
	title: string;
	hint: string;
	children: ReactNode;
}) {
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				gap: 14,
				padding: "12px 0",
				borderTop: `1px solid ${C.line}`,
				flexWrap: "wrap",
			}}
		>
			<div style={{ flex: "1 1 240px", minWidth: 0 }}>
				<b style={{ fontWeight: 600, fontSize: 14.5 }}>{title}</b>
				<p style={{ ...quiet, fontSize: 13 }}>{hint}</p>
			</div>
			{children}
		</div>
	);
}

function JobRow({
	title,
	hint,
	value,
	onChange,
	main,
	models,
}: {
	title: string;
	hint: string;
	value: string;
	onChange: (v: string) => void;
	main: string;
	models: string[];
}) {
	const others = models.filter((m) => m !== main);
	const missing = value && !models.includes(value);
	return (
		<Row title={title} hint={hint}>
			<select
				value={value}
				onChange={(e) => onChange(e.target.value)}
				aria-label={`Model for ${title.toLowerCase()}`}
				style={{
					font: "inherit",
					fontSize: 14,
					minHeight: 40,
					borderRadius: 10,
					border: `1px solid ${C.line2}`,
					padding: "0 10px",
					background: "var(--q-c-ffffff)",
					color: C.ink,
					maxWidth: "100%",
				}}
			>
				<option value="">Main model ({main})</option>
				{others.map((m) => (
					<option key={m} value={m}>
						{m}
					</option>
				))}
				{missing && <option value={value}>{value} (not offered now)</option>}
			</select>
		</Row>
	);
}

function RuleRow({
	title,
	hint,
	on,
	onChange,
	disabled,
}: {
	title: string;
	hint: string;
	on: boolean;
	onChange: (v: boolean) => void;
	disabled: boolean;
}) {
	return (
		<Row title={title} hint={hint}>
			<span style={{ pointerEvents: disabled ? "none" : undefined }}>
				<Toggle on={on} onChange={onChange} label={title} />
			</span>
		</Row>
	);
}

function InfoRow({
	title,
	state,
	text,
}: {
	title: string;
	state: string;
	text: string;
}) {
	const on = state === "Always on";
	return (
		<Row title={title} hint={text}>
			<span
				style={{
					fontSize: 12.5,
					fontWeight: 600,
					borderRadius: 999,
					padding: "3px 10px",
					whiteSpace: "nowrap",
					background: on ? "var(--q-c-eef7f1)" : C.wash,
					color: on ? "var(--q-c-1f7a45)" : C.ink2,
				}}
			>
				{state}
			</span>
		</Row>
	);
}
