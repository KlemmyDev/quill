import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { BuildPanel, useBeside } from "#/components/BuildPanel";
import { ChatView } from "#/components/ChatView";
import { ConfirmDialog, Dialog, PromptDialog } from "#/components/Dialog";
import { PrimaryButton, SecondaryButton } from "#/components/form";
import { C, Icon, MenuButton } from "#/components/shell";
import { ApiError, api } from "#/lib/api";
import { type Build, buildsApi } from "#/lib/builds";
import { useEscape, usePresence } from "#/lib/motion";
import { useMe } from "#/lib/session";
import { useLiveReply } from "#/lib/streams";

export const Route = createFileRoute("/_app/build/$buildId")({
	component: BuildPage,
});

function BuildPage() {
	const { buildId } = Route.useParams();
	const q = useQuery({
		queryKey: ["build", buildId],
		queryFn: () => buildsApi.get(buildId),
	});
	if (q.isError)
		return (
			<main
				style={{
					flex: 1,
					display: "grid",
					placeItems: "center",
					padding: 32,
					textAlign: "center",
				}}
			>
				<div>
					<p style={{ fontFamily: C.serif, fontSize: 36, margin: "0 0 18px" }}>
						{q.error instanceof ApiError && q.error.status === 404
							? "That project isn't here."
							: "Couldn't open this project."}
					</p>
					<Link to="/build" style={{ color: C.ink, fontWeight: 600 }}>
						Back to Build
					</Link>
				</div>
			</main>
		);
	if (!q.data)
		return <main style={{ flex: 1, background: "var(--q-c-ffffff)" }} />;
	return <Project key={buildId} b={q.data} />;
}

function Project({ b }: { b: Build }) {
	const qc = useQueryClient();
	const me = useMe();
	const kid = me.role === "kid";
	const [version, setVersion] = useState(0);
	const [panel, setPanel] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const { reply } = useLiveReply(b.chat_id);
	const working = !!reply && reply.phase !== "error";
	const reload = () => qc.invalidateQueries({ queryKey: ["build", b.id] });

	// While Quill builds, look again as each file lands; the save to GitHub
	// finishes a little after the reply does.
	const steps = reply?.steps?.filter((s) => s.state === "done").length ?? 0;
	const was = useRef({ working, steps });
	// biome-ignore lint/correctness/useExhaustiveDependencies: only when the work moves on
	useEffect(() => {
		const before = was.current;
		was.current = { working, steps };
		if (before.working && !working) {
			setVersion((v) => v + 1);
			void reload();
			const t = setTimeout(reload, 5000);
			return () => clearTimeout(t);
		}
		if (steps > before.steps && b.empty) void reload();
	}, [working, steps]);

	return (
		<ChatView
			chatId={b.chat_id}
			build={{
				placeholder: b.empty
					? "Say what you want to make"
					: "Say what to change",
				onNewChat: () => void reload(),
				header: (
					<Bar
						b={b}
						kid={kid}
						working={working}
						error={error}
						setError={setError}
						onPanel={() => setPanel(true)}
						onChanged={async () => {
							setVersion((v) => v + 1);
							await reload();
						}}
					/>
				),
				aside: (
					<BuildPanel
						b={b}
						version={version}
						open={panel}
						onClose={() => setPanel(false)}
					/>
				),
			}}
		/>
	);
}

/** The project's bar: its name, Undo, Share (or Send for review for an app). */
function Bar({
	b,
	kid,
	working,
	error,
	setError,
	onPanel,
	onChanged,
}: {
	b: Build;
	kid: boolean;
	working: boolean;
	error: string | null;
	setError: (e: string | null) => void;
	onPanel: () => void;
	onChanged: () => Promise<void>;
}) {
	const beside = useBeside();
	const [busy, setBusy] = useState(false);
	const [sharing, setSharing] = useState(false);
	const app = b.kind === "app";
	const changes = useQuery({
		queryKey: ["buildChanges", b.id, 0],
		queryFn: () => buildsApi.changes(b.id),
		enabled: app,
		retry: false,
	});
	const canUndo = app ? changes.data?.can_undo : b.can_undo;
	const qc = useQueryClient();

	async function run(what: () => Promise<unknown>) {
		setBusy(true);
		setError(null);
		try {
			await what();
			if (app) await qc.invalidateQueries({ queryKey: ["buildChanges", b.id] });
			await onChanged();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "That didn't work.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="q-buildbar" style={{ flex: "none" }}>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 4,
					minHeight: 56,
					padding: "4px 10px",
					boxSizing: "border-box",
				}}
			>
				<Link
					to="/build"
					aria-label="Back to Build"
					title="Back to Build"
					className="q-row"
					style={{
						width: 40,
						height: 44,
						flex: "none",
						borderRadius: 12,
						display: "grid",
						placeItems: "center",
						transform: "rotate(90deg)",
					}}
				>
					{Icon.down({ size: 20, width: 2.1 })}
				</Link>
				<b
					title={b.name}
					style={{
						flex: 1,
						minWidth: 0,
						fontWeight: 600,
						fontSize: 16,
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
					}}
				>
					{b.name}
				</b>
				{!beside && (
					<BarButton onClick={onPanel} strong>
						{app ? "Changes" : "Preview"}
					</BarButton>
				)}
				<BarButton
					disabled={!canUndo || working || busy}
					onClick={() => void run(() => buildsApi.undo(b.id))}
					title="Take back the last change"
				>
					Undo
				</BarButton>
				{app ? (
					<ReviewButton
						b={b}
						disabled={working || busy || !changes.data?.files.length}
						run={run}
					/>
				) : (
					<BarButton
						disabled={!!b.empty}
						onClick={() => setSharing(true)}
						title="Show it to your family"
					>
						{b.share_state === "shared"
							? "Shared"
							: b.share_state === "pending"
								? "Asked"
								: "Share"}
					</BarButton>
				)}
				<More b={b} disabled={working} onChanged={onChanged} />
			</div>
			{(error || b.save_error) && (
				<p
					role="alert"
					style={{
						margin: "0 14px 8px",
						fontSize: 14,
						lineHeight: 1.45,
						color: "var(--q-c-b42318)",
					}}
				>
					{error ??
						`Your work is safe here, but it couldn't be saved to GitHub. ${b.save_error}`}
				</p>
			)}
			{!app && (
				<ShareDialog
					b={b}
					kid={kid}
					open={sharing}
					onClose={() => setSharing(false)}
					onChanged={onChanged}
				/>
			)}
		</div>
	);
}

function BarButton({
	children,
	onClick,
	disabled,
	title,
	strong,
}: {
	children: ReactNode;
	onClick: () => void;
	disabled?: boolean;
	title?: string;
	strong?: boolean;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			title={title}
			className="q-row"
			style={{
				flex: "none",
				minHeight: 44,
				padding: "0 10px",
				border: 0,
				borderRadius: 12,
				background: strong ? C.wash : "none",
				color: C.ink,
				font: "inherit",
				fontSize: 14.5,
				fontWeight: 600,
				cursor: disabled ? "default" : "pointer",
				opacity: disabled ? 0.4 : 1,
			}}
		>
			{children}
		</button>
	);
}

/** Rename, GitHub and delete, out of the way. */
function More({
	b,
	disabled,
	onChanged,
}: {
	b: Build;
	disabled: boolean;
	onChanged: () => Promise<void>;
}) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [open, setOpen] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const pop = usePresence(open, 160);
	useEscape(open, () => setOpen(false));
	return (
		<div style={{ position: "relative", flex: "none" }}>
			<button
				type="button"
				aria-label="More"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className="q-row"
				style={{
					width: 40,
					height: 44,
					border: 0,
					borderRadius: 12,
					background: "none",
					display: "grid",
					placeItems: "center",
				}}
			>
				{Icon.more({ size: 20, width: 2.4 })}
			</button>
			{pop.mounted && (
				<>
					<button
						type="button"
						aria-label="Close menu"
						tabIndex={-1}
						onClick={() => setOpen(false)}
						style={{
							position: "fixed",
							inset: 0,
							zIndex: 49,
							border: 0,
							background: "transparent",
							cursor: "default",
						}}
					/>
					<div
						className="q-pop"
						data-state={pop.state}
						style={{
							position: "absolute",
							right: 0,
							top: 46,
							zIndex: 50,
							width: 210,
							transformOrigin: "top right",
							background: "var(--q-c-ffffff)",
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							boxShadow: "0 12px 32px -12px rgba(0,0,0,.25)",
							padding: 6,
						}}
					>
						<MenuButton
							onClick={() => {
								setOpen(false);
								setRenaming(true);
							}}
						>
							Rename
						</MenuButton>
						{b.repo_url && (
							<MenuButton
								onClick={() => {
									setOpen(false);
									window.open(b.repo_url ?? "", "_blank", "noreferrer");
								}}
							>
								Open on GitHub
							</MenuButton>
						)}
						{!disabled && (
							<MenuButton
								danger
								onClick={() => {
									setOpen(false);
									setDeleting(true);
								}}
							>
								Delete
							</MenuButton>
						)}
					</div>
				</>
			)}
			<PromptDialog
				open={renaming}
				onClose={() => setRenaming(false)}
				title="Rename this project"
				label="Name"
				initial={b.name}
				onSave={async (name) => {
					await buildsApi.rename(b.id, name);
					await onChanged();
				}}
			/>
			<ConfirmDialog
				open={deleting}
				onClose={() => setDeleting(false)}
				title={`Delete ${b.name}?`}
				body={
					b.repo
						? "This deletes the project and its chat from Quill. The copy on GitHub stays."
						: "This deletes the project and its chat. You can't get them back."
				}
				confirm="Delete"
				danger
				onConfirm={async () => {
					await buildsApi.remove(b.id);
					void qc.invalidateQueries({ queryKey: ["builds"] });
					qc.removeQueries({ queryKey: ["chat", b.chat_id] });
					await navigate({ to: "/build" });
				}}
			/>
		</div>
	);
}

function ShareDialog({
	b,
	kid,
	open,
	onClose,
	onChanged,
}: {
	b: Build;
	kid: boolean;
	open: boolean;
	onClose: () => void;
	onChanged: () => Promise<void>;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const shared = b.share_state === "shared";
	const asked = b.share_state === "pending";
	async function run(what: () => Promise<unknown>) {
		setBusy(true);
		setError(null);
		try {
			await what();
			await onChanged();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "That didn't work.");
		} finally {
			setBusy(false);
		}
	}
	const link = `${window.location.origin}${b.page}`;
	return (
		<Dialog
			open={open}
			onClose={onClose}
			title={
				shared
					? "Shared with your family"
					: asked
						? "Waiting for a parent"
						: "Share with your family?"
			}
			actions={
				shared || asked ? (
					<>
						<SecondaryButton
							disabled={busy}
							onClick={() => void run(() => buildsApi.unshare(b.id))}
						>
							{shared ? "Stop sharing" : "Never mind"}
						</SecondaryButton>
						<PrimaryButton type="button" onClick={onClose}>
							Done
						</PrimaryButton>
					</>
				) : (
					<>
						<SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
						<PrimaryButton
							type="button"
							busy={busy}
							onClick={() => void run(() => buildsApi.share(b.id))}
						>
							{kid ? "Ask a parent" : "Share"}
						</PrimaryButton>
					</>
				)
			}
		>
			<p style={{ margin: 0, lineHeight: 1.5, color: C.ink3 }}>
				{shared
					? "Everyone in your family can open it from Build, and sees new changes as you make them."
					: asked
						? "A parent needs to say yes. Then your family can see it in Build."
						: kid
							? "A parent looks at it first. Then your family can open it from Build."
							: "Everyone in your family can open it from Build, and sees new changes as you make them."}
			</p>
			{shared && !kid && (
				<p
					style={{
						margin: "12px 0 0",
						lineHeight: 1.5,
						fontSize: 14,
						color: C.quiet,
					}}
				>
					<button
						type="button"
						onClick={async () => {
							try {
								await navigator.clipboard.writeText(link);
								setCopied(true);
							} catch {
								// Plain http pages can't copy; let them do it by hand.
								window.prompt("Copy this link", link);
							}
						}}
						style={{
							border: 0,
							background: "none",
							padding: 0,
							font: "inherit",
							fontWeight: 600,
							color: C.ink,
							textDecoration: "underline",
							cursor: "pointer",
						}}
					>
						{copied ? "Link copied" : "Copy the link"}
					</button>
					. It opens without signing in, for anyone who can reach your Quill.
					Stopping sharing turns the link off.
				</p>
			)}
			{error && (
				<p
					role="alert"
					style={{ margin: "12px 0 0", color: "var(--q-c-b42318)" }}
				>
					{error}
				</p>
			)}
		</Dialog>
	);
}

/** Apps: send the work to GitHub as a pull request; after it's merged, start over. */
function ReviewButton({
	b,
	disabled,
	run,
}: {
	b: Build;
	disabled: boolean;
	run: (what: () => Promise<unknown>) => Promise<void>;
}) {
	const [asking, setAsking] = useState(false);
	const chat = useQuery({
		queryKey: ["chat", b.chat_id],
		queryFn: () => api.chat(b.chat_id),
	});
	const r = b.review;
	if (r && r.state !== "open")
		return (
			<BarButton onClick={() => void run(() => buildsApi.again(b.id))}>
				{r.state === "merged" ? "Merged. Start the next" : "Closed. Start over"}
			</BarButton>
		);
	const first = chat.data?.messages.find((m) => m.role === "user")?.content;
	return (
		<>
			{r && (
				<a
					href={r.url}
					target="_blank"
					rel="noreferrer"
					style={{
						fontSize: 14,
						fontWeight: 600,
						color: C.ink,
						padding: "12px 6px",
						whiteSpace: "nowrap",
					}}
				>
					PR #{r.number}
				</a>
			)}
			<BarButton
				strong
				disabled={disabled}
				title="Send this work to GitHub as a pull request"
				onClick={() =>
					r ? void run(() => buildsApi.review(b.id, "Update")) : setAsking(true)
				}
			>
				{r ? "Update PR" : "Open PR"}
			</BarButton>
			<PromptDialog
				open={asking}
				onClose={() => setAsking(false)}
				title="Open a pull request"
				label="What changed?"
				save="Open PR"
				initial={(first ?? "").split("\n")[0].slice(0, 72)}
				onSave={(t) => run(() => buildsApi.review(b.id, t))}
			/>
		</>
	);
}
