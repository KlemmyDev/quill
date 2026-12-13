import { useEffect } from "react";

/**
 * iPhones don't shrink the page when the keyboard opens; they slide it up,
 * which pushes the header off screen. While the keyboard is up, size the app
 * to the part of the screen that's still visible (--q-app-h), so the header
 * stays put and the message box sits just above the keyboard. Android
 * resizes the page itself (interactive-widget in the viewport tag).
 */
export function useKeyboardHeight() {
	useEffect(() => {
		const vv = window.visualViewport;
		if (!vv) return;
		const root = document.documentElement;
		const update = () => {
			const covered = window.innerHeight - vv.height;
			if (covered > 120 && vv.scale <= 1.01) {
				root.style.setProperty("--q-app-h", `${Math.round(vv.height)}px`);
				// Undo the slide-up so the top of the app is at the top again.
				if (window.scrollY !== 0) window.scrollTo(0, 0);
			} else {
				root.style.removeProperty("--q-app-h");
			}
		};
		vv.addEventListener("resize", update);
		vv.addEventListener("scroll", update);
		update();
		return () => {
			vv.removeEventListener("resize", update);
			vv.removeEventListener("scroll", update);
			root.style.removeProperty("--q-app-h");
		};
	}, []);
}
