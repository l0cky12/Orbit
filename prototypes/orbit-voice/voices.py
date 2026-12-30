"""Standalone voice benchmark. Pass the engine name, then optional number of warm cycles."""

import sys, json, resource, wave, io
from tempfile import TemporaryDirectory
from pathlib import Path
from time import perf_counter as clock
import numpy as np
import soundfile as sf

from replay import cache, lab, out, options

lines = [
    "Sure. What do you have in mind?",
    "Oh, that's a relief! I was starting to worry we'd missed the train.",
    "Maya's train leaves at 8:15 on Friday, March 12. Should I set an alarm?",
    "The API key stays on your computer. You can change it in Settings.",
    "Give me a second. I think I know what happened. The microphone picked up my voice and sent it right back to me.",
]


def engine(name):
    if name == "kokoro":
        from kokoro_onnx import Kokoro

        model = Kokoro(str(lab / "models/kokoro-v1.0.onnx"), str(lab / "models/voices-v1.0.bin"))
        return lambda s: model.create(s, voice="af_heart", speed=1.0, lang="en-us")
    if name == "piper":
        from piper_tts import PiperVoice

        model = PiperVoice.load(str(lab / "models/v.onnx"))

        def render(text):
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wav:
                model.synthesize_wav(text, wav)
            buf.seek(0)
            return sf.read(buf, dtype="float32")

        return render
    if name.startswith("qwen"):
        import torch
        from qwen_tts import Qwen3TTSModel

        torch.manual_seed(17)
        model = Qwen3TTSModel.from_pretrained(
            str(lab / "models" / name),
            device_map="cuda:0",
            dtype=torch.bfloat16,
            attn_implementation="sdpa",
            local_files_only=True,
        )

        def render(text):
            wavs, sr = model.generate_custom_voice(
                text=text, language="English", speaker="Ryan", max_new_tokens=400
            )
            return wavs[0], sr

        return render
    raise ValueError(name)


def benchmark(name, cycles, directory):
    begin = clock()
    synth = engine(name)
    load = clock() - begin
    with (directory / f"{name}.jsonl").open("w") as log:
        for i in range(1 + len(lines) * cycles):
            j = max(0, i - 1) % len(lines)
            start = clock()
            samples, sr = synth(lines[j])
            dur = clock() - start
            assert np.isfinite(samples).all() and np.max(np.abs(samples)) > 0.01
            row = dict(
                engine=name,
                i=i,
                line=j,
                load=load,
                render=dur,
                audio=len(samples) / sr,
                peak_mib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
            )
            if name.startswith("qwen"):
                import torch

                row["cuda_allocated_mib"] = torch.cuda.max_memory_allocated() / 2**20
            print(json.dumps(row), file=log, flush=True)
            if 1 <= i <= len(lines):
                sf.write(directory / f"{name}-{j}.wav", samples, sr)
            if i <= 1:
                print(row, flush=True)


if __name__ == "__main__":
    args = options(benchmark=True)
    args.out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.out) as temp:
        staged = Path(temp)
        benchmark(args.engine, args.cycles, staged)
        for clip in staged.glob("*.wav"):
            clip.replace(args.out / clip.name)
        log = staged / f"{args.engine}.jsonl"
        log.replace(args.out / log.name)
