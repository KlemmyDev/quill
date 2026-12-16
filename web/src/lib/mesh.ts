import { request } from "./api";

/** MeshChats: radios linked to your account, for messaging Quill over a MeshCore mesh. */

export interface MeshLink {
	/** First 12 hex characters of the radio's public key. */
	key: string;
	linked_at: number;
	last_heard: number | null;
}

export interface MeshStatus {
	/** The server has a radio plugged in and set up. */
	enabled: boolean;
	links: MeshLink[];
}

export const meshStatus = () => request<MeshStatus>("GET", "/mesh");

export const meshCode = () =>
	request<{ code: string; expires_in: number }>("POST", "/mesh/code", {});

export const meshUnlink = (key: string) =>
	request<{ ok: true }>("DELETE", `/mesh/links/${encodeURIComponent(key)}`);

// ---------- A kid's radios, for their parent ----------

export interface KidMesh extends MeshStatus {
	/** A parent has turned the mesh on for this kid. */
	allowed: boolean;
	/** Answer parts a kid can be sent per day. */
	daily_parts: number;
}

export const kidMesh = (kidId: string) =>
	request<KidMesh>("GET", `/kids/${encodeURIComponent(kidId)}/mesh`);

export const setKidMesh = (kidId: string, allowed: boolean) =>
	request<KidMesh>("PUT", `/kids/${encodeURIComponent(kidId)}/mesh`, {
		allowed,
	});

export const kidMeshCode = (kidId: string) =>
	request<{ code: string; expires_in: number }>(
		"POST",
		`/kids/${encodeURIComponent(kidId)}/mesh/code`,
		{},
	);

export const kidMeshUnlink = (kidId: string, key: string) =>
	request<{ ok: true }>(
		"DELETE",
		`/kids/${encodeURIComponent(kidId)}/mesh/links/${encodeURIComponent(key)}`,
	);

// ---------- The admin's page ----------

export interface MeshSettings {
	/** Off: Quill ignores every message from the radio. */
	enabled: boolean;
	daily_parts: number;
	kid_daily_parts: number;
}

export interface RadioStatus {
	connected: boolean;
	name: string | null;
	public_key: string | null;
	problem: string | null;
	since: number | null;
}

export interface AnyMeshLink extends MeshLink {
	user_id: string;
	display_name: string;
	role: "admin" | "parent" | "kid";
}

export interface MeshAdmin {
	/** The serial device from QUILL_MESH_DEVICE, or null if none is set. */
	device: string | null;
	radio: RadioStatus;
	settings: MeshSettings;
	max_daily_parts: number;
	links: AnyMeshLink[];
	/** Unlinked radios that messaged Quill since it started. */
	strangers: { key: string; messages: number; last: number }[];
}

export const meshAdmin = () => request<MeshAdmin>("GET", "/mesh/admin");

export const saveMeshAdmin = (s: MeshSettings) =>
	request<MeshAdmin>("PUT", "/mesh/admin", s);

export const meshAdminUnlink = (key: string) =>
	request<MeshAdmin>("DELETE", `/mesh/admin/links/${encodeURIComponent(key)}`);
