"""Fixture-only checks for the replay CLI. Requires NumPy, SoundFile and FFmpeg."""
import contextlib, io, json, runpy, sys, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import recognize, replay

HERE = Path(__file__).resolve().parent


class Replay(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.lab = Path(temp.name)
        self.full = self.lab / "archive"
        self.full.mkdir()
        paths = patch.multiple(replay, lab=self.lab, out=self.full)
        paths.start()
        self.addCleanup(paths.stop)
        self.audio = np.full(1600, 0.2, dtype=np.float32)

    def cli(self, script, *args):
        with patch.object(sys, "argv", [script, *args]), contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            runpy.run_path(str(HERE / script), run_name="__main__")

    def test_validation_and_failed_render_preserve_log(self):
        log = self.full / "kokoro.jsonl"
        log.write_text("original")
        model = SimpleNamespace()
        with patch.dict(sys.modules, kokoro_onnx=model):
            for value in ("0", "-1", "bogus"):
                with self.assertRaises(SystemExit) as failure:
                    self.cli("voices.py", "kokoro", value)
                self.assertEqual(failure.exception.code, 2)
                self.assertEqual(log.read_text(), "original")
            def fail(*args, **kwargs):
                raise RuntimeError("broken render")
            model.Kokoro = lambda *a: SimpleNamespace(create=fail)
            with self.assertRaisesRegex(RuntimeError, "broken render"):
                self.cli("voices.py", "kokoro")
            self.assertEqual(log.read_text(), "original")

    def test_gpu_defaults(self):
        torch = SimpleNamespace(manual_seed=lambda _: None, bfloat16=None,
                                cuda=SimpleNamespace(max_memory_allocated=lambda: 0))
        model = SimpleNamespace(generate_custom_voice=lambda **kwargs: ([self.audio], 16000))
        qwen = SimpleNamespace(Qwen3TTSModel=SimpleNamespace(from_pretrained=lambda *a, **kw: model))
        with patch.dict(sys.modules, torch=torch, qwen_tts=qwen):
            self.cli("voices.py", "qwen3-tts-0.6b")
        self.assertEqual(len((self.full / "qwen3-tts-0.6b.jsonl").read_text().splitlines()), 6)

    def test_cpu_only(self):
        def speak(text, wav):
            wav.setparams((1, 2, 16000, 0, "NONE", ""))
            wav.writeframes((self.audio * 32000).astype("<i2").tobytes())

        def worker(cmd, **kwargs):
            profile, count = cmd[-3:-1]
            self.assertIn(profile, ("compact", "medium"))
            turn = dict(heard="fixture", reply="Pepper", onset=1, stall=0, rss=10)
            return json.dumps(dict(profile=profile, turns=[turn] * int(count), load=1, server_rss=10))

        kokoro = SimpleNamespace(Kokoro=lambda *a: SimpleNamespace(create=lambda *a, **kw: (self.audio, 16000)))
        piper = SimpleNamespace(PiperVoice=SimpleNamespace(load=lambda _: SimpleNamespace(synthesize_wav=speak)))
        with patch.dict(sys.modules, kokoro_onnx=kokoro, piper_tts=piper):
            for voice in ("kokoro", "piper"):
                self.cli("voices.py", "--cpu-only", voice)
        with patch.object(recognize, "recognizer", return_value=lambda x: "fixture"):
            self.cli("listen.py", "--cpu-only")
        with patch("subprocess.check_output", side_effect=worker):
            self.cli("resident.py", "--cpu-only")
        with self.assertRaises(SystemExit) as done:
            self.cli("verify.py", "--cpu-only")
        self.assertEqual(done.exception.code, 0)
        self.assertEqual(list(self.full.iterdir()), [])
        out = self.lab / "cpu-replay/results"
        self.assertEqual({p.stem: len(p.read_text().splitlines()) for p in out.glob("*.jsonl")},
                         dict(kokoro=21, piper=21, audit=10, resident=22))
        log = out / "resident.jsonl"
        log.write_text(log.read_text().replace("compact", "rtx"))
        with self.assertRaises(AssertionError):
            self.cli("verify.py", "--cpu-only")
