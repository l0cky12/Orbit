"""Replay synthetic questions through local recognition, chat and synthesis."""

from voices import cache, lab, engine, out, clock, json, np, sf, sys, resource
from recognize import recognizer, read
import subprocess, socket, re, urllib.request, contextlib, threading, os
from concurrent.futures import ThreadPoolExecutor

fixtures = [
    "I have a dog named Pepper. What should I pack for a walk?",
    "What was my dog's name?",
    "What if it starts raining?",
    "How do I dry her paws when we get back?",
]


@contextlib.contextmanager
def server(size, threads, context=2048):
    base = cache / "voice-cleanup-lab"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    cmd = [
        str(base / "src/llama-build/bin/llama-server"),
        "-m",
        str(base / f"llm/qwen3-{size}.gguf"),
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
        "-ngl",
        "99" if size == "4b" else "0",
        "-t",
        str(threads),
        "-c",
        str(context),
        "-np",
        "1",
        "--jinja",
    ]
    if size == "4b":
        cmd += ["--device", os.environ.get("ORBIT_GPU", "Vulkan1"), "-lv", "4"]
    t = clock()
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as proc:
        ready = threading.Event()

        def logs():
            with (lab / f"{size}-{context}.log").open("w") as log:
                for line in proc.stdout:
                    print(line, file=log, flush=True, end="")
                    if "listening" in line.lower():
                        ready.set()
                ready.set()

        thread = threading.Thread(target=logs, daemon=True)
        thread.start()
        try:
            if not ready.wait(55) or proc.poll() is not None:
                raise RuntimeError("See server log")
            yield f"http://127.0.0.1:{port}/v1/chat/completions", clock() - t
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
            thread.join(3)


def answer(url, history):
    body = dict(
        messages=history,
        stream=True,
        max_tokens=64,
        temperature=0,
        seed=17,
        chat_template_kwargs={"enable_thinking": False},
    )
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=40) as res:
        for line in res:
            if not line.startswith(b"data: "):
                continue
            if line.strip() == b"data: [DONE]":
                break
            data = json.loads(line[6:])
            if data["choices"]:
                text = data["choices"][0]["delta"].get("content")
                if text:
                    yield text


def run(mode, n):
    small = mode.startswith("small")
    size, threads, asr, tts = (
        ("0.6b", 2, "tiny", "piper") if small else ("1.7b", 4, "parakeet", "kokoro")
    )
    if mode == "small-plus":
        asr = "parakeet"
    if mode == "small-tuned":
        asr = "tuned"
    if mode in ("gpu-live", "rtx-live"):
        size = "4b"
    if mode == "compact-live":
        size, threads = "0.6b", 2
    if mode == "moon-live":
        size, threads, asr = "0.6b", 2, "moon"
    files = [lab / f"question{i}.wav" for i in range(len(fixtures))]
    if not all(f.exists() for f in files):
        speak = engine("piper")
        for file, line in zip(files, fixtures):
            sf.write(file, *speak(line))
        del speak
    with (
        server(size, threads) as (url, startup),
        (out / f"turns-{mode}.jsonl").open("w") as log,
        ThreadPoolExecutor(1) as pool,
    ):
        decode = recognizer(asr, threads)
        speak = engine(tts)

        def render_first(phrase):
            started = clock()
            samples, rate = speak(phrase)
            return samples, rate, started, clock()

        for i in range(n + 1):
            j = max(i - 1, 0) % len(files)
            if j == 0:
                history = [
                    dict(
                        role="system",
                        content="You are a friendly voice assistant. Reply in two short sentences. No lists or markup.",
                    )
                ]
            audio = read(files[j])
            start = clock()
            transcript = decode(audio)
            assert transcript
            recognized = clock()
            history.append(dict(role="user", content=transcript))
            text = ""
            token = sentence = None
            job = None
            for piece in answer(url, history):
                text += piece
                if token is None and text.strip():
                    token = clock()
                match = re.search(r"[.!?](?=\s)", text)
                if sentence is None and match:
                    sentence = clock(), text[: match.end()].strip()
                    if mode.endswith("-live"):
                        job = pool.submit(render_first, sentence[1])
            end = clock()
            assert text.strip() and token
            history.append(dict(role="assistant", content=text))
            boundary, phrase = sentence or (end, text.strip())
            x, sr, t, ready = job.result() if job else render_first(phrase)
            render = ready - t
            assert len(x) > 0
            if i in range(1, 5):
                sf.write(out / f"{mode}-reply-{j}.wav", x, sr)
            row = dict(
                i=i,
                profile=mode,
                server=startup,
                question=j,
                heard=transcript,
                answer=text,
                phrase=phrase,
                asr=recognized - start,
                token=token - recognized,
                first=boundary - recognized,
                whole=end - recognized,
                render=render,
                early=boundary - start + render,
                late=end - start + render,
                clip=len(x) / sr,
                ready=ready - start,
                overlap=bool(job),
                parent_peak_mib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
            )
            print(json.dumps(row), file=log, flush=True)
            if i <= 1:
                print(row, flush=True)
    print("server peak MiB", resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024)


if __name__ == "__main__":
    run(sys.argv[1], int(sys.argv[2]))
