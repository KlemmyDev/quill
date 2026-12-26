import { useQuery } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	Outlet,
	redirect,
	useLocation,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { FloatBack } from "#/components/PageBack";
import { C, initial, RoleBadge } from "#/components/shell";
import { api } from "#/lib/api";
import { names } from "#/lib/kids";
import { useMe } from "#/lib/session";

export const Route = createFileRoute("/_app/settings")({
	beforeLoad: ({ location }) => {
		// Phones get a Settings page to drill down from; wider screens have
		// the menu beside every page, so go straight to the first one.
		if (location.pathname.replace(/\/$/, "") === "/settings" && !isPhone())
			throw redirect({ to: "/settings/account" });
	},
	component: SettingsLayout,
});

function isPhone() {
	return (
		typeof window !== "undefined" &&
		window.matchMedia("(max-width: 640px)").matches
	);
}

type To =
	| "/settings/account"
	| "/settings/memory"
	| "/settings/family"
	| "/settings/kids"
	| "/settings/status"
	| "/settings/model"
	| "/settings/connections";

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
	const family = useQuery({
		queryKey: ["users"],
		queryFn: api.users,
		enabled: me.role !== "kid",
	});
	const kidNames = (family.data ?? [])
		.filter((u) => u.role === "kid")
		.map((u) => u.display_name);
	const links: SettingLink[] = [
		{
			to: "/settings/account",
			label: "My account",
			hint: "Name, colour, password",
			icon: "user",
			group: "You",
		},
		{
			to: "/settings/memory",
			label: "What Quill remembers",
			hint: "Notes Quill keeps about you",
			icon: "memory",
			group: "You",
		},
		{
			to: "/settings/connections",
			label: "Connections",
			hint: "Proxmox, GitHub and other tools",
			icon: "plug",
			group: "You",
		},
		{
			to: "/settings/desktop" as To,
			label: "Desktop app",
			hint: "Quill for Mac and Windows",
			icon: "server",
			group: "You",
		},
		...(me.role !== "kid"
			? [
					{
						to: "/settings/family" as To,
						label: "Family accounts",
						hint: "Accounts, kids' hours, passwords",
						icon: "family" as const,
						group: "Family",
					},
					...(kidNames.length > 0
						? [
								{
									to: "/settings/kids" as To,
									label: names(kidNames),
									hint: "Their week, their chats, limits",
									icon: "kids" as const,
									group: "Family",
								},
							]
						: []),
				]
			: []),
		...(me.role === "parent"
			? [
					{
						to: "/settings/status" as To,
						label: "Is Quill working?",
						hint: "A quick check, and a restart",
						icon: "status" as const,
						group: "Family",
					},
				]
			: []),
		...(me.role === "admin"
			? [
					{
						to: "/settings/model" as To,
						label: "Model and server",
						hint: "Connection, memory size, status",
						icon: "server" as const,
						group: "Home server",
					},
					{
						to: "/settings/server" as To,
						label: "Home server",
						hint: "Address, backups, storage",
						icon: "home" as const,
						group: "Home server",
					},
					{
						to: "/settings/github" as To,
						label: "GitHub and coding",
						hint: "Save websites, work on your apps",
						icon: "code" as const,
						group: "Home server",
					},
					{
						to: "/settings/mesh" as To,
						label: "Mesh radio",
						hint: "MeshChats radio, limits, links",
						icon: "mesh" as const,
						group: "Home server",
					},
					{
						to: "/settings/updates" as To,
						label: "Updates",
						hint: "New versions of Quill",
						icon: "update" as const,
						group: "Home server",
					},
				]
			: []),
	];
	const atList = pathname.replace(/\/$/, "") === "/settings";
	const current = links.find((l) => pathname.startsWith(l.to));
	// A page inside a section (e.g. one connection): back goes to the section.
	const deeper =
		!!current && pathname.replace(/\/$/, "") !== String(current.to);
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
							style: {
								...linkStyle,
								background: "var(--q-accent-soft)",
								fontWeight: 500,
							},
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
				className="q-scroll"
				style={{
					flex: 1,
					minWidth: 0,
					display: "flex",
					flexDirection: "column",
					overflowY: "auto",
					background: "var(--q-c-ffffff)",
				}}
			>
				{atList ? (
					<FloatBack to="/chat" label="Chats" noBack />
				) : deeper && current ? (
					<FloatBack to={current.to} label={current.label} />
				) : (
					<FloatBack to="/settings" label="Settings" />
				)}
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
									boxShadow: "inset 0 -2px 0 var(--q-accent)",
								},
							}}
						>
							{l.label}
						</Link>
					))}
				</nav>
				{atList ? (
					<SettingsList links={links} note={note} />
				) : (
					<div key={current?.to} className="q-subpage">
						<Outlet />
					</div>
				)}
			</div>
		</>
	);
}

type SettingLink = {
	to: To;
	label: string;
	hint: string;
	icon: keyof typeof ICONS;
	group: string;
};

const ICONS = {
	code: <path d="M8 7l-5 5 5 5M16 7l5 5-5 5" />,
	kids: (
		<>
			<circle cx="8" cy="7" r="2.6" />
			<circle cx="16.5" cy="9" r="2" />
			<path d="M4 20c.6-3.6 2-5.6 4-5.6s3.4 2 4 5.6M13.5 20c.4-2.6 1.4-4 3-4s2.6 1.4 3 4" />
		</>
	),
	plug: <path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 01-10 0zM12 16v5" />,
	user: (
		<>
			<circle cx="12" cy="8" r="4" />
			<path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" />
		</>
	),
	memory: (
		<>
			<path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z" />
			<path d="M5 17a3 3 0 013-3h11" />
		</>
	),
	family: (
		<>
			<circle cx="9" cy="8" r="3.2" />
			<circle cx="17" cy="10" r="2.4" />
			<path d="M3 19c1-3.4 3.3-5 6-5s5 1.6 6 5M15 15.2c.6-.2 1.3-.3 2-.3 2 0 3.5 1.2 4 3.6" />
		</>
	),
	status: (
		<>
			<circle cx="12" cy="12" r="8.5" />
			<path d="M8 12.3l2.7 2.7L16 9.6" />
		</>
	),
	server: (
		<>
			<rect x="4" y="4" width="16" height="7" rx="2" />
			<rect x="4" y="13" width="16" height="7" rx="2" />
			<path d="M8 7.5h.01M8 16.5h.01" />
		</>
	),
	home: (
		<>
			<path d="M4 11.5L12 5l8 6.5" />
			<path d="M6 10v9.5h12V10" />
			<path d="M10 19.5V15h4v4.5" />
		</>
	),
	update: (
		<>
			<path d="M20 12a8 8 0 11-2.4-5.7" />
			<path d="M20 4v5h-5" />
		</>
	),
	mesh: (
		<>
			<circle cx="12" cy="12" r="1.6" />
			<path d="M8.2 8.2a5.4 5.4 0 000 7.6M15.8 8.2a5.4 5.4 0 010 7.6M5.3 5.3a9.5 9.5 0 000 13.4M18.7 5.3a9.5 9.5 0 010 13.4" />
		</>
	),
} as const;

/** Phones: the Settings page you drill down from, grouped like iOS. */
function SettingsList({ links, note }: { links: SettingLink[]; note: string }) {
	const me = useMe();
	const groups = links.reduce<[string, SettingLink[]][]>((acc, l) => {
		const g = acc.find(([name]) => name === l.group);
		if (g) g[1].push(l);
		else acc.push([l.group, [l]]);
		return acc;
	}, []);
	return (
		<div className="q-subpage" style={{ padding: "4px 16px 32px" }}>
			<h1
				style={{
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: 40,
					lineHeight: 1.05,
					margin: "4px 4px 18px",
				}}
			>
				Settings
			</h1>
			<Link
				to="/settings/account"
				className="q-card"
				style={{
					display: "flex",
					alignItems: "center",
					gap: 14,
					padding: "14px 16px",
					borderRadius: 18,
					background: C.paper,
					textDecoration: "none",
					color: C.ink,
				}}
			>
				<span
					aria-hidden="true"
					style={{
						width: 48,
						height: 48,
						borderRadius: "50%",
						background: me.color,
						color: "#fff", // theme: keep (white on a person's colour)
						display: "grid",
						placeItems: "center",
						fontWeight: 600,
						fontSize: 20,
						flex: "none",
					}}
				>
					{initial(me.display_name)}
				</span>
				<span style={{ flex: 1, minWidth: 0 }}>
					<span style={{ display: "block", fontWeight: 600, fontSize: 18 }}>
						{me.display_name}
					</span>
					<span style={{ display: "flex", gap: 6, marginTop: 4 }}>
						<RoleBadge role={me.role} />
					</span>
				</span>
				<Chevron />
			</Link>
			{groups.map(([name, items]) => (
				<section key={name} style={{ marginTop: 22 }}>
					<h2
						style={{
							fontSize: 13,
							fontWeight: 600,
							color: C.quiet,
							margin: "0 6px 8px",
						}}
					>
						{name}
					</h2>
					<div
						style={{
							borderRadius: 18,
							background: C.paper,
							overflow: "hidden",
						}}
					>
						{items.map((l, i) => (
							<Link
								key={l.to}
								to={l.to}
								className="q-row"
								style={{
									display: "flex",
									alignItems: "center",
									gap: 14,
									padding: "12px 14px 12px 16px",
									minHeight: 60,
									boxSizing: "border-box",
									textDecoration: "none",
									color: C.ink,
									borderTop: i ? `1px solid ${C.line3}` : undefined,
								}}
							>
								<span
									className="q-fixed"
									aria-hidden="true"
									style={{
										width: 34,
										height: 34,
										borderRadius: 10,
										background: C.rail,
										display: "grid",
										placeItems: "center",
										flex: "none",
									}}
								>
									<svg
										width="19"
										height="19"
										viewBox="0 0 24 24"
										fill="none"
										stroke="var(--q-c-ffffff)"
										strokeWidth="1.8"
										strokeLinecap="round"
										strokeLinejoin="round"
										aria-hidden="true"
									>
										{ICONS[l.icon]}
									</svg>
								</span>
								<span style={{ flex: 1, minWidth: 0 }}>
									<span style={{ display: "block", fontSize: 16 }}>
										{l.label}
									</span>
									<span
										style={{
											display: "block",
											fontSize: 13,
											color: C.quiet,
											marginTop: 1,
										}}
									>
										{l.hint}
									</span>
								</span>
								<Chevron />
							</Link>
						))}
					</div>
				</section>
			))}
			<Link
				to="/signout"
				className="q-row"
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					marginTop: 22,
					minHeight: 52,
					borderRadius: 18,
					background: C.paper,
					textDecoration: "none",
					color: "var(--q-c-b42318)",
					fontSize: 16,
					fontWeight: 500,
				}}
			>
				Sign out
			</Link>
			<p
				style={{
					fontSize: 13,
					lineHeight: 1.45,
					color: C.quiet,
					margin: "14px 6px 0",
					textAlign: "center",
				}}
			>
				{note}
			</p>
		</div>
	);
}

function Chevron() {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke={C.faint}
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			style={{ flex: "none" }}
		>
			<path d="M9 5l7 7-7 7" />
		</svg>
	);
}
