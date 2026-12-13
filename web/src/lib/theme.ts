import { useSyncExternalStore } from "react";

/**
 * Light, dark, or Auto (follow the device). Kept per device, since one
 * family member's phone and the kitchen tablet may want different things.
 * The page's <head> runs THEME_SCRIPT before anything draws, so there's
 * no white flash on a dark device.
 */
export type ThemeChoice = "light" | "dark" | "auto";

const KEY = "quill-theme";
/** Status bar colour, matching the page behind it in each theme. */
const LIGHT_BAR = "#ffffff"; // theme: keep
const DARK_BAR = "#1f1f1e"; // theme: keep

/** Runs inline in <head>: sets data-theme before first paint. Keep in step with apply(). */
export const THEME_SCRIPT = `(function(){try{var c=localStorage.getItem("${KEY}");var d=c==="dark"||(c!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light";var m=document.querySelector('meta[name="theme-color"]');if(m)m.content=d?"${DARK_BAR}":"${LIGHT_BAR}"}catch(e){}})()`;

const listeners = new Set<() => void>();

function read(): ThemeChoice {
	try {
		const c = localStorage.getItem(KEY);
		return c === "light" || c === "dark" ? c : "auto";
	} catch {
		return "auto";
	}
}

const systemDark = () =>
	typeof window !== "undefined" &&
	window.matchMedia("(prefers-color-scheme: dark)").matches;

function apply(choice: ThemeChoice) {
	const dark = choice === "dark" || (choice === "auto" && systemDark());
	document.documentElement.dataset.theme = dark ? "dark" : "light";
	document
		.querySelector('meta[name="theme-color"]')
		?.setAttribute("content", dark ? DARK_BAR : LIGHT_BAR);
}

export function setTheme(choice: ThemeChoice) {
	try {
		if (choice === "auto") localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, choice);
	} catch {
		// Private browsing: still switch for this visit.
	}
	apply(choice);
	for (const l of listeners) l();
}

// Auto follows the device as it changes (say, at sunset).
if (typeof window !== "undefined") {
	window
		.matchMedia("(prefers-color-scheme: dark)")
		.addEventListener("change", () => apply(read()));
	// Another tab changed it.
	window.addEventListener("storage", (e) => {
		if (e.key === KEY) {
			apply(read());
			for (const l of listeners) l();
		}
	});
}

export function useTheme(): ThemeChoice {
	return useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		read,
		() => "auto",
	);
}
