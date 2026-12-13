/**
 * Memory note categories and their colours, shared by the chat chips, the
 * note popup and the "What Quill remembers" page.
 */
export type TopicStyle = {
	label: string;
	/** Text on the soft background. */
	ink: string;
	soft: string;
	line: string;
	/** Solid dot behind the chip's icon. */
	dot: string;
};

const t = (
	label: string,
	ink: string,
	soft: string,
	line: string,
	dot: string,
): TopicStyle => ({
	label,
	ink,
	soft,
	line,
	dot,
});

export const TOPICS: Record<string, TopicStyle> = {
	food: t(
		"Food",
		"var(--q-c-9a4a12)",
		"var(--q-c-fdf1e7)",
		"var(--q-c-f7dcc4)",
		"var(--q-c-e07a2e)",
	),
	school: t(
		"School",
		"var(--q-c-1d5fb8)",
		"var(--q-c-ebf3fd)",
		"var(--q-c-cfe1f8)",
		"var(--q-c-3b82d6)",
	),
	family: t(
		"Family",
		"var(--q-c-b0335b)",
		"var(--q-c-fdeef3)",
		"var(--q-c-f6d2de)",
		"var(--q-c-dc5a85)",
	),
	home: t(
		"Home",
		"var(--q-c-6b5a1e)",
		"var(--q-c-f8f4e3)",
		"var(--q-c-ebe2bd)",
		"var(--q-c-b89a2c)",
	),
	work: t(
		"Work",
		"var(--q-c-3d4a5c)",
		"var(--q-c-eef1f5)",
		"var(--q-c-d7dee8)",
		"var(--q-c-64748b)",
	),
	tech: t(
		"Tech",
		"var(--q-c-0e6f73)",
		"var(--q-c-e7f6f6)",
		"var(--q-c-c3e7e8)",
		"var(--q-c-1aa0a5)",
	),
	health: t(
		"Health",
		"var(--q-c-1f7a4d)",
		"var(--q-c-eaf7f0)",
		"var(--q-c-cdebd9)",
		"var(--q-c-2f9e6a)",
	),
	hobbies: t(
		"Hobbies",
		"var(--q-c-5b45b0)",
		"var(--q-c-f3effc)",
		"var(--q-c-e4dcf8)",
		"var(--q-c-7b61d1)",
	),
	travel: t(
		"Travel",
		"var(--q-c-0b6aa0)",
		"var(--q-c-e8f4fb)",
		"var(--q-c-c6e3f3)",
		"var(--q-c-1e93d0)",
	),
	money: t(
		"Money",
		"var(--q-c-5d7a12)",
		"var(--q-c-f2f8e4)",
		"var(--q-c-dcebbd)",
		"var(--q-c-84a92a)",
	),
	style: t(
		"How I like answers",
		"var(--q-c-8a3fa0)",
		"var(--q-c-f8edfb)",
		"var(--q-c-ecd3f3)",
		"var(--q-c-b05ccc)",
	),
	other: t(
		"Other",
		"var(--q-c-55575e)",
		"var(--q-c-f2f2f3)",
		"var(--q-c-e1e2e5)",
		"var(--q-c-8b8e96)",
	),
};

export function topicStyle(topic?: string | null): TopicStyle {
	return TOPICS[topic ?? ""] ?? TOPICS.other;
}

/** A small line icon per category (24×24 paths, drawn in white on the dot). */
export const TOPIC_ICON: Record<string, string> = {
	food: "M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 2-2 6 0 8v10M17 3v18",
	school: "M3 9l9-5 9 5-9 5-9-5zM7 11.5V16c3 2 7 2 10 0v-4.5",
	family:
		"M9 7a3 3 0 1 0 0 .1M17 8a2.5 2.5 0 1 0 0 .1M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M15 14.5c3 0 6 2 6 5.5",
	home: "M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-5h4v5",
	work: "M4 8h16v11H4zM9 8V5h6v3M4 13h16",
	tech: "M4 5h16v11H4zM8 20h8M12 16v4",
	health: "M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z",
	hobbies:
		"M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.7 6.7 19.6l1.1-6L3.4 9.4l6-.8z",
	travel: "M3 13l18-8-6 16-3-7-9-1z",
	money:
		"M12 3v18M16 7c-1-1.5-2.5-2-4-2-2.2 0-4 1.2-4 3s1.8 2.6 4 3 4 1.2 4 3-1.8 3-4 3c-1.8 0-3.2-.6-4-2",
	style: "M5 5h14v10H9l-4 4z",
	other: "M12 4a5 5 0 0 0-3 9v2h6v-2a5 5 0 0 0-3-9zM10 19h4",
};
