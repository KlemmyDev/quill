import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
	AuthLayout,
	FormHeading,
	PrimaryButton,
	Rule,
	TextField,
} from "#/components/form";
import { ApiError, api } from "#/lib/api";
import { meQuery, routeFor } from "#/lib/session";

/** First sign-in: everyone replaces the one-time password a parent gave them. */
export const Route = createFileRoute("/welcome")({
	beforeLoad: async ({ context }) => {
		const to = await routeFor(context.queryClient);
		if (to !== "/welcome") throw redirect({ to: to ?? "/chat" });
	},
	loader: ({ context }) => context.queryClient.ensureQueryData(meQuery),
	component: Welcome,
});

function Welcome() {
	const me = Route.useLoaderData();
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [pw, setPw] = useState("");
	const [again, setAgain] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const min = me?.user.role === "kid" ? 6 : 8;
	const longEnough = pw.length >= min;
	const matches = pw.length > 0 && pw === again;

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await api.changePassword({ new: pw });
			await qc.fetchQuery({ ...meQuery, staleTime: 0 });
			navigate({ to: "/chat" });
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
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
					title={`Hi ${me?.user.display_name ?? "there"}, pick your password`}
					sub="This is your first time signing in. Choose a password only you know."
				/>
				<TextField
					label="New password"
					password
					autoComplete="new-password"
					value={pw}
					onChange={(e) => setPw(e.target.value)}
					error={error}
					autoFocus
					required
				/>
				<TextField
					label="Type it again"
					password
					placeholder="Same password again"
					autoComplete="new-password"
					value={again}
					onChange={(e) => setAgain(e.target.value)}
					required
				/>
				<ul
					aria-label="Password rules"
					style={{
						listStyle: "none",
						margin: 0,
						padding: 0,
						display: "flex",
						flexDirection: "column",
						gap: 8,
					}}
				>
					<Rule ok={longEnough}>At least {min} characters</Rule>
					<Rule ok={matches}>Both boxes match</Rule>
				</ul>
				<PrimaryButton busy={busy} disabled={!longEnough || !matches}>
					Save and start
				</PrimaryButton>
			</form>
		</AuthLayout>
	);
}
