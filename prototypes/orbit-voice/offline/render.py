"""Render the same English script through Skydocked's real worker. See README for usage."""

import argparse
import array
import json
import random
import struct
import subprocess
import sys
import time
from pathlib import Path

LINES = [
    "Sure. What do you have in mind?",
    "Oh, that's a relief! I was starting to worry we'd missed the train.",
    "Maya's train leaves at 8:15 on Friday, March 12. Should I set an alarm?",
    "The API key stays on your computer. You can change it in Settings.",
    "Give me a second. I think I know what happened. The microphone picked up my voice and sent it right back to me.",
    "Why did the bicycle fall over? It was two tired.",
    "Sorry, I got that wrong. Let's go back a step.",
    "Dr. Green lives in St. Louis. His GPU has 8 GB of memory.",
]
VOICES = [3, 2, 16, 21, 26]
PACKS = {
    "piper": ("piper", [0], 22050),
    "kokoro": ("kokoro", VOICES, 24000),
    "kitten": ("kitten-nano", [0, 2, 3, 4, 5, 7], 24000),
}


def samples(proc, speaker, text):
    data = text.encode()
    proc.stdin.write(struct.pack("<Iif", len(data), speaker, 1.0) + data)
    proc.stdin.flush()
    size, = struct.unpack("<I", proc.stdout.read(4))
    audio = proc.stdout.read(size)
    if not audio or len(audio) != size or not any(audio):
        raise RuntimeError(f"No audio for {speaker}: {text}")
    return audio


def clip(args, name, worker, pack, speaker, rate):
    parts = []
    for index, line in enumerate(LINES):
        started = time.monotonic()
        pcm = samples(worker, speaker, line)
        elapsed = time.monotonic() - started
        rss = next(s for s in Path(f"/proc/{worker.pid}/status").read_text().splitlines() if s.startswith("VmRSS:"))
        row = dict(clip=name, line=index, pack=pack, speaker=speaker, wall=round(elapsed, 4),
                   audio=round(len(pcm) / (2 * rate), 4), rss_kib=int(rss.split()[1]))
        if args.recognizer:
            stream = args.recognizer.create_stream()
            signal = array.array("h", pcm)
            if sys.byteorder != "little":
                signal.byteswap()
            stream.accept_waveform(rate, [n / 32768 for n in signal])
            args.recognizer.decode_stream(stream)
            row["transcript"] = stream.result.text
        print(json.dumps(row), flush=True)
        parts.append(pcm)
    subprocess.run([
        "ffmpeg", "-loglevel", "error", "-y", "-f", "s16le", "-ar", str(rate), "-ac", "1",
        "-i", "pipe:0", "-af", "loudnorm=I=-20:TP=-2:LRA=11", "-c:a", "libopus",
        "-b:a", "48k", str(args.output / (name + ".ogg")),
    ], input=bytes(rate).join(parts), check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("orbit", type=Path)
    parser.add_argument("data", type=Path, help="Skydocked data directory with installed packs")
    parser.add_argument("output", type=Path)
    parser.add_argument("--moonshine", type=Path, help="Optional Moonshine Tiny directory for ASR checks")
    parser.add_argument("--pack", choices=PACKS, help="Only render this installed pack")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    args.recognizer = None
    if args.moonshine:
        import sherpa_onnx as so
        args.recognizer = so.OfflineRecognizer.from_moonshine_v2(
            encoder=str(args.moonshine / "encoder_model.ort"),
            decoder=str(args.moonshine / "decoder_model_merged.ort"),
            tokens=str(args.moonshine / "tokens.txt"), num_threads=1)
    names = list("ABCDEFGHIJKL")
    random.Random(211).shuffle(names)
    for pack, (folder, speakers, rate) in PACKS.items():
        clips = [(speaker, names.pop()) for speaker in speakers]
        if args.pack and args.pack != pack:
            continue
        with subprocess.Popen([args.orbit, "--kokoro-worker", args.data / folder, pack],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as worker:
            if worker.stdout.read(1) != bytes([1]):
                raise RuntimeError(f"Could not start {pack}")
            for speaker, name in clips:
                clip(args, name, worker, pack, speaker, rate)
            worker.stdin.close()
            if worker.wait(timeout=30):
                raise RuntimeError(f"{pack} worker exit {worker.returncode}")


if __name__ == "__main__":
    main()
