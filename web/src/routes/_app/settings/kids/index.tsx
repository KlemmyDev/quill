import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { TimeRequests } from "#/components/KidTime";
import { Requests } from "#/components/Shelf";
import { Avatar, C, RoleBadge } from "#/components/shell";
import { api } from "#/lib/api";
import { shelfApi } from "#/lib/artifacts";
import {
	hoursMinutes,
	type KidWeek,
	kidsApi,
	NOTICE_LABEL,
	names,
	shortDay,
} from "#/lib/kids";
import { dark, h1, light, page } from "../connections/index";

export const Route = createFileRoute("/_app/settings/kids/")({
	component: Kids,
});

const STYLE: Record<string, string> = {
	hints: "Hints first",
	guided: "Guided steps",
	explain: "Explain fully",
};

function Kids() {
	const q = useQuery({ queryKey: ["kids"], queryFn: kidsApi.overview });
	const time = useQuery({
		queryKey: ["timeRequests"],
		queryFn: api.timeRequests,
		refetchInterval: 30_000,
	});
	const shelf = useQuery({ queryKey: ["shelf"], queryFn: shelfApi.list });
	const kids = q.data?.kids ?? [];
	const shareReqs = shelf.data?.requests ?? [];
	const waiting = (time.data?.length ?? 0) + shareReqs.length;
	const title = names(kids.map((k) => k.user.display_name)) || "The kids";

	return (
		<main className="q-pad" style={page}>
			<h1 style={h1}>{title}</h1>
			<p
				style={{
					margin: "10px 0 0",
					color: C.quiet,
					fontSize: 15,
					lineHeight: 1.5,
				}}
			>
				What they've been up to in the last 7 days. When you open one of their
				chats, they see a small note that you read it, so there are no secrets
				either way.
			</p>

			{waiting > 0 && (
				<section
					style={{
						marginTop: 22,
						border: `1px solid var(--q-c-f1d8a8)`,
						background: "var(--q-c-fdf6ea)",
						borderRadius: 18,
						padding: "14px 16px",
						display: "flex",
						flexDirection: "column",
						gap: 12,
					}}
				>
					<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
						<span
							style={{
								minWidth: 26,
								height: 26,
								borderRadius: 999,
								background: "var(--q-c-b45309)",
								color: "#fff", // theme: keep (white on amber)
								display: "grid",
								placeItems: "center",
								fontSize: 13.5,
								fontWeight: 700,
							}}
						>
							{waiting}
						</span>
						<b style={{ fontWeight: 600, fontSize: 15.5 }}>
							{waiting === 1
								? "1 request is waiting for you"
								: `${waiting} requests are waiting for you`}
						</b>
					</div>
					<TimeRequests />
					{shareReqs.length > 0 && <Requests items={shareReqs} />}
					<span style={{ fontSize: 13, color: C.quiet }}>
						The other grown-ups can answer these too. Whoever answers first
						decides.
					</span>
				</section>
			)}

			{q.isLoading && <p style={{ color: C.quiet, marginTop: 26 }}>Loading…</p>}
			{!q.isLoading && kids.length === 0 && (
				<div
					style={{
						marginTop: 26,
						border: `1px dashed ${C.line2}`,
						borderRadius: 18,
						padding: 24,
						textAlign: "center",
						color: C.quiet,
					}}
				>
					No kids' accounts yet.{" "}
					<Link to="/settings/family" style={{ color: C.ink }}>
						Add one in Family accounts
					</Link>
					.
				</div>
			)}
			<div
				className="q-kid-weeks"
				style={{
					marginTop: 24,
					display: "grid",
					gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
					gap: 16,
				}}
			>
				{kids.map((k, i) => (
					<KidCard key={k.user.id} k={k} delay={i} />
				))}
			</div>
		</main>
	);
}

function Stat({ big, small }: { big: string; small: string }) {
	return (
		<div
			style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}
		>
			<span style={{ fontFamily: C.serif, fontSize: 30, lineHeight: 1 }}>
				{big}
			</span>
			<span style={{ fontSize: 12.5, color: C.quiet }}>{small}</span>
		</div>
	);
}

function KidCard({ k, delay }: { k: KidWeek; delay: number }) {
	const u = k.user;
	const open = k.notices.filter((n) => !n.resolved_at);
	const pct = k.allowed_seconds
		? Math.min(1, k.used_seconds / k.allowed_seconds)
		: 0;
	return (
		<article
			className="q-rise"
			style={{
				animationDelay: `${delay * 60}ms`,
				border: `1px solid ${C.line}`,
				borderRadius: 22,
				background: "var(--q-c-ffffff)",
				padding: 18,
				display: "flex",
				flexDirection: "column",
				gap: 16,
				// The kid's own colour along the top.
				boxShadow: `inset 0 3px 0 ${u.color}`,
			}}
		>
			<header style={{ display: "flex", alignItems: "center", gap: 12 }}>
				<Avatar name={u.display_name} color={u.color} size={44} />
				<div style={{ flex: 1, minWidth: 0 }}>
					<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
						<b style={{ fontSize: 18, fontWeight: 600 }}>{u.display_name}</b>
						<RoleBadge role={u.role} />
					</div>
					<span style={{ fontSize: 13.5, color: C.quiet }}>
						{u.age ? `Age ${u.age} · ` : ""}
						{STYLE[u.homework_style ?? "hints"]}
					</span>
				</div>
			</header>

			<div
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
					gap: 10,
				}}
			>
				<Stat big={String(k.chats)} small={k.chats === 1 ? "chat" : "chats"} />
				<Stat
					big={hoursMinutes(k.used_seconds)}
					small={
						k.allowed_seconds
							? `of ${hoursMinutes(k.allowed_seconds)} allowed`
							: "used"
					}
				/>
				<Stat
					big={String(k.made)}
					small={k.made === 1 ? "thing made" : "things made"}
				/>
			</div>
			{k.allowed_seconds > 0 && (
				<div
					role="progressbar"
					aria-label="Time used this week"
					aria-valuenow={Math.round(pct * 100)}
					style={{
						height: 6,
						borderRadius: 99,
						background: C.wash,
						overflow: "hidden",
						marginTop: -6,
					}}
				>
					<div
						style={{
							width: `${pct * 100}%`,
							height: "100%",
							background: u.color,
							borderRadius: 99,
							transition: "width .6s var(--q-ease)",
						}}
					/>
				</div>
			)}

			{k.topics.length > 0 && (
				<div>
					<span style={{ fontSize: 12.5, color: C.quiet, fontWeight: 600 }}>
						Lately
					</span>
					<div
						style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}
					>
						{k.topics.map((t) => (
							<span
								key={t}
								style={{
									fontSize: 13,
									padding: "4px 10px",
									borderRadius: 999,
									background: C.wash,
									maxWidth: "100%",
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
								}}
							>
								{t}
							</span>
						))}
					</div>
				</div>
			)}

			<div>
				<span style={{ fontSize: 12.5, color: C.quiet, fontWeight: 600 }}>
					Quill noticed
				</span>
				{open.length === 0 ? (
					<p style={{ margin: "6px 0 0", fontSize: 14, color: C.quiet }}>
						Nothing this week.
					</p>
				) : (
					<ul
						style={{
							listStyle: "none",
							margin: "6px 0 0",
							padding: 0,
							display: "flex",
							flexDirection: "column",
							gap: 6,
						}}
					>
						{open.map((n) => (
							<li key={n.id}>
								<Link
									to="/settings/kids/$kidId"
									params={{ kidId: u.id }}
									search={{ chat: n.chat_id ?? undefined }}
									className="q-card"
									style={{
										display: "flex",
										gap: 10,
										alignItems: "flex-start",
										textDecoration: "none",
										color: C.ink,
										background: "var(--q-c-fdf6ea)",
										borderRadius: 12,
										padding: "8px 12px",
										fontSize: 14,
										lineHeight: 1.4,
									}}
								>
									<span
										aria-hidden="true"
										style={{
											width: 8,
											height: 8,
											borderRadius: 99,
											background: "var(--q-c-b45309)",
											marginTop: 6,
											flex: "none",
										}}
									/>
									<span style={{ flex: 1 }}>
										<b style={{ fontWeight: 600 }}>
											{NOTICE_LABEL[n.kind] ?? "Worth a look"}
										</b>
										<span style={{ color: C.ink2 }}> · {n.summary}</span>
									</span>
									<span
										style={{ fontSize: 12.5, color: C.quiet, flex: "none" }}
									>
										{shortDay(n.created_at)}
									</span>
								</Link>
							</li>
						))}
					</ul>
				)}
			</div>

			<footer
				style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: "auto" }}
			>
				<Link
					to="/settings/kids/$kidId"
					params={{ kidId: u.id }}
					search={{}}
					style={dark}
				>
					Read {u.display_name}'s chats
				</Link>
				<Link
					to="/settings/kids/$kidId/limits"
					params={{ kidId: u.id }}
					style={light}
				>
					Limits
				</Link>
			</footer>
		</article>
	);
}
