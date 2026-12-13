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
				{ name: "theme-color", content: "#17181d" },
				{ name: "apple-mobile-web-app-capable", content: "yes" },
				{ name: "mobile-web-app-capable", content: "yes" },
				{ name: "apple-mobile-web-app-title", content: "Quill" },
				{
					name: "apple-mobile-web-app-status-bar-style",
					content: "black-translucent",
				},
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
				{/* Pick light or dark before anything draws. */}
				<script
					// biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed inline script, no user input
					dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }}
				/>
				<HeadContent />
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
