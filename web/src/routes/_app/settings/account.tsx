import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ErrorBox } from "#/components/form";
import { Avatar, C, RoleBadge } from "#/components/shell";
import { ApiError, api } from "#/lib/api";
import { type MeshLink, meshCode, meshStatus, meshUnlink } from "#/lib/mesh";
import {
	disablePush,
	enablePush,
	type PushState,
	pushState,
	testPush,
} from "#/lib/push";
import { ago } from "#/lib/server";
import { meQuery, useMe } from "#/lib/session";
import { setTheme, type ThemeChoice, useTheme } from "#/lib/theme";

// Matched to canvas QAccount ("6 · Settings").

export const Route = createFileRoute("/_app/settings/account")({
	component: Account,
});

// theme: keep-start (saved as the person's colour, so they stay plain)
const COLOURS = [
	"#c2337a",
	"#2b59ff",
	"#0f7a6b",
	"#f0a020",
	"#7a5cd6",
	"#27a35a",
	"#e2552d",
]; // theme: keep-end

const input = {
	font: "inherit",
	fontSize: 16,
	minHeight: 42,
	border: "1px solid var(--q-c-dcdcd6)",
	borderRadius: 10,
	padding: "0 12px",
	boxSizing: "border-box",
	background: "var(--q-c-ffffff)",
	color: C.ink,
} as const;
const quietBtn = {
	border: "1px solid var(--q-c-dcdcd6)",
	background: "var(--q-c-ffffff)",
	borderRadius: 10,
	padding: "0 14px",
	minHeight: 42,
	color: C.ink,
	fontSize: 15,
} as const;

function Row({
	label,
	children,
	hint,
}: {
	label: string;
	children: ReactNode;
	hint?: ReactNode;
}) {
	return (
		<div className="q-setting-row">
			<div style={{ fontWeight: 600, paddingTop: 8 }}>{label}</div>
			<div>
				{children}
				{hint && (
					<div
						style={{
							fontSize: 13,
							color: C.quiet,
							marginTop: 4,
							lineHeight: 1.45,
						}}
					>
						{hint}
					</div>
				)}
			</div>
		</div>
	);
}

function Account() {
	const me = useMe();
	const qc = useQueryClient();
	const kid = me.role === "kid";
	const [name, setName] = useState(me.display_name);
	const [color, setColor] = useState(me.color);
	const { data: aboutData } = useQuery({
		queryKey: ["about"],
		queryFn: api.about,
	});
	const [about, setAbout] = useState("");
	useEffect(() => {
		if (aboutData) setAbout(aboutData.about);
	}, [aboutData]);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [pwOpen, setPwOpen] = useState(false);
	const { data: chats } = useQuery({
		queryKey: ["chats", ""],
		queryFn: () => api.chats(""),
	});

	const dirty =
		name !== me.display_name ||
		color !== me.color ||
		about !== (aboutData?.about ?? "");

	async function save() {
		setBusy(true);
		setError(null);
		setSaved(false);
		try {
			if (name !== me.display_name || color !== me.color)
				await api.updateUser(me.id, { display_name: name, color });
			if (about !== (aboutData?.about ?? "")) await api.saveAbout(about);
			await qc.invalidateQueries({ queryKey: meQuery.queryKey });
			await qc.invalidateQueries({ queryKey: ["about"] });
			setSaved(true);
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<main
			style={{
				flex: 1,
				minWidth: 0,
				padding: "30px 40px",
				boxSizing: "border-box",
			}}
			className="q-pad"
		>
			<div
				className="q-unframe"
				style={{
					maxWidth: 860,
					background: "var(--q-c-ffffff)",
					border: `1px solid ${C.line}`,
					borderRadius: 18,
					padding: "8px 28px 20px",
				}}
			>
				<h1
					style={{
						margin: "18px 0 6px",
						fontSize: 36,
						lineHeight: 1.1,
						fontFamily: C.serif,
						fontWeight: 400,
					}}
				>
					My account
				</h1>

				<Row label="Name and colour">
					<div
						style={{
							display: "flex",
							gap: 14,
							alignItems: "center",
							flexWrap: "wrap",
						}}
					>
						<Avatar
							name={name || me.display_name}
							color={color}
							size={44}
							square
						/>
						<input
							aria-label="Display name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							style={{ ...input, width: 220 }}
						/>
						<fieldset
							aria-label="Colour"
							style={{
								display: "flex",
								gap: 8,
								flexWrap: "wrap",
								border: 0,
								margin: 0,
								padding: 0,
							}}
						>
							{COLOURS.map((c) => (
								<button
									key={c}
									type="button"
									aria-pressed={color === c}
									aria-label={`Colour ${c}`}
									onClick={() => setColor(c)}
									style={{
										width: 36,
										height: 36,
										borderRadius: 10,
										border: 0,
										background: c,
										boxShadow:
											color === c
												? `0 0 0 3px var(--q-c-ffffff),0 0 0 5px ${C.ink}`
												: undefined,
									}}
								/>
							))}
						</fieldset>
					</div>
				</Row>

				<Row
					label="Appearance"
					hint="Auto follows this device's light or dark setting. Saved on this device only, and changes straight away."
				>
					<ThemePicker />
				</Row>

				<Row
					label="Username"
					hint={
						kid
							? "A parent set up your username."
							: me.role === "admin"
								? "Usernames are set in Family accounts."
								: "Usernames are set by the admin in Family accounts."
					}
				>
					<div
						style={{
							display: "flex",
							gap: 10,
							alignItems: "center",
							flexWrap: "wrap",
						}}
					>
						<span
							style={{
								...input,
								display: "flex",
								alignItems: "center",
								width: 220,
								background: "var(--q-c-f7f7f5)",
								color: C.ink3,
							}}
						>
							{me.username}
						</span>
						<RoleBadge role={me.role} />
						<button
							type="button"
							onClick={() => setPwOpen((o) => !o)}
							className="q-btn"
							style={quietBtn}
						>
							Change password
						</button>
					</div>
					{pwOpen && (
						<PasswordForm min={kid ? 6 : 8} onDone={() => setPwOpen(false)} />
					)}
				</Row>

				<Row
					label="What Quill should know about you"
					hint="Added to every new chat. Only you can see it."
				>
					<textarea
						aria-label="About you"
						rows={3}
						value={about}
						maxLength={2000}
						onChange={(e) => setAbout(e.target.value)}
						placeholder={
							kid
								? "I like dinosaurs and drawing. I'm learning my times tables."
								: "I plan meals for a family of four. Keep weeknight recipes under 40 minutes."
						}
						style={{
							width: "100%",
							boxSizing: "border-box",
							font: "inherit",
							fontSize: 16,
							lineHeight: 1.5,
							border: "1px solid var(--q-c-dcdcd6)",
							borderRadius: 10,
							padding: "10px 12px",
							resize: "vertical",
						}}
					/>
				</Row>

				<Notifications />

				{!kid && <MeshRadio />}

				<Row
					label="Data"
					hint={
						chats
							? `${chats.length} ${chats.length === 1 ? "chat" : "chats"}, stored on the home server.`
							: undefined
					}
				>
					<div
						style={{
							display: "flex",
							gap: 10,
							flexWrap: "wrap",
							alignItems: "center",
						}}
					>
						<span style={{ fontSize: 14, color: C.quiet }}>
							Export and delete-everything arrive in a later update. You can
							delete single chats from the chat list.
						</span>
					</div>
				</Row>

				{error && (
					<div style={{ paddingTop: 18 }}>
						<ErrorBox>{error}</ErrorBox>
					</div>
				)}
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "center",
						paddingTop: 18,
						gap: 12,
					}}
				>
					<Link
						to="/signout"
						style={{
							color: "var(--q-c-5f5f5a)",
							minHeight: 40,
							display: "flex",
							alignItems: "center",
							textDecoration: "none",
							fontSize: 15,
						}}
					>
						Sign out
					</Link>
					<span style={{ display: "flex", alignItems: "center", gap: 12 }}>
						{saved && !dirty && (
							<span style={{ fontSize: 14, color: C.good }}>Saved</span>
						)}
						<button
							type="button"
							onClick={save}
							disabled={!dirty || busy}
							style={{
								border: 0,
								background: !dirty || busy ? "var(--q-c-8a8a85)" : C.ink,
								color: "var(--q-c-ffffff)",
								borderRadius: 10,
								padding: "0 18px",
								minHeight: 42,
								fontWeight: 600,
								fontSize: 15,
							}}
						>
							{busy ? "Saving…" : "Save changes"}
						</button>
					</span>
				</div>
			</div>
		</main>
	);
}

/** "Tell me when a reply is ready", for this device. */
function Notifications() {
	const [state, setState] = useState<PushState | null>(null);
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<string | null>(null);
	useEffect(() => {
		void pushState().then(setState);
	}, []);
	if (state === null || state === "unsupported") return null;

	async function toggle() {
		setBusy(true);
		setNote(null);
		try {
			setState(state === "on" ? await disablePush() : await enablePush());
		} catch (e) {
			setNote(
				e instanceof ApiError
					? e.message
					: "This device couldn't turn notifications on.",
			);
		} finally {
			setBusy(false);
		}
	}
	async function test() {
		setNote(null);
		const r = await testPush().catch(() => ({ sent: 0 }));
		setNote(
			r.sent ? "Sent. It should arrive in a moment." : "Nothing was sent.",
		);
	}

	const hint = {
		"needs-install":
			"On iPhone and iPad, add Quill to your Home Screen first (Share, then Add to Home Screen), then open it from there.",
		"needs-https":
			"Notifications need Quill to be opened over https (a secure address).",
		blocked:
			"Notifications are blocked for Quill. Allow them in this device's settings, then come back.",
		off: "Get a notification when Quill finishes a reply while you're away from the app. Just for this device.",
		on: "On for this device. You'll only hear from Quill when you're not looking at it.",
	}[state];
	const canToggle = state === "on" || state === "off";

	return (
		<Row label="Notifications" hint={note ?? hint}>
			<div
				style={{
					display: "flex",
					gap: 10,
					flexWrap: "wrap",
					alignItems: "center",
				}}
			>
				<button
					type="button"
					role="switch"
					aria-checked={state === "on"}
					disabled={!canToggle || busy}
					onClick={toggle}
					className="q-btn"
					style={{
						...quietBtn,
						display: "inline-flex",
						alignItems: "center",
						gap: 10,
						opacity: canToggle ? 1 : 0.5,
					}}
				>
					<span
						aria-hidden="true"
						style={{
							width: 34,
							height: 20,
							borderRadius: 999,
							background: state === "on" ? C.ink : "var(--q-c-d6d6d0)",
							position: "relative",
							transition: "background-color .2s",
							flex: "none",
						}}
					>
						<span
							style={{
								position: "absolute",
								top: 2,
								left: state === "on" ? 16 : 2,
								width: 16,
								height: 16,
								borderRadius: "50%",
								background: state === "on" ? C.surface : "#ffffff", // theme: keep (knob shows on both tracks)
								transition: "left .2s var(--q-ease)",
							}}
						/>
					</span>
					Tell me when a reply is ready
				</button>
				{state === "on" && (
					<button
						type="button"
						className="q-btn"
						style={quietBtn}
						onClick={test}
					>
						Send a test
					</button>
				)}
			</div>
		</Row>
	);
}

/** MeshChats: link a MeshCore radio, so this person can message Quill off-grid. */
function MeshRadio() {
	const qc = useQueryClient();
	const [code, setCode] = useState<{ code: string; until: number } | null>(
		null,
	);
	const [note, setNote] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const { data } = useQuery({
		queryKey: ["mesh"],
		queryFn: meshStatus,
		// While a code is showing, look for the new radio every few seconds.
		refetchInterval: code ? 4000 : false,
	});
	// The radios linked when the code was made, to spot the new one.
	const [known, setKnown] = useState<Set<string> | null>(null);

	useEffect(() => {
		if (!code || !data || !known) return;
		if (data.links.some((l) => !known.has(l.key))) {
			setCode(null);
			setNote("Linked. Send the Quill node a question any time.");
		} else if (Date.now() > code.until) {
			setCode(null);
			setNote("That code ran out. Get a new one when you're ready.");
		}
	}, [code, data, known]);

	if (!data?.enabled) return null;

	async function link() {
		setBusy(true);
		setNote(null);
		try {
			const r = await meshCode();
			setKnown(new Set(data?.links.map((l) => l.key)));
			setCode({ code: r.code, until: Date.now() + r.expires_in * 1000 });
		} catch (e) {
			setNote(e instanceof ApiError ? e.message : "Couldn't get a code.");
		} finally {
			setBusy(false);
		}
	}
	async function unlink(l: MeshLink) {
		setNote(null);
		try {
			await meshUnlink(l.key);
			await qc.invalidateQueries({ queryKey: ["mesh"] });
		} catch (e) {
			setNote(e instanceof ApiError ? e.message : "Couldn't unlink it.");
		}
	}

	const hint =
		note ??
		(code
			? "From your radio, send this code as a direct message to the Quill node. It works once, for 10 minutes."
			: "Message Quill from a MeshCore radio when there's no Wi-Fi or signal. Answers come back in one short message and appear in your chats here.");

	return (
		<Row label="Mesh radio" hint={hint}>
			<div style={{ display: "grid", gap: 10 }}>
				{data.links.map((l) => (
					<div
						key={l.key}
						style={{
							display: "flex",
							gap: 10,
							alignItems: "center",
							flexWrap: "wrap",
						}}
					>
						<span style={{ fontSize: 15 }}>
							Radio{" "}
							<span style={{ fontFamily: "ui-monospace, monospace" }}>
								{l.key}
							</span>
						</span>
						<span style={{ fontSize: 13, color: C.quiet }}>
							{l.last_heard
								? `last heard ${ago(l.last_heard)}`
								: `linked ${ago(l.linked_at)}`}
						</span>
						<button
							type="button"
							className="q-btn"
							style={{ ...quietBtn, minHeight: 36 }}
							onClick={() => unlink(l)}
							aria-label={`Unlink radio ${l.key}`}
						>
							Unlink
						</button>
					</div>
				))}
				{code ? (
					<output
						aria-live="polite"
						style={{
							display: "block",
							fontFamily: "ui-monospace, monospace",
							fontSize: 28,
							fontWeight: 600,
							letterSpacing: "0.15em",
							color: C.ink,
						}}
					>
						{code.code}
					</output>
				) : (
					<div>
						<button
							type="button"
							className="q-btn"
							style={quietBtn}
							onClick={link}
							disabled={busy}
						>
							{data.links.length ? "Link another radio" : "Link a radio"}
						</button>
					</div>
				)}
			</div>
		</Row>
	);
}

function PasswordForm({ min, onDone }: { min: number; onDone: () => void }) {
	const [current, setCurrent] = useState("");
	const [pw, setPw] = useState("");
	const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
	const [busy, setBusy] = useState(false);
	async function submit(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		setMsg(null);
		try {
			await api.changePassword({ current, new: pw });
			setMsg({
				ok: true,
				text: "Password changed. Your other devices have been signed out.",
			});
			setCurrent("");
			setPw("");
			setTimeout(onDone, 2500);
		} catch (err) {
			setMsg({
				ok: false,
				text: err instanceof ApiError ? err.message : "Something went wrong.",
			});
		} finally {
			setBusy(false);
		}
	}
	return (
		<form
			onSubmit={submit}
			style={{
				marginTop: 14,
				display: "flex",
				gap: 10,
				flexWrap: "wrap",
				alignItems: "flex-start",
			}}
		>
			<input
				type="password"
				aria-label="Current password"
				placeholder="Current password"
				autoComplete="current-password"
				value={current}
				onChange={(e) => setCurrent(e.target.value)}
				required
				style={{ ...input, width: 200 }}
			/>
			<input
				type="password"
				aria-label="New password"
				placeholder={`New password (${min}+ characters)`}
				autoComplete="new-password"
				minLength={min}
				value={pw}
				onChange={(e) => setPw(e.target.value)}
				required
				style={{ ...input, width: 240 }}
			/>
			<button
				type="submit"
				disabled={busy}
				style={{
					border: 0,
					background: C.ink,
					color: "var(--q-c-ffffff)",
					borderRadius: 10,
					padding: "0 16px",
					minHeight: 42,
					fontWeight: 600,
					fontSize: 15,
				}}
			>
				{busy ? "Saving…" : "Save password"}
			</button>
			{msg && (
				<p
					style={{
						flexBasis: "100%",
						margin: 0,
						fontSize: 14,
						color: msg.ok ? C.good : "var(--q-c-b42318)",
					}}
				>
					{msg.text}
				</p>
			)}
		</form>
	);
}

const THEMES: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
	{
		value: "light",
		label: "Light",
		icon: (
			<>
				<circle cx="12" cy="12" r="4" />
				<path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
			</>
		),
	},
	{
		value: "dark",
		label: "Dark",
		icon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
	},
	{
		value: "auto",
		label: "Auto",
		icon: (
			<>
				<circle cx="12" cy="12" r="8" />
				<path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
			</>
		),
	},
];

function ThemePicker() {
	const theme = useTheme();
	return (
		<div
			role="toolbar"
			aria-label="Appearance"
			style={{
				display: "inline-flex",
				gap: 4,
				padding: 4,
				borderRadius: 12,
				background: C.wash,
				border: `1px solid ${C.line}`,
			}}
		>
			{THEMES.map((t) => {
				const on = theme === t.value;
				return (
					<button
						key={t.value}
						type="button"
						aria-pressed={on}
						onClick={() => setTheme(t.value)}
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 8,
							border: 0,
							borderRadius: 9,
							padding: "0 16px",
							minHeight: 40,
							fontSize: 15,
							fontWeight: on ? 600 : 500,
							background: on ? C.surface : "transparent",
							color: on ? C.ink : C.quiet,
							boxShadow: on ? "0 1px 3px rgba(0,0,0,.12)" : undefined,
						}}
					>
						<svg
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							{t.icon}
						</svg>
						{t.label}
					</button>
				);
			})}
		</div>
	);
}
