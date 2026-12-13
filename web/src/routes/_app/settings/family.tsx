import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "#/components/Dialog";
import { ErrorBox } from "#/components/form";
import { KidHours, TimeRequests, useKidLimits } from "#/components/KidTime";
import { Avatar, C, Icon, RoleBadge } from "#/components/shell";
import {
	ApiError,
	api,
	type HomeworkStyle,
	type Limits,
	type Role,
	type User,
} from "#/lib/api";
import { meQuery, useMe } from "#/lib/session";

// Matched to canvas QFamily ("6 · Settings").

export const Route = createFileRoute("/_app/settings/family")({
	beforeLoad: async ({ context }) => {
		const me = await context.queryClient.ensureQueryData(meQuery);
		if (me?.user.role === "kid") throw redirect({ to: "/settings/account" });
	},
	component: Family,
});

const STYLE_LABEL: Record<HomeworkStyle, string> = {
	hints: "Hints first",
	guided: "Guided steps",
	explain: "Explain fully",
};

const field = {
	font: "inherit",
	fontSize: 16,
	minHeight: 42,
	border: "1px solid var(--q-c-dcdcd6)",
	borderRadius: 10,
	padding: "0 10px",
	background: "var(--q-c-ffffff)",
	color: C.ink,
	boxSizing: "border-box",
	width: "100%",
} as const;
const quietBtn = {
	border: "1px solid var(--q-c-dcdcd6)",
	background: "var(--q-c-ffffff)",
	borderRadius: 10,
	padding: "0 14px",
	minHeight: 40,
	color: C.ink,
	fontSize: 14,
} as const;
const darkBtn = {
	border: 0,
	background: C.ink,
	color: "var(--q-c-ffffff)",
	borderRadius: 10,
	padding: "0 16px",
	minHeight: 40,
	fontWeight: 600,
	fontSize: 14,
} as const;

function lastSeen(t: number | null) {
	if (!t) return "Not yet";
	const d = new Date(t * 1000);
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const diff = (today.getTime() - d.setHours(0, 0, 0, 0)) / 86_400_000;
	if (diff <= 0) return "Today";
	if (diff === 1) return "Yesterday";
	if (diff < 7)
		return new Date(t * 1000).toLocaleDateString(undefined, {
			weekday: "short",
		});
	return new Date(t * 1000).toLocaleDateString(undefined, {
		day: "numeric",
		month: "short",
	});
}

function Family() {
	const me = useMe();
	const { data: users = [] } = useQuery({
		queryKey: ["users"],
		queryFn: api.users,
	});
	const [selected, setSelected] = useState<string | "new" | null>(null);
	const manageable = (u: User) =>
		me.role === "admin" || (me.role === "parent" && u.role === "kid");

	// biome-ignore lint/correctness/useExhaustiveDependencies: pick a default once the list loads
	useEffect(() => {
		if (selected === null && users.length) {
			const firstKid = users.find((u) => u.role === "kid" && manageable(u));
			setSelected(firstKid?.id ?? null);
		}
	}, [users]);

	const person = users.find((u) => u.id === selected);
	const cols = "2fr 1fr 1.2fr";

	return (
		<main
			style={{
				flex: 1,
				minWidth: 0,
				padding: "28px 36px",
				boxSizing: "border-box",
				display: "flex",
				flexDirection: "column",
				gap: 18,
			}}
			className="q-pad"
		>
			<div
				style={{
					display: "flex",
					alignItems: "flex-end",
					justifyContent: "space-between",
					gap: 16,
					flexWrap: "wrap",
				}}
			>
				<div>
					<h1
						style={{
							margin: 0,
							fontSize: 40,
							lineHeight: 1.05,
							fontFamily: C.serif,
							fontWeight: 400,
						}}
					>
						Family accounts
					</h1>
					<p style={{ margin: "6px 0 0", color: "var(--q-c-5f5f5a)" }}>
						Everyone signs in with their own username and password, and has
						their own private chats.
					</p>
				</div>
				<button
					type="button"
					onClick={() => setSelected("new")}
					style={{ ...darkBtn, minHeight: 42 }}
				>
					Add account
				</button>
			</div>

			<TimeRequests />

			<div
				style={{
					background: "var(--q-c-ffffff)",
					border: `1px solid ${C.line}`,
					borderRadius: 16,
					overflow: "hidden",
				}}
			>
				<div
					style={{
						display: "grid",
						gridTemplateColumns: cols,
						gap: 12,
						padding: "10px 18px",
						fontSize: 13,
						color: C.quiet,
						borderBottom: "1px solid var(--q-c-ecece7)",
					}}
				>
					<span>Account</span>
					<span>Last signed in</span>
					<span>Homework help</span>
				</div>
				{users.map((u, i) => {
					const can = manageable(u) && u.id !== me.id;
					const on = selected === u.id;
					const cells = (
						<>
							<span
								style={{
									display: "flex",
									alignItems: "center",
									gap: 10,
									minWidth: 0,
								}}
							>
								<Avatar
									name={u.display_name}
									color={u.color}
									size={34}
									square
								/>
								<span style={{ minWidth: 0 }}>
									<b style={{ fontWeight: 600 }}>{u.display_name}</b>{" "}
									<RoleBadge role={u.role} />
									{u.age && (
										<span style={{ color: C.quiet, fontSize: 13 }}>
											{" "}
											{u.age}
										</span>
									)}
									{u.must_change_password && (
										<span
											style={{
												display: "block",
												fontSize: 12,
												color: "var(--q-c-b45309)",
											}}
										>
											Hasn't picked a password yet
										</span>
									)}
								</span>
							</span>
							<span>{lastSeen(u.last_seen_at)}</span>
							<span style={{ color: u.role === "kid" ? C.ink : C.quiet }}>
								{u.role === "kid"
									? STYLE_LABEL[u.homework_style ?? "hints"]
									: "Not used"}
							</span>
						</>
					);
					const rowStyle = {
						display: "grid",
						gridTemplateColumns: cols,
						gap: 12,
						padding: "12px 18px",
						alignItems: "center",
						borderBottom:
							i < users.length - 1 ? "1px solid var(--q-c-f0f0ec)" : undefined,
						background: on ? "var(--q-c-fff4ef)" : undefined,
						width: "100%",
						textAlign: "left",
						border: 0,
						font: "inherit",
						color: C.ink,
					} as const;
					return can ? (
						<button
							key={u.id}
							type="button"
							onClick={() => setSelected(u.id)}
							aria-pressed={on}
							className={on ? undefined : "q-row"}
							style={{ ...rowStyle, borderBottom: rowStyle.borderBottom }}
						>
							{cells}
						</button>
					) : (
						<div key={u.id} style={rowStyle}>
							{cells}
						</div>
					);
				})}
			</div>

			<div
				className="q-cards"
				style={{ display: "flex", gap: 16, alignItems: "stretch" }}
			>
				<div
					style={{
						flex: 1,
						background: "var(--q-c-ffffff)",
						border: `1px solid ${C.line}`,
						borderRadius: 16,
						padding: "20px 22px",
						display: "flex",
						flexDirection: "column",
						gap: 14,
					}}
				>
					<div style={{ fontSize: 18, fontWeight: 600 }}>Who can see what</div>
					<Explain icon={Icon.lock({ size: 14, width: 2.2 })}>
						<b style={{ fontWeight: 600 }}>Private by default.</b> Each person's
						chats sit in their own folder on the server and never appear in
						anyone else's chat list.
					</Explain>
					<Explain
						icon={
							<svg
								width="14"
								height="14"
								viewBox="0 0 24 24"
								fill="none"
								stroke={C.ink}
								strokeWidth="2.2"
								strokeLinecap="round"
								aria-hidden="true"
							>
								<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
							</svg>
						}
					>
						<b style={{ fontWeight: 600 }}>Roles.</b> Admins look after
						everything, including the model. Parents add kids and set their
						homework help. Kids just chat.
					</Explain>
					<Explain icon={Icon.eye({ size: 14, width: 2.2 })}>
						<b style={{ fontWeight: 600 }}>
							Kids know when parents can read along.
						</b>{" "}
						Their chat screen says so. Reading kids' chats arrives in the
						parents' review update.
					</Explain>
				</div>
				<div
					style={{
						width: 470,
						maxWidth: "100%",
						flex: "none",
						background: "var(--q-c-ffffff)",
						border: `1px solid ${C.line}`,
						borderRadius: 16,
						padding: "20px 22px",
						display: "flex",
						flexDirection: "column",
						gap: 14,
						boxSizing: "border-box",
					}}
					className="q-side-card"
				>
					{selected === "new" ? (
						<AddPerson
							myRole={me.role}
							onDone={(id) => setSelected(id)}
							onCancel={() => setSelected(null)}
						/>
					) : person ? (
						<PersonSettings key={person.id} user={person} myRole={me.role} />
					) : (
						<p style={{ margin: "auto 0", color: C.quiet, lineHeight: 1.5 }}>
							{me.role === "admin"
								? "Pick someone above to change their settings, or add an account."
								: "Pick one of the kids above to change their settings, or add a kid's account."}
						</p>
					)}
				</div>
			</div>
		</main>
	);
}

function Explain({ icon, children }: { icon: ReactNode; children: ReactNode }) {
	return (
		<div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
			<span
				style={{
					width: 28,
					height: 28,
					borderRadius: 8,
					background: C.bubble,
					display: "grid",
					placeItems: "center",
					flex: "none",
				}}
			>
				{icon}
			</span>
			<span style={{ lineHeight: 1.5 }}>{children}</span>
		</div>
	);
}

function Label({
	children,
	htmlFor,
}: {
	children: ReactNode;
	htmlFor?: string;
}) {
	return (
		<label
			htmlFor={htmlFor}
			style={{ fontSize: 13, color: "var(--q-c-5f5f5a)", marginBottom: -8 }}
		>
			{children}
		</label>
	);
}

function PersonSettings({ user, myRole }: { user: User; myRole: Role }) {
	const qc = useQueryClient();
	const [name, setName] = useState(user.display_name);
	const [role, setRole] = useState<Role>(user.role);
	const [age, setAge] = useState(user.age ? String(user.age) : "");
	const [style, setStyle] = useState<HomeworkStyle>(
		user.homework_style ?? "hints",
	);
	const [reading, setReading] = useState<"reads" | "early" | "auto">(
		user.reading ?? "auto",
	);
	const [temp, setTemp] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [saved, setSaved] = useState(false);
	const kid = role === "kid";
	const savedKid = user.role === "kid";
	const { data: limitsData } = useKidLimits(user.id, savedKid);
	const [limits, setLimits] = useState<Limits | null>(null);
	useEffect(() => {
		if (limitsData && !limits) setLimits(limitsData.limits);
	}, [limitsData, limits]);

	async function save() {
		setBusy(true);
		setError(null);
		setSaved(false);
		try {
			await api.updateUser(user.id, {
				display_name: name,
				...(myRole === "admin" && role !== user.role ? { role } : {}),
				...(kid
					? { age: age ? Number(age) : null, homework_style: style, reading }
					: {}),
			});
			if (kid && savedKid && limits) {
				await api.saveLimits(user.id, limits);
				await qc.invalidateQueries({ queryKey: ["limits", user.id] });
			}
			await qc.invalidateQueries({ queryKey: ["users"] });
			setSaved(true);
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	}

	const [confirmReset, setConfirmReset] = useState(false);
	async function reset() {
		try {
			const r = await api.resetPassword(user.id);
			setTemp(r.temp_password);
			await qc.invalidateQueries({ queryKey: ["users"] });
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		}
	}

	return (
		<>
			<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
				<Avatar name={user.display_name} color={user.color} size={34} square />
				<span style={{ fontSize: 18, fontWeight: 600 }}>
					{user.display_name}'s settings
				</span>
			</div>
			<Label htmlFor="ps-name">Name</Label>
			<input
				id="ps-name"
				value={name}
				onChange={(e) => setName(e.target.value)}
				style={field}
			/>
			{myRole === "admin" && (
				<>
					<Label htmlFor="ps-role">Role</Label>
					<select
						id="ps-role"
						value={role}
						onChange={(e) => setRole(e.target.value as Role)}
						style={field}
					>
						<option value="admin">
							Admin · everything, including the model
						</option>
						<option value="parent">
							Parent · kids' accounts, simple settings
						</option>
						<option value="kid">Kid · chats with homework help</option>
					</select>
				</>
			)}
			{kid && (
				<>
					<Label htmlFor="ps-reading">Reading</Label>
					<select
						id="ps-reading"
						value={reading}
						onChange={(e) => setReading(e.target.value as typeof reading)}
						style={field}
					>
						<option value="auto">
							Decide from age (
							{(age ? Number(age) : 99) < 8
								? "just starting"
								: "reads on their own"}
							)
						</option>
						<option value="reads">Reads on their own · typing first</option>
						<option value="early">
							Just starting · talk and listen, big picture buttons
						</option>
					</select>
					<Label htmlFor="ps-style">Homework help</Label>
					<select
						id="ps-style"
						value={style}
						onChange={(e) => setStyle(e.target.value as HomeworkStyle)}
						style={field}
					>
						<option value="hints">
							Hints first, more help if they ask again
						</option>
						<option value="guided">
							Guided steps, one small question at a time
						</option>
						<option value="explain">
							Explain fully, then a practice question
						</option>
					</select>
					<div style={{ display: "flex", gap: 12 }}>
						<div
							style={{
								flex: 1,
								display: "flex",
								flexDirection: "column",
								gap: 6,
							}}
						>
							<label
								htmlFor="ps-age"
								style={{ fontSize: 13, color: "var(--q-c-5f5f5a)" }}
							>
								Age
							</label>
							<input
								id="ps-age"
								type="number"
								min={3}
								max={17}
								inputMode="numeric"
								value={age}
								onChange={(e) => setAge(e.target.value)}
								style={field}
							/>
						</div>
						<div style={{ flex: 2 }} />
					</div>
					{savedKid && limits && (
						<KidHours
							userId={user.id}
							name={name || user.display_name}
							value={limits}
							onChange={(l) => {
								setLimits(l);
								setSaved(false);
							}}
						/>
					)}
				</>
			)}
			{temp && (
				<div
					style={{
						background: "var(--q-c-f6f6f3)",
						borderRadius: 12,
						padding: "12px 14px",
						fontSize: 14,
						lineHeight: 1.5,
					}}
				>
					New first-time password for {user.display_name}:{" "}
					<code
						style={{
							fontFamily: C.mono,
							background: "var(--q-c-ffffff)",
							borderRadius: 6,
							padding: "2px 8px",
						}}
					>
						{temp}
					</code>
				</div>
			)}
			<ConfirmDialog
				open={confirmReset}
				onClose={() => setConfirmReset(false)}
				onConfirm={reset}
				title={`Reset ${user.display_name}'s password?`}
				body="They'll pick a new one when they next sign in, and their other devices will be signed out."
				confirm="Reset password"
			/>
			{error && <ErrorBox>{error}</ErrorBox>}
			<div
				style={{
					marginTop: "auto",
					display: "flex",
					justifyContent: "flex-end",
					alignItems: "center",
					gap: 8,
					flexWrap: "wrap",
				}}
			>
				{saved && (
					<span style={{ fontSize: 14, color: C.good, marginRight: "auto" }}>
						Saved
					</span>
				)}
				<button
					type="button"
					onClick={() => setConfirmReset(true)}
					className="q-btn"
					style={quietBtn}
				>
					Reset password
				</button>
				<button type="button" onClick={save} disabled={busy} style={darkBtn}>
					{busy ? "Saving…" : "Save"}
				</button>
			</div>
		</>
	);
}

function AddPerson({
	myRole,
	onDone,
	onCancel,
}: {
	myRole: Role;
	onDone: (id: string) => void;
	onCancel: () => void;
}) {
	const qc = useQueryClient();
	const [name, setName] = useState("");
	const [username, setUsername] = useState("");
	const [role, setRole] = useState<Role>(myRole === "admin" ? "parent" : "kid");
	const [age, setAge] = useState("");
	const [style, setStyle] = useState<HomeworkStyle>("hints");
	const [made, setMade] = useState<{
		user: User;
		temp_password: string;
	} | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			const r = await api.createUser({
				display_name: name,
				username,
				role,
				age: role === "kid" && age ? Number(age) : null,
				homework_style: role === "kid" ? style : null,
			});
			await qc.invalidateQueries({ queryKey: ["users"] });
			setMade(r);
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	}

	if (made) {
		return (
			<>
				<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
					<Avatar
						name={made.user.display_name}
						color={made.user.color}
						size={34}
						square
					/>
					<span style={{ fontSize: 18, fontWeight: 600 }}>
						{made.user.display_name} can sign in now
					</span>
				</div>
				<p style={{ margin: 0, lineHeight: 1.5, color: C.ink3 }}>
					Give them their username{" "}
					<b style={{ fontWeight: 600 }}>{made.user.username}</b> and this
					first-time password. They'll pick their own when they sign in.
				</p>
				<code
					style={{
						fontFamily: C.mono,
						fontSize: 22,
						background: C.wash,
						borderRadius: 10,
						padding: "12px 14px",
						textAlign: "center",
					}}
				>
					{made.temp_password}
				</code>
				<div
					style={{
						marginTop: "auto",
						display: "flex",
						justifyContent: "flex-end",
					}}
				>
					<button
						type="button"
						onClick={() => onDone(made.user.id)}
						style={darkBtn}
					>
						Done
					</button>
				</div>
			</>
		);
	}

	return (
		<form
			onSubmit={submit}
			style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}
		>
			<span style={{ fontSize: 18, fontWeight: 600 }}>Add an account</span>
			<div style={{ display: "flex", gap: 12 }}>
				<div
					style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}
				>
					<label
						htmlFor="ap-name"
						style={{ fontSize: 13, color: "var(--q-c-5f5f5a)" }}
					>
						Name
					</label>
					<input
						id="ap-name"
						value={name}
						onChange={(e) => setName(e.target.value)}
						required
						autoFocus
						style={field}
					/>
				</div>
				<div
					style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}
				>
					<label
						htmlFor="ap-user"
						style={{ fontSize: 13, color: "var(--q-c-5f5f5a)" }}
					>
						Username
					</label>
					<input
						id="ap-user"
						value={username}
						onChange={(e) => setUsername(e.target.value.toLowerCase())}
						placeholder={name.toLowerCase().replace(/[^a-z0-9]/g, "")}
						autoCapitalize="none"
						spellCheck={false}
						required
						style={field}
					/>
				</div>
			</div>
			{myRole === "admin" && (
				<>
					<Label htmlFor="ap-role">Role</Label>
					<select
						id="ap-role"
						value={role}
						onChange={(e) => setRole(e.target.value as Role)}
						style={field}
					>
						<option value="parent">Parent</option>
						<option value="kid">Kid</option>
						<option value="admin">Admin</option>
					</select>
				</>
			)}
			{role === "kid" && (
				<div style={{ display: "flex", gap: 12 }}>
					<div
						style={{
							flex: 1,
							display: "flex",
							flexDirection: "column",
							gap: 6,
						}}
					>
						<label
							htmlFor="ap-age"
							style={{ fontSize: 13, color: "var(--q-c-5f5f5a)" }}
						>
							Age
						</label>
						<input
							id="ap-age"
							type="number"
							min={3}
							max={17}
							inputMode="numeric"
							value={age}
							onChange={(e) => setAge(e.target.value)}
							style={field}
						/>
					</div>
					<div
						style={{
							flex: 2,
							display: "flex",
							flexDirection: "column",
							gap: 6,
						}}
					>
						<label
							htmlFor="ap-style"
							style={{ fontSize: 13, color: "var(--q-c-5f5f5a)" }}
						>
							Homework help
						</label>
						<select
							id="ap-style"
							value={style}
							onChange={(e) => setStyle(e.target.value as HomeworkStyle)}
							style={field}
						>
							<option value="hints">Hints first</option>
							<option value="guided">Guided steps</option>
							<option value="explain">Explain fully</option>
						</select>
					</div>
				</div>
			)}
			{error && <ErrorBox>{error}</ErrorBox>}
			<div
				style={{
					marginTop: "auto",
					display: "flex",
					justifyContent: "flex-end",
					gap: 8,
				}}
			>
				<button
					type="button"
					onClick={onCancel}
					className="q-btn"
					style={quietBtn}
				>
					Cancel
				</button>
				<button
					type="submit"
					disabled={busy || !name || !username}
					style={{ ...darkBtn, opacity: busy || !name || !username ? 0.5 : 1 }}
				>
					{busy ? "Adding…" : "Add account"}
				</button>
			</div>
		</form>
	);
}
