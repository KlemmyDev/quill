import { request } from "./api";

export type Kind = "openai" | "opencode" | "openrouter";

/** What the API said about one model. */
export interface ModelInfo {
	ctx?: number;
	/** US dollars per million tokens. */
	input_price?: number;
	output_price?: number;
	efforts?: string[];
}

/** Another model API offered in chats (Settings → Other APIs). */
export interface Provider {
	id: string;
	name: string;
	kind: Kind;
	base_url: string;
	models: string[];
	model_info: Record<string, ModelInfo>;
	ctx: number | null;
	has_key: boolean;
	has_usage_key: boolean;
	kid_daily_tokens: number | null;
	/** On this network, not out on the internet. */
	local: boolean;
	/** OpenCode Go plan. */
	go: boolean;
}

export interface Offered extends ModelInfo {
	id: string;
	name?: string;
}

export type Probe =
	| { ok: true; base_url: string; local: boolean; models: Offered[] }
	| { ok: false; base_url: string; error: string };

export interface ProviderBody {
	kind: Kind;
	name: string;
	base_url: string;
	/** Leave out to keep the saved key; "" removes it. */
	api_key?: string;
	usage_key?: string;
	models: string[];
	ctx: number | null;
	kid_daily_tokens: number | null;
}

export interface UsageRow {
	provider_id: string;
	user_id: string;
	display_name: string | null;
	replies: number;
	tokens: number;
	cost_usd: number | null;
	list_cost_usd: number | null;
}

export interface Usage {
	today: UsageRow[];
	week: UsageRow[];
	month: UsageRow[];
}

export interface Meter {
	percent: number | null;
	status: string | null;
	resets_at: string | null;
}

type Fail = { ok: false; error: string };

export type Live =
	| {
			kind: "opencode";
			go: boolean;
			allowance?:
				| { ok: true; rolling: Meter; weekly: Meter; monthly: Meter }
				| Fail;
			workspace?:
				| {
						ok: true;
						today_usd: number;
						week_usd: number;
						month_usd: number;
						requests: number;
						by_person: { name: string; cost_usd: number }[];
						by_model: { name: string; cost_usd: number }[];
				  }
				| Fail;
	  }
	| {
			kind: "openrouter";
			key:
				| {
						ok: true;
						usage_usd: number | null;
						today_usd: number | null;
						week_usd: number | null;
						month_usd: number | null;
						limit_usd: number | null;
						remaining_usd: number | null;
						free_tier: boolean | null;
				  }
				| Fail;
	  }
	| { kind: "openai" };

export const providersApi = {
	list: () => request<Provider[]>("GET", "/providers"),
	create: (b: ProviderBody) => request<Provider>("POST", "/providers", b),
	update: (id: string, b: ProviderBody) =>
		request<Provider>("PUT", `/providers/${id}`, b),
	remove: (id: string) => request<{ ok: true }>("DELETE", `/providers/${id}`),
	models: (b: {
		kind: Kind;
		base_url: string;
		api_key?: string;
		id?: string;
	}) => request<Probe>("POST", "/providers/models", b),
	usage: () => request<Usage>("GET", "/providers/usage"),
	live: (id: string) => request<Live>("GET", `/providers/${id}/live`),
	mine: (id: string) => request<Mine>("GET", `/providers/${id}/mine`),
};

/** This person's use of one API today, for the chip in the message box. */
export interface Mine {
	kind: Kind;
	local: boolean;
	go: boolean;
	today: {
		replies: number;
		tokens: number;
		cost_usd: number;
		list_cost_usd: number;
	};
	/** A kid's daily token cap on this API. */
	cap: number | null;
	allowance?:
		| { ok: true; rolling: Meter; weekly: Meter; monthly: Meter }
		| Fail;
}

/** The short name on a model's chip: where it runs. */
export function source(p: Provider | null | undefined) {
	if (!p) return "Local";
	if (p.kind === "opencode") return p.go ? "OpenCode Go" : "OpenCode";
	if (p.kind === "openrouter") return "OpenRouter";
	return p.local ? "Local" : p.name;
}

/** A chat's model: "<provider id>:<model id>", or "" for the home server. */
export function modelRef(p: Provider, model: string) {
	return `${p.id}:${model}`;
}

export function findRef(list: Provider[] | undefined, ref: string | null) {
	if (!ref || !list) return null;
	const at = ref.indexOf(":");
	const p = list.find((x) => x.id === ref.slice(0, at));
	const model = ref.slice(at + 1);
	return p?.models.includes(model) ? { provider: p, model } : null;
}

export const PRESETS: {
	key: string;
	kind: Kind;
	name: string;
	url: string;
	hint: string;
}[] = [
	{
		key: "opencode",
		kind: "opencode",
		name: "OpenCode",
		url: "https://opencode.ai/inference",
		hint: 'Uses your OpenCode workspace. Make a key in OpenCode under Account → Personal API keys ("Models only" is enough to chat).',
	},
	{
		key: "openrouter",
		kind: "openrouter",
		name: "OpenRouter",
		url: "https://openrouter.ai/api/v1",
		hint: "Needs an OpenRouter API key. Quill shows what the key has spent and its limit.",
	},
	{
		key: "ollama",
		kind: "openai",
		name: "Ollama",
		url: "http://192.168.1.10:11434/v1",
		hint: "Ollama on another computer. Change the address to that computer's. Ollama needs OLLAMA_HOST=0.0.0.0 to be reachable from Quill.",
	},
	{
		key: "lmstudio",
		kind: "openai",
		name: "LM Studio",
		url: "http://192.168.1.10:1234/v1",
		hint: 'LM Studio\'s server on another computer. Turn on "Serve on local network" in LM Studio.',
	},
	{
		key: "custom",
		kind: "openai",
		name: "",
		url: "",
		hint: "Any API that speaks the OpenAI chat format.",
	},
];

/** "$1.20" for money, "<$0.01" for tiny amounts. */
export function usd(n: number | null | undefined) {
	if (n == null) return "–";
	if (n > 0 && n < 0.01) return "<$0.01";
	return `$${n.toFixed(2)}`;
}

/** "12.3k" tokens. */
export function tokens(n: number | null | undefined) {
	if (!n) return "0";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
	return String(n);
}
