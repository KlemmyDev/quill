import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscape, usePresence } from "#/lib/motion";
import {
	findRef,
	modelName,
	modelRef,
	providersApi,
	source,
} from "#/lib/providers";
import { C } from "./shell";

/** Where a model runs: "Local", "OpenCode", "OpenRouter"… Cloud ones are orange. */
export function SourceChip({
	label,
	cloud,
}: {
	label: string;
	cloud: boolean;
}) {
	return (
		<span
			style={{
				flex: "none",
				fontSize: 11.5,
				fontWeight: 600,
				lineHeight: "18px",
				padding: "0 7px",
				borderRadius: 999,
				whiteSpace: "nowrap",
				background: cloud ? "var(--q-c-fdf1e7)" : C.wash,
				color: cloud ? "var(--q-c-a8501a)" : C.ink3,
			}}
		>
			{label}
		</span>
	);
}

/**
 * Which model a chat uses: the home server, or a model from another API an
 * admin added (Settings → Model and server → Other APIs). Hidden until there
 * is one to pick.
 */
export function ModelPicker({
	value,
	onChange,
}: {
	/** "" = the home server. */
	value: string;
	onChange: (ref: string) => void;
}) {
	const q = useQuery({
		queryKey: ["providers"],
		queryFn: providersApi.list,
		staleTime: 60_000,
	});
	const [open, setOpen] = useState(false);
	const [phone, setPhone] = useState(false);
	const box = useRef<HTMLSpanElement>(null);
	const { mounted, state } = usePresence(open, 180);
	useEscape(open, () => setOpen(false));

	useEffect(() => {
		if (!open) return;
		const h = (e: PointerEvent) => {
			const t = e.target as Element;
			if (box.current?.contains(t) || t.closest?.("[data-model-menu]")) return;
			setOpen(false);
		};
		document.addEventListener("pointerdown", h);
		return () => document.removeEventListener("pointerdown", h);
	}, [open]);

	const offered = (q.data ?? []).filter((p) => p.models.length > 0);
	if (offered.length === 0) return null;
	const current = findRef(q.data, value);
	const label = current
		? modelName(current.model, current.provider.model_info[current.model])
		: "Home server";

	function pick(ref: string) {
		onChange(ref);
		setOpen(false);
	}

	const row = (
		ref: string,
		title: string,
		sub: string,
		chip: string,
		warn?: boolean,
	) => {
		const on = (current ? value : "") === ref;
		return (
			<button
				key={ref || "home"}
				type="button"
				role="menuitemradio"
				aria-checked={on}
				className="q-row q-effort-opt"
				onClick={() => pick(ref)}
				autoFocus={on}
				style={{
					display: "flex",
					alignItems: "center",
					gap: 12,
					width: "100%",
					border: 0,
					borderRadius: 12,
					padding: phone ? "12px 12px" : "8px 10px",
					textAlign: "left",
					cursor: "pointer",
					font: "inherit",
					color: C.ink,
				}}
			>
				<span style={{ flex: 1, minWidth: 0 }}>
					<span
						style={{
							display: "block",
							fontSize: phone ? 16 : 14,
							fontWeight: 600,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{title}
					</span>
					<span
						style={{
							display: "block",
							fontSize: phone ? 14 : 12.5,
							color: warn ? "var(--q-c-b25b14)" : C.quiet,
							marginTop: 1,
						}}
					>
						{sub}
					</span>
				</span>
				<SourceChip label={chip} cloud={!!warn} />
				<span
					aria-hidden="true"
					className="q-effort-check"
					style={{ width: 20, display: "grid", placeItems: "center" }}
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
	};

	const heading = (text: string) => (
		<div
			key={`h-${text}`}
			style={{
				padding: phone ? "10px 12px 6px" : "8px 10px 4px",
				fontSize: phone ? 14 : 12,
				fontWeight: 600,
				color: C.quiet,
				letterSpacing: phone ? 0 : ".04em",
				textTransform: phone ? "none" : "uppercase",
			}}
		>
			{text}
		</div>
	);

	const menu = (
		<div
			data-model-menu
			role="menu"
			aria-label="Model"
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
							maxHeight: "75vh",
							overflowY: "auto",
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
							maxHeight: 420,
							overflowY: "auto",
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
			{row(
				"",
				"Home server",
				"Stays in your home. Auto picks quick or careful.",
				"Local",
			)}
			{offered.map((p) => [
				heading(p.name),
				...p.models.map((m) =>
					row(
						modelRef(p, m),
						modelName(m, p.model_info[m]),
						(p.local ? "On your network" : "Leaves your network") +
							(p.model_info[m]?.vision === false ? " · No pictures" : ""),
						source(p),
						!p.local,
					),
				),
			])}
		</div>
	);

	return (
		<span
			ref={box}
			style={{ position: "relative", display: "inline-flex", minWidth: 0 }}
		>
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={`Model: ${label}. Change`}
				title="Which model answers in this chat"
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
					maxWidth: 220,
					width: "100%",
					justifyContent: "center",
					minHeight: 36,
					fontSize: 14,
					color: C.ink,
					cursor: "pointer",
					font: "inherit",
					transition: "border-color .15s, background .15s",
				}}
			>
				<svg
					width="15"
					height="15"
					viewBox="0 0 24 24"
					fill="none"
					stroke={
						current && !current.provider.local ? "var(--q-c-b25b14)" : C.ink
					}
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
					style={{ flex: "none" }}
				>
					{current && !current.provider.local ? (
						<path d="M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 9.5z" />
					) : (
						<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" />
					)}
				</svg>
				<span
					className="q-hide-phone"
					style={{
						minWidth: 0,
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
					}}
				>
					{label}
				</span>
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
