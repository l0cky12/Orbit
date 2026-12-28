"""Compare first-sentence readiness with the full Skydocked prompt, offline and without tool execution."""

import urllib.request, re, shutil, subprocess
from concurrent.futures import ThreadPoolExecutor
from turns import server, fixtures
from voices import lab, out, engine, json, clock, np


def run():
    assert {line.split(":")[0].strip() for line in open("/proc/net/dev") if ":" in line} == {"lo"}
    root = lab / "orbit"
    shutil.copyfile(out.parent / "prefix.test.ts.txt", root / "test/prefix.test.ts")
    subprocess.run(["npm", "test", "--", "test/prefix.test.ts"], cwd=root, check=True)
    body = json.loads((root / "test/prefix-input.json").read_text())
    assert body["messages"][-1]["role"] == "user" and fixtures[0] in body["messages"][-1]["content"]
    synth = engine("kokoro")
    synth("Ready.")

    def render(text):
        y, sr = synth(text)
        return clock(), float(np.flatnonzero(abs(y) > 0.015)[0]) / sr

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def reply(url, text, cap):
        messages = body["messages"][:-1] + [
            dict(role="user", content=body["messages"][-1]["content"].replace(fixtures[0], text))
        ]
        payload = dict(body, messages=messages, temperature=0, seed=17, max_tokens=cap)
        req = urllib.request.Request(
            url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}
        )
        with opener.open(req, timeout=90) as res:
            for line in res:
                if not line.startswith(b"data: "):
                    continue
                if line.strip() == b"data: [DONE]":
                    break
                d = json.loads(line[6:])
                if d["choices"]:
                    delta = d["choices"][0]["delta"]
                    assert not delta.get("tool_calls")
                    if delta.get("content"):
                        yield delta["content"]

    with (out / "prefix-pairs.jsonl").open("w") as log, ThreadPoolExecutor(1) as pool:
        for trial in range(12):
            warm = trial % 4 in (1, 2)
            with server("4b", 4, 16384) as (url, _):
                pre = clock()
                if warm:
                    list(reply(url, "Ready.", 1))
                prep = clock() - pre
                for i in range(1):
                    start = clock()
                    answer = ""
                    job = None
                    for s in reply(url, fixtures[i], 256):
                        if not answer:
                            first = clock() - start
                        answer += s
                        match = re.search(r"[.!?](?=\s)|:\s*\n", answer)
                        if not job and match:
                            phrase = answer[: match.end()].strip()
                            job = pool.submit(render, phrase)
                    complete = clock() - start
                    if not job:
                        phrase = answer
                        job = pool.submit(render, answer)
                    end, lead = job.result()
                    row = dict(
                        trial=trial,
                        prepared=warm,
                        prep=prep if warm else 0,
                        i=i,
                        tools=len(body["tools"]),
                        token=first,
                        full=complete,
                        speech=end - start + lead,
                        phrase=phrase,
                        reply=answer,
                    )
                    print(json.dumps(row), file=log, flush=True)
                    print(warm, i, prep, first, complete, end - start + lead, phrase, flush=True)
            shutil.copyfile(lab / "4b-16384.log", lab / f"prefix-pair-{trial}.log")


if __name__ == "__main__":
    run()
