"""Recompute summaries from file fixtures without speech models."""
import contextlib, io, json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch

import bench


class Summaries(unittest.TestCase):
    def test_same_trial_different_runs(self):
        identity = dict(name="fixture", trial=0)
        trial = [dict(**identity, kind="load", threads=2, sherpa="test", load_s=1, sample_rate=24000, rss_loaded_mb=1)]
        for cycle in range(2):
            for line in range(5):
                trial.append(dict(**identity, kind="synth", cycle=cycle, line=line,
                                  onset_s=1, cpu_rtf=1, rtf=1, lead_s=0, audio_s=1))
        trial.append(dict(**identity, kind="end"))
        rows = []
        cases = [(2, "one", 1), (4, "two", 3), (2, "three", 5)]
        for threads, run, seconds in cases:
            for row in trial:
                rows.append(dict(row, threads=threads, run_id=run, gen_s=seconds, hwm_mb=100 * seconds))
        with tempfile.TemporaryDirectory() as tmp, patch.object(bench, "RESULTS", Path(tmp)):
            (bench.RESULTS / "raw.jsonl").write_text("\n".join(map(json.dumps, rows)))
            with contextlib.redirect_stdout(io.StringIO()):
                bench.summary()
            output = json.loads((bench.RESULTS / "summary.json").read_text())
        self.assertEqual(len(output), len(cases))
        for threads, run, seconds in cases:
            group = output[f"{trial[0]['name']} t{threads} run {run}"]
            self.assertEqual(group["warm_gen_s"], [seconds, seconds])
            self.assertEqual(group["peak_rss_mb"], [100 * seconds, 100 * seconds])
        with self.assertRaisesRegex(ValueError, "Ambiguous historical"):
            bench.trial_groups(trial + [dict(trial[0], threads=4)])
        with self.assertRaisesRegex(ValueError, "Missing matching"):
            bench.trial_groups([rows[0], dict(rows[1], threads=4)])
