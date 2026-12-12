import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	Outlet,
	useNavigate,
	useParams,
} from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
	C,
	Icon,
	MenuButton,
	Panel,
	PanelFooter,
	PanelHeading,
} from "#/components/shell";
import { api, type Chat } from "#/lib/api";
import { useMe } from "#/lib/session";
import { useAnyLive } from "#/lib/streams";

export const Route = createFileRoute("/_app/chat")({
	component: ChatLayout,
});

function ChatLayout() {
	const [narrow, setNarrow] = useState(false);
	const [open, setOpen] = useState(true);
	useEffect(() => {
		const mq = window.matchMedia("(max-width: 900px)");
		const apply = () => {
			setNarrow(mq.matches);
			setOpen(!mq.matches);
		};
		apply();
		mq.addEventListener("change", apply);
		return () => mq.removeEventListener("change", apply);
	}, []);
	const { chatId } = useParams({ strict: false }) as { chatId?: string };
	// biome-ignore lint/correctness/useExhaustiveDependencies: close the overlay after picking a chat
	useEffect(() => {
		if (narrow) setOpen(false);
	}, [chatId]);
	return (
		<>
			{open && (
				<div
					style={
						narrow
							? {
									position: "absolute",
									inset: "0 0 0 64px",
									zIndex: 30,
									display: "flex",
								}
							: { display: "flex" }
					}
				>
					<ChatsPanel />
					{narrow && (
						<button
							type="button"
							aria-label="Hide chats"
							onClick={() => setOpen(false)}
							style={{ flex: 1, border: 0, background: "rgba(23,24,29,.25)" }}
						/>
					)}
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
				{!open && (
					<button
						type="button"
						onClick={() => setOpen(true)}
						aria-label="Show chats"
						className="q-row"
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
					</button>
				)}
				<div
					style={{
						flex: 1,
						minHeight: 0,
						display: "flex",
						flexDirection: "column",
						paddingLeft: open ? 0 : 40,
					}}
				>
					<Outlet />
				</div>
			</div>
		</>
	);
}

function ChatsPanel() {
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
			title="Chats"
			action={
				<Link
					to="/chat"
					aria-label="New chat"
					style={{
						width: 36,
						height: 36,
						boxSizing: "border-box",
						border: "1px solid #e2e2dd",
						background: "#fff",
						borderRadius: 10,
						display: "grid",
						placeItems: "center",
					}}
				>
					{Icon.pen({ size: 16, width: 1.9 })}
				</Link>
			}
			footer={
				<PanelFooter>Private to {me.display_name} · saved at home</PanelFooter>
			}
		>
			{searching ? (
				<label
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						background: "#fff",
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
	const params = useParams({ strict: false }) as { chatId?: string };
	const active = params.chatId === chat.id;
	const busy = useAnyLive().has(chat.id);
	const [menu, setMenu] = useState(false);
	const [hover, setHover] = useState(false);
	const qc = useQueryClient();
	const navigate = useNavigate();

	async function rename() {
		setMenu(false);
		const title = window.prompt("Rename chat", chat.title);
		if (title?.trim()) {
			await api.updateChat(chat.id, { title });
			void qc.invalidateQueries({ queryKey: ["chats"] });
			void qc.invalidateQueries({ queryKey: ["chat", chat.id] });
		}
	}
	async function pin() {
		setMenu(false);
		await api.updateChat(chat.id, { pinned: !chat.pinned });
		void qc.invalidateQueries({ queryKey: ["chats"] });
	}
	async function remove() {
		setMenu(false);
		if (!window.confirm(`Delete "${chat.title}"? This can't be undone.`))
			return;
		await api.deleteChat(chat.id);
		qc.removeQueries({ queryKey: ["chat", chat.id] });
		void qc.invalidateQueries({ queryKey: ["chats"] });
		if (active) navigate({ to: "/chat" });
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
					background: active ? "#ececE8" : undefined,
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
				{busy ? (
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
			{menu && (
				<>
					<button
						type="button"
						aria-label="Close menu"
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
						style={{
							position: "absolute",
							right: 0,
							top: 34,
							zIndex: 20,
							width: 200,
							background: "#fff",
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							boxShadow: "0 12px 32px -12px rgba(0,0,0,.25)",
							padding: 6,
						}}
					>
						<MenuButton onClick={rename}>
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
						<MenuButton onClick={remove} danger>
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="#b42318"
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
