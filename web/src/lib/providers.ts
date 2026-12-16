import { request } from "./api";

/** Another OpenAI-compatible API offered in chats (Settings → Other APIs). */
export interface Provider {
	id: string;
	name: string;
	base_url: string;
	models: string[];
	ctx: number | null;
	has_key: boolean;
	/** On this network, not out on the internet. */
	local: boolean;
}

export interface Offered {
	id: string;
	ctx?: number;
}

export type Probe =
	| { ok: true; base_url: string; local: boolean; models: Offered[] }
	| { ok: false; base_url: string; error: string };

export interface ProviderBody {
	name: string;
	base_url: string;
	/** Leave out to keep the saved key; "" removes it. */
	api_key?: string;
	models: string[];
	ctx: number | null;
}

export const providersApi = {
	list: () => request<Provider[]>("GET", "/providers"),
	create: (b: ProviderBody) => request<Provider>("POST", "/providers", b),
	update: (id: string, b: ProviderBody) =>
		request<Provider>("PUT", `/providers/${id}`, b),
	remove: (id: string) => request<{ ok: true }>("DELETE", `/providers/${id}`),
	models: (b: { base_url: string; api_key?: string; id?: string }) =>
		request<Probe>("POST", "/providers/models", b),
};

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

export const PRESETS = [
	{
		key: "ollama",
		name: "Ollama",
		url: "http://192.168.1.10:11434/v1",
		hint: "Ollama on another computer. Change the address to that computer's. Ollama needs OLLAMA_HOST=0.0.0.0 to be reachable from Quill.",
		key_needed: false,
	},
	{
		key: "lmstudio",
		name: "LM Studio",
		url: "http://192.168.1.10:1234/v1",
		hint: 'LM Studio\'s server on another computer. Turn on "Serve on local network" in LM Studio.',
		key_needed: false,
	},
	{
		key: "opencode",
		name: "OpenCode Zen",
		url: "https://opencode.ai/zen/v1",
		hint: "Needs an OpenCode Zen API key. Only Zen's models that use the OpenAI chat format work here.",
		key_needed: true,
	},
	{
		key: "openrouter",
		name: "OpenRouter",
		url: "https://openrouter.ai/api/v1",
		hint: "Needs an OpenRouter API key.",
		key_needed: true,
	},
	{
		key: "custom",
		name: "",
		url: "",
		hint: "Any API that speaks the OpenAI chat format.",
		key_needed: false,
	},
] as const;
