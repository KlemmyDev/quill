import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { C } from "#/components/shell";
import { api } from "#/lib/api";

// The plain-language page parents see, matched to canvas QStatus / QStatusProblem.

export const Route = createFileRoute("/_app/settings/status")({
	component: StatusPage,
});

function StatusPage() {
	const { data, isPending, refetch, isFetching } = useQuery({
		queryKey: ["status"],
		queryFn: api.status,
		refetchInterval: 15_000,
	});
	const ok = data?.model_ok;

	return (
		<main
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				justifyContent: "center",
				alignItems: "center",
				padding: "40px 40px 90px",
				boxSizing: "border-box",
			}}
			className="q-pad"
		>
			<div
				style={{
					width: "100%",
					maxWidth: 720,
					display: "flex",
					flexDirection: "column",
					gap: 22,
				}}
			>
				{isPending ? (
					<p style={{ color: C.quiet }}>Checking…</p>
				) : (
					<>
						<div style={{ display: "flex", alignItems: "center", gap: 20 }}>
							<span
								style={{
									width: 84,
									height: 84,
									borderRadius: "50%",
									background: ok ? "var(--q-c-eef7f1)" : "var(--q-c-fff4e5)",
									display: "grid",
									placeItems: "center",
									flex: "none",
								}}
							>
								{ok ? (
									<svg
										width="40"
										height="40"
										viewBox="0 0 24 24"
										fill="none"
										stroke="var(--q-c-1f7a45)"
										strokeWidth="2.6"
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										<path d="M5 12l5 5L20 7" />
									</svg>
								) : (
									<svg
										width="38"
										height="38"
										viewBox="0 0 24 24"
										fill="none"
										stroke="var(--q-c-b45309)"
										strokeWidth="2.2"
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										<path d="M12 3l10 18H2zM12 10v4M12 17.5v.5" />
									</svg>
								)}
							</span>
							<div>
								<h1
									style={{
										margin: 0,
										fontFamily: C.serif,
										fontWeight: 400,
										fontSize: 48,
										lineHeight: 1.05,
									}}
								>
									{ok ? "Quill is working" : "Quill isn’t answering"}
								</h1>
								<p
									style={{
										margin: "8px 0 0",
										fontSize: 17,
										lineHeight: 1.5,
										color: C.ink3,
									}}
								>
									{ok
										? "Everything's running normally. There's nothing you need to do."
										: "The model isn't replying right now. It may be starting up."}
								</p>
							</div>
						</div>
						<div className="q-cards" style={{ display: "flex", gap: 12 }}>
							{ok ? (
								<>
									<Card
										icon={<path d="M13 3L5 13h6l-1 8 8-10h-6z" />}
										title={
											data.slots_busy === 0
												? "Ready to answer"
												: "Answering now"
										}
										sub={
											data.slots_busy === 0
												? "Nobody is waiting"
												: `${data.slots_busy} ${data.slots_busy === 1 ? "chat" : "chats"} being answered${data.waiting ? `, ${data.waiting} waiting` : ""}`
										}
									/>
									<Card
										icon={
											<>
												<path d="M4 11l8-7 8 7v9H4z" />
												<path d="M10 20v-5h4v5" />
											</>
										}
										title="Everyone can chat"
										sub={`Room for ${data.slots_total} ${data.slots_total === 1 ? "person" : "people"} at once`}
									/>
								</>
							) : (
								<>
									<Card
										icon={
											<>
												<circle cx="12" cy="12" r="9" />
												<path d="M12 7v5l3 2" />
											</>
										}
										title="Nothing is lost"
										sub="Chats and artifacts are all saved"
									/>
									<Card
										icon={
											<>
												<path d="M4 11l8-7 8 7v9H4z" />
												<path d="M10 20v-5h4v5" />
											</>
										}
										title="Leave it for the admin"
										sub="If it's still down in a few minutes, let them know"
									/>
								</>
							)}
						</div>
						<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
							<button
								type="button"
								onClick={() => refetch()}
								className="q-btn"
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: 6,
									background: ok ? "var(--q-c-ffffff)" : C.ink,
									color: ok ? C.ink : "var(--q-c-ffffff)",
									border: ok ? "1px solid var(--q-c-dcdcd6)" : 0,
									borderRadius: 12,
									padding: "0 16px",
									minHeight: 44,
									fontSize: 14,
									fontWeight: 600,
								}}
							>
								<svg
									width="15"
									height="15"
									viewBox="0 0 24 24"
									fill="none"
									stroke={ok ? C.ink : "var(--q-c-ffffff)"}
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
									aria-hidden="true"
								>
									<path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.6" />
									<path d="M4 4v4.6h4.6" />
								</svg>
								{isFetching ? "Checking…" : "Check again"}
							</button>
							<Link
								to="/chat"
								style={{
									display: "inline-flex",
									alignItems: "center",
									textDecoration: "none",
									background: "none",
									color: C.ink,
									border: ok ? 0 : "1px solid var(--q-c-dcdcd6)",
									borderRadius: 12,
									padding: "0 16px",
									minHeight: 44,
									fontSize: 14,
									fontWeight: 600,
								}}
							>
								Back to chats
							</Link>
						</div>
						<p
							style={{
								margin: 0,
								fontSize: 13.5,
								lineHeight: 1.5,
								color: C.quiet,
							}}
						>
							{ok
								? "This page checks again by itself every 15 seconds. The detailed model and server settings are in the admin's settings."
								: "Messages anyone sends now can be sent again with Try again once Quill is back."}
						</p>
					</>
				)}
			</div>
		</main>
	);
}

function Card({
	icon,
	title,
	sub,
}: {
	icon: ReactNode;
	title: string;
	sub: string;
}) {
	return (
		<div
			style={{
				flex: 1,
				display: "flex",
				gap: 12,
				alignItems: "flex-start",
				border: `1px solid ${C.line}`,
				borderRadius: 16,
				padding: 16,
			}}
		>
			<span
				style={{
					width: 36,
					height: 36,
					borderRadius: 12,
					background: "var(--q-c-f1f0ec)",
					display: "grid",
					placeItems: "center",
					flex: "none",
				}}
			>
				<svg
					width="17"
					height="17"
					viewBox="0 0 24 24"
					fill="none"
					stroke={C.ink}
					strokeWidth="1.9"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					{icon}
				</svg>
			</span>
			<span style={{ lineHeight: 1.4 }}>
				<b style={{ fontWeight: 600, fontSize: 15 }}>{title}</b>
				<br />
				<span style={{ fontSize: 13.5, color: C.quiet }}>{sub}</span>
			</span>
		</div>
	);
}
