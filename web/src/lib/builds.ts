import { request } from "./api";

export interface BuildCard {
	id: string;
	name: string;
	/** A website, or an app in a GitHub repository. */
	kind: "site" | "app";
	repo: string | null;
	share_state: "pending" | "shared" | null;
	updated_at: number;
	/** The address of the site's preview. */
	page: string;
}

export interface FamilyBuild {
	id: string;
	name: string;
	owner: string;
	color: string;
	page: string;
}

export interface BuildList {
	mine: BuildCard[];
	family: FamilyBuild[];
	/** Kids' sites waiting for a grown-up's yes. */
	requests: FamilyBuild[];
	can_build: boolean;
	admin: boolean;
	apps_ready: boolean;
	/** Projects from the older Code screen. */
	older: number;
}

export interface Build extends BuildCard {
	chat_id: string;
	can_undo?: boolean;
	empty?: boolean;
	saved_at: number | null;
	save_error: string | null;
	repo_url: string | null;
	review?: {
		number: number;
		url: string;
		state: "open" | "merged" | "closed";
	} | null;
}

export interface BuildChanges {
	can_undo: boolean;
	files: { path: string; adds: number; dels: number; patch: string }[];
}

export interface Repo {
	name: string;
	private: boolean;
	branch: string;
}

export interface GithubStatus {
	accounts: {
		id: number;
		owner: string;
		org: boolean;
		installed: boolean;
		install_url: string;
	}[];
	worker: { set: boolean; online: boolean };
	repo: string;
}

const ok = { ok: true };
type Ok = typeof ok;

export const buildsApi = {
	list: () => request<BuildList>("GET", "/builds"),
	get: (id: string) => request<Build>("GET", `/builds/${id}`),
	create: (b: { name?: string; repo?: string }) =>
		request<{ id: string; chat_id: string }>("POST", "/builds", b),
	rename: (id: string, name: string) =>
		request<Ok>("PATCH", `/builds/${id}`, { name }),
	remove: (id: string) => request<Ok>("DELETE", `/builds/${id}`),
	undo: (id: string) => request<Ok>("POST", `/builds/${id}/undo`),
	share: (id: string) =>
		request<{ state: "pending" | "shared" }>("POST", `/builds/${id}/share`),
	unshare: (id: string) => request<Ok>("DELETE", `/builds/${id}/share`),
	approve: (id: string) => request<Ok>("POST", `/builds/${id}/share/approve`),
	changes: (id: string) =>
		request<BuildChanges>("GET", `/builds/${id}/changes`),
	review: (id: string, title: string) =>
		request<{ number: number }>("POST", `/builds/${id}/review`, { title }),
	again: (id: string) => request<Ok>("POST", `/builds/${id}/again`),
};

export const githubApi = {
	status: () => request<GithubStatus>("GET", "/github"),
	connect: (org: string) =>
		request<{ url: string; manifest: string }>("POST", "/github/connect", {
			org,
			origin: window.location.origin,
		}),
	disconnect: (id: number) => request<Ok>("DELETE", `/github/accounts/${id}`),
	repos: () => request<{ repos: Repo[] }>("GET", "/github/repos"),
	workerSetup: () => request<{ key: string }>("POST", "/worker"),
	workerRemove: () => request<Ok>("DELETE", "/worker"),
};
