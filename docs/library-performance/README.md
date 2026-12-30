# Library performance

## Current comparison against main

We timed expanding a group of 1,000 files and jumping to its last file. The baseline is 7008d2bd and the candidate is 6a03f2c2. Both are production frontend builds. Only this section compares these revisions. The [decision log](decisions.tsv) explains which measurements belong to each baseline.

Each graph scales each pair independently. Shorter bars mean less waiting. Compare lengths within a pair. Negative savings mean a slowdown. All times and ranges are in milliseconds.


![Time to expand and reach the last file](navigation.svg)

### 1,000 files with a pointer

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Chromium · Expand | 10 | 247.95 | 18.20 | 229.75 | 92.7% | 190.70–356.60 | 15.30–30.20 |
| Chromium · Jump | 10 | 38.85 | 17.10 | 21.75 | 56.0% | 21.70–89.00 | 9.00–23.90 |
| Chromium · Both | 10 | 287.35 | 35.00 | 252.35 | 87.8% | 212.40–445.60 | 27.80–52.80 |
| WebKit · Expand | 10 | 556.50 | 30.50 | 526.00 | 94.5% | 442.00–660.00 | 25.00–66.00 |
| WebKit · Jump | 10 | 30.50 | 24.50 | 6.00 | 19.7% | 20.00–48.00 | 18.00–40.00 |
| WebKit · Both | 10 | 598.50 | 57.50 | 541.00 | 90.4% | 462.00–687.00 | 47.00–98.00 |

Chromium saved 252.35 ms at the median. The PR finished sooner in 10 of 10 paired rounds and below 50 ms in 9 of 10.

WebKit saved 541.00 ms at the median. The PR finished sooner in 10 of 10 paired rounds and below 50 ms in 1 of 10.

Expansion accounts for most of the improvement. The WebKit jump alone has overlapping ranges. Its smaller measured gain needs more trials before drawing a conclusion.

For example, the Chromium totals save 287.35 − 35.00 = 252.35 ms. Dividing 252.35 by 287.35 gives 87.8%. The two separate step medians need not sum to the median of the totals.

The test clicks the expansion button and waits until the seventh file is clickable. It then sets the pane to its maximum scroll offset and waits until the last file is clickable. A task posted from requestAnimationFrame estimates the first painted frame. This excludes physical input, deliberate pauses and display latency. Main renders every row on expansion. The PR prepares a bounded set of rows and reuses them as the viewport moves.

We alternated build order, dropped two warmup rounds per engine and kept all ten measured rounds. Each page used a 1280 × 900 viewport, 1.5× scale, compact density, dark mode and 600 ms to settle before each action. Only the active page animated its avatars. Both browsers used CPUs 4–7 while the Rust build used CPUs 0–3. Other tests shared this VM. We discarded an overloaded pilot that used an earlier stylesheet. Headless engines on a shared Linux VM can vary with scheduling and rendering load. A small difference inside the observed spread is inconclusive. These are medians, not latency guarantees.

## How to verify

Run `python3 docs/library-performance/report.py` and inspect `git diff -- docs/library-performance`. The script reads [navigation trials](navigation.jsonl), [historical samples](samples.json) and [Windows read](windows-read.txt) and [write](windows-write.txt) summaries. Each historical pair contains the before array followed by the after array in milliseconds.

To collect fresh samples, build each revision in a separate directory with `npm ci --prefix app` and `npm run build --prefix app`. Install Playwright Core 1.66.1 and its Chromium and WebKit browsers. Set NODE_PATH to the directory containing playwright-core. From this folder run `node navigation.cjs /path/to/main/app/dist/index.html /path/to/pr/app/dist/index.html fresh.jsonl` with a new output filename. The script appends one record per measured trial.

Saved ms = median(before) − median(after). Saved % = 100 × saved ms / median(before). For even counts we average both middle readings, which can differ from the upper middle value in earlier UI reports. We sum each trial’s steps before taking its median. We keep historical sample values to four decimal places and round table results for display. The rows overlap and represent different tasks, so adding them would double count time.

## Earlier transfer experiments

These measurements compare earlier implementations from the 76fda4bc development cycle. Main subsequently gained binary PUT uploads up to 100 MB. The integrated code keeps PUT and separate Office excerpts. The old base64 baseline and intermediate upload negotiation no longer represent main. These results describe the experiments and cannot establish current transfer savings.


![Earlier local and simulated Home transfer comparisons](transfers.svg)

The synthetic set contained 216,642 bytes of repetitive HTML, a 1,851,463-byte JPEG, a 6,155,724-byte PDF and a 22,793,964-byte MP4. Previews covered HTML and JPEG. Uploads omitted MP4. Downloads included all four. Repetitive text compresses especially well.

Linux XFS can share disk blocks when cloning. The copy test instead coordinated syncs on three files across six workspaces. The native upload total sums separate saves. The composer measures an entire selection. Native previews stop before drawing. The separate HTML upload median increased, even though the three-file total fell. The native logs recorded five sets of 33 verified operations per build with zero errors.


### Linux composer

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Drop × 3 | 6 | 1,173.75 | 290.80 | 882.95 | 75.2% | 1,098.80–1,397.60 | 248.60–664.80 |
| Picker × 3 · clone | 10 | 357.05 | 123.65 | 233.40 | 65.4% | 315.30–415.50 | 81.90–981.60 |
| Picker × 3 · copy | 36 | 365.10 | 164.70 | 200.40 | 54.9% | 313.80–498.00 | 114.50–381.10 |

### Linux native

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Preview × 2 | 10 | 18.51 | 3.85 | 14.66 | 79.2% | 17.04–25.57 | 2.69–5.48 |
| Download × 4 | 10 | 447.34 | 80.40 | 366.94 | 82.0% | 392.12–626.81 | 57.65–128.89 |
| Upload × 3 | 10 | 295.12 | 272.28 | 22.84 | 7.7% | 256.36–406.88 | 233.00–561.17 |

### Linux by file

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Preview page.html | 10 | 5.55 | 0.36 | 5.20 | 93.6% | 5.32–6.46 | 0.24–0.44 |
| Preview scene.jpg | 10 | 12.94 | 3.50 | 9.45 | 73.0% | 11.60–20.02 | 2.45–5.04 |
| Download page.html | 10 | 32.81 | 16.12 | 16.68 | 50.9% | 16.04–121.71 | 7.80–24.46 |
| Download scene.jpg | 10 | 57.20 | 24.05 | 33.15 | 58.0% | 40.83–115.70 | 15.58–76.23 |
| Download guide.pdf | 10 | 110.51 | 22.88 | 87.63 | 79.3% | 81.73–203.78 | 6.25–30.35 |
| Download clip.mp4 | 10 | 255.66 | 20.63 | 235.03 | 91.9% | 226.11–308.13 | 5.54–25.42 |
| Upload page.html | 10 | 61.38 | 70.08 | -8.69 | -14.2% | 44.00–76.66 | 36.49–139.40 |
| Upload scene.jpg | 10 | 88.15 | 73.90 | 14.25 | 16.2% | 62.24–102.69 | 61.02–343.16 |
| Upload guide.pdf | 10 | 151.32 | 135.26 | 16.06 | 10.6% | 123.98–257.69 | 117.22–177.61 |

Windows 11 on NTFS measured the storage helper for writes and loopback HTTP versus direct reads for previews and downloads. Only rounded medians survived. The reported 64 read pairs and 30 write pairs per workload came from component tests. The original summaries include validation counts. No Windows application timing was collected here.


### Windows components

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| HTML save | 64 | 12.15 | 7.87 | 4.28 | 35.2% | — | — |
| JPEG save | 64 | 31.38 | 16.32 | 15.06 | 48.0% | — | — |
| PDF save | 64 | 91.60 | 34.99 | 56.61 | 61.8% | — | — |
| MP4 save | 64 | 337.20 | 97.66 | 239.54 | 71.0% | — | — |
| Four saves combined | 64 | 494.40 | 160.98 | 333.42 | 67.4% | — | — |
| HTML preview | 64 | 3.12 | 0.80 | 2.32 | 74.4% | — | — |
| JPEG preview | 64 | 39.88 | 7.65 | 32.23 | 80.8% | — | — |
| Three concurrent files | 30 | 88.51 | 26.02 | 62.49 | 70.6% | — | — |
| Single PDF | 30 | 58.36 | 13.41 | 44.95 | 77.0% | — | — |

Home used a release Rust client, an authenticated gateway and a local daemon with a simulated 30 ms round trip. Each version used two workspaces per link condition. We removed round zero in each workspace and retained the other observations. All 396 operations including warmups passed byte checks. The cap alone gives a 2,481 ms payload floor for 31,017,793 bytes at 100 Mbps. These runs exclude the picker, UI, public internet, TLS termination and hosted Cloud service.


### Home · uncapped

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Preview × 2 | 12 | 567.32 | 75.97 | 491.35 | 86.6% | 510.77–1,045.73 | 73.52–81.36 |
| Upload × 3 | 12 | 1,506.08 | 422.06 | 1,084.02 | 72.0% | 1,316.62–3,546.28 | 343.51–718.14 |
| Download × 4 | 12 | 3,555.44 | 923.75 | 2,631.68 | 74.0% | 2,262.78–10,644.88 | 892.62–1,176.69 |
| Preview HTML | 12 | 187.68 | 36.28 | 151.40 | 80.7% | 185.74–207.39 | 35.51–39.26 |
| Preview JPEG | 12 | 374.72 | 39.62 | 335.09 | 89.4% | 315.45–859.14 | 37.56–42.82 |
| Download HTML | 12 | 214.74 | 66.16 | 148.58 | 69.2% | 203.34–411.54 | 62.22–75.51 |
| Download JPEG | 12 | 616.39 | 266.46 | 349.93 | 56.8% | 316.54–756.37 | 233.23–300.81 |
| Download PDF | 12 | 894.89 | 181.83 | 713.06 | 79.7% | 415.99–2,166.31 | 174.24–197.90 |
| Download MP4 | 12 | 1,547.13 | 414.21 | 1,132.92 | 73.2% | 688.24–7,560.58 | 389.79–672.35 |

### Home · 100 Mbps

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Preview × 2 | 6 | 588.29 | 234.08 | 354.21 | 60.2% | 583.45–614.20 | 229.00–268.37 |
| Upload × 3 | 6 | 1,804.85 | 1,150.44 | 654.41 | 36.3% | 1,694.71–7,843.28 | 937.16–1,416.27 |
| Download × 4 | 6 | 3,763.84 | 3,225.12 | 538.71 | 14.3% | 3,653.14–4,826.46 | 3,170.10–4,842.43 |
| Preview HTML | 6 | 190.21 | 41.01 | 149.20 | 78.4% | 187.85–216.24 | 37.11–65.23 |
| Preview JPEG | 6 | 397.74 | 193.94 | 203.80 | 51.2% | 395.32–413.93 | 191.90–209.98 |
| Download HTML | 6 | 215.82 | 69.06 | 146.76 | 68.0% | 214.77–234.33 | 59.24–1,294.45 |
| Download JPEG | 6 | 409.33 | 319.85 | 89.48 | 21.9% | 375.26–808.35 | 316.14–619.47 |
| Download PDF | 6 | 796.70 | 645.35 | 151.34 | 19.0% | 772.61–1,450.89 | 632.40–696.33 |
| Download MP4 | 6 | 2,321.41 | 2,183.94 | 137.47 | 5.9% | 2,288.68–2,351.36 | 2,139.09–2,412.43 |

## Earlier navigation experiments

The early prototype used a different frame-counting test on 1,000 rows. Layout measures synchronous expansion, first includes two frames, and total includes scrolling and extra frames. These intervals overlap.


### Early prototype

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Layout | 6 | 157.30 | 7.15 | 150.15 | 95.5% | 144.20–173.50 | 6.30–8.00 |
| First | 6 | 208.45 | 33.40 | 175.05 | 84.0% | 199.90–222.60 | 33.20–33.50 |
| Total | 6 | 275.85 | 100.50 | 175.35 | 63.6% | 267.50–287.70 | 100.30–100.80 |

The following experiments compare an **already windowed** build with a later version that prepared rows ahead of time. The saved baseline bundle contains the virtual list, and the test requires indexed rows. The original notes incorrectly identified that baseline as unmodified main. Main lacks the equivalent keyboard navigation. These rows isolate later work and should not be added to the current comparison.

Cold means no intentional idle time before expansion. Still means avatar animations were paused. Other trials used 600 ms and live avatars. End uses the End key for keyboard trials and a scroll offset change for pointer trials. Small WebKit groups sometimes took longer on keyboard End even when the combined time fell.


### Chromium · 1000

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 20 | 15.35 | 15.45 | -0.10 | -0.7% | 12.10–34.60 | 8.30–17.20 |
| Pointer · End | 20 | 20.25 | 12.00 | 8.25 | 40.7% | 12.50–69.20 | 8.70–21.20 |
| Pointer · Both | 20 | 35.15 | 27.55 | 7.60 | 21.6% | 27.60–90.50 | 18.60–36.20 |
| Keyboard · Expand | 20 | 17.75 | 15.65 | 2.10 | 11.8% | 16.30–55.70 | 11.30–17.40 |
| Keyboard · End | 20 | 22.40 | 12.25 | 10.15 | 45.3% | 15.50–62.80 | 10.60–28.60 |
| Keyboard · Both | 20 | 40.15 | 27.95 | 12.20 | 30.4% | 33.90–118.50 | 25.70–45.60 |

### WebKit · 1000

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 20 | 26.50 | 21.00 | 5.50 | 20.8% | 22.00–48.00 | 17.00–45.00 |
| Pointer · End | 20 | 37.00 | 20.00 | 17.00 | 45.9% | 25.00–46.00 | 14.00–45.00 |
| Pointer · Both | 20 | 66.00 | 42.00 | 24.00 | 36.4% | 48.00–84.00 | 34.00–63.00 |
| Keyboard · Expand | 20 | 30.50 | 24.50 | 6.00 | 19.7% | 24.00–39.00 | 17.00–36.00 |
| Keyboard · End | 20 | 38.00 | 24.50 | 13.50 | 35.5% | 30.00–52.00 | 16.00–36.00 |
| Keyboard · Both | 20 | 69.50 | 51.00 | 18.50 | 26.6% | 57.00–86.00 | 33.00–60.00 |

### Chromium · 1000 cold

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 10 | 14.75 | 14.80 | -0.05 | -0.3% | 11.10–16.10 | 12.30–16.30 |
| Pointer · End | 10 | 21.15 | 12.75 | 8.40 | 39.7% | 19.50–22.90 | 11.60–14.10 |
| Pointer · Both | 10 | 35.55 | 27.40 | 8.15 | 22.9% | 30.60–39.00 | 24.60–29.00 |
| Keyboard · Expand | 10 | 18.35 | 16.70 | 1.65 | 9.0% | 13.80–20.50 | 14.20–18.30 |
| Keyboard · End | 10 | 18.75 | 11.85 | 6.90 | 36.8% | 17.20–28.70 | 11.30–23.90 |
| Keyboard · Both | 10 | 37.35 | 28.25 | 9.10 | 24.4% | 35.20–47.10 | 26.20–42.20 |

### WebKit · 1000 cold

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 10 | 26.00 | 23.00 | 3.00 | 11.5% | 22.00–35.00 | 14.00–42.00 |
| Pointer · End | 10 | 35.00 | 20.50 | 14.50 | 41.4% | 25.00–48.00 | 14.00–32.00 |
| Pointer · Both | 10 | 59.50 | 43.50 | 16.00 | 26.9% | 47.00–83.00 | 28.00–63.00 |
| Keyboard · Expand | 10 | 31.00 | 22.00 | 9.00 | 29.0% | 26.00–38.00 | 19.00–38.00 |
| Keyboard · End | 10 | 39.00 | 24.50 | 14.50 | 37.2% | 31.00–54.00 | 17.00–37.00 |
| Keyboard · Both | 10 | 71.00 | 46.50 | 24.50 | 34.5% | 63.00–81.00 | 39.00–61.00 |

### WebKit · 1000 still

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 16 | 19.50 | 19.00 | 0.50 | 2.6% | 18.00–24.00 | 15.00–27.00 |
| Pointer · End | 16 | 37.50 | 25.00 | 12.50 | 33.3% | 36.00–43.00 | 24.00–29.00 |
| Pointer · Both | 16 | 57.00 | 44.00 | 13.00 | 22.8% | 55.00–65.00 | 41.00–52.00 |
| Keyboard · Expand | 16 | 23.00 | 24.00 | -1.00 | -4.3% | 21.00–36.00 | 22.00–26.00 |
| Keyboard · End | 16 | 38.00 | 24.00 | 14.00 | 36.8% | 35.00–44.00 | 23.00–28.00 |
| Keyboard · Both | 16 | 62.00 | 49.00 | 13.00 | 21.0% | 57.00–80.00 | 45.00–52.00 |

### Chromium · 50

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 10 | 17.75 | 15.60 | 2.15 | 12.1% | 16.10–24.40 | 14.40–16.70 |
| Pointer · End | 10 | 9.50 | 10.85 | -1.35 | -14.2% | 7.40–17.60 | 7.80–11.60 |
| Pointer · Both | 10 | 27.65 | 25.70 | 1.95 | 7.1% | 24.90–39.50 | 23.80–27.40 |
| Keyboard · Expand | 10 | 21.25 | 15.45 | 5.80 | 27.3% | 17.90–27.20 | 12.60–16.90 |
| Keyboard · End | 10 | 12.85 | 10.05 | 2.80 | 21.8% | 4.90–104.10 | 7.90–19.70 |
| Keyboard · Both | 10 | 37.85 | 25.10 | 12.75 | 33.7% | 25.50–122.00 | 23.80–36.60 |

### WebKit · 20

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 8 | 18.50 | 15.00 | 3.50 | 18.9% | 17.00–21.00 | 12.00–20.00 |
| Pointer · End | 8 | 10.00 | 15.00 | -5.00 | -50.0% | 6.00–20.00 | 11.00–19.00 |
| Pointer · Both | 8 | 28.50 | 30.50 | -2.00 | -7.0% | 25.00–41.00 | 24.00–37.00 |
| Keyboard · Expand | 8 | 23.00 | 19.00 | 4.00 | 17.4% | 19.00–25.00 | 16.00–37.00 |
| Keyboard · End | 8 | 15.00 | 17.50 | -2.50 | -16.7% | 10.00–19.00 | 11.00–28.00 |
| Keyboard · Both | 8 | 37.00 | 38.00 | -1.00 | -2.7% | 31.00–41.00 | 29.00–56.00 |

### WebKit · 50

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 10 | 39.50 | 21.50 | 18.00 | 45.6% | 33.00–44.00 | 13.00–33.00 |
| Pointer · End | 10 | 16.50 | 15.50 | 1.00 | 6.1% | 8.00–22.00 | 11.00–25.00 |
| Pointer · Both | 10 | 56.00 | 41.50 | 14.50 | 25.9% | 48.00–62.00 | 27.00–49.00 |
| Keyboard · Expand | 10 | 41.00 | 20.00 | 21.00 | 51.2% | 39.00–67.00 | 17.00–30.00 |
| Keyboard · End | 10 | 17.00 | 21.50 | -4.50 | -26.5% | 12.00–24.00 | 17.00–28.00 |
| Keyboard · Both | 10 | 58.50 | 42.00 | 16.50 | 28.2% | 54.00–91.00 | 37.00–50.00 |

### WebKit · 80

| Action | n/side | Before ms | After ms | Saved ms | Saved % | Before range | After range |
|---|---:|---:|---:|---:|---:|---:|---:|
| Pointer · Expand | 8 | 57.00 | 19.50 | 37.50 | 65.8% | 54.00–64.00 | 15.00–23.00 |
| Pointer · End | 8 | 18.50 | 14.00 | 4.50 | 24.3% | 9.00–32.00 | 12.00–37.00 |
| Pointer · Both | 8 | 76.50 | 34.00 | 42.50 | 55.6% | 67.00–89.00 | 27.00–57.00 |
| Keyboard · Expand | 8 | 61.50 | 20.50 | 41.00 | 66.7% | 56.00–68.00 | 16.00–25.00 |
| Keyboard · End | 8 | 15.00 | 22.00 | -7.00 | -46.7% | 10.00–22.00 | 14.00–30.00 |
| Keyboard · Both | 8 | 76.00 | 40.00 | 36.00 | 47.4% | 70.00–90.00 | 34.00–54.00 |
