"""Four turns to an in-memory speaker. Retain measured silence and any underruns."""

from concurrent.futures import ThreadPoolExecutor
import re, sys
from turns import server, answer, fixtures
from interrupt import probabilities, spans, ort
from recognize import read, recognizer
from voices import lab, out, engine, json, clock, sf, np


def resample(samples, rate):
    return np.interp(np.arange(0, len(samples), rate / 24000), np.arange(len(samples)), samples)


def main():
    profile = sys.argv[1] if len(sys.argv) > 1 else "medium"
    name = {
        "medium": "conversation",
        "rtx": "conversation-rtx",
        "compact": "conversation-compact",
        "brief": "conversation-brief",
        "paired": "paired",
    }[profile]
    threads = 2 if profile == "compact" else 4
    size = {"medium": "1.7b", "compact": "0.6b", "rtx": "4b", "brief": "4b", "paired": "4b"}[profile]
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    m = ort.InferenceSession(str(lab / "models/vad.onnx"), opts, providers=["CPUExecutionProvider"])
    asr = recognizer("moon" if profile == "compact" else "parakeet", threads)
    synth = engine("kokoro")
    synth("Ready.")
    audio = []

    def enqueue(text):
        x, sr = synth(text)
        return resample(x, sr), clock()

    with (
        server(size, threads) as (url, _),
        ThreadPoolExecutor(1) as worker,
        (out / (name + ".jsonl")).open("w") as log,
    ):
        for i in range(40 if profile == "paired" else 20):
            j = i % 4
            brief = profile == "brief" or (profile == "paired" and i // 4 % 4 in (1, 2))
            if not j:
                prompt = "You are a friendly voice assistant. Reply in two short sentences. No lists or markup."
                if brief:
                    prompt += " Answer directly in five words or fewer in your first sentence. Then add any useful detail. No emojis."
                history = [dict(role="system", content=prompt)]
            x = read(lab / f"question{j}.wav")
            active = np.flatnonzero(abs(x) > 0.015)
            x = x[active[0] : active[-1] + 1]
            pcm = np.pad(x, (8000, 24000))
            regions = list(spans(probabilities(m, pcm), 18))
            assert len(regions) == 1
            onset, end = regions[0]
            endpoint = end / 1000 - 0.5 - len(x) / 16000
            start = clock()
            heard = asr(pcm[max(0, onset - 320) * 16 : end * 16])
            assert heard
            history.append(dict(role="user", content=heard))
            reply = ""
            cursor = 0
            jobs = []
            for piece in answer(url, history):
                reply += piece
                match = re.search(r"[.!?](?=\s)", reply[cursor:])
                if match:
                    cut = cursor + match.end()
                    jobs.append(worker.submit(enqueue, reply[cursor:cut].strip()))
                    cursor = cut
            if re.search(r"\w", reply[cursor:]):
                jobs.append(worker.submit(enqueue, reply[cursor:].strip()))
            history.append(dict(role="assistant", content=reply))
            assert jobs
            rendered = [job.result() for job in jobs]
            first, ready = rendered[0]
            delay = endpoint + ready - start
            first_sound = delay + np.flatnonzero(abs(first) > 0.015)[0] / 24000
            clip = [resample(pcm[: 8000 + len(x)], 16000)]
            elapsed = 0
            gaps = []
            for y, when in rendered:
                wait = max(0, endpoint + when - start - elapsed)
                gaps.append(wait)
                clip.extend([np.zeros(round(24000 * wait)), y])
                elapsed += wait + len(y) / 24000
            if i < 4:
                audio.extend(clip)
            print(
                json.dumps(
                    dict(
                        i=i,
                        brief=brief,
                        source=fixtures[j],
                        heard=heard,
                        reply=reply,
                        endpoint=endpoint,
                        audio_onset=float(first_sound),
                        queue_gaps=gaps,
                    )
                ),
                file=log,
                flush=True,
            )
    if profile == "paired":
        return
    target = "call.wav" if profile == "medium" else "call-" + profile + ".wav"
    sf.write(out.parent / "listen" / target, np.concatenate(audio), 24000)


if __name__ == "__main__":
    main()
