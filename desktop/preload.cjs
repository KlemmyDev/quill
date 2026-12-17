// What the desktop app adds to pages. The main process checks every request
// against the page that sent it. Any Quill page in the app (this computer's,
// or the home Quill the app is connected to) gets notifications and the
// folder tools: the picker, "Open in", and paths of dropped folders. Quill on
// this computer also gets quillDesktop (Code mode's linked folders). The
// first-launch screen gets the network scan and the choice.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

// Quill on this computer (not a home Quill): asked of the app, not guessed
// from the address.
const local = location.protocol !== "file:" && ipcRenderer.sendSync("quill:is-local") === true;

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("quillChooser", {
    state: () => ipcRenderer.invoke("chooser:state"),
    scan: () => ipcRenderer.invoke("chooser:scan"),
    check: (url) => ipcRenderer.invoke("chooser:check", String(url)),
    choose: (c) => ipcRenderer.invoke("chooser:choose", c),
  });
} else {
  const folders = {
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
  };
  contextBridge.exposeInMainWorld("quillShell", {
    notify: (n) => ipcRenderer.invoke("quill:notify", { title: String(n?.title ?? ""), body: String(n?.body ?? ""), path: String(n?.path ?? "") }),
  });
  contextBridge.exposeInMainWorld("quillFolders", folders);
  if (local) contextBridge.exposeInMainWorld("quillDesktop", folders);
}
