"""What each scenario needs: the caller's voice, the speaker's sound, clicks, and the log of the stand-in model."""
import array, json, os, subprocess, time
from pathlib import Path

home, lab = Path.home(), Path(os.environ["LAB"])
CALL, START, END = (1142, 781), (732, 494), (936, 30)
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


def queue(name, sound, limit=10):
    """Return the recorder timestamp for the first sample or fail if capture stopped."""
    before = len(starts())
    deadline = time.monotonic() + limit
    (home / "queued").write_bytes(sound)
    (home / "queued").rename(home / "next.pcm")
    while time.monotonic() < deadline:
        times = starts()
        if len(times) > before:
            return times[before]
        time.sleep(0.005)
    raise TimeoutError(f"Recorder did not consume {name} within {limit}s in {home}")


def say(name):
    """Return the timestamp of the last voiced sample."""
    sound = pcm(name)
    return queue(name, sound) + voiced_until(sound)


class Speaker:
    def __init__(self):
        self.stream = (home / "times").open()
        self.skip()

    def skip(self):
        self.stream.seek(0, 2)

    def blocks(self, limit):
        """(time, loud) for each 10 ms block."""
        until, rest = time.monotonic() + limit, ""
        while time.monotonic() < until:
            line = self.stream.readline()
            if not line.endswith("\n"):
                rest += line
                time.sleep(0.003)
                continue
            at, _, peak = (rest + line).split()
            rest = ""
            yield float(at), int(peak) > LOUD

    def interrupt(self, sound):
        onset = next((i / 32000 for i in range(0, len(sound) - 319, 320)
                      if max(map(abs, array.array("h", sound[i : i + 320]))) > LOUD), None)
        if onset is None:
            raise ValueError("stop recording has no speech")
        first = None
        for at, loud in self.blocks(20):
            if loud:
                if first is None:
                    first = at
                if at - first >= 0.6 and time.time() - at < 0.05:
                    last = at
                    break
        else:
            raise TimeoutError(f"No active playback to interrupt in {home}")

        began = queue("stop", sound) + onset
        # The stop clip starts with silence. Check that the answer was still
        # audible at speech onset, then require 300 ms of quiet monitor data.
        quiet = 0
        for at, loud in self.blocks(3):
            if at < began:
                if loud:
                    last = at
                continue
            if last < began - 0.05:
                raise RuntimeError(f"Playback ended before interruption in {home}")
            if loud:
                last, quiet = at, 0
            else:
                quiet += 1
                if quiet >= 30:
                    return max(0, last - began)
        raise TimeoutError(f"No sustained silence after interruption in {home}")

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


def until(what, check, limit=90):
    """A busy computer needs longer, so nothing here counts on a fixed wait."""
    end = time.time() + limit
    while time.time() < end:
        if check():
            return
        time.sleep(0.25)
    shot("gave-up")
    raise TimeoutError(what)


def pixel(point):
    x, y = point
    out = subprocess.run(["import", "-window", "root", "-crop", f"1x1+{x}+{y}", "-depth", "8", "rgb:-"], check=True, capture_output=True).stdout
    return tuple(out[:3])


def is_blue(point):
    red, _, blue = pixel(point)
    return blue > 120 and blue > red + 60


BUTTON = (1131, 781)  # Beside the icon of the call button, which is blue before a call.
END_FILL = (926, 30)  # Beside the icon of the red end button in the island.


def begin(ready=3, *, recordings):
    missing = sorted({f"{name}.wav" for name in recordings if not (lab / "said" / f"{name}.wav").is_file()})
    if missing:
        raise FileNotFoundError(f"Run said.py first. Missing from {lab / 'said'}: {', '.join(missing)}")
    until("the chat to open", lambda: is_blue(BUTTON))
    time.sleep(1)
    click(CALL)
    if not os.environ.get("OFFLINE_MODEL"):
        until("the question before the call", lambda: min(pixel((660, 494))) > 200)
        click(START)
    until("the call to start", lambda: pixel(END_FILL)[0] > 150)
    time.sleep(ready)
    shot("call")
