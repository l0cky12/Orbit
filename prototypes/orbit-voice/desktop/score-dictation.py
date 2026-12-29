"""Compare complete paired blocks from dictation.py. Run with the synthetic fixtures only."""

import json
from math import ceil
from pathlib import Path
from statistics import median
import sys


references = [
    "I have a dog named Pepper. What should I pack for a walk?",
    "What was my dog's name?",
    "What if it starts raining?",
    "How do I dry her paws when we get back?",
    "Meet on Tuesday at 3 with Ada.",
]
orders = ["10234", "02341", "23410", "34102", "41023"]
rows = [json.loads(line) for line in Path(sys.argv[1]).read_text().splitlines()]
expected = [(arm, case) for block in orders for arm in "AB" for case in block]
if [(r["arm"], r["case"]) for r in rows] != expected:
    raise ValueError("Expected five complete alternating A/B blocks in the documented order")
for i, row in enumerate(rows):
    if row.get("error") or row["draft"] != "Notes:" or not row["heard"] or not row["cleaned"] or row["final"] != "Notes: " + row["cleaned"]:
        raise ValueError(f"Invalid draft or failed cleanup in row {i + 1}")
    row["correct"] = row["cleaned"] == references[int(row["case"])]
    row["first"] = i % 5 == 0
    row["toCleanup"] = row["cleanupStart"] - row["finishDictation"]
    row["toDraft"] = row["total"] - row["cleanupStart"] - row["cleanTranscript"]


def stats(values):
    times = sorted(values)
    if not times:
        return None
    return dict(n=len(times), median=median(times), low=times[0], high=times[-1], p95=times[ceil(0.95 * len(times)) - 1])


arms = {arm: [r for r in rows if r["arm"] == arm] for arm in "AB"}
pairs = list(zip(arms["A"], arms["B"], strict=True))
matches = [a["correct"] and b["correct"] for a, b in pairs]
print("Paired differences", {key: sum(a[key] != b[key] for a, b in pairs) for key in ("heard", "cleaned")})
print("Faster on correct pairs", sum(a["total"] > b["total"] and ok for (a, b), ok in zip(pairs, matches, strict=True)), "of", sum(matches))
for arm, samples in arms.items():
    print(arm, "reference misses", [r["case"] for r in samples if not r["correct"]])
    for stage in ("startDictation", "writing", "finishDictation", "toCleanup", "cleanTranscript", "toDraft", "total"):
        print(arm, stage, stats(r[stage] for r in samples))
    for first in (True, False):
        for stage in ("finishDictation", "total"):
            print(arm, "first" if first else "repeat", stage, stats(r[stage] for r in samples if r["first"] == first))
    correct = [r for r, ok in zip(samples, matches, strict=True) if ok]
    for stage in ("finishDictation", "cleanTranscript", "total"):
        print(arm, "paired correct", stage, stats(r[stage] for r in correct))
