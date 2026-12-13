import { useEffect, useRef, useState } from "react";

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

/**
 * A number that glides to each new value instead of jumping. A new value
 * mid-glide carries on from what is on screen, so a count that changes many
 * times a second (a reply streaming in) climbs smoothly, never backwards.
 */
export function useTween(target: number, ms = 500): number {
	const [shown, setShown] = useState(target);
	const cur = useRef(target);
	useEffect(() => {
		const from = cur.current;
		if (from === target) return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			cur.current = target;
			setShown(target);
			return;
		}
		const start = performance.now();
		let raf = 0;
		const step = (t: number) => {
			const k = Math.min(1, (t - start) / ms);
			cur.current = from + (target - from) * (1 - (1 - k) ** 3);
			setShown(cur.current);
			if (k < 1) raf = requestAnimationFrame(step);
		};
		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
	}, [target, ms]);
	return shown;
}
