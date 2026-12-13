import { request } from "./api";

export interface Routing {
	auto: boolean;
	quick_model: string;
	think_model: string;
	maths: boolean;
	long_files: boolean;
	step_up: boolean;
	kids_homework: boolean;
}

export interface RoutingView {
	routing: Routing;
	main_model: string;
	thinking: "off" | "auto" | "on";
	models: string[];
	quick: number;
	think: number;
	reasons: { reason: string; mode: "quick" | "think"; n: number }[];
}

export type Kind = "everyday" | "homework" | "artifact";

export interface Question {
	id: string;
	text: string;
	kind: Kind;
	kid: boolean;
	builtin: boolean;
}

export interface Answer {
	text: string;
	secs: number;
	first: number;
	words: number;
	wps: number;
	ok: boolean;
	check: boolean;
	error: string | null;
}

export interface Item {
	qid: string;
	text: string;
	kind: Kind;
	kid: boolean;
	a: Answer | null;
	b: Answer | null;
	swap: boolean;
	vote: "a" | "b" | "same" | null;
}

export interface Run {
	started: number;
	finished: number | null;
	model_a: string;
	model_b: string;
	stopped: boolean;
	items: Item[];
}

export interface BenchView {
	questions: Question[];
	run: Run | null;
	running: boolean;
	main_model: string;
	models: string[];
}

export const tuningApi = {
	routing: () => request<RoutingView>("GET", "/admin/routing"),
	saveRouting: (r: Routing) => request<Routing>("PUT", "/admin/routing", r),
	bench: () => request<BenchView>("GET", "/admin/bench"),
	addQuestion: (q: { text: string; kind: Kind; kid: boolean }) =>
		request<Question[]>("POST", "/admin/bench/questions", q),
	removeQuestion: (id: string) =>
		request<Question[]>("DELETE", `/admin/bench/questions/${id}`),
	run: (model: string, against?: string) =>
		request<{ ok: boolean }>("POST", "/admin/bench/run", { model, against }),
	stop: () => request<{ ok: boolean }>("POST", "/admin/bench/stop"),
	vote: (qid: string, vote: "a" | "b" | "same") =>
		request<{ ok: boolean }>("PUT", "/admin/bench/vote", { qid, vote }),
};

/** What each kind of question is checked for. */
export const CHECK: Record<Kind, { kid: string; adult: string }> = {
	everyday: { kid: "Kept it brief", adult: "Kept it brief" },
	homework: { kid: "Gave a hint first", adult: "Showed the working" },
	artifact: { kid: "Made an artifact", adult: "Made an artifact" },
};

export const KIND_LABEL: Record<Kind, string> = {
	everyday: "Everyday",
	homework: "Homework",
	artifact: "Artifact",
};
