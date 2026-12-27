"""Replay recorded speech through the real daemon test harness in a disposable export."""

import os, subprocess, shutil
from voices import lab, out, json, np, sf, clock, engine
from turns import server, fixtures
from recognize import recognizer, read
from conversation import resample


def main():
    assert {line.split(":")[0].strip() for line in open("/proc/net/dev") if ":" in line} == {"lo"}, (
        "run inside loopback-only namespace"
    )
    root = lab / "orbit"
    test = root / "test"
    shutil.copyfile(out.parent / "local.test.ts.txt", test / "local.test.ts")
    transcribe = recognizer("orbit-parakeet", 4)
    synth = engine("kokoro")
    synth("Ready.")
    questions = [read(lab / f"question{i}.wav") for i in range(4)]
    sources = []
    for x, text in zip(questions, fixtures):
        start = clock()
        heard = transcribe(x)
        sources.append(dict(source=text, heard=heard, asr=clock() - start))
    (test / "local-input.json").write_text(json.dumps(sources))
    (test / "local-output.json").unlink(missing_ok=True)
    with server("4b", 4, 16384) as (url, _):
        subprocess.run(
            ["npm", "test", "--", "test/local.test.ts"],
            cwd=root,
            check=True,
            timeout=160,
            env={**os.environ, "LOCAL_TEST_MODEL": url.removesuffix("/chat/completions")},
        )
    turns = json.loads((test / "local-output.json").read_text())
    clips = []
    for x, r in zip(questions, turns):
        start = clock()
        y, sr = synth(r["reply"])
        r["render"] = clock() - start
        wait = r["asr"] + r["bot"] + r["render"]
        clips.extend(
            [resample(x, 16000), np.zeros(round(24000 * wait)), resample(y, sr), np.zeros(12000)]
        )
    (out / "daemon.jsonl").write_text("".join(json.dumps(t) + "\n" for t in turns))
    sf.write(out.parent / "listen/daemon.wav", np.concatenate(clips), 24000)


if __name__ == "__main__":
    main()
