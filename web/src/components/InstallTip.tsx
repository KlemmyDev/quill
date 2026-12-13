import { useEffect, useState } from "react";
import { C, Icon } from "./shell";

const KEY = "quill.installTip.dismissed";

/** On an iPad or iPhone in Safari, show once how to add Quill to the Home Screen. */
export function InstallTip() {
	const [show, setShow] = useState(false);
	useEffect(() => {
		const nav = navigator as Navigator & { standalone?: boolean };
		const ios =
			/iPad|iPhone|iPod/.test(nav.userAgent) ||
			(nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
		const installed =
			nav.standalone === true ||
			window.matchMedia("(display-mode: standalone)").matches;
		setShow(ios && !installed && localStorage.getItem(KEY) !== "1");
	}, []);
	if (!show) return null;
	return (
		<div
			className="q-fixed q-install-tip"
			role="note"
			style={{
				position: "fixed",
				left: "50%",
				bottom: "max(16px, env(safe-area-inset-bottom))",
				transform: "translateX(-50%)",
				zIndex: 50,
				display: "flex",
				alignItems: "center",
				gap: 12,
				maxWidth: "min(560px, calc(100vw - 32px))",
				background: C.ink,
				color: "var(--q-c-ffffff)",
				borderRadius: 16,
				padding: "12px 12px 12px 16px",
				boxShadow: "0 12px 32px -12px rgba(0,0,0,.4)",
				fontSize: 15,
				lineHeight: 1.4,
			}}
		>
			<span style={{ flex: 1 }}>
				<b style={{ fontWeight: 600 }}>Put Quill on your Home Screen.</b> Tap
				the Share button, then{" "}
				<b style={{ fontWeight: 600 }}>Add to Home Screen</b>.
			</span>
			<button
				type="button"
				aria-label="Hide this tip"
				onClick={() => {
					localStorage.setItem(KEY, "1");
					setShow(false);
				}}
				style={{
					width: 36,
					height: 36,
					border: 0,
					borderRadius: 10,
					background: "rgba(255,255,255,.12)",
					display: "grid",
					placeItems: "center",
					cursor: "pointer",
					flex: "none",
				}}
			>
				{Icon.close({ size: 16, color: "var(--q-c-ffffff)", width: 2 })}
			</button>
		</div>
	);
}
