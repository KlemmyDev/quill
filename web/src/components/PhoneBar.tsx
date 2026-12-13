import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ConfirmDialog, PromptDialog } from "#/components/Dialog";
import { C, Icon } from "#/components/shell";
import { api, type Chat } from "#/lib/api";
import { useEscape, usePresence } from "#/lib/motion";

/**
 * Phones: the chat's top bar as small floating buttons over the conversation
 * (the chats button sits to the left, from the layout). The title opens the
 * chat's actions, as does the "more" button beside New chat.
 */
export function PhoneBar({
	chat,
	onMemory,
}: {
	chat?: Pick<Chat, "id" | "title" | "pinned">;
	/** Opens "Memory for this chat". */
	onMemory?: () => void;
}) {
	const [sheet, setSheet] = useState(false);
	const { data: status } = useQuery({
		queryKey: ["status"],
		queryFn: api.status,
		refetchInterval: 30_000,
		staleTime: 20_000,
	});
	const offline = status ? !status.model_ok : false;

	return (
		<div className="q-phonebar q-show-phone">
			<div className="q-phonebar-mid">
				{chat ? (
					<button
						type="button"
						className="q-glass q-phonebar-title"
						onClick={() => setSheet(true)}
						aria-haspopup="dialog"
						aria-label={`${chat.title}. Chat options`}
					>
						<span className="q-phonebar-text">{chat.title}</span>
						{Icon.down({ size: 14, color: C.quiet, width: 2.2 })}
					</button>
				) : (
					<span className="q-glass q-phonebar-title">
						<span className="q-phonebar-text">
							Quill{" "}
							<span style={{ fontWeight: 400, color: C.quiet }}>Auto</span>
						</span>
					</span>
				)}
				{offline && (
					<Link
						to="/settings/status"
						className="q-glass q-phonebar-offline"
						aria-label="The model is offline. See status"
						title="Model offline"
					>
						<span aria-hidden="true" />
					</Link>
				)}
			</div>
			{chat && (
				<div className="q-glass q-phonebar-group">
					<Link
						to="/chat"
						search={{ new: true }}
						aria-label="New chat"
						className="q-row q-phonebar-icon"
					>
						{Icon.pen({ size: 18, width: 1.9, color: C.ink })}
					</Link>
					<button
						type="button"
						aria-label="Chat options"
						aria-haspopup="dialog"
						className="q-row q-phonebar-icon"
						onClick={() => setSheet(true)}
					>
						{Icon.more({ size: 18, width: 2.4, color: C.ink })}
					</button>
				</div>
			)}
			{chat && (
				<ChatSheet
					chat={chat}
					open={sheet}
					onClose={() => setSheet(false)}
					onMemory={onMemory}
				/>
			)}
		</div>
	);
}

/** The chat's actions, as a sheet from the bottom of the screen. */
function ChatSheet({
	chat,
	open,
	onClose,
	onMemory,
}: {
	chat: Pick<Chat, "id" | "title" | "pinned">;
	open: boolean;
	onClose: () => void;
	onMemory?: () => void;
}) {
	const { mounted, state } = usePresence(open, 260);
	useEscape(open, onClose);
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);

	async function saveTitle(title: string) {
		await api.updateChat(chat.id, { title });
		void qc.invalidateQueries({ queryKey: ["chats"] });
		void qc.invalidateQueries({ queryKey: ["chat", chat.id] });
	}
	async function pin() {
		onClose();
		await api.updateChat(chat.id, { pinned: !chat.pinned });
		void qc.invalidateQueries({ queryKey: ["chats"] });
		void qc.invalidateQueries({ queryKey: ["chat", chat.id] });
	}
	async function remove() {
		await api.deleteChat(chat.id);
		qc.removeQueries({ queryKey: ["chat", chat.id] });
		void qc.invalidateQueries({ queryKey: ["chats"] });
		navigate({ to: "/chat", search: { new: true } });
	}

	return (
		<>
			{mounted && (
				<div className="q-action-sheet" data-state={state}>
					<button
						type="button"
						className="q-action-scrim"
						aria-label="Close"
						tabIndex={-1}
						onClick={onClose}
					/>
					<div
						className="q-action-panel"
						role="dialog"
						aria-modal="true"
						aria-label="Chat options"
					>
						<div className="q-action-grip" aria-hidden="true" />
						<div className="q-action-title">{chat.title}</div>
						<div className="q-action-group">
							{onMemory && (
								<SheetRow
									icon={<MemoryIcon />}
									onClick={() => {
										onClose();
										// After the sheet starts closing, so the memory sheet
										// doesn't take the tap that closed this one.
										setTimeout(onMemory, 60);
									}}
								>
									Memory for this chat
								</SheetRow>
							)}
							<SheetRow
								icon={Icon.pen({ size: 18, color: C.ink2 })}
								onClick={() => {
									onClose();
									setRenaming(true);
								}}
							>
								Rename
							</SheetRow>
							<SheetRow icon={<PinIcon />} onClick={pin}>
								{chat.pinned ? "Unpin" : "Pin to top"}
							</SheetRow>
						</div>
						<div className="q-action-group">
							<SheetRow
								danger
								icon={<TrashIcon />}
								onClick={() => {
									onClose();
									setDeleting(true);
								}}
							>
								Delete chat
							</SheetRow>
						</div>
					</div>
				</div>
			)}
			<PromptDialog
				open={renaming}
				onClose={() => setRenaming(false)}
				onSave={saveTitle}
				title="Rename chat"
				label="Chat name"
				initial={chat.title}
			/>
			<ConfirmDialog
				open={deleting}
				onClose={() => setDeleting(false)}
				onConfirm={remove}
				title="Delete this chat?"
				body={
					<>
						<b style={{ fontWeight: 600, color: C.ink }}>{chat.title}</b> and
						any files sent in it will be removed from the home server. This
						can't be undone.
					</>
				}
				confirm="Delete chat"
				danger
			/>
		</>
	);
}

function SheetRow({
	icon,
	children,
	onClick,
	danger,
}: {
	icon: ReactNode;
	children: ReactNode;
	onClick: () => void;
	danger?: boolean;
}) {
	return (
		<button
			type="button"
			className="q-row q-action-row"
			onClick={onClick}
			style={danger ? { color: "var(--q-c-b42318)" } : undefined}
		>
			<span className="q-action-icon">{icon}</span>
			{children}
		</button>
	);
}

const stroke = {
	width: 18,
	height: 18,
	viewBox: "0 0 24 24",
	fill: "none",
	strokeWidth: 1.8,
	strokeLinecap: "round",
	strokeLinejoin: "round",
} as const;

function PinIcon() {
	return (
		<svg {...stroke} stroke={C.ink2} aria-hidden="true">
			<path d="M12 17v5M9 3h6l-1 7 4 3H6l4-3z" />
		</svg>
	);
}

function TrashIcon() {
	return (
		<svg {...stroke} stroke="var(--q-c-b42318)" aria-hidden="true">
			<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
		</svg>
	);
}

function MemoryIcon() {
	return (
		<svg {...stroke} stroke={C.ink2} aria-hidden="true">
			<circle cx="12" cy="12" r="8" />
			<path d="M12 4a8 8 0 0 1 8 8h-8z" />
		</svg>
	);
}
