"""Makes the caller's recordings with the app's own offline voice worker: said.py <app binary> <voice pack folder>."""
import os, struct, subprocess, sys, wave
from pathlib import Path
from phrases import TURNS

out = Path(os.environ.get("LAB", Path.home() / ".cache/orbit-call-lab")) / "said"
out.mkdir(parents=True, exist_ok=True)
RATE = 22050
worker = subprocess.Popen([sys.argv[1], "--kokoro-worker", sys.argv[2], "piper"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
assert worker.stdout.read(1) == b"\1"


def speak(text):
    data = text.encode()
    worker.stdin.write(struct.pack("<Iif", len(data), 0, 1.0) + data)
    worker.stdin.flush()
    return worker.stdout.read(struct.unpack("<I", worker.stdout.read(4))[0])


def trimmed(pcm):
    samples = struct.unpack(f"<{len(pcm) // 2}h", pcm)
    loud = [at for at, sample in enumerate(samples) if abs(sample) > 300]
    return pcm[loud[0] * 2 : loud[-1] * 2 + 2]


def save(name, pcm):
    with wave.open(str(out / f"{name}.wav"), "wb") as file:
        file.setparams((1, 2, RATE, 0, "NONE", ""))
        file.writeframes(pcm)


quiet = lambda ms: bytes(2 * (RATE * ms // 1000))
WHOLE = {
    **TURNS, "stop": "Wait, stop there please.", "sister": "My sister's name is Marisol.", "code": "The gate code is forty seven nineteen.",
    "thursday": "Let's hold the party on Thursday.", "friday": "Actually, make that Friday instead.", "cake": "We still have to order the cake.", "phrase": "The secret phrase is purple walrus lantern.",
}
HALVES = [("I want to book a table", "for Friday night."), ("Send a note to my sister", "about the birthday party."), ("Can you check", "what time the store opens?"), ("My favorite color is", "probably dark green."),
          ("We should leave early", "because of the traffic."), ("Add milk, eggs", "and some fresh bread."), ("The meeting moved", "to the second floor."), ("I was thinking", "we could go hiking.")]
for name, text in WHOLE.items():
    save(name, quiet(100) + trimmed(speak(text)) + quiet(100))
for at, (first, rest) in enumerate(HALVES):
    one, two = trimmed(speak(first)), trimmed(speak(rest))
    for gap in (200, 300, 400, 500, 700):
        save(f"pause{gap}-{at}", quiet(100) + one + quiet(gap) + two + quiet(100))
worker.stdin.close()
