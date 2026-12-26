import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { Dialog } from "#/components/Dialog";
import { SecondaryButton } from "#/components/form";
import { C, Composer } from "#/components/shell";
import { ApiError, type Attachment, api } from "#/lib/api";
import {
	type BuildCard,
	buildsApi,
	type FamilyBuild,
	githubApi,
} from "#/lib/builds";
import { ago } from "#/lib/server";
import { useMe } from "#/lib/session";
import { startReply } from "#/lib/streams";

export const Route = createFileRoute("/_app/build/")({ component: BuildHome });

const IDEAS = {
	grownUp: [
		["A page for a party", "Make an invitation page for "],
		[
			"A chore chart",
			"Make a weekly chore chart for the family, with boxes to tick.",
		],
		["A small business site", "Make a website for my business. It's called "],
	],
	kid: [
		["A game", "Make a game where I catch falling stars."],
		["A page about my pet", "Make a page about my pet. My pet is "],
		["A quiz", "Make a quiz about space with 5 questions."],
	],
} as const;

function BuildHome() {
	const me = useMe();
	const kid = me.role === "kid";
	const qc = useQueryClient();
	const navigate = useNavigate();
	const q = useQuery({ queryKey: ["builds"], queryFn: buildsApi.list });
	const d = q.data;
	const [error, setError] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [picking, setPicking] = useState(false);
	// The same model choice as Chats.
	const [model, setModelState] = useState(
		() => localStorage.getItem("quill:model") ?? "",
	);
	const setModel = (ref: string) => {
		setModelState(ref);
		try {
			localStorage.setItem("quill:model", ref);
		} catch {}
	};

	const fail = (e: unknown) =>
		setError(e instanceof ApiError ? e.message : "Something went wrong.");

	async function open(b: { id: string; chat_id: string }) {
		if (model) await api.updateChat(b.chat_id, { model });
		void qc.invalidateQueries({ queryKey: ["builds"] });
		await navigate({ to: "/build/$buildId", params: { buildId: b.id } });
	}
	async function make(text: string, files: Attachment[] = []) {
		setError(null);
		try {
			const b = await buildsApi.create({ name: text });
			if (model) await api.updateChat(b.chat_id, { model });
			qc.setQueryData(["chat", b.chat_id], await api.chat(b.chat_id));
			void startReply(
				qc,
				b.chat_id,
				text,
				files.map((f) => f.id),
			);
			await open(b);
		} catch (e) {
			fail(e);
		}
	}

	return (
		<main
			className="q-page-in q-scroll"
			style={{
				flex: 1,
				minWidth: 0,
				overflowY: "auto",
				background: "var(--q-c-ffffff)",
			}}
		>
			<div
				className="q-build-home"
				style={{
					maxWidth: 720,
					margin: "0 auto",
					padding: "max(9vh, 40px) 24px 64px",
					display: "flex",
					flexDirection: "column",
					gap: 34,
				}}
			>
				<section>
					<h1
						style={{
							margin: "0 0 22px",
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: "clamp(34px, 8vw, 46px)",
							lineHeight: 1.08,
							textAlign: "center",
						}}
					>
						What do you want to make?
					</h1>
					{d && !d.can_build ? (
						<p style={{ textAlign: "center", color: C.quiet }}>
							Making things is turned off for you. Ask a parent.
						</p>
					) : (
						<>
							<Composer
								key={draft}
								initialText={draft}
								big
								autoFocus={!kid}
								placeholder="A website, a game, a page for the family…"
								model={{ value: model, onChange: setModel }}
								onSend={(t, f) => void make(t, f)}
							/>
							{error && (
								<p
									role="alert"
									style={{ color: "var(--q-c-b42318)", fontSize: 14 }}
								>
									{error}
								</p>
							)}
							<div
								style={{
									display: "flex",
									flexWrap: "wrap",
									justifyContent: "center",
									gap: 8,
									marginTop: 14,
								}}
							>
								{IDEAS[kid ? "kid" : "grownUp"].map(([label, prompt]) => (
									<button
										key={label}
										type="button"
										className="q-card"
										onClick={() =>
											prompt.endsWith(" ")
												? setDraft(prompt)
												: void make(prompt)
										}
										style={{
											minHeight: 44,
											padding: "0 16px",
											border: `1px solid ${C.line}`,
											borderRadius: 999,
											background: "var(--q-c-ffffff)",
											color: C.ink,
											font: "inherit",
											fontSize: 14.5,
										}}
									>
										{label}
									</button>
								))}
							</div>
						</>
					)}
				</section>

				{d && d.requests.length > 0 && (
					<Group title="Waiting for your OK">
						{d.requests.map((r) => (
							<Request key={r.id} r={r} />
						))}
					</Group>
				)}
				{d && d.mine.length > 0 && (
					<Group title="Yours">
						{d.mine.map((b) => (
							<Mine key={b.id} b={b} />
						))}
					</Group>
				)}
				{d && d.family.length > 0 && (
					<Group title="From your family">
						{d.family.map((f) => (
							<Row key={f.id}>
								<a
									href={f.page}
									target="_blank"
									rel="noreferrer"
									style={rowLink}
								>
									<Name name={f.name} sub={`By ${f.owner}`} />
								</a>
								{!kid && <StopSharing id={f.id} name={f.name} />}
							</Row>
						))}
					</Group>
				)}
				{q.isError && (
					<p role="alert" style={{ color: "var(--q-c-b42318)" }}>
						Couldn't load your projects.
					</p>
				)}
				{d && (d.admin || d.older > 0) && (
					<p
						style={{
							margin: 0,
							display: "flex",
							flexWrap: "wrap",
							gap: "8px 20px",
							fontSize: 14.5,
						}}
					>
						{d.admin &&
							(d.apps_ready ? (
								<button
									type="button"
									onClick={() => setPicking(true)}
									style={quietLink}
								>
									Work on an app from GitHub
								</button>
							) : (
								<Link to="/settings/github" style={quietLink}>
									Set up GitHub and coding
								</Link>
							))}
						{d.older > 0 && (
							<Link to="/code" style={quietLink}>
								Older Code projects
							</Link>
						)}
					</p>
				)}
			</div>
			<PickRepo
				open={picking}
				onClose={() => setPicking(false)}
				onPick={async (repo) => open(await buildsApi.create({ repo }))}
			/>
		</main>
	);
}

const rowLink = {
	flex: 1,
	minWidth: 0,
	padding: "12px 0",
	textDecoration: "none",
	color: C.ink,
} as const;
const quietLink = {
	border: 0,
	padding: "8px 0",
	background: "none",
	font: "inherit",
	fontWeight: 600,
	color: C.ink3,
	textDecoration: "underline",
	textUnderlineOffset: 3,
	cursor: "pointer",
} as const;
const small = {
	flex: "none",
	minHeight: 44,
	padding: "0 12px",
	border: 0,
	borderRadius: 12,
	background: "none",
	color: C.ink,
	font: "inherit",
	fontSize: 14,
	fontWeight: 600,
	cursor: "pointer",
} as const;

function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section>
			<h2 style={{ margin: "0 0 6px", fontSize: 16, fontWeight: 600 }}>
				{title}
			</h2>
			<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{children}</ul>
		</section>
	);
}

function Row({ children }: { children: ReactNode }) {
	return (
		<li
			style={{
				display: "flex",
				alignItems: "center",
				gap: 8,
				borderTop: `1px solid ${C.line}`,
			}}
		>
			{children}
		</li>
	);
}

function Name({ name, sub }: { name: string; sub: string }) {
	return (
		<>
			<b
				style={{
					display: "block",
					fontWeight: 600,
					overflow: "hidden",
					textOverflow: "ellipsis",
					whiteSpace: "nowrap",
				}}
			>
				{name}
			</b>
			<span style={{ fontSize: 14, color: C.quiet }}>{sub}</span>
		</>
	);
}

function Mine({ b }: { b: BuildCard }) {
	const where =
		b.kind === "app"
			? b.repo
			: b.share_state === "shared"
				? "Shared"
				: b.share_state === "pending"
					? "Waiting for a parent"
					: null;
	return (
		<Row>
			<Link to="/build/$buildId" params={{ buildId: b.id }} style={rowLink}>
				<Name
					name={b.name}
					sub={[where, `Changed ${ago(b.updated_at)}`]
						.filter(Boolean)
						.join(" · ")}
				/>
			</Link>
		</Row>
	);
}

/** A kid wants to share: look first, then yes or no. */
function Request({ r }: { r: FamilyBuild }) {
	const qc = useQueryClient();
	const [error, setError] = useState<string | null>(null);
	async function answer(what: Promise<unknown>) {
		try {
			await what;
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "That didn't work.");
		}
		void qc.invalidateQueries({ queryKey: ["builds"] });
	}
	return (
		<Row>
			<a href={r.page} target="_blank" rel="noreferrer" style={rowLink}>
				<Name
					name={r.name}
					sub={error ?? `${r.owner} wants to share this. Tap to look.`}
				/>
			</a>
			<button
				type="button"
				style={small}
				onClick={() => void answer(buildsApi.unshare(r.id))}
			>
				Not now
			</button>
			<button
				type="button"
				style={{ ...small, background: C.ink, color: "var(--q-c-ffffff)" }}
				onClick={() => void answer(buildsApi.approve(r.id))}
			>
				Yes, share
			</button>
		</Row>
	);
}

function StopSharing({ id, name }: { id: string; name: string }) {
	const qc = useQueryClient();
	return (
		<button
			type="button"
			aria-label={`Stop sharing ${name}`}
			style={{ ...small, color: C.quiet }}
			onClick={async () => {
				await buildsApi.unshare(id).catch(() => {});
				void qc.invalidateQueries({ queryKey: ["builds"] });
			}}
		>
			Stop sharing
		</button>
	);
}

function PickRepo({
	open,
	onClose,
	onPick,
}: {
	open: boolean;
	onClose: () => void;
	onPick: (repo: string) => Promise<void>;
}) {
	const q = useQuery({
		queryKey: ["githubRepos"],
		queryFn: githubApi.repos,
		enabled: open,
	});
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const message =
		error ??
		(q.isError
			? q.error instanceof ApiError
				? q.error.message
				: "Couldn't list your repositories."
			: null);
	return (
		<Dialog
			open={open}
			onClose={onClose}
			title="Which app?"
			actions={<SecondaryButton onClick={onClose}>Cancel</SecondaryButton>}
		>
			<p style={{ margin: "0 0 10px", color: C.quiet, lineHeight: 1.5 }}>
				Quill works on its own copy. Nothing changes on GitHub until you open a
				pull request.
			</p>
			{q.isPending && <p style={{ color: C.quiet }}>Loading…</p>}
			{message && (
				<p role="alert" style={{ color: "var(--q-c-b42318)" }}>
					{message}
				</p>
			)}
			<ul
				style={{
					listStyle: "none",
					margin: 0,
					padding: 0,
					maxHeight: "44vh",
					overflow: "auto",
				}}
			>
				{q.data?.repos.map((r) => (
					<li key={r.name}>
						<button
							type="button"
							className="q-row"
							disabled={!!busy}
							onClick={async () => {
								setBusy(r.name);
								setError(null);
								try {
									await onPick(r.name);
								} catch (e) {
									setError(
										e instanceof ApiError ? e.message : "That didn't work.",
									);
								} finally {
									setBusy(null);
								}
							}}
							style={{
								width: "100%",
								minHeight: 44,
								padding: "8px 10px",
								border: 0,
								borderRadius: 10,
								background: "none",
								color: C.ink,
								font: "inherit",
								textAlign: "left",
							}}
						>
							{r.name}
							{busy === r.name && (
								<span style={{ color: C.quiet }}> · Getting the code…</span>
							)}
						</button>
					</li>
				))}
			</ul>
			{q.data?.repos.length === 0 && (
				<p style={{ color: C.quiet }}>
					Quill's app can't see any repositories yet. Give it some on GitHub.
				</p>
			)}
		</Dialog>
	);
}
