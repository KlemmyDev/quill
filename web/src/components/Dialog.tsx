import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscape, usePresence } from "#/lib/motion";
import { C } from "./shell";

/** A centred dialog that fades and scales in and out. */
export function Dialog({
	open,
	onClose,
	title,
	children,
	actions,
	labelledBy = "q-dialog-title",
}: {
	open: boolean;
	onClose: () => void;
	title: string;
	children?: ReactNode;
	actions: ReactNode;
	labelledBy?: string;
}) {
	const { mounted, state } = usePresence(open, 220);
	useEscape(open, onClose);
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (open) {
			const t = setTimeout(() => {
				const first = box.current?.querySelector<HTMLElement>(
					"input, [data-autofocus], button",
				);
				first?.focus();
			}, 30);
			return () => clearTimeout(t);
		}
	}, [open]);
	if (!mounted) return null;
	// On <body>, so no page layer (or the phone's tab bar) can sit above it.
	return createPortal(
		<div
			style={{
				position: "fixed",
				inset: 0,
				zIndex: 100,
				display: "grid",
				// One row the height of the screen, so the dialog can't outgrow it.
				gridTemplateRows: "minmax(0, 1fr)",
				gridTemplateColumns: "minmax(0, 1fr)",
				placeItems: "center",
				padding:
					"max(20px, env(safe-area-inset-top)) 20px max(20px, env(safe-area-inset-bottom))",
				// Sized to what's visible, so it fits above the keyboard too.
				height: "var(--q-app-h, 100dvh)",
				boxSizing: "border-box",
			}}
		>
			<button
				type="button"
				aria-label="Close"
				tabIndex={-1}
				onClick={onClose}
				className="q-fade"
				data-state={state}
				style={{
					position: "absolute",
					inset: 0,
					border: 0,
					background: "rgba(23,24,29,.32)",
					backdropFilter: "blur(2px)",
					WebkitBackdropFilter: "blur(2px)",
					cursor: "default",
				}}
			/>
			<div
				ref={box}
				role="dialog"
				aria-modal="true"
				aria-labelledby={labelledBy}
				className="q-dialog"
				data-state={state}
				style={{
					position: "relative",
					width: "min(420px, 100%)",
					// Never taller than the screen: the title and buttons stay put
					// and the middle scrolls.
					maxHeight: "100%",
					display: "flex",
					flexDirection: "column",
					background: "var(--q-c-ffffff)",
					borderRadius: 20,
					padding: "22px 22px 18px",
					boxShadow:
						"0 24px 64px -20px rgba(0,0,0,.35), 0 0 0 1px rgba(0,0,0,.04)",
					boxSizing: "border-box",
				}}
			>
				<h2
					id={labelledBy}
					style={{
						margin: 0,
						fontFamily: C.serif,
						fontWeight: 400,
						fontSize: 28,
						lineHeight: 1.15,
						flex: "none",
					}}
				>
					{title}
				</h2>
				{children && (
					<div
						className="q-dialog-body"
						style={{
							marginTop: 10,
							fontSize: 15,
							lineHeight: 1.5,
							color: C.ink3,
							flex: "1 1 auto",
							minHeight: 0,
							overflowY: "auto",
							overscrollBehavior: "contain",
							// Room for focus rings at the scroll edges.
							margin: "10px -6px 0",
							padding: "0 6px",
						}}
					>
						{children}
					</div>
				)}
				<div
					style={{
						display: "flex",
						justifyContent: "flex-end",
						gap: 8,
						marginTop: 20,
						flex: "none",
					}}
				>
					{actions}
				</div>
			</div>
		</div>,
		document.body,
	);
}

export const dialogBtn = {
	quiet: {
		border: "1px solid var(--q-c-dcdcd6)",
		background: "var(--q-c-ffffff)",
		borderRadius: 12,
		padding: "0 16px",
		minHeight: 42,
		fontSize: 15,
		fontWeight: 600,
		color: C.ink,
	},
	dark: {
		border: 0,
		background: C.ink,
		color: "var(--q-c-ffffff)",
		borderRadius: 12,
		padding: "0 18px",
		minHeight: 42,
		fontSize: 15,
		fontWeight: 600,
	},
	danger: {
		border: 0,
		background: "var(--q-c-b42318)",
		color: "var(--q-c-ffffff)",
		borderRadius: 12,
		padding: "0 18px",
		minHeight: 42,
		fontSize: 15,
		fontWeight: 600,
	},
} as const;

/** A dialog asking yes or no. */
export function ConfirmDialog({
	open,
	onClose,
	onConfirm,
	title,
	body,
	confirm,
	danger,
}: {
	open: boolean;
	onClose: () => void;
	onConfirm: () => Promise<void> | void;
	title: string;
	body?: ReactNode;
	confirm: string;
	danger?: boolean;
}) {
	const [busy, setBusy] = useState(false);
	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={title}
			actions={
				<>
					<button
						type="button"
						onClick={onClose}
						data-autofocus
						style={dialogBtn.quiet}
					>
						Cancel
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={async () => {
							setBusy(true);
							try {
								await onConfirm();
								onClose();
							} finally {
								setBusy(false);
							}
						}}
						style={danger ? dialogBtn.danger : dialogBtn.dark}
					>
						{confirm}
					</button>
				</>
			}
		>
			{body}
		</Dialog>
	);
}

/** A dialog with one text field (renaming). */
export function PromptDialog({
	open,
	onClose,
	onSave,
	title,
	label,
	initial,
	save: saveLabel = "Save",
}: {
	open: boolean;
	onClose: () => void;
	onSave: (value: string) => Promise<void> | void;
	title: string;
	label: string;
	initial: string;
	/** What the button says. */
	save?: string;
}) {
	const [value, setValue] = useState(initial);
	useEffect(() => {
		if (open) setValue(initial);
	}, [open, initial]);
	async function save() {
		if (!value.trim()) return;
		await onSave(value.trim());
		onClose();
	}
	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={title}
			actions={
				<>
					<button type="button" onClick={onClose} style={dialogBtn.quiet}>
						Cancel
					</button>
					<button
						type="button"
						onClick={save}
						disabled={!value.trim()}
						style={dialogBtn.dark}
					>
						{saveLabel}
					</button>
				</>
			}
		>
			<label style={{ display: "block" }}>
				<span className="sr-only-q">{label}</span>
				<input
					value={value}
					onChange={(e) => setValue(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") void save();
					}}
					className="q-field"
					style={{
						width: "100%",
						boxSizing: "border-box",
						font: "inherit",
						fontSize: 16,
						minHeight: 44,
						border: "1px solid var(--q-c-dcdcd6)",
						borderRadius: 12,
						padding: "0 12px",
						color: C.ink,
						marginTop: 4,
					}}
				/>
			</label>
		</Dialog>
	);
}
