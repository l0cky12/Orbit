"""Turn after turn: the time from the caller's last voiced sample to the first sound of the answer, split by stage."""
import json, statistics, sys, time
from call import *

count = int(sys.argv[1])
said = ["hear", "pack", "name", "rain", "dry"]
offline = os.environ.get("OFFLINE_MODEL")
begin(float(sys.argv[2]) if len(sys.argv) > 2 else 6)
speaker, rows = Speaker(), []
with (home / "turns.jsonl").open("w") as out:
    for turn in range(count):
        speaker.skip()
        ended = say(said[turn % len(said)])
        # Slow offline generation can leave several seconds between sentences.
        first, last = speaker.reply(quiet=5.0 if offline else 2.0)
        row = dict(turn=turn, said=said[turn % len(said)], wait=first - ended, spoke=last - first)
        if not offline or offline == "fixture":
            steps = {entry["step"]: entry for entry in model(ended - 5) if entry["at"] <= first}
            row.update(heard=steps["asked"]["said"],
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
    if key in rows[0]:
        line(name, [row[key] for row in rows[1:]])
