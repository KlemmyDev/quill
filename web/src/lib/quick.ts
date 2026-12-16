/**
 * The desktop app's Quick Ask window (opened with ⌥Space) shows just the
 * chat: no rail, no tabs, no chats list. It's opened at /chat?quick=1; the
 * window remembers that for the rest of its life (sessionStorage is per
 * window), so it stays compact after moving on to /chat/<id>.
 */
// Read at startup, before the router tidies the address and drops ?quick=1.
if (typeof window !== "undefined") {
	try {
		if (new URLSearchParams(window.location.search).get("quick") === "1")
			sessionStorage.setItem("quill-quick", "1");
	} catch {}
}

export function isQuick(): boolean {
	if (typeof window === "undefined") return false;
	try {
		if (new URLSearchParams(window.location.search).get("quick") === "1")
			sessionStorage.setItem("quill-quick", "1");
		return sessionStorage.getItem("quill-quick") === "1";
	} catch {
		return false;
	}
}
