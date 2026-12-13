import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Toggle } from "#/components/Connectors";
import { ModelHeader } from "#/components/ModelHeader";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import { frameDoc } from "#/lib/artifacts";
import {
	KIT_SAMPLE,
	type Skill,
	type SkillDraft,
	type SkillTry,
	skillsApi,
} from "#/lib/skills";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/model_/skills")({
	component: SkillsPage,
});

const card = {
	border: `1px solid ${C.line}`,
	borderRadius: 16,
	padding: "16px 18px",
	boxSizing: "border-box",
} as const;

const chip = {
	fontSize: 12,
	borderRadius: 999,
	padding: "2px 9px",
	background: C.wash,
	color: C.ink2,
	whiteSpace: "nowrap",
} as const;

const field = {
	width: "100%",
	boxSizing: "border-box",
	border: `1px solid ${C.line2}`,
	borderRadius: 12,
	padding: "10px 12px",
	font: "inherit",
	fontSize: 16,
	background: "var(--q-c-ffffff)",
	color: C.ink,
} as const;

const EMPTY: SkillDraft = { title: "", summary: "", keywords: "", body: "" };

function SkillsPage() {
	const qc = useQueryClient();
	const q = useQuery({ queryKey: ["skills"], queryFn: skillsApi.list });
	const [error, setError] = useState<string | null>(null);
	const [editing, setEditing] = useState<{
		id: string | null;
		d: SkillDraft;
	} | null>(null);
	const list = q.data?.skills ?? [];
	const base = list.filter((s) => s.base);
	const topics = list.filter((s) => !s.base && s.builtin);
	const mine = list.filter((s) => !s.builtin);

	async function run(f: () => Promise<unknown>) {
		setError(null);
		try {
			await f();
			await qc.invalidateQueries({ queryKey: ["skills"] });
			return true;
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Something went wrong.");
			return false;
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
				gap: 16,
			}}
		>
			<ModelHeader tab="/settings/model/skills" />
			<p
				style={{
					margin: 0,
					fontSize: 15,
					color: C.ink2,
					maxWidth: 680,
					lineHeight: 1.55,
				}}
			>
				Skills are short design and writing guides. When someone asks for an
				artifact, Quill adds the ones that fit (a quiz gets the quiz guide,
				fractions get the maths pictures), so smaller models make pages that
				look and work better. Every artifact also gets the Quill Kit: ready-made
				styles and helpers, so it looks good even before the rules kick in.
			</p>
			{error && (
				<div
					role="alert"
					style={{
						...card,
						background: "var(--q-c-fdf3f1)",
						color: "var(--q-c-b42318)",
						borderColor: "transparent",
					}}
				>
					{error}
				</div>
			)}

			<div
				className="q-perf-grid"
				style={{
					display: "grid",
					gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)",
					gap: 16,
				}}
			>
				<TryIt />
				<KitPreview />
			</div>

			<Section
				title="Always used"
				hint="Added to every artifact. Young learners only goes in for the kids."
			>
				{base.map((s) => (
					<SkillRow
						key={s.id}
						s={s}
						onToggle={(on) => run(() => skillsApi.toggle(s.id, on))}
					/>
				))}
			</Section>

			<Section
				title="Picked by topic"
				hint="Up to two of these join in when the request matches their words."
			>
				{topics.map((s) => (
					<SkillRow
						key={s.id}
						s={s}
						onToggle={(on) => run(() => skillsApi.toggle(s.id, on))}
					/>
				))}
			</Section>

			<Section
				title="Your skills"
				hint="Teach Quill your own house style, a subject, or how a kind of page should work."
				action={
					!editing && (
						<button
							type="button"
							style={dark}
							onClick={() => setEditing({ id: null, d: EMPTY })}
						>
							Add a skill
						</button>
					)
				}
			>
				{editing && !editing.id && (
					<SkillForm
						draft={editing.d}
						onCancel={() => setEditing(null)}
						onSave={async (d) => {
							if (await run(() => skillsApi.create(d))) setEditing(null);
						}}
					/>
				)}
				{mine.length === 0 && !editing && (
					<p style={{ margin: 0, fontSize: 14, color: C.quiet }}>
						None yet. For example: "Science experiments" with the words
						experiment, science, lab, and rules for a safety box and a "what you
						need" list.
					</p>
				)}
				{mine.map((s) =>
					editing?.id === s.id ? (
						<SkillForm
							key={s.id}
							draft={editing.d}
							onCancel={() => setEditing(null)}
							onSave={async (d) => {
								if (await run(() => skillsApi.update(s.id, d)))
									setEditing(null);
							}}
						/>
					) : (
						<SkillRow
							key={s.id}
							s={s}
							onToggle={(on) => run(() => skillsApi.toggle(s.id, on))}
							onEdit={() =>
								setEditing({
									id: s.id,
									d: {
										title: s.title,
										summary: s.summary,
										keywords: s.keywords.join(", "),
										body: s.body,
									},
								})
							}
							onRemove={() => run(() => skillsApi.remove(s.id))}
						/>
					),
				)}
			</Section>
		</main>
	);
}

function Section({
	title,
	hint,
	action,
	children,
}: {
	title: string;
	hint: string;
	action?: React.ReactNode;
	children: React.ReactNode;
}) {
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 4 }}
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 12,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: 1, minWidth: 200 }}>
					<h2 style={{ margin: 0, fontSize: 16, fontWeight: 650 }}>{title}</h2>
					<p style={{ margin: "2px 0 6px", fontSize: 13.5, color: C.quiet }}>
						{hint}
					</p>
				</div>
				{action}
			</div>
			{children}
		</section>
	);
}

function SkillRow({
	s,
	onToggle,
	onEdit,
	onRemove,
}: {
	s: Skill;
	onToggle: (on: boolean) => void;
	onEdit?: () => void;
	onRemove?: () => void;
}) {
	const [open, setOpen] = useState(false);
	return (
		<div
			style={{
				borderTop: `1px solid ${C.line}`,
				padding: "12px 0 10px",
				opacity: s.on ? 1 : 0.6,
			}}
		>
			<div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
				<div style={{ flex: 1, minWidth: 0 }}>
					<div style={{ fontWeight: 600, fontSize: 15 }}>{s.title}</div>
					<div style={{ fontSize: 13.5, color: C.quiet, marginTop: 1 }}>
						{s.summary}
					</div>
					{s.keywords.length > 0 && (
						<div
							style={{
								display: "flex",
								flexWrap: "wrap",
								gap: 5,
								marginTop: 7,
							}}
						>
							{s.keywords.slice(0, 7).map((k) => (
								<span key={k} style={chip}>
									{k}
								</span>
							))}
							{s.keywords.length > 7 && (
								<span
									style={{ ...chip, background: "transparent", color: C.quiet }}
								>
									+{s.keywords.length - 7} more
								</span>
							)}
						</div>
					)}
					<div
						style={{ display: "flex", gap: 14, marginTop: 8, fontSize: 13.5 }}
					>
						<button
							type="button"
							className="q-link"
							onClick={() => setOpen(!open)}
							aria-expanded={open}
						>
							{open ? "Hide the rules" : "See the rules"}
						</button>
						{onEdit && (
							<button type="button" className="q-link" onClick={onEdit}>
								Edit
							</button>
						)}
						{onRemove && (
							<button
								type="button"
								className="q-link"
								style={{ color: "var(--q-c-b42318)" }}
								onClick={onRemove}
							>
								Remove
							</button>
						)}
					</div>
				</div>
				<Toggle on={s.on} onChange={onToggle} label={`Use ${s.title}`} />
			</div>
			{open && (
				<pre
					className="q-rise"
					style={{
						margin: "10px 0 0",
						padding: "12px 14px",
						background: C.wash,
						borderRadius: 12,
						fontSize: 13,
						lineHeight: 1.55,
						whiteSpace: "pre-wrap",
						fontFamily: C.mono,
						color: C.ink2,
					}}
				>
					{s.body}
				</pre>
			)}
		</div>
	);
}

function SkillForm({
	draft,
	onSave,
	onCancel,
}: {
	draft: SkillDraft;
	onSave: (d: SkillDraft) => void;
	onCancel: () => void;
}) {
	const [d, setD] = useState(draft);
	const set = (k: keyof SkillDraft) => (e: { target: { value: string } }) =>
		setD({ ...d, [k]: e.target.value });
	return (
		<form
			className="q-rise"
			onSubmit={(e) => {
				e.preventDefault();
				onSave(d);
			}}
			style={{
				borderTop: `1px solid ${C.line}`,
				padding: "14px 0 6px",
				display: "flex",
				flexDirection: "column",
				gap: 12,
			}}
		>
			<label
				style={{ display: "grid", gap: 5, fontSize: 13.5, fontWeight: 600 }}
			>
				Name
				<input
					style={field}
					value={d.title}
					onChange={set("title")}
					placeholder="Science experiments"
					maxLength={60}
				/>
			</label>
			<label
				style={{ display: "grid", gap: 5, fontSize: 13.5, fontWeight: 600 }}
			>
				One line about it
				<input
					style={field}
					value={d.summary}
					onChange={set("summary")}
					placeholder="Safe, step-by-step experiments"
					maxLength={140}
				/>
			</label>
			<label
				style={{ display: "grid", gap: 5, fontSize: 13.5, fontWeight: 600 }}
			>
				Words that bring it in
				<input
					style={field}
					value={d.keywords}
					onChange={set("keywords")}
					placeholder="experiment, science, lab"
				/>
				<span style={{ fontWeight: 400, color: C.quiet }}>
					Separate with commas.
				</span>
			</label>
			<label
				style={{ display: "grid", gap: 5, fontSize: 13.5, fontWeight: 600 }}
			>
				The rules
				<textarea
					style={{
						...field,
						minHeight: 150,
						resize: "vertical",
						fontSize: 15,
						lineHeight: 1.5,
					}}
					value={d.body}
					onChange={set("body")}
					placeholder={
						'- Start with a "What you need" list.\n- Put safety notes in a k-card-soft box.\n- Number every step.'
					}
				/>
				<span style={{ fontWeight: 400, color: C.quiet }}>
					Short lines work best. You can use the kit's k- classes and Kit
					helpers.
				</span>
			</label>
			<div style={{ display: "flex", gap: 10 }}>
				<button type="submit" style={dark}>
					Save skill
				</button>
				<button type="button" style={light} onClick={onCancel}>
					Cancel
				</button>
			</div>
		</form>
	);
}

function TryIt() {
	const [text, setText] = useState("Make Emma a fractions quiz");
	const [kid, setKid] = useState(true);
	const [res, setRes] = useState<SkillTry | null>(null);
	const { data } = useQuery({ queryKey: ["skills"], queryFn: skillsApi.list });
	const title = (id: string) =>
		data?.skills.find((s) => s.id === id)?.title ?? id;
	useEffect(() => {
		const t = setTimeout(() => {
			if (text.trim())
				skillsApi.tryIt(text, kid).then(setRes, () => setRes(null));
			else setRes(null);
		}, 250);
		return () => clearTimeout(t);
	}, [text, kid]);
	return (
		<section
			style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}
		>
			<h2 style={{ margin: 0, fontSize: 16, fontWeight: 650 }}>Try it</h2>
			<p style={{ margin: 0, fontSize: 13.5, color: C.quiet }}>
				Type a request to see which skills Quill would add.
			</p>
			<input
				style={field}
				value={text}
				onChange={(e) => setText(e.target.value)}
				aria-label="A request to try"
			/>
			<div
				style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}
			>
				<Toggle on={kid} onChange={setKid} label="Asked by a kid" />
				<span aria-hidden="true">Asked by a kid</span>
			</div>
			<div aria-live="polite" style={{ minHeight: 56 }}>
				{res && !res.artifact && (
					<p style={{ margin: 0, fontSize: 14, color: C.quiet }}>
						That reads as a question, not an artifact, so no skills are added.
					</p>
				)}
				{res?.artifact && (
					<>
						<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
							{res.skills.map((id) => (
								<span
									key={id}
									className="q-skill-pill"
									style={{ fontSize: 13 }}
								>
									{title(id)}
								</span>
							))}
						</div>
						<p style={{ margin: "8px 0 0", fontSize: 13, color: C.quiet }}>
							About {res.tokens.toLocaleString()} tokens of guidance.
						</p>
					</>
				)}
			</div>
		</section>
	);
}

function KitPreview() {
	return (
		<section
			style={{
				...card,
				display: "flex",
				flexDirection: "column",
				gap: 10,
				padding: 0,
				overflow: "hidden",
			}}
		>
			<div style={{ padding: "16px 18px 0" }}>
				<h2 style={{ margin: 0, fontSize: 16, fontWeight: 650 }}>
					The Quill Kit
				</h2>
				<p style={{ margin: "2px 0 0", fontSize: 13.5, color: C.quiet }}>
					A sample built only from kit pieces. Tap an answer.
				</p>
			</div>
			<iframe
				title="Quill Kit sample"
				sandbox="allow-scripts"
				srcDoc={frameDoc("html", KIT_SAMPLE)}
				style={{
					border: 0,
					width: "100%",
					height: 480,
					borderTop: `1px solid ${C.line}`,
				}}
			/>
		</section>
	);
}
