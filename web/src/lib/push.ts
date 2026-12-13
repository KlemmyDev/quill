import { useEffect } from "react";
import { request } from "./api";

/**
 * "Tell me when a reply is ready": Web Push through Quill's service worker.
 * On iPhone this only works once Quill is on the Home Screen (iOS 16.4+).
 */

export type PushState =
	| "unsupported" // this browser can't
	| "needs-install" // iPhone/iPad in Safari: add to Home Screen first
	| "needs-https" // push only works on https (or localhost)
	| "blocked" // the person said no; only browser settings can undo it
	| "off"
	| "on";

const isIos = () =>
	typeof navigator !== "undefined" &&
	(/iPad|iPhone|iPod/.test(navigator.userAgent) ||
		(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

const isInstalled = () =>
	window.matchMedia("(display-mode: standalone)").matches ||
	(navigator as Navigator & { standalone?: boolean }).standalone === true;

async function registration() {
	return navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

export async function pushState(): Promise<PushState> {
	if (typeof window === "undefined") return "unsupported";
	if (!window.isSecureContext) return "needs-https";
	const supported =
		"serviceWorker" in navigator &&
		"PushManager" in window &&
		"Notification" in window;
	if (!supported)
		return isIos() && !isInstalled() ? "needs-install" : "unsupported";
	if (Notification.permission === "denied") return "blocked";
	const reg = await navigator.serviceWorker.getRegistration("/");
	const sub = await reg?.pushManager.getSubscription();
	return sub && Notification.permission === "granted" ? "on" : "off";
}

function keyBytes(b64: string) {
	const pad = "=".repeat((4 - (b64.length % 4)) % 4);
	const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
	return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Ask for permission (call from a tap) and subscribe this device. */
export async function enablePush(): Promise<PushState> {
	const permission = await Notification.requestPermission();
	if (permission !== "granted")
		return permission === "denied" ? "blocked" : "off";
	const reg = await registration();
	await navigator.serviceWorker.ready;
	const { key } = await request<{ key: string }>("GET", "/push/key");
	let sub = await reg.pushManager.getSubscription();
	// A subscription made with another server key can't be reused.
	const current = sub?.options.applicationServerKey;
	if (sub && current) {
		const a = new Uint8Array(current);
		const b = keyBytes(key);
		if (a.length !== b.length || a.some((x, i) => x !== b[i])) {
			await sub.unsubscribe();
			sub = null;
		}
	}
	sub ??= await reg.pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: keyBytes(key),
	});
	await request("POST", "/push/subscribe", sub.toJSON());
	return "on";
}

export async function disablePush(): Promise<PushState> {
	const reg = await navigator.serviceWorker.getRegistration("/");
	const sub = await reg?.pushManager.getSubscription();
	if (sub) {
		await request("POST", "/push/unsubscribe", {
			endpoint: sub.endpoint,
		}).catch(() => {});
		await sub.unsubscribe();
	}
	return "off";
}

export const testPush = () =>
	request<{ sent: number }>("POST", "/push/test", {});

/**
 * Keep the service worker installed, and tell Quill whether it's on screen,
 * so a finished reply only buzzes when you've looked away.
 */
export function usePushPresence() {
	useEffect(() => {
		if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
		// Only re-register once someone has turned notifications on.
		void navigator.serviceWorker.getRegistration("/").then((reg) => {
			if (reg) void reg.update().catch(() => {});
		});
		const say = (visible: boolean) =>
			fetch("/api/push/presence", {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ visible }),
				keepalive: true,
			}).catch(() => {});
		// On screen means visible and focused: a window left behind another
		// app on a computer still deserves a nudge.
		const looking = () =>
			document.visibilityState === "visible" && document.hasFocus();
		const now = () => say(looking());
		const gone = () => say(false);
		now();
		const beat = setInterval(() => {
			if (looking()) now();
		}, 60_000);
		document.addEventListener("visibilitychange", now);
		window.addEventListener("focus", now);
		window.addEventListener("blur", now);
		window.addEventListener("pagehide", gone);
		return () => {
			clearInterval(beat);
			document.removeEventListener("visibilitychange", now);
			window.removeEventListener("focus", now);
			window.removeEventListener("blur", now);
			window.removeEventListener("pagehide", gone);
		};
	}, []);
}
