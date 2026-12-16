// What the desktop app adds to pages. The main process checks every request
// against the page that sent it: Quill running on this computer gets the
// folder picker and "Show in Finder"; the first-launch screen gets the
// network scan and the choice. A home Quill gets nothing.
const { contextBridge, ipcRenderer } = require("electron");

const local = /^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin);

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("quillChooser", {
    state: () => ipcRenderer.invoke("chooser:state"),
    scan: () => ipcRenderer.invoke("chooser:scan"),
    check: (url) => ipcRenderer.invoke("chooser:check", String(url)),
    choose: (c) => ipcRenderer.invoke("chooser:choose", c),
  });
} else if (local) {
  contextBridge.exposeInMainWorld("quillDesktop", {
    platform: process.platform,
    pickFolder: () => ipcRenderer.invoke("quill:pick-folder"),
    showFolder: (path) => ipcRenderer.invoke("quill:show-folder", String(path)),
  });
}
