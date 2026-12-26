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
	/** Kids: "reads", "early", or null to decide from age. */
	reading?: "reads" | "early" | null;
}

/** A slash command for folder chats (built-in, or a folder's own). */
export interface FolderCommand {
	name: string;
	description: string;
	prompt: string;
	from: string;
}

/** What's changed in one of a chat's folders since its last commit. */
export interface FolderChanges {
	folder: string;
	name: string;
	git: boolean;
	branch: string | null;
	files: {
		path: string;
		status: "modified" | "added" | "deleted" | "renamed" | "untracked";
		added: number;
		removed: number;
		diff: string;
	}[];
}

export interface Chat {
	id: string;
	title: string;
	pinned: boolean;
	created_at: number;
	updated_at: number;
	/** JSON list of connector ids switched on in this chat. */
	tools?: string;
	/** Started from a MeshCore radio. */
	via_mesh?: boolean;
	/** Another API's model this chat uses; null = the home server. */
	model_ref?: string | null;
	/** JSON list of folders on this computer the chat works in (desktop app). */
	folders?: string;
	/** What asks first in a folder chat: ask, edits or all. */
	folder_mode?: string;
	/** The website or app this chat builds. */
	build_id?: string | null;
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
	/** JSON list of memory notes Quill saved after this reply. */
	learned?: string | null;
	/** JSON list of files sent with this message (or, on a "system" summary,
	 * {from, title} of the chat it carried on from). */
	attachments: string | null;
	/** JSON list of connector steps behind this reply. */
	steps?: string | null;
	/** For a reply sent over a MeshCore radio: JSON {"parts", "sent"}. */
	mesh_sent?: string | null;
}

export interface Attachment {
	id: string;
	name: string;
	mime: string;
	size: number;
	pages: number | null;
	/** Pictures only: size in pixels after Quill scaled it. */
	width?: number;
	height?: number;
}

export function isPicture(a: { mime: string }): boolean {
	return a.mime.startsWith("image/");
}

export function attachmentsOf(m: Message): Attachment[] {
	if (!m.attachments || m.role === "system") return [];
	try {
		return JSON.parse(m.attachments) as Attachment[];
	} catch {
		return [];
	}
}

/** For a "carried on from" summary: the chat it came from. */
export function carriedFrom(
	m: Message,
): { from: string; title: string } | null {
	if (m.role !== "system" || !m.attachments) return null;
	try {
		const v = JSON.parse(m.attachments);
		return v?.kind === "compaction" ? null : v;
	} catch {
		return null;
	}
}

/** A running summary Quill wrote to keep a long chat going. */
export function compactionOf(
	m: Message,
): { through: string; count: number } | null {
	if (m.role !== "system" || !m.attachments) return null;
	try {
		const v = JSON.parse(m.attachments);
		return v?.kind === "compaction" ? v : null;
	} catch {
		return null;
	}
}

export interface TimeWindow {
	from: string;
	until: string;
	minutes: number;
}

export interface Limits {
	on: boolean;
	school: TimeWindow;
	weekend: TimeWindow;
}

export interface TimeStatus {
	open: boolean;
	back: string | null;
	minutes_left: number | null;
	minutes_used: number;
}

export interface TimeRequest {
	user_id: string;
	display_name: string;
	asked_at: number;
}

export function browserTimeZone(): string | undefined {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone;
	} catch {
		return undefined;
	}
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

export type UsedMemory = { id: string; title: string; topic?: string };

export function learnedMemories(
	m: Message,
): (UsedMemory & { new?: boolean })[] {
	if (!m.learned) return [];
	try {
		return JSON.parse(m.learned);
	} catch {
		return [];
	}
}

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
	/** Running as the desktop app on someone's own computer. */
	desktop: boolean;
}

export interface ServerInfo {
	reachable: boolean;
	models: string[];
	ctx_per_slot: number | null;
	total_slots: number | null;
	tools_ready: boolean | null;
	/** The server refused Quill with 401: missing or wrong API key. */
	needs_key: boolean;
	error: string | null;
}

export interface ServerFlags {
	flash_attn: boolean;
	kv_q8: boolean;
	all_gpu: boolean;
}

export type ReplyStyle = "precise" | "balanced" | "creative";
export type Thinking = "off" | "auto" | "on";

export interface ModelSettings {
	base_url: string;
	model: string;
	parallel: number;
	ctx_size: number | null;
	/** Whether a key is saved. The key itself never comes back. */
	has_api_key: boolean;
	helper_model: string;
	reply_style: ReplyStyle;
	thinking: Thinking;
	gpu_gb: number | null;
	flags: ServerFlags;
}

/** Send only what changes; the rest is kept. */
export interface SaveModelSettings {
	base_url?: string;
	model?: string;
	parallel?: number;
	ctx_size?: number | null;
	helper_model?: string;
	reply_style?: ReplyStyle;
	thinking?: Thinking;
	gpu_gb?: number | null;
	flags?: ServerFlags;
	/** Left out: keep the saved key. "": remove it. Otherwise the new key. */
	api_key?: string;
}

export interface Version {
	commit: string;
	title: string;
	date: number | null;
	describe: string | null;
}

export interface Change {
	sha: string;
	title: string;
	body: string;
	date: number | null;
	author: string;
}

export interface UpdateCheck {
	channel: "main" | "stable";
	checked_at: number;
	latest: Version | null;
	tag: string | null;
	ahead: number;
	move: "update" | "none" | "older" | "diverged" | "";
	changes: Change[];
	error: string | null;
}

export type InstallState =
	| "idle"
	| "requested"
	| "running"
	| "done"
	| "failed"
	| "expired";

export interface UpdateStatus {
	repo: string;
	current: Version | null;
	previous: Version | null;
	channel: "main" | "stable";
	check: UpdateCheck | null;
	auto_check: boolean;
	install: {
		ready: boolean;
		why: string | null;
		state: InstallState;
		action: "update" | "rollback" | null;
		requested_at: number | null;
		started_at: number | null;
		finished_at: number | null;
		from: string | null;
		to: string | null;
		stage: "fetch" | "tools" | "build" | "backup" | "restart" | "done" | null;
		log: string[];
		error: string | null;
	};
	history: {
		action: "update" | "rollback";
		ok: boolean;
		from: string;
		to: string;
		to_title: string;
		started_at: number | null;
		finished_at: number | null;
		by: string;
		error: string | null;
	}[];
}

export interface Status {
	model_ok: boolean;
	slots_total: number;
	slots_busy: number;
	waiting: number;
	detail?: {
		base_url: string;
		model: string;
		server: ServerInfo;
		/** What the model actually did with tools on the last code task. */
		tools_seen?: { how: "native" | "text" | "unsupported"; at: number } | null;
	};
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

export async function request<T>(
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
	completeSetup: () =>
		request<{ ok: true }>("POST", "/setup/complete", {
			time_zone: browserTimeZone(),
		}),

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
		> & { reading?: "reads" | "early" | "auto" },
	) => request<User>("PATCH", `/users/${id}`, b),
	resetPassword: (id: string) =>
		request<{ user: User; temp_password: string }>(
			"POST",
			`/users/${id}/reset-password`,
		),

	status: () => request<Status>("GET", "/status"),
	modelSettings: () => request<ModelSettings>("GET", "/admin/model"),
	updates: (channel?: string) =>
		request<UpdateStatus>(
			"GET",
			`/admin/updates${channel ? `?channel=${channel}` : ""}`,
		),
	checkUpdates: (channel: string) =>
		request<UpdateStatus>("POST", `/admin/updates/check?channel=${channel}`),
	installUpdate: (channel: string) =>
		request<UpdateStatus>("POST", "/admin/updates/install", { channel }),
	rollbackUpdate: () =>
		request<UpdateStatus>("POST", "/admin/updates/rollback"),
	saveUpdatePrefs: (auto_check: boolean) =>
		request<UpdateStatus>("PUT", "/admin/updates", { auto_check }),
	saveModelSettings: (b: SaveModelSettings) =>
		request<ModelSettings>("PUT", "/admin/model", b),
	/** Leave `api_key` out to test with the saved key. */
	testModel: (base_url: string, api_key?: string) =>
		request<ServerInfo>("POST", "/admin/model/test", { base_url, api_key }),

	chats: (q?: string) =>
		request<Chat[]>("GET", `/chats${q ? `?q=${encodeURIComponent(q)}` : ""}`),
	createChat: () => request<Chat>("POST", "/chats"),
	chat: (id: string) =>
		request<{ chat: Chat; messages: Message[]; context_size: number | null }>(
			"GET",
			`/chats/${id}`,
		),
	updateChat: (
		id: string,
		b: {
			title?: string;
			pinned?: boolean;
			tools?: string[];
			model?: string;
			folders?: string[];
			folder_mode?: string;
		},
	) => request<Chat>("PATCH", `/chats/${id}`, b),
	/** Whether folders on this computer work here now (desktop app). */
	helper: () => request<{ ready: boolean; local: boolean }>("GET", "/helper"),
	folderCommands: (folders: string[]) =>
		request<{ commands: FolderCommand[] }>("POST", "/folder-commands", {
			folders,
		}),
	chatChanges: (id: string) =>
		request<{ folders: FolderChanges[] }>("GET", `/chats/${id}/changes`),
	commitFolder: (id: string, folder: string, message: string) =>
		request<{ commit: string }>("POST", `/chats/${id}/commit`, {
			folder,
			message,
		}),
	undoFile: (id: string, folder: string, path: string) =>
		request<{ ok: true }>("POST", `/chats/${id}/undo-file`, { folder, path }),
	deleteChat: (id: string) => request<{ ok: true }>("DELETE", `/chats/${id}`),
	summarizeChat: (id: string) =>
		request<Chat>("POST", `/chats/${id}/summarize`),
	chatContext: (id: string) =>
		request<ContextView>("GET", `/chats/${id}/context`),

	limits: (userId: string) =>
		request<{ limits: Limits; status: TimeStatus; time_zone: string }>(
			"GET",
			`/users/${userId}/limits`,
		),
	saveLimits: (userId: string, limits: Limits) =>
		request<{ limits: Limits; status: TimeStatus; time_zone: string }>(
			"PUT",
			`/users/${userId}/limits`,
			{ limits, time_zone: browserTimeZone() },
		),
	giveTime: (userId: string, minutes: number) =>
		request<{ ok: true }>("POST", `/users/${userId}/extra-time`, { minutes }),
	dismissTimeRequest: (userId: string) =>
		request<{ ok: true }>("DELETE", `/users/${userId}/time-request`),
	myTime: () =>
		request<TimeStatus & { asked_at: number | null }>("GET", "/limits/me"),
	askForTime: () => request<{ ok: true }>("POST", "/limits/ask"),
	timeRequests: () => request<TimeRequest[]>("GET", "/limits/requests"),

	/** Upload one file; Quill reads it straight away. Photos are made
	 * smaller first, which also turns iPhone HEIC photos into JPEG. */
	upload: async (
		original: File,
		signal?: AbortSignal,
		/** The chat's model ("" or undefined = home server), so a picture is
		 * turned away early if that model can't see. */
		model?: string,
	): Promise<Attachment> => {
		const file = await shrinkPhoto(original);
		const forModel = model ? `&model=${encodeURIComponent(model)}` : "";
		let res: Response;
		try {
			res = await fetch(
				`/api/files?name=${encodeURIComponent(file.name)}${forModel}`,
				{
					method: "POST",
					credentials: "same-origin",
					headers: { "content-type": "application/octet-stream" },
					body: file,
					signal,
				},
			);
		} catch {
			throw new ApiError(
				0,
				"offline",
				"Can't reach Quill. Check you're on the home Wi-Fi.",
			);
		}
		if (!res.ok) throw await toError(res);
		return (await res.json()) as Attachment;
	},
};

/** Longest side Quill keeps; the server scales to this too. */
const PHOTO_SIDE = 1280;

/**
 * Camera photos (JPEG, HEIC) are drawn onto a canvas at most PHOTO_SIDE
 * wide and saved as JPEG, so a 4 MB photo uploads as about 300 KB, even on
 * a slow connection. PNG, GIF and WebP go as they are, as they may have
 * see-through parts. Anything the browser can't draw goes as it is too.
 */
async function shrinkPhoto(file: File): Promise<File> {
	const type = file.type.toLowerCase();
	const name = file.name.toLowerCase();
	const photo =
		type === "image/jpeg" ||
		type === "image/heic" ||
		type === "image/heif" ||
		/\.(jpe?g|heic|heif)$/.test(name);
	if (!photo || typeof document === "undefined") return file;
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.src = url;
		await img.decode();
		const w = img.naturalWidth;
		const h = img.naturalHeight;
		if (!w || !h) return file;
		const scale = Math.min(1, PHOTO_SIDE / Math.max(w, h));
		if (scale === 1 && type === "image/jpeg") return file;
		const canvas = document.createElement("canvas");
		canvas.width = Math.round(w * scale);
		canvas.height = Math.round(h * scale);
		const ctx = canvas.getContext("2d");
		if (!ctx) return file;
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise<Blob | null>((ok) =>
			canvas.toBlob(ok, "image/jpeg", 0.88),
		);
		if (!blob) return file;
		const base = file.name.replace(/\.[^.]+$/, "") || "photo";
		return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
	} catch {
		return file;
	} finally {
		URL.revokeObjectURL(url);
	}
}

export function fileSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function fileKind(a: Attachment): string {
	if (isPicture(a)) return "Picture";
	if (a.mime === "application/pdf") return "PDF";
	if (a.mime.includes("wordprocessingml")) return "Word";
	if (a.mime === "text/csv") return "CSV";
	return "Text";
}

// ---------- streaming replies ----------

export type StreamEvent =
	| { type: "user_message"; message: Message }
	| { type: "title"; title: string }
	| { type: "queued"; place: number }
	| { type: "waking" }
	| {
			type: "start";
			prompt?: number;
			size?: number | null;
			/** Multiply rough counts by this to match the model's, once it has counted. */
			scale?: number | null;
	  }
	| { type: "memories"; memories: UsedMemory[] }
	| { type: "skills"; skills: string[] }
	| { type: "reasoning"; text: string }
	| { type: "delta"; text: string }
	| ({ type: "step" } & import("./connectors").ToolStep)
	| ({ type: "approval" } & import("./connectors").ApprovalAsk)
	| { type: "approved"; id: string; allow: boolean | null }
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

/** One piece of what the model is given for a chat's next reply. */
export type ContextPart = {
	kind: "instructions" | "about" | "summary" | "note" | "file" | "message";
	/** The message id (for messages and their files) or note id. */
	id?: string;
	label: string;
	role?: "user" | "assistant";
	tokens: number;
	/** false: too old to fit, so the model no longer sees it. */
	kept: boolean;
	/** Not sent word for word: a running summary covers it. */
	folded?: boolean;
	preview?: string;
};

export type ContextView = {
	size: number | null;
	measured: number | null;
	reply_room: number;
	parts: ContextPart[];
	per_turn: number | null;
};
