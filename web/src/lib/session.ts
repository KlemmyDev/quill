import type { QueryClient } from "@tanstack/react-query";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { ApiError, api } from "./api";

export const meQuery = queryOptions({
	queryKey: ["me"],
	queryFn: async () => {
		try {
			return await api.me();
		} catch (e) {
			if (e instanceof ApiError && e.status === 401) return null;
			throw e;
		}
	},
	staleTime: 60_000,
});

export const setupQuery = queryOptions({
	queryKey: ["setup"],
	queryFn: api.setupStatus,
	staleTime: 60_000,
});

/** Decide where someone belongs before a page loads. */
export async function routeFor(
	qc: QueryClient,
): Promise<"/setup" | "/login" | "/welcome" | null> {
	const setup = await qc.ensureQueryData(setupQuery);
	if (setup.needs_admin) return "/setup";
	const me = await qc.ensureQueryData(meQuery);
	if (!me) return "/login";
	if (!me.setup_complete && me.user.role === "admin") return "/setup";
	if (me.user.must_change_password) return "/welcome";
	return null;
}

export async function requireReady(qc: QueryClient) {
	const to = await routeFor(qc);
	if (to) throw redirect({ to });
}

export function useMe() {
	const { data } = useSuspenseQuery(meQuery);
	if (!data) throw new Error("not signed in");
	return data.user;
}
