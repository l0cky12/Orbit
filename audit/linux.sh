#!/usr/bin/env bash
set -eu
# Run from repo root after the TypeScript build. Keep Linux dependencies off the Windows mount.
d=$(mktemp -d /tmp/orbit-audit-XXXXXXXX)
trap 'case "$d" in /tmp/orbit-audit-????????) rm -rf -- "$d";; esac' EXIT
cp package.json package-lock.json "$d"
mkdir "$d/audit"
cp audit/shutdown.mjs "$d/audit"
cp -r dist "$d/"
cd "$d"
npm install --prefix tools --no-audit --no-fund node-linux-x64@24.24.0 npm@11
export PATH="$d/tools/node_modules/node-linux-x64/bin:$PATH"
node --version
node tools/node_modules/npm/bin/npm-cli.js ci --omit=dev --no-audit --no-fund
node audit/shutdown.mjs
