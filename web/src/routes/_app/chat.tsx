import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	Outlet,
	useNavigate,
	useParams,
} from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog, PromptDialog } from "#/components/Dialog";
import { MeshIcon } from "#/components/MeshRadio";
import {
	C,
	Icon,
	MenuButton,
	Panel,
	PanelFooter,
	PanelHeading,
} from "#/components/shell";
import { api, type Chat } from "#/lib/api";
import { useOpenArtifact } from "#/lib/artifacts";
import { names, useReads } from "#/lib/kids";
import { usePresence } from "#/lib/motion";
import { isQuick } from "#/lib/quick";
import { useMe } from "#/lib/session";
import { useAnyLive } from "#/lib/streams";
import { isEarlyReader } from "#/lib/voice";

export const Route = createFileRoute("/_app/chat")({
	component: ChatLayout,
});

function ChatLayout() {
	// Read the screen size up front: starting open and then closing made the
	// drawer slide away every time a phone came back to Chats.
	const [narrow, setNarrow] = useState(() => isNarrow());
	const me = useMe();
	// Kids just starting to read don't need a list of chat titles in the way.
	const early = isEarlyReader(me);
	const [open, setOpen] = useState(() => !isNarrow() && !early);
	useEffect(() => {
		const mq = window.matchMedia("(max-width: 900px)");
		const apply = () => {
			setNarrow(mq.matches);
			setOpen(!mq.matches && !early);
		};
		apply();
		mq.addEventListener("change", apply);
		return () => mq.removeEventListener("change", apply);
	}, [early]);
	// An artifact beside the chat needs the room: tuck the chat list away
	// while it's open, and put it back as it was when it closes.
	const artifact = useOpenArtifact();
	const listBefore = useRef<boolean | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: react to the artifact opening or closing only
	useEffect(() => {
		if (narrow) return;
		if (artifact && listBefore.current === null) {
			listBefore.current = open;
			setOpen(false);
		} else if (!artifact && listBefore.current !== null) {
			setOpen(listBefore.current);
			listBefore.current = null;
		}
	}, [!!artifact, narrow]);
	const { chatId } = useParams({ strict: false }) as { chatId?: string };
	// biome-ignore lint/correctness/useExhaustiveDependencies: close the overlay after picking a chat
	useEffect(() => {
		if (narrow) setOpen(false);
	}, [chatId]);
	const toggleIcon = (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke={C.quiet}
			strokeWidth="1.8"
			strokeLinecap="round"
			aria-hidden="true"
		>
			<rect x="3" y="4" width="18" height="16" rx="2" />
			<path d="M9 4v16" />
		</svg>
	);
	const quick = isQuick();
	return (
		<>
			{quick ? null : narrow ? (
				<div className="q-panel-sheet" data-open={open} inert={!open}>
					<ChatsPanel onHide={() => setOpen(false)} hideIcon={toggleIcon} />
					<button
						type="button"
						aria-label="Hide chats"
						tabIndex={-1}
						className="q-scrim"
						onClick={() => setOpen(false)}
					/>
				</div>
			) : (
				<div
					className="q-panel-wrap"
					data-open={open}
					inert={!open}
					style={{ width: open ? 236 : 0, display: "flex" }}
				>
					<ChatsPanel onHide={() => setOpen(false)} hideIcon={toggleIcon} />
				</div>
			)}
			<div
				style={{
					flex: 1,
					minWidth: 0,
					display: "flex",
					flexDirection: "column",
					position: "relative",
				}}
			>
				<button
					type="button"
					onClick={() => setOpen(true)}
					aria-label="Show chats"
					aria-hidden={open && !narrow}
					tabIndex={open && !narrow ? -1 : 0}
					className="q-row q-show-panel"
					data-hidden={open && !narrow}
					style={{
						position: "absolute",
						top: 8,
						left: 8,
						zIndex: 5,
						width: 40,
						height: 40,
						border: 0,
						background: "none",
						borderRadius: 10,
						display: "grid",
						placeItems: "center",
					}}
				>
					<span className="q-hide-phone" style={{ display: "grid" }}>
						{toggleIcon}
					</span>
					<svg
						className="q-show-phone"
						width="22"
						height="22"
						viewBox="0 0 24 24"
						fill="none"
						stroke={C.ink}
						strokeWidth="1.9"
						strokeLinecap="round"
						aria-hidden="true"
					>
						<path d="M4 7h16M4 12h16M4 17h10" />
					</svg>
				</button>
				<div
					className="q-main-shift"
					style={{
						flex: 1,
						minHeight: 0,
						display: "flex",
						flexDirection: "column",
						paddingLeft: open && !narrow ? 0 : 40,
					}}
				>
					<Outlet />
				</div>
			</div>
		</>
	);
}

function isNarrow() {
	return (
		typeof window !== "undefined" &&
		window.matchMedia("(max-width: 900px)").matches
	);
}

function ChatsPanel({
	onHide,
	hideIcon,
}: {
	onHide: () => void;
	hideIcon: ReactNode;
}) {
	const me = useMe();
	const [searching, setSearching] = useState(false);
	const [q, setQ] = useState("");
	const [debounced, setDebounced] = useState("");
	useEffect(() => {
		const t = setTimeout(() => setDebounced(q), 200);
		return () => clearTimeout(t);
	}, [q]);
	const { data: chats = [] } = useQuery({
		queryKey: ["chats", debounced],
		queryFn: () => api.chats(debounced),
	});
	const groups = useMemo(() => groupByDay(chats), [chats]);
	function closeSearch() {
		setQ("");
		setSearching(false);
	}

	return (
		<Panel
			brand
			title="Chats"
			action={
				<span style={{ display: "flex", gap: 6 }}>
					<button
						type="button"
						onClick={onHide}
						aria-label="Hide chats"
						className="q-row"
						style={{
							width: 36,
							height: 36,
							border: 0,
							background: "none",
							borderRadius: 10,
							display: "grid",
							placeItems: "center",
						}}
					>
						{hideIcon}
					</button>
					<Link
						to="/chat"
						search={{ new: true }}
						aria-label="New chat"
						className="q-btn"
						style={{
							width: 36,
							height: 36,
							boxSizing: "border-box",
							border: "1px solid var(--q-c-e2e2dd)",
							background: "var(--q-c-ffffff)",
							borderRadius: 10,
							display: "grid",
							placeItems: "center",
						}}
					>
						{Icon.pen({ size: 16, width: 1.9 })}
					</Link>
				</span>
			}
			footer={
				<PanelFooter>
					{me.role === "kid"
						? "Saved at home · Mom or Dad can read your chats"
						: `Private to ${me.display_name} · saved at home`}
				</PanelFooter>
			}
		>
			{searching ? (
				<label
					className="q-scale-in"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						background: "var(--q-c-ffffff)",
						border: `1px solid ${C.ink}`,
						color: C.quiet,
						borderRadius: 10,
						padding: "0 8px 0 12px",
						minHeight: 38,
						fontSize: 14,
					}}
				>
					{Icon.search({ size: 16, color: C.quiet })}
					<input
						autoFocus
						value={q}
						onChange={(e) => setQ(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Escape") closeSearch();
						}}
						placeholder="Search"
						aria-label="Search my chats"
						style={{
							flex: 1,
							minWidth: 0,
							border: 0,
							outline: "none",
							font: "inherit",
							fontSize: 14,
							background: "none",
							color: C.ink,
						}}
					/>
					<button
						type="button"
						aria-label="Close search"
						onClick={closeSearch}
						style={{
							border: 0,
							background: "none",
							padding: 4,
							display: "grid",
						}}
					>
						{Icon.close({ size: 14, color: C.quiet, width: 2 })}
					</button>
				</label>
			) : (
				<button
					type="button"
					onClick={() => setSearching(true)}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						border: 0,
						background: C.wash,
						color: C.quiet,
						borderRadius: 10,
						padding: "0 12px",
						minHeight: 38,
						fontSize: 14,
						textAlign: "left",
					}}
				>
					{Icon.search({ size: 16, color: C.quiet })}Search
				</button>
			)}
			{chats.length === 0 && (
				<p
					style={{
						fontSize: 13,
						color: C.quiet,
						padding: "16px 10px",
						margin: 0,
						lineHeight: 1.5,
					}}
				>
					{debounced ? "No chats match that." : "Your chats will show up here."}
				</p>
			)}
			{groups.map(([label, items]) => (
				<div key={label}>
					<PanelHeading>{label}</PanelHeading>
					{items.map((c) => (
						<ChatRow key={c.id} chat={c} />
					))}
				</div>
			))}
		</Panel>
	);
}

function ChatRow({ chat }: { chat: Chat }) {
	const kid = useMe().role === "kid";
	const readBy = useReads(kid)?.[chat.id];
	const params = useParams({ strict: false }) as { chatId?: string };
	const active = params.chatId === chat.id;
	const liveReply = useAnyLive().get(chat.id);
	const busy = !!liveReply;
	// A step waiting for the person's OK shows as "Needs you", not a dot.
	const waiting = !!liveReply?.approval;
	const [menu, setMenu] = useState(false);
	const [hover, setHover] = useState(false);
	const qc = useQueryClient();
	const navigate = useNavigate();

	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const pop = usePresence(menu, 160);
	async function saveTitle(title: string) {
		await api.updateChat(chat.id, { title });
		void qc.invalidateQueries({ queryKey: ["chats"] });
		void qc.invalidateQueries({ queryKey: ["chat", chat.id] });
	}
	async function pin() {
		setMenu(false);
		await api.updateChat(chat.id, { pinned: !chat.pinned });
		void qc.invalidateQueries({ queryKey: ["chats"] });
	}
	async function remove() {
		await api.deleteChat(chat.id);
		qc.removeQueries({ queryKey: ["chat", chat.id] });
		void qc.invalidateQueries({ queryKey: ["chats"] });
		if (active) navigate({ to: "/chat", search: { new: true } });
	}

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: hover only reveals the menu button, which is keyboard reachable
		<div
			onMouseEnter={() => setHover(true)}
			onMouseLeave={() => setHover(false)}
			style={{ position: "relative" }}
		>
			<Link
				to="/chat/$chatId"
				params={{ chatId: chat.id }}
				className={active ? undefined : "q-row"}
				style={{
					display: "flex",
					alignItems: "baseline",
					textDecoration: "none",
					gap: 8,
					padding: "8px 10px",
					borderRadius: 9,
					fontSize: 14,
					color: active ? C.ink : C.ink2,
					background: active ? "var(--q-accent-soft)" : undefined,
					fontWeight: active ? 600 : 400,
				}}
			>
				<span
					style={{
						flex: 1,
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
					}}
				>
					{chat.title}
				</span>
				{chat.via_mesh && (
					<span
						role="img"
						aria-label="Started on the mesh radio"
						title="Started on the mesh radio"
						style={{ alignSelf: "center", display: "grid", flex: "none" }}
					>
						<MeshIcon />
					</span>
				)}
				{readBy?.length ? (
					<span
						role="img"
						aria-label={`${names(readBy.map((r) => r.name))} read this`}
						title={`${names(readBy.map((r) => r.name))} read this`}
						style={{ alignSelf: "center", display: "grid", flex: "none" }}
					>
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke={C.quiet}
							strokeWidth="2"
							strokeLinecap="round"
							aria-hidden="true"
						>
							<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
							<circle cx="12" cy="12" r="3" />
						</svg>
					</span>
				) : null}
				{waiting ? (
					<span
						title="Quill is waiting for your OK"
						style={{
							fontSize: 11.5,
							fontWeight: 700,
							color: "var(--q-c-e7612a)",
							background: "var(--q-c-fdf0e3)",
							borderRadius: 999,
							padding: "2px 8px",
							alignSelf: "center",
							whiteSpace: "nowrap",
						}}
					>
						Needs you
					</span>
				) : busy ? (
					<span
						style={{
							width: 7,
							height: 7,
							borderRadius: "50%",
							background: C.good,
							alignSelf: "center",
						}}
					/>
				) : (
					<span
						className="q-row-time"
						style={{
							fontSize: 12,
							color: C.quiet,
							fontWeight: 400,
							visibility: hover || menu ? "hidden" : undefined,
						}}
					>
						{ago(chat.updated_at)}
					</span>
				)}
			</Link>
			<button
				type="button"
				onClick={() => setMenu((m) => !m)}
				aria-label={`Options for ${chat.title}`}
				className="q-row-more"
				style={{
					position: "absolute",
					right: 4,
					top: 4,
					width: 28,
					height: 28,
					border: 0,
					borderRadius: 7,
					background: "transparent",
					display: "grid",
					placeItems: "center",
					opacity: hover || menu ? 1 : 0,
				}}
				onFocus={() => setHover(true)}
			>
				{Icon.more({ size: 16, color: C.quiet, width: 2.4 })}
			</button>
			{pop.mounted && (
				<>
					<button
						type="button"
						aria-label="Close menu"
						tabIndex={-1}
						onClick={() => setMenu(false)}
						style={{
							position: "fixed",
							inset: 0,
							zIndex: 10,
							border: 0,
							background: "transparent",
							cursor: "default",
						}}
					/>
					<div
						className="q-pop"
						data-state={pop.state}
						style={{
							transformOrigin: "top right",
							position: "absolute",
							right: 0,
							top: 34,
							zIndex: 20,
							width: 200,
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							boxShadow: "0 12px 32px -12px rgba(0,0,0,.25)",
							padding: 6,
						}}
					>
						<MenuButton
							onClick={() => {
								setMenu(false);
								setRenaming(true);
							}}
						>
							{Icon.pen({ size: 16, color: C.quiet })}Rename
						</MenuButton>
						<MenuButton onClick={pin}>
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke={C.quiet}
								strokeWidth="1.8"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M12 17v5M9 3h6l-1 7 4 3H6l4-3z" />
							</svg>
							{chat.pinned ? "Unpin" : "Pin to top"}
						</MenuButton>
						<div style={{ height: 1, background: C.line, margin: "4px 6px" }} />
						<MenuButton
							onClick={() => {
								setMenu(false);
								setDeleting(true);
							}}
							danger
						>
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="var(--q-c-b42318)"
								strokeWidth="1.8"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
							</svg>
							Delete
						</MenuButton>
					</div>
				</>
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
		</div>
	);
}

/** "2h", "Mon", "3 Dec": the short times the canvas shows beside each chat. */
function ago(t: number) {
	const s = Date.now() / 1000 - t;
	if (s < 60) return "now";
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	if (s < 86400) return `${Math.floor(s / 3600)}h`;
	const d = new Date(t * 1000);
	if (s < 7 * 86400)
		return d.toLocaleDateString(undefined, { weekday: "short" });
	return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function groupByDay(chats: Chat[]): [string, Chat[]][] {
	const start = new Date();
	start.setHours(0, 0, 0, 0);
	const today = start.getTime() / 1000;
	const day = 86400;
	const buckets: Record<string, Chat[]> = {};
	const order = ["Pinned", "Today", "Yesterday", "Previous 7 days", "Earlier"];
	for (const c of chats) {
		const label = c.pinned
			? "Pinned"
			: c.updated_at >= today
				? "Today"
				: c.updated_at >= today - day
					? "Yesterday"
					: c.updated_at >= today - 7 * day
						? "Previous 7 days"
						: "Earlier";
		buckets[label] ??= [];
		buckets[label].push(c);
	}
	return order.filter((l) => buckets[l]).map((l) => [l, buckets[l]]);
}
