import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
	ArtifactBody,
	BackToChats,
	KindIcon,
	ShareButton,
	VersionStepper,
	when,
} from "#/components/Artifacts";
import { C, Icon } from "#/components/shell";
import { artifactsApi, frameUrl, KIND_LABEL } from "#/lib/artifacts";
import { useMe } from "#/lib/session";

export const Route = createFileRoute("/_app/artifacts/$artifactId")({
	validateSearch: (s: Record<string, unknown>): { v?: number } =>
		Number(s.v) > 0 ? { v: Number(s.v) } : {},
	component: FullScreen,
});

function FullScreen() {
	const kid = useMe().role === "kid";
	const { artifactId } = Route.useParams();
	const { v } = Route.useSearch();
	const q = useQuery({
		queryKey: ["artifact", artifactId],
		queryFn: () => artifactsApi.get(artifactId),
	});
	const a = q.data;
	const [version, setVersion] = useState(v ?? 0);
	useEffect(() => {
		if (a && !version) setVersion(a.history.length);
	}, [a, version]);
	const [view, setView] = useState<"preview" | "code">("preview");
	if (q.isError)
		return (
			<main
				style={{
					flex: 1,
					display: "grid",
					placeItems: "center",
					color: C.quiet,
				}}
			>
				<div style={{ textAlign: "center" }}>
					<p>That artifact isn't here any more.</p>
					<Link to="/artifacts">Back to the list</Link>
				</div>
			</main>
		);
	const cur = a?.history.find((h) => h.version === version);
	return (
		<main
			className="q-page-in q-viewer"
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				flexDirection: "column",
				background: C.paper,
			}}
		>
			{/* On phones this toolbar floats over the artifact as glass buttons. */}
			<header
				className="q-viewer-bar"
				style={{
					display: "flex",
					alignItems: "center",
					gap: 12,
					padding: "10px 16px",
					paddingTop: "max(10px, env(safe-area-inset-top))",
					borderBottom: `1px solid ${C.line}`,
					background: "var(--q-c-ffffff)",
					flexWrap: "wrap",
				}}
			>
				<BackToChats
					to="/artifacts"
					label={kid ? "My stuff" : "My artifacts"}
					compact
				/>
				{a && (
					<span className="q-hide-phone">
						<KindIcon kind={a.kind} size={13} />
					</span>
				)}
				<div
					className="q-viewer-title"
					style={{ minWidth: 0, flex: "1 1 160px" }}
				>
					<div
						style={{
							fontFamily: C.serif,
							fontSize: 24,
							lineHeight: 1.1,
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
						}}
					>
						{a?.title ?? " "}
					</div>
					<div
						style={{
							fontSize: 12.5,
							color: C.quiet,
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
						}}
					>
						{a && cur
							? `${KIND_LABEL[a.kind]} · v${cur.version} · ${when(cur.created_at)}`
							: " "}
					</div>
				</div>
				{a && (
					<div
						className="q-viewer-actions"
						style={{
							display: "flex",
							alignItems: "center",
							gap: 8,
							flexWrap: "wrap",
						}}
					>
						{/* Phones: one button flips between the page and its code. */}
						<button
							type="button"
							className="q-btn q-show-phone"
							aria-pressed={view === "code"}
							aria-label={
								view === "code" ? "Show the preview" : "Show the code"
							}
							title={view === "code" ? "Preview" : "Code"}
							onClick={() => setView(view === "code" ? "preview" : "code")}
							style={{
								display: "grid",
								placeItems: "center",
								border: 0,
								cursor: "pointer",
								background: view === "code" ? C.ink : "transparent",
								color: view === "code" ? "var(--q-c-ffffff)" : C.ink,
							}}
						>
							<svg
								width="18"
								height="18"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2.1"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M8 7l-5 5 5 5M16 7l5 5-5 5" />
							</svg>
						</button>
						<span
							className="q-hide-phone"
							role="tablist"
							aria-label="View"
							style={{
								display: "inline-flex",
								background: C.wash,
								borderRadius: 999,
								padding: 3,
							}}
						>
							{(["preview", "code"] as const).map((x) => (
								<button
									key={x}
									type="button"
									role="tab"
									aria-selected={view === x}
									onClick={() => setView(x)}
									style={{
										border: 0,
										borderRadius: 999,
										padding: "5px 12px",
										font: "inherit",
										fontSize: 13,
										fontWeight: 600,
										cursor: "pointer",
										background:
											view === x ? "var(--q-c-ffffff)" : "transparent",
										color: view === x ? C.ink : C.quiet,
										boxShadow:
											view === x ? "0 1px 3px rgba(20,20,30,.12)" : "none",
									}}
								>
									{x === "preview" ? "Preview" : "Code"}
								</button>
							))}
						</span>
						<VersionStepper
							version={version || a.history.length}
							count={a.history.length}
							onChange={setVersion}
						/>
						{a.kind !== "markdown" && cur && (
							<a
								href={frameUrl(a.id, cur.version)}
								target="_blank"
								rel="noreferrer"
								className="q-btn q-hide-phone"
								style={{
									fontSize: 13,
									fontWeight: 600,
									color: C.ink,
									textDecoration: "none",
									padding: "7px 12px",
									borderRadius: 999,
									border: `1px solid ${C.line}`,
									background: "var(--q-c-ffffff)",
								}}
							>
								Open in new tab
							</a>
						)}
						<ShareButton a={a} />
						{a.chat_id && (
							<Link
								to="/chat/$chatId"
								params={{ chatId: a.chat_id }}
								className="q-btn q-viewer-change"
								aria-label="Change it with Quill"
								style={{
									fontSize: 13,
									fontWeight: 600,
									color: "var(--q-c-ffffff)",
									textDecoration: "none",
									padding: "7px 12px",
									borderRadius: 999,
									background: C.ink,
								}}
							>
								<span className="q-hide-phone">Change it with Quill</span>
								<span className="q-show-phone" style={{ display: "grid" }}>
									{Icon.pen({
										size: 18,
										width: 1.9,
										color: "var(--q-c-ffffff)",
									})}
								</span>
							</Link>
						)}
					</div>
				)}
			</header>
			<div
				className="q-viewer-body"
				// Text and code scroll under the floating buttons on phones; a page
				// (its own scroller) starts below them instead.
				data-under={
					a && (view === "code" || a.kind === "markdown") ? "" : undefined
				}
				data-code={view === "code" ? "" : undefined}
				style={{ flex: 1, minHeight: 0 }}
			>
				{a ? (
					<ArtifactBody
						a={a}
						version={version || a.history.length}
						view={view}
					/>
				) : (
					<div style={{ padding: 24, color: C.quiet }}>Opening…</div>
				)}
			</div>
		</main>
	);
}
