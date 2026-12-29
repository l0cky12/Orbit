"""One whole call: facts, an interruption, hang-up, the line and report in the chat, and a typed question that needs the call."""
import json, sqlite3, struct
from call import *

agentd = home / "agentd"


def files_with(phrase):
    found = []
    for path in home.rglob("*"):
        if path.is_file() and not path.is_symlink() and "voice-models" not in path.parts and path.name not in ("model.jsonl", "last-request.json") and path.stat().st_size < 50_000_000:
            data = path.read_bytes()
            if phrase.encode() in data or phrase.encode("utf-16-le") in data:
                found.append(str(path.relative_to(home)))
    return found


def events():
    db = sqlite3.connect(f"file:{agentd}/agentd.sqlite?mode=ro", uri=True)
    return [json.loads(body) for (body,) in db.execute("SELECT body FROM events ORDER BY seq")]


def tell(name, value):
    print(json.dumps({name: value}), flush=True)


begin(6)
speaker = Speaker()
for name in ["phrase", "code", "thursday", "friday", "cake"]:
    speaker.skip()
    say(name)
    speaker.reply()
# The words must be findable while they exist. Otherwise finding nothing later would prove nothing.
PHRASE = "walrus"
tell("files with the phrase during the call", files_with(PHRASE))

# Interrupt an answer and time how long the voice goes on.
speaker.skip()
say("pack")
for at, loud in speaker.blocks(20):
    if loud:
        break
time.sleep(0.6)
sound = pcm("stop")
before = len(starts())
(home / "queued").write_bytes(sound)
(home / "queued").rename(home / "next.pcm")
while len(starts()) == before:
    time.sleep(0.002)
quiet = next(at for at in range(0, len(sound), 320) if max(map(abs, struct.unpack("<160h", sound[at : at + 320]))) > LOUD) / 32000
began = starts()[before] + quiet
last = None
for at, loud in speaker.blocks(1.2):
    if loud and at < began + 0.9:
        last = at
tell("voice stopped after the caller began, seconds", round(last - began, 3) if last and last > began else 0)
time.sleep(4)
shot("talking")
click(CALL)
time.sleep(2.5)
shot("ended")
kinds = [event["kind"] for event in events()]
tell("chat events about calls", [kind for kind in kinds if kind.startswith("call_")])
tell("saved messages with words", [event for event in events() if event.get("text") and event["kind"] == "turn_started"])
tell("files with the phrase after the report", files_with(PHRASE))
click((813, 93))
time.sleep(1.5)
shot("report")
subprocess.run(["xdotool", "key", "Escape"], check=True)
time.sleep(0.5)
subprocess.run(["xdotool", "mousemove", "700", "782", "click", "1", "type", "--delay", "5", "When is the party?"], check=True)
subprocess.run(["xdotool", "key", "Return"], check=True)
until("the typed message to show", lambda: is_blue((1020, 141)), 40)
tell("the typed message shows in the chat", True)
time.sleep(3)
shot("typed")
request = model(0)[-1]
tell("the typed request held the call", (home / "last-request.json").read_text().count("voice_calls") > 0)
