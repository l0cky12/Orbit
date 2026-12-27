"""Export the four spoken replies from the private output monitor with short gaps."""

import json, sys, subprocess
from pathlib import Path

run = Path(sys.argv[1])
timing = [json.loads(row) for row in Path(sys.argv[2]).read_text().splitlines()]
frames = [
    (float(t), int(pos))
    for t, pos, peak in (line.split() for line in (run / "times").read_text().splitlines())
]


def offset(t):
    return min(frames, key=lambda pair: abs(t - pair[0]))[1]


with (run / "sink.raw").open("rb") as src:
    parts = []
    for row in timing:
        start = offset(row["first"] - 0.15)
        src.seek(start)
        parts.append(src.read(offset(row["last"] + 0.2) - start))
subprocess.run(
    [
        "ffmpeg",
        "-loglevel",
        "error",
        "-f",
        "s16le",
        "-ar",
        "24000",
        "-ac",
        "1",
        "-i",
        "pipe:0",
        "-c:a",
        "libopus",
        "-b:a",
        "48k",
        sys.argv[3],
    ],
    input=bytes(24000).join(parts),
    check=True,
)
