# Quill

A family AI app that runs at home. Quill gives everyone in the house their own
private chats with a model you host yourself on llama.cpp. It works in any
browser and on iPads from the Home Screen. Nothing leaves your network.

- **Private by default.** Each person signs in with their own account and gets
  their own folder on the home server.
- **Three roles.** The admin looks after the model and the server. Parents
  manage the kids' accounts. Kids get a tutoring style that gives hints first.
- **Memory.** Quill keeps short notes about each person, chooses the few that
  fit each request, and learns new ones when the model is free. See
  [How memory works](#how-memory-works).
- **Built for local models.** Replies stream as they're written, and only as
  many people chat at once as the model has slots. Long chats are trimmed to
  fit the context window. When the slots are full, people wait in a queue.
  With a vision model, Quill can look at pictures too, like a photo of
  homework. See [Pictures](#pictures).

The design is on the [Quill design canvas](https://claude.ai/artifact/9awLqLmjzVFGCHMNTpoiow),
and the screens are built to match it.

## What's in the repo

| Folder | What it is |
|---|---|
| `server/` | The Quill server, written in Rust (axum, SQLite through sqlx, tokio). It handles accounts, chats, memory, streaming replies and talking to llama.cpp. It also serves the web app. |
| `web/` | The web app, built with TanStack Start in single-page mode, React 19 and TanStack Query. |
| `desktop/` | The desktop app for macOS (and Windows), built with Electron. See [The desktop app](#the-desktop-app). |
| `ops/` | An example nginx site and an example settings file. |
| `scripts/install-worker.sh` | Sets up the separate container Quill works on apps in. |
| `scripts/fake-github.py` | A stand-in for GitHub, for testing saving and pull requests. |
| `scripts/fake-llama.py` | A stand-in for llama.cpp, so you can build and test without loading a model. |

## Installing

### On Proxmox, one command

Run this on the Proxmox host, as root, from the web UI's **Shell**:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/KlemmyDev/quill/main/scripts/proxmox-lxc.sh)
```

The script offers recommended or advanced settings and asks where llama.cpp is
running, and for its API key if llama-server was started with `--api-key`. Then it creates an unprivileged Debian container, builds Quill and
starts it as a service. Once it's done, open the address it prints to create
the admin account.

| Recommended | |
|---|---|
| CPU and memory | 2 cores, 3 GB (for building updates; Quill itself uses about 50 MB) |
| Disk | 16 GB (build tools about 4 GB, plus the family's chats and files) |
| Network | DHCP on `vmbr0`, port 8787. A static IP keeps the address the same on every iPad. |

Admins can also update from Quill itself: **Settings → Updates** shows what's
new on GitHub, installs it with one click (with a live progress view), and can
go back to the previous version. Quill asks a small root service
(`quill-updater.path`, set up by the installer) to do the work, since Quill
itself runs without root.

Later, from the Proxmox host (130 is the container ID the installer printed):

```bash
pct exec 130 -- quill-update              # newest version
pct exec 130 -- quill-update --rollback   # the version before the last update
pct exec 130 -- quill-update --status     # version, channel and address
```

`--yes` skips the questions. Every setting has a flag too: `--ctid`, `--ip`,
`--gateway`, `--model-url`, `--port` and the rest. Run `--help` to see them all.

**The model runs elsewhere.** Quill connects to llama.cpp on your GPU machine
over the network. Start `llama-server` with `--host 0.0.0.0` so the container
can reach it.

### On any Debian or Ubuntu machine

```bash
curl -fsSL https://raw.githubusercontent.com/KlemmyDev/quill/main/install.sh | sudo bash
```

This is the same installer the Proxmox script runs inside the container. It
puts the code in `/opt/quill`, the data in `/var/lib/quill` and the settings
in `/etc/quill/quill.env`, and it adds a `quill` systemd service. It also
installs a `quill-update` command:

- **`quill-update`** builds the newest version. It saves a copy of the
  database first, and switches back automatically if the new version doesn't
  start.
- **`quill-update --rollback`** goes back to the previous version and restores
  the database copy from before that update.
- **`quill-update --status`** shows the version, channel and address.
- **`quill-update --channel stable`** follows only tagged releases. The
  default, `main`, follows every change.

Rust and Node.js are installed in `/opt/quill/toolchain`, away from the
system's own packages.

## Running it from source

You need Rust (stable), Node 22+ with pnpm, and llama.cpp's `llama-server`.

**1. Start llama.cpp.** `--jinja` is needed for tool use. `-np` sets how many
people can chat at once, and they share the context in `-c`:

```bash
llama-server -m path/to/qwen.gguf --jinja -c 98304 -np 3 --host 127.0.0.1 --port 8080
```

**2. Build the web app and start Quill:**

```bash
cd web && pnpm install && pnpm build && cd ..
cargo run --release -p quill-server
```

**3.** Open `http://<this-computer>:8787`. The setup screens walk you through
the admin account, the model connection and the family's accounts.

To try it without a model, run `python3 scripts/fake-llama.py` in place of
llama.cpp.

### Settings

Settings come from environment variables. The defaults are in
[`ops/quill.env.example`](ops/quill.env.example). The ones you're most likely
to change are `QUILL_DATA` (where everything is stored) and `QUILL_BIND`.

If llama-server uses `--api-key`, enter the key in setup's "Connect the model"
step or in Settings → Model and server. Quill keeps it on the server, sends it
with every model request, and never shows it in the app again.
`QUILL_MODEL_API_KEY` sets it before setup.

### HTTPS and getting in from outside

Put Quill behind nginx using [`ops/nginx-quill.conf`](ops/nginx-quill.conf).
Turn off proxy buffering, or replies arrive all at once instead of word by
word. Set `QUILL_COOKIE_SECURE=true` once nginx serves HTTPS. iPads need HTTPS
for the microphone.

For access away from home, use NetBird (or any VPN). Quill doesn't need a
public address or an open port.

### Running it as a service

- **Windows:** run `target\release\quill.exe` with NSSM or Task Scheduler
  ("At startup"). Set the variables from `ops/quill.env.example` on the
  service.
- **macOS (Mac Studio):** run it as a LaunchAgent, with `WorkingDirectory` set
  to the repo and the variables under `EnvironmentVariables`.

### Moving to a new computer

Stop Quill, copy the `QUILL_DATA` folder to the new machine, then start Quill
there. Accounts, chats and memory all come with it. Model files are separate,
so copy them or download them again.

## The desktop app

`desktop/` is Quill as an app for your computer. On first launch it asks which
Quill to use, and you can change it any time with **Quill → Change
Connection…** (⌘⇧K).

- **Your home Quill.** The app looks for it on your home network (the usual
  names, then every address on your network on port 8787), or you type its
  address. It's the family Quill in a window: the same chats, family and models.
  - **Chats still work in folders on the Mac** (described below). The app
    runs a small helper, signed in as you, that asks the home Quill for
    folder work and does it on the Mac. The home Quill never connects to the
    Mac; the helper reaches out, only while the app is open.
  - The home Quill can only use folders you picked or dropped in the app.
  - In a browser or on another device the chat still shows, but Quill can't
    reach the folders until the app is open again.
- **Quill on this Mac.** The app runs a complete Quill of its own, on
  `127.0.0.1` only, with its data in `~/Library/Application Support/Quill`.
  Its chats are separate from the family Quill. In this mode:
  - **Code mode can use folders on the Mac.** Pick **A folder on this Mac**
    in New project. Quill works on a copy and only changes your folder when
    you press Apply:
    - It won't apply over uncommitted changes, or while you're on another branch.
    - The commit carries your own git name.
    - Removing the project never deletes the folder.
  - **Chats can work in folders**, like a coding assistant in a terminal.
    Press the folder button in the message box and pick up to 5 folders.
    Quill lists, reads and searches them straight away, and shows a card to
    approve before it edits a file, writes one or runs a command (2-minute
    limit). Paths can't leave the folders, including through symlinks, and
    `.git` is never changed. Kids don't get the folder button.
    - Approval cards show a diff for edits and the exact command for runs,
      and can always allow edits, new files or commands for that chat.
    - The **Changes** button opens a side panel: each folder's git changes
      as diffs, with per-file Undo and "Commit all"; and the commands
      Quill ran, with their output.
    - Type `/` for commands: `/test`, `/review`, `/explain`, `/fix`,
      `/commit`, `/notes`, plus the folder's own from `.quill/commands/*.md`
      (or `.claude/commands/*.md`).
    - Project notes in `QUILL.md` (or `CLAUDE.md`/`AGENTS.md`) are read on
      every reply.
    - Click a folder chip to open it in VS Code, Cursor, Terminal or Finder,
      or drop a folder onto the message box to add it.
  - **Blender and Roblox Studio** are in **Settings → Connections → Add**.
    They run on the Mac while the apps are open. The Blender MCP add-on must
    be on in Blender. Any other command connector (npx, uvx) runs on the Mac
    too, using your login shell's PATH.

In both modes:

- **Quick Ask:** ⌥Space (or ⌘⇧Space if that's taken) opens a small Quill
  window over any app, on a new chat.
- **Notifications:** when a reply finishes or Quill needs your OK while the
  app is behind other windows, with a count on the Dock icon. Waiting chats
  show "Needs you" in the chats list.
- The window reopens where you left it.

**Getting the app:** an admin uploads the build in **Settings → Desktop app**
on the home Quill; everyone downloads it from there. The app checks that page
daily (and from **Quill → Check for Updates…**) and offers newer versions.

To build it, run `scripts/build-desktop.sh` on a Mac. It makes
`desktop/release/Quill-<version>-arm64.dmg`. The app isn't signed by Apple, so
a copy downloaded from elsewhere needs right-click → Open the first time. For
Windows, run `scripts/build-desktop.sh win` on a Windows PC with Rust, Node,
pnpm and Git for Windows; Code mode there needs Git for Windows' bash.

## How memory works

Each person's notes are plain Markdown files in
`quill-data/users/<username>/memory/`. Each file holds one note, with a short
header for its title, topic, keywords and whether it should always be used.
You can read, edit or back them up by hand. People see and edit their own
notes in **Settings → What Quill remembers**.

- **Choosing.** Before each reply, Quill scores every note against the newest
  message. A note scores higher when the message shares its words (rare words
  count more), and more again when the words appear in its title or keywords.
  It also scores higher when its topic, such as food, school or tech, matches
  what the message is about. Earlier messages in the chat count a little, so
  changing the subject drops notes from the old subject. Quill sends up to 5
  notes, about 400 tokens in all, plus any marked "Always". The reply shows a
  small "Remembered …" label, and the "Try it" box on the memory page shows
  which notes a question would bring up.
- **Learning.** After a reply, Quill asks the model whether the exchange
  showed anything lasting, and adds or updates at most two notes. It only does
  this when a slot is free and nobody is waiting, so it never slows down
  anyone's chat. For kids it never stores addresses, school names, phone
  numbers or passwords. For everyone, anything that looks like a password or
  account number is rejected before it's saved. Quill doesn't rewrite a note
  that a person wrote or edited. Anyone can turn learning off for themselves.

## How Build works

Build is for everyone: say what you want to make, and watch it appear beside
the chat. It's the ordinary chat, model picker included, with a project next
to it.

**Websites** (anyone; kids need "making things" on):

- Files are a git repository in the owner's folder
  (`users/<name>/builds/<id>/site`). Quill edits them with file tools only. It
  never runs a command for a website, so nothing a model writes runs on the
  home server.
- The preview runs in a sandboxed frame that can load the site's own files and
  nothing else: no internet, no sign-in, no Quill pages. Anything a page saves
  lasts until it's closed.
- Each reply that changes something is one step. **Undo** goes back a step at a
  time, as a new commit, so nothing is ever lost or force-pushed.
- **Share** shows it to the family. A kid's site waits for a grown-up's yes. A
  shared site's link opens without signing in for anyone who can reach Quill;
  stopping sharing changes the link.

**Apps** (admins only) are existing GitHub repositories, Quill's own included.
Each project works on a `quill/…` branch in the coding container, where Quill can
run the app's installs, builds and tests. **Open PR** sends it to GitHub, and you
merge it there. Quill can't merge or push to the main branch, and GitHub refuses
changes to workflow files. A repository's `AGENTS.md` (or `QUILL.md`,
`CLAUDE.md`) is given to the model.

### Connecting GitHub

Settings, GitHub and coding, **Connect on GitHub** makes a private GitHub App on
your family's organisation (a free one works) and saves its key encrypted. From
then on each website is saved to a private repository of its own. Kids' commit
messages don't quote what they typed.

The App can read and write code, open pull requests and make repositories.
GitHub's permission for making them ("Administration") also covers deleting
them; Quill asks for it only in the one-hour token that makes a repository, and
every other token is limited to one repository. Models never see a token. To
work on Quill itself, connect the account that owns it and pick the repository.

### The coding container

Make a new Debian container (the same Debian version as your home Quill or
newer), press **Set it up** on the same page, and run the command it shows. That
runs `scripts/install-worker.sh`, which installs the usual build tools and a
service that asks your Quill for work.

- Commands run as the user `coder`, who can reach the internet but nothing on
  your home network, and can't read the container's key.
- GitHub keys never go there. Quill hands over code as a git bundle, takes the
  finished branch back the same way, and does the pushing itself.
- Commands stop after 15 minutes and a reply after 40 rounds of steps. Tool use
  is in the audit log. **Turn off** in Settings stops it all.

To develop this without GitHub or a container, see `scripts/fake-github.py`; run
`quill worker` with `QUILL_WORKER_URL` and `QUILL_WORKER_KEY` set (Linux; commands
need `timeout`).

## How Code mode works

Build has taken Code mode's place in the menu. Older Code projects are still
there for parents and admins, linked from the bottom of Build. Each project is a git repository in its
owner's folder (`users/<name>/code/<project>/repo`).

- **Each task works on a copy.** Quill makes a git worktree on a `quill/<task>`
  branch, so the project itself doesn't change until you press **Apply**.
  Apply squashes the task into one commit, which is the undo point; **Undo**
  reverts it. **Discard** throws the copy away.
- **The model works through tools:** list, read, search, write, edit, run a
  command, ask a question, finish. It needs llama-server started with
  `--jinja` for real tool calls; Qwen-style `<tool_call>` text is understood
  too.
- **Commands ask first** unless they're on the project's "Run without asking"
  list. "Never run" entries and a built-in list (`rm -rf /`, `shutdown`, …) are
  always blocked, and private files (`.env`, `.ssh/`, `*.key` by default) can't
  be opened. Commands only run in the desktop app, on your own computer. On the
  home server they'd run beside the family's data, so they're refused there;
  use an app in Build instead.
- **Connectors work in tasks too.** Switch them on per project under the
  project's rules. Each tool keeps its Allow / Ask / Off setting: Ask tools
  stop the task with a "Quill wants to use …" card, and while planning only
  Look tools are offered. Calls show in "What Quill did" and in the
  connector's activity log.
- **Two tasks work at once**, and each model step takes a chat slot only while
  it runs, so family chats stay quick.
- Whenever Quill needs you (a plan, a command, a question) it saves where it
  got to and stops, so a restart never loses a task: it waits for **Continue**.

## Kids on the iPad

Kids get their own look, in their colour, with bigger text, and a start
screen that fits how well they read. Set it per kid in **Settings → Family
accounts → Reading** (by default, under 8 means "just starting").

- **Reads on their own:** "Hi Emma! What shall we do?", the message box, and
  cards for homework help (hints first), quizzes, spelling and questions.
- **Just starting:** big picture cards with "Tap to hear", a big hold-to-talk
  button, replies read out loud automatically, and Quill's tap-to-answer
  choices as big cards (numbers come with dots to count). Chat titles stay
  out of the way.
- **Talking:** the mic in the message box (everyone) and the hold-to-talk
  button. An admin picks how speech becomes words in **Model and server →
  Talking to Quill**: the iPad's own dictation (default; Apple or Google may
  process it), a whisper.cpp server on your network (nothing leaves the
  house), or off. Reading aloud always uses the device's own voices.
- Microphones need Quill on HTTPS (your nginx), as Safari only allows them on
  secure pages.

## Pictures

Anyone can attach a picture to a message: a photo of homework, a screenshot,
a label to read. On an iPad the attach button offers the camera too.

- **It needs a vision model.** Load one with its projector file, for example
  `llama-server -m gemma-3-12b.gguf --mmproj mmproj-gemma-3-12b.gguf --jinja ...`
  (Gemma 3, Qwen2.5-VL and Mistral Small 3.1 all work). Settings → Model and
  server shows "sees pictures" when llama.cpp says the model can. If it says it
  can't, Quill refuses a picture as soon as it's attached, with a note on what
  to change, rather than after it's sent.
- **Pictures are made smaller.** The browser shrinks camera photos (iPhone HEIC
  included) before uploading, and Quill scales every picture to at most 1280
  pixels on its longest side and saves it as JPEG (PNG if it has see-through
  parts). That's enough to read a worksheet and costs the model about 1,500
  tokens per picture.
- **The newest 6 pictures in a chat go to the model.** Older ones are named in
  words only, so a long homework chat doesn't fill up with photos. Chat
  summaries note "[sent a picture]".
- **Pictures take the careful route** on Auto, since the quick model is often a
  small text-only helper.
- **Kids:** homework photos follow the same hints-first rule, and Quill says
  which question it's looking at. Parents see the pictures when they read a
  kid's chat.
- **Connectors can send pictures too.** When an MCP tool answers with pictures,
  such as a home camera, the model sees up to four from each call. They only
  go to a model on your home network, unless you switch on "Cloud models can see
  its pictures" for that connector. They aren't saved with the chat. Words in a picture are never treated as instructions.
- **Command Centre can ask Quill too.** Make a key in **Settings →
  Connections → Let Command Centre ask Quill**. It can send a short question
  and up to four pictures to `POST /api/apps/ask`. Only the home model answers,
  never a cloud one, family chats go first, and the key can't do anything else.

## Routing and model testing

Settings → Model and server, admins only:

- **Routing:** when the message box is on Auto, Quill looks at each message's words (no extra model call) and picks a quick answer (thinking off, optionally a smaller model) or a careful one (thinking on, optionally a bigger model). Maths, homework, planning, code, artifacts, long files and Try again go the careful way. Each rule can be switched off. Fast in the message box uses the quick model; Light, Balanced and Deep use the careful one. The tab shows how Auto split the last 7 days. Using two models needs llama.cpp router mode or llama-swap.
- **Testing:** a list of family-style test questions (starters included, add your own, mark some "as a child"). Pick a model to try: Quill asks every question to it and to the current model, one at a time and taking turns with the family. You get answered and check counts (artifact made, hints first for kids, kept brief), speed, a blind A/B vote per question, and buttons to use the winner for quick answers, careful answers or as the main model.

## Home server, backups and moving computers

Admins get Settings → Home server:

- **Address and QR code:** the address the family opens (set it to your nginx address) with a QR code to scan on the iPads.
- **Security at a glance:** whether Quill is reached over HTTPS, whether sign-in cookies are secure-only (`QUILL_COOKIE_SECURE=true`), and a note on reaching it away from home over NetBird. Quill opens no ports itself.
- **Nightly backup:** one zip per night (time and how many to keep are adjustable) in `<data>/backups`, holding a consistent copy of the database, the keys for saved connector secrets, and everyone's folder (skipping rebuildable folders like `node_modules`). Back up now, download or delete any of them.
- **Storage:** disk space, plus each person's folder size, chats, artifacts and code projects.
- **Recent activity:** sign-ins and changes in plain words.

**Moving to a new computer** (for example the Mac Studio): download a backup, install Quill on the new machine, and on the first setup screen choose "Moving from another computer?" and open the file. Quill restarts, unpacks it before opening the database, and everyone signs in as before. Without the browser, copy the zip into the data folder as `restore.zip` and restart Quill. Whatever was there is moved to `before-restore-<time>/`, not deleted.

A backup holds the keys for saved connectors, so keep downloaded copies private.

## Artifact skills and the Quill Kit

Smaller local models make plainer pages, so Quill helps in two ways:

- **The Quill Kit** (`web/src/kit/`) is loaded into every artifact: ready-made styles (cards, big buttons, answer choices that turn green or red, progress bars, flip cards, fraction pies and bars, number lines, bar charts, checklists, print styles, six colour themes) and a small `Kit` helper (shuffle, confetti, read aloud, mark an answer). Pages that use its `k-` classes look good without writing their own CSS. A page's own styles always win.
- **Skills** (`server/skills/*.md`) are short design and writing guides. They're only added when a message asks for an artifact (or to change one), so ordinary chats stay small. Design and writing go in every time, "For young learners" for kids, plus up to two topic skills picked by words in the request: quizzes, maths pictures, games, flashcards, printables, charts and trackers, plans and documents. That's roughly 1,000 to 1,600 extra tokens per artifact request.

Admins manage them under Settings → Model and server → Skills: switch any off, add your own (a name, trigger words, and the rules), and try a request to see which skills it would bring in.

## Model and server settings

Admins get three tabs under Settings → Model and server:

- **Overview:** whether the model answers, its speed, who's using each chat slot right now (and Quill's own background jobs), and replies per hour today. If the model stops answering after a settings change, a banner offers to go back to the settings it last answered with. Only how Quill reaches the model changes; newer style choices stay.
- **Models:** every model llama.cpp offers, with size and whether it fits the model computer's graphics memory. Pick the main model, and optionally a small helper model for background jobs (chat summaries, memory notes, the kids' safety check). A plain llama-server offers one model; run it in router mode (`--models-dir`) or behind llama-swap to switch between several.
- **Other APIs:** offer models from any OpenAI-compatible API alongside the home server: Ollama or LM Studio on another computer, OpenCode, or OpenRouter. Add the key, pick the models, and everyone can choose them per chat in the message box. Cloud ones are marked "Leaves your network". Background jobs always stay on the home server.
  - **OpenCode** is built in: pay as you go or the Go plan, each model's size, prices and thinking levels, and the session header Go needs. With a usage key (Usage > Read) Quill shows the workspace's spending over the last 30 days; on Go it shows how much of the 5-hour, weekly and monthly allowance is used. OpenCode has no balance API, so Quill can't show the balance itself.
  - **OpenRouter** shows what the key has spent and how much of its limit is left.
  - **Usage:** Quill counts tokens and cost for every reply on another API, per person and per day. Each API can have a daily token cap for kids; after it, their chats there pause until tomorrow and the home server still works.
- **Performance:** chats at once, memory per chat, default thinking, reply style, and a "will it fit" estimate. Quill can't restart llama.cpp on another computer, so the page shows the matching `llama-server` command to copy, and warns while llama.cpp still runs with different numbers.

The fit estimate uses the model's file size plus a rough chat-memory figure from its parameter count. Treat it as a guide, within about a fifth.

## Looking after the kids

Parents and admins get a page for each kid under Settings (it's named after the kids, for example "Emma and Leo").

- **Their week:** chats, time used against what's allowed, things made, recent topics, and anything Quill noticed. Time requests and share requests waiting for a parent sit at the top.
- **Reading their chats:** read only, and never secret. The kid sees "Dad read this chat" and an eye icon in their chat list. Opening a chat is also recorded in the activity log.
- **What Quill notices:** two checks run on kids' chats. Personal details like a home address, phone number or email are spotted straight away. When the model has a free slot, a short background check reads each exchange and flags a kid who seems upset, or a conversation that seems unsafe. Each notice appears in the chat, next to the message, and as a notification. "That's fine" clears it.
- **Notes:** leave a kid a note that appears at the top of their start screen, and they can send back a heart. Ticking "Also tell Quill" adds a private instruction, like "give her harder fraction problems", that only Quill sees, for a week.
- **Limits:** allowed hours, homework style, learning goals Quill weaves into chats, topics to steer away from, the safety check, making artifacts, and sharing to the family shelf (ask first, or off).

The background check uses the model, so it adds a little work after each kid's reply. It only runs when no one is waiting, and it can be turned off per kid.

## How connectors work

Connectors give Quill tools in chats: checking Proxmox, reading GitHub, or
anything that speaks MCP. Each adult adds their own in **Settings →
Connections**, then switches them on per chat from the plug button in the
message box.

- **Kinds:** Proxmox (an API token), GitHub (a personal access token, or
  "Sign in with GitHub" when `QUILL_GITHUB_CLIENT_ID` is set to a GitHub OAuth
  app with device flow on), any MCP server at an address on your network, and
  (admins only) an MCP server started by a command inside the container.
- **WattsMyPower** (the home energy dashboard) is found for you: choosing it
  looks on this machine and its local network (port 8080 or 80) for
  WattsMyPower's `/healthz`, fills in the address, and links to the page in
  WattsMyPower where you make a key for Quill. Its tools only read, so they're
  all Look tools.
- **Outpost** (the offline library) is found the same way, on port 3000 or
  80, from its `/api/healthz`. Make a key in Outpost under Settings →
  Connections and paste it in. Quill can then search and read Wikipedia,
  WikiMed, the Australian first aid guides and the rest of Outpost's books,
  a section at a time so long articles fit. Its tools only read.
- **Home Hub:** the family's fridge screen. Turn on Settings → Apps → AI
  assistant on the hub, then paste its address (the hub's own address is
  enough; Quill adds `/mcp`) and key. Quill can then read the calendar,
  dinners, shopping list, pantry and countdowns, and add events, dinner ideas,
  plans, shopping and countdowns. Deleting events starts Off.
- **Rules per tool:** Allow runs straight away, Ask shows an approval card in
  the chat (Allow once / Always allow / Deny), Off is blocked. New tools start
  as Look → Allow, Change → Ask, Dangerous → Off.
- **Sharing:** an owner can share a connector with family members. They only
  ever get its Look tools. Kids can't add connectors.
- **Keys** are encrypted at rest with a key in `data/secret.key` (created on
  first run, readable only by Quill). Back it up with the database: without it,
  saved connector keys can't be read and need entering again.
- Tools need llama-server's `--jinja` (see Model and server → Tool use).

## Developing

```bash
cargo test                      # server tests
cd web && pnpm dev              # web app with hot reload; it proxies /api to :8787
npx biome check src             # lint and format
```

## Status

Phase 1 is done:

- family chat, accounts and roles, setup, settings and memory notes
- attaching PDFs, Word documents (.docx) and text files to a message. Quill
  reads the text when the file is uploaded and keeps the file in the person's
  own folder (`users/<name>/uploads`).
- "New chat with a summary" when a chat gets long
- kids' hours: allowed times and a daily limit for school days and weekends,
  a "Quill is resting" screen, and asking a parent for 15 more minutes
- a "Model offline" marker, and Home Screen icons for iPads

Since then: artifacts with family sharing, Code mode, connectors (Proxmox,
GitHub and MCP servers), the kids' iPad screens and voice, looking after the
kids, the admin model settings, MeshChats and pictures (with a vision model).
The build plan has the full list of phases.
