/**
 * Questions Quill asks with tappable answers. The model writes them in its
 * reply as:
 *
 *   <ask question="Who is this for?" multiple>
 *   - Just me
 *   - The whole family
 *   </ask>
 *
 * The reply keeps the raw block (so the model sees what it asked); the chat
 * shows it as a card instead.
 */

export interface Ask {
	question: string;
	options: string[];
	multiple: boolean;
}

const BLOCK = /<ask\b([^>]*)>([\s\S]*?)<\/ask\s*>/gi;

function parseBlock(attrs: string, body: string): Ask | null {
	const question = (
		attrs.match(/question\s*=\s*"([^"]*)"/i)?.[1] ??
		attrs.match(/question\s*=\s*'([^']*)'/i)?.[1] ??
		""
	).trim();
	const options = body
		.split("\n")
		.map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
		.filter(Boolean)
		.filter((o) => !/^other\b/i.test(o))
		.slice(0, 6);
	if (!question || options.length === 0) return null;
	return {
		question,
		options: [...new Set(options)],
		multiple: /\bmultiple\b/i.test(attrs.replace(/"[^"]*"|'[^']*'/g, "")),
	};
}

/** A finished reply: its text without the blocks, and the questions in them. */
export function splitAsks(text: string): { text: string; asks: Ask[] } {
	const asks: Ask[] = [];
	const rest = text.replace(BLOCK, (_, attrs: string, body: string) => {
		const a = parseBlock(attrs, body);
		if (a && asks.length < 4) asks.push(a);
		return "";
	});
	return { text: rest.replace(/\n{3,}/g, "\n\n").trim(), asks };
}

/**
 * A reply still being written: hide finished blocks and any block (or
 * half-typed "<as…") still coming in. `pending` is true while one is.
 */
export function liveAsks(text: string): {
	text: string;
	asks: Ask[];
	pending: boolean;
} {
	const done = splitAsks(text);
	let t = done.text;
	let pending = false;
	const open = t.search(/<ask\b/i);
	if (open >= 0) {
		t = t.slice(0, open);
		pending = true;
	} else {
		const tail = t.match(/<a?s?k?$/i);
		if (tail?.index !== undefined && tail[0].length > 0)
			t = t.slice(0, tail.index);
	}
	return { text: t, asks: done.asks, pending };
}

/** What gets sent back when the person answers. */
export function answerText(asks: Ask[], answers: string[][]): string {
	if (asks.length === 1) return answers[0].join(", ");
	return asks
		.map((a, i) => `${a.question} ${answers[i].join(", ")}`)
		.join("\n");
}
