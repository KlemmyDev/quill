import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { card, light, Section, TaskBox, TaskRow } from "#/components/Code";
import { ConfirmDialog } from "#/components/Dialog";
import { C } from "#/components/shell";
import { ACTIVE, codeApi, OPEN } from "#/lib/code";
import { desktop } from "#/lib/desktop";
import { CodeShell } from "../index";

export const Route = createFileRoute("/_app/code/$projectId/")({
	component: ProjectPage,
});

export function BackLink({
	to,
	label,
	params,
}: {
	to: string;
	label: string;
	params?: Record<string, string>;
}) {
	return (
		<Link
			// biome-ignore lint/suspicious/noExplicitAny: shared back link for a few known routes
			to={to as any}
			// biome-ignore lint/suspicious/noExplicitAny: see above
			params={params as any}
			className="q-row q-hide-phone"
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 2,
				color: C.quiet,
				textDecoration: "none",
				fontSize: 14,
				padding: "4px 8px 4px 2px",
				borderRadius: 8,
				marginBottom: 10,
			}}
		>
			<svg
				width="18"
				height="18"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="2.2"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<path d="M15 5l-7 7 7 7" />
			</svg>
			{label}
		</Link>
	);
}

function ProjectPage() {
	const { projectId } = Route.useParams();
	const nav = useNavigate();
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: ["code", "project", projectId],
		queryFn: () => codeApi.project(projectId),
		refetchInterval: (q) =>
			q.state.data?.tasks.some((t) => ACTIVE.includes(t.status)) ? 2000 : false,
	});
	const [showFiles, setShowFiles] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const d = q.data;
	if (q.isError)
		return (
			<CodeShell>
				<p style={{ color: C.quiet }}>That project isn't here any more.</p>
				<Link to="/code">Back to Code</Link>
			</CodeShell>
		);
	const open = (d?.tasks ?? []).filter((t) => OPEN.includes(t.status));
	const done = (d?.tasks ?? []).filter((t) => !OPEN.includes(t.status));
	return (
		<CodeShell
			actions={
				<>
					<Link
						to="/code/$projectId/rules"
						params={{ projectId }}
						aria-label="Project rules"
						title="Project rules"
					>
						<svg
							width="20"
							height="20"
							viewBox="0 0 24 24"
							fill="none"
							stroke={C.ink}
							strokeWidth="1.9"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M7 3h8l4 4v14H7z" />
							<path d="M15 3v4h4M10 12h6M10 16h6" />
						</svg>
					</Link>
					{d && (
						<button
							type="button"
							onClick={() => setDeleting(true)}
							aria-label="Delete this project"
							title="Delete this project"
						>
							<svg
								width="20"
								height="20"
								viewBox="0 0 24 24"
								fill="none"
								stroke="var(--q-c-b42318)"
								strokeWidth="1.9"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
							</svg>
						</button>
					)}
				</>
			}
		>
			<BackLink to="/code" label="Code" />
			<header
				style={{
					display: "flex",
					alignItems: "flex-end",
					gap: 12,
					flexWrap: "wrap",
				}}
			>
				<div style={{ flex: 1, minWidth: 220 }}>
					<h1
						style={{
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 40,
							margin: 0,
							lineHeight: 1.05,
						}}
					>
						{d?.project.name ?? " "}
					</h1>
					<p style={{ color: C.quiet, margin: "6px 0 0", fontSize: 14.5 }}>
						{d?.project.description ||
							"Quill reads the project notes in QUILL.md before every task."}
					</p>
				</div>
				<Link
					to="/code/$projectId/rules"
					params={{ projectId }}
					className="q-hide-phone"
					style={light}
				>
					Project rules
				</Link>
			</header>
			<div style={{ marginTop: 22 }}>
				{d && (
					<TaskBox
						projects={[d.project]}
						projectId={projectId}
						autoFocus
						placeholder={`What should change in ${d.project.name}?`}
					/>
				)}
			</div>
			{open.length > 0 && (
				<Section title={`Open · ${open.length}`}>
					<div style={card}>
						{open.map((t) => (
							<TaskRow key={t.id} t={t} />
						))}
					</div>
				</Section>
			)}
			{done.length > 0 && (
				<Section title="Done">
					<div style={card}>
						{done.slice(0, 20).map((t) => (
							<TaskRow key={t.id} t={t} />
						))}
					</div>
				</Section>
			)}
			{d && (
				<Section
					title={`Files · ${d.files.length}`}
					aside={
						<button
							type="button"
							onClick={() => setShowFiles(!showFiles)}
							style={{
								border: 0,
								background: "none",
								font: "inherit",
								fontSize: 13,
								color: C.quiet,
								cursor: "pointer",
							}}
						>
							{showFiles ? "Hide" : "Show"}
						</button>
					}
				>
					<div
						style={{
							...card,
							padding: "10px 14px",
							fontSize: 13,
							color: C.quiet,
						}}
					>
						<div
							style={{
								fontFamily: C.mono,
								fontSize: 12.5,
								wordBreak: "break-all",
							}}
						>
							{d.folder}
						</div>
						{desktop() && d.project.folder && (
							<button
								type="button"
								className="q-btn"
								onClick={() => void desktop()?.showFolder(d.folder)}
								style={{
									marginTop: 6,
									border: 0,
									background: "none",
									padding: 0,
									font: "inherit",
									fontSize: 13,
									color: C.ink,
									textDecoration: "underline",
									cursor: "pointer",
								}}
							>
								{desktop()?.platform === "win32"
									? "Show in Explorer"
									: "Show in Finder"}
							</button>
						)}
						{d.head && (
							<div style={{ marginTop: 4 }}>
								Last change: {d.head.replace(/^\S+\s/, "")}
							</div>
						)}
						{showFiles && (
							<ul
								className="q-fade"
								style={{
									listStyle: "none",
									margin: "10px 0 0",
									padding: 0,
									fontFamily: C.mono,
									fontSize: 12.5,
									color: C.ink,
									columns: "2 220px",
									lineHeight: 1.8,
								}}
							>
								{d.files.map((f) => (
									<li
										key={f}
										style={{
											breakInside: "avoid",
											overflow: "hidden",
											textOverflow: "ellipsis",
											whiteSpace: "nowrap",
										}}
									>
										{f}
									</li>
								))}
							</ul>
						)}
					</div>
				</Section>
			)}
			{d && (
				<div className="q-hide-phone" style={{ marginTop: 36 }}>
					<button
						type="button"
						onClick={() => setDeleting(true)}
						style={{
							border: 0,
							background: "none",
							font: "inherit",
							fontSize: 14,
							color: "var(--q-c-b42318)",
							cursor: "pointer",
							padding: 0,
						}}
					>
						Delete this project
					</button>
				</div>
			)}
			{d && (
				<ConfirmDialog
					open={deleting}
					onClose={() => setDeleting(false)}
					title={`Delete ${d.project.name}?`}
					body="The project folder and all its tasks are removed from the home server. This can't be undone."
					confirm="Delete project"
					danger
					onConfirm={async () => {
						await codeApi.deleteProject(projectId);
						await qc.invalidateQueries({ queryKey: ["code"] });
						nav({ to: "/code" });
					}}
				/>
			)}
		</CodeShell>
	);
}
