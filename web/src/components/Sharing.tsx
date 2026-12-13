import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { type ArtifactDetail, shelfApi } from "#/lib/artifacts";
import { useMe } from "#/lib/session";
import { Dialog } from "./Dialog";
import { Avatar, C } from "./shell";

const btn = {
	border: 0,
	borderRadius: 999,
	padding: "10px 18px",
	font: "inherit",
	fontSize: 14.5,
	fontWeight: 600,
	cursor: "pointer",
} as const;

/** "Share with the family": who sees it, what they can do with it. */
export function ShareDialog({
	a,
	open,
	onClose,
}: {
	a: ArtifactDetail;
	open: boolean;
	onClose: () => void;
}) {
	const me = useMe();
	const qc = useQueryClient();
	const family = useQuery({
		queryKey: ["family"],
		queryFn: shelfApi.family,
		enabled: open,
	});
	const others = (family.data ?? []).filter((p) => p.id !== me?.id);
	const kid = me?.role === "kid";
	const [who, setWho] = useState<string[]>([]);
	const [copy, setCopy] = useState(true);
	const [follow, setFollow] = useState(true);
	const [busy, setBusy] = useState(false);
	const [err, setErr] = useState<string | null>(null);
	// Start from the current share, or everyone for a first share.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset when opened or the family loads
	useEffect(() => {
		if (!open) return;
		setErr(null);
		setCopy(a.share_state ? a.share_allow_copy : true);
		setFollow(a.share_state ? a.share_follow : true);
		setWho(a.share_state ? a.shared_with : others.map((p) => p.id));
	}, [open, family.data, a.id]);
	const toggle = (id: string) =>
		setWho((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));
	const refresh = () => {
		void qc.invalidateQueries({ queryKey: ["artifact", a.id] });
		void qc.invalidateQueries({ queryKey: ["artifacts"] });
		void qc.invalidateQueries({ queryKey: ["shelf"] });
	};

	async function save() {
		setBusy(true);
		setErr(null);
		try {
			await shelfApi.share(a.id, { with: who, allow_copy: copy, follow });
			refresh();
			onClose();
		} catch (e) {
			setErr(e instanceof Error ? e.message : "That didn't work. Try again.");
		} finally {
			setBusy(false);
		}
	}
	async function stop() {
		setBusy(true);
		try {
			await shelfApi.unshare(a.id);
			refresh();
			onClose();
		} finally {
			setBusy(false);
		}
	}

	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={
				a.share_state ? "Sharing with the family" : "Share with the family"
			}
			actions={
				<>
					{a.share_state && (
						<button
							type="button"
							className="q-btn"
							onClick={stop}
							disabled={busy}
							style={{
								...btn,
								background: "none",
								color: "var(--q-c-b42318)",
								marginRight: "auto",
								padding: "10px 6px",
							}}
						>
							Stop sharing
						</button>
					)}
					<button
						type="button"
						className="q-btn"
						onClick={onClose}
						style={{ ...btn, background: C.wash, color: C.ink }}
					>
						Cancel
					</button>
					<button
						type="button"
						className="q-btn"
						onClick={save}
						disabled={busy || who.length === 0}
						style={{
							...btn,
							background: C.ink,
							color: "var(--q-c-ffffff)",
							opacity: busy || who.length === 0 ? 0.5 : 1,
						}}
					>
						{kid && a.share_state !== "shared"
							? "Ask to share"
							: a.share_state
								? "Save"
								: "Share"}
					</button>
				</>
			}
		>
			<p
				style={{
					margin: "0 0 18px",
					color: C.quiet,
					fontSize: 14.5,
					lineHeight: 1.5,
				}}
			>
				“{a.title}” goes on the Family shelf. Your chat about it stays private.
				{kid && a.share_state !== "shared" && (
					<>
						{" "}
						<b style={{ color: C.ink }}>Mom or Dad will check it first.</b>
					</>
				)}
			</p>

			<div style={label}>Who can see it</div>
			<div
				style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20 }}
			>
				{family.isLoading && (
					<span style={{ color: C.quiet, fontSize: 14 }}>Loading…</span>
				)}
				{others.map((p) => {
					const on = who.includes(p.id);
					return (
						<button
							key={p.id}
							type="button"
							aria-pressed={on}
							onClick={() => toggle(p.id)}
							className="q-btn"
							style={{
								display: "inline-flex",
								alignItems: "center",
								gap: 8,
								padding: "5px 14px 5px 5px",
								borderRadius: 999,
								border: `1.5px solid ${on ? C.ink : C.line}`,
								background: on ? "var(--q-c-ffffff)" : C.paper,
								font: "inherit",
								fontSize: 14.5,
								fontWeight: 500,
								cursor: "pointer",
								opacity: on ? 1 : 0.6,
								transition: "opacity .15s, border-color .15s",
							}}
						>
							<Avatar name={p.display_name} color={p.color} size={28} />
							{p.display_name}
							<span
								aria-hidden="true"
								style={{
									width: 18,
									height: 18,
									borderRadius: "50%",
									display: "grid",
									placeItems: "center",
									background: on ? C.ink : "transparent",
									border: on ? 0 : `1.5px solid ${C.line}`,
								}}
							>
								{on && (
									<svg
										width="11"
										height="11"
										viewBox="0 0 24 24"
										fill="none"
										stroke="var(--q-c-ffffff)"
										strokeWidth="3.2"
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										<path d="M5 12.5l4.5 4.5L19 7.5" />
									</svg>
								)}
							</span>
						</button>
					);
				})}
			</div>

			<div style={label}>What they can do</div>
			<div style={{ display: "grid", gap: 8, marginBottom: 16 }}>
				{(
					[
						[
							false,
							"Use it",
							"Open it, tick boxes, play it. Only you can change it.",
						],
						[
							true,
							"Use it and make their own copy",
							"They can change their copy without touching yours.",
						],
					] as const
				).map(([v, t, d]) => (
					<button
						key={t}
						type="button"
						aria-pressed={copy === v}
						onClick={() => setCopy(v)}
						className="q-btn"
						style={{
							display: "flex",
							gap: 12,
							alignItems: "flex-start",
							textAlign: "left",
							padding: "12px 14px",
							borderRadius: 14,
							border: `1.5px solid ${copy === v ? C.ink : C.line}`,
							background: "var(--q-c-ffffff)",
							font: "inherit",
							cursor: "pointer",
						}}
					>
						<span
							aria-hidden="true"
							style={{
								width: 18,
								height: 18,
								marginTop: 1,
								borderRadius: "50%",
								flex: "none",
								border: `1.5px solid ${copy === v ? C.ink : C.line}`,
								display: "grid",
								placeItems: "center",
							}}
						>
							{copy === v && (
								<span
									style={{
										width: 9,
										height: 9,
										borderRadius: "50%",
										background: C.ink,
									}}
								/>
							)}
						</span>
						<span>
							<span
								style={{ display: "block", fontWeight: 600, fontSize: 14.5 }}
							>
								{t}
							</span>
							<span
								style={{
									display: "block",
									color: C.quiet,
									fontSize: 13.5,
									marginTop: 2,
								}}
							>
								{d}
							</span>
						</span>
					</button>
				))}
			</div>

			<label
				style={{
					display: "flex",
					gap: 10,
					alignItems: "center",
					fontSize: 14.5,
					cursor: "pointer",
				}}
			>
				<input
					type="checkbox"
					checked={follow}
					onChange={(e) => setFollow(e.target.checked)}
					style={{ width: 18, height: 18, accentColor: C.ink }}
				/>
				Update the shelf when I make a new version
			</label>
			{err && (
				<p
					style={{
						color: "var(--q-c-b42318)",
						fontSize: 14,
						margin: "12px 0 0",
					}}
				>
					{err}
				</p>
			)}
		</Dialog>
	);
}

const label = {
	fontSize: 12.5,
	fontWeight: 600,
	textTransform: "uppercase" as const,
	letterSpacing: ".06em",
	color: C.quiet,
	marginBottom: 8,
};

/** A small pill saying where an artifact stands on the shelf. */
export function ShareBadge({ state }: { state: "pending" | "shared" | null }) {
	if (!state) return null;
	const pending = state === "pending";
	return (
		<span
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: 5,
				fontSize: 12,
				fontWeight: 600,
				padding: "3px 9px",
				borderRadius: 999,
				background: pending ? "var(--q-c-fdf3dc)" : "var(--q-c-e8f5ee)",
				color: pending ? "var(--q-c-8a5a00)" : "var(--q-c-1f7a4a)",
				whiteSpace: "nowrap",
			}}
		>
			<span
				style={{
					width: 6,
					height: 6,
					borderRadius: 3,
					background: pending ? "var(--q-c-d69a1c)" : "var(--q-c-2f9e63)",
				}}
			/>
			{pending ? "Waiting for a parent" : "On the shelf"}
		</span>
	);
}
