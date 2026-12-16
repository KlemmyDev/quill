import { request } from "./api";

export type TaskStatus =
	| "queued"
	| "planning"
	| "plan_ready"
	| "working"
	| "needs_you"
	| "stuck"
	| "ready"
	| "applied"
	| "discarded"
	| "failed"
	| "stopped";

export interface Project {
	id: string;
	name: string;
	description: string;
	branch: string;
	/** A linked folder on this computer (desktop app), or null. */
	folder?: string | null;
	created_at: number;
	updated_at: number;
	open?: number;
	needs_you?: number;
}

export interface Task {
	id: string;
	project_id: string;
	title: string;
	prompt: string;
	plan_first: boolean;
	status: TaskStatus;
	plan: string | null;
	summary: string | null;
	question: string | null;
	base_commit: string | null;
	applied_commit: string | null;
	undone: boolean;
	files: number;
	adds: number;
	dels: number;
	steps: number;
	prompt_tokens: number | null;
	error: string | null;
	created_at: number;
	updated_at: number;
	project_name?: string;
}

export interface CodeEvent {
	id: number;
	kind:
		| "say"
		| "tool"
		| "approval"
		| "plan"
		| "note"
		| "error"
		| "ask"
		| "reply"
		| "warn"
		| "done";
	// biome-ignore lint/suspicious/noExplicitAny: event payloads vary by kind
	data: any;
	at: number;
}

export interface FileDiff {
	path: string;
	adds: number;
	dels: number;
	patch: string;
}

export interface TaskDetail {
	task: Task;
	project: { id: string; name: string; branch: string };
	events: CodeEvent[];
	diff: FileDiff[];
	pending: {
		name: string;
		args: { command?: string };
		/** Set when the waiting step is a connector tool, not a command. */
		connector?: {
			connector: string;
			kind: import("./connectors").Kind;
			tool: string;
			description: string;
			group: "look" | "change" | "danger";
			summary: string;
			can_always: boolean;
		};
	} | null;
	context_size: number | null;
}

export interface ProjectDetail {
	project: Project;
	allow: string[];
	deny: string[];
	hidden: string[];
	connectors: string[];
	notes: string;
	files: string[];
	head: string;
	tasks: Task[];
	folder: string;
}

export const codeApi = {
	projects: () =>
		request<{ projects: Project[]; working: number; at_once: number }>(
			"GET",
			"/code/projects",
		),
	createProject: (b: {
		name: string;
		description: string;
		start: string;
		git_url?: string;
		folder?: string;
	}) => request<{ id: string }>("POST", "/code/projects", b),
	project: (id: string) =>
		request<ProjectDetail>("GET", `/code/projects/${id}`),
	editProject: (
		id: string,
		b: Partial<{
			name: string;
			description: string;
			notes: string;
			allow: string[];
			deny: string[];
			hidden: string[];
			connectors: string[];
		}>,
	) => request<{ ok: true }>("PATCH", `/code/projects/${id}`, b),
	deleteProject: (id: string) =>
		request<{ ok: true }>("DELETE", `/code/projects/${id}`),
	tasks: () =>
		request<{ tasks: Task[]; working: number; at_once: number }>(
			"GET",
			"/code/tasks",
		),
	createTask: (projectId: string, b: { prompt: string; plan_first: boolean }) =>
		request<{ id: string }>("POST", `/code/projects/${projectId}/tasks`, b),
	task: (id: string) => request<TaskDetail>("GET", `/code/tasks/${id}`),
	approve: (id: string, allow: boolean, always = false) =>
		request<{ ok: true }>("POST", `/code/tasks/${id}/approve`, {
			allow,
			always,
		}),
	reply: (id: string, text: string) =>
		request<{ ok: true }>("POST", `/code/tasks/${id}/reply`, { text }),
	start: (id: string) =>
		request<{ ok: true }>("POST", `/code/tasks/${id}/start`),
	carryOn: (id: string) =>
		request<{ ok: true }>("POST", `/code/tasks/${id}/continue`),
	stop: (id: string) => request<{ ok: true }>("POST", `/code/tasks/${id}/stop`),
	apply: (id: string, message?: string) =>
		request<{ ok: true; commit: string | null }>(
			"POST",
			`/code/tasks/${id}/apply`,
			{ message },
		),
	discard: (id: string) =>
		request<{ ok: true }>("POST", `/code/tasks/${id}/discard`),
	undo: (id: string) => request<{ ok: true }>("POST", `/code/tasks/${id}/undo`),
};

export const ACTIVE: TaskStatus[] = ["queued", "planning", "working"];
export const WAITING: TaskStatus[] = [
	"needs_you",
	"stuck",
	"plan_ready",
	"ready",
];
export const OPEN: TaskStatus[] = [...ACTIVE, ...WAITING, "stopped", "failed"];

/** How each state reads, and its colour. */
export const STATUS: Record<
	TaskStatus,
	{ label: string; bg: string; fg: string }
> = {
	queued: {
		label: "Waiting its turn",
		bg: "var(--q-c-f0f0ec)",
		fg: "var(--q-c-4a4a45)",
	},
	planning: {
		label: "Planning",
		bg: "var(--q-c-eaf1fd)",
		fg: "var(--q-c-2457b3)",
	},
	plan_ready: {
		label: "Plan ready",
		bg: "var(--q-c-f1ebfd)",
		fg: "var(--q-c-6b3fc4)",
	},
	working: {
		label: "Working",
		bg: "var(--q-c-eaf1fd)",
		fg: "var(--q-c-2457b3)",
	},
	needs_you: {
		label: "Needs you",
		bg: "var(--q-c-fdf0e3)",
		fg: "var(--q-c-a8530f)",
	},
	stuck: { label: "Stuck", bg: "var(--q-c-fdecec)", fg: "var(--q-c-b42318)" },
	ready: {
		label: "Ready to review",
		bg: "var(--q-c-e8f5ee)",
		fg: "var(--q-c-1c7a45)",
	},
	applied: {
		label: "Applied",
		bg: "var(--q-c-f0f0ec)",
		fg: "var(--q-c-4a4a45)",
	},
	discarded: {
		label: "Discarded",
		bg: "var(--q-c-f0f0ec)",
		fg: "var(--q-c-6b6b66)",
	},
	failed: {
		label: "Didn't finish",
		bg: "var(--q-c-fdecec)",
		fg: "var(--q-c-b42318)",
	},
	stopped: {
		label: "Stopped",
		bg: "var(--q-c-f0f0ec)",
		fg: "var(--q-c-4a4a45)",
	},
};

/** One line under a task's title saying where it is. */
export function taskLine(t: Task): string {
	switch (t.status) {
		case "needs_you":
			return "Wants to run a command";
		case "stuck":
			return t.question ?? "Has a question";
		case "plan_ready":
			return "Plan ready for you to check";
		case "ready":
			return t.files
				? `${t.files} file${t.files === 1 ? "" : "s"} · +${t.adds} −${t.dels}`
				: "No files changed";
		case "working":
		case "planning":
			return t.steps ? `Step ${t.steps}` : "Starting";
		case "failed":
			return t.error ?? "Something went wrong";
		case "stopped":
			return t.error ?? "Stopped part-way";
		case "applied":
			return t.undone
				? "Applied, then undone"
				: `${t.files} file${t.files === 1 ? "" : "s"} changed`;
		default:
			return "";
	}
}
