#!/usr/bin/env python3
"""Measure a Skydocked baseline screenshot.

  measure.py runs NAME x POS FROM TO     colour runs along row y=POS
  measure.py runs NAME y POS FROM TO     colour runs along column x=POS
  measure.py ink  NAME X0 Y0 X1 Y1       ink rows inside a box, with extents and peak colour

Coordinates are physical pixels. The baseline directory comes from SKYDOCKED_BASELINES,
or design/baselines in this repository.
"""
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
REF = os.environ.get("SKYDOCKED_BASELINES", str(ROOT / "design" / "baselines"))


def load(name):
    path = name if os.path.exists(name) else os.path.join(REF, name if name.endswith(".png") else name + ".png")
    return np.asarray(Image.open(path).convert("RGB")).astype(int)


def hexed(p):
    return "#%02x%02x%02x" % tuple(int(v) for v in p)


def runs(img, axis, pos, lo, hi, tol=2):
    line = img[pos, lo:hi] if axis == "x" else img[lo:hi, pos]
    out, start = [], 0
    for i in range(1, len(line)):
        if np.abs(line[i] - line[start]).max() > tol:
            out.append((lo + start, lo + i - 1, hexed(line[start])))
            start = i
    out.append((lo + start, lo + len(line) - 1, hexed(line[start])))
    return out


def ink(img, x0, y0, x1, y1, thresh=24, gap=3):
    box = img[y0:y1, x0:x1]
    bg = np.median(box.reshape(-1, 3), axis=0)
    dist = np.abs(box - bg).max(axis=2)
    rows = np.where((dist > thresh).any(axis=1))[0]
    out = []
    if not len(rows):
        return hexed(bg), out
    for grp in np.split(rows, np.where(np.diff(rows) > gap)[0] + 1):
        a, b = grp[0], grp[-1]
        band = dist[a : b + 1]
        cols = np.where((band > thresh).any(axis=0))[0]
        yy, xx = np.unravel_index(band.argmax(), band.shape)
        out.append((x0 + cols[0], y0 + a, x0 + cols[-1], y0 + b, hexed(box[a + yy, xx])))
    return hexed(bg), out


def main(argv):
    kind, name, *rest = argv
    img = load(name)
    if kind == "runs":
        axis, pos, lo, hi = rest[0], *map(int, rest[1:4])
        for a, b, c in runs(img, axis, pos, lo, hi):
            print(f"{a}-{b} ({b - a + 1}) {c}")
    elif kind == "ink":
        bg, rows = ink(img, *map(int, rest[:4]))
        print(name, "bg", bg)
        for x0, y0, x1, y1, c in rows:
            print(f"  x {x0}-{x1} ({x1 - x0 + 1})  y {y0}-{y1} ({y1 - y0 + 1})  {c}")
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    main(sys.argv[1:])
