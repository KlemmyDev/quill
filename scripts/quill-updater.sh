#!/usr/bin/env bash
# Quill's updater, run as root by quill-updater.service whenever Quill (which
# runs unprivileged) leaves a request in <data>/update/request. It runs
# quill-update and reports back through files Quill reads. See
# server/src/updates.rs for the protocol.
#
# install.sh copies this file to /usr/local/lib/quill/quill-updater.sh, so an
# update that changes it can't change it under a running copy.
set -uo pipefail

main() {
  local data="${QUILL_DATA_DIR:-/var/lib/quill}"
  local base="${QUILL_DIR:-/opt/quill}"
  local u="$data/update" svc_user="${QUILL_SVC_USER:-quill}"
  local update_cmd="${QUILL_UPDATE_CMD:-/usr/local/bin/quill-update}"
  export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"

  [ -f "$u/request" ] || exit 0

  # One run at a time; a lock older than two hours is from a crashed run.
  if ! mkdir "$u/.running" 2>/dev/null; then
    if [ -n "$(find "$u/.running" -maxdepth 0 -mmin +120 2>/dev/null)" ]; then
      rm -rf "$u/.running"; mkdir "$u/.running" || exit 0
    else
      exit 0
    fi
  fi
  # shellcheck disable=SC2064  # expand now: $u is local to main
  trap "rm -rf '$u/.running'" EXIT

  local req requested action channel by
  req="$(head -c 2000 "$u/request" 2>/dev/null || true)"
  requested="$(stat -c %Y "$u/request" 2>/dev/null || date +%s)"
  rm -f "$u/request"

  # Only these exact values are acted on: the request comes from the web app.
  action="$(printf '%s' "$req" | grep -oE '"action" *: *"(update|rollback)"' | grep -oE '(update|rollback)"$' | tr -d '"' || true)"
  channel="$(printf '%s' "$req" | grep -oE '"channel" *: *"(main|stable)"' | grep -oE '(main|stable)"$' | tr -d '"' || true)"
  by="$(printf '%s' "$req" | grep -oE '"by" *: *"[a-z0-9._-]{1,40}"' | sed -E 's/.*"([a-z0-9._-]+)"$/\1/' || true)"

  local from to to_title started finished code err=""
  from="$(running_commit "$base")"
  started="$(date +%s)"

  if [ -z "$action" ]; then
    put "$u" status.json "{\"state\": \"failed\", \"action\": null, \"requested_at\": $requested, \"started_at\": $started, \"finished_at\": $started, \"from\": $(js "$from"), \"error\": \"The update request couldn't be read.\"}"
    return 0
  fi

  put "$u" status.json "{\"state\": \"running\", \"action\": $(js "$action"), \"requested_at\": $requested, \"started_at\": $started, \"from\": $(js "$from")}"
  : >"$u/update.log"
  local args=(--yes)
  [ "$action" = rollback ] && args+=(--rollback)
  [ "$action" = update ] && [ -n "$channel" ] && args+=(--channel "$channel")
  "$update_cmd" "${args[@]}" >>"$u/update.log" 2>&1
  code=$?
  finished="$(date +%s)"
  to="$(running_commit "$base")"
  to_title="$(git -C "$base/src" log -1 --format=%s "$to" 2>/dev/null || true)"

  local ok=true state="done"
  if [ "$code" -ne 0 ]; then
    ok=false state=failed
    err="$(grep -E '^(xx|!!)' "$u/update.log" | tail -n 1 | sed -E 's/^(xx|!!) *//' || true)"
    [ -n "$err" ] || err="quill-update stopped (exit $code)."
  fi
  put "$u" status.json "{\"state\": \"$state\", \"action\": $(js "$action"), \"requested_at\": $requested, \"started_at\": $started, \"finished_at\": $finished, \"from\": $(js "$from"), \"to\": $(js "$to"), \"error\": $( [ -n "$err" ] && js "$err" || echo null )}"
  printf '%s\n' "{\"action\": $(js "$action"), \"ok\": $ok, \"from\": $(js "$from"), \"to\": $(js "$to"), \"to_title\": $(js "$to_title"), \"started_at\": $started, \"finished_at\": $finished, \"by\": $(js "$by"), \"error\": $( [ -n "$err" ] && js "$err" || echo null )}" >>"$u/history.jsonl"
  tail -n 50 "$u/history.jsonl" >"$u/history.tmp" && mv -f "$u/history.tmp" "$u/history.jsonl"
  chown "$svc_user:$svc_user" "$u"/* 2>/dev/null || true
}

running_commit() { [ -L "$1/current" ] && basename "$(readlink -f "$1/current")" || true; }
js() { printf '"%s"' "$(printf '%s' "$1" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g')"; }
put() { # put DIR FILE JSON: write whole, then rename, so Quill never reads half a file
  printf '%s\n' "$3" >"$1/$2.tmp" && chmod 644 "$1/$2.tmp" && mv -f "$1/$2.tmp" "$1/$2"
}

main "$@"
exit 0
