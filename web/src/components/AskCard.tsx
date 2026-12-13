import { useState } from "react";
import { type Ask, answerText } from "#/lib/asks";
import { useMe } from "#/lib/session";
import { isEarlyReader } from "#/lib/voice";
import { Dots } from "./Kid";
import { C, Icon } from "./shell";

/**
 * Questions from Quill with tap-to-answer choices. One single-choice question
 * sends as soon as an option is tapped; otherwise pick answers and press Send.
 * Once answered (or when it's not the newest reply) the card is read-only and
 * shows what was picked.
 *
 * Keyed by its questions, so it starts fresh as they arrive one by one
 * while a reply streams.
 */
export function AskCard(props: {
	asks: Ask[];
	onAnswer?: (text: string) => void;
	answered?: string;
}) {
	return (
		<AskCardInner
			key={props.asks.map((a) => a.question).join("\n")}
			{...props}
		/>
	);
}

function AskCardInner({
	asks,
	onAnswer,
	answered,
}: {
	asks: Ask[];
	/** Set only while this card can still be answered. */
	onAnswer?: (text: string) => void;
	/** The person's reply that followed, to show what they picked. */
	answered?: string;
}) {
	const [picked, setPicked] = useState<string[][]>(() => asks.map(() => []));
	const [own, setOwn] = useState<string[]>(() => asks.map(() => ""));
	const [typing, setTyping] = useState<number | null>(null);
	const live = !!onAnswer;
	const instant = asks.length === 1 && !asks[0].multiple;
	// Kids just starting to read get big picture cards to tap, not chips.
	const big = isEarlyReader(useMe()) && instant;

	const answers = asks.map((_, i) =>
		[...picked[i], own[i].trim()].filter(Boolean),
	);
	const ready = answers.every((a) => a.length > 0);

	function choose(qi: number, option: string) {
		if (!onAnswer) return;
		if (instant) {
			onAnswer(option);
			return;
		}
		setPicked((p) =>
			p.map((sel, i) => {
				if (i !== qi) return sel;
				if (asks[qi].multiple)
					return sel.includes(option)
						? sel.filter((o) => o !== option)
						: [...sel, option];
				return sel[0] === option ? [] : [option];
			}),
		);
		// A single-choice question takes one answer: a tap replaces typed text.
		if (!asks[qi].multiple) setOwn((o) => o.map((t, i) => (i === qi ? "" : t)));
	}

	function setOwnText(qi: number, text: string) {
		setOwn((o) => o.map((t, i) => (i === qi ? text : t)));
		if (!asks[qi].multiple && text.trim())
			setPicked((p) => p.map((sel, i) => (i === qi ? [] : sel)));
	}

	function send() {
		if (onAnswer && ready) onAnswer(answerText(asks, answers));
	}

	const was = (answered ?? "").toLowerCase();
	const chosenBefore = (o: string) =>
		!live && !!was && was.includes(o.toLowerCase());

	return (
		<section
			aria-label={
				asks.length > 1 ? "Questions from Quill" : "Question from Quill"
			}
			className="q-rise"
			style={
				big
					? { margin: "12px 0 4px", maxWidth: 720 }
					: {
							margin: "12px 0 4px",
							border: `1px solid ${live ? C.line2 : C.line}`,
							borderRadius: 18,
							background: live ? "var(--q-c-ffffff)" : C.paper,
							padding: "6px 16px",
							maxWidth: 560,
						}
			}
		>
			{asks.map((a, qi) => (
				<fieldset
					// biome-ignore lint/suspicious/noArrayIndexKey: questions keep their order
					key={qi}
					style={{
						border: 0,
						margin: 0,
						padding: "12px 0",
						borderTop: qi ? `1px solid ${C.line3}` : 0,
						minWidth: 0,
					}}
				>
					{/* Floated, so the legend sits inside the box instead of on its top line. */}
					<legend
						style={{
							float: "left",
							width: "100%",
							padding: 0,
							fontWeight: 600,
							fontSize: big ? 20 : 15,
							color: live ? C.ink : C.ink3,
							lineHeight: 1.4,
						}}
					>
						{a.question}
						{a.multiple && (
							<span style={{ fontWeight: 400, color: C.quiet, fontSize: 13 }}>
								{" "}
								· pick any
							</span>
						)}
					</legend>
					<div
						style={{
							clear: "both",
							display: "flex",
							flexWrap: "wrap",
							gap: big ? 14 : 8,
							marginTop: big ? 14 : 10,
						}}
					>
						{big &&
							a.options.map((o) => {
								const n = /^\d{1,2}$/.test(o.trim()) ? Number(o) : 0;
								const on = chosenBefore(o);
								return (
									<button
										key={o}
										type="button"
										className={live ? "q-card" : undefined}
										disabled={!live}
										onClick={() => choose(qi, o)}
										style={{
											minWidth: 120,
											minHeight: 104,
											padding: "14px 18px",
											borderRadius: 22,
											border: `2px solid ${on ? "var(--kid)" : C.line2}`,
											background: on ? "var(--kid-soft)" : "var(--q-c-ffffff)",
											display: "flex",
											flexDirection: "column",
											alignItems: "center",
											justifyContent: "center",
											gap: 10,
											font: "inherit",
											color: C.ink,
											cursor: live ? "pointer" : "default",
											opacity: !live && !on ? 0.6 : 1,
										}}
									>
										<span
											style={{
												fontFamily: n ? C.serif : undefined,
												fontSize: n ? 38 : 21,
												fontWeight: n ? 400 : 700,
												lineHeight: 1,
											}}
										>
											{o}
										</span>
										{n > 0 && n <= 20 && <Dots n={n} />}
									</button>
								);
							})}
						{!big &&
							a.options.map((o) => {
								const on = picked[qi].includes(o) || chosenBefore(o);
								return (
									<button
										key={o}
										type="button"
										className={live ? "q-btn q-chip" : undefined}
										disabled={!live}
										aria-pressed={instant ? undefined : on}
										onClick={() => choose(qi, o)}
										style={{
											display: "inline-flex",
											alignItems: "center",
											gap: 6,
											border: `1px solid ${on ? C.ink : C.line2}`,
											background: on ? C.ink : "var(--q-c-ffffff)",
											color: on ? "var(--q-c-ffffff)" : live ? C.ink : C.quiet,
											borderRadius: 999,
											padding: "0 14px",
											minHeight: 38,
											fontSize: 14,
											textAlign: "left",
											cursor: live ? "pointer" : "default",
											opacity: !live && !on ? 0.75 : 1,
										}}
									>
										{on &&
											Icon.check({
												size: 14,
												color: "var(--q-c-ffffff)",
												width: 2.4,
											})}
										{o}
									</button>
								);
							})}
						{live &&
							!big &&
							(typing === qi || own[qi] ? (
								<input
									autoFocus
									value={own[qi]}
									onChange={(e) => setOwnText(qi, e.target.value)}
									onBlur={() => !own[qi] && setTyping(null)}
									onKeyDown={(e) => {
										if (e.key === "Enter" && own[qi].trim()) {
											e.preventDefault();
											if (instant) onAnswer?.(own[qi].trim());
											else send();
										}
										if (e.key === "Escape") {
											setOwnText(qi, "");
											setTyping(null);
										}
									}}
									placeholder="Type your answer"
									aria-label={`Your own answer to: ${a.question}`}
									style={{
										flex: "1 1 180px",
										minHeight: 38,
										borderRadius: 999,
										border: `1px solid ${own[qi] ? C.ink : C.field}`,
										padding: "0 14px",
										fontSize: 14,
										font: "inherit",
										outline: "none",
									}}
								/>
							) : (
								<button
									type="button"
									className="q-btn"
									onClick={() => setTyping(qi)}
									style={{
										border: `1px dashed ${C.field}`,
										background: "none",
										color: C.quiet,
										borderRadius: 999,
										padding: "0 14px",
										minHeight: 38,
										fontSize: 14,
										cursor: "pointer",
									}}
								>
									Type my own…
								</button>
							))}
					</div>
				</fieldset>
			))}
			{live && !instant && (
				<div
					style={{
						display: "flex",
						justifyContent: "flex-end",
						alignItems: "center",
						gap: 12,
						padding: "4px 0 12px",
					}}
				>
					{!ready && asks.length > 1 && (
						<span style={{ fontSize: 13, color: C.quiet }}>
							{answers.filter((x) => x.length).length} of {asks.length} answered
						</span>
					)}
					<button
						type="button"
						onClick={send}
						disabled={!ready}
						style={{
							border: 0,
							background: ready ? C.ink : C.wash,
							color: ready ? "var(--q-c-ffffff)" : C.faint,
							borderRadius: 10,
							padding: "0 18px",
							minHeight: 40,
							fontWeight: 600,
							fontSize: 14,
							cursor: ready ? "pointer" : "default",
						}}
					>
						{asks.length > 1 ? "Send answers" : "Send"}
					</button>
				</div>
			)}
		</section>
	);
}
