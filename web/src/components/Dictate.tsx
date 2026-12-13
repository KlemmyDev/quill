import { useTalk, useVoiceMode } from "#/lib/voice";

/**
 * The mic in the message box: tap, talk, tap again. The words go into the
 * box to check before sending. (Kids who are just starting to read get the
 * big hold-to-talk button instead, which sends straight away.)
 */
export function DictateButton({ onText }: { onText: (t: string) => void }) {
	const mode = useVoiceMode();
	const talk = useTalk(mode, onText);
	if (mode === "off") return null;
	const on = talk.state === "listening";
	const hearing = talk.state === "hearing";
	return (
		<button
			type="button"
			className="q-btn q-hide-phone"
			onClick={() => (on ? talk.stop() : void talk.start())}
			disabled={hearing}
			aria-pressed={on}
			aria-label={on ? "Stop and add what I said" : "Dictate"}
			title={
				talk.error ??
				(on ? "Listening… tap to finish" : "Talk instead of typing")
			}
			style={{
				flex: "none",
				width: 36,
				height: 36,
				border: 0,
				borderRadius: "50%",
				display: "grid",
				placeItems: "center",
				padding: 0,
				cursor: "pointer",
				background: on ? "var(--kid, var(--q-c-e2552d))" : "none",
				boxShadow: on
					? `0 0 0 ${3 + talk.level * 8}px color-mix(in srgb, var(--kid, var(--q-c-e2552d)) 25%, transparent)`
					: "none",
				transition: "box-shadow .1s, background .15s",
			}}
		>
			{hearing ? (
				<span className="q-code-spin" style={{ width: 14, height: 14 }} />
			) : (
				<svg
					width="18"
					height="18"
					viewBox="0 0 24 24"
					fill="none"
					stroke={
						on
							? "#fff" // theme: keep (white on the recording colour)
							: talk.error
								? "var(--q-c-b42318)"
								: "var(--q-c-55555f)"
					}
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<rect x="9" y="3" width="6" height="11" rx="3" />
					<path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
				</svg>
			)}
		</button>
	);
}
