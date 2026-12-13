import { request } from "./api";

export interface Person {
	name: string;
	color: string;
	role: "admin" | "parent" | "kid";
	bytes: number;
	chats: number;
	artifacts: number;
	projects: number;
}

export interface BackupPlan {
	on: boolean;
	hour: number;
	keep: number;
}

export interface BackupLast {
	at: number;
	ok: boolean;
	bytes: number;
	error: string | null;
	name: string | null;
}

export interface SavedBackup {
	name: string;
	bytes: number;
	at: number;
}

export interface ServerView {
	public_url: string | null;
	seen_url: string;
	https: boolean;
	cookie_secure: boolean;
	data_dir: string;
	started: number;
	version: string;
	disk: [number, number] | null;
	db_bytes: number;
	people: Person[];
	plan: BackupPlan;
	last: BackupLast | null;
	backups: SavedBackup[];
	running: boolean;
}

export interface ActivityRow {
	at: number;
	who: string | null;
	color: string | null;
	action: string;
	detail: string | null;
}

export const serverApi = {
	view: () => request<ServerView>("GET", "/admin/server"),
	setAddress: (public_url: string) =>
		request<{ ok: true }>("PUT", "/admin/server/address", { public_url }),
	setPlan: (p: BackupPlan) =>
		request<BackupPlan>("PUT", "/admin/server/backups", p),
	backupNow: () => request<{ name: string }>("POST", "/admin/server/backups"),
	remove: (name: string) =>
		request<{ ok: true }>(
			"DELETE",
			`/admin/server/backups/${encodeURIComponent(name)}`,
		),
	activity: () => request<ActivityRow[]>("GET", "/admin/server/activity"),
};

export const downloadUrl = (name: string) =>
	`/api/admin/server/backups/${encodeURIComponent(name)}`;

/** 1.2 GB, 340 MB, 12 KB. */
export function size(bytes: number): string {
	const u = ["bytes", "KB", "MB", "GB", "TB"];
	let n = bytes;
	let i = 0;
	while (n >= 1024 && i < u.length - 1) {
		n /= 1024;
		i++;
	}
	return `${i === 0 ? n : n < 10 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

/** "5 minutes ago", "yesterday", "3 days ago". */
export function ago(at: number): string {
	const s = Math.max(0, Date.now() / 1000 - at);
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	const d = Math.round(s / 86400);
	return d === 1 ? "yesterday" : `${d} days ago`;
}

/** Plain words for an activity log action. */
export const ACTION: Record<string, string> = {
	"model.settings": "changed the model settings",
	"model.api_key": "changed the model's API key",
	"model.rollback": "went back to the last working model settings",
	"server.address": "changed Quill's address",
	"backup.plan": "changed the backup plan",
	"backup.run": "made a backup",
	"backup.download": "downloaded a backup",
	"backup.remove": "deleted a backup",
	"skill.on": "switched a skill on",
	"skill.off": "switched a skill off",
	"skill.add": "added a skill",
	"skill.remove": "removed a skill",
	"auth.login": "signed in",
	"auth.password_changed": "changed their password",
	"kids.care": "changed a kid's care settings",
	"kids.note": "left a kid a note",
	"kids.read_chat": "read a kid's chat",
	"limits.asked": "asked for more time",
	"limits.extra": "gave extra time",
	"limits.update": "changed a kid's hours",
	"memory.create": "added a memory note",
	"memory.delete": "deleted a memory note",
	"memory.learned": "Quill learned a memory note",
	"setup.admin_created": "set up Quill",
	"setup.complete": "finished setup",
	"update.request": "started an update",
	"update.rollback": "went back to the previous version",
	"users.create": "added a family account",
	"users.reset_password": "reset a password",
	"users.update": "changed a family account",
	"voice.update": "changed the voice settings",
	"model.routing": "changed the model routing",
	"model.test": "started a model test",
};
