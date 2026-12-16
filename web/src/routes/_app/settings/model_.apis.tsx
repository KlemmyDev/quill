import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ModelHeader } from "#/components/ModelHeader";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import {
	type Offered,
	PRESETS,
	type Provider,
	providersApi,
} from "#/lib/providers";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/model_/apis")({
	component: ApisPage,
});

const card = {
	border: `1px solid ${C.line}`,
	borderRadius: 16,
	padding: "18px 20px",
	boxSizing: "border-box",
	minWidth: 0,
} as const;
const h2 = { margin: 0, fontSize: 16, fontWeight: 650 } as const;
const quiet = {
	margin: 0,
	fontSize: 13.5,
	color: C.quiet,
	lineHeight: 1.5,
} as const;
const field = {
	width: "100%",
	border: `1px solid ${C.line2}`,
	borderRadius: 12,
	padding: "10px 12px",
	font: "inherit",
	fontSize: 16,
	background: "var(--q-c-ffffff)",
	color: C.ink,
	boxSizing: "border-box" as const,
	marginTop: 6,
};
const label = {
	display: "block",
	fontSize: 14,
	fontWeight: 600,
	margin: "0 0 12px",
} as const;

/** "On your network" or "Leaves your network", next to each API. */
export function WherePill({ local }: { local: boolean }) {
	return (
		<span
			style={{
				fontSize: 12,
				fontWeight: 600,
				borderRadius: 999,
				padding: "2px 9px",
				whiteSpace: "nowrap",
				color: local ? "var(--q-c-1f7a45)" : "var(--q-c-b25b14)",
				background: local ? "var(--q-c-eef7f1)" : "var(--q-c-fdf1e4)",
			}}
		>
			{local ? "On your network" : "Leaves your network"}
		</span>
	);
}

function ApisPage() {
	const q = useQuery({ queryKey: ["providers"], queryFn: providersApi.list });
	const [editing, setEditing] = useState<Provider | "new" | null>(null);

	return (
		<main
			className="q-pad"
			style={{
				flex: 1,
				minWidth: 0,
				display: "flex",
				flexDirection: "column",
				padding: "26px 40px 40px",
				boxSizing: "border-box",
				gap: 14,
			}}
		>
			<ModelHeader tab="/settings/model/apis" />
			<section
				style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}
			>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						flexWrap: "wrap",
					}}
				>
					<div style={{ flex: 1, minWidth: 240 }}>
						<h2 style={h2}>Other APIs</h2>
						<p style={quiet}>
							Offer models from other places alongside the home server: Ollama
							or LM Studio on another computer, or a cloud API like OpenCode Zen
							or OpenRouter. Everyone in the family can pick them in the message
							box. Chat summaries, memory notes and the kids' safety check
							always stay on the home server.
						</p>
					</div>
					{editing === null && (
						<button
							type="button"
							style={dark}
							onClick={() => setEditing("new")}
						>
							Add an API
						</button>
					)}
				</div>
			</section>

			{editing !== null && (
				<Editor
					key={editing === "new" ? "new" : editing.id}
					existing={editing === "new" ? null : editing}
					onDone={() => setEditing(null)}
				/>
			)}

			{q.data?.length === 0 && editing === null && (
				<p style={{ ...quiet, padding: "4px 2px" }}>
					No other APIs yet. Chats use the home server.
				</p>
			)}
			{q.data?.map((p) => (
				<section
					key={p.id}
					style={{
						...card,
						display: "flex",
						alignItems: "center",
						gap: 14,
						flexWrap: "wrap",
					}}
				>
					<div style={{ flex: 1, minWidth: 220 }}>
						<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
							<h2 style={h2}>{p.name}</h2>
							<WherePill local={p.local} />
						</div>
						<p
							style={{
								...quiet,
								fontFamily: C.mono,
								fontSize: 12.5,
								wordBreak: "break-all",
							}}
						>
							{p.base_url}
						</p>
						<p style={{ ...quiet, marginTop: 4 }}>
							{p.models.length === 0
								? "No models picked yet, so it isn't offered in chats."
								: `Offers ${p.models.join(", ")}`}
						</p>
					</div>
					<button type="button" style={light} onClick={() => setEditing(p)}>
						Edit
					</button>
				</section>
			))}
		</main>
	);
}

function Editor({
	existing,
	onDone,
}: {
	existing: Provider | null;
	onDone: () => void;
}) {
	const qc = useQueryClient();
	const [preset, setPreset] = useState<string>(existing ? "custom" : "ollama");
	const [name, setName] = useState(existing?.name ?? "Ollama");
	const [url, setUrl] = useState(existing?.base_url ?? PRESETS[0].url);
	const [key, setKey] = useState("");
	const [ctx, setCtx] = useState(existing?.ctx ? String(existing.ctx) : "");
	const [picked, setPicked] = useState<string[]>(existing?.models ?? []);
	const [offered, setOffered] = useState<Offered[] | null>(null);
	const [local, setLocal] = useState<boolean | null>(existing?.local ?? null);
	const [filter, setFilter] = useState("");
	const [busy, setBusy] = useState<"find" | "save" | "remove" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const hint = PRESETS.find((p) => p.key === preset)?.hint;

	function choose(k: string) {
		const p = PRESETS.find((x) => x.key === k);
		if (!p) return;
		setPreset(k);
		setName(p.name);
		setUrl(p.url);
		setOffered(null);
		setPicked([]);
		setError(null);
	}

	async function find() {
		setBusy("find");
		setError(null);
		try {
			const r = await providersApi.models({
				base_url: url,
				...(key.trim()
					? { api_key: key }
					: existing
						? { id: existing.id }
						: {}),
			});
			if (r.ok) {
				setUrl(r.base_url);
				setLocal(r.local);
				setOffered(r.models);
				if (r.models.length === 0)
					setError("The API answered, but lists no models.");
			} else {
				setError(r.error);
			}
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't ask that API.");
		}
		setBusy(null);
	}

	async function save() {
		setBusy("save");
		setError(null);
		const ctxNum = ctx.trim() ? Number(ctx.replace(/[,_\s]/g, "")) : null;
		const body = {
			name,
			base_url: url,
			...(key.trim() || !existing ? { api_key: key } : {}),
			models: picked,
			ctx: ctxNum && Number.isFinite(ctxNum) ? ctxNum : null,
		};
		try {
			if (existing) await providersApi.update(existing.id, body);
			else await providersApi.create(body);
			await qc.invalidateQueries({ queryKey: ["providers"] });
			onDone();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't save that.");
		}
		setBusy(null);
	}

	async function remove() {
		if (!existing) return;
		setBusy("remove");
		try {
			await providersApi.remove(existing.id);
			await qc.invalidateQueries({ queryKey: ["providers"] });
			onDone();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Couldn't remove it.");
			setBusy(null);
		}
	}

	// Picked models first, then the rest of what the API offers.
	const shown = useMemo(() => {
		const all = [
			...picked.map((id) => ({ id, ctx: undefined as number | undefined })),
			...(offered ?? []).filter((o) => !picked.includes(o.id)),
		];
		const f = filter.trim().toLowerCase();
		return f ? all.filter((o) => o.id.toLowerCase().includes(f)) : all;
	}, [picked, offered, filter]);
	const toggle = (id: string) =>
		setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

	return (
		<section style={{ ...card, display: "flex", flexDirection: "column" }}>
			<h2 style={{ ...h2, marginBottom: 12 }}>
				{existing ? `Edit ${existing.name}` : "Add an API"}
			</h2>
			{!existing && (
				<div
					role="group"
					aria-label="Kind of API"
					style={{
						display: "flex",
						gap: 8,
						flexWrap: "wrap",
						marginBottom: 14,
					}}
				>
					{PRESETS.map((p) => (
						<button
							key={p.key}
							type="button"
							aria-pressed={preset === p.key}
							onClick={() => choose(p.key)}
							style={{
								...light,
								minHeight: 34,
								padding: "0 14px",
								fontSize: 13.5,
								...(preset === p.key
									? { background: C.ink, color: "var(--q-c-ffffff)" }
									: {}),
							}}
						>
							{p.name || "Something else"}
						</button>
					))}
				</div>
			)}
			{hint && !existing && (
				<p style={{ ...quiet, marginBottom: 14 }}>{hint}</p>
			)}
			<label style={label}>
				Name
				<input
					style={field}
					value={name}
					onChange={(e) => setName(e.target.value)}
					placeholder="Ollama on the PC"
				/>
			</label>
			<label style={label}>
				Address
				<input
					style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
					value={url}
					onChange={(e) => {
						setUrl(e.target.value);
						setLocal(null);
					}}
					placeholder="http://192.168.1.10:11434/v1"
				/>
			</label>
			<label style={label}>
				API key
				<input
					style={{ ...field, fontFamily: C.mono, fontSize: 14 }}
					type="password"
					autoComplete="off"
					value={key}
					onChange={(e) => setKey(e.target.value)}
					placeholder={
						existing?.has_key
							? "Saved. Type a new one to replace it."
							: "Leave empty if it needs none"
					}
				/>
			</label>
			{local === false && (
				<p
					style={{
						...quiet,
						background: "var(--q-c-fdf1e4)",
						color: "var(--q-c-b25b14)",
						borderRadius: 12,
						padding: "10px 12px",
						marginBottom: 12,
					}}
				>
					This API is on the internet. Chats that use it, including the kids',
					are sent there.
				</p>
			)}
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					marginBottom: 12,
				}}
			>
				<button
					type="button"
					style={light}
					onClick={find}
					disabled={busy !== null || !url.trim()}
				>
					{busy === "find" ? "Asking…" : offered ? "Find again" : "Find models"}
				</button>
				<span style={quiet}>
					{picked.length === 0
						? "Pick the models to offer in chats."
						: `${picked.length} picked`}
				</span>
			</div>
			{shown.length > 0 || filter ? (
				<div
					style={{
						border: `1px solid ${C.line}`,
						borderRadius: 12,
						marginBottom: 12,
						overflow: "hidden",
					}}
				>
					{(offered?.length ?? 0) > 8 && (
						<input
							style={{
								...field,
								marginTop: 0,
								border: 0,
								borderBottom: `1px solid ${C.line}`,
								borderRadius: 0,
								fontSize: 14,
							}}
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
							placeholder="Search models"
							aria-label="Search models"
						/>
					)}
					<div style={{ maxHeight: 280, overflowY: "auto" }}>
						{shown.map((o) => (
							<label
								key={o.id}
								style={{
									display: "flex",
									alignItems: "center",
									gap: 10,
									padding: "9px 12px",
									fontSize: 14,
									borderBottom: `1px solid ${C.line}`,
									cursor: "pointer",
								}}
							>
								<input
									type="checkbox"
									checked={picked.includes(o.id)}
									onChange={() => toggle(o.id)}
								/>
								<span
									style={{
										flex: 1,
										fontFamily: C.mono,
										fontSize: 13,
										wordBreak: "break-all",
									}}
								>
									{o.id}
								</span>
								{o.ctx ? (
									<span style={{ ...quiet, fontSize: 12 }}>
										{Math.round(o.ctx / 1000)}k
									</span>
								) : null}
							</label>
						))}
					</div>
				</div>
			) : null}
			<label style={label}>
				Room for one chat, in tokens (optional)
				<input
					style={{ ...field, display: "block", maxWidth: 220 }}
					inputMode="numeric"
					value={ctx}
					onChange={(e) => setCtx(e.target.value)}
					placeholder="32768"
				/>
				<span
					style={{
						display: "block",
						fontSize: 12.5,
						fontWeight: 400,
						color: C.quiet,
						marginTop: 4,
					}}
				>
					Long chats are trimmed to fit. Leave it empty for 32,768.
				</span>
			</label>
			{error && (
				<p
					role="alert"
					style={{ ...quiet, color: "var(--q-c-b42318)", marginBottom: 12 }}
				>
					{error}
				</p>
			)}
			<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
				<button
					type="button"
					style={dark}
					onClick={save}
					disabled={busy !== null || !name.trim() || !url.trim()}
				>
					{busy === "save" ? "Saving…" : "Save"}
				</button>
				<button
					type="button"
					style={light}
					onClick={onDone}
					disabled={busy !== null}
				>
					Cancel
				</button>
				{existing && (
					<button
						type="button"
						style={{ ...light, marginLeft: "auto", color: "var(--q-c-b42318)" }}
						onClick={remove}
						disabled={busy !== null}
					>
						{busy === "remove" ? "Removing…" : "Remove"}
					</button>
				)}
			</div>
		</section>
	);
}
