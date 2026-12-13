import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ModelHeader } from "#/components/ModelHeader";
import { C } from "#/components/shell";
import { ApiError, api, type ModelSettings } from "#/lib/api";
import { fitLabel, gb, type ModelMeta, modelApi, paramsB } from "#/lib/model";
import { dark, light } from "./connections/index";

export const Route = createFileRoute("/_app/settings/model_/models")({
	component: ModelsPage,
});

const card = {
	border: `1px solid ${C.line}`,
	borderRadius: 16,
	padding: "16px 18px",
	boxSizing: "border-box",
} as const;

const TONE = {
	good: { background: "var(--q-c-e8f5ec)", color: "var(--q-c-1c6b3d)" },
	warn: { background: "var(--q-c-fdf4e7)", color: "var(--q-c-7a4a12)" },
	bad: { background: "var(--q-c-fdf3f1)", color: "var(--q-c-b42318)" },
	quiet: { background: C.wash, color: C.quiet },
} as const;

const chip = {
	fontSize: 12.5,
	borderRadius: 999,
	padding: "3px 10px",
	whiteSpace: "nowrap",
} as const;

function ModelsPage() {
	const qc = useQueryClient();
	const { data: s } = useQuery({
		queryKey: ["model-settings"],
		queryFn: api.modelSettings,
	});
	const models = useQuery({
		queryKey: ["model-list"],
		queryFn: modelApi.models,
	});
	const [error, setError] = useState<string | null>(null);
	const list = models.data ?? [];
	// What's actually loaded when Quill asks for "whatever is running".
	const mainId = s?.model || list[0]?.id || "";

	async function save(patch: Parameters<typeof api.saveModelSettings>[0]) {
		setError(null);
		try {
			const m = await api.saveModelSettings(patch);
			qc.setQueryData(["model-settings"], m);
			void qc.invalidateQueries({ queryKey: ["status"] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "Something went wrong.");
		}
	}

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
			<ModelHeader tab="/settings/model/models" />
			{s && <GpuCard s={s} onSave={(gpu_gb) => save({ gpu_gb })} />}
			{error && (
				<p
					role="alert"
					style={{ margin: 0, color: "var(--q-c-b42318)", fontSize: 14 }}
				>
					{error}
				</p>
			)}
			<section style={card} aria-label="Models">
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "baseline",
						gap: 12,
						marginBottom: 6,
					}}
				>
					<b style={{ fontSize: 16, fontWeight: 600 }}>
						Models llama.cpp offers
					</b>
					<span style={{ fontSize: 13, color: C.quiet }}>
						{models.isLoading
							? "Asking llama.cpp…"
							: `${list.length} ${list.length === 1 ? "model" : "models"}`}
					</span>
				</div>
				{models.isError || (!models.isLoading && list.length === 0) ? (
					<p style={{ margin: "8px 0 0", fontSize: 14, color: C.ink2 }}>
						Quill couldn't get a list from llama.cpp. Check it's running on the
						Overview tab.
					</p>
				) : (
					<div style={{ display: "flex", flexDirection: "column" }}>
						{list.map((m) => (
							<ModelRow
								key={m.id}
								m={m}
								s={s}
								main={m.id === mainId}
								helper={!!s?.helper_model && m.id === s.helper_model}
								onlyOne={list.length === 1}
								onMain={() =>
									save({
										model: m.id,
										helper_model:
											s?.helper_model === m.id ? "" : s?.helper_model,
									})
								}
								onHelper={(on) => save({ helper_model: on ? m.id : "" })}
							/>
						))}
					</div>
				)}
			</section>
			{list.length === 1 && (
				<section style={{ ...card, background: C.paper, border: 0 }}>
					<b style={{ fontSize: 15, fontWeight: 600 }}>
						Want to switch between models?
					</b>
					<p
						style={{
							margin: "6px 0 0",
							fontSize: 14,
							color: C.ink2,
							lineHeight: 1.5,
						}}
					>
						A plain llama-server runs one model. To offer several, start
						llama-server in router mode with <code>--models-dir</code> pointing
						at your model folder, or put{" "}
						<a
							href="https://github.com/mostlygeek/llama-swap"
							target="_blank"
							rel="noreferrer"
							style={{ color: C.ink }}
						>
							llama-swap
						</a>{" "}
						in front of it. Quill will then list every model here and switch for
						you.
					</p>
				</section>
			)}
			<section style={card}>
				<b style={{ fontSize: 16, fontWeight: 600 }}>What each model does</b>
				<dl
					style={{
						margin: "10px 0 0",
						display: "grid",
						gridTemplateColumns: "auto 1fr",
						gap: "8px 16px",
						fontSize: 14,
					}}
				>
					<dt style={{ fontWeight: 600 }}>Main</dt>
					<dd style={{ margin: 0, color: C.ink2 }}>
						Every chat, artifact, code task and connector.
					</dd>
					<dt style={{ fontWeight: 600 }}>Helper</dt>
					<dd style={{ margin: 0, color: C.ink2 }}>
						Quick background jobs: summing up long chats, learning memory notes
						and the kids' safety check. A small model here keeps those from
						slowing the family down. Without one, the main model does them.
					</dd>
				</dl>
			</section>
		</main>
	);
}

function ModelRow({
	m,
	s,
	main,
	helper,
	onlyOne,
	onMain,
	onHelper,
}: {
	m: ModelMeta;
	s: ModelSettings | undefined;
	main: boolean;
	helper: boolean;
	onlyOne: boolean;
	onMain: () => void;
	onHelper: (on: boolean) => void;
}) {
	const fit = s ? fitLabel(m, s) : null;
	const p = paramsB(m);
	const facts = [
		m.size_bytes ? `${gb(m.size_bytes / 1024 ** 3)} GB` : null,
		p ? `${p >= 10 ? p.toFixed(0) : p.toFixed(1)}B parameters` : null,
		m.n_ctx_train ? `up to ${Math.round(m.n_ctx_train / 1024)}k memory` : null,
	].filter(Boolean);
	return (
		<div
			style={{
				display: "flex",
				alignItems: "center",
				gap: 12,
				padding: "12px 0",
				borderTop: `1px solid ${C.line}`,
				flexWrap: "wrap",
			}}
		>
			<div style={{ flex: 1, minWidth: 200 }}>
				<div
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						flexWrap: "wrap",
					}}
				>
					<b
						style={{ fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}
					>
						{m.id}
					</b>
					{main && (
						<span
							style={{ ...chip, background: C.ink, color: "var(--q-c-ffffff)" }}
						>
							Main
						</span>
					)}
					{helper && (
						<span
							style={{
								...chip,
								background: "var(--q-c-eef1fb)",
								color: "var(--q-c-2d4a9a)",
							}}
						>
							Helper
						</span>
					)}
				</div>
				<div style={{ fontSize: 13, color: C.quiet, marginTop: 2 }}>
					{facts.join(" · ") || "No size from llama.cpp"}
				</div>
			</div>
			{fit && <span style={{ ...chip, ...TONE[fit.tone] }}>{fit.text}</span>}
			{!onlyOne && (
				<div style={{ display: "flex", gap: 6 }}>
					{!main && (
						<button
							type="button"
							className="q-btn"
							style={{ ...light, minHeight: 36, fontSize: 13.5 }}
							onClick={onMain}
						>
							Use as main
						</button>
					)}
					{!main && (
						<button
							type="button"
							className="q-btn"
							aria-pressed={helper}
							style={{ ...light, minHeight: 36, fontSize: 13.5 }}
							onClick={() => onHelper(!helper)}
						>
							{helper ? "Stop using as helper" : "Use as helper"}
						</button>
					)}
				</div>
			)}
		</div>
	);
}

function GpuCard({
	s,
	onSave,
}: {
	s: ModelSettings;
	onSave: (gb: number | null) => void;
}) {
	const [v, setV] = useState(s.gpu_gb?.toString() ?? "");
	useEffect(() => setV(s.gpu_gb?.toString() ?? ""), [s.gpu_gb]);
	const n = Number(v);
	const valid = v.trim() === "" || (n >= 1 && n <= 2048);
	const changed = (v.trim() === "" ? null : n) !== s.gpu_gb;
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				if (valid && changed) onSave(v.trim() === "" ? null : n);
			}}
			style={{
				...card,
				display: "flex",
				alignItems: "center",
				gap: 14,
				flexWrap: "wrap",
			}}
		>
			<div style={{ flex: 1, minWidth: 220 }}>
				<label
					htmlFor="gpu-gb"
					style={{ fontSize: 15, fontWeight: 600, display: "block" }}
				>
					Graphics memory on the model computer
				</label>
				<span style={{ fontSize: 13, color: C.quiet }}>
					For the "fits" checks. On a Mac, use about 75% of its memory, since
					macOS keeps the rest.
				</span>
			</div>
			<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
				<input
					id="gpu-gb"
					inputMode="decimal"
					value={v}
					onChange={(e) => setV(e.target.value)}
					placeholder="24"
					aria-invalid={!valid}
					style={{
						width: 80,
						minHeight: 40,
						border: `1px solid ${valid ? C.line2 : "var(--q-c-b42318)"}`,
						borderRadius: 10,
						padding: "0 10px",
						font: "inherit",
						fontSize: 16,
						textAlign: "right",
					}}
				/>
				<span style={{ fontSize: 14, color: C.ink2 }}>GB</span>
				<button
					type="submit"
					className="q-btn"
					disabled={!valid || !changed}
					style={{
						...dark,
						minHeight: 40,
						opacity: !valid || !changed ? 0.45 : 1,
					}}
				>
					Save
				</button>
			</div>
		</form>
	);
}
