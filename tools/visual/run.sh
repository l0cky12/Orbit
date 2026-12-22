#!/bin/bash
cd "$(dirname "$0")/../.." || exit 1

names=("$@")
if [ ${#names[@]} -eq 0 ]; then
  mapfile -t names < <(node -e 'import("./tools/visual/scenes.mjs").then((m) => m.scenes.forEach((s) => console.log(s.name)))')
fi

out=$(mktemp -d)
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
