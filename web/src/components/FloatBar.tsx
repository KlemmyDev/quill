import { Link, type LinkProps } from "@tanstack/react-router";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useRef,
} from "react";
import { C } from "#/components/shell";

/**
 * Phones: floating glass controls over the page (back, a title, actions).
 * The pills spring in when they appear, glide to a new width when their text
 * changes, and deepen once content scrolls under them.
 */

const SPRING = "cubic-bezier(.32,1.28,.5,1)";

/** Text in a glass pill: when it changes, the pill glides to its new width
 * and the new words rise in. */
export function MorphText({ text }: { text: string }) {
	const box = useRef<HTMLSpanElement>(null);
	const width = useRef<number | null>(null);
	useLayoutEffect(() => {
		const el = box.current?.closest<HTMLElement>(".q-glass");
		if (!el) return;
		const next = el.getBoundingClientRect().width;
		const prev = width.current;
		width.current = next;
		if (
			prev === null ||
			Math.abs(prev - next) < 1 ||
			window.matchMedia("(prefers-reduced-motion: reduce)").matches
		)
			return;
		el.animate([{ width: `${prev}px` }, { width: `${next}px` }], {
			duration: 380,
			easing: SPRING,
		});
	}, [text]);
	return (
		<span ref={box} className="q-morph">
			<span key={text} className="q-morph-in">
				{text}
			</span>
		</span>
	);
}

/** Mark `bar` with data-scrolled while `scroller` isn't at the top. */
export function useScrolled(
	bar: RefObject<HTMLElement | null>,
	find: (bar: HTMLElement) => HTMLElement | null,
) {
	// biome-ignore lint/correctness/useExhaustiveDependencies: find is read once on mount
	useEffect(() => {
		const el = bar.current;
		const scroller = el && find(el);
		if (!el || !scroller) return;
		const check = () => {
			const on = scroller.scrollTop > 4;
			if ((el.dataset.scrolled === "true") !== on)
				el.dataset.scrolled = String(on);
		};
		check();
		scroller.addEventListener("scroll", check, { passive: true });
		return () => scroller.removeEventListener("scroll", check);
	}, []);
}

/** The nearest ancestor that scrolls. */
export function scrollParent(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		const o = getComputedStyle(p).overflowY;
		if (o === "auto" || o === "scroll") return p;
	}
	return null;
}

export function BackIcon() {
	return (
		<svg
			width="20"
			height="20"
			viewBox="0 0 24 24"
			fill="none"
			stroke={C.ink}
			strokeWidth="2.2"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M15 5l-7 7 7 7" />
		</svg>
	);
}

/**
 * A sticky floating bar for phone pages: a glass back button, an optional
 * title in the middle and actions on the right. Sits in the page's scroll
 * area, so the page scrolls underneath it. Hidden on larger screens.
 */
export function FloatBar({
	back,
	title,
	right,
}: {
	back: { label: string } & Pick<LinkProps, "to" | "params" | "search">;
	title?: string;
	right?: ReactNode;
}) {
	const bar = useRef<HTMLDivElement>(null);
	useScrolled(bar, scrollParent);
	const { label, ...link } = back;
	return (
		<>
			<div ref={bar} className="q-floatbar">
				<Link
					{...(link as LinkProps)}
					className={`q-glass q-floatback${title ? " is-round" : ""}`}
					aria-label={`Back to ${label}`}
				>
					<BackIcon />
					{/* With a title in the middle, the back button is just the arrow. */}
					{!title && <MorphText text={label} />}
				</Link>
				<div className="q-floatbar-mid">
					{title && (
						<span className="q-glass q-floatbar-title">
							<MorphText text={title} />
						</span>
					)}
				</div>
				<div className="q-floatbar-right">{right}</div>
			</div>
			<div className="q-floatbar-space" aria-hidden="true" />
		</>
	);
}
