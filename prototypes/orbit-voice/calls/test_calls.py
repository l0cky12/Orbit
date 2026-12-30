"""Run with python3 -m unittest discover -s calls. Requires FFmpeg, no devices or models."""
import json, os, runpy, shutil, subprocess, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch

with patch.dict(os.environ, LAB="unused"):
    import call
from phrases import TURNS, turn_names

HERE = Path(__file__).resolve().parent
LOUD = b"\x00\x10" * 160


class Replay(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        paths = patch.multiple(call, lab=self.root, home=self.root)
        paths.start()
        self.addCleanup(paths.stop)
        (self.root / "times").touch()
        self.speaker = call.Speaker()
        self.addCleanup(self.speaker.stream.close)

    def test_generate_and_play(self):
        with self.assertRaisesRegex(FileNotFoundError, "dry.wav.*name.wav.*pack.wav.*rain.wav"):
            call.begin(recordings=TURNS)
        worker = self.root / "worker"
        worker.write_text("""#!/usr/bin/env python3
import struct, sys
out = sys.stdout.buffer
out.write(b'\\1')
out.flush()
while header := sys.stdin.buffer.read(12):
    sys.stdin.buffer.read(struct.unpack('<Iif', header)[0])
    out.write(struct.pack('<I', 4410) + struct.pack('<h', 1600) * 2205)
    out.flush()
""")
        worker.chmod(0o700)
        subprocess.run([sys.executable, HERE / "said.py", worker, "fixture"], check=True,
                       env={**os.environ, "LAB": str(self.root)})
        with patch.multiple(call, until=lambda *args: None, click=lambda *args: None,
                            shot=lambda *args: None, queue=lambda *args: 5), \
                patch.object(call, "Speaker") as speaker, patch.object(call.time, "sleep"), \
                patch.dict(os.environ, OFFLINE_MODEL="stub"), patch.object(sys, "argv", ["turns.py", "5"]):
            speaker.return_value.reply.return_value = (6, 7)
            runpy.run_path(str(HERE / "turns.py"))
            call.begin(recordings=["phrase", "code", "thursday", "friday", "cake", "pack", "stop"])
            self.assertGreater(call.voiced_until(call.pcm("stop")), 0)
        rows = [json.loads(line) for line in (self.root / "turns.jsonl").read_text().splitlines()]
        self.assertEqual([row["said"] for row in rows], ["hear", "pack", "name", "rain", "dry"])

    def test_recorder_stopped(self):
        with patch.object(call, "pcm", return_value=LOUD), patch.object(call.time, "time", return_value=10), \
                patch.object(call.Speaker, "blocks", return_value=[(9, True), (10, True)]):
            for name in ("pack", "stop"):
                with patch.object(call.time, "monotonic", side_effect=[0, 11]), \
                        self.assertRaisesRegex(TimeoutError, f"{name}.*{self.root}"):
                    if name == "pack":
                        call.say(name)
                    else:
                        self.speaker.interrupt(LOUD)

    def test_interruption(self):
        def measure(before, after):
            with patch.object(call.Speaker, "blocks", side_effect=[before, after]), \
                    patch.object(call, "queue", return_value=10), patch.object(call.time, "time", return_value=10):
                return self.speaker.interrupt(bytes(3200) + LOUD)

        playing = [(9, True), (10, True)]
        with self.assertRaisesRegex(TimeoutError, "active playback"):
            measure([(10, False)], [])
        with self.assertRaisesRegex(RuntimeError, "ended before"):
            measure(playing, [(10.1, False)])
        with self.assertRaisesRegex(TimeoutError, "sustained silence"):
            measure(playing, [(10 + i / 100, True) for i in range(300)])
        # Brief gap before more audio, which continues beyond the old 900 ms cutoff.
        after = [(10 + i / 100, i <= 120 and not 15 <= i <= 32) for i in range(160)]
        self.assertAlmostEqual(measure(playing, after), 1.1)

    def test_compare_rejects_failure_partial_and_reordered_blocks(self):
        for file in ("compare", "summary.py", "phrases.py"):
            shutil.copy(HERE / file, self.root)
        run = self.root / "run"
        run.write_text("""#!/bin/bash
dir=$LAB/runs/$1
mkdir -p "$dir"
echo "$dir" >"$dir.latest"
cp "$LAB/complete" "$dir/turns.jsonl"
if [[ $1 == after-test-1 ]]; then
  cp "$LAB/second" "$dir/turns.jsonl"
  echo diagnostic >&2
  exit "$STATUS"
fi
""")
        run.chmod(0o700)
        rows = [json.dumps(dict(turn=i, said=name, wait=1)) for i, name in enumerate(turn_names(11))]
        (self.root / "complete").write_text("\n".join(rows))
        for data, status, message in [(rows[:3], 7, "failed"), (rows[:3], 0, "found 3"),
                                      (rows[::-1], 0, "expected turn"), (rows, 0, "")]:
            (self.root / "second").write_text("\n".join(data))
            result = subprocess.run([self.root / "compare", "test", "pack", "11", "1"], text=True,
                                    capture_output=True, env={**os.environ, "LAB": str(self.root), "STATUS": str(status)})
            if message:
                self.assertEqual(result.returncode, status or 1)
                self.assertIn("after-test-1", result.stderr)
                self.assertIn(message, result.stderr)
                self.assertNotIn("median", result.stdout)
            else:
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.count("then 10 turns"), 2)
        self.assertTrue(any("diagnostic" in p.read_text() for p in (self.root / "runs").glob("*.log")))
