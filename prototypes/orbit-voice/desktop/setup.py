import json, os, pathlib

P = pathlib.Path
home = P(os.environ["HOME"])
d = home / "data/io.github.l0cky12.Orbit"
docs = d / "documents"
docs.mkdir(parents=True, exist_ok=True)
models = d / "voice-models"
models.mkdir(exist_ok=True)
scenario = os.environ["SCENARIO"]
assert scenario in ("approval", "interrupt", "parakeet-v3", "moonshine-tiny", "dictation")
for dest, src in [
    ("sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27", P(os.environ["LAB"]) / "models/moon"),
    ("sherpa-onnx", P(os.environ["LAB"]) / "desk/sherpa-onnx"),
    ("sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", P(os.environ["LAB"]) / "models/orbit-parakeet"),
]:
    if not (models / dest).exists():
        (models / dest).symlink_to(src)
v = dict(
    theme="dark",
    compact=False,
    details=False,
    selected="chief-of-staff",
    tab="activity",
    sort=dict(by="Date", order="Descending", group="Time"),
    drafts={},
    hiddenSuggestions=[],
    prefs=dict(
        accent="Bot color",
        density="cozy",
        language="Follow system",
        spelling=True,
        wordWrap=True,
        modifierSend=False,
        chatShortcut=False,
        login=False,
        voiceOnPoint=False,
        tray=False,
        notify=False,
        sound=False,
        autoUpdate=False,
        reads=True,
        writes=False,
        offlineCalls=scenario not in ("approval", "interrupt"),
        speech="kokoro",
        voice=dict(
            engine="local",
            model="parakeet-v3" if scenario in ("approval", "interrupt", "dictation") else scenario,
            modelPath="",
            whisperPath="",
            serverUrl="",
            serverModel="",
            language="en",
            microphones=[],
        ),
    ),
)
(config := home / "agentd").mkdir(exist_ok=True)
provider = (
    dict(kind="openai-compatible", baseURL="http://127.0.0.1:19675/v1", model="fixture")
    if scenario in ("approval", "interrupt")
    else dict(kind="ollama", baseURL="http://127.0.0.1:11434/v1", model="orbitq")
)
settings = dict(port=0, provider=provider)
if scenario == "dictation":
    model = "qwen3:1.7b"
    provider["model"] = model
    settings["googleKeepAliveDays"] = 0
    v["prefs"]["cleanup"] = dict(
        on=True, instructions="builtin", custom="", cue="scratch that",
        model=dict(provider="ollama", model=model, name=model),
    )
    (home / "dictation-fixture").touch()
    (docs / "dictation-fixture.json").write_text("true")
(docs / "orbit.json").write_text(json.dumps(dict(version=1, value=dict(view=v))))
(config / "config.json").write_text(json.dumps(settings))
