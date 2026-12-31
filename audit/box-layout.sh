#!/usr/bin/env bash
# Replay the application-producing steps of the Debian box recipe on a clean Linux tree.
set -euo pipefail
d=$(mktemp -d /tmp/orbit-layout-XXXXXXXX)
trap 'case "$d" in /tmp/orbit-layout-????????) rm -rf -- "$d";; esac' EXIT
file=docker/orbit-box-debian13/Dockerfile
tr -d '\r' < "$file" | grep -Fx 'RUN npm run build && chmod +x dist/cli.js'
tr -d '\r' < "$file" | grep -Fx 'COPY --from=build /opt/orbit /opt/orbit'
cp package.json package-lock.json "$d/"
npm install --prefix "$d/tools" --no-audit --no-fund node-linux-x64@24.24.0 npm@11
export PATH="$d/tools/node_modules/node-linux-x64/bin:$PATH"
npm11() { node "$d/tools/node_modules/npm/bin/npm-cli.js" "$@"; }
node --version
npm11 --version
(cd "$d" && npm11 ci --no-audit --no-fund)
mkdir -p "$d/scripts" "$d/docker/orbit-box-debian13"
cp docker/orbit-box-debian13/package*.json "$d/docker/orbit-box-debian13/"
(cd "$d" && npm11 ci --omit=dev --prefix docker/orbit-box-debian13 --no-audit --no-fund)
cp scripts/{build-go,package-gmail,package-github}.mjs "$d/scripts/"
cp tsconfig.json tsconfig.build.json "$d/"
cp -r src "$d/"
(cd "$d" && ORBIT_GOOGLE_CLIENT_URL= npm11 run build && chmod +x dist/cli.js && npm11 ci --omit=dev --no-audit --no-fund)
mkdir -p "$d/apps/mobile" "$d/packages/cloud-control-plane/src"
cp -r apps/mobile/relay "$d/apps/mobile/"
cp packages/cloud-control-plane/src/connect-token.ts "$d/packages/cloud-control-plane/src/"
cp -r docker/orbit-box-debian13/. "$d/docker/orbit-box-debian13/"
cd "$d"
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {presets} from './dist/mcp/presets.js';
assert.ok(existsSync('dist/cli.js'));
const preset=presets.find(p=>p.id==='tailscale');
assert.equal(preset.build({}).server.type,'tailnet');
const source=new URL('./dist/mcp/tailnets.js',import.meta.url);
const helper='../../dist/orbit-tailnet';
assert.ok(readFileSync(source,'utf8').includes("'"+helper+"'"));
assert.equal(existsSync(new URL(helper,source)),false);
console.log('H11 Debian box application tree: CLI present, Tailscale preset present, dist/orbit-tailnet absent');
NODE
