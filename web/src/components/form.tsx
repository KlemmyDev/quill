// Form pieces and the sign-in split screen, matched to the canvas
// (QSignIn, QSignInError, QFirstPassword, QSetup*).
import { useQuery } from "@tanstack/react-query";
import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";
import { useId, useState } from "react";
import { C, GhostFeather, Icon, Mark } from "./shell";

export function AuthLayout({ children }: { children: ReactNode }) {
	const { data } = useQuery({
		queryKey: ["health"],
		queryFn: () =>
			fetch("/api/health").then(
				(r) => r.json() as Promise<{ model_ok: boolean }>,
			),
		refetchInterval: 15000,
	});
	const ready = data?.model_ok;
	return (
		<div
			style={{
				minHeight: "100dvh",
				display: "flex",
				background: "var(--q-c-ffffff)",
			}}
		>
			<section
				className="q-auth-brand q-fixed"
				style={{
					width: 620,
					flex: "none",
					background: C.rail,
					color: "var(--q-c-ffffff)",
					position: "relative",
					overflow: "hidden",
					flexDirection: "column",
					padding: "56px 64px",
					boxSizing: "border-box",
				}}
			>
				<GhostFeather />
				<span
					style={{
						display: "flex",
						alignItems: "center",
						gap: 10,
						position: "relative",
					}}
				>
					<Mark size={30} color="var(--q-c-ffffff)" />
					<span
						style={{
							fontFamily: C.sora,
							fontSize: 24,
							letterSpacing: "-.01em",
						}}
					>
						quill
					</span>
				</span>
				<div
					style={{
						marginTop: "auto",
						position: "relative",
						display: "flex",
						flexDirection: "column",
						gap: 18,
					}}
				>
					<p
						style={{
							margin: 0,
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 64,
							lineHeight: 1.02,
							letterSpacing: "-.01em",
						}}
					>
						Ask anything.
						<br />
						Make something.
					</p>
					<p
						style={{
							margin: 0,
							fontSize: 18,
							lineHeight: 1.5,
							color: "var(--q-c-c8cad1)",
							maxWidth: 400,
						}}
					>
						Your family's own AI for questions, homework and projects, running
						here at home.
					</p>
				</div>
				<div
					style={{
						marginTop: 48,
						position: "relative",
						display: "flex",
						alignItems: "center",
						gap: 8,
						fontSize: 14,
						color: "var(--q-c-c8cad1)",
					}}
				>
					<span
						style={{
							width: 8,
							height: 8,
							borderRadius: "50%",
							background:
								ready === false ? "var(--q-c-f5a524)" : "var(--q-c-3ccf7a)",
						}}
					/>
					{ready === false
						? "Model is starting up · nothing leaves the house"
						: "Model ready · nothing leaves the house"}
				</div>
			</section>
			<main
				style={{
					flex: 1,
					minWidth: 0,
					display: "flex",
					flexDirection: "column",
					alignItems: "center",
					justifyContent: "center",
					padding: "48px 24px 80px",
					boxSizing: "border-box",
					position: "relative",
				}}
			>
				<span className="q-auth-mobile-mark" style={{ marginBottom: 40 }}>
					<Mark size={30} />
					<span
						style={{
							fontFamily: C.sora,
							fontSize: 24,
							letterSpacing: "-.01em",
						}}
					>
						quill
					</span>
				</span>
				<div style={{ width: "100%", maxWidth: 400 }}>{children}</div>
				<p
					style={{
						position: "absolute",
						bottom: 32,
						margin: 0,
						fontSize: 13,
						color: C.quiet,
					}}
				>
					Quill on your home network
				</p>
			</main>
		</div>
	);
}

/** The 52px serif heading and subtitle at the top of each form. */
export function FormHeading({
	title,
	sub,
	size = 52,
}: {
	title: ReactNode;
	sub?: ReactNode;
	size?: number;
}) {
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 8,
				marginBottom: 8,
			}}
		>
			<h1
				style={{
					margin: 0,
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: size,
					lineHeight: 1,
				}}
			>
				{title}
			</h1>
			{sub && (
				<p style={{ margin: 0, fontSize: 16, lineHeight: 1.5, color: C.ink3 }}>
					{sub}
				</p>
			)}
		</div>
	);
}

export const inputStyle: CSSProperties = {
	width: "100%",
	boxSizing: "border-box",
	border: `1px solid ${C.field}`,
	borderRadius: 12,
	padding: "0 14px",
	minHeight: 50,
	font: "inherit",
	fontSize: 16,
	color: C.ink,
	background: "var(--q-c-ffffff)",
};

export function TextField({
	label,
	error,
	hint,
	password,
	...input
}: {
	label: string;
	error?: string | null;
	hint?: ReactNode;
	password?: boolean;
} & InputHTMLAttributes<HTMLInputElement>) {
	const id = useId();
	const [show, setShow] = useState(false);
	const bad = !!error;
	return (
		<div
			style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}
		>
			<label htmlFor={id} style={{ fontSize: 14, fontWeight: 600 }}>
				{label}
			</label>
			<div style={{ position: "relative" }}>
				<input
					id={id}
					{...input}
					type={
						password ? (show ? "text" : "password") : (input.type ?? "text")
					}
					aria-invalid={bad || undefined}
					aria-describedby={bad ? `${id}-err` : undefined}
					className="q-input"
					style={{
						...inputStyle,
						border: bad ? "2px solid var(--q-c-b42318)" : inputStyle.border,
						padding: password
							? bad
								? "0 49px 0 13px"
								: "0 50px 0 14px"
							: bad
								? "0 13px"
								: "0 14px",
					}}
				/>
				{password && (
					<button
						type="button"
						onClick={() => setShow((s) => !s)}
						aria-label={show ? "Hide password" : "Show password"}
						aria-pressed={show}
						style={{
							position: "absolute",
							right: 6,
							top: 5,
							width: 40,
							height: 40,
							border: 0,
							background: "none",
							borderRadius: 8,
							display: "grid",
							placeItems: "center",
						}}
					>
						{show ? (
							<svg
								width="18"
								height="18"
								viewBox="0 0 24 24"
								fill="none"
								stroke={C.quiet}
								strokeWidth="1.9"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" />
							</svg>
						) : (
							Icon.eye({ size: 18, color: C.quiet, width: 1.9 })
						)}
					</button>
				)}
			</div>
			{bad && (
				<span
					id={`${id}-err`}
					role="alert"
					style={{ fontSize: 14, lineHeight: 1.45, color: "var(--q-c-b42318)" }}
				>
					{error}
				</span>
			)}
			{hint && !bad && (
				<span style={{ fontSize: 13, lineHeight: 1.45, color: C.quiet }}>
					{hint}
				</span>
			)}
		</div>
	);
}

export function Checkbox({
	checked,
	onChange,
	children,
}: {
	checked: boolean;
	onChange: (v: boolean) => void;
	children: ReactNode;
}) {
	return (
		<label
			style={{
				display: "flex",
				alignItems: "center",
				gap: 10,
				fontSize: 15,
				minHeight: 44,
			}}
		>
			<input
				type="checkbox"
				checked={checked}
				onChange={(e) => onChange(e.target.checked)}
				style={{ width: 20, height: 20, accentColor: C.ink, margin: 0 }}
			/>
			{children}
		</label>
	);
}

export function PrimaryButton({
	children,
	busy,
	disabled,
	type = "submit",
	onClick,
	style,
}: {
	children: ReactNode;
	busy?: boolean;
	disabled?: boolean;
	type?: "submit" | "button";
	onClick?: () => void;
	style?: CSSProperties;
}) {
	const off = disabled || busy;
	return (
		<button
			type={type}
			onClick={onClick}
			disabled={off}
			style={{
				display: "grid",
				placeItems: "center",
				border: 0,
				background: off ? "var(--q-c-8a8a85)" : C.ink,
				color: "var(--q-c-ffffff)",
				borderRadius: 12,
				minHeight: 52,
				padding: "0 22px",
				fontSize: 16,
				fontWeight: 600,
				...style,
			}}
		>
			{busy ? "One moment…" : children}
		</button>
	);
}

export function SecondaryButton({
	children,
	onClick,
	style,
	disabled,
}: {
	children: ReactNode;
	onClick?: () => void;
	style?: CSSProperties;
	disabled?: boolean;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			className="q-btn"
			style={{
				display: "grid",
				placeItems: "center",
				border: `1px solid ${C.field}`,
				background: "var(--q-c-ffffff)",
				color: C.ink,
				borderRadius: 12,
				minHeight: 52,
				padding: "0 22px",
				fontSize: 16,
				fontWeight: 600,
				opacity: disabled ? 0.5 : 1,
				...style,
			}}
		>
			{children}
		</button>
	);
}

export function Rule({ ok, children }: { ok: boolean; children: ReactNode }) {
	return (
		<li
			style={{
				display: "flex",
				alignItems: "center",
				gap: 10,
				fontSize: 14,
				color: ok ? C.good : C.quiet,
			}}
		>
			<span
				style={{
					width: 20,
					height: 20,
					borderRadius: "50%",
					background: ok ? C.good : C.line,
					display: "grid",
					placeItems: "center",
					flex: "none",
				}}
			>
				{ok && Icon.check({ size: 12, color: "var(--q-c-ffffff)", width: 3 })}
			</span>
			{children}
		</li>
	);
}

export function ErrorBox({ children }: { children: ReactNode }) {
	return (
		<div
			role="alert"
			style={{
				border: "1px solid var(--q-c-f3d4cf)",
				background: "var(--q-c-fdf3f1)",
				color: "var(--q-c-912018)",
				borderRadius: 12,
				padding: "12px 14px",
				fontSize: 14,
				lineHeight: 1.5,
			}}
		>
			{children}
		</div>
	);
}
