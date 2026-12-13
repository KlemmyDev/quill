import { createFileRoute, redirect } from "@tanstack/react-router";
import { api } from "#/lib/api";

export const Route = createFileRoute("/signout")({
	// Links preload on hover or touch ("intent"). Signing out must only
	// happen when the link is actually followed, never on a preload, or
	// brushing past "Sign out" while scrolling would sign you out.
	preload: false,
	beforeLoad: async ({ context, preload }) => {
		if (preload) return;
		await api.logout().catch(() => {});
		context.queryClient.clear();
		throw redirect({ to: "/login" });
	},
});
