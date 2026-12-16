// The desktop app (Mac and Windows), downloaded from this Quill. Admins
// upload each new build here; the app checks this page's info for updates.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { C } from "#/components/shell";
import { desktop } from "#/lib/desktop";
import { useMe } from "#/lib/session";

export const Route = createFileRoute("/_app/settings/desktop")({
	component: DesktopPage,
});

type Build = { version: string; file: string; size: number; url: string };
type Info = { mac: Build | null; windows: Build | null };

async function info(): Promise<Info> {
	const r = await fetch("/api/desktop");
	if (!r.ok) throw new Error("Couldn't load the desktop app info.");
	return r.json();
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

function DesktopPage() {
	const me = useMe();
	const admin = me.role === "admin";
	const qc = useQueryClient();
	const q = useQuery({ queryKey: ["desktop-builds"], queryFn: info });
	const picker = useRef<HTMLInputElement>(null);
	const [progress, setProgress] = useState<number | null>(null);
	const [note, setNote] = useState<string | null>(null);
	const inApp =
		!!desktop() || (typeof window !== "undefined" && "quillShell" in window);

	function upload(f: File) {
		setNote(null);
		setProgress(0);
		const x = new XMLHttpRequest();
		x.open("POST", "/api/desktop");
		x.setRequestHeader("x-filename", f.name);
		x.upload.onprogress = (e) =>
			e.lengthComputable && setProgress(e.loaded / e.total);
		x.onload = () => {
			setProgress(null);
			try {
				const r = JSON.parse(x.responseText);
				if (x.status >= 400) setNote(r.error?.message ?? "That didn't work.");
				else
					setNote(
						`Quill ${r.version} for ${r.platform === "mac" ? "Mac" : "Windows"} is ready to download.`,
					);
			} catch {
				setNote("That didn't work.");
			}
			void qc.invalidateQueries({ queryKey: ["desktop-builds"] });
		};
		x.onerror = () => {
			setProgress(null);
			setNote("The upload stopped part way. Try again.");
		};
		x.send(f);
	}

	const builds = [
		{
			id: "mac",
			label: "Mac",
			sub: "Apple silicon · macOS 12 or later",
			b: q.data?.mac,
		},
		{
			id: "windows",
			label: "Windows",
			sub: "64-bit · Windows 10 or later",
			b: q.data?.windows,
		},
	] as const;

	return (
		<div
			style={{
				flex: 1,
				minWidth: 0,
				padding: "26px 40px 48px",
				boxSizing: "border-box",
				maxWidth: 860,
				display: "flex",
				flexDirection: "column",
				gap: 18,
			}}
		>
			<header>
				<h1
					style={{
						margin: 0,
						fontFamily: C.serif,
						fontWeight: 400,
						fontSize: 40,
						lineHeight: 1.05,
					}}
				>
					Desktop app
				</h1>
				<p
					style={{
						margin: "6px 0 0",
						fontSize: 15,
						color: C.quiet,
						lineHeight: 1.5,
						maxWidth: 620,
					}}
				>
					Quill as an app on your computer. Use the family Quill in a window, or
					run Quill on the computer itself to work on code in its folders, with
					Blender and Roblox Studio.
				</p>
			</header>
			{inApp && (
				<p style={{ margin: 0, fontSize: 14, color: C.quiet }}>
					You're using the desktop app now.
				</p>
			)}
			<div
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
					gap: 12,
				}}
			>
				{builds.map(({ id, label, sub, b }) => (
					<section
						key={id}
						style={{
							border: `1px solid ${C.line}`,
							borderRadius: 18,
							padding: 18,
							display: "flex",
							flexDirection: "column",
							gap: 6,
							background: C.surface,
						}}
					>
						<div style={{ fontWeight: 700, fontSize: 17 }}>{label}</div>
						<div style={{ fontSize: 13.5, color: C.quiet }}>{sub}</div>
						{b ? (
							<>
								<div style={{ fontSize: 13.5, color: C.quiet }}>
									Version {b.version} · {mb(b.size)}
								</div>
								<a
									href={b.url}
									download
									className="q-btn"
									style={{
										marginTop: 8,
										alignSelf: "flex-start",
										borderRadius: 999,
										padding: "9px 18px",
										background: C.ink,
										color: "var(--q-c-ffffff)",
										fontWeight: 600,
										fontSize: 14.5,
										textDecoration: "none",
									}}
								>
									Download for {label}
								</a>
							</>
						) : (
							<div style={{ fontSize: 14, color: C.quiet, marginTop: 8 }}>
								{q.isLoading ? "Checking…" : "Not uploaded yet."}
							</div>
						)}
					</section>
				))}
			</div>
			<section style={{ fontSize: 14, color: C.quiet, lineHeight: 1.55 }}>
				<strong style={{ color: C.ink }}>Installing on a Mac:</strong> open the
				download, drag Quill into Applications, then right-click Quill and
				choose Open the first time (it isn't signed by Apple). After that it
				opens normally, and tells you when a new version is here.
			</section>
			{admin && (
				<section
					style={{
						borderTop: `1px solid ${C.line}`,
						paddingTop: 18,
						display: "flex",
						flexDirection: "column",
						gap: 8,
					}}
				>
					<div style={{ fontWeight: 700, fontSize: 16 }}>
						Offer a new version
					</div>
					<p
						style={{ margin: 0, fontSize: 14, color: C.quiet, lineHeight: 1.5 }}
					>
						Build it on a Mac with <code>scripts/build-desktop.sh</code>, then
						upload the file from <code>desktop/release</code> here. It replaces
						the old one, and apps check for it daily.
					</p>
					<input
						ref={picker}
						type="file"
						accept=".dmg,.exe"
						hidden
						onChange={(e) => {
							const f = e.target.files?.[0];
							if (f) upload(f);
							e.target.value = "";
						}}
					/>
					<button
						type="button"
						className="q-btn"
						disabled={progress !== null}
						onClick={() => picker.current?.click()}
						style={{
							alignSelf: "flex-start",
							border: `1px solid ${C.line}`,
							borderRadius: 999,
							padding: "8px 16px",
							background: "transparent",
							font: "inherit",
							fontSize: 14,
							fontWeight: 600,
							color: C.ink,
							cursor: "pointer",
						}}
					>
						{progress !== null
							? `Uploading… ${Math.round(progress * 100)}%`
							: "Upload .dmg or .exe…"}
					</button>
					{note && <p style={{ margin: 0, fontSize: 14 }}>{note}</p>}
				</section>
			)}
		</div>
	);
}
