#!/bin/bash
cd "$(dirname "$0")/../.." || exit 1

names=("$@")
if [ ${#names[@]} -eq 0 ]; then
  scenes=$(node --input-type=module -e 'import { scenes } from "./tools/visual/scenes.mjs"; for (const scene of scenes) console.log(scene.name)') || exit 1
  if [[ -z $scenes ]]; then
    echo "No visual scenes found." >&2
    exit 1
  fi
  mapfile -t names <<< "$scenes"
fi

if [ ! -f app/dist/index.html ] && [ -z "${SKYDOCKED_PAGE:-}" ]; then
  echo "Build the app first: npm --prefix app run build" >&2
  exit 1
fi

out=$(mktemp -d) || exit 1
workers=4
failed=0
pids=()

for ((w = 0; w < workers; w++)); do
  part=()
  for i in "${!names[@]}"; do
    ((i % workers == w)) && part+=("${names[$i]}")
  done
  [ ${#part[@]} -eq 0 ] && continue
  {
    node tools/visual/capture.mjs "${part[@]}" && python3 -P tools/visual/compare.py "${part[@]}"
  } > "$out/$w" 2>&1 &
  pids+=($!)
done

for pid in "${pids[@]}"; do
  wait "$pid" || failed=1
done

cat "$out"/* | grep -v ': captured$'
rm -r "$out"
[ $failed -eq 0 ] || echo "At least one worker failed."
exit $failed
