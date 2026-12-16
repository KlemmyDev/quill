/**
 * What the Quill desktop app adds to the page (from desktop/preload.cjs).
 * Undefined in a browser.
 */
export interface QuillDesktop {
	/** "darwin", "win32" or "linux". */
	platform: string;
	/** A native folder picker. Null when cancelled. */
	pickFolder: () => Promise<string | null>;
	/** Open a folder in Finder or Explorer. */
	showFolder: (path: string) => Promise<void>;
	/** Editors and terminals on this computer a folder can open in. */
	editors: () => Promise<{ id: string; label: string }[]>;
	/** Open a folder in one of them ("finder" for Finder or Explorer). */
	openIn: (id: string, path: string) => Promise<boolean>;
	/** A dropped file's or folder's path on this computer. */
	pathFor: (file: File) => string | null;
	isFolder: (path: string) => Promise<boolean>;
}

/** In the desktop app with any Quill (home too): notifications. */
export function shellNotify(title: string, body: string, path: string) {
	if (typeof window === "undefined") return;
	const s = (
		window as unknown as {
			quillShell?: {
				notify: (n: { title: string; body: string; path: string }) => void;
			};
		}
	).quillShell;
	s?.notify({ title, body, path });
}

export function desktop(): QuillDesktop | undefined {
	if (typeof window === "undefined") return undefined;
	return (window as unknown as { quillDesktop?: QuillDesktop }).quillDesktop;
}

/** "this Mac", "this PC" or "this computer". */
export function thisComputer() {
	const p = desktop()?.platform;
	return p === "darwin"
		? "this Mac"
		: p === "win32"
			? "this PC"
			: "this computer";
}
