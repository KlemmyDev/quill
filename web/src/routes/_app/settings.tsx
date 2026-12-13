import {
	createFileRoute,
	Link,
	Outlet,
	redirect,
	useLocation,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { C } from "#/components/shell";
import { useMe } from "#/lib/session";

export const Route = createFileRoute("/_app/settings")({
	beforeLoad: ({ location }) => {
		if (location.pathname.replace(/\/$/, "") === "/settings")
			throw redirect({ to: "/settings/account" });
	},
	component: SettingsLayout,
});

type To =
	| "/settings/account"
	| "/settings/memory"
	| "/settings/family"
	| "/settings/status"
	| "/settings/model";

const linkStyle = {
	textDecoration: "none",
	color: C.ink,
	padding: 10,
	borderRadius: 9,
	fontSize: 14,
} as const;

function SettingsLayout() {
	const { pathname } = useLocation();
	const tabsRef = useRef<HTMLElement>(null);
	// On phones the page tabs scroll sideways: keep the current one in view.
	// biome-ignore lint/correctness/useExhaustiveDependencies: run when the page changes
	useEffect(() => {
		const on = tabsRef.current?.querySelector<HTMLElement>(
			'[aria-current="page"]',
		);
		on?.scrollIntoView({
			block: "nearest",
			inline: "center",
			behavior: "smooth",
		});
	}, [pathname]);
	const me = useMe();
	const links: { to: To; label: string }[] = [
		{ to: "/settings/account", label: "My account" },
		{ to: "/settings/memory", label: "What Quill remembers" },
		...(me.role !== "kid"
			? [{ to: "/settings/family" as To, label: "Family accounts" }]
			: []),
		...(me.role === "parent"
			? [{ to: "/settings/status" as To, label: "Is Quill working?" }]
			: []),
		...(me.role === "admin"
			? [
					{ to: "/settings/model" as To, label: "Model and server" },
					{ to: "/settings/updates" as To, label: "Updates" },
				]
			: []),
	];
	const note =
		me.role === "parent"
			? "The admin looks after the model and the server."
			: me.role === "admin"
				? "Admins and parents see Family accounts."
				: "A parent can change your homework settings.";
	return (
		<>
			<nav
				aria-label="Settings"
				className="q-settings-nav"
				style={{
					width: 200,
					flex: "none",
					background: C.paper,
					borderRight: `1px solid ${C.line3}`,
					flexDirection: "column",
					gap: 2,
					padding: "16px 10px",
					boxSizing: "border-box",
				}}
			>
				<div
					style={{
						padding: "0 0 12px 10px",
						minHeight: 36,
						display: "flex",
						alignItems: "center",
					}}
				>
					<span
						style={{
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 32,
							lineHeight: 1,
						}}
					>
						Settings
					</span>
				</div>
				{links.map((l) => (
					<Link
						key={l.to}
						to={l.to}
						className="q-row"
						style={linkStyle}
						activeProps={{
							className: "",
							style: { ...linkStyle, background: "#ecece8", fontWeight: 500 },
						}}
					>
						{l.label}
					</Link>
				))}
				<div
					style={{
						marginTop: "auto",
						fontSize: 12,
						lineHeight: 1.45,
						color: C.quiet,
						padding: "0 10px",
					}}
				>
					{note}
				</div>
			</nav>
			<div
				style={{
					flex: 1,
					minWidth: 0,
					display: "flex",
					flexDirection: "column",
					overflowY: "auto",
					background: "#fff",
				}}
			>
				<div
					className="q-show-phone"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 4,
						padding: "0 12px",
						paddingTop: "env(safe-area-inset-top)",
						minHeight: 56,
						flex: "none",
					}}
				>
					<Link
						to="/chat"
						aria-label="Back to chats"
						className="q-row"
						style={{
							width: 40,
							height: 40,
							borderRadius: 12,
							display: "grid",
							placeItems: "center",
						}}
					>
						<svg
							width="22"
							height="22"
							viewBox="0 0 24 24"
							fill="none"
							stroke={C.ink}
							strokeWidth="1.9"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M15 5l-7 7 7 7" />
						</svg>
					</Link>
					<span
						style={{
							fontFamily: C.serif,
							fontSize: 28,
							lineHeight: 1,
						}}
					>
						Settings
					</span>
				</div>
				<nav
					aria-label="Settings pages"
					className="q-settings-tabs"
					ref={tabsRef}
					style={{
						flex: "none",
						gap: 4,
						padding: "12px 16px 0 56px",
						borderBottom: `1px solid ${C.line}`,
						overflowX: "auto",
					}}
				>
					{links.map((l) => (
						<Link
							key={l.to}
							to={l.to}
							style={{
								textDecoration: "none",
								color: C.quiet,
								padding: "0 10px",
								minHeight: 44,
								display: "flex",
								alignItems: "center",
								fontSize: 14,
								whiteSpace: "nowrap",
							}}
							activeProps={{
								style: {
									color: C.ink,
									fontWeight: 600,
									boxShadow: `inset 0 -2px 0 ${C.ink}`,
								},
							}}
						>
							{l.label}
						</Link>
					))}
				</nav>
				<Outlet />
			</div>
		</>
	);
}
