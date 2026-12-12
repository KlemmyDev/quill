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

The design is on the [Quill design canvas](https://claude.ai/artifact/9awLqLmjzVFGCHMNTpoiow),
and the screens are built to match it.

## What's in the repo

| Folder | What it is |
|---|---|
| `server/` | The Quill server, written in Rust (axum, SQLite through sqlx, tokio). It handles accounts, chats, memory, streaming replies and talking to llama.cpp. It also serves the web app. |
| `web/` | The web app, built with TanStack Start in single-page mode, React 19 and TanStack Query. |
| `ops/` | An example nginx site and an example settings file. |
| `scripts/fake-llama.py` | A stand-in for llama.cpp, so you can build and test without loading a model. |

## Running it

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

## Developing

```bash
cargo test                      # server tests
cd web && pnpm dev              # web app with hot reload; it proxies /api to :8787
npx biome check src             # lint and format
```

## Status

Phase 1 is done: family chat, accounts and roles, setup, settings and memory.
Next come artifacts, Code mode, connectors and the kids' iPad screens. The
build plan has the full list of phases.
