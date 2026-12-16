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
