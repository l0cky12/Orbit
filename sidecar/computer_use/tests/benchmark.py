"""Compare capture strategies on a disposable idle X11 desktop for ten seconds."""
import base64
import time

from controller import picture
from test_x11_support import Server
from x11 import X11


def sample(surface, interval):
    times = []
    size = 0
    start = time.monotonic()
    for i in range(0, 10, interval):
        time.sleep(max(0, start + i - time.monotonic()))
        before = time.monotonic()
        image = picture(surface.capture())
        times.append(time.monotonic() - before)
        size += len(base64.b64decode(image["data"]))
    time.sleep(max(0, start + 10 - time.monotonic()))
    return len(times), size, round(sum(times) * 1000)


if __name__ == "__main__":
    with Server() as server, X11(None, display=server.display) as surface:
        surface.capture()
        print("Frames, JPEG bytes and total capture + encode milliseconds")
        print("Every two seconds", sample(surface, 2))
        print("Initial observation, no actions or further decisions", sample(surface, 10))
