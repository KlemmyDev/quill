#!/usr/bin/env bash
# Quill's coding container: where Quill checks out your apps, runs their tests
# and changes their code. For a fresh Debian 12+ or Ubuntu container that is
# used for nothing else. Quill's Settings, GitHub and coding page gives you
# the command to run, with your address and key filled in:
#
#   curl -fsSL .../scripts/install-worker.sh | QUILL_URL=http://quill:8787 QUILL_WORKER_KEY=... bash
#
# Commands run as the user "coder", who can reach the internet but nothing on
# your home network. The key is kept where that user can't read it. No GitHub
# key ever comes here. Safe to run again.
set -euo pipefail
trap 'printf "\nThe installer stopped at line %s.\n" "$LINENO" >&2' ERR
say() { printf '\033[1m==\033[0m %s\n' "$*"; }
die() { printf '\033[31mxx\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Run this as root in the new container."
[ -n "${QUILL_URL:-}" ] && [ -n "${QUILL_WORKER_KEY:-}" ] || die "Copy the whole command from Quill's settings: it has the address and key."
command -v apt-get >/dev/null || die "This needs Debian or Ubuntu."
[ ! -e /etc/quill/quill.env ] || die "Your home Quill is installed here. Use a new, separate container."
QUILL_URL="${QUILL_URL%/}"
case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) die "Unsupported CPU: $(uname -m)" ;; esac

LIB=/usr/local/lib/quill-worker
DATA=/var/lib/quill-worker
HOME_DIR=/home/coder

say "Installing tools for building apps"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq bash ca-certificates curl git build-essential pkg-config libssl-dev python3 python3-venv ripgrep unzip xz-utils nftables >/dev/null

id coder >/dev/null 2>&1 || useradd --create-home --home-dir "$HOME_DIR" --shell /bin/bash coder
install -d -m 755 "$LIB" "$DATA"
install -d -m 750 -o coder -g coder "$DATA/work"
install -d -m 700 /etc/quill-worker
umask 077
printf 'header = "Authorization: Bearer %s"\n' "$QUILL_WORKER_KEY" > /etc/quill-worker/curl
cat > /etc/quill-worker/env <<EOF
QUILL_WORKER_URL=$QUILL_URL
QUILL_WORKER_KEY=$QUILL_WORKER_KEY
QUILL_WORKER_DIR=$DATA
QUILL_WORKER_HOME=$HOME_DIR
QUILL_WORKER_UID=$(id -u coder)
QUILL_WORKER_GID=$(id -g coder)
QUILL_WORKER_UPDATES=1
EOF
umask 022

say "Keeping coding away from your home network"
cat > "$LIB/network.nft" <<'EOF'
table inet quill_worker
delete table inet quill_worker
table inet quill_worker {
  chain out {
    type filter hook output priority 0; policy accept;
    meta skuid != coder accept
    oifname "lo" accept
    udp dport 53 accept
    tcp dport 53 accept
    ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16 } reject
    ip6 daddr { fc00::/7, fe80::/10 } reject
  }
}
EOF
nft -f "$LIB/network.nft" || die "This container can't filter its network, so coding could reach your other devices. In Proxmox, use a normal (not restricted) Debian container and try again."

if [ ! -x "$HOME_DIR/.cargo/bin/cargo" ]; then
  say "Installing Rust"
  runuser -u coder -- env HOME="$HOME_DIR" bash -c 'cd && curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --profile minimal --component clippy,rustfmt --no-modify-path' >/dev/null
fi
if ! /usr/local/bin/node -e 'process.exit(process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; then
  say "Installing Node.js"
  base=https://nodejs.org/dist/latest-v22.x
  tmp="$(mktemp -d)"
  line="$(curl -fsSL "$base/SHASUMS256.txt" | grep -E "  node-v[0-9.]+-linux-$ARCH\.tar\.xz$" | head -n 1)"
  file="${line##* }"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && printf '%s\n' "$line" | sha256sum -c - >/dev/null) || die "The Node.js download didn't match its checksum."
  tar -xJf "$tmp/$file" -C /usr/local --strip-components=1 --exclude='*.md' --exclude=LICENSE --no-same-owner
  rm -rf "$tmp"
fi
command -v pnpm >/dev/null 2>&1 || npm install -g pnpm --silent >/dev/null

# The program is your own Quill's, fetched again after each update.
cat > "$LIB/fetch" <<EOF
#!/bin/sh
curl -fsS --max-time 120 -K /etc/quill-worker/curl "$QUILL_URL/api/worker/binary" -o $LIB/quill.new && chmod 755 $LIB/quill.new && mv $LIB/quill.new $LIB/quill
[ -x $LIB/quill ]
EOF
chmod 755 "$LIB/fetch"

say "Fetching Quill from $QUILL_URL"
"$LIB/fetch" || die "Couldn't get Quill from $QUILL_URL. Check the address works from here and that the key is the newest one."
printf '' | "$LIB/quill" worker-task >/dev/null 2>"$DATA/check" || true
if grep -qiE 'GLIBC|exec format|not found' "$DATA/check"; then
  cat "$DATA/check" >&2
  die "Quill's program doesn't run here. Use the same Debian version and CPU type as your home Quill."
fi
rm -f "$DATA/check"

cat > /etc/systemd/system/quill-worker.service <<EOF
[Unit]
Description=Quill coding container
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/etc/quill-worker/env
# Without the network rules, it doesn't start.
ExecStartPre=/usr/sbin/nft -f $LIB/network.nft
ExecStartPre=$LIB/fetch
ExecStart=$LIB/quill worker
Restart=always
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
TasksMax=2000

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --quiet quill-worker
systemctl restart quill-worker
sleep 3
systemctl is-active --quiet quill-worker || { journalctl -u quill-worker -n 20 --no-pager >&2; die "The service didn't start."; }
say "Done. Quill's settings should now say Connected."
