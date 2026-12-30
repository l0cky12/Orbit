"""Shared voice synthesis, listening and resident replay selection."""
import argparse, os
from pathlib import Path

cache = Path.home() / ".cache"
lab = Path(os.environ.get("ORBIT_LAB", cache / "orbit-call-lab"))
out = Path(__file__).resolve().parent / "results"
VOICES = {
    "qwen3-tts-0.6b": "Qwen3-TTS 0.6B Ryan",
    "piper": "Piper LibriTTS-R Medium, default speaker",
    "kokoro": "Kokoro v1.0 Heart",
}
PROFILES = {
    "compact": ("moon", "0.6b", 2),
    "medium": ("parakeet", "1.7b", 4),
    "rtx": ("parakeet", "4b", 4),
}


def options(benchmark=False):
    parser = argparse.ArgumentParser()
    parser.add_argument("--cpu-only", action="store_true", help="use the separate CPU replay directory")
    if benchmark:
        parser.add_argument("engine", choices=VOICES)
        parser.add_argument("cycles", type=int, nargs="?")
    args = parser.parse_args()
    args.out = lab / "cpu-replay/results" if args.cpu_only else out
    args.voices = [v for v in VOICES if not args.cpu_only or not v.startswith("qwen")]
    args.profiles = [p for p in PROFILES if not args.cpu_only or p != "rtx"]
    if benchmark:
        if args.engine not in args.voices:
            parser.error(f"{args.engine} needs a GPU")
        if args.cycles is None:
            args.cycles = 1 if args.engine.startswith("qwen") else 4
        if args.cycles < 1:
            parser.error("cycles must be a positive integer")
    return args
