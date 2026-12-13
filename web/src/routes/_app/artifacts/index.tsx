import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { KindIcon, Thumb, when } from "#/components/Artifacts";
import { ConfirmDialog, PromptDialog } from "#/components/Dialog";
import { FloatBack } from "#/components/PageBack";
import { ShareBadge } from "#/components/Sharing";
import { ShelfView } from "#/components/Shelf";
import { C, Icon } from "#/components/shell";
import {
	type Artifact,
	type ArtifactKind,
	artifactsApi,
	KIND_LABEL,
	shelfApi,
} from "#/lib/artifacts";
import { useMe } from "#/lib/session";

export const Route = createFileRoute("/_app/artifacts/")({
	validateSearch: (s: Record<string, unknown>): { tab?: "shelf" } =>
		s.tab === "shelf" ? { tab: "shelf" } : {},
	component: Library,
});

const FILTERS: { key: "all" | ArtifactKind; label: string }[] = [
	{ key: "all", label: "All" },
	{ key: "html", label: "Interactive" },
	{ key: "markdown", label: "Documents" },
	{ key: "svg", label: "Pictures" },
];

function Library() {
	const kid = useMe().role === "kid";
	const { tab } = Route.useSearch();
	const onShelf = tab === "shelf";
	const q = useQuery({ queryKey: ["artifacts"], queryFn: artifactsApi.list });
	const shelfQ = useQuery({ queryKey: ["shelf"], queryFn: shelfApi.list });
	const shelfNew = (shelfQ.data?.items ?? []).filter((i) => i.new).length;
	const requests = shelfQ.data?.requests.length ?? 0;
	const [filter, setFilter] = useState<"all" | ArtifactKind>("all");
	const [search, setSearch] = useState("");
	const all = q.data?.artifacts ?? [];
	const shown = useMemo(() => {
		const s = search.trim().toLowerCase();
		return all.filter(
			(a) =>
				(filter === "all" || a.kind === filter) &&
				(!s || a.title.toLowerCase().includes(s)),
		);
	}, [all, filter, search]);
	return (
		<main
			className="q-page-in q-scroll"
			style={{ flex: 1, minWidth: 0, overflowY: "auto", background: C.paper }}
		>
			<FloatBack to="/chat" label="Chats" noBack />
			<div
				className="q-lib"
				style={{ maxWidth: 1180, margin: "0 auto", padding: "36px 32px 64px" }}
			>
				<header
					style={{
						display: "flex",
						alignItems: "flex-end",
						justifyContent: "space-between",
						gap: 16,
						flexWrap: "wrap",
					}}
				>
					<div>
						<h1
							style={{
								fontFamily: C.serif,
								fontWeight: 400,
								fontSize: 44,
								lineHeight: 1.05,
								margin: 0,
								letterSpacing: "-0.01em",
							}}
						>
							{onShelf ? "Family shelf" : kid ? "My stuff" : "My artifacts"}
						</h1>
						<p style={{ margin: "6px 0 0", color: C.quiet, fontSize: 15 }}>
							{onShelf
								? "Open anything to use it. Make your own copy to change it."
								: kid
									? "Everything Quill has made for you, saved at home."
									: "Everything Quill has made for you. Private to you, saved at home."}
						</p>
					</div>
					<Link
						to="/chat"
						search={{ new: true }}
						className="q-btn"
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 8,
							background: C.ink,
							color: "var(--q-c-ffffff)",
							textDecoration: "none",
							borderRadius: 999,
							padding: "10px 16px",
							fontSize: 14.5,
							fontWeight: 600,
						}}
					>
						{Icon.plus({ size: 15, width: 2.2, color: "var(--q-c-ffffff)" })}
						Make something new
					</Link>
				</header>
				<nav
					aria-label="Artifacts"
					style={{
						display: "inline-flex",
						gap: 4,
						marginTop: 24,
						padding: 4,
						borderRadius: 999,
						background: C.wash,
					}}
				>
					{(
						[
							[undefined, "Mine", all.length, 0],
							[
								"shelf",
								"Family shelf",
								shelfQ.data?.items.length ?? 0,
								shelfNew + requests,
							],
						] as const
					).map(([t, label, n, dot]) => {
						const on = (t === "shelf") === onShelf;
						return (
							<Link
								key={label}
								to="/artifacts"
								search={t ? { tab: t } : {}}
								aria-current={on ? "page" : undefined}
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: 7,
									padding: "8px 16px",
									borderRadius: 999,
									fontSize: 14.5,
									fontWeight: 600,
									textDecoration: "none",
									color: on ? C.ink : C.quiet,
									background: on ? "var(--q-c-ffffff)" : "transparent",
									boxShadow: on ? "0 1px 3px rgba(20,20,30,.12)" : "none",
									transition: "background .2s, color .2s",
								}}
							>
								{label}
								<span
									style={{ opacity: 0.55, fontVariantNumeric: "tabular-nums" }}
								>
									{n}
								</span>
								{dot > 0 && (
									<span
										title={`${dot} new`}
										style={{
											minWidth: 18,
											height: 18,
											padding: "0 5px",
											borderRadius: 9,
											background: "var(--q-c-e07a2e)",
											color: "var(--q-c-ffffff)",
											fontSize: 11.5,
											display: "grid",
											placeItems: "center",
										}}
									>
										{dot}
									</span>
								)}
							</Link>
						);
					})}
				</nav>
				{onShelf ? (
					<ShelfView data={shelfQ.data} loading={shelfQ.isLoading} />
				) : (
					<>
						<div
							style={{
								display: "flex",
								gap: 10,
								alignItems: "center",
								margin: "26px 0 20px",
								flexWrap: "wrap",
							}}
						>
							<label
								style={{
									display: "flex",
									alignItems: "center",
									gap: 8,
									background: "var(--q-c-ffffff)",
									border: `1px solid ${C.line}`,
									borderRadius: 999,
									padding: "0 14px",
									minHeight: 40,
									flex: "1 1 220px",
									maxWidth: 340,
								}}
							>
								{Icon.search({ size: 15, color: C.quiet })}
								<input
									value={search}
									onChange={(e) => setSearch(e.target.value)}
									placeholder="Search artifacts"
									aria-label="Search artifacts"
									style={{
										border: 0,
										outline: "none",
										font: "inherit",
										fontSize: 16,
										flex: 1,
										minWidth: 0,
										background: "transparent",
									}}
								/>
							</label>
							<div
								className="q-chip-row"
								style={{ display: "flex", gap: 6, overflowX: "auto" }}
							>
								{FILTERS.map((f) => {
									const n =
										f.key === "all"
											? all.length
											: all.filter((a) => a.kind === f.key).length;
									const on = filter === f.key;
									return (
										<button
											key={f.key}
											type="button"
											aria-pressed={on}
											onClick={() => setFilter(f.key)}
											className="q-btn"
											style={{
												border: `1px solid ${on ? C.ink : C.line}`,
												background: on ? C.ink : "var(--q-c-ffffff)",
												color: on ? "var(--q-c-ffffff)" : C.ink,
												borderRadius: 999,
												padding: "0 14px",
												minHeight: 36,
												fontSize: 14,
												font: "inherit",
												cursor: "pointer",
												whiteSpace: "nowrap",
											}}
										>
											{f.label}
											<span
												style={{
													opacity: 0.55,
													marginLeft: 6,
													fontVariantNumeric: "tabular-nums",
												}}
											>
												{n}
											</span>
										</button>
									);
								})}
							</div>
						</div>
						{q.isLoading ? (
							<div style={{ color: C.quiet, padding: 24 }}>Loading…</div>
						) : all.length === 0 ? (
							<Empty />
						) : shown.length === 0 ? (
							<div
								style={{
									color: C.quiet,
									padding: "40px 0",
									textAlign: "center",
								}}
							>
								Nothing matches that.
							</div>
						) : (
							<div
								className="q-lib-grid"
								style={{
									display: "grid",
									gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
									gap: 18,
								}}
							>
								{shown.map((a, i) => (
									<Tile key={a.id} a={a} delay={Math.min(i, 12) * 30} />
								))}
							</div>
						)}
					</>
				)}
			</div>
		</main>
	);
}

function Empty() {
	return (
		<div
			className="q-rise"
			style={{
				textAlign: "center",
				padding: "64px 24px",
				background: "var(--q-c-ffffff)",
				border: `1px dashed ${C.line}`,
				borderRadius: 24,
			}}
		>
			<div
				style={{
					display: "flex",
					justifyContent: "center",
					gap: 10,
					marginBottom: 18,
				}}
			>
				<KindIcon kind="html" />
				<KindIcon kind="markdown" />
				<KindIcon kind="svg" />
			</div>
			<h2
				style={{
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: 28,
					margin: 0,
				}}
			>
				Nothing here yet
			</h2>
			<p
				style={{
					color: C.quiet,
					maxWidth: 420,
					margin: "8px auto 20px",
					lineHeight: 1.5,
				}}
			>
				Ask Quill for a quiz, a game, a chart or a printable plan, or press{" "}
				<b style={{ color: C.ink }}>Make an artifact</b> in the message box.
				It'll land here.
			</p>
			<Link
				to="/chat"
				search={{ new: true }}
				className="q-btn"
				style={{
					display: "inline-flex",
					background: C.ink,
					color: "var(--q-c-ffffff)",
					textDecoration: "none",
					borderRadius: 999,
					padding: "10px 18px",
					fontWeight: 600,
					fontSize: 14.5,
				}}
			>
				Start a chat
			</Link>
		</div>
	);
}

function Tile({ a, delay }: { a: Artifact; delay: number }) {
	const qc = useQueryClient();
	const [menu, setMenu] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const refresh = () => void qc.invalidateQueries({ queryKey: ["artifacts"] });
	return (
		<div
			className="q-rise q-lib-tile"
			style={{ position: "relative", animationDelay: `${delay}ms` }}
		>
			<Link
				to="/artifacts/$artifactId"
				params={{ artifactId: a.id }}
				style={{
					display: "block",
					textDecoration: "none",
					color: C.ink,
					background: "var(--q-c-ffffff)",
					border: `1px solid ${C.line}`,
					borderRadius: 20,
					overflow: "hidden",
				}}
			>
				<div
					style={{
						position: "relative",
						aspectRatio: "4 / 3",
						borderBottom: `1px solid ${C.line}`,
					}}
				>
					<Thumb a={a} />
					{a.share_state && (
						<span style={{ position: "absolute", left: 8, top: 8 }}>
							<ShareBadge state={a.share_state} />
						</span>
					)}
				</div>
				<div
					style={{
						display: "flex",
						gap: 10,
						alignItems: "center",
						padding: "12px 14px",
					}}
				>
					<span className="q-hide-phone">
						<KindIcon kind={a.kind} size={12} />
					</span>
					<div style={{ minWidth: 0, flex: 1 }}>
						<div
							style={{
								fontWeight: 600,
								fontSize: 15,
								whiteSpace: "nowrap",
								overflow: "hidden",
								textOverflow: "ellipsis",
							}}
						>
							{a.title}
						</div>
						<div
							style={{
								fontSize: 12.5,
								color: C.quiet,
								marginTop: 1,
								whiteSpace: "nowrap",
								overflow: "hidden",
								textOverflow: "ellipsis",
							}}
						>
							{when(a.updated_at)}
							{a.versions > 1 ? ` · v${a.versions}` : ""}
							<span className="q-hide-phone"> · {KIND_LABEL[a.kind]}</span>
						</div>
					</div>
				</div>
			</Link>
			<button
				type="button"
				aria-label={`Options for ${a.title}`}
				aria-expanded={menu}
				className="q-btn"
				onClick={() => setMenu((m) => !m)}
				style={{
					position: "absolute",
					right: 8,
					top: 8,
					width: 32,
					height: 32,
					borderRadius: "50%",
					border: 0,
					background: "rgba(255,255,255,.92)",
					boxShadow: "0 1px 4px rgba(20,20,30,.12)",
					display: "grid",
					placeItems: "center",
					cursor: "pointer",
				}}
			>
				{Icon.more({ size: 16, color: C.quiet })}
			</button>
			{menu && (
				<>
					<button
						type="button"
						aria-label="Close menu"
						onClick={() => setMenu(false)}
						style={{
							position: "fixed",
							inset: 0,
							border: 0,
							background: "transparent",
							zIndex: 20,
						}}
					/>
					<div
						role="menu"
						className="q-pop"
						data-state="open"
						style={{
							position: "absolute",
							right: 8,
							top: 46,
							zIndex: 21,
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							padding: 5,
							minWidth: 160,
							boxShadow: "0 12px 32px rgba(20,20,30,.14)",
						}}
					>
						{(
							[
								["Rename", () => setRenaming(true)],
								["Delete", () => setDeleting(true)],
							] as const
						).map(([label, fn]) => (
							<button
								key={label}
								type="button"
								role="menuitem"
								className="q-row"
								onClick={() => {
									setMenu(false);
									fn();
								}}
								style={{
									display: "block",
									width: "100%",
									textAlign: "left",
									border: 0,
									background: "none",
									padding: "9px 12px",
									borderRadius: 9,
									font: "inherit",
									fontSize: 14,
									cursor: "pointer",
									color: label === "Delete" ? "var(--q-c-b42318)" : C.ink,
								}}
							>
								{label}
							</button>
						))}
					</div>
				</>
			)}
			<PromptDialog
				open={renaming}
				onClose={() => setRenaming(false)}
				title="Rename artifact"
				label="Name"
				initial={a.title}
				onSave={async (t) => {
					await artifactsApi.rename(a.id, t);
					refresh();
				}}
			/>
			<ConfirmDialog
				open={deleting}
				onClose={() => setDeleting(false)}
				title={`Delete “${a.title}”?`}
				body="All its versions go too. The chat it was made in stays."
				confirm="Delete"
				danger
				onConfirm={async () => {
					await artifactsApi.remove(a.id);
					refresh();
				}}
			/>
		</div>
	);
}
