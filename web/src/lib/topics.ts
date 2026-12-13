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
	food: t("Food", "#9a4a12", "#fdf1e7", "#f7dcc4", "#e07a2e"),
	school: t("School", "#1d5fb8", "#ebf3fd", "#cfe1f8", "#3b82d6"),
	family: t("Family", "#b0335b", "#fdeef3", "#f6d2de", "#dc5a85"),
	home: t("Home", "#6b5a1e", "#f8f4e3", "#ebe2bd", "#b89a2c"),
	work: t("Work", "#3d4a5c", "#eef1f5", "#d7dee8", "#64748b"),
	tech: t("Tech", "#0e6f73", "#e7f6f6", "#c3e7e8", "#1aa0a5"),
	health: t("Health", "#1f7a4d", "#eaf7f0", "#cdebd9", "#2f9e6a"),
	hobbies: t("Hobbies", "#5b45b0", "#f3effc", "#e4dcf8", "#7b61d1"),
	travel: t("Travel", "#0b6aa0", "#e8f4fb", "#c6e3f3", "#1e93d0"),
	money: t("Money", "#5d7a12", "#f2f8e4", "#dcebbd", "#84a92a"),
	style: t("How I like answers", "#8a3fa0", "#f8edfb", "#ecd3f3", "#b05ccc"),
	other: t("Other", "#55575e", "#f2f2f3", "#e1e2e5", "#8b8e96"),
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
