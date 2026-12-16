import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api } from "#/lib/api";
import { C } from "./shell";

const TABS = [
	{ to: "/settings/model", label: "Overview" },
	{ to: "/settings/model/models", label: "Models" },
	{ to: "/settings/model/performance", label: "Performance" },
	{ to: "/settings/model/skills", label: "Skills" },
	{ to: "/settings/model/routing", label: "Routing" },
	{ to: "/settings/model/apis", label: "Other APIs" },
	{ to: "/settings/model/testing", label: "Testing" },
] as const;

type Tab = (typeof TABS)[number]["to"];

/** Title, running pill and tabs for the admin's Model and server pages. */
export function ModelHeader({ tab }: { tab: Tab }) {
	const { data: status } = useQuery({
		queryKey: ["status"],
		queryFn: api.status,
		refetchInterval: 10_000,
	});
	const running = status?.model_ok;
	return (
		<>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 16,
					flexWrap: "wrap",
				}}
			>
				<div>
					<h1
						style={{
							margin: 0,
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 40,
							lineHeight: 1.05,
						}}
					>
						Model and server
					</h1>
					<p style={{ margin: "4px 0 0", fontSize: 14, color: C.quiet }}>
						Admins only. Parents see a simple "Is Quill working?" page instead.
					</p>
				</div>
				{status && (
					<span
						style={{
							display: "flex",
							alignItems: "center",
							gap: 7,
							fontSize: 14,
							fontWeight: 600,
							color: running ? "var(--q-c-1f7a45)" : "var(--q-c-b42318)",
							background: running ? "var(--q-c-eef7f1)" : "var(--q-c-fdf3f1)",
							borderRadius: 999,
							padding: "5px 12px",
						}}
					>
						<span
							style={{
								width: 8,
								height: 8,
								borderRadius: "50%",
								background: running ? "var(--q-c-1f7a45)" : "var(--q-c-b42318)",
							}}
						/>
						{running ? "Model running" : "Model not answering"}
					</span>
				)}
			</div>
			<nav
				aria-label="Model and server"
				className="q-tabs-scroll"
				style={{
					display: "flex",
					borderBottom: `1px solid ${C.line}`,
					overflowX: "auto",
				}}
			>
				{TABS.map((t) => {
					const on = t.to === tab;
					return (
						<Link
							key={t.to}
							to={t.to}
							aria-current={on ? "page" : undefined}
							ref={
								on
									? (el) =>
											el?.scrollIntoView({ block: "nearest", inline: "center" })
									: undefined
							}
							style={{
								padding: "0 2px",
								minHeight: 44,
								display: "flex",
								alignItems: "center",
								marginRight: 22,
								fontSize: 15,
								textDecoration: "none",
								whiteSpace: "nowrap",
								color: on ? C.ink : C.quiet,
								fontWeight: on ? 600 : 400,
								boxShadow: on ? "inset 0 -2px 0 var(--q-accent)" : undefined,
								transition: "color .15s",
							}}
						>
							{t.label}
						</Link>
					);
				})}
			</nav>
		</>
	);
}
