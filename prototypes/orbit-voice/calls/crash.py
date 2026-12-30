"""Kills the app and its daemon in the middle of a call, starts the app again, and looks for the call in the chat."""
import json, sqlite3
from call import *

agentd = home / "agentd"


def tell(name, value):
    print(json.dumps({name: value}), flush=True)


def kinds():
    db = sqlite3.connect(f"file:{agentd}/agentd.sqlite?mode=ro", uri=True)
    return [kind for (kind,) in db.execute("SELECT kind FROM events WHERE kind LIKE 'call_%' ORDER BY seq")]


begin(6, recordings=["code", "thursday"])
speaker = Speaker()
say("code")
speaker.reply(quiet=2)
say("thursday")
words = agentd / "call-words.sqlite"
until("the words to be saved", lambda: b"Thursday" in words.read_bytes(), 40)
subprocess.run(["pkill", "-9", "-f", f"{os.environ['ORBIT_BIN']}$"])
subprocess.run(["pkill", "-9", "-f", os.environ["ORBIT_AGENTD"]])
time.sleep(1)
tell("the words survived the crash", b"Thursday" in words.read_bytes())
tell("call events after the crash", kinds())
with (home / "app2.log").open("w") as log:
    subprocess.Popen([os.environ["ORBIT_BIN"]], env={**os.environ, "PATH": f"{home}/bin"}, stdout=log, stderr=log)
until("the report", lambda: "call_report" in kinds())
until("the chat to open again", lambda: is_blue(BUTTON))
time.sleep(4)
shot("again")
tell("call events after the restart", kinds())
tell("the words are gone", b"Thursday" not in words.read_bytes())
