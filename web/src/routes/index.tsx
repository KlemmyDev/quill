import { createFileRoute, redirect } from "@tanstack/react-router";
import { routeFor } from "#/lib/session";

export const Route = createFileRoute("/")({
	beforeLoad: async ({ context }) => {
		const to = await routeFor(context.queryClient);
		throw redirect({ to: to ?? "/chat" });
	},
});
