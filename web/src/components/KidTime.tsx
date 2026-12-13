import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
	ApiError,
	api,
	type Limits,
	type TimeRequest,
	type TimeWindow,
} from "#/lib/api";
import { C } from "./shell";

const timeField = {
	font: "inherit",
	fontSize: 15,
	minHeight: 38,
	border: "1px solid var(--q-c-d8d8d3)",
	borderRadius: 10,
	padding: "0 8px",
	background: "var(--q-c-ffffff)",
	color: C.ink,
	boxSizing: "border-box",
} as const;

const CAPS: [number, string][] = [
	[0, "No limit"],
	[30, "30 min"],
	[45, "45 min"],
	[60, "1h"],
	[90, "1h 30m"],
	[120, "2h"],
	[180, "3h"],
	[240, "4h"],
];

function Row({
	label,
	w,
	onChange,
}: {
	label: string;
	w: TimeWindow;
	onChange: (w: TimeWindow) => void;
}) {
	const id = label.toLowerCase().replace(/\s/g, "-");
	const caps = CAPS.some(([m]) => m === w.minutes)
		? CAPS
		: [...CAPS, [w.minutes, `${w.minutes} min`] as [number, string]];
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
			<span style={{ fontSize: 13, color: C.ink3, fontWeight: 600 }}>
				{label}
			</span>
			<div
				style={{
					display: "flex",
					alignItems: "center",
					gap: 8,
					fontSize: 14,
					flexWrap: "wrap",
				}}
			>
				<input
					type="time"
					aria-label={`${label} from`}
					id={`${id}-from`}
					value={w.from}
					onChange={(e) => onChange({ ...w, from: e.target.value })}
					style={{ ...timeField, width: 132 }}
				/>
				<span style={{ color: C.quiet }}>to</span>
				<input
					type="time"
					aria-label={`${label} until`}
					value={w.until}
					onChange={(e) => onChange({ ...w, until: e.target.value })}
					style={{ ...timeField, width: 132 }}
				/>
				<span
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 8,
						whiteSpace: "nowrap",
					}}
				>
					<span style={{ color: C.quiet, marginLeft: 6 }}>up to</span>
					<select
						aria-label={`${label} daily limit`}
						value={w.minutes}
						onChange={(e) =>
							onChange({ ...w, minutes: Number(e.target.value) })
						}
						style={{ ...timeField, width: 110 }}
					>
						{caps.map(([m, l]) => (
							<option key={m} value={m}>
								{l}
							</option>
						))}
					</select>
				</span>
			</div>
		</div>
	);
}

/** "When they can use Quill": shown on a kid's settings card. */
export function KidHours({
	userId,
	name,
	value,
	onChange,
}: {
	userId: string;
	name: string;
	value: Limits;
	onChange: (l: Limits) => void;
}) {
	const qc = useQueryClient();
	const { data } = useQuery({
		queryKey: ["limits", userId],
		queryFn: () => api.limits(userId),
	});
	const [gave, setGave] = useState(false);
	const status = data?.status;

	async function give() {
		await api.giveTime(userId, 15);
		setGave(true);
		await qc.invalidateQueries({ queryKey: ["limits", userId] });
		await qc.invalidateQueries({ queryKey: ["timeRequests"] });
	}

	return (
		<div
			style={{
				border: `1px solid ${C.line}`,
				borderRadius: 14,
				padding: "14px 16px",
				display: "flex",
				flexDirection: "column",
				gap: 10,
			}}
		>
			<label
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					fontSize: 15,
					fontWeight: 600,
				}}
			>
				<input
					type="checkbox"
					checked={value.on}
					onChange={(e) => onChange({ ...value, on: e.target.checked })}
					style={{ width: 18, height: 18, accentColor: C.ink }}
				/>
				When {name} can use Quill
			</label>
			{value.on && (
				<>
					<p style={{ margin: 0, fontSize: 13, color: C.quiet }}>
						Outside these times {name} sees "Quill is resting", and can ask you
						for more time.
					</p>
					<Row
						label="School days"
						w={value.school}
						onChange={(school) => onChange({ ...value, school })}
					/>
					<Row
						label="Weekends"
						w={value.weekend}
						onChange={(weekend) => onChange({ ...value, weekend })}
					/>
					{status && (
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 10,
								fontSize: 13,
								color: C.ink3,
								flexWrap: "wrap",
							}}
						>
							<span>
								Today: {status.minutes_used} min used
								{status.minutes_left !== null &&
									` · ${status.minutes_left} min left`}
								{!status.open && " · resting now"}
							</span>
							<button
								type="button"
								onClick={give}
								style={{
									border: `1px solid ${C.line2}`,
									background: "var(--q-c-ffffff)",
									borderRadius: 999,
									padding: "0 12px",
									minHeight: 32,
									fontSize: 13,
									fontWeight: 600,
									color: C.ink,
									cursor: "pointer",
								}}
							>
								{gave ? "Gave 15 more minutes" : "Give 15 more minutes"}
							</button>
						</div>
					)}
				</>
			)}
		</div>
	);
}

/** Load a kid's saved hours for editing. */
export function useKidLimits(userId: string, enabled: boolean) {
	return useQuery({
		queryKey: ["limits", userId],
		queryFn: () => api.limits(userId),
		enabled,
	});
}

/** Open "more time" requests, for parents. */
export function TimeRequests() {
	const qc = useQueryClient();
	const { data = [] } = useQuery({
		queryKey: ["timeRequests"],
		queryFn: api.timeRequests,
		refetchInterval: 30_000,
	});
	const [error, setError] = useState<string | null>(null);
	if (data.length === 0) return null;

	async function answer(r: TimeRequest, yes: boolean) {
		setError(null);
		try {
			if (yes) await api.giveTime(r.user_id, 15);
			else await api.dismissTimeRequest(r.user_id);
			await qc.invalidateQueries({ queryKey: ["timeRequests"] });
			await qc.invalidateQueries({ queryKey: ["limits", r.user_id] });
		} catch (e) {
			setError(e instanceof ApiError ? e.message : "That didn't work.");
		}
	}

	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
			{data.map((r) => (
				<div
					key={r.user_id}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 12,
						background: "var(--q-c-fdf6ea)",
						borderRadius: 14,
						padding: "10px 14px",
						flexWrap: "wrap",
					}}
				>
					<span style={{ flex: 1, minWidth: 200, fontSize: 15 }}>
						<b style={{ fontWeight: 600 }}>{r.display_name}</b> asked for 15
						more minutes
						<span style={{ color: C.quiet }}>
							{" "}
							·{" "}
							{new Date(r.asked_at * 1000).toLocaleTimeString(undefined, {
								hour: "numeric",
								minute: "2-digit",
							})}
						</span>
					</span>
					<button
						type="button"
						onClick={() => answer(r, true)}
						style={{
							border: 0,
							background: C.ink,
							color: "var(--q-c-ffffff)",
							borderRadius: 10,
							padding: "0 14px",
							minHeight: 38,
							fontSize: 14,
							fontWeight: 600,
							cursor: "pointer",
						}}
					>
						Give 15 minutes
					</button>
					<button
						type="button"
						onClick={() => answer(r, false)}
						style={{
							border: 0,
							background: "none",
							fontSize: 14,
							fontWeight: 600,
							color: C.ink,
							minHeight: 38,
							padding: "0 6px",
							cursor: "pointer",
						}}
					>
						Not today
					</button>
				</div>
			))}
			{error && (
				<p style={{ margin: 0, fontSize: 13, color: "var(--q-c-b42318)" }}>
					{error}
				</p>
			)}
		</div>
	);
}
