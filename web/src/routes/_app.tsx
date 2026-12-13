import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { InstallTip } from "#/components/InstallTip";
import { Resting } from "#/components/Resting";
import { Rail } from "#/components/shell";
import { api } from "#/lib/api";
import { requireReady, useMe } from "#/lib/session";

export const Route = createFileRoute("/_app")({
	beforeLoad: ({ context }) => requireReady(context.queryClient),
	component: AppShell,
});

function AppShell() {
	const me = useMe();
	const { pathname } = useLocation();
	const kid = me.role === "kid";
	const { data: time } = useQuery({
		queryKey: ["myTime"],
		queryFn: api.myTime,
		enabled: kid,
		// Check often while waiting for an answer, otherwise once a minute.
		refetchInterval: (q) => (q.state.data?.asked_at ? 15_000 : 60_000),
	});
	if (kid && time && !time.open)
		return <Resting name={me.display_name} time={time} />;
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
				active={
					pathname.startsWith("/settings")
						? "settings"
						: pathname.startsWith("/artifacts") || pathname.startsWith("/shelf")
							? "artifacts"
							: pathname.startsWith("/code")
								? "code"
								: "chats"
				}
				user={me}
				showCode={me.role !== "kid"}
			/>
			<div style={{ flex: 1, minWidth: 0, display: "flex" }}>
				<Outlet />
			</div>
			<InstallTip />
		</div>
	);
}
