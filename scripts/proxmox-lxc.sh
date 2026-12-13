#!/usr/bin/env bash
# Quill helper for Proxmox VE. Run on the Proxmox host as root, from the web
# UI's Shell or over SSH. It creates a Debian container with Quill installed,
# or updates, rolls back or checks one, without logging into the container.
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/KlemmyDev/quill/main/scripts/proxmox-lxc.sh)
#
#   bash proxmox-lxc.sh                    menu: recommended or advanced settings
#   bash proxmox-lxc.sh --yes              create with the recommended settings, no questions
#   bash proxmox-lxc.sh --ctid 130 --ip 192.168.1.60/24 --gateway 192.168.1.1 \
#        --model-url http://192.168.1.20:8080 --yes
#   bash proxmox-lxc.sh --update 130       update Quill inside CT 130
#   bash proxmox-lxc.sh --rollback 130     go back to the version before the last update
#   bash proxmox-lxc.sh --status 130       version, channel and address
#
# Settings: --ctid --hostname --cores --memory (MB) --disk (GB) --storage
#           --bridge --ip (dhcp or CIDR) --gateway --vlan --channel (main|stable)
#           --port --model-url --password --ssh-key FILE
# API key:  asked after the model address; with --yes, set QUILL_MODEL_API_KEY.
#
# Quill doesn't run the model: point it at llama.cpp on your GPU machine,
# started with --host 0.0.0.0 so the container can reach it.
set -euo pipefail
# Never stop without saying why.
on_error() {
  printf '\n\033[31mxx\033[0m  The installer stopped unexpectedly (line %s, exit code %s).\n    Please share this message so it can be fixed.\n' "$1" "$2" >&2
}
trap 'on_error "$LINENO" "$?"' ERR

REPO="${QUILL_REPO:-KlemmyDev/quill}"

# Recommended: 2 cores and 3 GB RAM so the Rust build finishes in reasonable
# time (Quill itself uses ~50 MB), 16 GB disk for the build tools, the app
# and the family's chats and files.
CORES=2 MEMORY=3072 DISK=16 SWAP=1024
CTID="" CT_HOSTNAME=quill STORAGE="" BRIDGE=vmbr0 IP=dhcp GATEWAY="" VLAN="" CHANNEL=main
PORT=8787 MODEL_URL="" MODEL_KEY="${QUILL_MODEL_API_KEY:-}" PASSWORD="" SSH_KEY="" YES=0 MODE=create TARGET=""

while [ $# -gt 0 ]; do
  case "$1" in
    --ctid) CTID="$2"; shift ;;
    --hostname) CT_HOSTNAME="$2"; shift ;;
    --cores) CORES="$2"; shift ;;
    --memory) MEMORY="$2"; shift ;;
    --disk) DISK="$2"; shift ;;
    --storage) STORAGE="$2"; shift ;;
    --bridge) BRIDGE="$2"; shift ;;
    --ip) IP="$2"; shift ;;
    --gateway) GATEWAY="$2"; shift ;;
    --vlan) VLAN="$2"; shift ;;
    --channel) CHANNEL="$2"; shift ;;
    --port) PORT="$2"; shift ;;
    --model-url) MODEL_URL="$2"; shift ;;
    --password) PASSWORD="$2"; shift ;;
    --ssh-key) SSH_KEY="$2"; shift ;;
    --yes|-y) YES=1 ;;
    --update) MODE=update; TARGET="$2"; shift ;;
    --rollback) MODE=rollback; TARGET="$2"; shift ;;
    --status) MODE=status; TARGET="$2"; shift ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done

if [ -t 1 ]; then B=$'\033[1m' G=$'\033[32m' Y=$'\033[33m' R=$'\033[31m' N=$'\033[0m'; else B='' G='' Y='' R='' N=''; fi
say()  { printf '%s==>%s %s\n' "$B" "$N" "$*"; }
warn() { printf '%s!!%s  %s\n' "$Y" "$N" "$*" >&2; }
die()  { printf '%sxx%s  %s\n' "$R" "$N" "$*" >&2; exit 1; }

command -v pct >/dev/null 2>&1 || die "Run this on the Proxmox VE host. pct wasn't found."
[ "$(id -u)" -eq 0 ] || die "Run this as root on the Proxmox host."

in_ct() { pct exec "$1" -- bash -lc "$2"; }

# --- Update, rollback, status ---------------------------------------------------
ct_has_quill() {
  pct status "$1" >/dev/null 2>&1 || die "There's no CT $1."
  pct status "$1" | grep -q running || { say "Starting CT $1"; pct start "$1"; sleep 3; }
  in_ct "$1" "test -x /usr/local/bin/quill-update" || die "CT $1 doesn't have Quill installed."
}

case "$MODE" in
  update)   ct_has_quill "$TARGET"; say "Updating Quill in CT $TARGET"; in_ct "$TARGET" "quill-update --yes"; exit 0 ;;
  rollback) ct_has_quill "$TARGET"; say "Rolling back Quill in CT $TARGET"; in_ct "$TARGET" "quill-update --rollback --yes"; exit 0 ;;
  status)   ct_has_quill "$TARGET"; in_ct "$TARGET" "quill-update --status"; exit 0 ;;
esac

# --- Defaults from this host ----------------------------------------------------
[ -n "$CTID" ] || CTID="$(pvesh get /cluster/nextid)"

# Storages that can hold container disks, with free space in GB.
storages() { pvesm status -content rootdir 2>/dev/null | awk 'NR>1 && $3=="active" {printf "%s %d\n", $1, $6/1048576}'; }
free_gb() { storages | awk -v s="$1" '$1==s {print $2}'; }
if [ -z "$STORAGE" ]; then
  STORAGE="$(storages | awk '$1=="local-lvm"{print $1}')"
  [ -n "$STORAGE" ] || STORAGE="$(storages | sort -k2 -n -r | awk 'NR==1{print $1}')"
fi
TEMPLATE_STORAGE="$(pvesm status -content vztmpl 2>/dev/null | awk 'NR>1 && $3=="active" {print $1}' | head -n 1)"
TEMPLATE_STORAGE="${TEMPLATE_STORAGE:-local}"

# --- Menus -----------------------------------------------------------------------
TITLE="Quill for Proxmox VE"
HAVE_WT=0; command -v whiptail >/dev/null 2>&1 && [ -t 0 ] && HAVE_WT=1
wt() { whiptail --backtitle "$TITLE" "$@" 3>&1 1>&2 2>&3; }
cancelled() { clear 2>/dev/null || true; echo "Cancelled. Nothing was created."; exit 0; }
input() { # input "Label" default -> value
  wt --title "Advanced settings" --inputbox "$1" 10 68 "$2" || cancelled
}

ask_model_url() {
  MODEL_URL="$(wt --title "Your model" --inputbox "Where is llama.cpp running? Quill connects to it over your network.\n\nStart llama-server with --host 0.0.0.0 so the container can reach it. You can change this later in Quill's setup.\n\nExample: http://192.168.1.20:8080" 16 70 "${MODEL_URL:-http://}")" || cancelled
  MODEL_URL="${MODEL_URL//[[:space:]]/}"
  # An "if", not "[ ] && ...": as a function's last line, a false test would
  # make the function fail and set -e would end the script without a word.
  if [ "$MODEL_URL" = "http://" ]; then MODEL_URL=""; fi
  if [ -n "$MODEL_URL" ] && [ -z "$MODEL_KEY" ]; then
    MODEL_KEY="$(wt --title "Your model" --passwordbox "API key for llama.cpp, if llama-server was started with --api-key.\n\nLeave it blank if it has none. You can also add it later in Quill's setup." 12 70)" || cancelled
    MODEL_KEY="${MODEL_KEY//[[:space:]]/}"
  fi
}

advanced() {
  CTID="$(input "Container ID" "$CTID")"
  CT_HOSTNAME="$(input "Hostname" "$CT_HOSTNAME")"
  CORES="$(input "CPU cores (recommended: 2; more makes updates build faster)" "$CORES")"
  MEMORY="$(input "Memory in MB (recommended: 3072, for building updates)" "$MEMORY")"
  DISK="$(input "Disk size in GB (recommended: 16)" "$DISK")"

  local items=() name gb
  while read -r name gb; do items+=("$name" "${gb} GB free"); done < <(storages)
  [ ${#items[@]} -gt 0 ] || die "No active storage can hold container disks."
  STORAGE="$(wt --title "Storage" --default-item "$STORAGE" --menu "Where should the container's disk live?" 16 64 6 "${items[@]}")" || cancelled

  BRIDGE="$(input "Network bridge" "$BRIDGE")"
  if wt --title "Network" --yes-button "DHCP" --no-button "Static IP" --yesno "How should the container get its address?\n\nA static IP keeps Quill at the same address on every iPad and laptop." 12 64; then
    IP=dhcp GATEWAY=""
  else
    IP="$(input "Static IP with prefix, e.g. 192.168.1.60/24" "${IP/dhcp/}")"
    GATEWAY="$(input "Gateway, e.g. 192.168.1.1" "$GATEWAY")"
  fi
  VLAN="$(input "VLAN tag (leave blank for none)" "$VLAN")"
  PORT="$(input "Port Quill listens on" "$PORT")"

  CHANNEL="$(wt --title "Updates" --default-item "$CHANNEL" --menu "Which updates should Quill follow?" 13 70 2 \
    main "Every change as it lands (recommended while Quill is new)." \
    stable "Tagged releases only.")" || cancelled

  if wt --title "Container login" --defaultno --yesno "Set a root password for the container's console?\n\nNot needed for Quill: you can always get in with 'pct enter $CTID' from this host." 12 64; then
    local p1 p2
    p1="$(wt --title "Container login" --passwordbox "Root password" 10 64)" || cancelled
    p2="$(wt --title "Container login" --passwordbox "Root password again" 10 64)" || cancelled
    [ "$p1" = "$p2" ] || { wt --msgbox "The passwords didn't match. No password was set." 8 50; p1=""; }
    PASSWORD="$p1"
  fi
  if [ -f /root/.ssh/authorized_keys ] && wt --title "Container login" --defaultno --yesno "Copy this host's SSH keys (/root/.ssh/authorized_keys) into the container?" 10 64; then
    SSH_KEY=/root/.ssh/authorized_keys
  fi
}

if [ "$YES" -eq 0 ] && [ "$HAVE_WT" -eq 1 ]; then
  choice="$(wt --title "$TITLE" --menu "Create a container running Quill, your family's own AI app.\n\nRecommended: $CORES cores, $((MEMORY / 1024)) GB RAM, $DISK GB disk on $STORAGE, DHCP, port $PORT." 17 72 2 \
    default "Use the recommended settings" \
    advanced "Choose each setting")" || cancelled
  [ "$choice" = advanced ] && advanced
  [ -n "$MODEL_URL" ] || ask_model_url
elif [ "$YES" -eq 0 ] && [ "$HAVE_WT" -eq 0 ]; then
  warn "No menu available here (whiptail missing or not a terminal). Using the settings from the command line."
fi

# --- Check the settings -----------------------------------------------------------
num() { [[ "$2" =~ ^[0-9]+$ ]] || die "$1 must be a number (got '$2')."; }
num "Container ID" "$CTID"; num "Cores" "$CORES"; num "Memory" "$MEMORY"; num "Disk" "$DISK"; num "Port" "$PORT"
[ "$CTID" -ge 100 ] || die "Container IDs start at 100."
pct status "$CTID" >/dev/null 2>&1 && die "CT $CTID already exists. Pick another ID, or update it with --update $CTID."
[ -n "$VLAN" ] && num "VLAN" "$VLAN"
case "$CHANNEL" in main|stable) ;; *) die "Channel must be main or stable." ;; esac
[[ "$CT_HOSTNAME" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$ ]] || die "Hostname '$CT_HOSTNAME' isn't valid."
ip link show "$BRIDGE" >/dev/null 2>&1 || die "There's no network bridge called $BRIDGE on this host."
if [ "$IP" != dhcp ]; then
  [[ "$IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}$ ]] || die "Static IP must look like 192.168.1.60/24."
  [ -n "$GATEWAY" ] || die "A static IP needs a gateway (--gateway)."
fi
if [ -n "$MODEL_URL" ]; then
  url_re='^https?://[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+$'
  [[ "$MODEL_URL" =~ $url_re ]] || die "The model address must look like http://192.168.1.20:8080."
fi
[ -z "$SSH_KEY" ] || [ -f "$SSH_KEY" ] || die "SSH key file $SSH_KEY doesn't exist."

[ "$MEMORY" -lt 2048 ] && warn "Less than 2 GB of RAM makes the Rust build slow and can make it fail."
[ "$DISK" -lt 10 ] && warn "$DISK GB is tight: the build tools alone take about 4 GB."

FREE="$(free_gb "$STORAGE")"
[ -n "$FREE" ] || die "Storage '$STORAGE' isn't active or can't hold container disks."
if [ "$FREE" -lt "$DISK" ]; then
  msg="$STORAGE has $FREE GB free, less than the $DISK GB disk. Thin storage allows this, but the container will fail when the pool fills up."
  if [ "$YES" -eq 0 ] && [ "$HAVE_WT" -eq 1 ]; then
    wt --title "Not much space" --yesno "$msg\n\nCreate it anyway?" 12 70 || cancelled
  else
    warn "$msg"
  fi
fi

NET="name=eth0,bridge=$BRIDGE,ip=$IP"
[ "$IP" != dhcp ] && NET="$NET,gw=$GATEWAY"
[ -n "$VLAN" ] && NET="$NET,tag=$VLAN"

if [ "$YES" -eq 0 ] && [ "$HAVE_WT" -eq 1 ]; then
  wt --title "Ready to create" --yes-button "Create" --no-button "Cancel" --yesno \
"CT $CTID: $CT_HOSTNAME
CPU      $CORES cores
Memory   $MEMORY MB (+$SWAP MB swap)
Disk     $DISK GB on $STORAGE
Network  $BRIDGE, ${IP}${GATEWAY:+ via $GATEWAY}${VLAN:+, VLAN $VLAN}
Quill    port $PORT, $CHANNEL updates
Model    ${MODEL_URL:-set it later, in setup}${MODEL_KEY:+ (with API key)}
Login    ${PASSWORD:+root password, }${SSH_KEY:+SSH keys, }pct enter $CTID

Unprivileged, starting at boot." 19 66 || cancelled
  clear 2>/dev/null || true
fi

# --- Create ------------------------------------------------------------------------
say "Finding the newest Debian template"
pveam update >/dev/null 2>&1 || warn "Couldn't refresh the template list; using what's known."
TEMPLATE="$(pveam available --section system | awk '{print $2}' | grep -E '^debian-[0-9]+-standard_.*_amd64\.tar\.zst$' | sort -V | tail -n 1 || true)"
[ -n "$TEMPLATE" ] || die "No Debian template is available from pveam."
if ! pveam list "$TEMPLATE_STORAGE" | grep -q "$TEMPLATE"; then
  say "Downloading $TEMPLATE to $TEMPLATE_STORAGE"
  pveam download "$TEMPLATE_STORAGE" "$TEMPLATE"
fi

say "Creating CT $CTID ($CT_HOSTNAME): $CORES cores, $MEMORY MB, $DISK GB on $STORAGE"
# nesting=1 lets systemd in newer Debian run its sandboxed services properly.
args=(
  --hostname "$CT_HOSTNAME"
  --cores "$CORES" --memory "$MEMORY" --swap "$SWAP"
  --rootfs "$STORAGE:$DISK"
  --net0 "$NET"
  --features nesting=1
  --unprivileged 1 --onboot 1 --ostype debian
  --tags quill
)
[ -n "$PASSWORD" ] && args+=(--password "$PASSWORD")
[ -n "$SSH_KEY" ] && args+=(--ssh-public-keys "$SSH_KEY")
pct create "$CTID" "$TEMPLATE_STORAGE:vztmpl/$TEMPLATE" "${args[@]}"
pct start "$CTID"

say "Waiting for the network"
online=0
for _ in $(seq 1 45); do
  if in_ct "$CTID" "getent hosts github.com >/dev/null" 2>/dev/null; then online=1; break; fi
  sleep 2
done
[ "$online" -eq 1 ] || die "CT $CTID can't reach the internet. Check bridge $BRIDGE and the address $IP. The container was kept: pct destroy $CTID to remove it."

say "Installing Quill. The first build takes 5-15 minutes."
in_ct "$CTID" "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl git ca-certificates >/dev/null"
install_args="--yes --channel $CHANNEL --port $PORT"
[ -n "$MODEL_URL" ] && install_args="$install_args --model-url '$MODEL_URL'"
if [ -n "$MODEL_KEY" ]; then
  # Hand the key over on stdin, into a root-only file, so it never appears in
  # a command line or the process list.
  printf '%s' "$MODEL_KEY" | pct exec "$CTID" -- sh -c 'umask 077; cat > /root/.quill-model-key'
  install_args="$install_args --model-api-key-file /root/.quill-model-key"
fi
in_ct "$CTID" "curl -fsSL https://raw.githubusercontent.com/$REPO/main/install.sh | bash -s -- $install_args"
[ -z "$MODEL_KEY" ] || in_ct "$CTID" "rm -f /root/.quill-model-key"

ADDRESS="$(in_ct "$CTID" "hostname -I | awk '{print \$1}'")"
URL="http://$ADDRESS:$PORT"

# Notes in the container's Summary panel.
pct set "$CTID" --description "## Quill
Your family's own AI, running at home.

**Open:** [$URL]($URL)

**Update:** \`pct exec $CTID -- quill-update\` on this host

**Roll back:** \`pct exec $CTID -- quill-update --rollback\`

Data: \`/var/lib/quill\` · settings: \`/etc/quill/quill.env\`" >/dev/null

cat <<EOF

${G}${B}Quill is running in CT $CTID:${N} $URL
  Open it in a browser to create the admin account and connect llama.cpp.

  Update from this host:   pct exec $CTID -- quill-update
  Roll back:               pct exec $CTID -- quill-update --rollback
  Check it:                pct exec $CTID -- quill-update --status

  HTTPS: point your nginx at $URL (example: ops/nginx-quill.conf), then set
  QUILL_COOKIE_SECURE=true in /etc/quill/quill.env and run: pct exec $CTID -- systemctl restart quill

EOF
