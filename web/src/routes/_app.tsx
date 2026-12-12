import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { Rail } from "#/components/shell";
import { requireReady, useMe } from "#/lib/session";

export const Route = createFileRoute("/_app")({
	beforeLoad: ({ context }) => requireReady(context.queryClient),
	component: AppShell,
});

function AppShell() {
	const me = useMe();
	const { pathname } = useLocation();
	return (
		<div
			style={{
				height: "100dvh",
				display: "flex",
				overflow: "hidden",
				background: "#fff",
				position: "relative",
			}}
		>
			<Rail
				active={pathname.startsWith("/settings") ? "settings" : "chats"}
				user={me}
				showCode={me.role !== "kid"}
			/>
			<div style={{ flex: 1, minWidth: 0, display: "flex" }}>
				<Outlet />
			</div>
		</div>
	);
}
