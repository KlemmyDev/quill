// Typed client for the Quill gateway. Every call sends the session cookie.

export type Role = "admin" | "parent" | "kid";
export type HomeworkStyle = "hints" | "guided" | "explain";

export interface User {
	id: string;
	username: string;
	display_name: string;
	role: Role;
	must_change_password: boolean;
	age: number | null;
	homework_style: HomeworkStyle | null;
	color: string;
	created_at: number;
	last_seen_at: number | null;
}

export interface Chat {
	id: string;
	title: string;
	pinned: boolean;
	created_at: number;
	updated_at: number;
}

export interface Message {
	id: string;
	role: "user" | "assistant" | "system";
	content: string;
	reasoning: string | null;
	status: "done" | "stopped" | "error";
	tokens: number | null;
	created_at: number;
	/** JSON list of {id, title} for the memory notes sent with this reply. */
	memories: string | null;
}

export interface MemoryNote {
	id: string;
	title: string;
	topic: string;
	keywords: string[];
	always: boolean;
	source: "learned" | "manual";
	updated: number;
	text: string;
}

export type NoteInput = Pick<MemoryNote, "title" | "text"> &
	Partial<Pick<MemoryNote, "topic" | "keywords" | "always">>;

export type UsedMemory = { id: string; title: string };

export function usedMemories(m: Message): UsedMemory[] {
	if (!m.memories) return [];
	try {
		return JSON.parse(m.memories) as UsedMemory[];
	} catch {
		return [];
	}
}

export interface SetupStatus {
	needs_admin: boolean;
	complete: boolean;
	default_model_url: string;
}

export interface ServerInfo {
	reachable: boolean;
	models: string[];
	ctx_per_slot: number | null;
	total_slots: number | null;
	tools_ready: boolean | null;
	error: string | null;
}

export interface ModelSettings {
	base_url: string;
	model: string;
	parallel: number;
	ctx_size: number | null;
}

export interface Status {
	model_ok: boolean;
	slots_total: number;
	slots_busy: number;
	waiting: number;
	detail?: { base_url: string; model: string; server: ServerInfo };
}

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
	) {
		super(message);
	}
}

async function request<T>(
	method: string,
	path: string,
	body?: unknown,
): Promise<T> {
	let res: Response;
	try {
		res = await fetch(`/api${path}`, {
			method,
			credentials: "same-origin",
			headers:
				body === undefined ? undefined : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	} catch {
		throw new ApiError(
			0,
			"offline",
			"Can't reach Quill. Check you're on the home Wi-Fi.",
		);
	}
	if (!res.ok) throw await toError(res);
	return (await res.json()) as T;
}

async function toError(res: Response): Promise<ApiError> {
	try {
		const j = await res.json();
		return new ApiError(
			res.status,
			j.error?.code ?? "error",
			j.error?.message ?? "Something went wrong.",
		);
	} catch {
		return new ApiError(res.status, "error", "Something went wrong.");
	}
}

export const api = {
	setupStatus: () => request<SetupStatus>("GET", "/setup/status"),
	createAdmin: (b: {
		display_name: string;
		username: string;
		password: string;
		remember: boolean;
	}) => request<User>("POST", "/setup/admin", b),
	completeSetup: () => request<{ ok: true }>("POST", "/setup/complete"),

	me: () => request<{ user: User; setup_complete: boolean }>("GET", "/auth/me"),
	login: (b: { username: string; password: string; remember: boolean }) =>
		request<User>("POST", "/auth/login", b),
	logout: () => request<{ ok: true }>("POST", "/auth/logout"),
	changePassword: (b: { current?: string; new: string }) =>
		request<User>("POST", "/auth/password", b),

	about: () => request<{ about: string }>("GET", "/auth/about"),
	saveAbout: (about: string) =>
		request<{ about: string }>("PUT", "/auth/about", { about }),

	memory: () =>
		request<{ notes: MemoryNote[]; auto: boolean; topics: string[] }>(
			"GET",
			"/memory",
		),
	addNote: (b: NoteInput) => request<MemoryNote>("POST", "/memory", b),
	updateNote: (id: string, b: NoteInput) =>
		request<MemoryNote>("PUT", `/memory/${id}`, b),
	deleteNote: (id: string) => request<{ ok: true }>("DELETE", `/memory/${id}`),
	setMemoryAuto: (auto: boolean) =>
		request<{ auto: boolean }>("PUT", "/memory/auto", { auto }),
	previewMemory: (text: string) =>
		request<{ ids: string[] }>("POST", "/memory/preview", { text }),

	users: () => request<User[]>("GET", "/users"),
	createUser: (b: {
		display_name: string;
		username: string;
		role: Role;
		age?: number | null;
		homework_style?: HomeworkStyle | null;
	}) => request<{ user: User; temp_password: string }>("POST", "/users", b),
	updateUser: (
		id: string,
		b: Partial<
			Pick<User, "display_name" | "role" | "age" | "homework_style" | "color">
		>,
	) => request<User>("PATCH", `/users/${id}`, b),
	resetPassword: (id: string) =>
		request<{ user: User; temp_password: string }>(
			"POST",
			`/users/${id}/reset-password`,
		),

	status: () => request<Status>("GET", "/status"),
	modelSettings: () => request<ModelSettings>("GET", "/admin/model"),
	saveModelSettings: (b: ModelSettings) =>
		request<ModelSettings>("PUT", "/admin/model", b),
	testModel: (base_url: string) =>
		request<ServerInfo>("POST", "/admin/model/test", { base_url }),

	chats: (q?: string) =>
		request<Chat[]>("GET", `/chats${q ? `?q=${encodeURIComponent(q)}` : ""}`),
	createChat: () => request<Chat>("POST", "/chats"),
	chat: (id: string) =>
		request<{ chat: Chat; messages: Message[] }>("GET", `/chats/${id}`),
	updateChat: (id: string, b: { title?: string; pinned?: boolean }) =>
		request<Chat>("PATCH", `/chats/${id}`, b),
	deleteChat: (id: string) => request<{ ok: true }>("DELETE", `/chats/${id}`),
};

// ---------- streaming replies ----------

export type StreamEvent =
	| { type: "user_message"; message: Message }
	| { type: "title"; title: string }
	| { type: "queued"; place: number }
	| { type: "start" }
	| { type: "memories"; memories: UsedMemory[] }
	| { type: "reasoning"; text: string }
	| { type: "delta"; text: string }
	| {
			type: "done";
			message: Message;
			context: { used: number; size: number | null } | null;
	  }
	| { type: "error"; message: string };

/**
 * POST and read the server-sent events. Aborting `signal` closes the
 * connection, which tells the server to stop and keep what was written.
 */
export async function streamReply(
	path: string,
	body: unknown,
	onEvent: (e: StreamEvent) => void,
	signal: AbortSignal,
): Promise<void> {
	let res: Response;
	try {
		res = await fetch(`/api${path}`, {
			method: "POST",
			credentials: "same-origin",
			headers: {
				"content-type": "application/json",
				accept: "text/event-stream",
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal,
		});
	} catch {
		if (signal.aborted) return;
		throw new ApiError(
			0,
			"offline",
			"Can't reach Quill. Check you're on the home Wi-Fi.",
		);
	}
	if (!res.ok || !res.body) throw await toError(res);

	const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
	let buf = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			buf += value;
			let idx: number;
			// biome-ignore lint/suspicious/noAssignInExpressions: standard SSE frame loop
			while ((idx = buf.indexOf("\n\n")) !== -1) {
				const frame = buf.slice(0, idx);
				buf = buf.slice(idx + 2);
				const parsed = parseFrame(frame);
				if (parsed) onEvent(parsed);
			}
		}
	} catch (e) {
		if (!signal.aborted) throw e;
	}
}

function parseFrame(frame: string): StreamEvent | null {
	let event = "message";
	const data: string[] = [];
	for (const line of frame.split("\n")) {
		if (line.startsWith("event:")) event = line.slice(6).trim();
		else if (line.startsWith("data:"))
			data.push(line.slice(5).replace(/^ /, ""));
	}
	if (data.length === 0) return null;
	try {
		const payload = JSON.parse(data.join("\n"));
		return { type: event, ...payload } as StreamEvent;
	} catch {
		return null;
	}
}
