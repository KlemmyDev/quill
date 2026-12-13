import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { dark, light } from "#/components/Code";
import { ConnIcon } from "#/components/Connectors";
import { C } from "#/components/shell";
import { codeApi } from "#/lib/code";
import { connApi } from "#/lib/connectors";
import { CodeShell } from "../index";
import { BackLink } from "./index";

export const Route = createFileRoute("/_app/code/$projectId/rules")({
	component: Rules,
});

function Rules() {
	const { projectId } = Route.useParams();
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: ["code", "project", projectId],
		queryFn: () => codeApi.project(projectId),
	});
	const [notes, setNotes] = useState("");
	const [allow, setAllow] = useState<string[]>([]);
	const [deny, setDeny] = useState<string[]>([]);
	const [hidden, setHidden] = useState<string[]>([]);
	const [conns, setConns] = useState<string[]>([]);
	const cq = useQuery({ queryKey: ["connectors"], queryFn: connApi.list });
	const available = [...(cq.data?.mine ?? []), ...(cq.data?.shared ?? [])];
	const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
	const [err, setErr] = useState<string | null>(null);
	useEffect(() => {
		if (!q.data) return;
		setNotes(q.data.notes);
		setAllow(q.data.allow);
		setDeny(q.data.deny);
		setHidden(q.data.hidden);
		setConns(q.data.connectors ?? []);
	}, [q.data]);
	async function save() {
		setSaved("saving");
		setErr(null);
		try {
			await codeApi.editProject(projectId, {
				notes,
				allow,
				deny,
				hidden,
				connectors: conns,
			});
			await qc.invalidateQueries({ queryKey: ["code", "project", projectId] });
			setSaved("saved");
			setTimeout(() => setSaved("idle"), 1800);
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't save.");
			setSaved("idle");
		}
	}
	return (
		<CodeShell
			back={{
				to: "/code/$projectId",
				params: { projectId },
				label: q.data?.project.name ?? "Project",
			}}
		>
			<BackLink
				to="/code/$projectId"
				params={{ projectId }}
				label={q.data?.project.name ?? "Project"}
			/>
			<header
				style={{
					display: "flex",
					alignItems: "flex-end",
					gap: 12,
					flexWrap: "wrap",
				}}
			>
				<h1
					style={{
						fontFamily: C.serif,
						fontWeight: 400,
						fontSize: 40,
						margin: 0,
						flex: 1,
					}}
				>
					Project rules
				</h1>
				<button
					type="button"
					className="q-btn"
					onClick={save}
					disabled={saved === "saving"}
					style={dark}
				>
					{saved === "saving"
						? "Saving…"
						: saved === "saved"
							? "Saved"
							: "Save"}
				</button>
			</header>
			{err && <p style={{ color: "var(--q-c-b42318)" }}>{err}</p>}
			<div
				className="q-rules"
				style={{
					display: "grid",
					gridTemplateColumns: "minmax(0,1.3fr) minmax(0,1fr)",
					gap: 18,
					marginTop: 22,
				}}
			>
				<section style={box}>
					<h2 style={h2}>Project notes</h2>
					<p style={sub}>
						Saved as <code style={{ fontFamily: C.mono }}>QUILL.md</code>. Quill
						reads it before every task. Write it like a note to a new helper.
					</p>
					<textarea
						value={notes}
						onChange={(e) => setNotes(e.target.value)}
						aria-label="Project notes"
						rows={16}
						style={{
							width: "100%",
							boxSizing: "border-box",
							border: `1px solid ${C.line2}`,
							borderRadius: 12,
							padding: 12,
							fontFamily: C.mono,
							fontSize: 13,
							lineHeight: 1.6,
							resize: "vertical",
							color: C.ink,
							background: C.paper,
						}}
					/>
				</section>
				<div style={{ display: "grid", gap: 18, alignContent: "start" }}>
					<ListEditor
						title="Run without asking"
						sub="Quill runs these straight away. Anything else, it asks first."
						items={allow}
						onChange={setAllow}
						placeholder="bash tests/run.sh"
						tone="var(--q-c-1c7a45)"
					/>
					<ListEditor
						title="Never run"
						sub="Blocked even if you say yes."
						items={deny}
						onChange={setDeny}
						placeholder="rm -rf"
						tone="var(--q-c-b42318)"
					/>
					<section style={box}>
						<h2 style={h2}>Connectors</h2>
						<p style={sub}>
							Tasks in this project can use these. Each tool keeps its Allow,
							Ask or Off setting, and Ask tools wait for your yes.
						</p>
						{available.length === 0 ? (
							<p style={{ ...sub, margin: 0 }}>
								No connectors yet. Add them in Settings → Connections.
							</p>
						) : (
							<div style={{ display: "grid", gap: 6 }}>
								{available.map((c) => {
									const on = conns.includes(c.id);
									return (
										<label
											key={c.id}
											className="q-row"
											style={{
												display: "flex",
												alignItems: "center",
												gap: 10,
												padding: "8px 10px",
												borderRadius: 12,
												border: `1px solid ${C.line}`,
												cursor: "pointer",
												opacity: c.status === "ok" ? 1 : 0.6,
											}}
										>
											<ConnIcon kind={c.kind} name={c.name} size={28} />
											<span style={{ flex: 1, minWidth: 0 }}>
												<span
													style={{
														display: "block",
														fontWeight: 600,
														fontSize: 14,
													}}
												>
													{c.name}
												</span>
												<span
													style={{
														display: "block",
														fontSize: 12.5,
														color: C.quiet,
													}}
												>
													{c.status === "ok"
														? c.mine
															? c.place
															: `${c.owner}'s · look only`
														: "Needs attention in Connections"}
												</span>
											</span>
											<input
												type="checkbox"
												checked={on}
												onChange={() =>
													setConns(
														on
															? conns.filter((x) => x !== c.id)
															: [...conns, c.id],
													)
												}
												aria-label={`Let tasks use ${c.name}`}
												style={{ width: 18, height: 18 }}
											/>
										</label>
									);
								})}
							</div>
						)}
					</section>
					<ListEditor
						title="Files Quill can't open"
						sub="Passwords and keys stay private. End a folder with /, or use *.ext."
						items={hidden}
						onChange={setHidden}
						placeholder="config/mail.env"
						tone="var(--q-c-6b6b66)"
					/>
				</div>
			</div>
		</CodeShell>
	);
}

const box = {
	background: "var(--q-c-ffffff)",
	border: `1px solid ${C.line}`,
	borderRadius: 18,
	padding: 18,
};
const h2 = { margin: 0, fontSize: 16, fontWeight: 600 };
const sub = {
	margin: "4px 0 12px",
	fontSize: 13.5,
	color: C.quiet,
	lineHeight: 1.45,
};

function ListEditor({
	title,
	sub: text,
	items,
	onChange,
	placeholder,
	tone,
}: {
	title: string;
	sub: string;
	items: string[];
	onChange: (v: string[]) => void;
	placeholder: string;
	tone: string;
}) {
	const [draft, setDraft] = useState("");
	const add = () => {
		const v = draft.trim();
		if (v && !items.includes(v)) onChange([...items, v]);
		setDraft("");
	};
	return (
		<section style={box}>
			<h2 style={h2}>{title}</h2>
			<p style={sub}>{text}</p>
			<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
				{items.map((it) => (
					<span
						key={it}
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 4,
							fontFamily: C.mono,
							fontSize: 12.5,
							padding: "4px 4px 4px 10px",
							borderRadius: 8,
							background: C.wash,
						}}
					>
						<span
							aria-hidden="true"
							style={{
								width: 6,
								height: 6,
								borderRadius: 3,
								background: tone,
								marginRight: 2,
							}}
						/>
						{it}
						<button
							type="button"
							aria-label={`Remove ${it}`}
							onClick={() => onChange(items.filter((x) => x !== it))}
							style={{
								border: 0,
								background: "none",
								cursor: "pointer",
								color: C.quiet,
								fontSize: 15,
								lineHeight: 1,
								padding: "0 4px",
							}}
						>
							×
						</button>
					</span>
				))}
			</div>
			<div style={{ display: "flex", gap: 6, marginTop: 10 }}>
				<input
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") add();
					}}
					placeholder={placeholder}
					aria-label={`Add to ${title}`}
					style={{
						flex: 1,
						minWidth: 0,
						border: `1px solid ${C.line2}`,
						borderRadius: 10,
						padding: "8px 10px",
						fontFamily: C.mono,
						fontSize: 14,
					}}
				/>
				<button
					type="button"
					className="q-btn"
					onClick={add}
					style={{ ...light, padding: "6px 12px" }}
				>
					Add
				</button>
			</div>
		</section>
	);
}
