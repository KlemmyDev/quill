import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
	AuthLayout,
	Checkbox,
	FormHeading,
	PrimaryButton,
	TextField,
} from "#/components/form";
import { C } from "#/components/shell";
import { ApiError, api } from "#/lib/api";
import { meQuery, routeFor } from "#/lib/session";

export const Route = createFileRoute("/login")({
	beforeLoad: async ({ context }) => {
		const to = await routeFor(context.queryClient);
		if (to !== "/login") throw redirect({ to: to ?? "/chat" });
	},
	component: Login,
});

function Login() {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [remember, setRemember] = useState(true);
	const [error, setError] = useState<{ field: boolean; text: string } | null>(
		null,
	);
	const [busy, setBusy] = useState(false);

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await api.login({ username, password, remember });
			await qc.fetchQuery({ ...meQuery, staleTime: 0 });
			navigate({ to: "/" });
		} catch (err) {
			if (err instanceof ApiError && err.status === 401) {
				setError({
					field: true,
					text: "That password didn't match. Check caps lock and try again, or ask a parent to reset it.",
				});
			} else {
				setError({
					field: false,
					text:
						err instanceof ApiError
							? err.message
							: "Something went wrong. Try again in a moment.",
				});
			}
			setBusy(false);
		}
	}

	return (
		<AuthLayout>
			<form
				className="q-rise"
				onSubmit={submit}
				style={{ display: "flex", flexDirection: "column", gap: 18 }}
			>
				<FormHeading
					title="Welcome back"
					sub="Sign in with the username a parent set up for you."
				/>
				<TextField
					label="Username"
					placeholder="Your username"
					autoComplete="username"
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
					value={username}
					onChange={(e) => setUsername(e.target.value)}
					required
					autoFocus
				/>
				<TextField
					label="Password"
					password
					placeholder="Your password"
					autoComplete="current-password"
					value={password}
					onChange={(e) => {
						setPassword(e.target.value);
						if (error?.field) setError(null);
					}}
					error={error?.field ? error.text : null}
					required
				/>
				<Checkbox checked={remember} onChange={setRemember}>
					Keep me signed in on this device
				</Checkbox>
				{error && !error.field && (
					<p
						role="alert"
						style={{
							margin: 0,
							fontSize: 14,
							lineHeight: 1.45,
							color: "var(--q-c-b42318)",
						}}
					>
						{error.text}
					</p>
				)}
				<PrimaryButton busy={busy}>Sign in</PrimaryButton>
				<p
					style={{
						margin: "4px 0 0",
						fontSize: 14,
						lineHeight: 1.5,
						color: C.quiet,
						textAlign: "center",
					}}
				>
					Forgot your password? Ask a parent to reset it.
				</p>
			</form>
		</AuthLayout>
	);
}
