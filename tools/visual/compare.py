"""Compare current Skydocked screenshots with the approved baselines."""
import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "verification"
BASELINES = Path(os.environ.get("SKYDOCKED_BASELINES") or ROOT / "design" / "baselines")
CAPTURES = Path(os.environ.get("SKYDOCKED_CAPTURES") or OUT / "screenshots")
MISMATCH = 24
LIMIT = 0.05


def load(path):
    return np.asarray(Image.open(path).convert("RGB")).astype(np.float32)


def heatmap(diff):
    level = np.clip(diff / 120, 0, 1)[..., None]
    return np.concatenate([level * 255, np.clip(level - 0.45, 0, 1) * 380, np.clip(0.25 - level, 0, 1) * 160], axis=2)


def save(folder, name, image):
    target = OUT / folder
    target.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(image, 0, 255).astype(np.uint8)).save(target / name)


def compare(scene):
    name = scene["name"]
    ours_path = CAPTURES / f"{name}.png"
    baseline_path = BASELINES / f"{name}.png"
    if not ours_path.exists():
        raise SystemExit(f"{name}: missing capture {ours_path}")
    if not baseline_path.exists():
        raise SystemExit(f"{name}: missing baseline {baseline_path}")
    ours, baseline = load(ours_path), load(baseline_path)
    if ours.shape != baseline.shape:
        raise SystemExit(f"{name}: capture is {ours.shape}, baseline is {baseline.shape}")
    diff = np.abs(ours - baseline).max(axis=2)
    mismatch = round(100 * float((diff > MISMATCH).mean()), 2)
    mean = round(float(diff.mean()), 2)
    result = {
        "name": name,
        "title": scene["title"],
        "baseline": str(baseline_path.relative_to(ROOT) if baseline_path.is_relative_to(ROOT) else baseline_path),
        "mismatch": mismatch,
        "mean": mean,
        "ok": mismatch <= LIMIT,
    }
    gap = np.full((ours.shape[0], 12, 3), 90.0)
    save("screenshots", f"{name}.side-by-side.png", np.concatenate([baseline, gap, ours], axis=1))
    save("overlays", f"{name}.png", (ours + baseline) / 2)
    save("diffs", f"{name}.png", heatmap(diff))
    reports = OUT / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    (reports / f"{name}.json").write_text(json.dumps(result, indent=1))
    (reports / f"{name}.md").write_text(
        f"# {result['title']}\n\n"
        f"Baseline `{result['baseline']}`.\n"
        f"{result['mismatch']}% of the pixels differ by more than {MISMATCH} of 255. "
        f"The mean difference is {result['mean']}.\n"
    )
    return result


def main():
    scenes = json.loads((OUT / "reports" / "scenes.json").read_text())
    wanted = set(sys.argv[1:]) or {scene["name"] for scene in scenes}
    failed = False
    for scene in scenes:
        if scene["name"] not in wanted:
            continue
        result = compare(scene)
        status = "ok" if result["ok"] else "CHANGED"
        print(f"{result['name']}: {result['mismatch']}% mismatch, mean {result['mean']}  {status}")
        if not result["ok"]:
            failed = True
    if failed:
        raise SystemExit("At least one scene differs from the approved baseline.")


main()
