"""Turn after turn: the time from the caller's last voiced sample to the first sound of the answer, split by stage."""
import json, statistics, sys, time
from call import *

count = int(sys.argv[1])
said = ["hear", "pack", "name", "rain", "dry"]
begin(float(sys.argv[2]) if len(sys.argv) > 2 else 6)
speaker, rows = Speaker(), []
with (home / "turns.jsonl").open("w") as out:
    for turn in range(count):
        speaker.skip()
        ended = say(said[turn % len(said)])
        # A slow voice can leave more than a second between two sentences of one answer.
        first, last = speaker.reply(quiet=2.0)
        steps = {}
        for entry in model(ended - 5):
            if entry["at"] <= first or entry["step"] == "last":
                steps[entry["step"]] = entry
        row = dict(turn=turn, said=said[turn % len(said)], heard=steps["asked"]["said"], wait=first - ended, spoke=last - first,
                   heard_after=steps["asked"]["at"] - ended, model_first=steps["first"]["at"] - steps["asked"]["at"], voice_after=first - steps["first"]["at"])
        rows.append(row)
        print(json.dumps(row), file=out, flush=True)
shot("after")


def line(name, values):
    ranked = sorted(values)
    at = 0.95 * (len(ranked) - 1)
    p95 = ranked[int(at)] + (at % 1) * (ranked[min(int(at) + 1, len(ranked) - 1)] - ranked[int(at)])
    print(f"{name:34} median {statistics.median(ranked):5.2f}  p95 {p95:5.2f}")


print(f"first turn {rows[0]['wait']:.2f} s; then {count - 1} turns:")
for key, name in [("wait", "last word to first sound"), ("heard_after", "  pause + recognition + dispatch"), ("model_first", "  model's first text (assumed)"), ("voice_after", "  first text to first sound")]:
    line(name, [row[key] for row in rows[1:]])
