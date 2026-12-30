#!/usr/bin/env bash
# Optional full build, with BuildKit and a disposable Git snapshot.
set -euo pipefail
d=$(mktemp -d /tmp/orbit-image-XXXXXXXX)
trap 'case "$d" in /tmp/orbit-image-????????) rm -rf -- "$d";; esac' EXIT
if ! docker buildx version; then
  # Ubuntu WSL without the plugin. Extract the distro package for this run only.
  (cd "$d" && apt-get download docker-buildx && dpkg-deb -x docker-buildx*.deb extracted)
  export DOCKER_CONFIG="$d/config"
  mkdir -p "$DOCKER_CONFIG/cli-plugins"
  ln -s "$(find "$d/extracted" -name docker-buildx -type f -print -quit)" "$DOCKER_CONFIG/cli-plugins/docker-buildx"
  docker buildx version
fi
mkdir "$d/tree"
if [[ $# == 1 ]]; then
  tar -xf "$1" -C "$d/tree"
else
  git archive HEAD package.json package-lock.json scripts tsconfig.json tsconfig.build.json src apps/mobile/relay packages/cloud-control-plane/src/connect-token.ts docker/orbit-box-debian13 | tar -x -C "$d/tree"
fi
cd "$d/tree"
docker build --progress=plain --iidfile "$d/iid" -f docker/orbit-box-debian13/Dockerfile .
id=$(cat "$d/iid")
echo "Built $id"
docker run --rm --network none --entrypoint node --workdir /opt/orbit "$id" --input-type=module -e "
  import assert from 'node:assert/strict';
  import {existsSync} from 'node:fs';
  import {presets} from './dist/mcp/presets.js';
  assert.ok(existsSync('dist/cli.js'));
  assert.equal(presets.find(p=>p.id==='tailscale').build({}).server.type,'tailnet');
  assert.equal(existsSync('dist/orbit-tailnet'),false);
  console.log('H11 image: CLI present, Tailscale preset present, dist/orbit-tailnet absent');"
