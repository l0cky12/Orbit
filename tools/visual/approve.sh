#!/bin/bash
# Capture the current app and copy those screenshots over the approved baselines.
# Does not change design/before/.
set -euo pipefail
cd "$(dirname "$0")/../.."

if [ ! -f app/dist/index.html ] && [ -z "${SKYDOCKED_PAGE:-}" ]; then
  echo "Build the app first: npm --prefix app run build" >&2
  exit 1
fi

mkdir -p verification/screenshots design/baselines
node tools/visual/capture.mjs
node --input-type=module -e '
import { copyFileSync } from "node:fs";
import { scenes, sceneFile } from "./tools/visual/scenes.mjs";
for (const scene of scenes) {
  const name = sceneFile(scene);
  copyFileSync(`verification/screenshots/${name}`, `design/baselines/${name}`);
}
console.log(`Approved ${scenes.length} baselines in design/baselines/`);
'
