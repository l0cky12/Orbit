#!/usr/bin/env bash
# Repeat the whole bakeoff. Needs network once (setup.sh) and `uv`. ~20-40 minutes on a busy 6-core host.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export ORBIT_BAKEOFF=${ORBIT_BAKEOFF:-/tmp/orbit-bakeoff}
"$here/setup.sh"
py="$ORBIT_BAKEOFF/venv-1.13.8/bin/python"
rm -f "$here/results/raw.jsonl"
# Full timing on one voice per model pack, then fewer repeats for the other voices (same model, same speed).
"$py" -I "$here/bench.py" run --trials 4 --only kokoro11-af_maple,kokoro10-af_heart,piper-lessac-low,piper-lessac-low-int8,kitten-nano-0.8-int8-voice0,pocket-int8-loona,pocket-int8-bria
"$py" -I "$here/bench.py" run --trials 2 --only kokoro11-af_sol,kokoro11-bf_vale,kokoro11-orbit-sid3,kokoro10-af_bella,kokoro10-am_michael,kokoro10-bf_emma,kitten-nano-0.8-int8-voice4
"$py" -I "$here/bench.py" samples
"$py" -I "$here/bench.py" asr
"$py" -I "$here/bench.py" summary
