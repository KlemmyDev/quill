// Quill's service worker: shows "your reply is ready" notifications and
// opens the chat when one is tapped. It doesn't cache anything, so the app
// always loads fresh from the home server.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
	let note = {};
	try {
		note = e.data ? e.data.json() : {};
	} catch {
		note = { body: e.data ? e.data.text() : "" };
	}
	const title = note.title || "Quill";
	e.waitUntil(
		self.registration.showNotification(title, {
			body: note.body || "Your reply is ready.",
			tag: note.tag || "quill",
			renotify: true,
			icon: "/icon-192.png",
			badge: "/icon-192.png",
			data: { url: note.url || "/" },
		}),
	);
});

self.addEventListener("notificationclick", (e) => {
	e.notification.close();
	const url = new URL(e.notification.data?.url || "/", self.location.origin).href;
	e.waitUntil(
		(async () => {
			const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
			// Reuse an open Quill window: bring it forward on that chat.
			for (const c of open) {
				if (new URL(c.url).origin !== self.location.origin) continue;
				await c.focus();
				if (c.url !== url && "navigate" in c) await c.navigate(url).catch(() => {});
				return;
			}
			await self.clients.openWindow(url);
		})(),
	);
});
