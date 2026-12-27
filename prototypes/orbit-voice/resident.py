"""Measure fresh processes, and a longer run retaining a single chat history."""

import json, os, subprocess, sys, time
from pathlib import Path
from time import perf_counter as now

profiles = {
    "compact": ("moon", "0.6b", 2),
    "medium": ("parakeet", "1.7b", 4),
    "rtx": ("parakeet", "4b", 4),
}


def measure(profile, count):
    import numpy as np
    import resource
    from concurrent.futures import ThreadPoolExecutor
    from turns import server, answer, fixtures
    from interrupt import probabilities, spans, ort
    from recognize import read, recognizer
    from voices import lab
    from kokoro_onnx import Kokoro
    import re

    asr, size, threads = profiles[profile]
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    vad = ort.InferenceSession(str(lab / "models/vad.onnx"), opts, providers=["CPUExecutionProvider"])
    decode = recognizer(asr, threads)
    opts.intra_op_num_threads = threads
    session = ort.InferenceSession(
        str(lab / "models/kokoro-v1.0.onnx"), opts, providers=["CPUExecutionProvider"]
    )
    tts = Kokoro.from_session(session, str(lab / "models/voices-v1.0.bin"))

    def render(text):
        y, sr = tts.create(text, voice="af_heart", speed=1.0, lang="en-us")
        return now(), np.flatnonzero(abs(y) > 0.015)[0] / sr, len(y) / sr

    history = [
        dict(
            role="system",
            content="You are a friendly voice assistant. Reply in two short sentences. No lists or markup.",
        )
    ]
    records = []
    with server(size, threads) as (url, _), ThreadPoolExecutor(1) as pool:
        ready = now()
        for i in range(count):
            j = i % 4
            x = read(lab / f"question{j}.wav")
            active = np.flatnonzero(abs(x) > 0.015)
            x = x[active[0] : active[-1] + 1]
            pcm = np.pad(x, (8000, 24000))
            ((on, end),) = list(spans(probabilities(vad, pcm), 18))
            endpoint = end / 1000 - 0.5 - len(x) / 16000
            start = now()
            heard = decode(pcm[max(0, on - 320) * 16 : end * 16])
            assert heard
            history.append(dict(role="user", content=heard))
            reply = ""
            cursor = 0
            jobs = []
            for chunk in answer(url, history):
                reply += chunk
                match = re.search(r"[.!?](?=\s)", reply[cursor:])
                if match:
                    cut = cursor + match.end()
                    jobs.append(pool.submit(render, reply[cursor:cut].strip()))
                    cursor = cut
            if re.search(r"\w", reply[cursor:]):
                jobs.append(pool.submit(render, reply[cursor:].strip()))
            history.append(dict(role="assistant", content=reply))
            clips = [job.result() for job in jobs]
            available, lead, _ = clips[0]
            cursor = available
            gaps = []
            for t, _, duration in clips:
                gaps.append(max(0, t - cursor))
                cursor = max(t, cursor) + duration
            records.append(
                dict(
                    profile=profile,
                    i=i,
                    source=fixtures[j],
                    heard=heard,
                    reply=reply,
                    onset=endpoint + available - start + lead,
                    stall=sum(gaps),
                    rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
                )
            )
    return dict(
        profile=profile,
        load=ready - float(sys.argv[4]),
        turns=records,
        server_rss=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024,
    )


if __name__ == "__main__":
    if len(sys.argv) > 1:
        print(json.dumps(measure(sys.argv[2], int(sys.argv[3]))))
    else:
        root = Path(__file__).resolve().parent / "results"
        with (root / "resident.jsonl").open("w") as log:
            for trial in range(11):
                for profile, (_, _, n) in profiles.items():
                    cpu = list(sorted(os.sched_getaffinity(0)))[:n]
                    cmd = [
                        "taskset",
                        "-c",
                        ",".join(map(str, cpu)),
                        sys.executable,
                        __file__,
                        "worker",
                        profile,
                        "20" if trial == 10 else "1",
                        str(now()),
                    ]
                    data = subprocess.check_output(cmd, text=True, timeout=240)
                    row = json.loads(data.strip().splitlines()[-1])
                    print(json.dumps(dict(trial=trial, cpu=cpu, **row)), file=log, flush=True)
                    print(trial, profile, round(row["load"], 3), flush=True)
