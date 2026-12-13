import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ErrorBox } from "#/components/form";
import { ServerStats } from "#/components/ServerStats";
import { C } from "#/components/shell";
import { ApiError, api, type ModelSettings } from "#/lib/api";
import { meQuery } from "#/lib/session";

// Admin only. Matched to canvas QModel (Overview tab); the other tabs on the
// canvas (Models, Routing, Performance, Testing, Server) come in later phases.

export const Route = createFileRoute("/_app/settings/model")({
	beforeLoad: async ({ context }) => {
		const me = await context.queryClient.ensureQueryData(meQuery);
		if (me?.user.role !== "admin") throw redirect({ to: "/settings/account" });
	},
	component: ModelPage,
});

const chip = {
	fontSize: 13,
	background: "var(--q-c-f1f0ec)",
	borderRadius: 999,
	padding: "4px 10px",
} as const;
const field = {
	font: "inherit",
	fontSize: 15,
	minHeight: 42,
	border: "1px solid var(--q-c-dcdcd6)",
	borderRadius: 10,
	padding: "0 12px",
	background: "var(--q-c-ffffff)",
	color: C.ink,
	boxSizing: "border-box",
	width: "100%",
} as const;

function ModelPage() {
	const qc = useQueryClient();
	const { data: saved } = useQuery({
		queryKey: ["model-settings"],
		queryFn: api.modelSettings,
	});
	const {
		data: status,
		refetch,
		isFetching,
	} = useQuery({
		queryKey: ["status"],
		queryFn: api.status,
		refetchInterval: 10_000,
	});
	const [form, setForm] = useState<ModelSettings | null>(null);
	// The key field starts empty: the saved key is never sent to the browser.
	const [apiKey, setApiKey] = useState("");
	const [removeKey, setRemoveKey] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [done, setDone] = useState(false);
	useEffect(() => {
		if (saved && !form) setForm(saved);
	}, [saved, form]);

	const server = status?.detail?.server;
	const seen = status?.detail?.tools_seen;
	const running = status?.model_ok;
	const perChat =
		server?.ctx_per_slot ??
		(saved?.ctx_size && saved.parallel
			? Math.floor(saved.ctx_size / saved.parallel)
			: null);
	const dirty =
		(!!form && !!saved && JSON.stringify(form) !== JSON.stringify(saved)) ||
		!!apiKey.trim() ||
		removeKey;

	async function save(e: React.FormEvent) {
		e.preventDefault();
		if (!form) return;
		setBusy(true);
		setError(null);
		setDone(false);
		try {
			const m = await api.saveModelSettings({
				base_url: form.base_url,
				model: form.model,
				parallel: form.parallel,
				ctx_size: form.ctx_size,
				api_key: apiKey.trim() ? apiKey.trim() : removeKey ? "" : undefined,
			});
			qc.setQueryData(["model-settings"], m);
			setForm(m);
			setApiKey("");
			setRemoveKey(false);
			setDone(true);
			void refetch();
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
				display: "flex",
				flexDirection: "column",
				padding: "26px 40px 40px",
				boxSizing: "border-box",
				gap: 14,
			}}
			className="q-pad"
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 16,
					flexWrap: "wrap",
				}}
			>
				<div>
					<h1
						style={{
							margin: 0,
							fontFamily: C.serif,
							fontWeight: 400,
							fontSize: 40,
							lineHeight: 1.05,
						}}
					>
						Model and server
					</h1>
					<p style={{ margin: "4px 0 0", fontSize: 14, color: C.quiet }}>
						Admins only. Parents see a simple "Is Quill working?" page instead.
					</p>
				</div>
				{status && (
					<span
						style={{
							display: "flex",
							alignItems: "center",
							gap: 7,
							fontSize: 14,
							fontWeight: 600,
							color: running ? "var(--q-c-1f7a45)" : "var(--q-c-b42318)",
							background: running ? "var(--q-c-eef7f1)" : "var(--q-c-fdf3f1)",
							borderRadius: 999,
							padding: "5px 12px",
						}}
					>
						<span
							style={{
								width: 8,
								height: 8,
								borderRadius: "50%",
								background: running ? "var(--q-c-1f7a45)" : "var(--q-c-b42318)",
							}}
						/>
						{running ? "Model running" : "Model not answering"}
					</span>
				)}
			</div>
			<nav
				aria-label="Model and server"
				style={{ display: "flex", borderBottom: `1px solid ${C.line}` }}
			>
				<span
					aria-current="page"
					style={{
						padding: "0 2px",
						minHeight: 44,
						display: "flex",
						alignItems: "center",
						marginRight: 22,
						fontSize: 15,
						color: C.ink,
						fontWeight: 600,
						boxShadow: `inset 0 -2px 0 ${C.ink}`,
					}}
				>
					Overview
				</span>
			</nav>

			<div
				style={{
					border: `1px solid ${C.line}`,
					borderRadius: 16,
					padding: "16px 18px",
					boxSizing: "border-box",
				}}
			>
				<div
					style={{
						display: "flex",
						alignItems: "flex-start",
						gap: 16,
						flexWrap: "wrap",
					}}
				>
					<div style={{ flex: 1, minWidth: 240 }}>
						<div style={{ fontSize: 13, color: C.quiet }}>Main model</div>
						<div
							style={{
								fontFamily: C.serif,
								fontWeight: 400,
								fontSize: 36,
								lineHeight: 1.1,
								margin: "2px 0 8px",
								overflowWrap: "anywhere",
							}}
						>
							{saved?.model || server?.models[0] || "Not chosen yet"}
						</div>
						<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
							{perChat && (
								<span style={chip}>
									{perChat.toLocaleString()} memory per chat
								</span>
							)}
							<span style={chip}>
								{status?.slots_total ?? saved?.parallel ?? "?"}{" "}
								{status?.slots_total === 1 ? "chat" : "chats"} at once
							</span>
							{server && (
								<span
									style={{
										...chip,
										...(seen && seen.how !== "native"
											? {
													background: "var(--q-c-fdf4e7)",
													color: "var(--q-c-7a4a12)",
												}
											: seen?.how === "native"
												? {
														background: "var(--q-c-e8f5ec)",
														color: "var(--q-c-1c6b3d)",
													}
												: {}),
									}}
									title={
										seen
											? "Seen on the last code task"
											: "From the model's template. Run a code task to check for real."
									}
								>
									Tool use:{" "}
									{seen?.how === "native"
										? "working"
										: seen?.how === "text"
											? "text only (add --jinja)"
											: seen?.how === "unsupported"
												? "off (add --jinja)"
												: server.tools_ready
													? "probably on, not tried yet"
													: server.tools_ready === false
														? "off (add --jinja)"
														: "not tried yet"}
								</span>
							)}
						</div>
					</div>
					<button
						type="button"
						onClick={() => refetch()}
						className="q-btn"
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 6,
							background: "var(--q-c-ffffff)",
							color: C.ink,
							border: "1px solid var(--q-c-dcdcd6)",
							borderRadius: 12,
							padding: "0 16px",
							minHeight: 44,
							fontSize: 14,
							fontWeight: 600,
						}}
					>
						<svg
							width="15"
							height="15"
							viewBox="0 0 24 24"
							fill="none"
							stroke={C.ink}
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.6" />
							<path d="M4 4v4.6h4.6" />
						</svg>
						{isFetching ? "Checking…" : "Check now"}
					</button>
				</div>
				<div
					className="q-cards"
					style={{
						display: "flex",
						gap: 20,
						marginTop: 18,
						paddingTop: 16,
						borderTop: "1px solid var(--q-c-f0f0ec)",
					}}
				>
					<Stat
						value={String(status?.slots_busy ?? 0)}
						label="chats being answered now"
					/>
					<Stat
						value={String(status?.waiting ?? 0)}
						label="waiting for a turn"
					/>
					<Stat
						value={
							<span style={{ fontFamily: C.mono, fontSize: 18 }}>
								{(saved?.base_url ?? "").replace(/^https?:\/\//, "")}
							</span>
						}
						label="llama.cpp address"
					/>
				</div>
				{!running && server?.error && (
					<p
						style={{
							margin: "14px 0 0",
							fontFamily: C.mono,
							fontSize: 12,
							color: "var(--q-c-912018)",
							overflowWrap: "anywhere",
						}}
					>
						{server.error}
					</p>
				)}
			</div>

			<ServerStats />

			{form && (
				<form
					onSubmit={save}
					style={{
						border: `1px solid ${C.line}`,
						borderRadius: 16,
						padding: "18px 18px 16px",
						display: "flex",
						flexDirection: "column",
						gap: 14,
					}}
				>
					<div style={{ fontSize: 18, fontWeight: 600 }}>Connection</div>
					<div className="q-cards" style={{ display: "flex", gap: 12 }}>
						<Labeled label="llama.cpp address" grow={2}>
							<input
								value={form.base_url}
								onChange={(e) => setForm({ ...form, base_url: e.target.value })}
								spellCheck={false}
								style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
							/>
						</Labeled>
						<Labeled label="Model">
							{server && server.models.length > 0 ? (
								<select
									value={form.model}
									onChange={(e) => setForm({ ...form, model: e.target.value })}
									style={field}
								>
									{!server.models.includes(form.model) && (
										<option value={form.model}>
											{form.model || "Choose…"}
										</option>
									)}
									{server.models.map((m) => (
										<option key={m}>{m}</option>
									))}
								</select>
							) : (
								<input
									value={form.model}
									onChange={(e) => setForm({ ...form, model: e.target.value })}
									style={field}
								/>
							)}
						</Labeled>
					</div>
					<div className="q-cards" style={{ display: "flex", gap: 12 }}>
						<Labeled
							label="API key"
							hint={
								removeKey
									? "Will be removed when you save."
									: form.has_api_key
										? "Saved. Type a new one to replace it."
										: "Only if llama-server uses --api-key."
							}
						>
							<span style={{ display: "flex", gap: 8 }}>
								<input
									type="password"
									value={apiKey}
									onChange={(e) => {
										setApiKey(e.target.value);
										setRemoveKey(false);
									}}
									placeholder={
										form.has_api_key && !removeKey ? "••••••••••••" : "None"
									}
									autoComplete="off"
									spellCheck={false}
									style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
								/>
								{form.has_api_key && !apiKey && (
									<button
										type="button"
										onClick={() => setRemoveKey((r) => !r)}
										className="q-btn"
										style={{
											border: `1px solid ${C.line2}`,
											background: "var(--q-c-ffffff)",
											borderRadius: 10,
											padding: "0 12px",
											fontSize: 14,
											fontWeight: 600,
											color: removeKey ? C.ink : "var(--q-c-b42318)",
											whiteSpace: "nowrap",
										}}
									>
										{removeKey ? "Keep" : "Remove"}
									</button>
								)}
							</span>
						</Labeled>
						<span style={{ flex: 1 }} aria-hidden="true" />
					</div>
					<div className="q-cards" style={{ display: "flex", gap: 12 }}>
						<Labeled label="Chats at once" hint="Match llama.cpp's --parallel.">
							<input
								type="number"
								min={1}
								max={16}
								value={form.parallel}
								onChange={(e) =>
									setForm({ ...form, parallel: Number(e.target.value) || 1 })
								}
								style={field}
							/>
						</Labeled>
						<Labeled
							label="Total context (tokens)"
							hint="llama.cpp's --ctx-size. Blank to read it from the server."
						>
							<input
								type="number"
								min={512}
								value={form.ctx_size ?? ""}
								onChange={(e) =>
									setForm({
										...form,
										ctx_size: e.target.value ? Number(e.target.value) : null,
									})
								}
								style={field}
							/>
						</Labeled>
					</div>
					{error && <ErrorBox>{error}</ErrorBox>}
					<div
						style={{
							display: "flex",
							justifyContent: "flex-end",
							alignItems: "center",
							gap: 12,
						}}
					>
						{done && !dirty && (
							<span style={{ fontSize: 14, color: C.good }}>Saved</span>
						)}
						<button
							type="submit"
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
					</div>
				</form>
			)}
		</main>
	);
}

function Stat({ value, label }: { value: ReactNode; label: string }) {
	return (
		<div style={{ flex: 1 }}>
			<div
				style={{
					fontFamily: C.serif,
					fontWeight: 400,
					fontSize: 34,
					lineHeight: 1,
				}}
			>
				{value}
			</div>
			<div style={{ fontSize: 13, color: C.quiet, marginTop: 4 }}>{label}</div>
		</div>
	);
}

function Labeled({
	label,
	hint,
	children,
	grow = 1,
}: {
	label: string;
	hint?: string;
	children: ReactNode;
	grow?: number;
}) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as a child
		<label
			style={{
				flex: grow,
				minWidth: 0,
				display: "flex",
				flexDirection: "column",
				gap: 6,
			}}
		>
			<span style={{ fontSize: 13, color: "var(--q-c-5f5f5a)" }}>{label}</span>
			{children}
			{hint && <span style={{ fontSize: 12.5, color: C.quiet }}>{hint}</span>}
		</label>
	);
}
