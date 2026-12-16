// Quill desktop. Two ways to use it, picked on first launch and changed any
// time from the Quill menu:
//
//  - Home: the family's Quill on the home server, in a window. The app finds
//    it on the network, or takes an address.
//  - This computer: a complete Quill runs here (the Rust server, on
//    127.0.0.1 only, with its data in the app's data folder). Code mode can
//    work on folders here, and MCP tools like Blender and Roblox Studio run
//    here.
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const exe = process.platform === "win32" ? "quill.exe" : "quill";
const CHOOSER = path.join(__dirname, "chooser.html");
let server = null;
let origin = null;
let quitting = false;
let win = null;

// For testing: keep a separate profile (data, log, sign-in) from the real one.
if (process.env.QUILL_DESKTOP_PROFILE) {
  app.setPath("userData", process.env.QUILL_DESKTOP_PROFILE);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// ---- Which Quill: saved choice -------------------------------------------

const choiceFile = () => path.join(app.getPath("userData"), "connection.json");

/** { mode: "home", url } | { mode: "local" } | null */
function loadChoice() {
  try {
    const c = JSON.parse(fs.readFileSync(choiceFile(), "utf8"));
    if (c.mode === "local") return { mode: "local" };
    if (c.mode === "home" && typeof c.url === "string") return { mode: "home", url: c.url };
  } catch {}
  return null;
}

function saveChoice(c) {
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  fs.writeFileSync(choiceFile(), JSON.stringify(c));
}

// ---- Finding a Quill ------------------------------------------------------

/** "quill.local:8787" → "http://quill.local:8787", trimmed, no trailing slash. */
function cleanUrl(raw) {
  let u = String(raw || "").trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  try {
    const p = new URL(u);
    return p.origin;
  } catch {
    return null;
  }
}

/** Is there a Quill at this address? Returns its origin, or null. */
async function probe(base, ms = 1500) {
  try {
    const r = await fetch(`${base}/api/setup/status`, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    const j = await r.json();
    // Newer Quills say so; older ones have this shape.
    const looks = j.app === "quill" || ("needs_admin" in j && "complete" in j && "default_model_url" in j);
    return looks ? base : null;
  } catch {
    return null;
  }
}

/** Every address on this computer's home networks (/24), plus the usual names. */
function candidates() {
  const names = ["quill.local", "quill", "quill.lan", "quill.home"];
  const out = [];
  for (const n of names) {
    out.push(`http://${n}:8787`, `http://${n}`, `https://${n}`);
  }
  const seen = new Set();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== "IPv4" || a.internal) continue;
      const [x, y] = a.address.split(".").map(Number);
      const home = x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168);
      if (!home) continue;
      const net24 = a.address.split(".").slice(0, 3).join(".");
      if (seen.has(net24)) continue;
      seen.add(net24);
      for (let i = 1; i < 255; i++) out.push(`http://${net24}.${i}:8787`);
    }
  }
  return out;
}

async function scan() {
  const list = candidates();
  const found = [];
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const base = list[next++];
      const ok = await probe(base, 900);
      if (ok) found.push(ok);
    }
  }
  await Promise.all(Array.from({ length: 64 }, worker));
  // The same server found by name and by address: show names first.
  return [...new Set(found)].sort((a, b) => /\d+\.\d+\.\d+\.\d+/.test(a) - /\d+\.\d+\.\d+\.\d+/.test(b));
}

// ---- Quill on this computer -----------------------------------------------

/** The server binary and the web files: inside the app, or the repo's builds. */
function paths() {
  if (app.isPackaged) {
    return {
      bin: path.join(process.resourcesPath, "server", exe),
      web: path.join(process.resourcesPath, "web"),
    };
  }
  const repo = path.join(__dirname, "..");
  const release = path.join(repo, "target", "release", exe);
  return {
    bin: fs.existsSync(release) ? release : path.join(repo, "target", "debug", exe),
    web: path.join(repo, "web", "dist", "client"),
  };
}

/**
 * Apps opened from the Dock or Finder get a bare PATH, so commands like uvx
 * or npx (for MCP tools) and git wouldn't be found. Ask the login shell.
 */
function loginPath() {
  if (process.platform === "win32") return process.env.PATH;
  const shellBin = process.env.SHELL || "/bin/zsh";
  try {
    const r = spawnSync(shellBin, ["-ilc", 'printf "__QP__%s__QP__" "$PATH"'], {
      encoding: "utf8",
      timeout: 5000,
    });
    const m = /__QP__(.*)__QP__/s.exec(r.stdout || "");
    if (m && m[1]) return m[1];
  } catch {}
  return [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", path.join(app.getPath("home"), ".local/bin")]
    .filter(Boolean)
    .join(":");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function ready(url, ms) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get(`${url}/api/setup/status`, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() > until) reject(new Error("Quill didn't start."));
        else setTimeout(tryOnce, 200);
      });
      req.setTimeout(1000, () => req.destroy());
    };
    tryOnce();
  });
}

/** A server left running by a crash or force quit would share the data. */
function stopLeftover(pidFile) {
  try {
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    if (!pid) return;
    const name =
      process.platform === "win32"
        ? spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8" }).stdout
        : spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" }).stdout;
    if (/quill(\.exe)?\s*$/im.test((name || "").trim())) process.kill(pid);
  } catch {}
}

async function startServer() {
  if (server) return `http://127.0.0.1:${server.port}`;
  const { bin, web } = paths();
  if (!fs.existsSync(bin)) throw new Error(`The Quill server is missing (${bin}).`);
  const pidFile = path.join(app.getPath("userData"), "server.pid");
  stopLeftover(pidFile);
  const data = path.join(app.getPath("userData"), "data");
  fs.mkdirSync(data, { recursive: true });
  const port = await freePort();
  const log = fs.openSync(path.join(app.getPath("userData"), "quill.log"), "a");
  const child = spawn(bin, [], {
    env: {
      ...process.env,
      PATH: loginPath(),
      QUILL_DESKTOP: "1",
      QUILL_BIND: `127.0.0.1:${port}`,
      QUILL_DATA: data,
      QUILL_WEB_DIR: web,
    },
    stdio: ["ignore", log, log],
    windowsHide: true,
  });
  child.port = port;
  server = child;
  fs.writeFileSync(pidFile, String(child.pid));
  child.on("exit", (code) => {
    if (server === child) server = null;
    fs.rmSync(pidFile, { force: true });
    if (!quitting && !child.stopping) {
      dialog.showErrorBox(
        "Quill stopped",
        `Quill's server stopped (code ${code}). The log is in ${path.join(app.getPath("userData"), "quill.log")}.`,
      );
      showChooser();
    }
  });
  const url = `http://127.0.0.1:${port}`;
  await ready(url, 30000);
  return url;
}

function stopServer() {
  if (!server) return;
  server.stopping = true;
  server.kill();
  server = null;
}

// ---- The window ------------------------------------------------------------

function sameOrigin(url) {
  try {
    return origin !== null && new URL(url).origin === origin;
  } catch {
    return false;
  }
}

function isChooser(url) {
  try {
    return new URL(url).protocol === "file:" && path.resolve(new URL(url).pathname) === path.resolve(CHOOSER);
  } catch {
    return false;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 420,
    minHeight: 560,
    title: "Quill",
    backgroundColor: "#111111",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Quill's own pages open inside the app; everything else in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) return { action: "allow" };
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (sameOrigin(url) || isChooser(url)) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  win.on("closed", () => {
    win = null;
  });
  return win;
}

function ensureWindow() {
  if (!win) createWindow();
  return win;
}

/** The first-launch screen, also used to change the connection. */
function showChooser(note) {
  origin = null;
  const w = ensureWindow();
  w.loadFile(CHOOSER, { query: note ? { note } : {} });
}

async function open(choice) {
  const w = ensureWindow();
  if (choice.mode === "local") {
    try {
      origin = await startServer();
    } catch (e) {
      showChooser(`Quill couldn't start on this computer: ${e?.message ?? e}`);
      return;
    }
  } else {
    stopServer();
    const ok = await probe(choice.url, 5000);
    if (!ok) {
      showChooser(`Can't reach your home Quill at ${choice.url}. Check you're on the home network, or pick another.`);
      return;
    }
    origin = choice.url;
  }
  w.loadURL(origin);
}

// ---- What pages may ask of the app ------------------------------------------

/** Quill on this computer: the folder picker and "Show in Finder". */
function fromLocalQuill(e) {
  return !!server && sameOrigin(e.senderFrame?.url ?? "");
}
function fromChooser(e) {
  return isChooser(e.senderFrame?.url ?? "");
}

ipcMain.handle("quill:pick-folder", async (e) => {
  if (!fromLocalQuill(e)) return null;
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: "Choose a project folder",
    properties: ["openDirectory", "createDirectory"],
  });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});

ipcMain.handle("quill:show-folder", async (e, p) => {
  if (!fromLocalQuill(e) || typeof p !== "string" || !path.isAbsolute(p)) return;
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) await shell.openPath(p);
});

ipcMain.handle("chooser:state", (e) => {
  if (!fromChooser(e)) return null;
  return { choice: loadChoice(), platform: process.platform };
});

ipcMain.handle("chooser:scan", async (e) => {
  if (!fromChooser(e)) return [];
  return scan();
});

ipcMain.handle("chooser:check", async (e, raw) => {
  if (!fromChooser(e)) return { ok: false };
  const url = cleanUrl(raw);
  if (!url) return { ok: false, error: "That doesn't look like an address." };
  return (await probe(url, 5000)) ? { ok: true, url } : { ok: false, error: `No Quill answered at ${url}.` };
});

ipcMain.handle("chooser:choose", async (e, c) => {
  if (!fromChooser(e)) return;
  let choice;
  if (c?.mode === "local") choice = { mode: "local" };
  else {
    const url = cleanUrl(c?.url);
    if (!url) return;
    choice = { mode: "home", url };
  }
  saveChoice(choice);
  await open(choice);
});

// ---- Menu ------------------------------------------------------------------

function buildMenu() {
  const change = {
    label: "Change Connection…",
    accelerator: "CmdOrCtrl+Shift+K",
    click: () => showChooser(),
  };
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              change,
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : [{ label: "File", submenu: [change, { type: "separator" }, { role: "quit" }] }]),
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- App life --------------------------------------------------------------

app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(async () => {
  buildMenu();
  const choice = loadChoice();
  if (choice) await open(choice);
  else showChooser();
  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length > 0) return;
    if (origin) ensureWindow().loadURL(origin);
    else showChooser();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  if (server) server.kill();
});
