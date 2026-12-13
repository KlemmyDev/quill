import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { when } from "#/components/Artifacts";
import { light } from "#/components/Code";
import { C } from "#/components/shell";
import { codeApi } from "#/lib/code";
import { BackLink } from "./$projectId/index";
import { CodeShell } from "./index";

export const Route = createFileRoute("/_app/code/history")({
	component: History,
});

function History() {
	const qc = useQueryClient();
	const q = useQuery({ queryKey: ["code", "tasks"], queryFn: codeApi.tasks });
	const [err, setErr] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const applied = (q.data?.tasks ?? []).filter(
		(t) => t.status === "applied" && t.applied_commit,
	);
	async function undo(id: string) {
		setBusy(id);
		setErr(null);
		try {
			await codeApi.undo(id);
			await qc.invalidateQueries({ queryKey: ["code"] });
		} catch (e) {
			setErr(e instanceof Error ? e.message : "Couldn't undo that.");
		} finally {
			setBusy(null);
		}
	}
	return (
		<CodeShell>
			<BackLink to="/code" label="Code" />
			<h1
				style={{
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: 40,
					margin: 0,
				}}
			>
				Undo history
			</h1>
			<p
				style={{
					color: C.quiet,
					margin: "6px 0 0",
					fontSize: 14.5,
					maxWidth: 620,
					lineHeight: 1.5,
				}}
			>
				Every applied task saves an undo point first. Undo puts those files back
				how they were, as a new change, so nothing is lost.
			</p>
			{err && <p style={{ color: "var(--q-c-b42318)" }}>{err}</p>}
			<ol
				style={{
					listStyle: "none",
					padding: 0,
					margin: "24px 0 0",
					display: "grid",
					gap: 0,
				}}
			>
				{applied.length === 0 && !q.isLoading && (
					<li style={{ color: C.quiet }}>Nothing applied yet.</li>
				)}
				{applied.map((t) => (
					<li
						key={t.id}
						style={{
							display: "flex",
							gap: 14,
							alignItems: "center",
							padding: "14px 4px",
							borderBottom: `1px solid ${C.line}`,
							flexWrap: "wrap",
						}}
					>
						<span
							style={{ width: 80, fontSize: 13, color: C.quiet, flex: "none" }}
						>
							{when(t.updated_at)}
						</span>
						<div style={{ flex: "1 1 220px", minWidth: 0 }}>
							<Link
								to="/code/task/$taskId"
								params={{ taskId: t.id }}
								style={{
									fontWeight: 600,
									color: C.ink,
									textDecoration: t.undone ? "line-through" : "none",
								}}
							>
								{t.title}
							</Link>
							<div style={{ fontSize: 13, color: C.quiet, marginTop: 2 }}>
								{t.project_name} · {t.files} file{t.files === 1 ? "" : "s"} ·{" "}
								<span style={{ fontFamily: C.mono }}>
									{t.applied_commit?.slice(0, 7)}
								</span>
							</div>
						</div>
						{t.undone ? (
							<span style={{ fontSize: 13, color: C.quiet }}>Undone</span>
						) : (
							<button
								type="button"
								className="q-btn"
								disabled={busy === t.id}
								onClick={() => undo(t.id)}
								style={{ ...light, padding: "6px 14px" }}
							>
								{busy === t.id ? "Undoing…" : "Undo"}
							</button>
						)}
					</li>
				))}
			</ol>
		</CodeShell>
	);
}
