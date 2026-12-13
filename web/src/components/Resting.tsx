import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, type TimeStatus } from "#/lib/api";
import { C } from "./shell";

/** What a kid sees outside their hours, or when today's time is used up. */
export function Resting({
	name,
	time,
}: {
	name: string;
	time: TimeStatus & { asked_at: number | null };
}) {
	const qc = useQueryClient();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const asked = !!time.asked_at;

	async function ask() {
		setBusy(true);
		setError(null);
		try {
			await api.askForTime();
			await qc.invalidateQueries({ queryKey: ["myTime"] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "That didn't work.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<main
			className="q-fixed"
			style={{
				flex: 1,
				minWidth: 0,
				minHeight: "100dvh",
				display: "flex",
				flexDirection: "column",
				alignItems: "center",
				justifyContent: "center",
				padding: 40,
				boxSizing: "border-box",
				gap: 20,
				background:
					"linear-gradient(180deg,var(--q-c-1d2140),var(--q-c-2d3363))",
				color: "var(--q-c-ffffff)",
				textAlign: "center",
			}}
		>
			<span
				style={{
					width: 120,
					height: 120,
					borderRadius: "50%",
					background: "rgba(255,255,255,.08)",
					display: "grid",
					placeItems: "center",
				}}
			>
				<svg
					width="60"
					height="60"
					viewBox="0 0 24 24"
					fill="none"
					stroke="var(--q-c-ffe7a3)"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />
				</svg>
			</span>
			<h1
				style={{
					margin: 0,
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: "clamp(44px, 8vw, 60px)",
					lineHeight: 1,
				}}
			>
				Quill is resting
			</h1>
			<p
				style={{
					margin: 0,
					fontSize: 21,
					lineHeight: 1.5,
					color: "var(--q-c-d9dcf2)",
					maxWidth: 560,
				}}
			>
				You can use Quill again{" "}
				<b style={{ fontWeight: 600, color: "var(--q-c-ffffff)" }}>
					{time.back ?? "later"}
				</b>
				.{time.minutes_used > 0 ? ` Nice work today, ${name}!` : ""}
			</p>
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					alignItems: "center",
					gap: 12,
					marginTop: 8,
				}}
			>
				{asked ? (
					<output
						style={{
							display: "inline-flex",
							alignItems: "center",
							borderRadius: 16,
							padding: "0 24px",
							minHeight: 56,
							fontSize: 18,
							fontWeight: 600,
							background: "rgba(255,255,255,.12)",
						}}
					>
						Asked! A parent will see it in Quill.
					</output>
				) : (
					<button
						type="button"
						onClick={ask}
						disabled={busy}
						style={{
							border: 0,
							background: "var(--q-c-ffffff)",
							color: C.ink,
							borderRadius: 16,
							padding: "0 24px",
							minHeight: 56,
							fontSize: 18,
							fontWeight: 600,
							cursor: "pointer",
						}}
					>
						Ask a parent for 15 more minutes
					</button>
				)}
				{error && (
					<span style={{ fontSize: 15, color: "var(--q-c-ffc9c0)" }}>
						{error}
					</span>
				)}
				<span style={{ fontSize: 15, color: "var(--q-c-b9bde0)" }}>
					Your chats are all saved.
				</span>
			</div>
		</main>
	);
}
