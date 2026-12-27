"""Play an interruption 650 ms into ten consecutive replies on the private sink."""

from measure import home, play, time, json, subprocess


def audible(stream):
    deadline = time.time() + 35
    while time.time() < deadline:
        line = stream.readline()
        if line and int(line.split()[2]) > 500:
            return float(line.split()[0])
        if not line:
            time.sleep(0.01)
    raise TimeoutError("No new speech")


with (home / "times").open() as stream:
    stream.seek(0, 2)
    play(0)
    for i in range(10):
        onset = audible(stream)
        time.sleep(0.65)
        play(1)
        time.sleep(0.5)
        if i == 0:
            subprocess.run(["import", "-window", "root", str(home / "overlap.png")], check=True)
        time.sleep(1)
        start, end = (home / "input.log").read_text().splitlines()[-2:]
        assert start.startswith("start") and end.startswith("end")
        t = float(start.split()[1])
        peaks = [float(s.split()[0]) for s in stream.readlines() if int(s.split()[2]) > 500]
        assert peaks and onset < t and max(peaks) < t + 1
        print(
            json.dumps(dict(trial=i, first=onset, input=t, last=max(peaks), ms=1000 * (max(peaks) - t))),
            flush=True,
        )
    audible(stream)
    subprocess.run(["import", "-window", "root", str(home / "continued.png")], check=True)
