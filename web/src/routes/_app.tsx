import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { InstallTip } from "#/components/InstallTip";
import { Resting } from "#/components/Resting";
import { PhoneTabs, Rail } from "#/components/shell";
import { api } from "#/lib/api";
import { useSettleOnNavigate } from "#/lib/motion";
import { usePushPresence } from "#/lib/push";
import { isQuick } from "#/lib/quick";
import { requireReady, useMe } from "#/lib/session";
import { useKeyboardHeight } from "#/lib/viewport";
import { isEarlyReader } from "#/lib/voice";

export const Route = createFileRoute("/_app")({
	beforeLoad: ({ context }) => requireReady(context.queryClient),
	component: AppShell,
});

function AppShell() {
	const me = useMe();
	const { pathname } = useLocation();
	const kid = me.role === "kid";
	useKeyboardHeight();
	usePushPresence();
	useSettleOnNavigate(pathname);
	const { data: time } = useQuery({
		queryKey: ["myTime"],
		queryFn: api.myTime,
		enabled: kid,
		// Check often while waiting for an answer, otherwise once a minute.
		refetchInterval: (q) => (q.state.data?.asked_at ? 15_000 : 60_000),
	});
	const place = pathname.startsWith("/settings")
		? "settings"
		: pathname.startsWith("/artifacts") || pathname.startsWith("/shelf")
			? "artifacts"
			: pathname.startsWith("/build") || pathname.startsWith("/code")
				? "build"
				: "chats";
	const quick = isQuick();
	if (kid && time && !time.open)
		return <Resting name={me.display_name} time={time} />;
	return (
		<div
			className={kid ? "q-shell q-kid" : "q-shell"}
			data-early={kid && isEarlyReader(me) ? "" : undefined}
			style={{
				...(kid ? ({ "--kid": me.color } as React.CSSProperties) : {}),
				height: "var(--q-app-h, 100dvh)",
				display: "flex",
				overflow: "hidden",
				background: "var(--q-c-ffffff)",
				position: "relative",
			}}
		>
			{!quick && <Rail active={place} user={me} grownUp={!kid} />}
			<div
				className="q-main"
				style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex" }}
			>
				<Outlet />
			</div>
			{!quick && <PhoneTabs active={place} grownUp={!kid} />}
			{!quick && <InstallTip />}
			{/* Phones: a solid strip behind the status bar. Without something solid
			    at the top edge, iOS 26 paints a blurred white haze there. */}
			<div className="q-status-strip" aria-hidden="true" />
		</div>
	);
}
