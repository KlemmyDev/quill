#!/usr/bin/env bash
# Quill installer, updater and rollback, in one script. For Debian or Ubuntu,
# including a Proxmox container (scripts/proxmox-lxc.sh runs this for you).
#
# First install, as root:
#   curl -fsSL https://raw.githubusercontent.com/KlemmyDev/quill/main/install.sh | bash
#
# Then (or with the quill-update shortcut it creates):
#   quill-update               update to the newest code on your channel
#   quill-update --yes         the same, without questions
#   quill-update --channel X   switch channel (main or stable) and update
#   quill-update --rollback    go back to the version before the last update
#   quill-update --status      version, channel, address and service state
#   quill-update --uninstall   remove Quill's service and programs, keep the data
#
# Settings for a first install (or set them later in /etc/quill/quill.env):
#   --port 8787                port Quill listens on
#   --model-url URL            llama.cpp's address, e.g. http://192.168.1.20:8080
#   --model-api-key-file FILE  llama-server's --api-key, read from FILE (or set
#                              QUILL_MODEL_API_KEY); also settable in Quill's setup
#
# Layout: code in /opt/quill/src, builds in /opt/quill/releases/<commit>,
# the running one at /opt/quill/current, data in /var/lib/quill (back this
# folder up), settings in /etc/quill/quill.env, service quill.service.
set -euo pipefail
# Never stop without saying why.
on_error() {
  printf '\n\033[31mxx\033[0m  The installer stopped unexpectedly (line %s, exit code %s).\n    Please share this message so it can be fixed.\n' "$1" "$2" >&2
}
trap 'on_error "$LINENO" "$?"' ERR

REPO="${QUILL_REPO:-KlemmyDev/quill}"
BASE="${QUILL_DIR:-/opt/quill}"
DATA="${QUILL_DATA_DIR:-/var/lib/quill}"
ETC=/etc/quill
ENV_FILE="$ETC/quill.env"
SERVICE=quill
SVC_USER=quill
NODE_MAJOR=22
ORIGINAL_ARGS=("$@")

CHANNEL_FLAG="" YES=0 NO_PULL=0 MODE=update PORT_FLAG="" MODEL_FLAG="" KEY_FILE=""

usage() { sed -n '2,22p' "${BASH_SOURCE[0]:-install.sh}" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --channel) CHANNEL_FLAG="${2:-}"; shift ;;
    --channel=*) CHANNEL_FLAG="${1#*=}" ;;
    --port) PORT_FLAG="${2:-}"; shift ;;
    --model-url) MODEL_FLAG="${2:-}"; shift ;;
    --model-api-key-file) KEY_FILE="${2:-}"; shift ;;
    --yes|-y) YES=1 ;;
    --no-pull) NO_PULL=1 ;;
    --rollback) MODE=rollback ;;
    --status) MODE=status ;;
    --uninstall) MODE=uninstall ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done

if [ -t 1 ]; then B=$'\033[1m' D=$'\033[2m' R=$'\033[31m' Y=$'\033[33m' G=$'\033[32m' N=$'\033[0m'; else B='' D='' R='' Y='' G='' N=''; fi
say()  { printf '%s==>%s %s\n' "$B" "$N" "$*"; }
note() { printf '    %s%s%s\n' "$D" "$*" "$N"; }
warn() { printf '%s!!%s  %s\n' "$Y" "$N" "$*" >&2; }
die()  { printf '%sxx%s  %s\n' "$R" "$N" "$*" >&2; exit 1; }

# Questions go to the terminal even when the script is piped from curl.
confirm() { # confirm "Question" -> 0 for yes
  [ "$YES" -eq 1 ] && return 0
  [ -r /dev/tty ] || return 1
  local answer
  printf '%s [Y/n]: ' "$1" >/dev/tty
  read -r answer </dev/tty || true
  case "${answer:-y}" in [Yy]*) return 0 ;; *) return 1 ;; esac
}

if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1 && [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    exec sudo -E bash "${BASH_SOURCE[0]}" "${ORIGINAL_ARGS[@]}"
  fi
  die "Run this as root (or with sudo)."
fi

HAVE_SYSTEMD=0
command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] && HAVE_SYSTEMD=1

apt_install() {
  command -v apt-get >/dev/null 2>&1 || die "This installer needs Debian or Ubuntu (apt-get). Install $* yourself, then run it again."
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null
}

# --- Bootstrap: when piped from curl, clone the code and run that copy -------
SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
if [ -z "$SCRIPT_DIR" ] || [ ! -f "$SCRIPT_DIR/server/Cargo.toml" ]; then
  [ "$MODE" = update ] || die "Quill isn't installed yet. Run the install first."
  command -v git >/dev/null 2>&1 || apt_install git ca-certificates
  mkdir -p "$BASE"
  if [ -d "$BASE/src/.git" ]; then
    say "Using the existing Quill code in $BASE/src"
  else
    say "Downloading Quill into $BASE/src"
    git clone --quiet --branch main "https://github.com/$REPO.git" "$BASE/src"
  fi
  exec bash "$BASE/src/install.sh" "${ORIGINAL_ARGS[@]}"
fi
SRC="$SCRIPT_DIR"
cd "$SRC"

TOOLS="$BASE/toolchain"
export RUSTUP_HOME="$TOOLS/rustup" CARGO_HOME="$TOOLS/cargo"
export PATH="$TOOLS/node/bin:$CARGO_HOME/bin:$PATH"
CHANNEL_FILE="$BASE/channel"

current_commit() { [ -L "$BASE/current" ] && basename "$(readlink -f "$BASE/current")" || true; }
port() { sed -n 's/^QUILL_BIND=.*:\([0-9]*\)$/\1/p' "$ENV_FILE" 2>/dev/null | head -n 1; }
address() { echo "http://$(hostname -I 2>/dev/null | awk '{print $1}'):$(port)"; }

svc() { # service start|stop|restart
  if [ "$HAVE_SYSTEMD" -eq 1 ]; then systemctl "$1" "$SERVICE"; else warn "No systemd here, so Quill wasn't ${1}ed. Run: $BASE/current/quill (with $ENV_FILE loaded)"; fi
}

healthy() { # wait until Quill answers on its health check
  local p; p="$(port)"
  for _ in $(seq 1 30); do
    curl -fsS "http://127.0.0.1:${p:-8787}/api/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

# SQLite keeps recent changes in a -wal file beside the database: copy the
# pair together, with Quill stopped, or the copy is missing those changes.
db_copy() { # db_copy FROM TO  (paths of the .db files)
  cp -p "$1" "$2"
  if [ -f "$1-wal" ]; then cp -p "$1-wal" "$2-wal"; else rm -f "$2-wal"; fi
  rm -f "$2-shm"
}

# --- Status, rollback, uninstall ----------------------------------------------
case "$MODE" in
  status)
    echo "version  $(git -C "$SRC" describe --tags --always 2>/dev/null || echo unknown) (running $(current_commit))"
    echo "channel  $(cat "$CHANNEL_FILE" 2>/dev/null || echo main)"
    echo "address  $(address)"
    [ "$HAVE_SYSTEMD" -eq 1 ] && echo "service  $(systemctl is-active "$SERVICE" 2>/dev/null || true)"
    echo "data     $DATA"
    exit 0 ;;
  rollback)
    [ -L "$BASE/previous" ] || die "There's no earlier version to go back to."
    prev="$(basename "$(readlink -f "$BASE/previous")")"
    cur="$(current_commit)"
    backup="$DATA/backups/quill-before-$cur.db"
    echo "This switches Quill back from $cur to $prev."
    [ -f "$backup" ] && echo "It also restores the database saved before that update: chats and changes since then will be lost (a copy of today's database is kept in $DATA/backups)."
    confirm "Go back to $prev?" || { echo "Nothing changed."; exit 0; }
    svc stop
    if [ -f "$backup" ]; then
      db_copy "$DATA/quill.db" "$DATA/backups/quill-rolled-back-from-$cur.db"
      db_copy "$backup" "$DATA/quill.db"
    fi
    ln -sfn "$BASE/releases/$prev" "$BASE/current"
    ln -sfn "$BASE/releases/$cur" "$BASE/previous"
    svc start
    healthy || die "Quill didn't start after rolling back. See: journalctl -u $SERVICE"
    say "Back on $prev: $(address)"
    exit 0 ;;
  uninstall)
    echo "This removes Quill's service and programs ($BASE). Your data in $DATA and settings in $ETC stay."
    confirm "Uninstall Quill?" || { echo "Nothing changed."; exit 0; }
    if [ "$HAVE_SYSTEMD" -eq 1 ]; then
      systemctl disable --now "$SERVICE" quill-updater.path 2>/dev/null || true
      rm -f "/etc/systemd/system/$SERVICE.service" /etc/systemd/system/quill-updater.path /etc/systemd/system/quill-updater.service
      systemctl daemon-reload
    fi
    rm -f /usr/local/bin/quill-update
    rm -rf /usr/local/lib/quill
    cd /
    rm -rf "$BASE"
    say "Quill is uninstalled. To remove the data too: rm -rf $DATA $ETC"
    exit 0 ;;
esac

# --- Update / install -----------------------------------------------------------
FIRST=0; [ -L "$BASE/current" ] || FIRST=1

need=()
for c in git curl xz cc make pkg-config; do command -v "$c" >/dev/null 2>&1 || need+=("$c"); done
if [ ${#need[@]} -gt 0 ]; then
  say "Installing build tools"
  apt_install git curl ca-certificates xz-utils build-essential pkg-config
fi

# Channel: main follows every change; stable only tagged releases (vX.Y.Z).
if [ -n "$CHANNEL_FLAG" ]; then
  case "$CHANNEL_FLAG" in main|stable) echo "$CHANNEL_FLAG" >"$CHANNEL_FILE" ;; *) die "Channel must be main or stable." ;; esac
fi
CHANNEL="$(cat "$CHANNEL_FILE" 2>/dev/null || echo main)"
[ -f "$CHANNEL_FILE" ] || echo "$CHANNEL" >"$CHANNEL_FILE"

update_code() {
  [ "$NO_PULL" -eq 1 ] && return
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    die "$SRC has local changes, so it won't update over them. See: git -C $SRC status"
  fi
  say "Fetching updates ($CHANNEL channel)"
  git fetch --quiet --tags --force --prune origin
  local before after tag
  before="$(git rev-parse HEAD)"
  tag=""
  [ "$CHANNEL" = stable ] && tag="$(git tag -l 'v[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+(\.[0-9]+)*$' | head -n 1 || true)"
  if [ "$CHANNEL" = stable ] && [ -n "$tag" ]; then
    git checkout --quiet --detach "refs/tags/$tag"
    note "release $tag"
  else
    [ "$CHANNEL" = stable ] && warn "No stable release is published yet, so following main for now."
    git checkout --quiet main 2>/dev/null || git checkout --quiet -b main origin/main
    git merge --quiet --ff-only origin/main
  fi
  after="$(git rev-parse HEAD)"
  if [ "$before" != "$after" ]; then
    git log --oneline --no-decorate "$before..$after" 2>/dev/null | head -n 15 | sed 's/^/      /' || true
    # This script may itself have changed: run the new copy for the rest.
    if ! git diff --quiet "$before" "$after" -- install.sh; then
      note "install.sh changed, continuing with the new one"
      exec bash ./install.sh --no-pull "${ORIGINAL_ARGS[@]}"
    fi
  fi
}
update_code

COMMIT="$(git rev-parse --short=12 HEAD)"
if [ "$(current_commit)" = "$COMMIT" ] && [ "$FIRST" -eq 0 ]; then
  say "Quill is already on the newest $CHANNEL code ($COMMIT)."
  exit 0
fi

# --- Toolchains (kept in $BASE/toolchain, away from the system) -----------------
case "$(uname -m)" in x86_64) NODE_ARCH=x64 ;; aarch64|arm64) NODE_ARCH=arm64 ;; *) die "Unsupported CPU: $(uname -m)" ;; esac
mkdir -p "$TOOLS"
if ! command -v cargo >/dev/null 2>&1 || ! [ -x "$CARGO_HOME/bin/cargo" ]; then
  say "Installing Rust (once; about 1 GB)"
  curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain stable --no-modify-path >/dev/null
else
  rustup update stable --no-self-update >/dev/null 2>&1 || warn "Couldn't update Rust; building with the version already here."
fi
if ! [ -x "$TOOLS/node/bin/node" ] || [ "$("$TOOLS/node/bin/node" -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  say "Installing Node.js $NODE_MAJOR"
  base="https://nodejs.org/dist/latest-v$NODE_MAJOR.x"
  sums="$(curl -fsSL "$base/SHASUMS256.txt")"
  file="$(printf '%s\n' "$sums" | awk '{print $2}' | grep -E "^node-v[0-9.]+-linux-$NODE_ARCH\.tar\.xz$" | head -n 1)"
  [ -n "$file" ] || die "Couldn't find a Node.js $NODE_MAJOR download for linux-$NODE_ARCH."
  tmp="$(mktemp -d)"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && printf '%s\n' "$sums" | grep " $file\$" | sha256sum -c --quiet -) || die "The Node.js download didn't match its checksum."
  rm -rf "$TOOLS/node" && mkdir -p "$TOOLS/node"
  tar -xJf "$tmp/$file" -C "$TOOLS/node" --strip-components=1
  rm -rf "$tmp"
fi
PNPM_VERSION="$(sed -n 's/.*"packageManager": *"pnpm@\([^"]*\)".*/\1/p' web/package.json)"
if ! command -v pnpm >/dev/null 2>&1 || [ "$(pnpm --version 2>/dev/null)" != "${PNPM_VERSION:-x}" ]; then
  npm install -g --silent "pnpm@${PNPM_VERSION:-latest}" >/dev/null
fi

# --- Build ------------------------------------------------------------------------
# The Rust build is the hungry part: about 1 GB of memory per job.
mem_mb="$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)"
jobs=$(( mem_mb / 1100 )); [ "$jobs" -lt 1 ] && jobs=1; [ "$jobs" -gt "$(nproc)" ] && jobs="$(nproc)"
say "Building Quill $COMMIT (first build takes 5-15 minutes)"
export CARGO_TARGET_DIR="$BASE/build/target"
cargo build --release --locked -p quill-server -j "$jobs" -q
(cd web && CI=true pnpm install --frozen-lockfile --silent && pnpm --silent build >/dev/null)

REL="$BASE/releases/$COMMIT"
rm -rf "$REL.tmp" && mkdir -p "$REL.tmp"
cp "$CARGO_TARGET_DIR/release/quill" "$REL.tmp/quill"
cp -r web/dist/client "$REL.tmp/web"
# What this build is, for the Updates page.
printf '{"commit": "%s", "title": "%s", "date": %s, "describe": "%s"}\n' \
  "$COMMIT" \
  "$(git log -1 --format=%s | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g')" \
  "$(git log -1 --format=%ct)" \
  "$(git describe --tags --always 2>/dev/null || echo "$COMMIT")" >"$REL.tmp/version.json"
rm -rf "$REL" && mv "$REL.tmp" "$REL"

# --- First-time setup: account, folders, settings, service ----------------------
if ! id "$SVC_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin "$SVC_USER"
fi
mkdir -p "$DATA/backups" "$DATA/update" "$ETC"
chown "$SVC_USER:$SVC_USER" "$DATA" "$DATA/backups" "$DATA/update"
chmod 750 "$DATA"

# The model's API key: from a file (so it never sits in a command line) or the
# environment. Only used when the settings file is first written.
MODEL_KEY="${QUILL_MODEL_API_KEY:-}"
if [ -n "$KEY_FILE" ]; then
  [ -r "$KEY_FILE" ] || die "Can't read the API key file $KEY_FILE."
  MODEL_KEY="$(tr -d '[:space:]' <"$KEY_FILE")"
fi
case "$MODEL_KEY" in *[!A-Za-z0-9._~+/=:@-]*) die "The API key has characters Quill can't store in its settings file. Set it in Quill's setup instead." ;; esac

if [ ! -f "$ENV_FILE" ]; then
  say "Writing settings to $ENV_FILE"
  cat >"$ENV_FILE" <<EOF
# Quill settings. Restart after changing: systemctl restart quill

# Address and port Quill listens on.
QUILL_BIND=0.0.0.0:${PORT_FLAG:-8787}

# Everything Quill stores: the database and a folder per person. Back it up.
QUILL_DATA=$DATA

# The web app (kept up to date by quill-update).
QUILL_WEB_DIR=$BASE/current/web

# llama.cpp's address, suggested in setup (you can change it there).
QUILL_MODEL_URL=${MODEL_FLAG:-http://127.0.0.1:8080}

# llama-server's --api-key, if it has one (also settable in setup).
QUILL_MODEL_API_KEY=$MODEL_KEY

# Set to true once people reach Quill over HTTPS (your nginx).
QUILL_COOKIE_SECURE=false

RUST_LOG=info
EOF
  chmod 640 "$ENV_FILE"
  chgrp "$SVC_USER" "$ENV_FILE"
fi

if [ "$HAVE_SYSTEMD" -eq 1 ] && [ ! -f "/etc/systemd/system/$SERVICE.service" ]; then
  cat >"/etc/systemd/system/$SERVICE.service" <<EOF
[Unit]
Description=Quill, the family AI app
After=network-online.target
Wants=network-online.target

[Service]
User=$SVC_USER
Group=$SVC_USER
EnvironmentFile=$ENV_FILE
ExecStart=$BASE/current/quill
WorkingDirectory=$DATA
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable "$SERVICE" >/dev/null 2>&1
fi

printf '#!/bin/sh\nexec bash %s/install.sh "$@"\n' "$SRC" >/usr/local/bin/quill-update
chmod +x /usr/local/bin/quill-update

# The updater: lets an admin install updates from Quill's Updates page.
# Quill only drops a request file; this root path unit runs the update.
# (install replaces the file rather than writing into it, so a running copy
# is never changed under itself.)
install -D -m 755 "$SRC/scripts/quill-updater.sh" /usr/local/lib/quill/quill-updater.sh
if [ "$HAVE_SYSTEMD" -eq 1 ]; then
  cat >/etc/systemd/system/quill-updater.path <<EOF
[Unit]
Description=Watch for Quill update requests from the admin

[Path]
PathExists=$DATA/update/request
Unit=quill-updater.service

[Install]
WantedBy=multi-user.target
EOF
  cat >/etc/systemd/system/quill-updater.service <<EOF
[Unit]
Description=Install a Quill update the admin asked for

[Service]
Type=oneshot
Environment=QUILL_DATA_DIR=$DATA QUILL_DIR=$BASE QUILL_SVC_USER=$SVC_USER
ExecStart=/usr/local/lib/quill/quill-updater.sh
TimeoutStartSec=2h
EOF
  systemctl daemon-reload
  systemctl enable --now quill-updater.path >/dev/null 2>&1 || warn "Couldn't start the updater, so updates from the app won't work. Try: systemctl enable --now quill-updater.path"
fi

# --- Switch over, with a way back --------------------------------------------------
OLD="$(current_commit)"
if [ -n "$OLD" ] && [ -f "$DATA/quill.db" ]; then
  # Updates can change the database, so keep a copy to roll back to.
  say "Saving a copy of the database"
  svc stop
  db_copy "$DATA/quill.db" "$DATA/backups/quill-before-$COMMIT.db"
fi
[ -n "$OLD" ] && [ "$OLD" != "$COMMIT" ] && ln -sfn "$BASE/releases/$OLD" "$BASE/previous"
ln -sfn "$REL" "$BASE/current"

say "Starting Quill"
if [ "$HAVE_SYSTEMD" -eq 1 ]; then
  systemctl restart "$SERVICE"
  if ! healthy; then
    if [ -n "$OLD" ]; then
      warn "The new version didn't start. Going back to $OLD."
      systemctl stop "$SERVICE"
      if [ -f "$DATA/backups/quill-before-$COMMIT.db" ]; then
        db_copy "$DATA/backups/quill-before-$COMMIT.db" "$DATA/quill.db"
      fi
      ln -sfn "$BASE/releases/$OLD" "$BASE/current"
      systemctl start "$SERVICE"
    fi
    die "Quill didn't start. See: journalctl -u $SERVICE -n 50"
  fi
else
  warn "No systemd here, so Quill wasn't started. Run: set -a; . $ENV_FILE; set +a; $BASE/current/quill"
fi

# Keep the newest three builds and the newest ten database copies.
kept=0
# shellcheck disable=SC2045  # folder names are commit hashes; ls -t gives newest first
for r in $(ls -1t "$BASE/releases"); do
  [ "$r" = "$COMMIT" ] || [ "$r" = "${OLD:-}" ] && continue
  kept=$((kept + 1)); [ "$kept" -gt 1 ] && rm -rf "${BASE:?}/releases/$r"
done
(cd "$DATA/backups" && ls -1t quill-before-*.db 2>/dev/null | tail -n +11 | while read -r f; do rm -f "$f" "$f-wal"; done) || true

if [ "$FIRST" -eq 1 ]; then
  cat <<EOF

${G}${B}Quill is running:${N} $(address)
  Open it in a browser to create the admin account and connect llama.cpp.

  Update:      quill-update
  Roll back:   quill-update --rollback
  Settings:    $ENV_FILE
  Data:        $DATA  (back this folder up)

EOF
else
  say "Updated to $COMMIT: $(address)"
fi
