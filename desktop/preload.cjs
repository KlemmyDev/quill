// What the desktop app adds to pages. The main process checks every request
// against the page that sent it: Quill running on this computer gets the
// folder picker and "Show in Finder"; the first-launch screen gets the
// network scan and the choice. A home Quill gets nothing.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin);

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("quillChooser", {
    state: () => ipcRenderer.invoke("chooser:state"),
    scan: () => ipcRenderer.invoke("chooser:scan"),
    check: (url) => ipcRenderer.invoke("chooser:check", String(url)),
    choose: (c) => ipcRenderer.invoke("chooser:choose", c),
  });
} else {
  // Any Quill page (home or this computer): notifications when it's behind.
  contextBridge.exposeInMainWorld("quillShell", {
    notify: (n) => ipcRenderer.invoke("quill:notify", { title: String(n?.title ?? ""), body: String(n?.body ?? ""), path: String(n?.path ?? "") }),
  });
}
if (local) {
  contextBridge.exposeInMainWorld("quillDesktop", {
    platform: process.platform,
    pickFolder: () => ipcRenderer.invoke("quill:pick-folder"),
    showFolder: (path) => ipcRenderer.invoke("quill:show-folder", String(path)),
    editors: () => ipcRenderer.invoke("quill:editors"),
    openIn: (id, path) => ipcRenderer.invoke("quill:open-in", String(id), String(path)),
    /** A dropped file's or folder's path on this computer. */
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file) || null;
      } catch {
        return null;
      }
    },
    isFolder: (path) => ipcRenderer.invoke("quill:is-folder", String(path)),
  });
}
