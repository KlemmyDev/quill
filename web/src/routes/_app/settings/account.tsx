import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ErrorBox } from "#/components/form";
import { Avatar, C, RoleBadge } from "#/components/shell";
import { ApiError, api } from "#/lib/api";
import { meQuery, useMe } from "#/lib/session";

// Matched to canvas QAccount ("6 · Settings").

export const Route = createFileRoute("/_app/settings/account")({
	component: Account,
});

const COLOURS = [
	"#c2337a",
	"#2b59ff",
	"#0f7a6b",
	"#f0a020",
	"#7a5cd6",
	"#27a35a",
	"#e2552d",
];

const input = {
	font: "inherit",
	fontSize: 16,
	minHeight: 42,
	border: "1px solid #dcdcd6",
	borderRadius: 10,
	padding: "0 12px",
	boxSizing: "border-box",
	background: "#fff",
	color: C.ink,
} as const;
const quietBtn = {
	border: "1px solid #dcdcd6",
	background: "#fff",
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
				style={{
					maxWidth: 860,
					background: "#fff",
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
												? `0 0 0 3px #fff,0 0 0 5px ${C.ink}`
												: undefined,
									}}
								/>
							))}
						</fieldset>
					</div>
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
								background: "#f7f7f5",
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
							border: "1px solid #dcdcd6",
							borderRadius: 10,
							padding: "10px 12px",
							resize: "vertical",
						}}
					/>
				</Row>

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
							color: "#5f5f5a",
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
								background: !dirty || busy ? "#8a8a85" : C.ink,
								color: "#fff",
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
					color: "#fff",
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
						color: msg.ok ? C.good : "#b42318",
					}}
				>
					{msg.text}
				</p>
			)}
		</form>
	);
}
