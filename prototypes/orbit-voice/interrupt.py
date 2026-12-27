"""Offline VAD and cancellation experiments. No audio devices."""

from voices import lab, out, np, json, clock
from recognize import read
import onnxruntime as ort
from dataclasses import dataclass, field


@dataclass
class Session:
    epoch: int = 0
    pending: str | None = None
    live: bool = True
    queue: list = field(default_factory=list)
    seen: set = field(default_factory=set)
    stops: list = field(default_factory=list)

    def begin(self, turn):
        if not self.live or self.pending is not None:
            return None
        self.pending = (self.epoch, turn)
        return self.pending

    def accepted(self, t):
        if not self.live or t[0] != self.epoch:
            self.stops.append(t)

    def audio(self, t, offset, data):
        if self.live and t == self.pending and t[0] == self.epoch and (t, offset) not in self.seen:
            self.seen.add((t, offset))
            self.queue.append(data)

    def interrupt(self):
        self.epoch += 1
        self.queue.clear()
        self.seen.clear()
        if self.pending:
            self.stops.append(self.pending)

    def settled(self, t):
        if t == self.pending:
            self.pending = None

    def end(self):
        self.live = False
        self.interrupt()


def probabilities(m, x):
    state = np.zeros((2, 1, 128), "float32")
    ctx = np.zeros(64, "float32")
    for i in range(0, len(x) - 511, 512):
        frame = x[i : i + 512]
        y, state = m.run(
            None,
            dict(
                input=np.concatenate([ctx, frame])[None, :],
                state=state,
                sr=np.array(16000, dtype=np.int64),
            ),
        )
        ctx = frame[-64:]
        yield float(y.item())


def spans(probs, hold):
    start = None
    voiced = 0
    quiet = 0
    for i, p in enumerate(probs, 1):
        voiced = voiced + 1 if p > 0.5 else 0
        quiet = quiet + 1 if p < 0.35 else 0
        if start is None and voiced >= 2:
            start = i * 32
        if start is not None and quiet >= hold:
            yield start, i * 32
            start = None


def run():
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    m = ort.InferenceSession(str(lab / "models/vad.onnx"), opts, providers=["CPUExecutionProvider"])
    rng = np.random.default_rng(75)
    with (out / "vad.jsonl").open("w") as log:
        for i in range(20):
            x = read(lab / f"question{i % 4}.wav")
            idx = np.flatnonzero(abs(x) > 0.015)
            x = x[idx[0] : idx[-1] + 1]
            pad = 8000 + int(rng.integers(512))
            duration = (pad + len(x)) / 16
            user = np.pad(x, (pad, 24000))
            echo = np.resize(read(out / "kokoro-3.wav"), len(user)) * 0.18
            for kind, data in [
                ("clean", user),
                ("echo_only", echo),
                ("silence", user * 0),
                ("noise", rng.normal(0, 0.02, len(user)).astype("float32")),
                ("overlap", user + echo),
                ("pause", np.r_[user[:-24000], np.zeros(7200, "float32"), user[pad:]]),
            ]:
                start = clock()
                probs = list(probabilities(m, data))
                work = (clock() - start) * 1000
                for hold in (8, 18):
                    regions = list(spans(probs, hold))
                    print(
                        json.dumps(
                            dict(
                                i=i,
                                kind=kind,
                                hold_ms=hold * 32,
                                regions=len(regions),
                                onset_ms=regions[0][0] - pad / 16
                                if regions and kind in ("clean", "overlap")
                                else None,
                                endpoint_ms=regions[-1][1] - duration
                                if regions and kind == "clean"
                                else None,
                                compute_ms=work,
                            )
                        ),
                        file=log,
                    )
    for i in range(1000):
        s = Session()
        a = s.begin("a")
        s.audio(a, 0, b"chunk")
        s.audio(a, 0, b"duplicate")
        assert s.queue == [b"chunk"]
        s.interrupt()
        assert not s.queue and s.begin("b") is None
        s.settled(a)
        b = s.begin("b")
        s.settled(a)
        s.audio(a, 1, b"late")
        s.audio(b, 0, b"current")
        assert s.queue == [b"current"]
        s.end()
        s.accepted(b)
        s.audio(b, 1, b"late")
        assert not s.queue and s.stops[-1] == b and not s.begin("c")
    print("1000 deterministic lifecycle replays passed")


if __name__ == "__main__":
    run()
