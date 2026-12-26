# Sidebar animation benchmark

Use Node 24 from the checkout root. Build the baseline in a temporary directory
to keep the candidate checkout intact. On a private machine you can omit
`flock "$tmp/bench.lock"` or use the shared machine's benchmark lock instead.

```sh
set -e
tmp=$(mktemp -d)
git archive 4f6d7ad2 app | tar -x -C "$tmp"
npm --prefix "$tmp/app" ci
npm --prefix "$tmp/app" run build
npm --prefix app ci
npm --prefix app run build
npm --prefix e2e ci
(cd e2e && npx playwright install chromium)
for run in 1 2 3 4; do
  for rate in 1 4; do
    for bots in 500 8 100; do
      flock "$tmp/bench.lock" node e2e/sidebar-bench.mjs \
        "$tmp/app/dist/index.html" app/dist/index.html "$bots" "$rate" "$run" \
        >> "$tmp/sidebar.jsonl"
    done
  done
done
cat "$tmp/sidebar.jsonl"
```

Each invocation runs both builds in fresh contexts, swapping order on even
runs. The demo clones the current bot with deterministic IDs and three pins.
Motion stays enabled. Warm-up varies from 600 to 1950 ms across pairs to
sample different animation phases. The 500-bot case gets four 4-second
windows per build and rate, the smaller cases four 2-second windows.

For each roster and throttle rate, compare the median and min–max of
`taskMs` between builds. For aggregate utilization, divide the sum of
`taskMs` by the sum of `idleMs` per build. Chromium CDP TaskDuration measures
renderer main-thread task time, including rendering. It excludes other
threads and does not measure energy or end-to-end latency. Throttling is
synthetic and a saturated main thread can delay a sample boundary.

`scrollTaskMs` covers 30 animation frames with a 50 px scroll step per
frame. Frame values measure callback spacing in milliseconds, including any
missed frames. The 8-bot roster fits the viewport, so it controls for
animation and callback costs without actual scrolling. These scripted
steps do not measure wheel input latency or GPU presentation. The benchmark
excludes initial render and retains the full DOM. Headless Chromium results
may differ from a desktop webview.

## Results against 4f6d7ad2

Chromium 161.0.8219.4, Linux headless, 1440 × 900, four alternating pairs
per cell under a shared lock. Values are milliseconds, median [min–max].
Host load varied during the run. All 16 large-roster pairs reduced idle
task time. The 8-bot measurements overlap and show no reliable gain.

| Bots | CPU slowdown | Idle window | Baseline tasks | Candidate tasks | Median reduction |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 8 | 1× | 2 s | 28.1 [18.7–60.1] | 25.2 [14.7–28.8] | 10.2% |
| 100 | 1× | 2 s | 653.8 [432.8–788.7] | 100.4 [48.9–152.2] | 84.6% |
| 500 | 1× | 4 s | 3044.5 [2584.9–3895.1] | 224.1 [140.2–384.8] | 92.6% |
| 8 | 4× | 2 s | 36.3 [26.3–217.0] | 36.4 [26.8–111.6] | −0.3% |
| 100 | 4× | 2 s | 705.5 [351.3–933.6] | 139.2 [95.4–322.2] | 80.3% |
| 500 | 4× | 4 s | 3639.3 [2967.3–4197.2] | 235.1 [107.4–400.4] | 93.5% |

Across all four windows with 500 bots, main-thread tasks occupied
12.57 of 16.09 s before and 0.97 of 16.02 s after at 1×. At 4× they
occupied 14.44 of 16.24 s before and 0.98 of 16.01 s after.

The scroll columns show total task time over 30 steps. The frame columns
show the median across runs of each run's median and p95 callback spacing.

| Bots | CPU slowdown | Baseline scroll | Candidate scroll | Median frame before → after | p95 frame before → after |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 8 | 1× | 50.1 [34.2–65.7] | 42.2 [31.1–80.8] | 16.7 → 16.6 | 17.4 → 17.0 |
| 100 | 1× | 602.0 [238.5–2467.5] | 395.9 [227.3–1615.9] | 25.4 → 17.9 | 40.1 → 28.3 |
| 500 | 1× | 1508.3 [548.8–2285.7] | 965.6 [332.2–1090.8] | 47.5 → 33.0 | 77.0 → 54.0 |
| 8 | 4× | 59.9 [53.7–355.6] | 65.8 [54.4–347.4] | 16.6 → 16.7 | 17.1 → 17.3 |
| 100 | 4× | 1000.2 [711.4–3488.1] | 559.5 [536.6–2304.7] | 27.4 → 18.1 | 62.3 → 26.3 |
| 500 | 4× | 2127.6 [2080.1–10639.1] | 806.0 [801.2–842.2] | 66.6 → 26.0 | 95.9 → 35.6 |
