"""Medians and 95th percentiles of the blocks that compare ran, first turns apart."""
import json, os, statistics, sys
from pathlib import Path
from phrases import turn_names

lab = Path(os.environ.get("LAB", Path.home() / ".cache/orbit-call-lab"))
STAGES = [("wait", "last word to first sound"), ("heard_after", "  pause, recognition, dispatch"), ("model_first", "  first text of the model"), ("voice_after", "  first text to first sound")]


def p95(values):
    ranked = sorted(values)
    at = 0.95 * (len(ranked) - 1)
    return ranked[int(at)] + (at % 1) * (ranked[min(int(at) + 1, len(ranked) - 1)] - ranked[int(at)])


def read_block(name, expected):
    try:
        directory = Path((lab / f"runs/{name}.latest").read_text().strip())
        rows = [json.loads(line) for line in (directory / "turns.jsonl").read_text().splitlines()]
    except (OSError, ValueError) as error:
        raise SystemExit(f"{name}: {error}") from error
    if len(rows) != len(expected):
        raise SystemExit(f"{name}: expected {len(expected)} turns, found {len(rows)}")
    for i, (row, phrase) in enumerate(zip(rows, expected)):
        if row.get("turn") != i or row.get("said") != phrase:
            raise SystemExit(f"{name}: expected turn {i} ({phrase}), got {row}")
    return rows


recognizer, blocks, count = sys.argv[1:]
if int(blocks) < 1 or int(count) < 2:
    raise SystemExit("Need at least one block and two turns per block")
expected = turn_names(int(count))
comparisons = {
    build: [read_block(f"{build}-{recognizer}-{i + 1}", expected) for i in range(int(blocks))]
    for build in ("before", "after")
}
for build, runs in comparisons.items():
    rest = [row for run in runs for row in run[1:]]
    print(f"{build}: first turns {', '.join(f'{run[0]["wait"]:.2f}' for run in runs)} s, then {len(rest)} turns")
    for key, name in STAGES:
        if key not in runs[0][0]:
            continue
        values = [row[key] for row in rest]
        print(f"  {name:32} median {statistics.median(values):5.2f}  p95 {p95(values):5.2f}")
