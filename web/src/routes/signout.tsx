import { createFileRoute, redirect } from "@tanstack/react-router";
import { api } from "#/lib/api";

export const Route = createFileRoute("/signout")({
	beforeLoad: async ({ context }) => {
		await api.logout().catch(() => {});
		context.queryClient.clear();
		throw redirect({ to: "/login" });
	},
});
