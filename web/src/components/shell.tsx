// The app shell, matched to the "Quill app" page of the design canvas:
// dark 64px rail, 236px panel, 56px header, rounded composer.
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	ApiError,
	type Attachment,
	api,
	fileKind,
	fileSize,
	isPicture,
} from "#/lib/api";
import { macFolders } from "#/lib/desktop";
import { useEscape, usePresence, useTween } from "#/lib/motion";
import { useMe } from "#/lib/session";
import { ConnectorPicker } from "./Connectors";
import { DictateButton } from "./Dictate";
import { EffortPicker } from "./EffortPicker";
import {
	FolderButton,
	FolderChips,
	type FolderMode,
	SlashMenu,
	useSlash,
} from "./Folders";
import { ModelPicker } from "./ModelPicker";
import { UsageChip } from "./UsageChip";

export const C = {
	/** Cards, fields and the page: white in light, dark grey in dark. */
	surface: "var(--q-c-ffffff)",
	ink: "var(--q-c-1a1a1a)",
	ink2: "var(--q-c-33332f)",
	ink3: "var(--q-c-4a4a45)",
	quiet: "var(--q-c-6b6b66)",
	faint: "var(--q-c-a9abb3)",
	line: "var(--q-c-e4e4df)",
	line2: "var(--q-c-dcdcd6)",
	line3: "var(--q-c-ecece8)",
	field: "var(--q-c-d8d8d3)",
	paper: "var(--q-c-fbfbfa)",
	wash: "var(--q-c-f0f0ec)",
	bubble: "var(--q-c-f1f1ee)",
	rail: "#17181d",
	accent: "var(--q-c-e2552d)",
	good: "var(--q-c-1c7a45)",
	serif: "'Instrument Serif',serif",
	sans: "'Instrument Sans',system-ui,sans-serif",
	sora: "Sora,sans-serif",
	mono: "'JetBrains Mono',ui-monospace,monospace",
};

const FEATHER =
	"M12 56C18 32 32 14 54 8c-3 15-13 27-30 33M22 44l12-3M27 34l10-3";

export function Mark({
	size = 24,
	color = C.ink,
	dot = true,
}: {
	size?: number;
	color?: string;
	dot?: boolean;
}) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 64 64"
			aria-hidden="true"
			style={{ flex: "none" }}
		>
			<path
				d={FEATHER}
				stroke={color}
				strokeWidth="4.5"
				fill="none"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			{dot && <circle cx="12" cy="56" r="4" fill={C.accent} />}
		</svg>
	);
}

/** Big faint feather used behind the dark sign-in panel. */
export function GhostFeather() {
	return (
		<svg
			width="560"
			height="560"
			viewBox="0 0 64 64"
			aria-hidden="true"
			style={{ position: "absolute", right: -150, bottom: -120 }}
		>
			<path
				d={FEATHER}
				stroke="var(--q-c-23252c)"
				strokeWidth="2"
				fill="none"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

export function Wordmark({
	size = 20,
	mark = 24,
	color = C.ink,
	gap = 8,
}: {
	size?: number;
	mark?: number;
	color?: string;
	gap?: number;
}) {
	return (
		<span style={{ display: "flex", alignItems: "center", gap }}>
			<Mark size={mark} color={color} />
			<span
				style={{
					fontFamily: C.sora,
					fontSize: size,
					letterSpacing: "-.01em",
					color,
				}}
			>
				quill
			</span>
		</span>
	);
}

// ---------- icons (stroke icons from the canvas) ----------

type IconProps = { size?: number; color?: string; width?: number };
const svg = (
	d: ReactNode,
	{ size = 19, color = C.ink, width = 1.8 }: IconProps,
) => (
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke={color}
		strokeWidth={width}
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
		style={{ flex: "none" }}
	>
		{d}
	</svg>
);
export const Icon = {
	chat: (p: IconProps = {}) => svg(<path d="M4 5h16v11H9l-5 4z" />, p),
	grid: (p: IconProps = {}) =>
		svg(
			<>
				<rect x="4" y="4" width="7" height="7" rx="1.5" />
				<rect x="13" y="4" width="7" height="7" rx="1.5" />
				<rect x="4" y="13" width="7" height="7" rx="1.5" />
				<rect x="13" y="13" width="7" height="7" rx="1.5" />
			</>,
			p,
		),
	code: (p: IconProps = {}) => svg(<path d="M8 7l-5 5 5 5M16 7l5 5-5 5" />, p),
	cog: (p: IconProps = {}) =>
		svg(
			<>
				<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
				<circle cx="12" cy="12" r="3" />
			</>,
			p,
		),
	pen: (p: IconProps = {}) =>
		svg(<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />, p),
	search: (p: IconProps = {}) =>
		svg(
			<>
				<circle cx="11" cy="11" r="7" />
				<path d="M20 20l-3.5-3.5" />
			</>,
			p,
		),
	lock: (p: IconProps = {}) =>
		svg(
			<>
				<rect x="5" y="11" width="14" height="10" rx="2" />
				<path d="M8 11V7a4 4 0 0 1 8 0v4" />
			</>,
			p,
		),
	plus: (p: IconProps = {}) => svg(<path d="M12 5v14M5 12h14" />, p),
	file: (p: IconProps = {}) =>
		svg(
			<>
				<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
				<path d="M14 3v5h5" />
			</>,
			p,
		),
	book: (p: IconProps = {}) =>
		svg(
			<>
				<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" />
				<path d="M19 19v2H6" />
			</>,
			p,
		),
	mic: (p: IconProps = {}) =>
		svg(
			<>
				<rect x="9" y="3" width="6" height="11" rx="3" />
				<path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
			</>,
			p,
		),
	send: (p: IconProps = {}) => svg(<path d="M12 19V5M6 11l6-6 6 6" />, p),
	down: (p: IconProps = {}) => svg(<path d="M6 9l6 6 6-6" />, p),
	copy: (p: IconProps = {}) =>
		svg(
			<>
				<rect x="8" y="8" width="12" height="12" rx="2" />
				<path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
			</>,
			p,
		),
	retry: (p: IconProps = {}) =>
		svg(<path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4" />, p),
	check: (p: IconProps = {}) => svg(<path d="M5 12l5 5L20 7" />, p),
	eye: (p: IconProps = {}) =>
		svg(
			<>
				<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
				<circle cx="12" cy="12" r="3" />
			</>,
			p,
		),
	more: (p: IconProps = {}) =>
		svg(
			<>
				<circle cx="5" cy="12" r="1" />
				<circle cx="12" cy="12" r="1" />
				<circle cx="19" cy="12" r="1" />
			</>,
			p,
		),
	close: (p: IconProps = {}) => svg(<path d="M6 6l12 12M18 6L6 18" />, p),
	signout: (p: IconProps = {}) =>
		svg(
			<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />,
			p,
		),
};

// ---------- rail ----------

const railItem: CSSProperties = {
	width: 64,
	textDecoration: "none",
	display: "flex",
	flexDirection: "column",
	alignItems: "center",
	gap: 4,
	fontSize: 11,
};
const railIcon: CSSProperties = {
	width: 44,
	height: 38,
	borderRadius: 12,
	display: "grid",
	placeItems: "center",
};

export function Rail({
	active,
	user,
	grownUp,
}: {
	active: "chats" | "artifacts" | "build" | "settings";
	user: { display_name: string; color: string };
	/** Kids' things are called "My stuff". */
	grownUp: boolean;
}) {
	const item = (on: boolean) => ({
		...railItem,
		color: on ? "var(--q-c-ffffff)" : C.faint,
	});
	const cls = "q-rail-item";
	const box = (on: boolean) => ({
		...railIcon,
		background: on ? "rgba(240,113,75,.24)" : undefined, // theme: keep
	});
	return (
		<nav
			aria-label="Main"
			className="q-rail q-fixed"
			style={{
				width: 64,
				flex: "none",
				background: C.rail,
				display: "flex",
				flexDirection: "column",
				alignItems: "center",
				padding: "16px 0 14px",
				gap: 14,
				boxSizing: "border-box",
				paddingTop: "max(16px, env(safe-area-inset-top))",
			}}
		>
			<Link
				to="/chat"
				aria-label="Quill home"
				style={{ paddingBottom: 8, display: "block" }}
			>
				<Mark size={28} color="var(--q-c-ffffff)" />
			</Link>
			<Link
				to="/chat"
				aria-current={active === "chats" ? "page" : undefined}
				className={cls}
				style={item(active === "chats")}
			>
				<span style={box(active === "chats")}>
					{Icon.chat({
						color: active === "chats" ? "var(--q-c-ffffff)" : C.faint,
					})}
				</span>
				Chats
			</Link>
			<Link
				to="/artifacts"
				aria-current={active === "artifacts" ? "page" : undefined}
				className={cls}
				style={item(active === "artifacts")}
			>
				<span style={box(active === "artifacts")}>
					{Icon.grid({
						color: active === "artifacts" ? "var(--q-c-ffffff)" : C.faint,
					})}
				</span>
				{grownUp ? "Artifacts" : "My stuff"}
			</Link>
			<Link
				to="/build"
				aria-current={active === "build" ? "page" : undefined}
				className={cls}
				style={item(active === "build")}
			>
				<span style={box(active === "build")}>
					{Icon.code({
						color: active === "build" ? "var(--q-c-ffffff)" : C.faint,
					})}
				</span>
				Build
			</Link>
			<span style={{ flex: 1 }} />
			<Link
				to="/settings"
				aria-current={active === "settings" ? "page" : undefined}
				className={cls}
				style={item(active === "settings")}
			>
				<span style={box(active === "settings")}>
					{Icon.cog({
						color: active === "settings" ? "var(--q-c-ffffff)" : C.faint,
					})}
				</span>
				Settings
			</Link>
			<AccountMenu user={user} />
		</nav>
	);
}

function AccountMenu({
	user,
}: {
	user: { display_name: string; color: string };
}) {
	const [open, setOpen] = useState(false);
	const pop = usePresence(open, 160);
	useEscape(open, () => setOpen(false));
	const navigate = useNavigate();
	return (
		<div style={{ position: "relative" }}>
			<button
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-label={`Account: ${user.display_name}`}
				aria-expanded={open}
				style={{
					width: 34,
					height: 34,
					border: 0,
					padding: 0,
					borderRadius: "50%",
					background: user.color,
					color: "#fff", // theme: keep (white on a person's colour)
					display: "grid",
					placeItems: "center",
					fontWeight: 600,
					fontSize: 14,
				}}
			>
				{initial(user.display_name)}
			</button>
			{pop.mounted && (
				<>
					<button
						type="button"
						aria-label="Close menu"
						tabIndex={-1}
						onClick={() => setOpen(false)}
						style={{
							position: "fixed",
							inset: 0,
							zIndex: 10,
							border: 0,
							background: "transparent",
							cursor: "default",
						}}
					/>
					<div
						className="q-pop"
						data-state={pop.state}
						style={{
							transformOrigin: "bottom left",
							position: "absolute",
							left: 46,
							bottom: 0,
							zIndex: 20,
							width: 220,
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							boxShadow: "0 12px 32px -12px rgba(0,0,0,.25)",
							padding: 6,
						}}
					>
						<div
							style={{
								padding: "8px 10px 10px",
								borderBottom: `1px solid ${C.line}`,
								marginBottom: 4,
							}}
						>
							<b style={{ fontWeight: 600 }}>{user.display_name}</b>
						</div>
						<MenuButton
							onClick={() => {
								setOpen(false);
								navigate({ to: "/settings/account" });
							}}
						>
							{Icon.cog({ size: 16, color: C.quiet })}My account
						</MenuButton>
						<MenuButton
							onClick={() => {
								setOpen(false);
								navigate({ to: "/signout" });
							}}
						>
							{Icon.signout({ size: 16, color: C.quiet })}Sign out
						</MenuButton>
					</div>
				</>
			)}
		</div>
	);
}

export function MenuButton({
	children,
	onClick,
	danger,
}: {
	children: ReactNode;
	onClick: () => void;
	danger?: boolean;
}) {
	return (
		<button
			type="button"
			className="q-row"
			onClick={onClick}
			style={{
				display: "flex",
				alignItems: "center",
				gap: 10,
				width: "100%",
				border: 0,
				background: "none",
				borderRadius: 9,
				padding: "0 10px",
				minHeight: 38,
				fontSize: 14,
				color: danger ? "var(--q-c-b42318)" : C.ink,
				textAlign: "left",
			}}
		>
			{children}
		</button>
	);
}

export function initial(name: string) {
	return name.trim().charAt(0).toUpperCase() || "?";
}

// ---------- panel ----------

export function Panel({
	title,
	action,
	children,
	footer,
	width = 236,
	brand = false,
}: {
	title: string;
	action?: ReactNode;
	children: ReactNode;
	footer?: ReactNode;
	width?: number;
	/** Show the Quill wordmark above the title. */
	brand?: boolean;
}) {
	return (
		<aside
			style={{
				width,
				flex: "none",
				background: C.paper,
				borderRight: `1px solid ${C.line3}`,
				display: "flex",
				flexDirection: "column",
				padding: "16px 10px",
				boxSizing: "border-box",
				minHeight: 0,
			}}
		>
			{brand && (
				<div className="q-panel-brand">
					<Wordmark size={19} mark={22} gap={9} />
				</div>
			)}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					padding: "0 0 12px 10px",
					minHeight: 36,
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
					{title}
				</span>
				{action}
			</div>
			<div
				style={{
					flex: 1,
					minHeight: 0,
					overflowY: "auto",
					display: "flex",
					flexDirection: "column",
				}}
			>
				{children}
			</div>
			{footer}
		</aside>
	);
}

export function PanelFooter({ children }: { children: ReactNode }) {
	return (
		<div
			style={{
				marginTop: 12,
				fontSize: 12,
				lineHeight: 1.45,
				color: C.quiet,
				padding: "0 10px",
				display: "flex",
				gap: 6,
			}}
		>
			{Icon.lock({ size: 13, color: C.quiet, width: 2 })}
			<span>{children}</span>
		</div>
	);
}

export function PanelHeading({ children }: { children: ReactNode }) {
	return (
		<div style={{ fontSize: 12, color: C.quiet, padding: "16px 10px 6px" }}>
			{children}
		</div>
	);
}

// ---------- chat header ----------

export function ChatHeader({
	left,
	right,
}: {
	left?: ReactNode;
	right?: ReactNode;
}) {
	// Checked every 30 seconds; the marker shows when the model can't be reached.
	const { data: status } = useQuery({
		queryKey: ["status"],
		queryFn: api.status,
		refetchInterval: 30_000,
		staleTime: 20_000,
	});
	const offline = status ? !status.model_ok : false;
	const kid = useMe().role === "kid";
	return (
		<div
			className="q-chat-header"
			style={{
				height: 56,
				flex: "none",
				display: "flex",
				alignItems: "center",
				justifyContent: "space-between",
				padding: "0 16px",
			}}
		>
			<span style={{ display: "flex", alignItems: "center", gap: 4 }}>
				{left}
				<span
					style={{
						display: "flex",
						alignItems: "center",
						gap: 6,
						borderRadius: 10,
						padding: "0 10px",
						minHeight: 40,
						fontWeight: 600,
						fontSize: 16,
						color: C.ink,
					}}
				>
					Quill <span style={{ fontWeight: 400, color: C.quiet }}>Auto</span>
				</span>
			</span>
			<span
				style={{
					display: "flex",
					alignItems: "center",
					gap: 6,
					fontSize: 13,
					color: C.quiet,
				}}
			>
				{offline ? (
					<Link
						to="/settings/status"
						style={{
							display: "flex",
							alignItems: "center",
							gap: 6,
							fontWeight: 600,
							color: "var(--q-c-b42318)",
							textDecoration: "none",
						}}
					>
						<span
							style={{
								width: 8,
								height: 8,
								borderRadius: "50%",
								background: "var(--q-c-b42318)",
							}}
						/>
						Model offline
					</Link>
				) : (
					<span
						className="q-hide-phone"
						style={{ display: "flex", alignItems: "center", gap: 6 }}
					>
						{kid ? (
							<>
								<svg
									width="15"
									height="15"
									viewBox="0 0 24 24"
									fill="none"
									stroke={C.quiet}
									strokeWidth="2"
									strokeLinecap="round"
									strokeLinejoin="round"
									aria-hidden="true"
								>
									<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
									<circle cx="12" cy="12" r="3" />
								</svg>
								Mom or Dad can read your chats
							</>
						) : (
							<>
								{Icon.lock({ size: 14, color: C.quiet, width: 2 })}Private to
								you
							</>
						)}
					</span>
				)}
				{right}
				<Link
					to="/chat"
					search={{ new: true }}
					aria-label="New chat"
					className="q-show-phone q-row"
					style={{
						width: 40,
						height: 40,
						borderRadius: 12,
						display: "grid",
						placeItems: "center",
					}}
				>
					{Icon.pen({ size: 18, width: 1.9, color: C.ink })}
				</Link>
			</span>
		</div>
	);
}

/** The phone's stand-in for the rail: the same dark block, with sections,
 * settings, and who's signed in. */
/** Phones: the rail's places as a bar along the bottom of the screen. */
export function PhoneTabs({
	active,
	grownUp,
}: {
	active: "chats" | "artifacts" | "build" | "settings";
	/** Kids' things are called "My stuff". */
	grownUp: boolean;
}) {
	const tabs = [
		{ key: "chats", to: "/chat", label: "Chats", icon: Icon.chat },
		{
			key: "artifacts",
			to: "/artifacts",
			label: grownUp ? "Artifacts" : "My stuff",
			icon: Icon.grid,
		},
		{ key: "build", to: "/build", label: "Build", icon: Icon.code },
		{ key: "settings", to: "/settings", label: "Settings", icon: Icon.cog },
	] as const;
	return (
		<nav aria-label="Main" className="q-tabbar q-show-phone">
			<div className="q-tabbar-pill">
				{tabs.map((t) => {
					const on = t.key === active;
					return (
						<Link
							key={t.key}
							to={t.to}
							aria-current={on ? "page" : undefined}
							aria-label={t.label}
							title={t.label}
							className="q-tab"
						>
							{t.icon({
								size: 20,
								width: on ? 2.1 : 1.8,
								color: on ? "var(--q-accent-text)" : C.quiet,
							})}
						</Link>
					);
				})}
			</div>
		</nav>
	);
}

// ---------- composer ----------

type Pending = {
	key: string;
	name: string;
	size: number;
	file?: Attachment;
	error?: string;
	/** A picture's local preview (an object URL), shown while it uploads. */
	preview?: string;
};

const ACCEPT =
	".pdf,.docx,.txt,.md,.csv,.tsv,.json,.yaml,.yml,.toml,.xml,.html,.log,.rtf,.py,.rs,.ts,.tsx,.js,.jsx,.css,.sql,.sh,application/pdf,text/*,image/*";

/** A picture waiting to be sent: a small square with a remove button. */
export function PictureThumb({
	src,
	name,
	busy,
	onRemove,
}: {
	src: string;
	name: string;
	busy?: boolean;
	onRemove?: () => void;
}) {
	return (
		<span
			className="q-scale-in"
			style={{
				position: "relative",
				width: 64,
				height: 64,
				borderRadius: 12,
				overflow: "hidden",
				border: `1px solid ${C.line}`,
				flex: "none",
				background: "var(--q-c-f2f2f3)",
			}}
		>
			<img
				src={src}
				alt={busy ? `${name}, uploading` : name}
				style={{
					width: "100%",
					height: "100%",
					objectFit: "cover",
					display: "block",
					opacity: busy ? 0.55 : 1,
					transition: "opacity var(--q-mid) ease",
				}}
			/>
			{busy && (
				<span
					style={{
						position: "absolute",
						inset: 0,
						display: "grid",
						placeItems: "center",
					}}
				>
					<span className="q-spin" aria-hidden="true" />
				</span>
			)}
			{onRemove && (
				<button
					type="button"
					aria-label={`Remove ${name}`}
					onClick={onRemove}
					style={{
						position: "absolute",
						top: 4,
						right: 4,
						width: 24,
						height: 24,
						border: 0,
						borderRadius: 12,
						background: "rgba(0,0,0,.55)",
						display: "grid",
						placeItems: "center",
						padding: 0,
						cursor: "pointer",
					}}
				>
					{Icon.close({ size: 12, color: "#fff", width: 2.4 })}
				</button>
			)}
		</span>
	);
}

/** A picture on a sent message. Tapping it opens it full screen. */
export function SentPicture({ file }: { file: Attachment }) {
	const [open, setOpen] = useState(false);
	const src = `/api/files/${file.id}`;
	const w = file.width ?? 4;
	const h = file.height ?? 3;
	// Fit inside 260 x 260 and keep the shape, so nothing jumps as it loads.
	const scale = Math.min(260 / w, 260 / h, 1);
	return (
		<>
			<button
				type="button"
				onClick={() => setOpen(true)}
				aria-label={`Open ${file.name}`}
				className="q-btn"
				style={{
					padding: 0,
					border: `1px solid ${C.line}`,
					borderRadius: 16,
					overflow: "hidden",
					background: "var(--q-c-f2f2f3)",
					cursor: "zoom-in",
					width: Math.round(w * scale),
					maxWidth: "100%",
					aspectRatio: `${w} / ${h}`,
				}}
			>
				<img
					src={src}
					alt={file.name}
					loading="lazy"
					style={{
						width: "100%",
						height: "100%",
						objectFit: "cover",
						display: "block",
					}}
				/>
			</button>
			{open && (
				<PictureViewer
					src={src}
					name={file.name}
					onClose={() => setOpen(false)}
				/>
			)}
		</>
	);
}

/** A picture filling the screen. Tap anywhere or press Escape to close. */
function PictureViewer({
	src,
	name,
	onClose,
}: {
	src: string;
	name: string;
	onClose: () => void;
}) {
	useEscape(true, onClose);
	if (typeof document === "undefined") return null;
	return createPortal(
		// biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it too
		// biome-ignore lint/a11y/noStaticElementInteractions: the backdrop is a big close target; the button is the accessible one
		<div
			onClick={onClose}
			className="q-scale-in"
			style={{
				position: "fixed",
				inset: 0,
				zIndex: 1000,
				background: "rgba(0,0,0,.88)",
				display: "grid",
				placeItems: "center",
				padding:
					"max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom))",
				boxSizing: "border-box",
				cursor: "zoom-out",
			}}
		>
			<img
				src={src}
				alt={name}
				style={{
					maxWidth: "100%",
					maxHeight: "100%",
					objectFit: "contain",
					borderRadius: 8,
				}}
			/>
			<button
				type="button"
				aria-label="Close picture"
				onClick={onClose}
				style={{
					position: "absolute",
					top: "max(16px, env(safe-area-inset-top))",
					right: 16,
					width: 40,
					height: 40,
					borderRadius: 20,
					border: 0,
					background: "rgba(255,255,255,.16)",
					display: "grid",
					placeItems: "center",
					cursor: "pointer",
				}}
			>
				{Icon.close({ size: 16, color: "#fff", width: 2.2 })}
			</button>
		</div>,
		document.body,
	);
}

/** A file waiting to be sent, or one shown on a sent message. */
export function FileChip({
	name,
	detail,
	error,
	busy,
	onRemove,
	href,
}: {
	name: string;
	detail: string;
	error?: string;
	busy?: boolean;
	onRemove?: () => void;
	href?: string;
}) {
	const body = (
		<>
			<span
				style={{
					width: 34,
					height: 34,
					borderRadius: 8,
					background: error ? "var(--q-c-fdecec)" : "var(--q-c-fde8e4)",
					display: "grid",
					placeItems: "center",
					flex: "none",
				}}
			>
				{busy ? (
					<span className="q-spin" aria-hidden="true" />
				) : (
					Icon.file({ size: 17, color: "var(--q-c-b2321b)", width: 2 })
				)}
			</span>
			<span style={{ lineHeight: 1.25, minWidth: 0 }}>
				<b
					style={{
						fontWeight: 600,
						fontSize: 14,
						display: "block",
						maxWidth: 220,
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
						color: C.ink,
					}}
				>
					{name}
				</b>
				<span
					style={{
						fontSize: 12,
						color: error ? "var(--q-c-b2321b)" : C.quiet,
						display: "block",
						maxWidth: 260,
					}}
				>
					{error ?? detail}
				</span>
			</span>
		</>
	);
	const box = {
		display: "inline-flex",
		alignItems: "center",
		gap: 10,
		border: `1px solid ${error ? "var(--q-c-f0c4bd)" : C.line}`,
		borderRadius: 12,
		padding: onRemove ? "6px 6px 6px 8px" : "6px 12px 6px 8px",
		background: "var(--q-c-ffffff)",
		textDecoration: "none",
		maxWidth: "100%",
		boxSizing: "border-box",
	} as const;
	if (href)
		return (
			<a href={href} download={name} className="q-btn" style={box}>
				{body}
			</a>
		);
	return (
		<span className="q-scale-in" style={box}>
			{body}
			{onRemove && (
				<button
					type="button"
					aria-label={`Remove ${name}`}
					onClick={onRemove}
					style={{
						width: 28,
						height: 28,
						border: 0,
						background: "none",
						borderRadius: 6,
						display: "grid",
						placeItems: "center",
						padding: 0,
						marginLeft: 4,
						cursor: "pointer",
					}}
				>
					{Icon.close({ size: 14, color: C.quiet, width: 2 })}
				</button>
			)}
		</span>
	);
}

export function attachmentDetail(a: Attachment) {
	const kind = fileKind(a);
	return a.pages
		? `${kind} · ${a.pages} page${a.pages === 1 ? "" : "s"}`
		: `${kind} · ${fileSize(a.size)}`;
}

export function Composer({
	onSend,
	onStop,
	busy,
	placeholder = "Message Quill",
	big,
	initialText = "",
	context,
	onContext,
	contextOpen,
	autoFocus,
	tools,
	model,
	folders,
}: {
	/** Folders on this computer the chat works in (desktop app). */
	folders?: {
		on: string[];
		onChange: (f: string[]) => void;
		/** What asks first in this chat's folders. */
		mode?: FolderMode;
		onMode?: (m: FolderMode) => void;
	};
	/** Connectors switched on for this chat, and how to change them. */
	tools?: { on: string[]; onChange: (ids: string[]) => void };
	/** The chat's model ("" = home server), and how to change it. */
	model?: { value: string; onChange: (ref: string) => void };
	onSend: (text: string, files: Attachment[]) => void;
	onStop?: () => void;
	busy?: boolean;
	placeholder?: string;
	big?: boolean;
	initialText?: string;
	context?: { used: number; size: number | null };
	/** Opens the chat's memory view from the ring. */
	onContext?: () => void;
	contextOpen?: boolean;
	autoFocus?: boolean;
}) {
	const [text, setText] = useState(initialText);
	const [pending, setPending] = useState<Pending[]>([]);
	const [dragging, setDragging] = useState(false);
	const ref = useRef<HTMLTextAreaElement>(null);
	const picker = useRef<HTMLInputElement>(null);
	const uploading = pending.some((p) => !p.file && !p.error);
	const canSend =
		!uploading && (text.trim() !== "" || pending.some((p) => p.file));

	function addFiles(list: FileList | File[]) {
		for (const f of Array.from(list).slice(0, 10)) {
			const key = `${f.name}-${f.size}-${Math.random()}`;
			const preview = f.type.startsWith("image/")
				? URL.createObjectURL(f)
				: undefined;
			setPending((p) => [...p, { key, name: f.name, size: f.size, preview }]);
			api
				.upload(f, undefined, model?.value)
				.then((file) =>
					setPending((p) => p.map((x) => (x.key === key ? { ...x, file } : x))),
				)
				.catch((e) =>
					setPending((p) =>
						p.map((x) =>
							x.key === key
								? {
										...x,
										error:
											e instanceof ApiError
												? e.message
												: "Couldn't upload this file.",
									}
								: x,
						),
					),
				);
		}
	}
	const lineH = big ? 34 : 32;

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.style.height = "0px";
		el.style.height = `${Math.max(lineH, Math.min(el.scrollHeight, 240))}px`;
	});
	// Measure again when the box changes width (first layout, rotating a
	// phone): a height measured while it was squeezed would stick otherwise.
	useEffect(() => {
		const el = ref.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		let w = el.clientWidth;
		const ro = new ResizeObserver(() => {
			if (el.clientWidth === w) return;
			w = el.clientWidth;
			el.style.height = "0px";
			el.style.height = `${Math.max(lineH, Math.min(el.scrollHeight, 240))}px`;
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, [lineH]);
	useEffect(() => {
		if (initialText && ref.current) {
			ref.current.focus();
			ref.current.setSelectionRange(initialText.length, initialText.length);
		}
	}, [initialText]);

	const slash = useSlash(folders?.on ?? [], text);
	const [slashSel, setSlashSel] = useState(0);
	const slashOpen = slash.matches.length > 0;
	function pickSlash(name: string) {
		setText(`/${name} `);
		setSlashSel(0);
		ref.current?.focus();
	}

	function send() {
		const t = slash.expand(text.trim());
		const ready = pending.flatMap((p) => (p.file ? [p.file] : []));
		if ((!t && ready.length === 0) || busy || uploading) return;
		onSend(t, ready);
		setText("");
		for (const p of pending) if (p.preview) URL.revokeObjectURL(p.preview);
		setPending([]);
	}

	const pct = context?.size
		? Math.min(100, (context.used / context.size) * 100)
		: null;

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: dropping files is an extra; the Attach button does the same
		<div
			onDragOver={(e) => {
				if (e.dataTransfer.types.includes("Files")) {
					e.preventDefault();
					setDragging(true);
				}
			}}
			onDragLeave={() => setDragging(false)}
			onDrop={(e) => {
				if (!e.dataTransfer.files.length) return;
				e.preventDefault();
				setDragging(false);
				// In the desktop app, folders dropped here become the chat's folders.
				const d = macFolders();
				const files: File[] = [];
				const dirs: string[] = [];
				for (const item of Array.from(e.dataTransfer.items)) {
					const f = item.getAsFile();
					if (!f) continue;
					const path = d && folders ? d.pathFor(f) : null;
					if (path && item.webkitGetAsEntry()?.isDirectory) dirs.push(path);
					else files.push(f);
				}
				if (files.length) addFiles(files);
				if (dirs.length && folders)
					folders.onChange(
						[
							...folders.on,
							...dirs.filter((p) => !folders.on.includes(p)),
						].slice(0, 5),
					);
			}}
			className="q-composer"
			style={{
				width: "100%",
				border: `1px solid ${dragging ? C.ink : C.line2}`,
				borderRadius: 24,
				padding: big ? "14px 12px 10px 18px" : "12px 12px 10px 18px",
				boxShadow: "0 4px 18px -8px rgba(0,0,0,.12)",
				boxSizing: "border-box",
				background: "var(--q-c-ffffff)",
			}}
		>
			{pending.length > 0 && (
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						gap: 8,
						marginBottom: 8,
					}}
				>
					{pending.map((p) => {
						const remove = () => {
							if (p.preview) URL.revokeObjectURL(p.preview);
							setPending((x) => x.filter((y) => y.key !== p.key));
						};
						// HEIC previews don't show outside Safari; use the uploaded copy.
						const shown =
							p.file && isPicture(p.file)
								? `/api/files/${p.file.id}`
								: p.preview;
						return shown && !p.error ? (
							<PictureThumb
								key={p.key}
								src={shown}
								name={p.name}
								busy={!p.file}
								onRemove={remove}
							/>
						) : (
							<FileChip
								key={p.key}
								name={p.name}
								busy={!p.file && !p.error}
								error={p.error}
								detail={p.file ? attachmentDetail(p.file) : "Reading…"}
								onRemove={remove}
							/>
						);
					})}
				</div>
			)}
			{slashOpen && (
				<SlashMenu
					items={slash.matches}
					selected={Math.min(slashSel, slash.matches.length - 1)}
					onPick={(c) => pickSlash(c.name)}
				/>
			)}
			<textarea
				ref={ref}
				rows={1}
				value={text}
				onPaste={(e) => {
					if (e.clipboardData.files.length) {
						e.preventDefault();
						addFiles(e.clipboardData.files);
					}
				}}
				autoFocus={autoFocus}
				aria-label={placeholder}
				placeholder={placeholder}
				onChange={(e) => setText(e.target.value)}
				onKeyDown={(e) => {
					if (slashOpen) {
						const n = slash.matches.length;
						if (e.key === "ArrowDown" || e.key === "ArrowUp") {
							e.preventDefault();
							setSlashSel((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
							return;
						}
						if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
							e.preventDefault();
							pickSlash(slash.matches[Math.min(slashSel, n - 1)].name);
							return;
						}
					}
					if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
						e.preventDefault();
						send();
					}
				}}
				style={{
					display: "block",
					width: "100%",
					border: 0,
					outline: "none",
					font: "inherit",
					fontSize: big ? 17 : 16,
					lineHeight: "1.5",
					minHeight: lineH,
					padding: "4px 0",
					resize: "none",
					background: "none",
					color: C.ink,
					boxSizing: "border-box",
				}}
			/>
			{folders && folders.on.length > 0 && (
				<FolderChips
					on={folders.on}
					onChange={folders.onChange}
					mode={folders.mode}
					onMode={folders.onMode}
				/>
			)}
			<div
				className="q-composer-row"
				style={{
					display: "flex",
					alignItems: "center",
					gap: 2,
					marginTop: big ? 8 : 6,
				}}
			>
				<input
					ref={picker}
					type="file"
					multiple
					accept={ACCEPT}
					hidden
					onChange={(e) => {
						if (e.target.files) addFiles(e.target.files);
						e.target.value = "";
					}}
				/>
				<button
					type="button"
					aria-label="Attach a file or picture"
					className="q-tap q-btn"
					title="Attach a picture, PDF, Word document or text file"
					onClick={() => picker.current?.click()}
					style={{
						cursor: "pointer",
						flex: "none",
						width: 30,
						height: 30,
						border: 0,
						background: "transparent",
						color: C.ink2,
						borderRadius: "50%",
						display: "grid",
						placeItems: "center",
						padding: 0,
					}}
				>
					{Icon.plus({ size: 16, width: 2 })}
				</button>
				{folders && (
					<FolderButton on={folders.on} onChange={folders.onChange} />
				)}
				{model && <ModelPicker value={model.value} onChange={model.onChange} />}
				{model && <UsageChip value={model.value} busy={busy} />}
				<EffortPicker />
				{tools && <ConnectorPicker on={tools.on} onChange={tools.onChange} />}
				<span style={{ flex: 1 }} />
				{/* On phones the context meter lives in the top bar's ⋯ menu. */}
				<span className="q-hide-phone" style={{ display: "contents" }}>
					{pct !== null ? (
						<ContextRing pct={pct} onClick={onContext} open={contextOpen} />
					) : (
						onContext &&
						context && (
							<button
								type="button"
								data-context-ring
								className="q-btn"
								onClick={onContext}
								aria-expanded={!!contextOpen}
								style={{
									border: 0,
									background: contextOpen ? C.wash : "none",
									borderRadius: 999,
									padding: "0 8px",
									minHeight: 30,
									font: "inherit",
									fontSize: 12.5,
									fontWeight: 600,
									color: C.quiet,
									cursor: "pointer",
								}}
							>
								Memory
							</button>
						)
					)}
				</span>
				<DictateButton
					onText={(t) =>
						setText((prev) => (prev.trim() ? `${prev.trimEnd()} ${t}` : t))
					}
				/>
				{busy ? (
					<button
						type="button"
						onClick={onStop}
						aria-label="Stop writing"
						className="q-send q-send-btn"
						style={{
							flex: "none",
							marginLeft: 4,
							width: 30,
							height: 30,
							border: 0,
							background: C.ink,
							borderRadius: "50%",
							display: "grid",
							placeItems: "center",
							padding: 0,
						}}
					>
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="var(--q-c-ffffff)"
							stroke="var(--q-c-ffffff)"
							strokeWidth="2"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<rect x="7" y="7" width="10" height="10" rx="2" />
						</svg>
					</button>
				) : (
					<button
						type="button"
						onClick={send}
						disabled={!canSend}
						aria-label={
							uploading ? "Wait for the file to finish reading" : "Send"
						}
						className="q-send q-send-btn"
						style={{
							flex: "none",
							marginLeft: 4,
							width: 30,
							height: 30,
							border: 0,
							background: canSend ? C.ink : C.line2,
							borderRadius: "50%",
							display: "grid",
							placeItems: "center",
							padding: 0,
						}}
					>
						{Icon.send({ size: 14, color: "var(--q-c-ffffff)", width: 2.6 })}
					</button>
				)}
			</div>
		</div>
	);
}

function ContextRing({
	pct,
	onClick,
	open,
}: {
	pct: number;
	onClick?: () => void;
	open?: boolean;
}) {
	// Glides between values; one decimal while it's small, so a short chat
	// visibly fills instead of sitting on 1% and then hopping.
	const shown = useTween(pct, 500);
	const label = shown < 10 ? shown.toFixed(1) : String(Math.round(shown));
	const said = Math.round(pct);
	const c = 2 * Math.PI * 8;
	const warn = pct >= 80;
	const stroke = warn ? "var(--q-c-b45309)" : C.ink;
	const inner = (
		<>
			<svg
				className="q-ring"
				width="16"
				height="16"
				viewBox="0 0 22 22"
				aria-hidden="true"
				style={{ flex: "none", transform: "rotate(-90deg)" }}
			>
				<circle
					cx="11"
					cy="11"
					r="8"
					fill="none"
					stroke={C.line}
					strokeWidth="3"
				/>
				<circle
					cx="11"
					cy="11"
					r="8"
					fill="none"
					stroke={stroke}
					strokeWidth="3"
					strokeLinecap="round"
					strokeDasharray={`${((shown / 100) * c).toFixed(2)} ${c.toFixed(2)}`}
				/>
			</svg>
			<span
				className="q-ring-pct"
				style={{
					whiteSpace: "nowrap",
					fontVariantNumeric: "tabular-nums",
					letterSpacing: "0.01em",
				}}
			>
				<span
					style={{
						color: warn ? "var(--q-c-b45309)" : C.ink3,
						fontWeight: 600,
					}}
				>
					{label}%
				</span>
			</span>
		</>
	);
	const style: CSSProperties = {
		display: "flex",
		alignItems: "center",
		gap: 5,
		borderRadius: 999,
		padding: "0 8px 0 6px",
		minHeight: 30,
		fontSize: 12,
		fontWeight: 450,
		color: warn ? "var(--q-c-b45309)" : C.faint,
	};
	if (!onClick)
		return (
			<span role="img" aria-label={`This chat is ${said}% full`} style={style}>
				{inner}
			</span>
		);
	return (
		<button
			type="button"
			data-context-ring
			className="q-btn"
			onClick={onClick}
			aria-expanded={!!open}
			aria-label={`This chat is ${said}% full. Show what Quill has in mind`}
			title="See what Quill has in mind for this chat"
			style={{
				...style,
				border: 0,
				background: open ? C.wash : "none",
				cursor: "pointer",
				font: "inherit",
				fontSize: 12,
				fontWeight: 450,
			}}
		>
			{inner}
		</button>
	);
}

export function Disclaimer({ where }: { where?: string }) {
	return (
		<div
			className="q-disclaimer"
			style={{
				textAlign: "center",
				fontSize: 13,
				color: C.quiet,
				marginTop: 8,
			}}
		>
			<span className="q-hide-phone">
				{where ?? "Runs on your home server."}{" "}
			</span>
			Quill can make mistakes, so check important facts.
		</div>
	);
}

// ---------- role badge (palette from the Family accounts screen) ----------

const ROLE_BADGE = {
	admin: { bg: "var(--q-c-1a1a1a)", fg: "var(--q-c-ffffff)", label: "Admin" },
	parent: { bg: "var(--q-c-f1ecff)", fg: "var(--q-c-5b3fb5)", label: "Parent" },
	kid: { bg: "var(--q-c-e8f5f2)", fg: "var(--q-c-0b6656)", label: "Kid" },
} as const;

export function RoleBadge({
	role,
	size = 12,
}: {
	role: "admin" | "parent" | "kid";
	size?: number;
}) {
	const b = ROLE_BADGE[role];
	return (
		<span
			style={{
				fontSize: size,
				fontWeight: 600,
				borderRadius: 999,
				padding: size > 12 ? "4px 10px" : "3px 9px",
				background: b.bg,
				color: b.fg,
				whiteSpace: "nowrap",
			}}
		>
			{b.label}
		</span>
	);
}

export function Avatar({
	name,
	color,
	size = 34,
	square,
}: {
	name: string;
	color: string;
	size?: number;
	square?: boolean;
}) {
	return (
		<span
			style={{
				width: size,
				height: size,
				borderRadius: square ? 9 : "50%",
				background: color,
				color: "#fff", // theme: keep (white on a person's colour)
				display: "grid",
				placeItems: "center",
				fontWeight: 600,
				fontSize: Math.round(size * 0.42),
				flex: "none",
			}}
		>
			{initial(name)}
		</span>
	);
}
