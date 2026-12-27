#!/usr/bin/env bash
# Reproduce #185 with the Hetzner service settings at abded527.
# Build orbit-box:debian13 using docker/orbit-box-debian13/Dockerfile first.
set -euo pipefail

image=orbit-box:debian13
docker info --format 'Docker {{.ServerVersion}}, kernel {{.KernelVersion}}'
docker image inspect "$image" --format 'Image {{.Id}}'

# Use anonymous volumes and run only the daemon's startup check, offline.
docker run --interactive --rm --network none --cap-drop ALL --security-opt no-new-privileges \
  --security-opt apparmor=unconfined --security-opt seccomp=unconfined \
  --shm-size 512m --pids-limit 2048 --entrypoint node "$image" --input-type=module <<'JS'
import { mkdirSync } from 'node:fs';
import { sandboxProblem } from '/opt/orbit/dist/process.js';

const home = process.env.AGENTD_HOME;
mkdirSync(home, { recursive: true });
const problem = await sandboxProblem(home, '/workspace');
if (problem === null) {
  console.error('The sandbox started. The failure did not reproduce.');
  process.exitCode = 1;
} else if (!problem.includes("bwrap: Can't mount proc on /proc: Operation not permitted")) {
  throw new Error(problem);
} else {
  console.log('Reproduced #123 for #185:', problem);
}
JS
