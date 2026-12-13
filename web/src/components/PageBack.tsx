import { Link, type LinkProps } from "@tanstack/react-router";
import { type RefObject, useEffect } from "react";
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

/** Phones: a plain back link at the top of a page. Hidden on larger screens. */
export function PageBack({
	label,
	...link
}: { label: string } & Pick<LinkProps, "to" | "params" | "search">) {
	return (
		<div className="q-show-phone q-pageback">
			<Link {...(link as LinkProps)} className="q-row q-pageback-link">
				<svg
					width="22"
					height="22"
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
				{label}
			</Link>
		</div>
	);
}
