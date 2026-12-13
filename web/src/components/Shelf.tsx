import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { type ShelfItem, shelfApi } from "#/lib/artifacts";
import { Thumb, when } from "./Artifacts";
import { Avatar, C } from "./shell";

/** The Family shelf tab: kids' requests (for grown-ups), then everything shared. */
export function ShelfView({
	data,
	loading,
}: {
	data?: { items: ShelfItem[]; requests: ShelfItem[] };
	loading: boolean;
}) {
	const [person, setPerson] = useState<string | null>(null);
	const items = data?.items ?? [];
	const people = useMemo(() => {
		const seen = new Map<string, ShelfItem["owner"]>();
		for (const i of items) seen.set(i.owner.id, i.owner);
		return [...seen.values()];
	}, [items]);
	const shown = person ? items.filter((i) => i.owner.id === person) : items;

	if (loading)
		return <div style={{ color: C.quiet, padding: "28px 0" }}>Loading…</div>;
	return (
		<div style={{ marginTop: 22 }}>
			{(data?.requests.length ?? 0) > 0 && (
				<Requests items={data?.requests ?? []} />
			)}
			{items.length === 0 ? (
				<EmptyShelf />
			) : (
				<>
					{people.length > 1 && (
						<div
							className="q-chip-row"
							style={{
								display: "flex",
								gap: 6,
								overflowX: "auto",
								marginBottom: 18,
							}}
						>
							<Chip on={!person} onClick={() => setPerson(null)}>
								Everyone
							</Chip>
							{people.map((p) => (
								<Chip
									key={p.id}
									on={person === p.id}
									onClick={() => setPerson(p.id)}
								>
									<Avatar name={p.display_name} color={p.color} size={22} />
									{p.display_name}
								</Chip>
							))}
						</div>
					)}
					<div
						className="q-lib-grid"
						style={{
							display: "grid",
							gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
							gap: 18,
						}}
					>
						{shown.map((i, n) => (
							<ShelfTile key={i.id} i={i} delay={Math.min(n, 12) * 30} />
						))}
					</div>
				</>
			)}
		</div>
	);
}

function Chip({
	on,
	onClick,
	children,
}: {
	on: boolean;
	onClick: () => void;
	children: React.ReactNode;
}) {
	return (
		<button
			type="button"
			aria-pressed={on}
			onClick={onClick}
			className="q-btn"
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 7,
				border: `1px solid ${on ? C.ink : C.line}`,
				background: on ? C.ink : "var(--q-c-ffffff)",
				color: on ? "var(--q-c-ffffff)" : C.ink,
				borderRadius: 999,
				padding: "0 14px 0 6px",
				minHeight: 36,
				font: "inherit",
				fontSize: 14,
				cursor: "pointer",
				whiteSpace: "nowrap",
				paddingLeft: typeof children === "string" ? 14 : 6,
			}}
		>
			{children}
		</button>
	);
}

function ShelfTile({ i, delay }: { i: ShelfItem; delay: number }) {
	const link = i.mine
		? ({ to: "/artifacts/$artifactId", params: { artifactId: i.id } } as const)
		: ({ to: "/shelf/$artifactId", params: { artifactId: i.id } } as const);
	return (
		<div
			className="q-rise q-lib-tile"
			style={{ position: "relative", animationDelay: `${delay}ms` }}
		>
			<Link
				{...link}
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
					<Thumb a={{ ...i, versions: i.shelf_version }} shelf={!i.mine} />
					{i.new && (
						<span
							className="q-mem-new"
							style={{
								position: "absolute",
								left: 8,
								top: 8,
								fontSize: 12,
								fontWeight: 700,
								padding: "3px 9px",
								borderRadius: 999,
								background: "var(--q-c-e07a2e)",
								color: "var(--q-c-ffffff)",
							}}
						>
							New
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
					<Avatar name={i.owner.display_name} color={i.owner.color} size={26} />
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
							{i.title}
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
							{i.mine ? "You" : i.owner.display_name} ·{" "}
							{i.for_me
								? when(i.shared_at ?? i.updated_at)
								: `for ${i.shared_with_names.join(", ") || "the family"}`}
						</div>
					</div>
				</div>
			</Link>
		</div>
	);
}

/** Kids' shares waiting for a grown-up. */
export function Requests({ items }: { items: ShelfItem[] }) {
	const qc = useQueryClient();
	const [busy, setBusy] = useState<string | null>(null);
	async function act(id: string, yes: boolean) {
		setBusy(id);
		try {
			if (yes) await shelfApi.approve(id);
			else await shelfApi.unshare(id);
			await qc.invalidateQueries({ queryKey: ["shelf"] });
		} finally {
			setBusy(null);
		}
	}
	return (
		<section
			aria-label="Waiting for a yes"
			className="q-rise"
			style={{
				background: "var(--q-c-fffaf0)",
				border: "1px solid var(--q-c-f3dfb2)",
				borderRadius: 20,
				padding: "16px 16px 8px",
				marginBottom: 24,
			}}
		>
			<div style={{ fontWeight: 600, fontSize: 15, marginBottom: 2 }}>
				Waiting for your yes
			</div>
			<p style={{ margin: "0 0 10px", color: C.quiet, fontSize: 13.5 }}>
				The kids asked to put these on the shelf. Nobody else sees them until
				you say yes.
			</p>
			{items.map((i) => (
				<div
					key={i.id}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						padding: "10px 0",
						borderTop: "1px solid var(--q-c-f3e6c8)",
						flexWrap: "wrap",
					}}
				>
					<Avatar name={i.owner.display_name} color={i.owner.color} size={32} />
					<div style={{ flex: "1 1 200px", minWidth: 0 }}>
						<div style={{ fontWeight: 600, fontSize: 14.5 }}>
							{i.owner.display_name} wants to share “{i.title}”
						</div>
						<div style={{ fontSize: 13, color: C.quiet }}>
							With {i.shared_with_names.join(", ") || "the family"}
						</div>
					</div>
					<div style={{ display: "flex", gap: 8 }}>
						<Link
							to="/shelf/$artifactId"
							params={{ artifactId: i.id }}
							className="q-btn"
							style={{
								...pill,
								background: "var(--q-c-ffffff)",
								border: `1px solid ${C.line}`,
								color: C.ink,
							}}
						>
							Look first
						</Link>
						<button
							type="button"
							className="q-btn"
							disabled={busy === i.id}
							onClick={() => act(i.id, false)}
							style={{
								...pill,
								border: 0,
								background: "transparent",
								color: C.quiet,
							}}
						>
							Not now
						</button>
						<button
							type="button"
							className="q-btn"
							disabled={busy === i.id}
							onClick={() => act(i.id, true)}
							style={{
								...pill,
								border: 0,
								background: C.ink,
								color: "var(--q-c-ffffff)",
							}}
						>
							Yes, share it
						</button>
					</div>
				</div>
			))}
		</section>
	);
}

const pill = {
	display: "inline-flex",
	alignItems: "center",
	borderRadius: 999,
	padding: "8px 14px",
	font: "inherit",
	fontSize: 13.5,
	fontWeight: 600,
	cursor: "pointer",
	textDecoration: "none",
	whiteSpace: "nowrap" as const,
};

function EmptyShelf() {
	return (
		<div
			className="q-rise"
			style={{
				textAlign: "center",
				padding: "56px 24px",
				background: "var(--q-c-ffffff)",
				border: `1px dashed ${C.line}`,
				borderRadius: 24,
			}}
		>
			<h2
				style={{
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: 28,
					margin: 0,
				}}
			>
				The shelf is empty
			</h2>
			<p
				style={{
					color: C.quiet,
					maxWidth: 420,
					margin: "8px auto 0",
					lineHeight: 1.5,
				}}
			>
				Open one of your artifacts and press{" "}
				<b style={{ color: C.ink }}>Share</b> to put it here for the family.
			</p>
		</div>
	);
}
