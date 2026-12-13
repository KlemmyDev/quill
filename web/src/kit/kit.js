// Quill Kit helpers, available to every artifact as window.Kit.
(() => {
	var colors = [
		"#2f7d6d",
		"#e0632e",
		"#2563eb",
		"#f2b705",
		"#c2366b",
		"#7c4dcc",
	];
	window.Kit = {
		/** A shuffled copy. */
		shuffle: (list) => {
			var a = list.slice();
			for (var i = a.length - 1; i > 0; i--) {
				var j = Math.floor(Math.random() * (i + 1));
				var t = a[i];
				a[i] = a[j];
				a[j] = t;
			}
			return a;
		},
		/** Confetti for a finished quiz or game. */
		celebrate: () => {
			if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
			var box = document.createElement("div");
			box.className = "k-confetti";
			for (var i = 0; i < 70; i++) {
				var p = document.createElement("i");
				p.style.left = Math.random() * 100 + "%";
				p.style.background = colors[i % colors.length];
				p.style.setProperty("--x", Math.random() * 200 - 100 + "px");
				p.style.setProperty("--r", Math.random() * 720 - 360 + "deg");
				p.style.setProperty("--t", 1.2 + Math.random() * 1.2 + "s");
				p.style.animationDelay = Math.random() * 0.4 + "s";
				box.appendChild(p);
			}
			document.body.appendChild(box);
			setTimeout(() => {
				box.remove();
			}, 3200);
		},
		/** Read text aloud with the device's own voice. */
		say: (text) => {
			try {
				speechSynthesis.cancel();
				speechSynthesis.speak(new SpeechSynthesisUtterance(String(text)));
			} catch (e) {}
		},
		/** Set a .k-progress bar: Kit.progress(el, 3, 10). */
		progress: (el, done, total) => {
			var bar = el && (el.querySelector("span") || el);
			if (bar)
				bar.style.setProperty("--v", Math.round((done / total) * 100) + "%");
		},
		/** Mark a tapped .k-choice right or wrong and lock the group. */
		mark: (button, right, correctButton) => {
			var group = button.closest(".k-choices");
			button.classList.add(right ? "is-right" : "is-wrong");
			if (!right && correctButton) correctButton.classList.add("is-right");
			if (group) {
				group.classList.add("is-done");
				group.querySelectorAll(".k-choice").forEach((b) => {
					b.disabled = true;
				});
			}
		},
		/** A random whole number from min to max. */
		rand: (min, max) => Math.floor(Math.random() * (max - min + 1)) + min,
	};
})();
