#!/usr/bin/env bash
# Build the Quill desktop app: the Rust server, the web app, then the
# Electron package. On a Mac this makes desktop/release/Quill-<version>-arm64.dmg.
# On Windows (Git Bash), run with "win" to make the installer there.
set -euo pipefail
cd "$(dirname "$0")/.."
target="${1:-mac}"

cargo build --release
pnpm -C web install --frozen-lockfile
pnpm -C web build

rm -rf desktop/dist
mkdir -p desktop/dist/server
if [ "$target" = "win" ]; then
  cp target/release/quill.exe desktop/dist/server/
else
  cp target/release/quill desktop/dist/server/
fi
cp -R web/dist/client desktop/dist/web

pnpm -C desktop install
pnpm -C desktop "dist:$target"
ls desktop/release
