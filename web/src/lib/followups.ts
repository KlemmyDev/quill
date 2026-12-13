/**
 * Follow-up buttons under Quill's latest reply, picked from what the reply
 * actually is. No buttons is a fine answer: a greeting, a short reply, or a
 * reply that asks you something needs your words, not a shortcut.
 */
export type FollowUp = { label: string; ask: string };

const MAX = 3;

export function suggestFollowUps(
	reply: string,
	question: string,
	kid: boolean,
): FollowUp[] {
	const text = reply.trim();
	const prose = text.replace(/```[\s\S]*?```/g, " ");
	const words = prose.split(/\s+/).filter(Boolean).length;
	const lastLine =
		text
			.split("\n")
			.filter((l) => l.trim())
			.at(-1) ?? "";
	// Quill asked you something: answer it rather than reach for a button.
	if (/\?\s*\**\s*$/.test(lastLine.trim())) return [];

	const listItems = (prose.match(/^\s*([-*•]|\d+[.)])\s+/gm) ?? []).length;
	const hasList = listItems >= 2;
	const hasTable = /^\s*\|.+\|\s*$/m.test(prose);
	const hasCode = /```/.test(text);
	const paragraphs = prose.split(/\n\s*\n/).filter((p) => p.trim()).length;
	const about = `${question}\n${text}`;
	const out: FollowUp[] = [];
	const add = (label: string, ask: string) => {
		if (out.length < MAX && !out.some((f) => f.label === label))
			out.push({ label, ask });
	};

	if (kid) {
		if (words < 20) return [];
		if (words > 60)
			add("Explain it more simply", "Can you explain that more simply?");
		if (!/for example|e\.g\.|imagine/i.test(text))
			add("Give me an example", "Can you give me an example?");
		if (words > 40)
			add("Quiz me", "Can you ask me a question to check I understand?");
		return out;
	}

	if (words < 30 && !hasCode && !hasList) return [];

	// What it's about first: these are the ones that feel like they read it.
	if (/\b(recipe|ingredient|dinner|lunch|meal|bake|cook)/i.test(about))
		add("Shopping list", "Make a shopping list for that, grouped by aisle.");
	const writing = /\b(email|letter|message to|note to)\b/i.test(question);
	if (writing) {
		add("More formal", "Make that more formal.");
		add("Friendlier", "Make that warmer and friendlier.");
	}
	if (hasCode)
		add("Explain the code", "Explain how that code works, step by step.");
	if (
		hasList &&
		/\b(steps?|first|then|days?|week|monday|morning)\b/i.test(about)
	)
		add("Make a checklist", "Turn that into a checklist I can tick off.");
	if (
		(hasTable || (hasList && listItems >= 3)) &&
		/\b(ideas?|options?|suggest|recommend|which|best|compare)\b/i.test(question)
	)
		add("Which is best?", "Which of those would you pick, and why?");

	// Then the shape of the reply.
	if (words > 200) add("Shorter", "Make that shorter.");
	if (!hasList && !hasTable && paragraphs >= 2 && words > 80)
		add("As a list", "Put that as a short list.");
	if (words < 120 && !hasCode && !writing)
		add("More detail", "Go into more detail.");
	return out;
}
