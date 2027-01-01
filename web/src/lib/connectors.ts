import { request } from "./api";

export type Kind =
	| "mcp_http"
	| "mcp_stdio"
	| "github"
	| "proxmox"
	| "folders"
	| "build";
export type Rule = "allow" | "ask" | "off";

export interface ConnCard {
	id: string;
	kind: Kind;
	name: string;
	place: string;
	status: "ok" | "error";
	error: string | null;
	tools: number;
	ask: number;
	last_used: number | null;
	mine: boolean;
	owner: string;
	shared_with: number;
	/** Switched on in this person's new chats. */
	auto_on: boolean;
}

export interface ConnList {
	mine: ConnCard[];
	shared: ConnCard[];
	can_add: boolean;
	can_run_commands: boolean;
	github_device: boolean;
}

export interface ConnTool {
	name: string;
	description: string;
	group: "look" | "change" | "danger";
	rule: Rule;
}

export interface ConnDetail {
	connector: ConnCard;
	// biome-ignore lint/suspicious/noExplicitAny: settings differ by kind
	config: Record<string, any>;
	saved: string[];
	tools: ConnTool[];
	family: {
		id: string;
		name: string;
		color: string;
		role: string;
		shared: boolean;
	}[];
	log: {
		tool: string;
		summary: string;
		outcome: string;
		chat: string | null;
		at: number;
	}[];
}

export interface ToolStep {
	id: number;
	connector: string;
	kind: Kind;
	tool: string;
	summary: string;
	state: "running" | "waiting" | "done" | "failed" | "denied";
	preview?: string;
}

export interface ApprovalAsk {
	id: string;
	step: number;
	connector: string;
	kind: Kind;
	tool: string;
	description: string;
	group: string;
	summary: string;
	args: Record<string, unknown>;
	can_always: boolean;
}

/** An app Quill can find on the home network for you. */
export type FindableApp = "wattsmypower" | "outpost";

/** A WattsMyPower or Outpost that answered on the home network. */
export interface FoundApp {
	url: string;
	version: string;
	/** Its MCP server's address; null on a version from before it had one. */
	mcp: string | null;
	ready: boolean;
	/** Its page for making keys, with the name filled in. */
	keys: string;
}

export const connApi = {
	list: () => request<ConnList>("GET", "/connectors"),
	get: (id: string) => request<ConnDetail>("GET", `/connectors/${id}`),
	create: (b: {
		kind: Kind;
		name?: string;
		config?: unknown;
		secret?: unknown;
	}) => request<{ id: string }>("POST", "/connectors", b),
	update: (
		id: string,
		b: {
			name?: string;
			policy?: Record<string, Rule>;
			shared?: string[];
			cloud_pictures?: boolean;
			config?: unknown;
			secret?: unknown;
		},
	) => request<{ ok: true }>("PATCH", `/connectors/${id}`, b),
	/** Check it still answers and load its tools again. */
	refresh: (id: string) =>
		request<{
			ok: boolean;
			tools?: number;
			added?: string[];
			removed?: string[];
			error?: string;
		}>("POST", `/connectors/${id}/test`),
	setAutoOn: (id: string, on: boolean) =>
		request<{ ok: true; auto_on: boolean }>("PUT", `/connectors/${id}/auto`, {
			on,
		}),
	/** The key that lets Command Centre ask Quill. Admins only. */
	appKey: (method: "GET" | "POST" | "DELETE") =>
		request<{ made: number | null; cloud?: boolean; key?: string }>(
			method,
			"/admin/app-key",
		),
	appKeyCloud: (cloud: boolean) =>
		request<{ made: number; cloud: boolean }>("PATCH", "/admin/app-key", {
			cloud,
		}),
	remove: (id: string) => request<{ ok: true }>("DELETE", `/connectors/${id}`),
	githubStart: () =>
		request<{
			flow: string;
			user_code: string;
			verification_uri: string;
			interval: number;
		}>("POST", "/connectors/github/device"),
	githubPoll: (flow: string) =>
		request<{ state: "pending" | "connected"; id?: string }>(
			"POST",
			`/connectors/github/device/${flow}`,
		),
	find: (app: FindableApp) =>
		request<{ found: FoundApp[]; looked: string | null }>(
			"GET",
			`/connectors/${app}/find`,
		),
	approve: (chatId: string, approval: string, allow: boolean, always = false) =>
		request<{ ok: true }>("POST", `/chats/${chatId}/approve`, {
			approval,
			allow,
			always,
		}),
};

/** Where the directory's connectors come from, and what they do. */
export const DIRECTORY: {
	key: string;
	kind: Kind;
	name: string;
	blurb: string;
	where: "network" | "internet";
	group: "Home lab" | "Code" | "Smart home" | "Family" | "Anything";
	preset?: { url?: string; header?: string; command?: string; args?: string };
	/** Only in the desktop app: it runs on the person's own computer. */
	desktopOnly?: boolean;
}[] = [
	{
		key: "blender",
		kind: "mcp_stdio",
		name: "Blender",
		blurb:
			"Build and change 3D scenes in Blender while it's open. Needs the Blender MCP add-on turned on in Blender.",
		where: "network",
		group: "Anything",
		preset: { command: "uvx", args: "blender-mcp" },
		desktopOnly: true,
	},
	{
		key: "roblox",
		kind: "mcp_stdio",
		name: "Roblox Studio",
		blurb:
			"Look at and edit your game in Roblox Studio while it's open, through Studio's own MCP server.",
		where: "network",
		group: "Anything",
		preset: {
			command: "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP",
		},
		desktopOnly: true,
	},
	{
		key: "proxmox",
		kind: "proxmox",
		name: "Proxmox",
		blurb: "See nodes, VMs and containers. Start, stop and snapshot them.",
		where: "network",
		group: "Home lab",
	},
	{
		key: "github",
		kind: "github",
		name: "GitHub",
		blurb: "Read repositories, issues and pull requests, and open issues.",
		where: "internet",
		group: "Code",
	},
	{
		key: "homeassistant",
		kind: "mcp_http",
		name: "Home Assistant",
		blurb:
			"Read sensors, switch lights and run scenes, through its MCP server.",
		where: "network",
		group: "Smart home",
		preset: {
			url: "http://homeassistant.local:8123/api/mcp",
			header: "Authorization",
		},
	},
	{
		key: "wattsmypower",
		kind: "mcp_http",
		name: "WattsMyPower",
		blurb:
			"Ask about your solar, battery, power use and bills. Found on your network for you.",
		where: "network",
		group: "Smart home",
		preset: { header: "Authorization" },
	},
	{
		key: "outpost",
		kind: "mcp_http",
		name: "Outpost",
		blurb:
			"Look things up in the offline library: Wikipedia, WikiMed and the first aid guides. Found on your network for you.",
		where: "network",
		group: "Home lab",
		preset: { header: "Authorization" },
	},
	{
		key: "homehub",
		kind: "mcp_http",
		name: "Home Hub",
		blurb:
			"The family calendar, dinners and shopping list from the fridge screen. Add events, plan dinners and add to the list.",
		where: "network",
		group: "Family",
		preset: { header: "Authorization" },
	},
	{
		key: "mcp_http",
		kind: "mcp_http",
		name: "Any MCP server",
		blurb:
			"An address on your network that speaks MCP, like Docker, a NAS or an uptime monitor.",
		where: "network",
		group: "Anything",
	},
	{
		key: "mcp_stdio",
		kind: "mcp_stdio",
		name: "A command on the server",
		blurb:
			"Start an MCP server with a command, like npx or uvx. In the desktop app it runs on this computer. Admins only.",
		where: "network",
		group: "Anything",
	},
];

export function ago(t: number | null): string {
	if (!t) return "not used yet";
	const s = Date.now() / 1000 - t;
	if (s < 90) return "used just now";
	if (s < 3600) return `used ${Math.round(s / 60)}m ago`;
	if (s < 86400) return `used ${Math.round(s / 3600)}h ago`;
	if (s < 86400 * 2) return "used yesterday";
	return `used ${new Date(t * 1000).toLocaleDateString(undefined, { weekday: "short" })}`;
}
