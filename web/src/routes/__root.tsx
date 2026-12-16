import "#/lib/quick";
import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	HeadContent,
	Scripts,
} from "@tanstack/react-router";
import { Mark } from "#/components/shell";
import { THEME_SCRIPT } from "#/lib/theme";
import appCss from "../styles.css?url";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
	{
		head: () => ({
			meta: [
				{ charSet: "utf-8" },
				{
					name: "viewport",
					content:
						"width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
				},
				{ title: "Quill" },
				{ name: "theme-color", content: "#ffffff" }, // theme: keep
				{ name: "apple-mobile-web-app-capable", content: "yes" },
				{ name: "mobile-web-app-capable", content: "yes" },
				{ name: "apple-mobile-web-app-title", content: "Quill" },
				// No apple-mobile-web-app-status-bar-style: since iOS 26.1 the Home
				// Screen app's status bar then takes the page's own colour, light or
				// dark. ("black-translucent" no longer runs the page under it and
				// forces a white clock; "default" is always white.)
			],
			links: [
				{ rel: "stylesheet", href: appCss },
				{ rel: "manifest", href: "/manifest.webmanifest" },
				{ rel: "icon", href: "/icon.svg", type: "image/svg+xml" },
				{ rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
			],
		}),
		shellComponent: RootDocument,
		pendingComponent: () => <Splash />,
	},
);

function RootDocument({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en" suppressHydrationWarning>
			<head>
				<HeadContent />
				{/* Pick light or dark before anything draws (after the meta tags,
				    so it can colour the status bar too). */}
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed inline script, no user input
					dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }}
				/>
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	);
}

export function Splash() {
	return (
		<div style={{ minHeight: "100dvh", display: "grid", placeItems: "center" }}>
			<span style={{ animation: "qdot 1.2s infinite ease-in-out" }}>
				<Mark size={40} />
			</span>
		</div>
	);
}
