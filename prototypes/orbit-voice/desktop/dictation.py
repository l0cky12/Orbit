"""Feed synthetic PCM to a running instrumented desktop in a disposable X11 profile."""

import json
import os
from pathlib import Path
import subprocess
import sys
import time


def wait_for(check, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.01)
    raise TimeoutError(check)


def keys(*args):
    subprocess.run(["xdotool", *args], check=True)


profile = Path(os.environ["PROFILE"])
docs = profile / "data/io.github.l0cky12.Orbit/documents"
if (docs / "dictation-fixture.json").read_text() != "true" or not (profile / "dictation-fixture").is_file():
    raise RuntimeError("Use a disposable fixture profile with the synthetic recorder")
if Path(os.environ["XAUTHORITY"]).resolve() != (profile.parent / "run/auth").resolve():
    raise RuntimeError("Use the fixture's private X11 display")
result = docs / "dictation-result.json"
feed = profile / "next.pcm"
log = profile / "input.log"
wait_for(result.exists, 15)
keys("search", "--onlyvisible", "--name", "^Skydocked$", "windowfocus")
keys("mousemove", "610", "779", "click", "1")
for filename in sys.argv[1:]:
    pcm = Path(filename)
    result.unlink()
    log.unlink(missing_ok=True)
    keys("key", "ctrl+a", "BackSpace")
    keys("type", "--delay", "10", "Notes:")
    time.sleep(0.1)
    feed.write_bytes(pcm.read_bytes())
    keys("key", "ctrl+d")
    wait_for(lambda: result.exists() or (log.exists() and "end " in log.read_text()), 15 + pcm.stat().st_size / 32000)
    if not result.exists():
        keys("key", "ctrl+d")
    wait_for(result.exists, 90)
    row = json.loads(result.read_text())
    print(json.dumps(dict(arm=profile.parent.name, case=pcm.stem, **row)), flush=True)
    if row.get("error") or row.get("draft") != "Notes:" or not row.get("heard"):
        raise RuntimeError("Incomplete dictation or incorrect fixture draft")
