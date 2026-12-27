"""Synthetic double-talk. Frames are processed as fast as possible, times are audio offsets."""

from interrupt import probabilities, Session, ort, np, read, lab, out, json
import subprocess

opts = ort.SessionOptions()
opts.intra_op_num_threads = 1
m = ort.InferenceSession(str(lab / "models/vad.onnx"), opts, providers=["CPUExecutionProvider"])


def first_interrupt(x):
    prev = False
    session = Session()
    ticket = session.begin("1")
    session.audio(ticket, 0, b"audio")
    for i, p in enumerate(probabilities(m, x), 1):
        if prev and p > 0.5:
            session.interrupt()
            session.audio(ticket, 1, b"too late")
            assert not session.queue
            return i * 32
        prev = p > 0.5
    return None


def cancel(render, mic):
    both = np.stack((render.reshape(-1, 160), mic.reshape(-1, 160)), axis=1)
    data = np.clip(both * 32767, -32768, 32767).astype("<i2").tobytes()
    y = subprocess.check_output([str(lab / "echo")], input=data)
    return np.frombuffer(y, dtype="<i2").astype("float32") / 32768


with (out / "echo.jsonl").open("w") as log:
    for i in range(20):
        ref = np.resize(read(out / f"kokoro-{i % 5}.wav"), 16000 * 8)
        near = read(lab / f"question{i % 4}.wav")
        near = near[np.flatnonzero(abs(near) > 0.015)[0] :]
        offset = 48000 + i * 83
        room = np.pad(ref, (960, 0))[: len(ref)] * 0.32 + np.pad(ref, (1420, 0))[: len(ref)] * 0.08
        for user in (False, True):
            mic = room.copy()
            if user:
                mic[offset : offset + len(near)] += near * 0.4
            for aec, x in [(False, mic), (True, cancel(ref, mic))]:
                # Evaluate both cold startup and after two seconds of adaptation.
                for skip in [0, 32000]:
                    onset = first_interrupt(x[skip:])
                    delta = None if onset is None else onset - (offset - skip) / 16
                    print(
                        json.dumps(
                            dict(i=i, near=user, aec=aec, skip=skip // 16, onset=onset, delta_ms=delta)
                        ),
                        file=log,
                    )
