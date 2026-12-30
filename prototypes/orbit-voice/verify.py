"""Recompute the report's key checks directly from the retained evidence."""

from voices import json, np, sf, lines
from replay import options

args = options()
out = args.out


def rows(name, n):
    data = [json.loads(x) for x in (out / (name + ".jsonl")).read_text().splitlines()]
    assert len(data) == n, (name, len(data))
    return data


def times(data, key):
    return "/".join(f"{v:.3f}" for v in np.percentile([r[key] for r in data], [50, 95]))


for name in args.voices:
    a = rows(name, 6 if name.startswith("qwen") else 21)
    assert all(r["engine"] == name and r["i"] == i for i, r in enumerate(a))
    print(
        name,
        "render",
        times(a[1:], "render"),
        "ratio",
        round(np.median([r["render"] / r["audio"] for r in a[1:]]), 3),
    )
audit = rows("audit", len(lines) * len(args.voices))
assert [(r["engine"], r["line"]) for r in audit] == [
    (name, i) for i in range(len(lines)) for name in args.voices
]
display = out.parent / "listen"
clips = [display / f"{letter}.wav" for letter, _ in zip("ABC", args.voices)] if args.cpu_only else sorted(display.glob("*.ogg"))
assert len(clips) == (len(args.voices) if args.cpu_only else 11)
for path in clips:
    x, sr = sf.read(path)
    assert sr in (24000, 48000) and x.ndim == 1 and np.isfinite(x).all() and 0.01 < np.max(abs(x)) <= 1.1
    print(path.name, "duration", round(len(x) / sr, 2))
tests = rows("resident", 11 * len(args.profiles))
for profile in args.profiles:
    runs = [r for r in tests if r["profile"] == profile]
    assert [r["trial"] for r in runs] == list(range(11))
    cold = runs[:-1]
    for r in cold:
        assert len(r["turns"]) == 1
        r["first"] = r["load"] + r["turns"][0]["onset"]
        r["rss"] = r["turns"][0]["rss"]
    print(
        profile,
        "load",
        times(cold, "load"),
        "cold first",
        times(cold, "first"),
        "worker RSS",
        times(cold, "rss"),
        "server RSS",
        times(cold, "server_rss"),
    )
    turns = runs[-1]["turns"]
    assert len(turns) == 20 and all(r["heard"] and r["reply"] for r in turns)
    print(
        profile,
        "warm",
        times(turns[1:], "onset"),
        "max",
        round(max(r["onset"] for r in turns), 3),
        "late",
        times(turns[10:], "onset"),
        "recall",
        sum("pepper" in r["reply"].lower() for r in turns[1::4]),
        "stalls",
        sum(r["stall"] > 0 for r in turns),
        "peak MiB",
        round(turns[-1]["rss"]),
        round(runs[-1]["server_rss"]),
    )
if args.cpu_only:
    print("CPU replay verified", out)
    raise SystemExit(0)

for name in ("moon", "tiny", "parakeet", "orbit-parakeet"):
    a = rows(name, 41)
    for g in (a[1:21], a[21:]):
        print(
            name,
            "noise",
            g[0]["noise"],
            "decode",
            times(g, "seconds"),
            "WER",
            round(100 * sum(r["errors"] for r in g) / sum(r["words"] for r in g), 2),
            "clip WER",
            times([dict(wer=100 * r["errors"] / r["words"]) for r in g], "wer"),
        )
for profile in (
    "small",
    "small-tuned",
    "small-plus",
    "compact-live",
    "moon-live",
    "medium",
    "medium-live",
    "rtx-live",
):
    a = rows("turns-" + profile, 21)[1:]
    print(
        profile,
        "ready",
        times(a, "ready" if "ready" in a[0] else "late"),
        "ASR",
        times(a, "asr"),
        "first token",
        times(a, "token"),
        "synthesis",
        times(a, "render"),
    )
for profile in ("-compact", "", "-rtx", "-brief"):
    a = rows("conversation" + profile, 20)
    print(
        "call" + profile,
        "onset",
        times(a, "audio_onset"),
        "endpoint",
        times(a, "endpoint"),
        "max",
        round(max(r["audio_onset"] for r in a), 3),
        "recall",
        sum("pepper" in r["reply"].lower() for r in a[1::4]),
        "additional stalls",
        sum(t > 0 for r in a for t in r["queue_gaps"][1:]),
        "samples with input",
        sum(bool(r["heard"]) for r in a),
    )
    assert all(r["heard"] and r["reply"] and r["queue_gaps"] for r in a)
for brief in (False, True):
    paired = [r for r in rows("paired", 40) if r["brief"] == brief]
    assert len(paired) == 20
    print(
        "matched run, brief",
        brief,
        "onset",
        times(paired, "audio_onset"),
        "gaps",
        sum(t > 0 for r in paired for t in r["queue_gaps"][1:]),
    )
a = rows("echo", 160)
for enabled in (False, True):
    r = [v for v in a if v["aec"] == enabled and v["skip"] == 0]
    assert sum(v["onset"] is not None for v in r if not v["near"]) == (0 if enabled else 20)
    print(
        "echo cancellation",
        enabled,
        "false triggers",
        sum(v["onset"] is not None for v in r if not v["near"]),
    )
    if enabled:
        near = [v for v in r if v["near"]]
        assert all(v["delta_ms"] is not None and v["delta_ms"] >= 0 for v in near)
        print("interrupt offset ms", times(near, "delta_ms"))
v = rows("vad", 240)
for hold in (256, 576):
    p = [r for r in v if r["hold_ms"] == hold and r["kind"] == "pause"]
    assert sum(r["regions"] > 1 for r in p) == (20 if hold == 256 else 0)
    print("silence ms", hold, "false splits", sum(r["regions"] > 1 for r in p))
for case in ("silence", "noise"):
    samples = [r for r in v if r["kind"] == case and r["hold_ms"] == 576]
    print(case, "detections", sum(r["regions"] > 0 for r in samples), "of", len(samples))
d = rows("daemon", 4)
assert all(r["reply"] and r["heard"] for r in d) and "pepper" in d[1]["reply"].lower()
print("daemon, n=4, bot only", times(d, "bot"))
for r in d:
    r["total"] = r["asr"] + r["bot"] + r["render"]
print("daemon, reconstructed to full buffer", times(d, "total"))
pairs = rows("prefix-pairs", 12)
for r in pairs:
    r["total"] = r["prep"] + r["speech"]
assert all(r["tools"] == 27 and r["phrase"] for r in pairs)
print("matched answers", sum(a["reply"] == b["reply"] for a, b in zip(pairs[::2], pairs[1::2])))
for warm in (False, True):
    a = [r for r in pairs if r["prepared"] == warm]
    assert len(a) == 6
    print(
        "prefix",
        warm,
        "prep",
        times(a, "prep"),
        "first token",
        times(a, "token"),
        "first speech",
        times(a, "speech"),
        "including preparation",
        times(a, "total"),
    )

for model in ("moonshine", "parakeet", "parakeet-idle"):
    call = rows("desktop-" + model, 4)
    for i, turn in enumerate(call):
        assert turn["question"] == i and turn["start"] < turn["end"] < turn["first"] < turn["last"]
        assert abs(turn["wait"] - (turn["first"] - turn["end"])) < 1e-6
    print("desktop", model, "all", times(call, "wait"), "follow-ups", times(call[1:], "wait"))
cuts = rows("desktop-interrupt", 10)
assert all(0 <= c["ms"] < 1000 and abs((c["last"] - c["input"]) * 1000 - c["ms"]) < 0.001 for c in cuts)
print("desktop interruptions ms", times(cuts, "ms"))
approval = rows("desktop-approval", 2)
assert [r["role"] for r in approval] == ["user", "tool"]
assert all(r["chief"] and r["call"] for r in approval) and approval[1]["denied"]
