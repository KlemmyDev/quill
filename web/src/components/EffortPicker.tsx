import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EFFORTS, type Effort, setEffort, useEffort } from "#/lib/effort";
import { useEscape, usePresence } from "#/lib/motion";
import { useMe } from "#/lib/session";
import { C } from "./shell";

/**
 * Thinking effort, in the message box. A small menu above the button on
 * larger screens, a sheet from the bottom on phones.
 */
export function EffortPicker() {
	const me = useMe();
	const effort = useEffort();
	const current = EFFORTS.find((e) => e.id === effort) ?? EFFORTS[0];
	const [open, setOpen] = useState(false);
	const [phone, setPhone] = useState(false);
	const box = useRef<HTMLSpanElement>(null);
	const { mounted, state } = usePresence(open, 180);
	useEscape(open, () => setOpen(false));

	useEffect(() => {
		if (!open) return;
		const h = (e: PointerEvent) => {
			const t = e.target as Element;
			if (box.current?.contains(t) || t.closest?.("[data-effort-menu]")) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", h);
		return () => document.removeEventListener("pointerdown", h);
	}, [open]);

	function pick(id: Effort) {
		setEffort(id);
		setOpen(false);
	}

	const menu = (
		<div
			data-effort-menu
			role="menu"
			aria-label="Thinking effort"
			className={phone ? "q-sheet" : "q-pop"}
			data-state={state}
			onKeyDown={(e) => {
				const items = [
					...e.currentTarget.querySelectorAll<HTMLButtonElement>(
						"[role=menuitemradio]",
					),
				];
				const i = items.indexOf(document.activeElement as HTMLButtonElement);
				if (e.key === "ArrowDown" || e.key === "ArrowUp") {
					e.preventDefault();
					const n = e.key === "ArrowDown" ? i + 1 : i - 1;
					items[(n + items.length) % items.length]?.focus();
				}
			}}
			style={
				phone
					? {
							position: "fixed",
							left: 0,
							right: 0,
							bottom: 0,
							zIndex: 70,
							background: "var(--q-c-ffffff)",
							borderRadius: "22px 22px 0 0",
							padding: "8px 10px max(14px, env(safe-area-inset-bottom))",
							boxShadow: "0 -12px 40px -10px rgba(20,20,30,.25)",
						}
					: {
							position: "absolute",
							bottom: "calc(100% + 10px)",
							left: 0,
							zIndex: 40,
							width: 300,
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 18,
							padding: 6,
							boxShadow:
								"0 18px 40px -12px rgba(20,20,30,.22), 0 2px 6px rgba(20,20,30,.06)",
							transformOrigin: "bottom left",
						}
			}
		>
			{phone && (
				<div
					style={{
						display: "grid",
						placeItems: "center",
						padding: "4px 0 10px",
					}}
				>
					<span
						style={{
							width: 38,
							height: 5,
							borderRadius: 9,
							background: C.line,
						}}
					/>
				</div>
			)}
			<div
				style={{
					padding: phone ? "0 12px 8px" : "6px 10px 6px",
					fontSize: phone ? 17 : 12,
					fontWeight: 600,
					color: phone ? C.ink : C.quiet,
					letterSpacing: phone ? 0 : ".04em",
					textTransform: phone ? "none" : "uppercase",
				}}
			>
				Thinking
			</div>
			{EFFORTS.map((e) => {
				const on = e.id === effort;
				return (
					<button
						key={e.id}
						type="button"
						role="menuitemradio"
						aria-checked={on}
						className="q-row q-effort-opt"
						onClick={() => pick(e.id)}
						autoFocus={on}
						style={{
							display: "flex",
							alignItems: "center",
							gap: 12,
							width: "100%",
							border: 0,
							borderRadius: 12,
							padding: phone ? "12px 12px" : "9px 10px",
							textAlign: "left",
							cursor: "pointer",
							font: "inherit",
							color: C.ink,
						}}
					>
						<Meter bars={e.bars} />
						<span style={{ flex: 1, minWidth: 0 }}>
							<span
								style={{
									display: "block",
									fontSize: phone ? 16 : 14.5,
									fontWeight: 600,
								}}
							>
								{e.label}
							</span>
							<span
								style={{
									display: "block",
									fontSize: phone ? 14 : 12.5,
									color: C.quiet,
									marginTop: 1,
								}}
							>
								{e.hint}
							</span>
						</span>
						<span
							aria-hidden="true"
							className="q-effort-check"
							style={{
								width: 20,
								display: "grid",
								placeItems: "center",
							}}
						>
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke={C.ink}
								strokeWidth="2.6"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M5 12.5l4.5 4.5L19 7.5" />
							</svg>
						</span>
					</button>
				);
			})}
		</div>
	);

	// Kids keep it simple: Quill decides.
	if (me.role === "kid") return null;
	return (
		<span ref={box} style={{ position: "relative", display: "inline-flex" }}>
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={`Thinking: ${current.label}. Change`}
				title="How much Quill thinks before answering"
				onClick={() => {
					setPhone(window.matchMedia("(max-width: 640px)").matches);
					setOpen(!open);
				}}
				className="q-btn q-effort-btn"
				style={{
					display: "flex",
					alignItems: "center",
					gap: 7,
					border: `1px solid ${open ? C.ink : C.line}`,
					background: open ? C.wash : "var(--q-c-ffffff)",
					borderRadius: 999,
					padding: "0 11px 0 10px",
					minWidth: 36,
					justifyContent: "center",
					minHeight: 36,
					fontSize: 14,
					color: C.ink,
					cursor: "pointer",
					font: "inherit",
					transition: "border-color .15s, background .15s",
				}}
			>
				<Meter bars={current.bars} small />
				<span className="q-hide-phone">{current.label}</span>
				<svg
					className="q-hide-phone"
					width="12"
					height="12"
					viewBox="0 0 24 24"
					fill="none"
					stroke={C.quiet}
					strokeWidth="2.4"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
					style={{
						transform: open ? "rotate(180deg)" : "none",
						transition: "transform .2s var(--q-ease)",
					}}
				>
					<path d="M6 15l6-6 6 6" />
				</svg>
			</button>
			{mounted &&
				(phone
					? createPortal(
							<>
								<div
									className="q-fade"
									data-state={state}
									onClick={() => setOpen(false)}
									aria-hidden="true"
									style={{
										position: "fixed",
										inset: 0,
										zIndex: 69,
										background: "rgba(20,20,25,.35)",
									}}
								/>
								{menu}
							</>,
							document.body,
						)
					: menu)}
		</span>
	);
}

/** Three little bars that fill with the effort; a sparkle for Auto. */
function Meter({ bars, small }: { bars: number; small?: boolean }) {
	const h = small ? 14 : 18;
	if (bars < 0)
		return (
			<span
				aria-hidden="true"
				className={small ? undefined : "q-effort-tile"}
				style={{
					width: small ? 16 : 28,
					height: small ? 16 : 28,
					borderRadius: small ? 0 : 9,
					background: small ? "none" : undefined,
					display: "grid",
					placeItems: "center",
					flex: "none",
				}}
			>
				<svg
					width={small ? 14 : 15}
					height={small ? 14 : 15}
					viewBox="0 0 24 24"
					fill={C.ink}
					aria-hidden="true"
				>
					<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z" />
					<circle cx="18.5" cy="18.5" r="1.8" />
				</svg>
			</span>
		);
	return (
		<span
			aria-hidden="true"
			className={small ? undefined : "q-effort-tile"}
			style={{
				width: small ? 16 : 28,
				height: small ? 16 : 28,
				borderRadius: small ? 0 : 9,
				background: small ? "none" : undefined,
				display: "flex",
				alignItems: "flex-end",
				justifyContent: "center",
				gap: 2,
				paddingBottom: small ? 1 : 5,
				flex: "none",
			}}
		>
			{[1, 2, 3].map((n) => (
				<span
					key={n}
					className="q-effort-bar"
					data-fill={n <= bars}
					style={{
						width: small ? 3 : 4,
						height: (h * (n + 1)) / 5,
						borderRadius: 2,
						background: n <= bars ? C.ink : undefined,
					}}
				/>
			))}
		</span>
	);
}
