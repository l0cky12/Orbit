import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "verification"
REFERENCE = Path(os.environ.get("SKYDOCKED_REFERENCE") or Path.home() / "Projects/grok-bot-clone/reference/transfer/reference/media")
MISMATCH = 24
REACH = 14
EDGE_LIMIT = 4
MATCH = 0.55


def load(path):
    return np.asarray(Image.open(path).convert("RGB")).astype(np.float32)


def find_edge(image, edge):
    grey = image.mean(axis=2)
    strip = grey if edge["axis"] == "x" else grey.T
    strip = strip[slice(*edge["band"])]
    low, high = max(1, edge["at"] - REACH), min(strip.shape[1] - 1, edge["at"] + REACH + 1)
    step = np.abs(np.median(np.diff(strip, axis=1), axis=0))[low - 1 : high]
    return None if step.max() < 1.5 else int(low + step.argmax())


def gradient(grey):
    gy, gx = np.gradient(grey)
    return np.hypot(gx, gy)


def register(ours, reference, rect):
    x0, y0, x1, y1 = rect
    target = reference[y0:y1, x0:x1]
    target = target - target.mean()
    norm = np.sqrt((target**2).sum())
    padded = np.pad(ours, REACH)
    best = (-1.0, 0, 0)
    for dy in range(-REACH, REACH + 1):
        for dx in range(-REACH, REACH + 1):
            patch = padded[y0 + REACH + dy : y1 + REACH + dy, x0 + REACH + dx : x1 + REACH + dx]
            patch = patch - patch.mean()
            score = float((patch * target).sum() / (norm * np.sqrt((patch**2).sum()) + 1e-6))
            if score > best[0]:
                best = (score, dx, dy)
    return {"dx": best[1], "dy": best[2], "score": round(best[0], 3)}


def heatmap(diff, masked):
    level = np.clip(diff / 120, 0, 1)[..., None]
    image = np.concatenate([level * 255, np.clip(level - 0.45, 0, 1) * 380, np.clip(0.25 - level, 0, 1) * 160], axis=2)
    image[masked] = (38, 38, 52)
    return image


def save(folder, name, image):
    Image.fromarray(np.clip(image, 0, 255).astype(np.uint8)).save(OUT / folder / name)


def compare(scene):
    name, crop = scene["name"], scene["crop"]
    ours, reference = load(OUT / "screenshots" / f"{name}.ours.png"), load(REFERENCE / scene["reference"])
    if crop:
        ours = ours[crop:-crop, crop:-crop]
    if ours.shape != reference.shape:
        raise SystemExit(f"{name}: ours is {ours.shape}, reference is {reference.shape}")
    masked = np.zeros(ours.shape[:2], bool)
    for mask in scene["masks"]:
        x0, y0, x1, y1 = mask["rect"]
        masked[y0:y1, x0:x1] = True
    diff = np.abs(ours - reference).max(axis=2)
    seen = diff[~masked]

    edges = []
    for edge in scene.get("edges", []):
        a, b = find_edge(ours, edge), find_edge(reference, edge)
        edges.append({"name": edge["name"], "ours": a, "reference": b, "off": None if a is None or b is None else a - b})
    grey = [gradient(image.mean(axis=2)) for image in (ours, reference)]
    regions = {key: register(*grey, rect) for key, rect in scene.get("regions", {}).items()}

    result = {
        "name": name,
        "title": scene["title"],
        "reference": scene["reference"],
        "scored": round(100 * float((~masked).mean()), 1),
        "mismatch": round(100 * float((seen > MISMATCH).mean()), 2),
        "mean": round(float(seen.mean()), 2),
        "edges": edges,
        "regions": regions,
        "masks": scene["masks"],
    }
    gap = np.full((ours.shape[0], 12, 3), 90.0)
    save("screenshots", f"{name}.side-by-side.png", np.concatenate([reference, gap, ours], axis=1))
    save("overlays", f"{name}.png", (ours + reference) / 2)
    save("diffs", f"{name}.png", heatmap(diff, masked))
    (OUT / "reports" / f"{name}.json").write_text(json.dumps(result, indent=1))
    (OUT / "reports" / f"{name}.md").write_text(report(result))
    return result


def report(r):
    lines = [
        f"# {r['title']}", "",
        f"Reference `{r['reference']}`. {r['scored']}% of the pixels are scored.",
        f"{r['mismatch']}% of them differ by more than {MISMATCH} of 255. The mean difference is {r['mean']}.", "",
        "Offsets are ours minus the reference, in physical pixels.", "",
        "| Edge | Ours | Reference | Offset |", "| --- | --- | --- | --- |",
        *(f"| {e['name']} | {e['ours']} | {e['reference']} | {e['off']} |" for e in r["edges"]), "",
        "| Region | dx | dy | Match |", "| --- | --- | --- | --- |",
        *(f"| {k} | {v['dx']} | {v['dy']} | {v['score']}{'' if v['score'] >= MATCH else ' (no match)'} |" for k, v in r["regions"].items()), "",
        "Left out of the pixel score:", "",
        *(f"- {m['rect']}: {m['why']}" for m in r["masks"]), "",
    ]
    return "\n".join(lines)


def main():
    scenes = json.loads((OUT / "reports" / "scenes.json").read_text())
    wanted = set(sys.argv[1:]) or {s["name"] for s in scenes}
    for scene in scenes:
        if scene["name"] not in wanted:
            continue
        r = compare(scene)
        print(f"{r['name']}: {r['mismatch']}% mismatch, mean {r['mean']}, {r['scored']}% scored")
        for e in r["edges"]:
            if e["off"] is None or abs(e["off"]) > 1:
                print(f"  edge {e['name']}: ours {e['ours']} reference {e['reference']}{'' if e['off'] is None or abs(e['off']) <= EDGE_LIMIT else '  OUT OF LIMIT'}")
        for key, v in r["regions"].items():
            if v["score"] < MATCH or abs(v["dx"]) > 1 or abs(v["dy"]) > 1:
                print(f"  {key}: dx {v['dx']} dy {v['dy']} score {v['score']}")


main()
