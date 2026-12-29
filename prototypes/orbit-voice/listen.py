"""Build level-matched anonymous reels and check the text with an independent decoder."""

from voices import lines, np, sf, json
from replay import VOICES, options
from recognize import recognizer, read
import subprocess


def normalize(path):
    # Resample with the same filter for all selected models.
    cmd = [
        "ffmpeg",
        "-loglevel",
        "error",
        "-i",
        str(path),
        "-f",
        "f32le",
        "-ar",
        "24000",
        "-ac",
        "1",
        "pipe:1",
    ]
    x = np.frombuffer(subprocess.check_output(cmd), dtype="<f4")
    assert np.isfinite(x).all()
    return x / np.sqrt(np.mean(x * x))


if __name__ == "__main__":
    args = options()
    out, voices = args.out, args.voices
    for voice in voices:
        for j in range(len(lines)):
            clip = out / f"{voice}-{j}.wav"
            if not clip.is_file():
                raise FileNotFoundError(clip)
    display = out.parent / "listen"
    display.mkdir(exist_ok=True)
    reels = [[] for _ in voices]
    transcribe = recognizer("parakeet", 4)
    with (out / "audit.jsonl").open("w") as log:
        for j, line in enumerate(lines):
            files = [out / f"{v}-{j}.wav" for v in voices]
            audio = [normalize(path) for path in files]
            scale = min(0.065, 0.95 / max(np.abs(x).max() for x in audio))
            for k, x in enumerate(audio):
                reels[k].extend([x * scale, np.zeros(14400, "float32")])
                print(
                    json.dumps(
                        dict(engine=voices[k], line=j, expected=line, heard=transcribe(read(files[k])))
                    ),
                    file=log,
                    flush=True,
                )
    for letter, parts in zip("ABC", reels):
        sf.write(display / f"{letter}.wav", np.concatenate(parts[:-1]), 24000)
    (display / "key.txt").write_text(
        "".join(f"{letter}   {VOICES[voice]}\n" for letter, voice in zip("ABC", voices))
    )
