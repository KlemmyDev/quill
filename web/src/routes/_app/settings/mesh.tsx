import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Switch } from "#/components/Connectors";
import { MeshIcon } from "#/components/MeshRadio";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import {
	type MeshAdmin,
	type MeshSettings,
	meshAdmin,
	meshAdminUnlink,
	saveMeshAdmin,
} from "#/lib/mesh";
import { ago } from "#/lib/server";
import { dark, h1, light, page } from "./connections/index";

// The admin's MeshChats page: is the radio there, the limits, every linked
// radio, and unlinked radios that tried to talk to Quill.

export const Route = createFileRoute("/_app/settings/mesh")({
	component: MeshPage,
});

const ROLE: Record<string, string> = {
	admin: "Admin",
	parent: "Parent",
	kid: "Kid",
};

function MeshPage() {
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: ["meshAdmin"],
		queryFn: meshAdmin,
		refetchInterval: 10_000,
	});
	const d = q.data;
	const [err, setErr] = useState<string | null>(null);

	async function unlink(key: string, who: string) {
		setErr(null);
		try {
			qc.setQueryData(["meshAdmin"], await meshAdminUnlink(key));
		} catch (e) {
			setErr(
				e instanceof ApiError ? e.message : `Couldn't unlink ${who}'s radio.`,
			);
		}
	}

	return (
		<main className="q-pad" style={{ ...page, maxWidth: 760 }}>
			<h1 style={h1}>Mesh radio</h1>
			<p style={{ color: C.quiet, fontSize: 15, lineHeight: 1.5 }}>
				Family members can message Quill from a MeshCore radio when there's no
				Wi-Fi or signal. Message contents are encrypted, but anyone nearby can
				see that the Quill node is transmitting, and when.
			</p>
			{err && <p style={{ color: "var(--q-c-b42318)", fontSize: 14 }}>{err}</p>}
			{!d ? (
				<p style={{ color: C.quiet, marginTop: 24 }}>
					{q.isError ? "Couldn't load the mesh settings." : "Loading…"}
				</p>
			) : (
				<div
					style={{
						display: "flex",
						flexDirection: "column",
						gap: 16,
						marginTop: 22,
					}}
				>
					<RadioCard d={d} />
					{d.device && (
						<LimitsCard
							d={d}
							onSaved={(next) => qc.setQueryData(["meshAdmin"], next)}
						/>
					)}
					{d.device && (
						<Card
							title="Linked radios"
							sub="Each person links their own radio in My account; parents link their kids' radios in each kid's limits."
						>
							{d.links.length === 0 ? (
								<p style={{ margin: 0, fontSize: 14, color: C.quiet }}>
									No radios linked yet.
								</p>
							) : (
								<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
									{d.links.map((l) => (
										<li
											key={l.key}
											style={{
												display: "flex",
												alignItems: "center",
												gap: 12,
												flexWrap: "wrap",
												padding: "10px 0",
												borderTop: `1px solid ${C.line}`,
											}}
										>
											<div style={{ flex: 1, minWidth: 180 }}>
												<b style={{ fontWeight: 600, fontSize: 14.5 }}>
													{l.display_name}
												</b>{" "}
												<span style={{ fontSize: 13, color: C.quiet }}>
													{ROLE[l.role] ?? l.role}
												</span>
												<span
													style={{
														display: "block",
														fontSize: 13,
														color: C.quiet,
													}}
												>
													Radio{" "}
													<span
														style={{ fontFamily: "ui-monospace, monospace" }}
													>
														{l.key}
													</span>{" "}
													·{" "}
													{l.last_heard
														? `last heard ${ago(l.last_heard)}`
														: `linked ${ago(l.linked_at)}, not heard from yet`}
												</span>
											</div>
											<button
												type="button"
												style={light}
												onClick={() => unlink(l.key, l.display_name)}
												aria-label={`Unlink ${l.display_name}'s radio ${l.key}`}
											>
												Unlink
											</button>
										</li>
									))}
								</ul>
							)}
						</Card>
					)}
					{d.device && d.strangers.length > 0 && (
						<Card
							title="Radios that aren't linked"
							sub="These radios messaged the Quill node. Quill didn't answer them. The list starts fresh when Quill restarts."
						>
							<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
								{d.strangers.map((s) => (
									<li
										key={s.key}
										style={{
											display: "flex",
											gap: 12,
											padding: "8px 0",
											borderTop: `1px solid ${C.line}`,
											fontSize: 14,
										}}
									>
										<span
											style={{
												flex: 1,
												fontFamily: "ui-monospace, monospace",
											}}
										>
											{s.key}
										</span>
										<span style={{ color: C.quiet }}>
											{s.messages === 1
												? "1 message"
												: `${s.messages} messages`}
											, last {ago(s.last)}
										</span>
									</li>
								))}
							</ul>
						</Card>
					)}
				</div>
			)}
		</main>
	);
}

function RadioCard({ d }: { d: MeshAdmin }) {
	if (!d.device)
		return (
			<Card
				title="No radio set up"
				sub="Plug a MeshCore radio running the USB companion firmware into the server, then tell Quill where it is."
			>
				<ol
					style={{
						margin: 0,
						paddingLeft: 20,
						fontSize: 14,
						lineHeight: 1.6,
						color: C.ink2,
					}}
				>
					<li>
						On the Proxmox host, pass the radio into Quill's container:{" "}
						<code>
							pct set &lt;id&gt; -dev0 /dev/serial/by-id/usb-…,mode=0660
						</code>
					</li>
					<li>
						In Quill's settings file, set <code>QUILL_MESH_DEVICE</code> to that
						device path.
					</li>
					<li>Restart Quill.</li>
				</ol>
			</Card>
		);
	const r = d.radio;
	const tone = r.connected ? C.good : "var(--q-c-b45309)";
	return (
		<Card title="Radio">
			<div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
				<span
					style={{
						width: 40,
						height: 40,
						borderRadius: "50%",
						background: r.connected ? "var(--q-c-eef7f1)" : "var(--q-c-fff4e5)",
						display: "grid",
						placeItems: "center",
						flex: "none",
					}}
				>
					<MeshIcon size={20} color={tone} />
				</span>
				<div style={{ minWidth: 0, fontSize: 14, lineHeight: 1.5 }}>
					<b style={{ fontWeight: 600, fontSize: 15 }}>
						{r.connected
							? `Connected to ${r.name ?? "the radio"}`
							: r.problem
								? "Radio disconnected"
								: "Connecting to the radio…"}
					</b>
					{r.since && (
						<span style={{ color: C.quiet }}> · since {ago(r.since)}</span>
					)}
					<div style={{ color: C.quiet, overflowWrap: "anywhere" }}>
						{r.connected && r.public_key ? (
							<>
								Public key{" "}
								<span style={{ fontFamily: "ui-monospace, monospace" }}>
									{r.public_key}
								</span>
							</>
						) : (
							(r.problem ?? `Opening ${d.device}.`)
						)}
					</div>
					{!r.connected && r.problem && (
						<div style={{ color: C.quiet }}>
							Quill tries again every 5 seconds. Check the radio is plugged in
							and passed into the container.
						</div>
					)}
				</div>
			</div>
		</Card>
	);
}

function LimitsCard({
	d,
	onSaved,
}: {
	d: MeshAdmin;
	onSaved: (next: MeshAdmin) => void;
}) {
	const [form, setForm] = useState<MeshSettings>(d.settings);
	const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
	const [err, setErr] = useState<string | null>(null);
	// Take the server's values when they change underneath us.
	useEffect(() => setForm(d.settings), [d.settings]);
	const dirty =
		form.enabled !== d.settings.enabled ||
		form.daily_parts !== d.settings.daily_parts ||
		form.kid_daily_parts !== d.settings.kid_daily_parts;

	async function save() {
		setErr(null);
		setState("saving");
		try {
			onSaved(await saveMeshAdmin(form));
			setState("saved");
		} catch (e) {
			setErr(e instanceof ApiError ? e.message : "Couldn't save that.");
			setState("idle");
		}
	}

	const number = (key: "daily_parts" | "kid_daily_parts", label: string) => (
		<label style={{ display: "grid", gap: 4, fontSize: 14 }}>
			<span style={{ fontWeight: 600 }}>{label}</span>
			<input
				type="number"
				min={1}
				max={d.max_daily_parts}
				value={form[key]}
				onChange={(e) => {
					setState("idle");
					setForm({ ...form, [key]: Number(e.target.value) || 0 });
				}}
				style={{
					width: 110,
					border: `1px solid ${C.line2}`,
					borderRadius: 10,
					padding: "9px 12px",
					font: "inherit",
					background: "var(--q-c-ffffff)",
					color: C.ink,
				}}
			/>
		</label>
	);

	return (
		<Card
			title="Answering and limits"
			sub="A long answer goes out a few short messages at a time. These caps keep Quill from using too much of the mesh that the neighbours share."
		>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 14,
					padding: "4px 0 12px",
				}}
			>
				<div style={{ flex: 1 }}>
					<b style={{ fontWeight: 600, fontSize: 14.5 }}>
						Answer over the mesh
					</b>
					<span style={{ display: "block", fontSize: 13, color: C.quiet }}>
						{form.enabled
							? "Quill answers linked radios."
							: "Off: Quill ignores every message from the radio."}
					</span>
				</div>
				<button
					type="button"
					role="switch"
					aria-checked={form.enabled}
					aria-label="Answer over the mesh"
					onClick={() => {
						setState("idle");
						setForm({ ...form, enabled: !form.enabled });
					}}
					style={{
						border: 0,
						background: "none",
						padding: 4,
						cursor: "pointer",
						display: "grid",
					}}
				>
					<Switch on={form.enabled} />
				</button>
			</div>
			<div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
				{number("daily_parts", "Messages a day, grown-ups")}
				{number("kid_daily_parts", "Messages a day, kids")}
			</div>
			<div
				style={{
					display: "flex",
					gap: 12,
					alignItems: "center",
					marginTop: 14,
				}}
			>
				<button
					type="button"
					style={dark}
					disabled={!dirty || state === "saving"}
					onClick={save}
				>
					{state === "saving"
						? "Saving…"
						: state === "saved"
							? "Saved"
							: "Save"}
				</button>
				{err && (
					<span style={{ color: "var(--q-c-b42318)", fontSize: 14 }}>
						{err}
					</span>
				)}
			</div>
		</Card>
	);
}

function Card({
	title,
	sub,
	children,
}: {
	title: string;
	sub?: string;
	children: ReactNode;
}) {
	return (
		<section
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 20,
				background: "var(--q-c-ffffff)",
				padding: "16px 18px",
			}}
		>
			<h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 600 }}>{title}</h2>
			{sub && (
				<p
					style={{
						margin: "4px 0 0",
						fontSize: 13.5,
						color: C.quiet,
						lineHeight: 1.45,
					}}
				>
					{sub}
				</p>
			)}
			<div style={{ marginTop: 14 }}>{children}</div>
		</section>
	);
}
