#!/usr/bin/env python3
"""Offline TTS bakeoff on CPU. One fresh process per trial so load time and memory are real.

  bench.py run   [--trials N] [--only NAME,...] [--threads N]   measure, append to results/raw.jsonl
  bench.py worker NAME TRIAL THREADS [RUN_ID]                           one trial (called by `run`)
  bench.py asr                                                 transcribe saved lines, score word error
  bench.py summary                                             raw.jsonl -> results/summary.{json,md}
"""
import io, json, os, re, resource, subprocess, sys, time
from pathlib import Path
from uuid import uuid4
from time import perf_counter as clock

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("ORBIT_BAKEOFF", "/tmp/orbit-bakeoff"))
MODELS = ROOT / "models"
AUDIO = ROOT / "audio"
RESULTS = HERE / "results"
SAMPLES = HERE / "samples"
STT = Path.home() / ".cache/orbit-stt-lab/sherpa"  # read-only, Skydocked's cached recognizers

# Same five lines as voices.py so earlier Skydocked listening clips stay comparable.
LINES = [
    "Sure. What do you have in mind?",
    "Oh, that's a relief! I was starting to worry we'd missed the train.",
    "Maya's train leaves at 8:15 on Friday, March 12. Should I set an alarm?",
    "The API key stays on your computer. You can change it in Settings.",
    "Give me a second. I think I know what happened. The microphone picked up my voice and sent it right back to me.",
]
CPUSETS = {}  # empty: do not pin. The host is shared, so pinning to fixed cores can land on busy ones.
SPEECH = 0.015  # first sample above this amplitude counts as speech onset, as in README.md


def pack(name, sub=None):
    return MODELS / name / name


# name -> dict(kind, pack, runtime, voice params). runtime picks the sherpa-onnx wheel version.
# 1.13.8 is the C library Skydocked's desktop app pins. 2.0.4 dropped espeak-ng and needs a lexicon, so it is not comparable.
CONFIGS = {}
for rt in ("1.13.8",):
    for sid, v in [(0, "af_maple"), (1, "af_sol"), (2, "bf_vale"), (3, "orbit-sid3")]:
        CONFIGS[f"kokoro11-{v}"] = dict(kind="kokoro", pack="kokoro-int8-multi-lang-v1_1", sid=sid, runtime=rt)
    for sid, v in [(3, "af_heart"), (2, "af_bella"), (16, "am_michael"), (21, "bf_emma")]:
        CONFIGS[f"kokoro10-{v}"] = dict(kind="kokoro", pack="kokoro-int8-multi-lang-v1_0", sid=sid, runtime=rt)
CONFIGS["piper-lessac-low"] = dict(kind="vits", pack="vits-piper-en_US-lessac-low", runtime="1.13.8")
CONFIGS["piper-lessac-low-int8"] = dict(kind="vits", pack="vits-piper-en_US-lessac-low-int8", runtime="1.13.8")
CONFIGS["kitten-nano-0.8-int8-voice0"] = dict(kind="kitten", pack="kitten-nano-en-v0_8-int8", sid=0, runtime="1.13.8")
CONFIGS["kitten-nano-0.8-int8-voice4"] = dict(kind="kitten", pack="kitten-nano-en-v0_8-int8", sid=4, runtime="1.13.8")
for ref in ("loona", "bria"):
    CONFIGS[f"pocket-int8-{ref}"] = dict(kind="pocket", pack="sherpa-onnx-pocket-tts-int8-2026-01-26", ref=ref, runtime="1.13.8")


def rss_mb(field="VmRSS"):
    for row in Path("/proc/self/status").read_text().splitlines():
        if row.startswith(field + ":"):
            return int(row.split()[1]) / 1024


def build(sherpa_onnx, cfg, threads):
    s, p = sherpa_onnx, pack(cfg["pack"])
    if cfg["kind"] == "kokoro":
        model = s.OfflineTtsModelConfig(
            kokoro=s.OfflineTtsKokoroModelConfig(
                model=str(p / "model.int8.onnx"), voices=str(p / "voices.bin"), tokens=str(p / "tokens.txt"),
                data_dir=str(p / "espeak-ng-data"), lang="en-us"),  # matches src-tauri/src/kokoro/worker/sherpa.rs
            num_threads=threads, provider="cpu")
    elif cfg["kind"] == "vits":
        model = s.OfflineTtsModelConfig(
            vits=s.OfflineTtsVitsModelConfig(
                model=str(next(p.glob("*.onnx"))), tokens=str(p / "tokens.txt"), data_dir=str(p / "espeak-ng-data")),
            num_threads=threads, provider="cpu")
    elif cfg["kind"] == "kitten":
        model = s.OfflineTtsModelConfig(
            kitten=s.OfflineTtsKittenModelConfig(
                model=str(p / "model.int8.onnx"), voices=str(p / "voices.bin"), tokens=str(p / "tokens.txt"),
                data_dir=str(p / "espeak-ng-data")),
            num_threads=threads, provider="cpu")
    else:
        f = lambda n: str(p / n)
        model = s.OfflineTtsModelConfig(
            pocket=s.OfflineTtsPocketModelConfig(
                lm_flow=f("lm_flow.int8.onnx"), lm_main=f("lm_main.int8.onnx"), encoder=f("encoder.onnx"),
                decoder=f("decoder.int8.onnx"), text_conditioner=f("text_conditioner.onnx"),
                vocab_json=f("vocab.json"), token_scores_json=f("token_scores.json")),
            num_threads=threads, provider="cpu")
    config = s.OfflineTtsConfig(model=model, max_num_sentences=1)
    assert config.validate(), "invalid config"
    return s.OfflineTts(config)


def pocket_reference(cfg):
    import soundfile as sf
    wav, sr = sf.read(str(pack(cfg["pack"]) / "test_wavs" / f"{cfg['ref']}.wav"), dtype="float32")
    wav = wav if wav.ndim == 1 else wav[:, 0]
    return wav[: 10 * sr], sr  # cap at ten seconds so the two references cost the same to encode


def lead_silence(x, sr):
    hits = np.flatnonzero(np.abs(x) > SPEECH)
    return float(hits[0] / sr) if len(hits) else float("nan")


def worker(name, trial, threads, run_id, cycles=int(os.environ.get("BAKEOFF_CYCLES", 2))):
    def emit(**row):
        print(json.dumps(dict(run_id=run_id, threads=threads, name=name, trial=trial, **row)), flush=True)

    t0 = clock()
    import sherpa_onnx
    import_s = clock() - t0
    cfg = CONFIGS[name]
    rss_import = rss_mb()
    t0 = clock()
    tts = build(sherpa_onnx, cfg, threads)
    load_s = clock() - t0
    ref = None
    gen = None
    if cfg["kind"] == "pocket":
        ref, sr = pocket_reference(cfg)
        gen = sherpa_onnx.GenerationConfig()
        gen.reference_audio = ref
        gen.reference_sample_rate = sr
        gen.num_steps = 5
    emit(kind="load", sherpa=sherpa_onnx.__version__, import_s=import_s,
         load_s=load_s, rss_import_mb=rss_import, rss_loaded_mb=rss_mb(), sample_rate=tts.sample_rate,
         speakers=tts.num_speakers)
    save = AUDIO / name
    for cycle in range(cycles):
        for i, text in enumerate(LINES):
            chunks = []
            cpu0 = time.process_time()
            start = clock()

            def on_chunk(samples, progress):
                chunks.append(clock() - start)
                return 1

            audio = (tts.generate(text, gen, on_chunk) if gen is not None
                     else tts.generate(text, cfg["sid"] if "sid" in cfg else 0, 1.0, on_chunk))
            gen_s = clock() - start
            cpu_s = time.process_time() - cpu0
            x = np.asarray(audio.samples, dtype=np.float32)
            assert np.isfinite(x).all() and np.max(np.abs(x)) > 0.01, "silent or invalid output"
            dur = len(x) / audio.sample_rate
            lead = lead_silence(x, audio.sample_rate)
            emit(kind="synth", cycle=cycle, line=i, chars=len(text), gen_s=gen_s,
                 first_chunk_s=chunks[0] if chunks else None, chunks=len(chunks), audio_s=dur, rtf=gen_s / dur, cpu_s=cpu_s, cpu_rtf=cpu_s / dur,
                 lead_s=lead, onset_s=(chunks[0] if chunks else gen_s) + lead if chunks else gen_s + lead,
                 peak=float(np.max(np.abs(x))), rss_mb=rss_mb(), hwm_mb=rss_mb("VmHWM"))
            if trial == 0 and cycle == cycles - 1:
                import soundfile as sf
                save.mkdir(parents=True, exist_ok=True)
                sf.write(save / f"line{i}.wav", x, audio.sample_rate, subtype="PCM_16")
    emit(kind="end", hwm_mb=rss_mb("VmHWM"), ru_maxrss_mb=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)


def host():
    cpu = next(r.split(":", 1)[1].strip() for r in Path("/proc/cpuinfo").read_text().splitlines() if r.startswith("model name"))
    mem = next(int(r.split()[1]) for r in Path("/proc/meminfo").read_text().splitlines() if r.startswith("MemTotal"))
    return dict(cpu=cpu, ram_gib=round(mem / 2**20, 1), kernel=os.uname().release, load=os.getloadavg(),
                python=sys.version.split()[0], taskset=CPUSETS)


def run(trials, only, threads):
    run_id = uuid4().hex
    RESULTS.mkdir(exist_ok=True)
    names = [n for n in CONFIGS if not only or n in only]
    with (RESULTS / "raw.jsonl").open("a") as out:
        out.write(json.dumps(dict(kind="host", run_id=run_id, threads=threads, at=time.strftime("%FT%T%z"), **host())) + "\n")
        for trial in range(trials):
            for name in names:  # interleave configs so slow drift in machine load hits all of them
                py = ROOT / f"venv-{CONFIGS[name]['runtime']}/bin/python"
                load = os.getloadavg()[0]
                cmd = [str(py), "-I", str(Path(__file__).resolve()), "worker", name, str(trial), str(threads), run_id]
                proc = subprocess.run(cmd, capture_output=True, text=True, env={**os.environ, "ORBIT_BAKEOFF": str(ROOT)})
                if proc.returncode:
                    print(f"FAIL {name} trial {trial}: {proc.stderr[-400:]}", file=sys.stderr)
                    continue
                for row in proc.stdout.splitlines():
                    if row.startswith("{"):
                        d = json.loads(row)
                        d.update(load1_before=load, load1_after=os.getloadavg()[0])
                        out.write(json.dumps(d) + "\n")
                out.flush()
                print(f"ok {name} trial {trial}", flush=True)


def normalise(t):
    t = t.lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9' ]+", " ", t).split()


def edit_distance(a, b):
    d = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        prev, d[0] = d[0], i
        for j, y in enumerate(b, 1):
            prev, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, prev + (x != y))
    return d[-1]


def asr():
    import sherpa_onnx, soundfile as sf
    p = STT / "families/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.ok/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
    rec = sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(p / "encoder.int8.onnx"), decoder=str(p / "decoder.int8.onnx"), joiner=str(p / "joiner.int8.onnx"),
        tokens=str(p / "tokens.txt"), num_threads=2, model_type="nemo_transducer")
    out = []
    for d in sorted(AUDIO.glob("*")):
        errs = words = 0
        for i, text in enumerate(LINES):
            x, sr = sf.read(d / f"line{i}.wav", dtype="float32")
            s = rec.create_stream()
            s.accept_waveform(sr, x)
            rec.decode_stream(s)
            heard = s.result.text
            e = edit_distance(normalise(text), normalise(heard))
            errs += e
            words += len(normalise(text))
            out.append(dict(name=d.name, line=i, heard=heard, word_errors=e))
        out.append(dict(name=d.name, line="all", word_error_rate=errs / words))
    (RESULTS / "asr.jsonl").write_text("\n".join(json.dumps(r) for r in out) + "\n")


def pct(v, q):
    return float(np.percentile(v, q))


def trial_groups(rows):
    # Older workers wrote threads only on load and had no run ID. A repeated
    # (name, trial) in those data makes every unlabelled measurement ambiguous.
    legacy = {}
    groups = {}
    for row in rows:
        if row["kind"] != "load":
            continue
        name, trial, threads = row["name"], row["trial"], row["threads"]
        run_id = row.get("run_id")
        if run_id is None:
            if (name, trial) in legacy:
                raise ValueError(f"Ambiguous historical load for {name} trial {trial}")
            legacy[name, trial] = threads
        trials = groups.setdefault((name, threads, run_id), {})
        if trial in trials:
            raise ValueError(f"Duplicate load for {name} t{threads} run {run_id} trial {trial}")
        trials[trial] = [row]
    for row in rows:
        if row["kind"] not in ("synth", "end"):
            continue
        name, trial, run_id = row["name"], row["trial"], row.get("run_id")
        threads = row.get("threads")
        if run_id is None and threads is None:
            threads = legacy.get((name, trial))
        trials = groups.get((name, threads, run_id), {})
        if trial not in trials:
            raise ValueError(f"Missing matching load for {name} t{threads} run {run_id} trial {trial}")
        trials[trial].append(row)
    return groups


def summary():
    rows = [json.loads(l) for l in (RESULTS / "raw.jsonl").read_text().splitlines()]
    groups = trial_groups(rows)
    out = {}
    for (name, th, run_id), trials in groups.items():
        def select(kind):
            return [r for trial in trials.values() for r in trial if r["kind"] == kind]

        L, S, E = select("load"), select("synth"), select("end")
        label = f"{name} t{th}" + (f" run {run_id}" if run_id else "")
        cold = [r for r in S if r["cycle"] == 0 and r["line"] == 0]
        warm = [r for r in S if r["cycle"] >= 1]
        first_pass = [r for r in S if r["cycle"] == 0]
        g = lambda rs, k: [r[k] for r in rs if r[k] is not None]
        out[label] = dict(
            trials=len(L), sherpa=L[0]["sherpa"], sample_rate=L[0]["sample_rate"],
            load_s=[pct(g(L, "load_s"), 50), pct(g(L, "load_s"), 95)],
            cold_first_line_gen_s=[pct(g(cold, "gen_s"), 50), pct(g(cold, "gen_s"), 95)],
            cold_first_line_onset_s=[pct(g(cold, "onset_s"), 50), pct(g(cold, "onset_s"), 95)],
            warm_first_line_onset_s=[pct(g([r for r in warm if r["line"] == 0], "onset_s"), 50), pct(g([r for r in warm if r["line"] == 0], "onset_s"), 95)],
            warm_gen_s=[pct(g(warm, "gen_s"), 50), pct(g(warm, "gen_s"), 95)],
            warm_cpu_rtf=[pct(g(warm, "cpu_rtf"), 50), pct(g(warm, "cpu_rtf"), 95)],
            warm_rtf=[pct(g(warm, "rtf"), 50), pct(g(warm, "rtf"), 95)],
            warm_rtf_by_line=[pct(g([r for r in warm if r["line"] == i], "rtf"), 50) for i in range(5)],
            cold_pass_rtf=pct(g(first_pass, "rtf"), 50),
            lead_s_median=pct(g(warm, "lead_s"), 50),
            rss_loaded_mb=pct(g(L, "rss_loaded_mb"), 50), peak_rss_mb=[pct(g(E, "hwm_mb"), 50), pct(g(E, "hwm_mb"), 95)],
            audio_s_line=[round(float(np.median([r["audio_s"] for r in warm if r["line"] == i])), 2) for i in range(5)],
        )
    (RESULTS / "summary.json").write_text(json.dumps(out, indent=1))
    f = lambda v: f"{v[0]:.2f} / {v[1]:.2f}"
    wer = {}
    if (RESULTS / "asr.jsonl").exists():
        for l in (RESULTS / "asr.jsonl").read_text().splitlines():
            r = json.loads(l)
            if "word_errors" in r:
                wer[r["name"]] = wer.get(r["name"], 0) + r["word_errors"]
    # ASR is scored on the latest saved WAVs, which are named by voice alone.
    for name, _, _ in groups:
        if sum(key[0] == name for key in groups) > 1:
            wer.pop(name, None)
    md = ["| Config | Trials | Load s | Cold 1st line onset s | Warm RTF (wall) | Warm RTF (CPU time) | Warm gen s per line | Peak RSS MiB | ASR word errors /5 lines |", "|---|--:|--:|--:|--:|--:|--:|--:|--:|"]
    for k, v in out.items():
        md.append(f"| {k} | {v['trials']} | {f(v['load_s'])} | {f(v['cold_first_line_onset_s'])} | {f(v['warm_rtf'])} | {f(v['warm_cpu_rtf'])} | {f(v['warm_gen_s'])} | {v['peak_rss_mb'][0]:.0f} / {v['peak_rss_mb'][1]:.0f} | {wer.get(k.rsplit(' t', 1)[0], '')} |")
    (RESULTS / "summary.md").write_text("\n".join(md) + "\n")
    print("\n".join(md))


def samples():
    """Level-match every voice per line and join the five lines into one small Ogg file per config."""
    import soundfile as sf
    SAMPLES.mkdir(exist_ok=True)
    target = 10 ** (-23 / 20)
    for d in sorted(AUDIO.glob("*")):
        parts, sr0 = [], None
        for i in range(len(LINES)):
            x, sr = sf.read(d / f"line{i}.wav", dtype="float32")
            sr0 = sr0 or sr
            assert sr == sr0
            g = target / max(np.sqrt(np.mean(x**2)), 1e-6)
            g = min(g, 0.95 / max(np.max(np.abs(x)), 1e-6))
            parts += [x * g, np.zeros(int(0.45 * sr), dtype=np.float32)]
        sf.write(SAMPLES / f"{d.name}.ogg", np.concatenate(parts), sr0, format="OGG", subtype="VORBIS")


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "worker":
        worker(sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5] if len(sys.argv) > 5 else uuid4().hex)
    elif cmd == "run":
        a = sys.argv[2:]
        opt = lambda k, d: a[a.index(k) + 1] if k in a else d
        run(int(opt("--trials", 5)), set(filter(None, opt("--only", "").split(","))), int(opt("--threads", 2)))
    elif cmd == "asr":
        asr()
    elif cmd == "samples":
        samples()
    elif cmd == "summary":
        summary()
