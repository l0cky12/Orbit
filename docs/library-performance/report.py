"""Regenerate the tables and comparison graphs with Python 3.10+."""
import json
import re
from html import escape
from pathlib import Path
from statistics import median

root = Path(__file__).resolve().parent
history = json.loads((root / "samples.json").read_text())
trials = [json.loads(line) for line in (root / "navigation.jsonl").read_text().splitlines()]
current = {}
for engine, label in [("chromium", "Chromium"), ("webkit", "WebKit")]:
    for step, title in [("expand", "Expand"), ("jump", "Jump"), ("both", "Both")]:
        pair = []
        for build in ["main", "pr"]:
            rows = [r for r in trials if r["engine"] == engine and r["build"] == build]
            assert [r["round"] for r in rows] == list(range(10))
            pair.append([r["expand"] + r["jump"] if step == "both" else r[step] for r in rows])
        current[label + " · " + title] = pair
assert len(trials) == 40

windows = {}
for kind, n in [("read", 64), ("write", 30)]:
    source = (root / f"windows-{kind}.txt").read_text().replace("**", "")
    for name, a, b in re.findall(r"^\| (.*?) \| ([\d.]+) ms \| ([\d.]+) ms ", source, re.M):
        windows[name] = ([float(a)], [float(b)], n)
assert len(windows) == 9

parts = []
def table(title, rows):
    parts.extend(["### " + title, "", "| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |",
                  "|---|---:|---:|---:|---:|---:|---:|---:|"])
    for name, (a, b, *count) in rows.items():
        assert len(a) == len(b) and min(a + b) > 0
        x, y = median(a), median(b)
        ranges = ["—" if count else f"{min(v):,.2f}–{max(v):,.2f}" for v in (a, b)]
        parts.append(f"| {name} | {count[0] if count else len(a)} | {x:,.2f} | {y:,.2f} | {x-y:,.2f} | {100*(x-y)/x:.1f}% | {ranges[0]} | {ranges[1]} |")
    parts.append("")

def graph(file, rows, caption):
    width = 820
    height = 60 + 55 * len(rows)
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img">',
           f'<title>{escape(caption)}</title><rect width="100%" height="100%" rx="12" fill="#f5f8fa"/>',
           '<g font-family="system-ui,sans-serif" font-size="14" fill="#172c42">',
           '<text x="18" y="28" font-weight="600">Median time in ms</text>']
    colors = ["#8999b0", "#007b74"]
    for i, label in enumerate(["Before", "After"]):
        x = 268 + i * 110
        svg.append(f'<rect x="{x}" y="17" width="18" height="10" fill="{colors[i]}"/><text x="{x+25}" y="28">{label}</text>')
    svg.append('<text x="798" y="28" text-anchor="end">Time saved</text>')
    for i, (name, (a, b, *_)) in enumerate(rows.items()):
        y = 51 + 55 * i
        x1, x2 = median(a), median(b)
        color = "#00736a" if x1 >= x2 else "#ab4029"
        svg.append(f'<text x="18" y="{y+16}">{escape(name)}</text><text x="798" y="{y+16}" text-anchor="end" font-weight="700" fill="{color}">{100*(x1-x2)/x1:.1f}%</text>')
        for j, value in enumerate([x1, x2]):
            w = 350 * value / max(x1, x2)
            top = y + 18*j
            svg.append(f'<rect x="268" y="{top}" width="{w:.2f}" height="11" fill="{colors[j]}"/><text x="{275+w:.2f}" y="{top+11}">{value:,.2f}</text>')
    (root / file).write_text("\n".join(svg + ["</g></svg>"]) + "\n")
    parts.extend([f"![{caption}]({file})", ""])

parts.append("""# Library performance

## Current comparison against main

We timed expanding a group of 1,000 files and jumping to its last file. The baseline is 7008d2bd and the candidate is 6a03f2c2. Both are production frontend builds. Only this section compares these revisions. The [decision log](decisions.tsv) explains which measurements belong to each baseline.

Each graph scales each pair independently. Shorter bars mean less waiting. Compare lengths within a pair. Negative savings mean a slowdown. All times and ranges are in milliseconds.

""")
graph("navigation.svg", current, "Time to expand and reach the last file")
table("1,000 files with a pointer", current)
for engine in ["Chromium", "WebKit"]:
    before, after = current[engine + " · Both"]
    wins = sum(a > b for a, b in zip(before, after))
    under = sum(x < 50 for x in after)
    parts.append(f"{engine} saved {median(before) - median(after):.2f} ms at the median. The PR finished sooner in {wins} of {len(after)} paired rounds and below 50 ms in {under} of {len(after)}.\n")
parts.append("""Expansion accounts for most of the improvement. The WebKit jump alone has overlapping ranges. Its smaller measured gain needs more trials before drawing a conclusion.

For example, the Chromium totals save 287.35 − 35.00 = 252.35 ms. Dividing 252.35 by 287.35 gives 87.8%. The two separate step medians need not sum to the median of the totals.

The test clicks the expansion button and waits until the seventh file is clickable. It then sets the pane to its maximum scroll offset and waits until the last file is clickable. A task posted from requestAnimationFrame estimates the first painted frame. This excludes physical input, deliberate pauses and display latency. Main renders every row on expansion. The PR prepares a bounded set of rows and reuses them as the viewport moves.

We alternated build order, dropped two warmup rounds per engine and kept all ten measured rounds. Each page used a 1280 × 900 viewport, 1.5× scale, compact density, dark mode and 600 ms to settle before each action. Only the active page animated its avatars. Both browsers used CPUs 4–7 while the Rust build used CPUs 0–3. Other tests shared this VM. We discarded an overloaded pilot that used an earlier stylesheet. Headless engines on a shared Linux VM can vary with scheduling and rendering load. A small difference inside the observed spread is inconclusive. These are medians, not latency guarantees.

## How to verify

Run `python3 docs/library-performance/report.py` and inspect `git diff -- docs/library-performance`. The script reads [navigation trials](navigation.jsonl), [historical samples](samples.json) and [Windows read](windows-read.txt) and [write](windows-write.txt) summaries. Each historical pair contains the before array followed by the after array in milliseconds.

To collect fresh samples, build each revision in a separate directory with `npm ci --prefix app` and `npm run build --prefix app`. Install Playwright Core 1.66.1 and its Chromium and WebKit browsers. Set NODE_PATH to the directory containing playwright-core. From this folder run `node navigation.cjs /path/to/main/app/dist/index.html /path/to/pr/app/dist/index.html fresh.jsonl` with a new output filename. The script appends one record per measured trial.

Saved ms = median(before) − median(after). Saved % = 100 × saved ms / median(before). For even counts we average both middle readings, which can differ from the upper middle value in earlier UI reports. We sum each trial’s steps before taking its median. We keep historical sample values to four decimal places and round table results for display. The rows overlap and represent different tasks, so adding them would double count time.

## Earlier transfer experiments

These measurements compare earlier implementations from the 76fda4bc development cycle. Main subsequently gained binary PUT uploads up to 100 MB. The integrated code keeps PUT and separate Office excerpts. The old base64 baseline and intermediate upload negotiation no longer represent main. These results describe the experiments and cannot establish current transfer savings.

""")
highlights = {**history["Linux composer"], **{"Linux · "+k:v for k,v in history["Linux native"].items() if "Upload" not in k}}
highlights.update({"Windows · "+("Save × 4" if k.startswith("Four") else "Write × 3"):windows[k] for k in ["Four saves combined", "Three concurrent files"]})
for key in ["Home · uncapped", "Home · 100 Mbps"]:
    highlights.update({key[7:]+" · "+k:v for k,v in history[key].items() if "×" in k})
graph("transfers.svg", highlights, "Earlier local and simulated Home transfer comparisons")
parts.append("""The synthetic set contained 216,642 bytes of repetitive HTML, a 1,851,463-byte JPEG, a 6,155,724-byte PDF and a 22,793,964-byte MP4. Previews covered HTML and JPEG. Uploads omitted MP4. Downloads included all four. Repetitive text compresses especially well.

Linux XFS can share disk blocks when cloning. The copy test instead coordinated syncs on three files across six workspaces. The native upload total sums separate saves. The composer measures an entire selection. Native previews stop before drawing. The separate HTML upload median increased, even though the three-file total fell. The native logs recorded five sets of 33 verified operations per build with zero errors.

""")
for key in ["Linux composer", "Linux native", "Linux by file"]:
    table(key, history[key])
parts.append("""Windows 11 on NTFS measured the storage helper for writes and loopback HTTP versus direct reads for previews and downloads. Only rounded medians survived. The reported 64 read pairs and 30 write pairs per workload came from component tests. The original summaries include validation counts. No Windows application timing was collected here.

""")
table("Windows components", windows)
parts.append("""Home used a release Rust client, an authenticated gateway and a local daemon with a simulated 30 ms round trip. Each version used two workspaces per link condition. We removed round zero in each workspace and retained the other observations. All 396 operations including warmups passed byte checks. The cap alone gives a 2,481 ms payload floor for 31,017,793 bytes at 100 Mbps. These runs exclude the picker, UI, public internet, TLS termination and hosted Cloud service.

""")
for key in ["Home · uncapped", "Home · 100 Mbps"]:
    table(key, history[key])
parts.append("""## Earlier navigation experiments

The early prototype used a different frame-counting test on 1,000 rows. Layout measures synchronous expansion, first includes two frames, and total includes scrolling and extra frames. These intervals overlap.

""")
table("Early prototype", history["Early prototype"])
parts.append("""The following experiments compare an **already windowed** build with a later version that prepared rows ahead of time. The saved baseline bundle contains the virtual list, and the test requires indexed rows. The original notes incorrectly identified that baseline as unmodified main. Main lacks the equivalent keyboard navigation. These rows isolate later work and should not be added to the current comparison.

Cold means no intentional idle time before expansion. Still means avatar animations were paused. Other trials used 600 ms and live avatars. End uses the End key for keyboard trials and a scroll offset change for pointer trials. Small WebKit groups sometimes took longer on keyboard End even when the combined time fell.

""")
for key, rows in history.items():
    if key.startswith(("Chromium", "Webkit")):
        table(key.replace("Webkit", "WebKit"), rows)
(root / "README.md").write_text("\n".join(parts).rstrip() + "\n")
