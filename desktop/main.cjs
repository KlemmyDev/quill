// Quill desktop. Two ways to use it, picked on first launch and changed any
// time from the Quill menu:
//
//  - Home: the family's Quill on the home server, in a window. The app finds
//    it on the network, or takes an address.
//  - This computer: a complete Quill runs here (the Rust server, on
//    127.0.0.1 only, with its data in the app's data folder). Code mode can
//    work on folders here, and MCP tools like Blender and Roblox Studio run
//    here.
const { app, BrowserWindow, Menu, Notification, dialog, globalShortcut, ipcMain, screen, session, shell } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const exe = process.platform === "win32" ? "quill.exe" : "quill";
const CHOOSER = path.join(__dirname, "chooser.html");
let server = null;
let helper = null;
let origin = null;
let quitting = false;
let win = null;
let quick = null;
let badge = 0;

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
  // Remember the home Quill even while running locally: updates come from it.
  const home = c.mode === "home" ? c.url : loadChoice()?.home;
  fs.writeFileSync(choiceFile(), JSON.stringify({ ...c, ...(home ? { home } : {}) }));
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

// ---- The Mac helper (folders for a home Quill) ------------------------------
//
// Connected to a home Quill, the app runs the bundled server binary as
// `quill helper`, signed in as the person using the app. It asks the home
// Quill for folder work and does it here, only in folders picked in this app
// (helper-folders.json). It runs while the app is open and signed in.

const allowFile = () => path.join(app.getPath("userData"), "helper-folders.json");

/** A folder picked or dropped in the app: the home Quill may use it. */
function rememberFolder(p) {
  let real;
  try {
    real = fs.realpathSync(p);
  } catch {
    return;
  }
  let list = [];
  try {
    list = JSON.parse(fs.readFileSync(allowFile(), "utf8"));
  } catch {}
  if (!Array.isArray(list)) list = [];
  if (!list.includes(real)) fs.writeFileSync(allowFile(), JSON.stringify([real, ...list].slice(0, 200)));
}

let helperHome = null;
let helperRetry = null;

async function sessionCookie(home) {
  try {
    const [c] = await session.defaultSession.cookies.get({ url: home, name: "quill_session" });
    return c?.value || null;
  } catch {
    return null;
  }
}

async function startHelper(home) {
  helperHome = home;
  clearTimeout(helperRetry);
  stopHelperProcess();
  const cookie = await sessionCookie(home);
  if (!cookie || helperHome !== home) return; // Not signed in yet: the cookie watcher starts it.
  const { bin } = paths();
  if (!fs.existsSync(bin)) return;
  if (!fs.existsSync(allowFile())) fs.writeFileSync(allowFile(), "[]");
  const log = fs.openSync(path.join(app.getPath("userData"), "helper.log"), "a");
  const child = spawn(bin, ["helper"], {
    env: {
      ...process.env,
      PATH: loginPath(),
      QUILL_HELPER_URL: home,
      QUILL_HELPER_COOKIE: `quill_session=${cookie}`,
      QUILL_HELPER_ALLOW: allowFile(),
    },
    stdio: ["ignore", log, log],
    windowsHide: true,
  });
  helper = child;
  child.on("exit", (code) => {
    if (helper === child) helper = null;
    if (quitting || child.stopping || helperHome !== home) return;
    // Signed out (3): wait for the next sign-in. Anything else: try again.
    if (code !== 3) helperRetry = setTimeout(() => startHelper(home), 5000);
  });
}

function stopHelperProcess() {
  if (!helper) return;
  helper.stopping = true;
  helper.kill();
  helper = null;
}

function stopHelper() {
  helperHome = null;
  clearTimeout(helperRetry);
  stopHelperProcess();
}

// Signing in or out of the home Quill restarts or stops the helper.
app.whenReady().then(() => {
  session.defaultSession.cookies.on("changed", (_e, cookie, _cause, removed) => {
    if (cookie.name !== "quill_session" || !helperHome) return;
    let host;
    try {
      host = new URL(helperHome).hostname;
    } catch {
      return;
    }
    if (cookie.domain.replace(/^\./, "") !== host) return;
    if (removed) stopHelperProcess();
    else startHelper(helperHome);
  });
});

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

// ---- Where the window was ---------------------------------------------------

const boundsFile = () => path.join(app.getPath("userData"), "window.json");

/** The last size and place, if it still fits on a screen. */
function savedBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(boundsFile(), "utf8"));
    if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
    const area = screen.getDisplayMatching(b).workArea;
    const visible = b.x < area.x + area.width - 80 && b.x + b.width > area.x + 80 && b.y >= area.y - 20 && b.y < area.y + area.height - 80;
    return visible ? b : null;
  } catch {
    return null;
  }
}

function rememberBounds(w) {
  let t = null;
  const save = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
      try {
        fs.writeFileSync(boundsFile(), JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() }));
      } catch {}
    }, 400);
  };
  w.on("resize", save);
  w.on("move", save);
  w.on("maximize", save);
  w.on("unmaximize", save);
}

function createWindow() {
  const b = savedBounds();
  win = new BrowserWindow({
    width: b?.width ?? 1280,
    height: b?.height ?? 860,
    ...(b ? { x: b.x, y: b.y } : {}),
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
  win.on("focus", () => setBadge(0));
  if (b?.maximized) win.maximize();
  rememberBounds(win);
  return win;
}

function guard(w) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !sameOrigin(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (sameOrigin(url)) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
}

// ---- Quick Ask ---------------------------------------------------------------

/** A small window over any app, for a quick question. The hotkey toggles it. */
function toggleQuick() {
  if (!origin) {
    ensureWindow().show();
    return;
  }
  if (quick && !quick.isDestroyed()) {
    if (quick.isVisible() && quick.isFocused()) quick.hide();
    else {
      quick.show();
      quick.focus();
    }
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(640, area.width - 40);
  const height = Math.min(720, area.height - 40);
  quick = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + area.height * 0.12),
    title: "Quick Ask",
    alwaysOnTop: true,
    minimizable: false,
    fullscreenable: false,
    backgroundColor: "#111111",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  quick.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  guard(quick);
  quick.on("closed", () => {
    quick = null;
  });
  quick.loadURL(`${origin}/chat?new=true&quick=1`);
}

function registerHotkey() {
  globalShortcut.unregisterAll();
  for (const key of ["Alt+Space", "CommandOrControl+Shift+Space"]) {
    try {
      if (globalShortcut.register(key, toggleQuick)) return key;
    } catch {}
  }
  return null;
}

// ---- Notifications -------------------------------------------------------------

function setBadge(n) {
  badge = Math.max(0, n);
  app.setBadgeCount(badge);
}

/** Tell the person, when Quill isn't in front, and count it on the Dock. */
function notify(title, body, where) {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused) return;
  setBadge(badge + 1);
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: String(title).slice(0, 80), body: String(body).slice(0, 180), silent: false });
  n.on("click", () => {
    const w = ensureWindow();
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    if (origin && typeof where === "string" && where.startsWith("/")) w.loadURL(origin + where);
  });
  n.show();
}

// ---- Updates -------------------------------------------------------------------

function newer(a, b) {
  const p = (v) => String(v).replace(/^v/, "").split(".").map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Ask the home Quill (Settings → Desktop app) for a newer version. */
async function checkForUpdates(asked) {
  const c = loadChoice();
  const home = c?.mode === "home" ? c.url : c?.home;
  if (!home) {
    if (asked) dialog.showMessageBox({ type: "info", message: "No home Quill to check", detail: "Updates come from your home Quill. Connect to it once with Change Connection…, then check again." });
    return;
  }
  try {
    const r = await fetch(`${home}/api/desktop`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Your home Quill said ${r.status}`);
    const info = await r.json();
    const build = process.platform === "win32" ? info.windows : process.platform === "darwin" ? info.mac : null;
    if (build && newer(build.version, app.getVersion())) {
      const { response } = await dialog.showMessageBox({
        type: "info",
        message: `Quill ${build.version} is ready`,
        detail: `You have ${app.getVersion()}. Download it from your home Quill, open it, and replace Quill in Applications.`,
        buttons: ["Download", "Later"],
        defaultId: 0,
      });
      if (response === 0) shell.openExternal(`${home}${build.url}`);
    } else if (asked) {
      dialog.showMessageBox({ type: "info", message: "Quill is up to date", detail: `You have ${app.getVersion()}.` });
    }
  } catch (e) {
    if (asked) dialog.showMessageBox({ type: "warning", message: "Couldn't check for updates", detail: `${e?.message ?? e}. Check you're on the home network.` });
  }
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
    stopHelper();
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
    startHelper(choice.url);
  }
  w.loadURL(origin);
}

// ---- What pages may ask of the app ------------------------------------------

function fromChooser(e) {
  return isChooser(e.senderFrame?.url ?? "");
}

ipcMain.handle("quill:pick-folder", async (e) => {
  if (!fromQuill(e)) return null;
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: "Choose a folder",
    properties: ["openDirectory", "createDirectory"],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  rememberFolder(r.filePaths[0]);
  return r.filePaths[0];
});

ipcMain.handle("quill:show-folder", async (e, p) => {
  if (!fromQuill(e) || typeof p !== "string" || !path.isAbsolute(p)) return;
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) await shell.openPath(p);
});

/** Whether the asking page is Quill on this computer (for the preload). */
ipcMain.on("quill:is-local", (e) => {
  e.returnValue = !!server && sameOrigin(e.senderFrame?.url ?? "");
});

/** Any Quill page (home or this computer): notifications and folders. */
function fromQuill(e) {
  return sameOrigin(e.senderFrame?.url ?? "");
}

ipcMain.handle("quill:notify", (e, n) => {
  if (!fromQuill(e) || !n || typeof n !== "object") return;
  notify(n.title ?? "Quill", n.body ?? "", n.path);
});

/** Apps a folder can open in, that are on this computer. */
function editors() {
  if (process.platform === "darwin") {
    const apps = [
      ["code", "Visual Studio Code", "VS Code"],
      ["cursor", "Cursor", "Cursor"],
      ["zed", "Zed", "Zed"],
      ["xcode", "Xcode", "Xcode"],
      ["terminal", "Terminal", "Terminal"],
      ["iterm", "iTerm", "iTerm"],
      ["warp", "Warp", "Warp"],
    ];
    const has = (name) => ["/Applications", "/System/Applications/Utilities", path.join(os.homedir(), "Applications")].some((d) => fs.existsSync(path.join(d, `${name}.app`)));
    return apps.filter(([, app]) => has(app)).map(([id, app, label]) => ({ id, app, label }));
  }
  if (process.platform === "win32") return [{ id: "code", app: "code", label: "VS Code" }, { id: "terminal", app: "wt", label: "Terminal" }];
  return [];
}

ipcMain.handle("quill:editors", (e) => (fromQuill(e) ? editors().map(({ id, label }) => ({ id, label })) : []));

ipcMain.handle("quill:open-in", (e, id, p) => {
  if (!fromQuill(e) || typeof p !== "string" || !path.isAbsolute(p)) return false;
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) return false;
  if (id === "finder") return shell.openPath(p).then(() => true);
  const ed = editors().find((x) => x.id === id);
  if (!ed) return false;
  if (process.platform === "darwin") {
    spawn("open", ["-a", ed.app, p], { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "win32") {
    const args = ed.id === "terminal" ? ["-d", p] : [p];
    spawn(ed.app, args, { detached: true, stdio: "ignore", shell: true }).unref();
  }
  return true;
});

// A folder dropped on the message box: the home Quill may use it.
ipcMain.handle("quill:is-folder", (e, p) => {
  if (!fromQuill(e) || typeof p !== "string" || !path.isAbsolute(p)) return false;
  try {
    const dir = fs.statSync(p).isDirectory();
    if (dir) rememberFolder(p);
    return dir;
  } catch {
    return false;
  }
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

let hotkey = null;

function buildMenu() {
  const change = {
    label: "Change Connection…",
    accelerator: "CmdOrCtrl+Shift+K",
    click: () => showChooser(),
  };
  const quickItem = {
    label: "Quick Ask",
    accelerator: hotkey ?? undefined,
    registerAccelerator: false,
    click: () => toggleQuick(),
  };
  const updates = { label: "Check for Updates…", click: () => checkForUpdates(true) };
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              updates,
              { type: "separator" },
              change,
              quickItem,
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
      : [{ label: "File", submenu: [change, quickItem, updates, { type: "separator" }, { role: "quit" }] }]),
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
  hotkey = registerHotkey();
  buildMenu();
  if (app.isPackaged) {
    setTimeout(() => checkForUpdates(false), 15000);
    setInterval(() => checkForUpdates(false), 24 * 60 * 60 * 1000);
  }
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

app.on("will-quit", () => globalShortcut.unregisterAll());

app.on("before-quit", () => {
  quitting = true;
  if (server) server.kill();
  stopHelperProcess();
});
