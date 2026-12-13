import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { ModelHeader } from "#/components/ModelHeader";
import { C } from "#/components/shell";
import { ApiError, api } from "#/lib/api";
import {
	type Answer,
	CHECK,
	type Item,
	KIND_LABEL,
	type Kind,
	type Run,
	tuningApi,
} from "#/lib/tuning";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/model_/testing")({
	component: TestingPage,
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
const field = {
	font: "inherit",
	fontSize: 14,
	minHeight: 40,
	borderRadius: 10,
	border: `1px solid ${C.line2}`,
	padding: "0 10px",
	background: "var(--q-c-ffffff)",
	color: C.ink,
	maxWidth: "100%",
	boxSizing: "border-box",
} as const;

function TestingPage() {
	const { data: v } = useQuery({
		queryKey: ["bench"],
		queryFn: tuningApi.bench,
		refetchInterval: (q) => (q.state.data?.running ? 1500 : false),
	});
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
			<ModelHeader tab="/settings/model/testing" />
			{v && (
				<>
					<TryCard
						models={v.models}
						main={v.main_model}
						running={v.running}
						run={v.run}
						count={v.questions.length}
					/>
					{v.run && <Scorecard run={v.run} running={v.running} />}
					{v.run && <Pairs run={v.run} />}
					<QuestionsCard questions={v.questions} />
				</>
			)}
		</main>
	);
}

function TryCard({
	models,
	main,
	running,
	run,
	count,
}: {
	models: string[];
	main: string;
	running: boolean;
	run: Run | null;
	count: number;
}) {
	const qc = useQueryClient();
	const others = models.filter((m) => m !== main);
	const [model, setModel] = useState(others[0] ?? main);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (!models.includes(model) && models.length) setModel(others[0] ?? main);
	}, [models, model, others, main]);
	const done = run?.items.filter((i) => i.b).length ?? 0;
	async function start() {
		setError(null);
		try {
			await tuningApi.run(model);
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't start the test.");
		}
		await qc.invalidateQueries({ queryKey: ["bench"] });
	}
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 12 }}
		>
			<div>
				<h2 style={h2}>Try a model on your family's questions</h2>
				<p style={quiet}>
					Quill asks each test question to the model you use now and the one
					you're trying, then you compare the answers without knowing which is
					which. Tests take turns with the family, so chats aren't held up.
				</p>
			</div>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					flexWrap: "wrap",
				}}
			>
				<span style={{ fontSize: 14 }}>Try</span>
				<select
					value={model}
					onChange={(e) => setModel(e.target.value)}
					disabled={running}
					aria-label="Model to try"
					style={field}
				>
					{(models.length ? models : [main]).map((m) => (
						<option key={m} value={m}>
							{m}
							{m === main ? " (the one you use now)" : ""}
						</option>
					))}
				</select>
				<span style={{ fontSize: 14, color: C.quiet }}>against {main}</span>
				<span style={{ flex: 1 }} />
				{running ? (
					<button
						type="button"
						style={light}
						onClick={async () => {
							await tuningApi.stop();
							await qc.invalidateQueries({ queryKey: ["bench"] });
						}}
					>
						Stop
					</button>
				) : (
					<button
						type="button"
						style={dark}
						disabled={!count}
						onClick={() => void start()}
					>
						{run ? "Run again" : `Run ${count} questions`}
					</button>
				)}
			</div>
			{running && run && (
				<div style={{ display: "grid", gap: 6 }}>
					<span style={{ fontSize: 13.5, color: C.ink2 }}>
						Question {Math.min(done + 1, run.items.length)} of{" "}
						{run.items.length}…
					</span>
					<span
						style={{
							height: 6,
							borderRadius: 6,
							background: C.wash,
							overflow: "hidden",
						}}
					>
						<span
							style={{
								display: "block",
								height: "100%",
								width: `${(done / run.items.length) * 100}%`,
								background: C.ink,
								transition: "width .4s var(--q-ease)",
							}}
						/>
					</span>
				</div>
			)}
			{models.length <= 1 && (
				<p
					style={{
						...quiet,
						background: "var(--q-c-fdf4e7)",
						color: "var(--q-c-7a4a12)",
						borderRadius: 12,
						padding: "10px 12px",
					}}
				>
					llama-server is offering one model, so both sides would be the same
					model. Offer more with router mode or llama-swap to compare.
				</p>
			)}
			{error && (
				<p role="alert" style={{ ...quiet, color: "var(--q-c-b42318)" }}>
					{error}
				</p>
			)}
		</section>
	);
}

function stats(items: Item[], side: "a" | "b") {
	const as = items.map((i) => i[side]).filter((x): x is Answer => !!x);
	const avg = (f: (a: Answer) => number) =>
		as.length ? as.reduce((n, a) => n + f(a), 0) / as.length : 0;
	return {
		n: as.length,
		ok: as.filter((a) => a.ok).length,
		check: as.filter((a) => a.check).length,
		wps: avg((a) => a.wps),
		first: avg((a) => a.first),
	};
}

function Scorecard({ run, running }: { run: Run; running: boolean }) {
	const qc = useQueryClient();
	const a = stats(run.items, "a");
	const b = stats(run.items, "b");
	const votes = run.items.filter((i) => i.vote);
	const wins = (s: "a" | "b") => votes.filter((i) => i.vote === s).length;
	const [note, setNote] = useState<string | null>(null);
	const same = run.model_a === run.model_b;

	const verdict = (() => {
		if (!b.n) return null;
		const faster = b.wps > a.wps * 1.1;
		const slower = b.wps < a.wps * 0.9;
		const better = b.check > a.check || wins("b") > wins("a");
		const worse = b.check < a.check || wins("a") > wins("b");
		const speed = faster
			? `${(b.wps / Math.max(a.wps, 0.1)).toFixed(1)}× as fast`
			: slower
				? `${Math.round((1 - b.wps / Math.max(a.wps, 0.1)) * 100)}% slower`
				: "about as fast";
		if (better && !worse)
			return `${run.model_b} did better on your questions, and is ${speed}.`;
		if (worse && !better)
			return `${run.model_b} did worse on your questions, and is ${speed}.`;
		return `Much the same on your questions; ${run.model_b} is ${speed}.`;
	})();

	async function use(job: "main" | "think" | "quick") {
		setNote(null);
		try {
			if (job === "main") {
				await api.saveModelSettings({ model: run.model_b });
				await qc.invalidateQueries({ queryKey: ["model-settings"] });
			} else {
				const r = await tuningApi.routing();
				await tuningApi.saveRouting({
					...r.routing,
					[job === "think" ? "think_model" : "quick_model"]: run.model_b,
				});
				await qc.invalidateQueries({ queryKey: ["routing"] });
			}
			setNote(
				job === "main"
					? `${run.model_b} is now the main model.`
					: `${run.model_b} now does ${job === "think" ? "Think it through" : "quick answers"}.`,
			);
		} catch (e) {
			setNote(e instanceof ApiError ? e.message : "Couldn't switch.");
		}
	}

	const rows: { label: string; a: ReactNode; b: ReactNode }[] = [
		{
			label: "Answered",
			a: `${a.ok} of ${run.items.length}`,
			b: `${b.ok} of ${run.items.length}`,
		},
		{
			label: "Passed its check",
			a: `${a.check} of ${run.items.length}`,
			b: `${b.check} of ${run.items.length}`,
		},
		{
			label: "Speed",
			a: `${a.wps.toFixed(0)} words a second`,
			b: `${b.wps.toFixed(0)} words a second`,
		},
		{
			label: "First words after",
			a: `${a.first.toFixed(1)}s`,
			b: `${b.first.toFixed(1)}s`,
		},
		{
			label: "Your votes",
			a: votes.length ? `${wins("a")} better` : "–",
			b: votes.length ? `${wins("b")} better` : "–",
		},
	];
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 12 }}
		>
			<div
				style={{
					display: "flex",
					gap: 10,
					alignItems: "baseline",
					flexWrap: "wrap",
				}}
			>
				<h2 style={{ ...h2, flex: 1 }}>Results</h2>
				<span style={{ fontSize: 13, color: C.quiet }}>
					{running
						? "Running…"
						: run.stopped
							? "Stopped part-way"
							: run.finished
								? `Took ${Math.max(1, Math.round((run.finished - run.started) / 60))} min`
								: ""}
				</span>
			</div>
			<div style={{ overflowX: "auto" }}>
				<table
					style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}
				>
					<thead>
						<tr>
							<th />
							<Th name={run.model_a} tag="now" />
							<Th name={run.model_b} tag="trying" dark />
						</tr>
					</thead>
					<tbody>
						{rows.map((r) => (
							<tr key={r.label} style={{ borderTop: `1px solid ${C.line}` }}>
								<td
									style={{
										padding: "9px 10px 9px 0",
										color: C.quiet,
										whiteSpace: "nowrap",
									}}
								>
									{r.label}
								</td>
								<td style={{ padding: "9px 10px" }}>{r.a}</td>
								<td style={{ padding: "9px 10px", fontWeight: 600 }}>{r.b}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{verdict && !running && (
				<p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.5 }}>{verdict}</p>
			)}
			{!running && b.n > 0 && !same && (
				<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
					<button type="button" style={dark} onClick={() => void use("think")}>
						Use it for Think it through
					</button>
					<button type="button" style={light} onClick={() => void use("quick")}>
						Use it for quick answers
					</button>
					<button type="button" style={light} onClick={() => void use("main")}>
						Make it the main model
					</button>
				</div>
			)}
			{note && <p style={{ ...quiet, color: C.ink2 }}>{note}</p>}
		</section>
	);
}

function Th({
	name,
	tag,
	dark: isDark,
}: {
	name: string;
	tag: string;
	dark?: boolean;
}) {
	return (
		<th
			style={{
				textAlign: "left",
				padding: "0 10px 8px",
				fontWeight: 600,
				verticalAlign: "bottom",
			}}
		>
			<span
				style={{
					display: "block",
					fontFamily: C.mono,
					fontSize: 13,
					overflowWrap: "anywhere",
				}}
			>
				{name}
			</span>
			<span
				style={{
					display: "inline-block",
					marginTop: 4,
					fontSize: 11.5,
					fontWeight: 600,
					borderRadius: 999,
					padding: "2px 8px",
					background: isDark ? C.ink : C.wash,
					color: isDark ? "var(--q-c-ffffff)" : C.ink2,
				}}
			>
				{tag}
			</span>
		</th>
	);
}

function Pairs({ run }: { run: Run }) {
	const qc = useQueryClient();
	const ready = run.items.filter((i) => i.a && i.b);
	const [at, setAt] = useState(0);
	if (!ready.length) return null;
	const i = Math.min(at, ready.length - 1);
	const item = ready[i];
	const first = item.swap ? "b" : "a";
	const second = item.swap ? "a" : "b";
	const shown = [first, second] as const;
	const voted = !!item.vote;
	async function vote(v: "a" | "b" | "same") {
		await tuningApi.vote(item.qid, v);
		await qc.invalidateQueries({ queryKey: ["bench"] });
	}
	const name = (s: "a" | "b") => (s === "a" ? run.model_a : run.model_b);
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
				<h2 style={{ ...h2, flex: 1 }}>Which answer is better?</h2>
				<span style={{ fontSize: 13, color: C.quiet }}>
					{i + 1} of {ready.length} · {run.items.filter((x) => x.vote).length}{" "}
					voted
				</span>
				<button
					type="button"
					style={{ ...light, minHeight: 34, padding: "0 12px" }}
					disabled={i === 0}
					onClick={() => setAt(i - 1)}
					aria-label="Previous question"
				>
					‹
				</button>
				<button
					type="button"
					style={{ ...light, minHeight: 34, padding: "0 12px" }}
					disabled={i === ready.length - 1}
					onClick={() => setAt(i + 1)}
					aria-label="Next question"
				>
					›
				</button>
			</div>
			<div
				style={{
					display: "flex",
					gap: 8,
					alignItems: "center",
					flexWrap: "wrap",
				}}
			>
				<KindPill kind={item.kind} kid={item.kid} />
				<span style={{ fontSize: 15, fontWeight: 600 }}>“{item.text}”</span>
			</div>
			<div
				className="q-perf-grid"
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
					gap: 12,
				}}
			>
				{shown.map((side, n) => {
					const ans = item[side] as Answer;
					const check = item.kid
						? CHECK[item.kind].kid
						: CHECK[item.kind].adult;
					return (
						<div
							key={side}
							style={{
								background: C.wash,
								borderRadius: 14,
								padding: "12px 14px",
								display: "flex",
								flexDirection: "column",
								gap: 8,
								minWidth: 0,
								outline: item.vote === side ? `2px solid ${C.ink}` : "none",
							}}
						>
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: 8,
									flexWrap: "wrap",
								}}
							>
								<b style={{ fontWeight: 650, flex: 1 }}>
									Answer {n + 1}
									{voted && (
										<span
											style={{
												fontWeight: 400,
												color: C.quiet,
												fontFamily: C.mono,
												fontSize: 12.5,
											}}
										>
											{" "}
											· {name(side)}
										</span>
									)}
								</b>
								<span
									style={{
										fontSize: 12,
										fontWeight: 600,
										borderRadius: 999,
										padding: "2px 8px",
										background: ans.check
											? "var(--q-c-eef7f1)"
											: "var(--q-c-fdf4e7)",
										color: ans.check
											? "var(--q-c-1f7a45)"
											: "var(--q-c-7a4a12)",
									}}
								>
									{ans.check ? "✓" : "✗"} {check}
								</span>
							</div>
							<div
								style={{
									whiteSpace: "pre-wrap",
									overflowWrap: "anywhere",
									fontSize: 14,
									lineHeight: 1.55,
									maxHeight: 260,
									overflowY: "auto",
									fontFamily: item.kind === "artifact" ? C.mono : undefined,
									...(item.kind === "artifact" ? { fontSize: 12 } : {}),
								}}
							>
								{ans.error ? `Failed: ${ans.error}` : ans.text || "(empty)"}
							</div>
							<span style={{ fontSize: 12.5, color: C.quiet }}>
								{ans.words} words · {ans.secs}s
							</span>
						</div>
					);
				})}
			</div>
			<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
				{(
					[
						[first, "1 is better"],
						[second, "2 is better"],
						["same", "About the same"],
					] as const
				).map(([v, label]) => (
					<button
						key={label}
						type="button"
						style={item.vote === v ? dark : light}
						onClick={async () => {
							await vote(v);
							if (!item.vote && i < ready.length - 1) setAt(i + 1);
						}}
					>
						{label}
					</button>
				))}
			</div>
		</section>
	);
}

function KindPill({ kind, kid }: { kind: Kind; kid: boolean }) {
	return (
		<span
			style={{
				fontSize: 12,
				fontWeight: 600,
				borderRadius: 999,
				padding: "2px 9px",
				background: C.wash,
				color: C.ink2,
				whiteSpace: "nowrap",
			}}
		>
			{KIND_LABEL[kind]}
			{kid ? " · as a child" : ""}
		</span>
	);
}

function QuestionsCard({
	questions,
}: {
	questions: { id: string; text: string; kind: Kind; kid: boolean }[];
}) {
	const qc = useQueryClient();
	const [text, setText] = useState("");
	const [kind, setKind] = useState<Kind>("everyday");
	const [kid, setKid] = useState(false);
	const [error, setError] = useState<string | null>(null);
	async function add() {
		setError(null);
		try {
			await tuningApi.addQuestion({ text, kind, kid });
			setText("");
			await qc.invalidateQueries({ queryKey: ["bench"] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't add that.");
		}
	}
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}
		>
			<div>
				<h2 style={h2}>Family test questions · {questions.length}</h2>
				<p style={quiet}>
					The kinds of things your family asks. Questions marked "as a child"
					get the kids' rules, like hints before answers.
				</p>
			</div>
			<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
				{questions.map((q) => (
					<li
						key={q.id}
						style={{
							display: "flex",
							alignItems: "center",
							gap: 10,
							padding: "9px 0",
							borderTop: `1px solid ${C.line}`,
							flexWrap: "wrap",
						}}
					>
						<span style={{ flex: "1 1 240px", minWidth: 0, fontSize: 14 }}>
							{q.text}
						</span>
						<KindPill kind={q.kind} kid={q.kid} />
						<button
							type="button"
							className="q-link"
							style={{ color: C.quiet, fontSize: 13 }}
							aria-label={`Remove “${q.text}”`}
							onClick={async () => {
								await tuningApi.removeQuestion(q.id);
								await qc.invalidateQueries({ queryKey: ["bench"] });
							}}
						>
							Remove
						</button>
					</li>
				))}
			</ul>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (text.trim()) void add();
				}}
				style={{
					display: "flex",
					gap: 8,
					flexWrap: "wrap",
					alignItems: "center",
					background: C.wash,
					borderRadius: 12,
					padding: 10,
				}}
			>
				<input
					value={text}
					onChange={(e) => setText(e.target.value)}
					placeholder="Add a question, e.g. Help me write a birthday card for Grandma"
					aria-label="New test question"
					style={{ ...field, flex: "1 1 260px", fontSize: 16 }}
				/>
				<select
					value={kind}
					onChange={(e) => setKind(e.target.value as Kind)}
					aria-label="Kind of question"
					style={field}
				>
					<option value="everyday">Everyday</option>
					<option value="homework">Homework</option>
					<option value="artifact">Artifact</option>
				</select>
				<label
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 6,
						fontSize: 14,
					}}
				>
					<input
						type="checkbox"
						checked={kid}
						onChange={(e) => setKid(e.target.checked)}
					/>
					As a child
				</label>
				<button type="submit" style={dark} disabled={!text.trim()}>
					Add
				</button>
			</form>
			{error && (
				<p role="alert" style={{ ...quiet, color: "var(--q-c-b42318)" }}>
					{error}
				</p>
			)}
		</section>
	);
}
