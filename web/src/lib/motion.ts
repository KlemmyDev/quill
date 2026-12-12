import { useEffect, useState } from "react";

/**
 * Keep something on screen long enough to animate out.
 * `state` is "closed" for one frame after mounting, then "open"; when `open`
 * turns false it goes back to "closed" and unmounts after `ms`.
 * Pair with the `.q-pop`, `.q-fade` and `.q-sheet` classes in styles.css.
 */
export function usePresence(open: boolean, ms = 200) {
	const [mounted, setMounted] = useState(open);
	const [state, setState] = useState<"open" | "closed">(
		open ? "open" : "closed",
	);
	useEffect(() => {
		if (open) {
			setMounted(true);
			// Two frames, so the closed styles paint before the open ones.
			let b = 0;
			const a = requestAnimationFrame(() => {
				b = requestAnimationFrame(() => setState("open"));
			});
			return () => {
				cancelAnimationFrame(a);
				cancelAnimationFrame(b);
			};
		}
		setState("closed");
		const t = setTimeout(() => setMounted(false), ms);
		return () => clearTimeout(t);
	}, [open, ms]);
	return { mounted, state };
}

/** Close on Escape while open. */
export function useEscape(open: boolean, onClose: () => void) {
	useEffect(() => {
		if (!open) return;
		const h = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", h);
		return () => window.removeEventListener("keydown", h);
	}, [open, onClose]);
}
