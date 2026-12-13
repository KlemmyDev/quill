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
		// Android shrinks the whole page for the keyboard, so compare with the
		// tallest the screen has been in this orientation too.
		let tallest = 0;
		let wide = window.innerWidth > window.innerHeight;
		const update = () => {
			const nowWide = window.innerWidth > window.innerHeight;
			if (nowWide !== wide) {
				wide = nowWide;
				tallest = 0;
			}
			tallest = Math.max(tallest, window.innerHeight, vv.height);
			const keyboard =
				vv.scale <= 1.01 &&
				(window.innerHeight - vv.height > 120 || tallest - vv.height > 150);
			// The phone's bottom bar steps aside only while the keyboard is up.
			if (keyboard) root.dataset.keyboard = "";
			else delete root.dataset.keyboard;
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
			delete root.dataset.keyboard;
		};
	}, []);
}
