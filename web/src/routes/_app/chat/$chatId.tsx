import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { ChatView } from "#/components/ChatView";
import { api } from "#/lib/api";

export const Route = createFileRoute("/_app/chat/$chatId")({
	component: ChatPage,
});

function ChatPage() {
	const { chatId } = Route.useParams();
	const { data } = useQuery({
		queryKey: ["chat", chatId],
		queryFn: () => api.chat(chatId),
	});
	// Search results and notifications link here; a project has its own page.
	const build = data?.chat.build_id;
	if (build)
		return (
			<Navigate to="/build/$buildId" params={{ buildId: build }} replace />
		);
	return <ChatView chatId={chatId} />;
}
