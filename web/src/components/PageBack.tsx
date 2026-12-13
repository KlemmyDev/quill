import { Link, type LinkProps } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { C } from "#/components/shell";

/** Mark `bar` with data-scrolled while the scroller `find` returns isn't at the top. */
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
function scrollParent(el: HTMLElement): HTMLElement | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		const o = getComputedStyle(p).overflowY;
		if (o === "auto" || o === "scroll") return p;
	}
	return null;
}

/**
 * Phones: a round glass back button that floats at the top of a sub-page
 * while the page scrolls under it. Hidden on larger screens.
 */
export function FloatBack({
	label,
	actions,
	noBack,
	...link
}: {
	label: string;
	/** The page's own buttons, in a glass pill on the right. */
	actions?: ReactNode;
	/** A top-level page (the phone's bottom bar gets around): actions only. */
	noBack?: boolean;
} & Pick<LinkProps, "to" | "params" | "search">) {
	const bar = useRef<HTMLDivElement>(null);
	useScrolled(bar, scrollParent);
	return (
		<>
			<div ref={bar} className="q-floatback-bar">
				{noBack ? (
					<span />
				) : (
					<Link
						{...(link as LinkProps)}
						className="q-glass q-floatback"
						aria-label={`Back to ${label}`}
						title={`Back to ${label}`}
					>
						<svg
							width="24"
							height="24"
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
					</Link>
				)}
				{actions && (
					<div className="q-glass q-floatback-actions">{actions}</div>
				)}
			</div>
			<div className="q-floatback-space" aria-hidden="true" />
		</>
	);
}
