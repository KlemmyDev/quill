import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useId, useState } from "react";
import { Checkbox, ErrorBox } from "#/components/form";
import { Avatar, C, Icon, Mark, RoleBadge } from "#/components/shell";
import {
	ApiError,
	api,
	type HomeworkStyle,
	type Role,
	type ServerInfo,
	type User,
} from "#/lib/api";
import { meQuery, setupQuery } from "#/lib/session";

// First-time setup, matched to canvas rows "1 · First-time setup" (QSetup1, 2, 4, 5).

export const Route = createFileRoute("/setup")({
	beforeLoad: async ({ context }) => {
		const setup = await context.queryClient.ensureQueryData(setupQuery);
		if (setup.needs_admin) return { startStep: 0 };
		const me = await context.queryClient.ensureQueryData(meQuery);
		if (!me) throw redirect({ to: "/login" });
		if (me.setup_complete || me.user.role !== "admin")
			throw redirect({ to: "/" });
		return { startStep: 1 };
	},
	component: Setup,
});

const STEPS = [
	{ title: "Your account", sub: "The admin who looks after Quill" },
	{ title: "Connect the model", sub: "llama.cpp on this computer" },
	{ title: "Add your family", sub: "An account for each person" },
	{ title: "Ready to go", sub: "Open it on every device" },
];

function Setup() {
	const { startStep } = Route.useRouteContext();
	const [step, setStep] = useState(startStep);
	const [parallel, setParallel] = useState(3);
	return (
		<div
			className="q-setup"
			style={{
				minHeight: "100dvh",
				display: "flex",
				background: "var(--q-c-ffffff)",
			}}
		>
			<aside
				className="q-setup-side"
				style={{
					width: 340,
					flex: "none",
					background: C.paper,
					borderRight: `1px solid ${C.line3}`,
					flexDirection: "column",
					padding: "32px 22px",
					boxSizing: "border-box",
				}}
			>
				<span
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						padding: "0 12px",
					}}
				>
					<Mark size={24} />
					<span
						style={{
							fontFamily: C.sora,
							fontSize: 20,
							letterSpacing: "-.01em",
						}}
					>
						quill
					</span>
				</span>
				<h2
					style={{
						margin: "40px 12px 6px",
						fontFamily: C.serif,
						fontWeight: 400,
						fontSize: 36,
						lineHeight: 1.05,
					}}
				>
					Set up Quill
				</h2>
				<p
					style={{
						margin: "0 12px 24px",
						fontSize: 14,
						lineHeight: 1.5,
						color: C.quiet,
					}}
				>
					A few minutes. You only do this once.
				</p>
				<ol
					aria-label="Setup steps"
					style={{
						listStyle: "none",
						margin: 0,
						padding: 0,
						display: "flex",
						flexDirection: "column",
						gap: 4,
					}}
				>
					{STEPS.map((s, i) => {
						const current = i === step;
						const done = i < step;
						return (
							<li
								key={s.title}
								aria-current={current ? "step" : undefined}
								style={{
									display: "flex",
									gap: 12,
									alignItems: "center",
									padding: "10px 12px",
									borderRadius: 12,
									background: current ? "var(--q-c-ecece8)" : undefined,
								}}
							>
								<span
									style={{
										width: 30,
										height: 30,
										borderRadius: "50%",
										border: current
											? `2px solid ${C.ink}`
											: done
												? 0
												: `1px solid ${C.field}`,
										boxSizing: "border-box",
										display: "grid",
										placeItems: "center",
										fontSize: 13,
										fontWeight: current ? 600 : undefined,
										color: done
											? "var(--q-c-ffffff)"
											: current
												? C.ink
												: C.quiet,
										flex: "none",
										background: done
											? C.ink
											: current
												? "var(--q-c-ffffff)"
												: undefined,
									}}
								>
									{done
										? Icon.check({
												size: 14,
												color: "var(--q-c-ffffff)",
												width: 3,
											})
										: i + 1}
								</span>
								<span style={{ lineHeight: 1.3 }}>
									<span
										style={{
											display: "block",
											fontSize: 15,
											fontWeight: current ? 600 : 500,
											color: current || done ? C.ink : C.quiet,
										}}
									>
										{s.title}
									</span>
									<span style={{ fontSize: 13, color: C.quiet }}>{s.sub}</span>
								</span>
							</li>
						);
					})}
				</ol>
				<p
					style={{
						margin: "auto 12px 0",
						paddingTop: 24,
						fontSize: 13,
						lineHeight: 1.5,
						color: C.quiet,
						display: "flex",
						gap: 8,
					}}
				>
					{Icon.lock({ size: 14, color: C.quiet, width: 2 })}
					<span>Everything stays on this computer and your home network.</span>
				</p>
			</aside>
			<main
				key={step}
				className="q-setup-main q-rise"
				style={{
					flex: 1,
					minWidth: 0,
					display: "flex",
					flexDirection: "column",
					padding: "56px 96px 48px",
					boxSizing: "border-box",
				}}
			>
				<div
					style={{
						maxWidth: 700,
						width: "100%",
						display: "flex",
						flexDirection: "column",
						flex: 1,
						minHeight: 0,
					}}
				>
					<span
						style={{
							fontSize: 13,
							fontWeight: 600,
							color: C.quiet,
							letterSpacing: ".04em",
							textTransform: "uppercase",
						}}
					>
						Step {step + 1} of {STEPS.length}
					</span>
					{step === 0 && (
						<>
							<AdminStep onDone={() => setStep(1)} />
							<MoveIn />
						</>
					)}
					{step === 1 && (
						<ModelStep
							onDone={(p) => {
								setParallel(p);
								setStep(2);
							}}
						/>
					)}
					{step === 2 && (
						<FamilyStep onBack={() => setStep(1)} onDone={() => setStep(3)} />
					)}
					{step === 3 && (
						<ReadyStep parallel={parallel} onBack={() => setStep(2)} />
					)}
				</div>
			</main>
		</div>
	);
}

// ---------- shared bits ----------

function Heading({ title, sub }: { title: string; sub: string }) {
	return (
		<>
			<h1
				style={{
					margin: "10px 0 10px",
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: 48,
					lineHeight: 1.05,
				}}
			>
				{title}
			</h1>
			<p
				style={{
					margin: "0 0 30px",
					fontSize: 17,
					lineHeight: 1.5,
					color: C.ink3,
				}}
			>
				{sub}
			</p>
		</>
	);
}

const fieldInput: CSSProperties = {
	flex: 1,
	minWidth: 0,
	border: `1px solid ${C.field}`,
	borderRadius: 10,
	padding: "0 14px",
	minHeight: 46,
	fontFamily: "inherit",
	fontSize: 16,
	color: C.ink,
	background: "var(--q-c-ffffff)",
	boxSizing: "border-box",
	width: "100%",
};

function Field({
	label,
	children,
	hint,
}: {
	label: string;
	children: (id: string) => ReactNode;
	hint?: ReactNode;
}) {
	const id = useId();
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 6,
				flex: 1,
				minWidth: 0,
			}}
		>
			<label htmlFor={id} style={{ fontSize: 14, fontWeight: 600 }}>
				{label}
			</label>
			<div style={{ display: "flex", gap: 8 }}>{children(id)}</div>
			{hint && (
				<span style={{ fontSize: 13, color: C.quiet, lineHeight: 1.45 }}>
					{hint}
				</span>
			)}
		</div>
	);
}

function Row({ children }: { children: ReactNode }) {
	return (
		<div className="q-setup-row" style={{ display: "flex", gap: 16 }}>
			{children}
		</div>
	);
}

function Note({ children }: { children: ReactNode }) {
	return (
		<div
			style={{
				background: "var(--q-c-f6f6f3)",
				borderRadius: 14,
				padding: "16px 18px",
				fontSize: 14,
				lineHeight: 1.5,
				color: C.ink3,
			}}
		>
			{children}
		</div>
	);
}

const btnBase: CSSProperties = {
	display: "flex",
	alignItems: "center",
	justifyContent: "center",
	gap: 8,
	borderRadius: 10,
	minHeight: 48,
	fontSize: 15,
	fontWeight: 600,
};

function Footer({
	onBack,
	next,
	busy,
	disabled,
	nextType = "submit",
	onNext,
}: {
	onBack?: () => void;
	next: string;
	busy?: boolean;
	disabled?: boolean;
	nextType?: "submit" | "button";
	onNext?: () => void;
}) {
	return (
		<div
			style={{
				marginTop: "auto",
				paddingTop: 24,
				display: "flex",
				justifyContent: "space-between",
				alignItems: "center",
			}}
		>
			{onBack ? (
				<button
					type="button"
					onClick={onBack}
					className="q-btn"
					style={{
						...btnBase,
						border: `1px solid ${C.field}`,
						background: "var(--q-c-ffffff)",
						color: C.ink,
						padding: "0 20px",
					}}
				>
					Back
				</button>
			) : (
				<span />
			)}
			<button
				type={nextType}
				onClick={onNext}
				disabled={disabled || busy}
				style={{
					...btnBase,
					border: 0,
					background: disabled || busy ? "var(--q-c-8a8a85)" : C.ink,
					color: "var(--q-c-ffffff)",
					padding: "0 22px",
				}}
			>
				{busy ? "One moment…" : next}
			</button>
		</div>
	);
}

// ---------- step 1 ----------

function AdminStep({ onDone }: { onDone: () => void }) {
	const qc = useQueryClient();
	const [name, setName] = useState("");
	const [username, setUsername] = useState("");
	const [pw, setPw] = useState("");
	const [pw2, setPw2] = useState("");
	const [remember, setRemember] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const mismatch = pw2.length > 0 && pw !== pw2;

	async function submit(e: React.FormEvent) {
		e.preventDefault();
		if (pw !== pw2) return setError("The two passwords don't match.");
		setBusy(true);
		setError(null);
		try {
			await api.createAdmin({
				display_name: name,
				username,
				password: pw,
				remember,
			});
			await qc.invalidateQueries();
			onDone();
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
			setBusy(false);
		}
	}

	return (
		<form
			onSubmit={submit}
			style={{ display: "flex", flexDirection: "column", flex: 1 }}
		>
			<Heading
				title="Welcome to Quill"
				sub="First, make the admin account. The admin adds family members, connects the model and looks after the settings."
			/>
			<div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
				<Row>
					<Field label="Your name">
						{(id) => (
							<input
								id={id}
								value={name}
								onChange={(e) => setName(e.target.value)}
								placeholder="Dad"
								autoComplete="name"
								required
								autoFocus
								style={fieldInput}
							/>
						)}
					</Field>
					<Field label="Username">
						{(id) => (
							<input
								id={id}
								value={username}
								onChange={(e) => setUsername(e.target.value.toLowerCase())}
								placeholder="dad"
								autoComplete="username"
								autoCapitalize="none"
								spellCheck={false}
								required
								style={fieldInput}
							/>
						)}
					</Field>
				</Row>
				<Row>
					<Field label="Password" hint="At least 8 characters.">
						{(id) => (
							<input
								id={id}
								type="password"
								value={pw}
								onChange={(e) => setPw(e.target.value)}
								autoComplete="new-password"
								minLength={8}
								required
								style={fieldInput}
							/>
						)}
					</Field>
					<Field
						label="Confirm password"
						hint={
							mismatch ? (
								<span style={{ color: "var(--q-c-b42318)" }}>
									These don't match yet.
								</span>
							) : undefined
						}
					>
						{(id) => (
							<input
								id={id}
								type="password"
								value={pw2}
								onChange={(e) => setPw2(e.target.value)}
								autoComplete="new-password"
								required
								style={{
									...fieldInput,
									borderColor: mismatch ? "var(--q-c-b42318)" : C.field,
								}}
							/>
						)}
					</Field>
				</Row>
				<Checkbox checked={remember} onChange={setRemember}>
					Keep me signed in on this computer
				</Checkbox>
				{error ? (
					<ErrorBox>{error}</ErrorBox>
				) : (
					<Note>
						You can make an account for your partner in step 3, as a parent or a
						second admin.
					</Note>
				)}
			</div>
			<Footer
				next="Create account"
				busy={busy}
				disabled={!name || !username || pw.length < 8 || pw !== pw2}
			/>
		</form>
	);
}

// ---------- step 2 ----------

function ModelStep({ onDone }: { onDone: (parallel: number) => void }) {
	const [url, setUrl] = useState("http://127.0.0.1:8080");
	const [apiKey, setApiKey] = useState("");
	const [hasKey, setHasKey] = useState(false);
	const [info, setInfo] = useState<ServerInfo | null>(null);
	const [testing, setTesting] = useState(false);
	const [parallel, setParallel] = useState(3);
	const [model, setModel] = useState("");
	const [ctx, setCtx] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: load saved settings once
	useEffect(() => {
		api.modelSettings().then((m) => {
			setUrl(m.base_url);
			setHasKey(m.has_api_key);
			setParallel(m.parallel);
			setModel(m.model);
			setCtx(m.ctx_size);
			void test(m.base_url);
		});
	}, []);

	async function test(u = url) {
		setTesting(true);
		try {
			const r = await api.testModel(u, apiKey.trim() || undefined);
			setInfo(r);
			if (r.reachable) {
				if (r.total_slots) setParallel(Math.min(4, r.total_slots));
				if (r.ctx_per_slot && r.total_slots)
					setCtx(r.ctx_per_slot * r.total_slots);
				if (r.models.length > 0) setModel((m) => m || r.models[0]);
			}
		} catch (err) {
			setInfo({
				reachable: false,
				models: [],
				ctx_per_slot: null,
				total_slots: null,
				tools_ready: null,
				needs_key: false,
				error: err instanceof ApiError ? err.message : "Test failed.",
			});
		} finally {
			setTesting(false);
		}
	}

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await api.saveModelSettings({
				base_url: url,
				model,
				parallel,
				ctx_size: ctx,
				api_key: apiKey.trim() || undefined,
			});
			onDone(parallel);
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
			setBusy(false);
		}
	}

	const perChat = ctx ? Math.floor(ctx / parallel) : null;
	const words = ["", "One chat", "Two chats", "Three chats", "Four chats"][
		parallel
	];
	const slotMismatch =
		info?.reachable && info.total_slots && info.total_slots !== parallel;

	return (
		<form
			onSubmit={save}
			style={{ display: "flex", flexDirection: "column", flex: 1 }}
		>
			<Heading
				title="Connect the model"
				sub={
					info?.reachable
						? "Quill talks to llama.cpp running on this computer. It found it at the usual address."
						: "Quill talks to llama.cpp running on this computer. Check the address, then test it."
				}
			/>
			<div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
				<Field label="llama.cpp address">
					{(id) => (
						<>
							<input
								id={id}
								value={url}
								onChange={(e) => setUrl(e.target.value)}
								spellCheck={false}
								autoCapitalize="none"
								style={{ ...fieldInput, fontFamily: C.mono, fontSize: 14 }}
							/>
							<button
								type="button"
								onClick={() => test()}
								disabled={testing}
								className="q-btn"
								style={{
									border: `1px solid ${C.field}`,
									background: "var(--q-c-ffffff)",
									borderRadius: 10,
									padding: "0 16px",
									minHeight: 46,
									fontSize: 15,
									fontWeight: 600,
									color: C.ink,
									whiteSpace: "nowrap",
								}}
							>
								{testing ? "Testing…" : info ? "Test again" : "Test"}
							</button>
						</>
					)}
				</Field>

				<Field
					label="API key (optional)"
					hint={
						hasKey && !apiKey
							? "A key is saved. Type a new one to replace it."
							: "Only needed if llama-server was started with --api-key."
					}
				>
					{(id) => (
						<input
							id={id}
							type="password"
							value={apiKey}
							onChange={(e) => setApiKey(e.target.value)}
							onBlur={() => apiKey.trim() && void test()}
							placeholder={hasKey ? "••••••••••••" : ""}
							autoComplete="off"
							spellCheck={false}
							autoCapitalize="none"
							aria-invalid={info?.needs_key || undefined}
							style={{
								...fieldInput,
								fontFamily: C.mono,
								fontSize: 14,
								borderColor: info?.needs_key ? "var(--q-c-b42318)" : undefined,
							}}
						/>
					)}
				</Field>

				{info?.reachable && (
					<div
						style={{
							background: "var(--q-c-eef7f1)",
							borderRadius: 14,
							padding: "16px 20px 6px",
						}}
					>
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 10,
								fontSize: 16,
								fontWeight: 600,
								color: C.good,
								paddingBottom: 10,
							}}
						>
							<span
								style={{
									width: 24,
									height: 24,
									borderRadius: "50%",
									background: C.good,
									display: "grid",
									placeItems: "center",
								}}
							>
								{Icon.check({ size: 13, color: "var(--q-c-ffffff)", width: 3 })}
							</span>
							Connected
						</div>
						<InfoRow k="Server" v="llama.cpp" />
						<InfoRow
							k="Model"
							v={
								info.models.length > 1 ? (
									<ModelPicker
										models={info.models}
										value={model}
										onChange={setModel}
									/>
								) : (
									model || "Unknown"
								)
							}
						/>
						<InfoRow
							k="Tool use"
							v={
								info.tools_ready
									? "On (started with --jinja)"
									: info.tools_ready === false
										? "Off: restart llama.cpp with --jinja"
										: "Couldn't tell"
							}
						/>
						<InfoRow
							k="Context"
							v={ctx ? `${ctx.toLocaleString()} tokens` : "Unknown"}
						/>
					</div>
				)}
				{info && !info.reachable && (
					<ErrorBox>
						<b style={{ fontWeight: 600 }}>
							Couldn't reach llama.cpp at that address.
						</b>{" "}
						Check it's running, then test again.
						{info.error && (
							<span
								style={{
									display: "block",
									marginTop: 4,
									fontFamily: C.mono,
									fontSize: 12,
									color: "var(--q-c-912018)",
								}}
							>
								{info.error}
							</span>
						)}
					</ErrorBox>
				)}

				<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
					<span id="ppl" style={{ fontSize: 14, fontWeight: 600 }}>
						How many people can chat at once?
					</span>
					<fieldset
						aria-labelledby="ppl"
						style={{
							border: 0,
							margin: 0,
							display: "flex",
							gap: 2,
							background: C.wash,
							borderRadius: 12,
							padding: 4,
							width: 320,
							maxWidth: "100%",
						}}
					>
						{[1, 2, 3, 4].map((n) => (
							<button
								key={n}
								type="button"
								aria-pressed={parallel === n}
								onClick={() => setParallel(n)}
								style={{
									flex: 1,
									border: 0,
									borderRadius: 9,
									minHeight: 40,
									fontSize: 15,
									fontWeight: 600,
									background: parallel === n ? "var(--q-c-ffffff)" : "none",
									color: parallel === n ? C.ink : C.quiet,
									boxShadow:
										parallel === n ? "0 1px 2px rgba(0,0,0,.1)" : undefined,
								}}
							>
								{n}
							</button>
						))}
					</fieldset>
					<span style={{ fontSize: 14, color: C.quiet, lineHeight: 1.45 }}>
						{perChat
							? `${words} at once gives each one ${perChat.toLocaleString()} tokens of memory. More people means shorter memory each.`
							: "More people at once means shorter memory for each chat."}
						{slotMismatch &&
							` llama.cpp is set to ${info?.total_slots} at once (--parallel), so change it there too.`}
					</span>
				</div>
				{error && <ErrorBox>{error}</ErrorBox>}
			</div>
			<Footer
				next="Continue"
				busy={busy}
				disabled={!info?.reachable || !model}
			/>
		</form>
	);
}

function InfoRow({ k, v }: { k: string; v: ReactNode }) {
	return (
		<div
			style={{
				display: "flex",
				justifyContent: "space-between",
				alignItems: "center",
				gap: 16,
				padding: "11px 0",
				borderTop: "1px solid var(--q-c-d6eadc)",
			}}
		>
			<span style={{ color: "var(--q-c-3d5a47)" }}>{k}</span>
			<b style={{ fontWeight: 600, textAlign: "right" }}>{v}</b>
		</div>
	);
}

function ModelPicker({
	models,
	value,
	onChange,
}: {
	models: string[];
	value: string;
	onChange: (m: string) => void;
}) {
	return (
		<select
			aria-label="Model"
			value={value}
			onChange={(e) => onChange(e.target.value)}
			style={{
				font: "inherit",
				fontWeight: 600,
				border: "1px solid var(--q-c-cfe3d6)",
				borderRadius: 8,
				padding: "4px 8px",
				background: "var(--q-c-ffffff)",
			}}
		>
			{models.map((m) => (
				<option key={m}>{m}</option>
			))}
		</select>
	);
}

// ---------- step 3 ----------

type Draft = {
	display_name: string;
	username: string;
	role: Role;
	age: string;
	homework_style: HomeworkStyle;
};
const emptyDraft: Draft = {
	display_name: "",
	username: "",
	role: "parent",
	age: "",
	homework_style: "hints",
};
const STYLE_TEXT: Record<HomeworkStyle, string> = {
	hints: "hints first",
	guided: "guided steps",
	explain: "explains fully",
};

function describe(u: User) {
	if (u.role === "kid")
		return `${u.age ? `Age ${u.age} · ` : ""}${STYLE_TEXT[u.homework_style ?? "hints"]}`;
	if (u.role === "parent")
		return "Parent · kids' accounts and limits, simple settings";
	return "Admin · everything, including the model and server";
}

function FamilyStep({
	onBack,
	onDone,
}: {
	onBack: () => void;
	onDone: () => void;
}) {
	const [added, setAdded] = useState<{ user: User; temp_password: string }[]>(
		[],
	);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function add(e: React.FormEvent) {
		e.preventDefault();
		if (!draft) return;
		setBusy(true);
		setError(null);
		try {
			const age = draft.age ? Number(draft.age) : null;
			const r = await api.createUser({
				display_name: draft.display_name,
				username: draft.username,
				role: draft.role,
				age: draft.role === "kid" ? age : null,
				homework_style: draft.role === "kid" ? draft.homework_style : null,
			});
			setAdded((a) => [...a, r]);
			setDraft(null);
		} catch (err) {
			setError(err instanceof ApiError ? err.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
			<Heading
				title="Add your family"
				sub="Each person signs in with their own username, and their chats and artifacts stay private to them."
			/>
			<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
				{added.map(({ user, temp_password }) => (
					<div
						key={user.id}
						style={{
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							padding: "12px 14px",
						}}
					>
						<div style={{ display: "flex", alignItems: "center", gap: 14 }}>
							<Avatar name={user.display_name} color={user.color} size={42} />
							<span style={{ flex: 1, lineHeight: 1.35, minWidth: 0 }}>
								<b style={{ fontSize: 16, fontWeight: 600 }}>
									{user.display_name}
								</b>{" "}
								<span style={{ fontSize: 14, color: C.quiet }}>
									· {user.username}
								</span>
								<br />
								<span style={{ fontSize: 14, color: C.quiet }}>
									{describe(user)}
								</span>
							</span>
							<RoleBadge role={user.role} size={13} />
						</div>
						<TempPassword name={user.display_name} value={temp_password} />
					</div>
				))}

				{draft ? (
					<form
						onSubmit={add}
						style={{
							border: `1px solid ${C.line}`,
							borderRadius: 14,
							padding: 18,
							display: "flex",
							flexDirection: "column",
							gap: 16,
						}}
					>
						<Row>
							<Field label="Name">
								{(id) => (
									<input
										id={id}
										value={draft.display_name}
										onChange={(e) =>
											setDraft({
												...draft,
												display_name: e.target.value,
												username: draft.username || "",
											})
										}
										placeholder="Emma"
										required
										autoFocus
										style={fieldInput}
									/>
								)}
							</Field>
							<Field label="Username">
								{(id) => (
									<input
										id={id}
										value={draft.username}
										onChange={(e) =>
											setDraft({
												...draft,
												username: e.target.value.toLowerCase(),
											})
										}
										placeholder={
											draft.display_name
												.toLowerCase()
												.replace(/[^a-z0-9]/g, "") || "emma"
										}
										autoCapitalize="none"
										spellCheck={false}
										required
										style={fieldInput}
									/>
								)}
							</Field>
						</Row>
						<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
							<span style={{ fontSize: 14, fontWeight: 600 }}>Role</span>
							<div
								style={{
									display: "flex",
									gap: 2,
									background: C.wash,
									borderRadius: 12,
									padding: 4,
									width: 320,
									maxWidth: "100%",
								}}
							>
								{(["parent", "kid", "admin"] as Role[]).map((r) => (
									<button
										key={r}
										type="button"
										aria-pressed={draft.role === r}
										onClick={() => setDraft({ ...draft, role: r })}
										style={{
											flex: 1,
											border: 0,
											borderRadius: 9,
											minHeight: 40,
											fontSize: 15,
											fontWeight: 600,
											background:
												draft.role === r ? "var(--q-c-ffffff)" : "none",
											color: draft.role === r ? C.ink : C.quiet,
											boxShadow:
												draft.role === r
													? "0 1px 2px rgba(0,0,0,.1)"
													: undefined,
										}}
									>
										{r === "parent" ? "Parent" : r === "kid" ? "Kid" : "Admin"}
									</button>
								))}
							</div>
						</div>
						{draft.role === "kid" && (
							<Row>
								<Field label="Age">
									{(id) => (
										<input
											id={id}
											type="number"
											min={3}
											max={17}
											inputMode="numeric"
											value={draft.age}
											onChange={(e) =>
												setDraft({ ...draft, age: e.target.value })
											}
											placeholder="9"
											style={fieldInput}
										/>
									)}
								</Field>
								<Field label="Homework help">
									{(id) => (
										<select
											id={id}
											value={draft.homework_style}
											onChange={(e) =>
												setDraft({
													...draft,
													homework_style: e.target.value as HomeworkStyle,
												})
											}
											style={fieldInput}
										>
											<option value="hints">Hints first</option>
											<option value="guided">Guided steps</option>
											<option value="explain">Explain fully</option>
										</select>
									)}
								</Field>
							</Row>
						)}
						{error && <ErrorBox>{error}</ErrorBox>}
						<div
							style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}
						>
							<button
								type="button"
								onClick={() => {
									setDraft(null);
									setError(null);
								}}
								className="q-btn"
								style={{
									...btnBase,
									minHeight: 42,
									border: `1px solid ${C.field}`,
									background: "var(--q-c-ffffff)",
									color: C.ink,
									padding: "0 16px",
								}}
							>
								Cancel
							</button>
							<button
								type="submit"
								disabled={busy || !draft.display_name || !draft.username}
								style={{
									...btnBase,
									minHeight: 42,
									border: 0,
									background: busy ? "var(--q-c-8a8a85)" : C.ink,
									color: "var(--q-c-ffffff)",
									padding: "0 16px",
								}}
							>
								{busy ? "Adding…" : `Add ${draft.display_name || "person"}`}
							</button>
						</div>
					</form>
				) : (
					<button
						type="button"
						onClick={() => setDraft(emptyDraft)}
						className="q-btn"
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							gap: 8,
							border: "1px dashed var(--q-c-c9c9c3)",
							background: "var(--q-c-ffffff)",
							borderRadius: 14,
							minHeight: 52,
							fontSize: 15,
							fontWeight: 600,
							color: C.ink,
						}}
					>
						{Icon.plus({ size: 16, width: 2 })}
						{added.length ? "Add another person" : "Add a person"}
					</button>
				)}
				<p
					style={{
						margin: "8px 0 0",
						fontSize: 14,
						lineHeight: 1.5,
						color: C.quiet,
					}}
				>
					Quill makes a private folder for each person on the home server for
					their chats, artifacts and code. Everyone picks a new password the
					first time they sign in.
				</p>
			</div>
			<Footer
				onBack={onBack}
				next={added.length ? "Continue" : "Skip for now"}
				nextType="button"
				onNext={onDone}
				disabled={!!draft}
			/>
		</div>
	);
}

function TempPassword({ name, value }: { name: string; value: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<div
			style={{
				marginTop: 10,
				marginLeft: 56,
				display: "flex",
				alignItems: "center",
				gap: 10,
				flexWrap: "wrap",
				fontSize: 14,
				color: C.ink3,
			}}
		>
			<span>First-time password for {name}:</span>
			<code
				style={{
					fontFamily: C.mono,
					fontSize: 14,
					background: C.wash,
					borderRadius: 8,
					padding: "4px 10px",
					color: C.ink,
				}}
			>
				{value}
			</code>
			<button
				type="button"
				onClick={() => {
					void navigator.clipboard?.writeText(value);
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				}}
				style={{
					display: "flex",
					alignItems: "center",
					gap: 6,
					border: 0,
					background: "none",
					padding: "4px 6px",
					borderRadius: 8,
					fontSize: 13,
					fontWeight: 600,
					color: C.ink,
				}}
			>
				{copied
					? Icon.check({ size: 14, color: C.good, width: 2.4 })
					: Icon.copy({ size: 14, color: C.ink, width: 2 })}
				{copied ? "Copied" : "Copy"}
			</button>
		</div>
	);
}

// ---------- step 4 ----------

function ReadyStep({
	parallel,
	onBack,
}: {
	parallel: number;
	onBack: () => void;
}) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [busy, setBusy] = useState(false);
	const address = typeof window !== "undefined" ? window.location.origin : "";

	async function finish() {
		setBusy(true);
		await api.completeSetup();
		// Fetch fresh answers: the route guards read the cache, which still says
		// "setup not done" and would send us straight back here.
		await Promise.all([
			qc.fetchQuery({ ...meQuery, staleTime: 0 }),
			qc.fetchQuery({ ...setupQuery, staleTime: 0 }),
		]);
		void qc.invalidateQueries();
		navigate({ to: "/chat" });
	}

	const done = [
		"Admin account made",
		`Model connected, ${parallel} ${parallel === 1 ? "chat" : "chats"} at once`,
		"A private folder for each person on the home server",
	];

	return (
		<div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
			<Heading
				title="Quill is ready"
				sub="Open Quill on any phone, tablet or laptop that is on your home Wi-Fi."
			/>
			<div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
				<div
					className="q-fixed"
					style={{
						background: C.rail,
						color: "var(--q-c-ffffff)",
						borderRadius: 16,
						padding: "22px 24px",
						display: "flex",
						flexDirection: "column",
						gap: 8,
					}}
				>
					<span
						style={{
							fontSize: 13,
							color: C.faint,
							fontWeight: 600,
							letterSpacing: ".04em",
							textTransform: "uppercase",
						}}
					>
						Address for your devices
					</span>
					<span
						style={{
							fontFamily: C.mono,
							fontSize: 26,
							overflowWrap: "anywhere",
						}}
					>
						{address}
					</span>
					<span style={{ fontSize: 14, color: "var(--q-c-c8cad1)" }}>
						On an iPad: open Safari, go to the address, then Share and Add to
						Home Screen.
					</span>
				</div>
				<ul
					style={{
						listStyle: "none",
						margin: 0,
						padding: 0,
						display: "flex",
						flexDirection: "column",
						gap: 12,
					}}
				>
					{done.map((t) => (
						<li
							key={t}
							style={{
								display: "flex",
								alignItems: "center",
								gap: 10,
								fontSize: 15,
							}}
						>
							<span
								style={{
									width: 22,
									height: 22,
									borderRadius: "50%",
									background: C.good,
									display: "grid",
									placeItems: "center",
									flex: "none",
								}}
							>
								{Icon.check({ size: 12, color: "var(--q-c-ffffff)", width: 3 })}
							</span>
							{t}
						</li>
					))}
				</ul>
			</div>
			<Footer
				onBack={onBack}
				next="Start using Quill"
				nextType="button"
				onNext={finish}
				busy={busy}
			/>
		</div>
	);
}

/** Setup's other path: bring Quill over from another computer. */
function MoveIn() {
	const [open, setOpen] = useState(false);
	const [pct, setPct] = useState<number | null>(null);
	const [phase, setPhase] = useState<"pick" | "upload" | "restart" | "slow">(
		"pick",
	);
	const [error, setError] = useState<string | null>(null);

	function send(file: File) {
		setError(null);
		setPhase("upload");
		setPct(0);
		const x = new XMLHttpRequest();
		x.open("POST", "/api/setup/restore");
		x.setRequestHeader("content-type", "application/zip");
		x.upload.onprogress = (e) => {
			if (e.lengthComputable) setPct(Math.round((e.loaded / e.total) * 100));
		};
		x.onerror = () => {
			setPhase("pick");
			setError("The upload stopped. Check the connection and try again.");
		};
		x.onload = () => {
			if (x.status >= 200 && x.status < 300) {
				setPhase("restart");
				waitForRestart();
				return;
			}
			setPhase("pick");
			try {
				setError(JSON.parse(x.responseText).error.message);
			} catch {
				setError("Quill couldn't use that file.");
			}
		};
		x.send(file);
	}

	function waitForRestart() {
		const started = Date.now();
		const tick = async () => {
			try {
				const r = await fetch("/api/setup/status");
				if (r.ok && !(await r.json()).needs_admin) {
					window.location.href = "/login";
					return;
				}
			} catch {
				// Quill is restarting.
			}
			if (Date.now() - started > 120_000) setPhase("slow");
			setTimeout(tick, 2000);
		};
		setTimeout(tick, 2500);
	}

	return (
		<div
			style={{
				marginTop: 28,
				paddingTop: 20,
				borderTop: `1px solid ${C.line}`,
			}}
		>
			{!open ? (
				<button
					type="button"
					className="q-link"
					style={{ fontSize: 15 }}
					onClick={() => setOpen(true)}
				>
					Moving from another computer? Open a moving file
				</button>
			) : (
				<div className="q-rise" style={{ display: "grid", gap: 10 }}>
					<b style={{ fontWeight: 600, fontSize: 16 }}>
						Bring Quill over from another computer
					</b>
					{phase === "pick" && (
						<>
							<span style={{ fontSize: 14.5, color: C.ink3, lineHeight: 1.5 }}>
								On the old Quill, go to Settings, Home server and download a
								backup. Open it here and everyone's accounts, chats, artifacts,
								notes, projects and connectors come across. You won't need to
								make an account.
							</span>
							<label
								style={{
									display: "inline-flex",
									alignItems: "center",
									justifyContent: "center",
									minHeight: 44,
									padding: "0 18px",
									borderRadius: 999,
									background: C.ink,
									color: "var(--q-c-ffffff)",
									fontWeight: 600,
									cursor: "pointer",
									justifySelf: "start",
								}}
							>
								Choose the backup file
								<input
									type="file"
									accept=".zip,application/zip"
									style={{
										position: "absolute",
										width: 1,
										height: 1,
										opacity: 0,
									}}
									onChange={(e) => {
										const f = e.target.files?.[0];
										if (f) send(f);
									}}
								/>
							</label>
							{error && <ErrorBox>{error}</ErrorBox>}
						</>
					)}
					{phase === "upload" && (
						<>
							<span style={{ fontSize: 14.5, color: C.ink3 }}>
								Sending the file… {pct ?? 0}%
							</span>
							<span
								style={{
									height: 6,
									borderRadius: 6,
									background: C.line,
									overflow: "hidden",
								}}
							>
								<span
									style={{
										display: "block",
										height: "100%",
										width: `${pct ?? 0}%`,
										background: C.ink,
										transition: "width .3s",
									}}
								/>
							</span>
						</>
					)}
					{(phase === "restart" || phase === "slow") && (
						<>
							<span style={{ fontSize: 14.5, color: C.ink3, lineHeight: 1.5 }}>
								Got it. Quill is restarting to unpack everything; this page
								moves on by itself, to the sign-in screen.
							</span>
							<div className="q-indeterminate" aria-hidden="true" />
							{phase === "slow" && (
								<span style={{ fontSize: 13.5, color: C.ink3 }}>
									Taking a while. On the server, journalctl -u quill shows
									what's happening.
								</span>
							)}
						</>
					)}
				</div>
			)}
		</div>
	);
}
