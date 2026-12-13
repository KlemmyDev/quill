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
import { C } from "#/components/shell";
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
			className="q-page-in"
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				flexDirection: "column",
				background: C.paper,
			}}
		>
			<header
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
				<div style={{ minWidth: 0, flex: "1 1 160px" }}>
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
						style={{
							display: "flex",
							alignItems: "center",
							gap: 8,
							flexWrap: "wrap",
						}}
					>
						<span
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
								className="q-btn"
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
								Change it with Quill
							</Link>
						)}
					</div>
				)}
			</header>
			<div style={{ flex: 1, minHeight: 0 }}>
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
