import type { ModelSettings, ServerFlags } from "./api";
import { request } from "./api";

export type ModelMeta = {
	id: string;
	size_bytes: number | null;
	n_params: number | null;
	n_ctx_train: number | null;
};

export type Holder = {
	name: string | null;
	color: string | null;
	what: string;
	since: number;
};

export type Now = {
	holders: Holder[];
	waiting: number;
	total: number;
	today: number[];
};

export type HistoryItem = { at: number; by: string; settings: ModelSettings };
export type History = { changes: HistoryItem[]; good: HistoryItem | null };

export const modelApi = {
	models: () => request<ModelMeta[]>("GET", "/admin/model/models"),
	now: () => request<Now>("GET", "/admin/model/now"),
	history: () => request<History>("GET", "/admin/model/history"),
	rollback: () => request<ModelSettings>("POST", "/admin/model/rollback"),
};

// ---------- memory estimates ----------
//
// Rough on purpose. Weights come from the file size llama.cpp reports. Chat
// memory (the KV cache) depends on the model's layers and attention heads,
// which llama.cpp doesn't share over HTTP, so it is estimated from the
// parameter count for a typical modern model (grouped attention, 8 KV heads
// of 128). It's usually within about 20%.

const GB = 1024 ** 3;
/** llama.cpp's own buffers, on top of weights and chat memory. */
const OVERHEAD_GB = 0.8;

export function paramsB(m: ModelMeta | undefined): number | null {
	if (m?.n_params) return m.n_params / 1e9;
	// Without a count, guess from the file at about 4.8 bits a weight.
	if (m?.size_bytes) return (m.size_bytes * 8) / 4.8 / 1e9;
	return null;
}

export function weightsGB(m: ModelMeta | undefined): number | null {
	return m?.size_bytes ? m.size_bytes / GB : null;
}

/** Chat memory for one chat of `ctx` tokens, in GB. */
export function chatGB(
	m: ModelMeta | undefined,
	ctx: number,
	flags: ServerFlags,
): number | null {
	const p = paramsB(m);
	if (!p) return null;
	const layers = Math.round(20 * Math.cbrt(p));
	const bytesPerToken = 2 * layers * 8 * 128 * (flags.kv_q8 ? 1 : 2);
	return (bytesPerToken * ctx) / GB;
}

export type Fit = {
	weights: number;
	chats: number;
	perChat: number;
	total: number;
	spare: number | null;
	verdict: "comfortable" | "tight" | "too_big" | "unknown";
};

export function estimate(
	m: ModelMeta | undefined,
	ctx: number,
	parallel: number,
	flags: ServerFlags,
	gpuGB: number | null,
): Fit | null {
	const w = weightsGB(m);
	const per = chatGB(m, ctx, flags);
	if (w == null || per == null) return null;
	const chats = per * parallel;
	const total = w + chats + OVERHEAD_GB;
	const spare = gpuGB ? gpuGB - total : null;
	let verdict: Fit["verdict"] = "unknown";
	if (gpuGB && spare != null)
		verdict =
			spare < 0 ? "too_big" : spare < gpuGB * 0.08 ? "tight" : "comfortable";
	return { weights: w, chats, perChat: per, total, spare, verdict };
}

/** How a model would fit with the current settings, for its row. */
export function fitLabel(
	m: ModelMeta,
	s: ModelSettings,
): { text: string; tone: "good" | "warn" | "bad" | "quiet" } {
	const ctx = perChat(s);
	if (!s.gpu_gb) return { text: "Add graphics memory to check", tone: "quiet" };
	const all = estimate(m, ctx, s.parallel, s.flags, s.gpu_gb);
	if (!all) return { text: "Size unknown", tone: "quiet" };
	if (all.verdict !== "too_big")
		return {
			text: all.verdict === "tight" ? "Fits, just" : "Fits",
			tone: "good",
		};
	for (let n = s.parallel - 1; n >= 1; n--) {
		const e = estimate(m, ctx, n, s.flags, s.gpu_gb);
		if (e && e.verdict !== "too_big")
			return { text: `Fits with ${n} chat${n === 1 ? "" : "s"}`, tone: "warn" };
	}
	return { text: "Too big for this computer", tone: "bad" };
}

/** Tokens per chat from the saved settings. */
export function perChat(s: ModelSettings): number {
	return s.ctx_size ? Math.floor(s.ctx_size / s.parallel) : 32768;
}

/** About how many words fit in `tokens`. */
export function words(tokens: number): string {
	const w = Math.round((tokens * 0.75) / 1000) * 1000;
	return w.toLocaleString();
}

export function gb(n: number): string {
	return n >= 10 ? n.toFixed(0) : n.toFixed(1);
}

/** The llama-server command matching these settings, for the admin to copy. */
export function command(
	modelId: string,
	s: Pick<ModelSettings, "parallel" | "flags">,
	ctxPerChat: number,
	hasKey: boolean,
): string {
	const parts = [
		`llama-server -m ${modelId.endsWith(".gguf") ? modelId : `${modelId || "<model>"}.gguf`}`,
		"  --host 0.0.0.0 --port 8080",
		`  -c ${ctxPerChat * s.parallel} -np ${s.parallel} --jinja`,
	];
	const extra = [
		s.flags.flash_attn ? "-fa on" : "",
		s.flags.kv_q8 ? "-ctk q8_0 -ctv q8_0" : "",
		s.flags.all_gpu ? "-ngl 99" : "",
	].filter(Boolean);
	if (extra.length) parts.push(`  ${extra.join(" ")}`);
	if (hasKey) parts.push("  --api-key <your key>");
	return parts.join(" \\\n");
}
