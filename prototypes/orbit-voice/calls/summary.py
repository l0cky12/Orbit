"""Medians and 95th percentiles of the blocks that compare ran, first turns apart."""
import json, os, statistics, sys
from pathlib import Path

lab = Path(os.environ.get("LAB", Path.home() / ".cache/orbit-call-lab"))
STAGES = [("wait", "last word to first sound"), ("heard_after", "  pause, recognition, dispatch"), ("model_first", "  first text of the model"), ("voice_after", "  first text to first sound")]


def p95(values):
    ranked = sorted(values)
    at = 0.95 * (len(ranked) - 1)
    return ranked[int(at)] + (at % 1) * (ranked[min(int(at) + 1, len(ranked) - 1)] - ranked[int(at)])


for build in ("before", "after"):
    runs = [[json.loads(line) for line in (Path((lab / f"runs/{build}-{sys.argv[1]}-{block + 1}.latest").read_text().strip()) / "turns.jsonl").read_text().splitlines()] for block in range(int(sys.argv[2]))]
    rest = [row for run in runs for row in run[1:]]
    print(f"{build}: first turns {', '.join(f'{run[0]["wait"]:.2f}' for run in runs)} s, then {len(rest)} turns")
    for key, name in STAGES:
        if key not in runs[0][0]:
            continue
        values = [row[key] for row in rest]
        print(f"  {name:32} median {statistics.median(values):5.2f}  p95 {p95(values):5.2f}")
