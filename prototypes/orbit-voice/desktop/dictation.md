# Desktop dictation latency

## Claude Code cleanup, on the computer where Skydocked is used

The median wait from Stop to an editable draft fell from **3.65 s to 1.09 s**, which is 70% less time or 3.3×. This is the setup in use: Parakeet v3, and cleanup by Claude Code with Opus 5.6 at default effort. All 15 matched pairs were faster and had the same text.

| Milliseconds, median (range), 20 dictations per build | Before | After |
| --- | ---: | ---: |
| Stop to editable draft | 3,646 (3,215–5,906) | 1,094 (848–3,671) |
| Recognition | 2,110 (1,843–4,192) | 132 (82–2,591) |
| Cleanup | 1,502 (1,307–1,682) | 938 (736–1,145) |
| Stop to draft, repeats only (16) | 3,646 (3,215–5,906) | 1,066 (848–1,356) |
| Stop to draft, first after launch (4) | 3,617 (3,424–3,900) | 1,716 (1,310–3,671) |

- **What changed.** The speech model loads during the recording. Claude Code starts during the recording, and the text returns with the answer instead of after the process exits. Starting and exiting took about 0.4 s each.
- **What limits it now.** The Opus request itself takes most of the cleanup. Lower effort and disabled thinking were not faster in a probe with four phrases.
- **The slow case.** The 3,671 ms run was the first recording after a launch. It lasted 1.2 s, which is shorter than loading the speech model.
- **Quality.** Each build matched the reference in 16 of 20. The other four are one fixture, where recognition hears "your paws" for "her paws" in both builds. No cleanup fell back.
- **Conditions.** Ryzen 9 5900X, builds alternated by block, load 4 to 7. Two of ten blocks were skipped: one before build A and one after the Claude settings on the computer changed. The [rows](../results/desktop-dictation-claude.jsonl) hold every run.

The rest of this page describes an earlier run on another computer with Ollama cleanup.

## Ollama cleanup, on a test computer

The median wait for a correct, editable draft fell from **4.252 s to 2.109 s** on the 15 pairs where both drafts matched the reference. That is 50.4% less time, or 2.02×. Each of five blocks had a lower median in the new build. The margin over the 50% goal is small and the host load varied. This is a result for this workload only.

## Results in milliseconds

| Stop to editable draft | Pairs | Before median | After median | Before range | After range | Before p95 | After p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Both correct | 15 | 4,252 | 2,109 | 3,669–7,802 | 975–3,094 | 7,802 | 3,094 |
| All completed | 25 | 4,212 | 1,684 | 3,669–10,385 | 975–3,094 | 7,802 | 2,845 |
| First per launch, all | 5 | 4,210 | 2,481 | 3,686–5,559 | 1,684–2,629 | 5,559 | 2,629 |
| Repeats, all | 20 | 4,232 | 1,565 | 3,669–10,385 | 975–3,094 | 7,802 | 2,845 |

Nearest-rank p95 is descriptive only. There are too few independent samples to establish a tail improvement. The first recording after each launch had a fresh recognizer. Ollama was warm and the OS file cache was left alone. This does not measure a cold machine or an unloaded cleanup model.

Both builds returned the same raw text and the same cleaned text for every pair. All 50 calls completed cleanup with exactly one insertion after `Notes:`, with no cleanup fallbacks. The probe cannot count internal CLI retries. Each build missed two references five times each. Recognition heard “your paws” for “her paws”. Recognition got “Monday scratch that Tuesday” right but cleanup kept Monday. Neither case counts as a correct draft. All 15 correct pairs were faster after the change. The single substitution in each five-question block accounts for 5 errors in 215 spoken words (2.3% word error rate on the raw transcripts, ignoring punctuation and case).

| Median phase, all 25 runs per build | Before | After |
| --- | ---: | ---: |
| Microphone startup IPC, before Stop | 42 | 44 |
| Stop to first frame callback showing Writing | 10 | 8 |
| Recorder stop, recognition and IPC | 2,881 | 204 |
| Remaining delay before cleanup | 2 | 2 |
| Cleanup IPC including model generation | 1,200 | 1,335 |
| Cleanup return to editable draft measurement | 28 | 26 |

The phases overlap and medians do not add. On correct pairs the recognition step fell from 2,881 to 196 ms. The median cleanup duration alone was 1,095 ms, above the 425 ms budget for 10× overall. Even removing recognition entirely would leave too much work. Measure first and last output token latency on the actual cleanup hardware before considering changes to generation. The chat provider, prompts and effort settings stay unchanged.

A separate five-start profile found a median 2,663 ms to load Parakeet. In the desktop trials, worker RSS after the fifth recording was 870–889 MiB. Keeping a single worker for 20 seconds trades that memory for faster repeats. If loading runs long, Stop can wait up to four more seconds before retrying with the CLI.

## Additional checks outside the scored runs

[Single-run checks](../results/desktop-dictation-profile.jsonl) used a separate daemon build timed with `performance.now()` around the stream loop in `OpenAICompatibleProvider.complete`. The fields `first`, `last` and `done` give elapsed milliseconds to the first text delta, last text delta and end of stream. They exclude the UI and recognition. Fixtures ran serially so each row could be paired with its provider call by order.

- Cases 7 and 8 repeat question 1. Both versions preserved the last word with immediate Stop and with an extra 550 ms pause. The driver requested Stop 8–10 ms and 554–559 ms after the synthetic recorder signaled its end. This approximates the input gap and excludes the time for the key to reach the WebView.
- In case 7 on the candidate, the recognition step took 141 ms and the cleanup request took 1,470 ms. The first text arrived 528 ms into the provider call and the last at 1,336 ms. Generation alone exceeded the 10× budget. A useful next experiment would repeat those measurements with the same model on accelerated hardware.
- Case 9 ran after terminating the candidate's idle worker. The CLI recovered the full text with one insertion. After the last short recording the new worker exited 19.1 seconds after the cleaned draft appeared, consistent with a 20-second timer starting at recognition completion.
- Case 6 joins questions 0 through 3 four times with 400 ms pauses, spanning 31.87 seconds and a recognition chunk boundary. Both builds recognized all four passages and the cleanup model kept only three in both. This was a quality failure. It is excluded from the timing comparison.

## Reproduce

From the repository root, inspect the [synthetic rows](../results/desktop-dictation.jsonl) with Python 3.10 or newer.

```sh
python3 prototypes/orbit-voice/desktop/score-dictation.py prototypes/orbit-voice/results/desktop-dictation.jsonl
```

The baseline was `30b549eec65a07b861890d3849432e6ec0055031`. The candidate used the changed Rust voice code with the same instrumented frontend and daemon. The additional provider discovery change is unit tested separately. The explicit cleanup model bypasses that lookup.

Use the Linux [voice lab prerequisites](../reproduce.md), the catalog's Parakeet v3 int8 and shared sherpa-onnx 2.0.4 in `$LAB/models/orbit-parakeet` and `$LAB/desk/sherpa-onnx`, and a warm loopback Ollama at port 11434. This run used Ollama 0.30.10, qwen3:1.7b (8f68893c685c), CPU only, Ryzen 5 3600, 10 available logical CPUs and 31 GiB RAM. One-minute load averages at launch varied from 3.49 to 9.19. Use a private, credential-free environment. The probe records fixture transcripts and draft content.

1. Use disposable source copies A and B. In each, run `npm ci && npm run build && npm --prefix app ci`. Copy `dictation-probe.mjs` from this directory beside `app/src/main.tsx` and append `import "./dictation-probe.mjs";` to that entry point in the copies only. Run `(cd app && node_modules/.bin/vite build) && (cd src-tauri && cargo build --locked --release)`. Keep the probe out of production builds.
2. Prepare an isolated test root `$LAB/A` or `$LAB/B` with the release executable at `usr/bin/orbit`, the built daemon at `usr/lib/orbit/dist` (link to the build tree for its dependencies), and Node 24 at `usr/lib/orbit/node`. Copy the repository's unchanged `scripts/skydocked-test-build.sh` to `reopen.sh` there. Run the following from the repository root for each root, with `arm=A` or `arm=B`. Use empty test homes only.

```sh
root="$LAB/$arm"
export PROFILE="$root/profile"
mkdir -p "$PROFILE/.agentd" "$PROFILE/.local/share" "$root/run"
chmod 700 "$root/run"
ln -s .local/share "$PROFILE/data"
ln -s .agentd "$PROFILE/agentd"
install -m755 prototypes/orbit-voice/desktop/recorder "$root/usr/lib/orbit/parec"
for tool in pactl pw-record pw-dump arecord; do ln -s /usr/bin/false "$root/usr/lib/orbit/$tool"; done
HOME="$PROFILE" SCENARIO=dictation python3 prototypes/orbit-voice/desktop/setup.py
```

3. Prepare the same 16 kHz signed mono audio for both builds. FFmpeg needs the flite filter.

```sh
for i in 0 1 2 3; do
  ffmpeg -loglevel error -i "prototypes/orbit-voice/evidence/question$i.wav" -ac 1 -ar 16000 -f s16le "$LAB/$i.pcm"
done
ffmpeg -loglevel error -f lavfi -i "flite=text='Meet on Monday scratch that Tuesday at three with Ada':voice=slt" -ac 1 -ar 16000 -f s16le "$LAB/4.pcm"
```

4. Alternate A then B for each order `10234`, `02341`, `23410`, `34102`, `41023`. Quit the test window between blocks and remove the previous fixture's `documents/dictation-result.json` before each launch. For each block use the official script on a free private X11 display.

```sh
XDG_RUNTIME_DIR="$root/run" GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 \
  xvfb-run -n 157 -f "$root/run/auth" -s "-screen 0 1400x900x24" \
  dbus-run-session -- bash "$root/reopen.sh" --resume
```

5. In a second terminal set `LAB`, `root` and `PROFILE` for that same test root. Wait for the daemon and composer to be ready (eight seconds here). Run the driver with the five PCM paths in the selected order. This example is for the first block.

```sh
DISPLAY=:157 XAUTHORITY="$root/run/auth" PROFILE="$root/profile" \
  python3 prototypes/orbit-voice/desktop/dictation.py "$LAB"/{1,0,2,3,4}.pcm >> "$LAB/scored.jsonl"
```

The driver assumes a default-scale English desktop and uses Ctrl+D at both ends. The recorder paces PCM in 20 ms chunks. The clock starts in the WebView's capturing Stop key handler and ends at the next animation frame after observing a visible, focused, writable composer containing the cleaned result. This gives a rendering opportunity. It cannot measure the physical display timestamp. No human reaction time, real microphone hardware or network provider is included.
