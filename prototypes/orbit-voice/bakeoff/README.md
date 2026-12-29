# First comparison of offline voices

This run narrowed the list. It compared Kokoro, Piper, KittenTTS and Pocket TTS with the same five lines and the same runtime. One-minute load averages sampled before and after the 42 trials ranged from 8.82 to 43.69. The voices faced different levels of contention, so even their ranking by wall time is uncertain. [The later run on a quiet machine](../offline/README.md) has the numbers that Skydocked's choices rest on.

[Table](results/summary.md) · [Raw rows](results/raw.jsonl) · [Transcripts](results/asr.jsonl)

## What it settled

- **Speaker 3 is Heart in Kokoro v1.0, not in v1.1.** Skydocked used 3 with the v1.1 pack, where that row holds a Chinese voice. The v1.1 rows start with Maple, Sol and Vale. Skydocked now downloads v1.0. An older installation keeps the v1.1 pack and speaks as Maple.
- **Lessac is out.** Its model card links recordings that are licensed for research only. Kristin replaced it, from public-domain recordings.
- **Pocket TTS is not in the list.** It used the most memory, about 600 MiB, and a recognizer misheard 3 to 5 words in five lines. It copies a reference recording, so each voice also needs its own license check.
- **KittenTTS went through to the second run.** The recognizer misheard no word.

The word count is a check that the words are clear. It says nothing about how natural a voice sounds.

## Conditions

AMD Ryzen 5 3600 with 10 of 12 threads online, 31 GiB of memory, Linux 7.0.6, no graphics card. sherpa-onnx 1.13.8 from Python on two threads, which is the version of the C library in the app. Two to four fresh processes for each voice, and two passes of the lines in each. The first line of a process counts as cold, but its files were already in the page cache.

## Run it again

```bash
./run.sh
```

It needs `uv`, the network once, and 30 to 60 minutes. The models go to `/tmp/orbit-bakeoff`, or to the folder in `ORBIT_BAKEOFF`. `run.sh` also writes listening clips to `samples/`, which Git ignores. `asr` reads recognizers from `~/.cache/orbit-stt-lab`.

Each `bench.py run` appends a separate run ID and thread count to the raw rows. The summary keeps runs separate. The archived two-thread data predates run IDs. It can be replayed because each voice and trial has a unique load row. Split ambiguous legacy logs using original run records before summarizing. ASR scores are omitted for voices with multiple runs because the saved audio has only the voice name.
