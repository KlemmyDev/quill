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
