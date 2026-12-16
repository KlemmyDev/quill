import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Switch } from "#/components/Connectors";
import { KidHours, useKidLimits } from "#/components/KidTime";
import { MeshLinks, useMeshLinking } from "#/components/MeshRadio";
import { Avatar, C } from "#/components/shell";
import { ApiError, api, type HomeworkStyle, type Limits } from "#/lib/api";
import { type Care, kidsApi } from "#/lib/kids";
import { kidMesh, kidMeshCode, kidMeshUnlink, setKidMesh } from "#/lib/mesh";
import { dark, h1, light, page } from "../connections/index";

export const Route = createFileRoute("/_app/settings/kids/$kidId_/limits")({
	component: KidLimits,
});

const STYLES: { key: HomeworkStyle; title: string; sub: string }[] = [
	{
		key: "hints",
		title: "Hints first",
		sub: "The answer only after they've tried",
	},
	{ key: "guided", title: "Guided steps", sub: "Works through it together" },
	{ key: "explain", title: "Explain fully", sub: "Like a good textbook" },
];

function KidLimits() {
	const { kidId } = Route.useParams();
	const qc = useQueryClient();
	const users = useQuery({ queryKey: ["users"], queryFn: api.users });
	const kid = users.data?.find((u) => u.id === kidId);
	const limitsQ = useKidLimits(kidId, true);
	const careQ = useQuery({
		queryKey: ["care", kidId],
		queryFn: () => kidsApi.care(kidId),
	});
	const [limits, setLimits] = useState<Limits | null>(null);
	const [care, setCare] = useState<Care | null>(null);
	const [style, setStyle] = useState<HomeworkStyle | null>(null);
	const [newGoal, setNewGoal] = useState("");
	const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
	const [err, setErr] = useState<string | null>(null);

	useEffect(() => {
		if (limitsQ.data && !limits) setLimits(limitsQ.data.limits);
	}, [limitsQ.data, limits]);
	useEffect(() => {
		if (careQ.data && !care) setCare(careQ.data.care);
	}, [careQ.data, care]);
	useEffect(() => {
		if (kid && !style) setStyle(kid.homework_style ?? "hints");
	}, [kid, style]);

	const name = kid?.display_name ?? "They";
	const change =
		<T,>(set: (v: T) => void) =>
		(v: T) => {
			set(v);
			setState("idle");
		};

	async function save() {
		if (!limits || !care || !style) return;
		setErr(null);
		setState("saving");
		try {
			await api.saveLimits(kidId, limits);
			await kidsApi.saveCare(kidId, care);
			if (style !== kid?.homework_style)
				await api.updateUser(kidId, { homework_style: style });
			await Promise.all([
				qc.invalidateQueries({ queryKey: ["limits", kidId] }),
				qc.invalidateQueries({ queryKey: ["care", kidId] }),
				qc.invalidateQueries({ queryKey: ["users"] }),
				qc.invalidateQueries({ queryKey: ["kids"] }),
			]);
			setState("saved");
		} catch (e) {
			setErr(e instanceof ApiError ? e.message : "Couldn't save that.");
			setState("idle");
		}
	}

	function addGoal() {
		const g = newGoal.trim();
		if (!g || !care) return;
		change(setCare)({ ...care, goals: [...care.goals, g] });
		setNewGoal("");
	}

	const ready = limits && care && style && kid;
	return (
		<main className="q-pad" style={{ ...page, maxWidth: 760 }}>
			<Link
				to="/settings/kids/$kidId"
				params={{ kidId }}
				search={{}}
				className="q-hide-phone"
				style={{ fontSize: 13.5, color: C.quiet, textDecoration: "none" }}
			>
				‹ {kid ? `${kid.display_name}'s chats` : "Back"}
			</Link>
			<header
				style={{
					display: "flex",
					alignItems: "center",
					gap: 12,
					marginTop: 12,
				}}
			>
				{kid && <Avatar name={kid.display_name} color={kid.color} size={44} />}
				<h1 style={{ ...h1, flex: 1 }}>
					{kid ? `${kid.display_name}'s limits` : "Limits"}
				</h1>
				<button
					type="button"
					style={dark}
					disabled={!ready || state === "saving"}
					onClick={save}
				>
					{state === "saving"
						? "Saving…"
						: state === "saved"
							? "Saved"
							: "Save"}
				</button>
			</header>
			{err && <p style={{ color: "var(--q-c-b42318)", fontSize: 14 }}>{err}</p>}
			{!ready ? (
				<p style={{ color: C.quiet, marginTop: 24 }}>Loading…</p>
			) : (
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 16,
						marginTop: 22,
					}}
				>
					<KidHours
						userId={kidId}
						name={name}
						value={limits}
						onChange={change(setLimits)}
					/>

					<Section title="How Quill helps with homework">
						<div
							className="q-style-pick"
							style={{
								display: "grid",
								gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
								gap: 10,
							}}
						>
							{STYLES.map((s) => (
								<button
									key={s.key}
									type="button"
									aria-pressed={style === s.key}
									onClick={() => change(setStyle)(s.key)}
									className="q-card"
									style={{
										textAlign: "left",
										border: `${style === s.key ? 2 : 1}px solid ${style === s.key ? kid.color : C.line2}`,
										background:
											style === s.key
												? `color-mix(in srgb, ${kid.color} 9%, var(--q-c-ffffff))`
												: "var(--q-c-ffffff)",
										borderRadius: 14,
										padding: style === s.key ? "11px 13px" : "12px 14px",
										display: "flex",
										flexDirection: "column",
										gap: 3,
										font: "inherit",
										color: C.ink,
										cursor: "pointer",
									}}
								>
									<b style={{ fontWeight: 600, fontSize: 14.5 }}>{s.title}</b>
									<span
										style={{ fontSize: 13, color: C.quiet, lineHeight: 1.35 }}
									>
										{s.sub}
									</span>
								</button>
							))}
						</div>
					</Section>

					<Section
						title="Learning goals"
						sub="Quill weaves a little practice into their chats when it fits."
					>
						<div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
							{care.goals.map((g) => (
								<span
									key={g}
									style={{
										display: "inline-flex",
										alignItems: "center",
										gap: 6,
										background: C.wash,
										borderRadius: 999,
										padding: "6px 6px 6px 12px",
										fontSize: 14,
									}}
								>
									{g}
									<button
										type="button"
										aria-label={`Remove ${g}`}
										onClick={() =>
											change(setCare)({
												...care,
												goals: care.goals.filter((x) => x !== g),
											})
										}
										style={{
											border: 0,
											background: "none",
											width: 24,
											height: 24,
											borderRadius: 99,
											cursor: "pointer",
											color: C.quiet,
											fontSize: 16,
											lineHeight: 1,
										}}
									>
										×
									</button>
								</span>
							))}
							<form
								onSubmit={(e) => {
									e.preventDefault();
									addGoal();
								}}
								style={{ display: "inline-flex", gap: 6 }}
							>
								<input
									value={newGoal}
									onChange={(e) => setNewGoal(e.target.value)}
									placeholder="Add a goal, like times tables"
									maxLength={80}
									aria-label="New learning goal"
									style={{
										font: "inherit",
										fontSize: 15,
										border: `1px solid ${C.line2}`,
										borderRadius: 999,
										padding: "6px 12px",
										minWidth: 220,
										background: "var(--q-c-ffffff)",
										color: C.ink,
									}}
								/>
								<button
									type="submit"
									style={{ ...light, minHeight: 34 }}
									disabled={!newGoal.trim()}
								>
									Add
								</button>
							</form>
						</div>
					</Section>

					<Section title="Safety">
						<Row
							title="Read along and tell me about worries"
							sub="A short check after each reply. Personal details, or a child who seems upset, show up here and as a notification."
						>
							<Toggle
								on={care.safety}
								onChange={(v) => change(setCare)({ ...care, safety: v })}
								label="Safety check"
							/>
						</Row>
						<label
							style={{
								display: "flex",
								flexDirection: "column",
								gap: 6,
								marginTop: 14,
							}}
						>
							<b style={{ fontWeight: 600, fontSize: 14.5 }}>Steer away from</b>
							<input
								value={care.steer_away}
								onChange={(e) =>
									change(setCare)({ ...care, steer_away: e.target.value })
								}
								placeholder="Scary stories, dating, violence"
								maxLength={300}
								style={{
									font: "inherit",
									fontSize: 15,
									border: `1px solid ${C.line2}`,
									borderRadius: 12,
									padding: "9px 12px",
									background: "var(--q-c-ffffff)",
									color: C.ink,
								}}
							/>
						</label>
					</Section>

					<Section title={`What ${name} can do`}>
						<Row title="Make artifacts" sub="Games, quizzes and posters">
							<Toggle
								on={care.artifacts}
								onChange={(v) => change(setCare)({ ...care, artifacts: v })}
								label="Make artifacts"
							/>
						</Row>
						<Row
							title="Share to the family shelf"
							sub={
								care.share === "ask"
									? "A grown-up says yes first"
									: "Turned off"
							}
						>
							<Toggle
								on={care.share === "ask"}
								onChange={(v) =>
									change(setCare)({ ...care, share: v ? "ask" : "off" })
								}
								label="Share to the family shelf"
							/>
						</Row>
					</Section>

					<KidMeshSection kidId={kidId} name={name} />
				</div>
			)}
		</main>
	);
}

/** Mesh radio for one kid: off until a parent turns it on; their linked radios. */
function KidMeshSection({ kidId, name }: { kidId: string; name: string }) {
	const qc = useQueryClient();
	const m = useMeshLinking({
		queryKey: ["kidMesh", kidId],
		load: () => kidMesh(kidId),
		getCode: () => kidMeshCode(kidId),
		unlink: (key) => kidMeshUnlink(kidId, key),
	});
	const [err, setErr] = useState<string | null>(null);
	if (!m.data?.enabled) return null;
	const { allowed, daily_parts, links } = m.data;

	async function toggle(v: boolean) {
		setErr(null);
		try {
			const next = await setKidMesh(kidId, v);
			qc.setQueryData(["kidMesh", kidId], next);
		} catch (e) {
			setErr(e instanceof ApiError ? e.message : "Couldn't change that.");
		}
	}

	return (
		<Section
			title="Mesh radio"
			sub={`${name} can message Quill from a MeshCore radio when there's no Wi-Fi. Their limits, hours and Quill's care apply there too, and the chats show up here. Changes in this section save right away.`}
		>
			<Row
				title={`Let ${name} use the mesh radio`}
				sub={
					allowed
						? `Up to ${daily_parts} short messages a day.`
						: "Turned off. Quill ignores their radio."
				}
			>
				<Toggle
					on={allowed}
					onChange={toggle}
					label={`Let ${name} use the mesh radio`}
				/>
			</Row>
			<div style={{ paddingTop: 8 }}>
				<MeshLinks
					links={links}
					code={m.code}
					busy={m.busy}
					onLink={m.link}
					onUnlink={m.remove}
				/>
				<p
					style={{
						margin: "8px 0 0",
						fontSize: 13,
						color: C.quiet,
						lineHeight: 1.45,
					}}
				>
					{err ??
						m.note ??
						(m.code
							? `From ${name}'s radio, send this code as a direct message to the Quill node. It works once, for 10 minutes.`
							: `Link ${name}'s radio by sending a code from it.`)}
				</p>
			</div>
		</Section>
	);
}

function Toggle({
	on,
	onChange,
	label,
}: {
	on: boolean;
	onChange: (v: boolean) => void;
	label: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			onClick={() => onChange(!on)}
			style={{
				border: 0,
				background: "none",
				padding: 4,
				cursor: "pointer",
				display: "grid",
			}}
		>
			<Switch on={on} />
		</button>
	);
}

function Section({
	title,
	sub,
	children,
}: {
	title: string;
	sub?: string;
	children: ReactNode;
}) {
	return (
		<section
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 20,
				background: "var(--q-c-ffffff)",
				padding: "16px 18px",
			}}
		>
			<h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 600 }}>{title}</h2>
			{sub && (
				<p
					style={{
						margin: "4px 0 0",
						fontSize: 13.5,
						color: C.quiet,
						lineHeight: 1.45,
					}}
				>
					{sub}
				</p>
			)}
			<div style={{ marginTop: 14 }}>{children}</div>
		</section>
	);
}

function Row({
	title,
	sub,
	children,
}: {
	title: string;
	sub: string;
	children: ReactNode;
}) {
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				gap: 14,
				padding: "8px 0",
			}}
		>
			<div style={{ flex: 1, minWidth: 0 }}>
				<b style={{ fontWeight: 600, fontSize: 14.5 }}>{title}</b>
				<span
					style={{
						display: "block",
						fontSize: 13,
						color: C.quiet,
						lineHeight: 1.4,
					}}
				>
					{sub}
				</span>
			</div>
			{children}
		</div>
	);
}
