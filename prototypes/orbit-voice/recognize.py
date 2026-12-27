"""Compare resident recognizers on the same recordings and controlled noise."""

from voices import cache, out, clock, np, sf, sys, resource, json, lines, lab
import re


def recognizer(name, threads):
    import sherpa_onnx as so

    root = cache / "huggingface/hub"
    if name == "moon":
        d = lab / "models/moon"
        m = so.OfflineRecognizer.from_moonshine_v2(
            encoder=str(d / "encoder_model.ort"),
            decoder=str(d / "decoder_model_merged.ort"),
            tokens=str(d / "tokens.txt"),
            num_threads=threads,
        )
    elif name in ("parakeet", "orbit-parakeet"):
        d = (
            lab / "models/orbit-parakeet"
            if name == "orbit-parakeet"
            else next(
                root.glob(
                    "models--csukuangfj--sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/snapshots/2bda32*"
                )
            )
        )
        m = so.OfflineRecognizer.from_transducer(
            **{k: str(d / (k + ".int8.onnx")) for k in ("encoder", "decoder", "joiner")},
            tokens=str(d / "tokens.txt"),
            model_type="nemo_transducer",
            num_threads=threads,
        )
    else:
        d = next(root.glob("models--csukuangfj--sherpa-onnx-whisper-tiny/snapshots/*"))
        m = so.OfflineRecognizer.from_whisper(
            encoder=str(d / "tiny-encoder.int8.onnx"),
            decoder=str(d / "tiny-decoder.int8.onnx"),
            tokens=str(d / "tiny-tokens.txt"),
            language="en",
            num_threads=threads,
        )

    def decode(x):
        stream = m.create_stream()
        if name == "tuned":
            stream.set_option("max_tokens_per_second", "14")
        stream.accept_waveform(16000, x)
        m.decode_stream(stream)
        return stream.result.text.strip()

    return decode


def words(text):
    return re.findall("[a-z0-9']+", text.lower())


def errors(ref, hyp):
    prev = list(range(len(hyp) + 1))
    for a in ref:
        cur = [prev[0] + 1]
        for j, b in enumerate(hyp):
            cur.append(min(cur[-1] + 1, prev[j + 1] + 1, prev[j] + int(a != b)))
        prev = cur
    return prev[-1]


def read(file):
    x, sr = sf.read(file, dtype="float32")
    assert x.ndim == 1
    if sr == 16000:
        return x
    return np.interp(np.arange(0, len(x), sr / 16000), np.arange(len(x)), x).astype("float32")


if __name__ == "__main__":
    name = sys.argv[1]
    start = clock()
    decode = recognizer(name, 4)
    load = clock() - start
    rng = np.random.default_rng(17)
    files = sorted((cache / "voice-lab/dl-libri").glob("6930-*.wav"))
    assert len(files) == 4
    with (out / f"{name}.jsonl").open("w") as log:
        for i in range(41):
            f = files[max(i - 1, 0) % 4]
            x = read(f)
            noise = i > 20
            if noise:
                x += rng.normal(0, np.sqrt(np.mean(x * x) / 10), len(x)).astype("float32")
            ref = words(f.with_suffix(".txt").read_text())
            t = clock()
            hyp = decode(x)
            row = dict(
                engine=name,
                i=i,
                file=f.stem,
                noise=noise,
                load=load,
                seconds=clock() - t,
                audio=len(x) / 16000,
                words=len(ref),
                errors=errors(ref, words(hyp)),
                hyp=hyp,
                peak_mib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
            )
            print(json.dumps(row), file=log, flush=True)
            if i == 0:
                print(row, flush=True)
