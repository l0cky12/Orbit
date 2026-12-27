"""Replay local speech into the fixture recorder. Read only the private sink log."""

import os, time, subprocess, sys, json
from pathlib import Path

home = Path.home()
lab = Path(os.environ["LAB"])


def play(i):
    path = home / "voice.pcm"
    subprocess.run(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-i",
            str(lab / f"question{i}.wav"),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "s16le",
            str(path),
        ],
        check=True,
    )
    path.rename(home / "next.pcm")


def listen(stream):
    first = last = None
    deadline = time.time() + 45
    while time.time() < deadline:
        line = stream.readline()
        if not line:
            time.sleep(0.02)
            continue
        t, offset, peak = line.split()
        if int(peak) > 500:
            last = float(t)
            if first is None:
                first = last
        if last and float(t) - last > 2:
            return first, last
    raise TimeoutError("No complete audio output")


if __name__ == "__main__":
    with (home / "times").open() as stream:
        for i in map(int, sys.argv[1:]):
            stream.seek(0, 2)
            play(i)
            first, last = listen(stream)
            start, end = (home / "input.log").read_text().splitlines()[-2:]
            completed = float(end.split()[1])
            print(
                json.dumps(
                    dict(
                        question=i,
                        start=float(start.split()[1]),
                        end=completed,
                        first=first,
                        last=last,
                        wait=first - completed,
                    )
                ),
                flush=True,
            )
            subprocess.run(["import", "-window", "root", str(home / f"check{i}.png")], check=True)
