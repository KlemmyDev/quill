import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ArtifactBody, KindIcon, when } from "#/components/Artifacts";
import { ConfirmDialog } from "#/components/Dialog";
import { Avatar, C } from "#/components/shell";
import { type ArtifactDetail, KIND_LABEL, shelfApi } from "#/lib/artifacts";

export const Route = createFileRoute("/_app/shelf/$artifactId")({
	component: Shared,
});

function Shared() {
	const { artifactId } = Route.useParams();
	const qc = useQueryClient();
	const nav = useNavigate();
	const q = useQuery({
		queryKey: ["shelf-item", artifactId],
		queryFn: async () => {
			const d = await shelfApi.get(artifactId);
			// Opening it clears its "New" badge.
			void qc.invalidateQueries({ queryKey: ["shelf"] });
			return d;
		},
	});
	const [busy, setBusy] = useState(false);
	const [takingDown, setTakingDown] = useState(false);
	const d = q.data;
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
					<p>That's not on the shelf any more.</p>
					<Link to="/artifacts" search={{ tab: "shelf" }}>
						Back to the Family shelf
					</Link>
				</div>
			</main>
		);
	const pending = d?.share_state === "pending";
	const name = d?.owner.display_name ?? "";
	// The body view expects a full artifact; the shelf only shows one version.
	const asDetail: ArtifactDetail | undefined = d && {
		...d,
		versions: d.shelf_version,
		chat_title: null,
		history: [
			{
				version: d.shelf_version,
				content: d.content,
				message_id: null,
				created_at: d.version_at,
			},
		],
	};

	async function copy() {
		if (!d) return;
		setBusy(true);
		try {
			const r = await shelfApi.copy(d.id);
			await qc.invalidateQueries({ queryKey: ["artifacts"] });
			nav({ to: "/artifacts/$artifactId", params: { artifactId: r.id } });
		} finally {
			setBusy(false);
		}
	}
	async function decide(yes: boolean) {
		if (!d) return;
		setBusy(true);
		try {
			if (yes) await shelfApi.approve(d.id);
			else await shelfApi.unshare(d.id);
			await qc.invalidateQueries({ queryKey: ["shelf"] });
			if (yes) await q.refetch();
			else nav({ to: "/artifacts", search: { tab: "shelf" } });
		} finally {
			setBusy(false);
		}
	}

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
				}}
			>
				<Link
					to="/artifacts"
					search={{ tab: "shelf" }}
					className="q-row q-viewer-back"
					aria-label="Back to the Family shelf"
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 2,
						color: C.ink,
						textDecoration: "none",
						fontSize: 16,
						padding: "8px 10px 8px 4px",
						borderRadius: 10,
					}}
				>
					<svg
						width="22"
						height="22"
						viewBox="0 0 24 24"
						fill="none"
						stroke={C.ink}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M15 5l-7 7 7 7" />
					</svg>
					<span className="q-hide-phone">Family shelf</span>
				</Link>
				{d && (
					<span className="q-hide-phone">
						<KindIcon kind={d.kind} size={13} />
					</span>
				)}
				<div className="q-viewer-title" style={{ minWidth: 0, flex: 1 }}>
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
						{d?.title ?? " "}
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
						{d
							? `${KIND_LABEL[d.kind]} · shared by ${d.mine ? "you" : name}`
							: " "}
					</div>
				</div>
			</header>
			{pending && d?.can_manage && (
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						flexWrap: "wrap",
						padding: "12px 16px",
						background: "var(--q-c-fffaf0)",
						borderBottom: "1px solid var(--q-c-f3dfb2)",
					}}
				>
					<span style={{ flex: "1 1 220px", fontSize: 14.5 }}>
						<b>{name} asked to share this</b> with{" "}
						{d.shared_with_names.join(", ") || "the family"}. Nobody else sees
						it until you say yes.
					</span>
					<button
						type="button"
						className="q-btn"
						disabled={busy}
						onClick={() => decide(false)}
						style={{
							...pill,
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							color: C.ink,
						}}
					>
						Not now
					</button>
					<button
						type="button"
						className="q-btn"
						disabled={busy}
						onClick={() => decide(true)}
						style={{ ...pill, background: C.ink, color: "var(--q-c-ffffff)" }}
					>
						Yes, share it
					</button>
				</div>
			)}
			<div
				className="q-shared"
				style={{ flex: 1, minHeight: 0, display: "flex" }}
			>
				<div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
					{asDetail ? (
						<ArtifactBody
							a={asDetail}
							version={asDetail.versions}
							view="preview"
						/>
					) : (
						<div style={{ padding: 24, color: C.quiet }}>Opening…</div>
					)}
				</div>
				{d && (
					<aside
						className="q-shared-side"
						style={{
							width: 300,
							flex: "none",
							borderLeft: `1px solid ${C.line}`,
							background: "var(--q-c-ffffff)",
							padding: 20,
							overflowY: "auto",
						}}
					>
						<div style={{ display: "flex", alignItems: "center", gap: 12 }}>
							<Avatar name={name} color={d.owner.color} size={40} />
							<div>
								<div style={{ fontWeight: 600, fontSize: 15 }}>
									Made by {d.mine ? "you" : name}
								</div>
								<div style={{ fontSize: 13, color: C.quiet }}>
									{when(d.shared_at ?? d.updated_at)} · v{d.shelf_version}
								</div>
							</div>
						</div>
						<ul
							style={{
								listStyle: "none",
								padding: 0,
								margin: "18px 0",
								display: "grid",
								gap: 10,
								fontSize: 14,
								color: C.ink,
								lineHeight: 1.45,
							}}
						>
							{!d.for_me && (
								<li style={{ color: C.quiet }}>
									Shared with {d.shared_with_names.join(", ") || "the family"}.
									You can see it because you're a parent.
								</li>
							)}
							<li>
								You can use it. Only {d.mine ? "you" : name} can change it.
							</li>
							{d.share_follow && (
								<li>
									It updates here when {d.mine ? "you make" : `${name} makes`} a
									new version.
								</li>
							)}
							{!d.mine && d.share_allow_copy && (
								<li>
									Make your own copy to change it. {name}'s stays as it is.
								</li>
							)}
						</ul>
						{!d.mine && d.share_allow_copy && !pending && (
							<button
								type="button"
								className="q-btn"
								disabled={busy}
								onClick={copy}
								style={{
									...pill,
									width: "100%",
									justifyContent: "center",
									background: C.ink,
									color: "var(--q-c-ffffff)",
									padding: "11px 16px",
									fontSize: 14.5,
								}}
							>
								Make my own copy
							</button>
						)}
						{d.can_manage && !pending && (
							<div
								style={{
									marginTop: 24,
									paddingTop: 16,
									borderTop: `1px solid ${C.line}`,
								}}
							>
								<div
									style={{
										fontSize: 12.5,
										fontWeight: 600,
										textTransform: "uppercase",
										letterSpacing: ".06em",
										color: C.quiet,
										marginBottom: 8,
									}}
								>
									Parent options
								</div>
								<button
									type="button"
									className="q-btn"
									onClick={() => setTakingDown(true)}
									style={{
										...pill,
										background: "var(--q-c-ffffff)",
										border: `1px solid ${C.line}`,
										color: "var(--q-c-b42318)",
									}}
								>
									Take it off the shelf
								</button>
							</div>
						)}
					</aside>
				)}
			</div>
			{d && (
				<ConfirmDialog
					open={takingDown}
					onClose={() => setTakingDown(false)}
					title={`Take “${d.title}” off the shelf?`}
					body={`It goes back to being private to ${name}. Nothing is deleted.`}
					confirm="Take it off"
					danger
					onConfirm={async () => {
						await shelfApi.unshare(d.id);
						await qc.invalidateQueries({ queryKey: ["shelf"] });
						nav({ to: "/artifacts", search: { tab: "shelf" } });
					}}
				/>
			)}
		</main>
	);
}

const pill = {
	display: "inline-flex",
	alignItems: "center",
	border: 0,
	borderRadius: 999,
	padding: "8px 14px",
	font: "inherit",
	fontSize: 13.5,
	fontWeight: 600,
	cursor: "pointer",
	whiteSpace: "nowrap" as const,
};
