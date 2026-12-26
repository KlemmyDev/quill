import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ConfirmDialog } from "#/components/Dialog";
import { TextField } from "#/components/form";
import { C } from "#/components/shell";
import { ApiError } from "#/lib/api";
import { githubApi } from "#/lib/builds";
import { dark, h1, light, page } from "./connections/index";

// Admins: connect GitHub (where websites are saved and pull requests go), and
// set up the separate container apps are worked on in.

export const Route = createFileRoute("/_app/settings/github")({
	validateSearch: (s: Record<string, unknown>): { problem?: string } =>
		typeof s.problem === "string" ? { problem: s.problem } : {},
	component: GithubPage,
});

const text = {
	margin: "6px 0 0",
	fontSize: 14.5,
	lineHeight: 1.5,
	color: C.quiet,
} as const;

function GithubPage() {
	const { problem } = Route.useSearch();
	const q = useQuery({
		queryKey: ["github"],
		queryFn: githubApi.status,
		refetchInterval: 8000,
	});
	const d = q.data;
	return (
		<main className="q-pad" style={{ ...page, maxWidth: 720 }}>
			<h1 style={h1}>GitHub and coding</h1>
			<p style={text}>
				Build works without any of this. Connect GitHub to keep a copy of
				everyone's websites, and add a coding container to work on your apps.
			</p>
			{problem && (
				<p role="alert" style={{ ...text, color: "var(--q-c-b42318)" }}>
					{problem === "expired"
						? "That took too long, or was started somewhere else. Connect again."
						: "GitHub didn't finish connecting. Try again."}
				</p>
			)}
			{q.isError && (
				<p role="alert" style={{ ...text, color: "var(--q-c-b42318)" }}>
					Couldn't load these settings.
				</p>
			)}
			{d && (
				<>
					<Accounts accounts={d.accounts} />
					<Container
						set={d.worker.set}
						online={d.worker.online}
						repo={d.repo}
					/>
				</>
			)}
		</main>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section
			style={{
				marginTop: 28,
				paddingTop: 22,
				borderTop: `1px solid ${C.line}`,
			}}
		>
			<h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{title}</h2>
			{children}
		</section>
	);
}

type Account = Awaited<ReturnType<typeof githubApi.status>>["accounts"][number];

function Accounts({ accounts }: { accounts: Account[] }) {
	const qc = useQueryClient();
	const [org, setOrg] = useState("");
	const [adding, setAdding] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [removing, setRemoving] = useState<Account | null>(null);

	/** GitHub makes the app from a form posted by the admin's own browser. */
	async function connect(to: string) {
		setError(null);
		try {
			const r = await githubApi.connect(to);
			const f = document.createElement("form");
			f.method = "post";
			f.action = r.url;
			const i = document.createElement("input");
			i.type = "hidden";
			i.name = "manifest";
			i.value = r.manifest;
			f.append(i);
			document.body.append(f);
			f.submit();
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "That didn't work.");
		}
	}

	return (
		<Section title="GitHub">
			<p style={text}>
				Websites are saved to private repositories of their own. For apps, Quill
				opens pull requests and you merge them.
			</p>
			{accounts.map((a) => (
				<div
					key={a.id}
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						gap: 10,
						marginTop: 14,
					}}
				>
					<span style={{ flex: 1, minWidth: 180 }}>
						<b style={{ fontWeight: 600 }}>{a.owner}</b>
						<span style={{ display: "block", fontSize: 14, color: C.quiet }}>
							{a.installed
								? a.org
									? "Connected"
									: "Connected (your own account)"
								: "One more step: install it and pick repositories"}
						</span>
					</span>
					<a
						href={a.install_url}
						target="_blank"
						rel="noreferrer"
						style={a.installed ? light : dark}
					>
						{a.installed ? "Choose repositories" : "Install on GitHub"}
					</a>
					<button type="button" style={light} onClick={() => setRemoving(a)}>
						Disconnect
					</button>
				</div>
			))}
			{accounts.length > 0 && !adding ? (
				<button
					type="button"
					style={{ ...light, marginTop: 14 }}
					onClick={() => setAdding(true)}
				>
					Connect another account
				</button>
			) : (
				<form
					onSubmit={(e) => {
						e.preventDefault();
						void connect(org);
					}}
					style={{ marginTop: 18, maxWidth: 440 }}
				>
					<TextField
						label="Your family's GitHub organisation"
						value={org}
						onChange={(e) => setOrg(e.target.value)}
						autoCapitalize="none"
						autoCorrect="off"
						hint="New websites are saved here. A free one works. Leave it empty to use your own account, which is fine for working on apps, but GitHub may not let Quill make new repositories there."
					/>
					<button type="submit" style={{ ...dark, marginTop: 14 }}>
						Connect on GitHub
					</button>
					<p style={text}>
						GitHub asks you to make a private app and pick its repositories. It
						can read and write code, open pull requests and make repositories.
						GitHub's permission for making repositories also covers their
						settings and deleting them. Quill doesn't do either, and people and
						models only ever get to it through Build.
					</p>
				</form>
			)}
			{error && (
				<p role="alert" style={{ ...text, color: "var(--q-c-b42318)" }}>
					{error}
				</p>
			)}
			<ConfirmDialog
				open={!!removing}
				onClose={() => setRemoving(null)}
				title={`Disconnect ${removing?.owner ?? ""}?`}
				body="Websites stop being saved there and Quill forgets its key. Nothing on GitHub is deleted; remove the app itself in your GitHub settings."
				confirm="Disconnect"
				danger
				onConfirm={async () => {
					if (removing) await githubApi.disconnect(removing.id);
					await qc.invalidateQueries({ queryKey: ["github"] });
				}}
			/>
		</Section>
	);
}

function Container({
	set,
	online,
	repo,
}: {
	set: boolean;
	online: boolean;
	repo: string;
}) {
	const qc = useQueryClient();
	const [key, setKey] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [removing, setRemoving] = useState(false);
	const [copied, setCopied] = useState(false);
	async function setup() {
		setError(null);
		try {
			setKey((await githubApi.workerSetup()).key);
			await qc.invalidateQueries({ queryKey: ["github"] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "That didn't work.");
		}
	}
	const command = `curl -fsSL https://raw.githubusercontent.com/${repo}/main/scripts/install-worker.sh | QUILL_URL=${window.location.origin} QUILL_WORKER_KEY=${key} bash`;
	return (
		<Section title="Coding container">
			<p style={text}>
				A separate Debian container where Quill checks out your apps, runs their
				tests and makes changes. It never gets your family's data or a GitHub
				key. Only admins can use it.
			</p>
			<p style={{ margin: "12px 0 0", fontWeight: 600 }}>
				{online
					? "Connected"
					: set
						? "Not connected right now"
						: "Not set up yet"}
			</p>
			{key && !online && (
				<>
					<p style={{ ...text, color: C.ink3 }}>
						Make a new Debian 12 or newer container in Proxmox (4 cores, 8 GB of
						memory and 40 GB of disk suit Quill itself). Then run this in it as
						root. This key is only shown once.
					</p>
					<pre
						style={{
							margin: "10px 0 0",
							padding: "12px 14px",
							borderRadius: 12,
							background: "#15161a",
							color: "#e9e9e4", // theme: keep (dark code panel)
							fontFamily: C.mono,
							fontSize: 12.5,
							lineHeight: 1.5,
							whiteSpace: "pre-wrap",
							wordBreak: "break-all",
						}}
					>
						{command}
					</pre>
				</>
			)}
			<div
				style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 14 }}
			>
				{key && !online && (
					<button
						type="button"
						style={dark}
						onClick={async () => {
							try {
								await navigator.clipboard.writeText(command);
								setCopied(true);
							} catch {
								setError("Couldn't copy. Select the command and copy it.");
							}
						}}
					>
						{copied ? "Copied" : "Copy command"}
					</button>
				)}
				{!key && (
					<button
						type="button"
						style={set ? light : dark}
						onClick={() => void setup()}
					>
						{set ? "Make a new key" : "Set it up"}
					</button>
				)}
				{set && (
					<button type="button" style={light} onClick={() => setRemoving(true)}>
						Turn off
					</button>
				)}
			</div>
			{error && (
				<p role="alert" style={{ ...text, color: "var(--q-c-b42318)" }}>
					{error}
				</p>
			)}
			<ConfirmDialog
				open={removing}
				onClose={() => setRemoving(false)}
				title="Turn off the coding container?"
				body="Its key stops working straight away, so Quill can't run anything there. Your apps on GitHub aren't touched. Changes that aren't in a pull request yet stay in the container."
				confirm="Turn off"
				danger
				onConfirm={async () => {
					await githubApi.workerRemove();
					setKey(null);
					await qc.invalidateQueries({ queryKey: ["github"] });
				}}
			/>
		</Section>
	);
}
