"""What each scenario needs: the caller's voice, the speaker's sound, clicks, and the log of the stand-in model."""
import array, json, os, subprocess, time
from pathlib import Path

home, lab = Path.home(), Path(os.environ["LAB"])
CALL, START = (1142, 781), (732, 494)
LOUD = 500


def click(point):
    subprocess.run(["xdotool", "mousemove", *map(str, point), "click", "1"], check=True)


def shot(name):
    subprocess.run(["import", "-window", "root", str(home / f"{name}.png")], check=True)


def pcm(name):
    return subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(lab / "said" / f"{name}.wav"), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], check=True, capture_output=True).stdout


def voiced_until(sound):
    """Seconds until the last 10 ms that is above the noise."""
    last = 0
    for at in range(0, len(sound) - 320, 320):
        if max(map(abs, array.array("h", sound[at : at + 320]))) > LOUD:
            last = at + 320
    return last / 32000


def starts():
    log = home / "input.log"
    return [float(line) for line in log.read_text().split()] if log.exists() else []


def say(name):
    """Queues a recording. Returns when its last voiced sample reached the app."""
    sound, before = pcm(name), len(starts())
    (home / "queued").write_bytes(sound)
    (home / "queued").rename(home / "next.pcm")
    while len(starts()) == before:
        time.sleep(0.005)
    return starts()[before] + voiced_until(sound)


class Speaker:
    def __init__(self):
        self.stream = (home / "times").open()
        self.skip()

    def skip(self):
        self.stream.seek(0, 2)

    def blocks(self, limit):
        """(time, loud) for each 10 ms block."""
        until, rest = time.time() + limit, ""
        while time.time() < until:
            line = self.stream.readline()
            if not line.endswith("\n"):
                rest += line
                time.sleep(0.003)
                continue
            at, _, peak = (rest + line).split()
            rest = ""
            yield float(at), int(peak) > LOUD

    def reply(self, limit=40, quiet=1.0):
        first = last = None
        for at, loud in self.blocks(limit):
            if loud:
                first, last = first or at, at
            elif last and at - last > quiet:
                return first, last
        shot("no-reply")
        raise TimeoutError("no complete reply was played")


def model(since):
    log = home / "model.jsonl"
    entries = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
    return [entry for entry in entries if entry["at"] >= since]


def begin(ready=3):
    time.sleep(7)
    click(CALL)
    time.sleep(1)
    click(START)
    time.sleep(ready)
    shot("call")
