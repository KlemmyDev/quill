import { useSyncExternalStore } from "react";

/** How hard Quill thinks before answering. Remembered on this device. */
export type Effort = "auto" | "off" | "low" | "medium" | "high";

export const EFFORTS: {
	id: Effort;
	label: string;
	hint: string;
	/** Bars lit in the picker's little meter (0–3); -1 for Auto. */
	bars: number;
}[] = [
	{
		id: "auto",
		label: "Auto",
		hint: "Quill decides how much to think",
		bars: -1,
	},
	{
		id: "off",
		label: "Fast",
		hint: "Answers straight away, no thinking",
		bars: 0,
	},
	{ id: "low", label: "Light", hint: "A quick think first", bars: 1 },
	{ id: "medium", label: "Balanced", hint: "Thinks it through", bars: 2 },
	{
		id: "high",
		label: "Deep",
		hint: "Takes its time and checks its work",
		bars: 3,
	},
];

const KEY = "quill.effort";
const listeners = new Set<() => void>();

export function getEffort(): Effort {
	if (typeof localStorage === "undefined") return "auto";
	const v = localStorage.getItem(KEY) as Effort | null;
	return v && EFFORTS.some((e) => e.id === v) ? v : "auto";
}

export function setEffort(e: Effort) {
	localStorage.setItem(KEY, e);
	for (const l of listeners) l();
}

export function useEffort(): Effort {
	return useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		getEffort,
		() => "auto",
	);
}
