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
