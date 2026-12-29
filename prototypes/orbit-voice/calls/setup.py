"""Write a throwaway profile: one Bot, a chat model, local recognition and the Kokoro voice."""
import json, os, stat
from pathlib import Path

lab, home = Path(os.environ["LAB"]), Path.home()
data = home / "data/io.github.l0cky12.Orbit"
models = data / "voice-models"
models.mkdir(parents=True)
(data / "documents").mkdir()
folders = {
    "parakeet-v3": ("sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", "models/orbit-parakeet"),
    "moonshine-tiny": ("sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27", "models/moon"),
}
for folder, source in folders.values():
    (models / folder).symlink_to(lab / source)
runtime = models / "sherpa-onnx"
(runtime / "bin").mkdir(parents=True)
(runtime / "lib").symlink_to(lab / "desk/sherpa-onnx/lib")
# Logs when each recognizer process starts and ends, for the per-stage timings.
program = runtime / "bin/sherpa-onnx-offline"
program.write_text(f'#!/bin/bash\necho start $EPOCHREALTIME >>"{home}/asr.log"\n"{lab}/desk/sherpa-onnx/bin/sherpa-onnx-offline" "$@"\ncode=$?\necho end $EPOCHREALTIME >>"{home}/asr.log"\nexit $code\n')
program.chmod(program.stat().st_mode | stat.S_IXUSR)
# The app refuses links here.
for pack in ("kokoro", "piper"):
    voice = data / pack
    voice.mkdir()
    os.system(f'cp -al "{lab}/packs/x/." "{voice}/" 2>/dev/null || cp -a "{lab}/packs/x/." "{voice}/"')
offline = os.environ.get("OFFLINE_MODEL")
prefs = dict(
    accent="Bot color", density="cozy", language="Follow system", spelling=True, wordWrap=True, modifierSend=False, chatShortcut=False,
    login=False, voiceOnPoint=False, tray=False, notify=False, sound=False, autoUpdate=False, reads=True, writes=False,
    offlineCalls=bool(offline), speech="kokoro", voicePack=os.environ.get("VOICE_PACK", "kokoro"),
    voice=dict(engine="local", model=os.environ["RECOGNIZER"], modelPath="", whisperPath="", serverUrl="", serverModel="", language="en", microphones=[]),
)
view = dict(theme="dark", compact=False, details=False, selected="chief-of-staff", tab="activity", sort=dict(by="Date", order="Descending", group="Time"), drafts={}, hiddenSuggestions=[], prefs=prefs)
(data / "documents/orbit.json").write_text(json.dumps(dict(version=1, value=dict(view=view))))
agentd = home / "agentd"
agentd.mkdir(exist_ok=True)
(agentd / "config.json").write_text(json.dumps(dict(port=0, provider=dict(kind="ollama" if offline else "openai-compatible", baseURL="http://127.0.0.1:19675/v1", model=offline or "fixture"))))
