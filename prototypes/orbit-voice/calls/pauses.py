"""Callers who pause inside a sentence: does the Bot talk over them, and does it get the whole sentence? pauses.py <sentences> <gaps...>"""
import json, sys
from call import *

GAPS = [int(gap) for gap in sys.argv[2:]] or [200, 300, 400, 500, 700]
sentences = range(int(sys.argv[1]))
begin(6, recordings=[f"pause{gap}-{i}" for gap in GAPS for i in sentences])
speaker = Speaker()
for gap in GAPS:
    for sentence in sentences:
        speaker.skip()
        began = time.time()
        ended = say(f"pause{gap}-{sentence}")
        first, _ = speaker.reply()
        asked = [entry["said"] for entry in model(began) if entry["step"] == "asked"]
        print(json.dumps(dict(gap=gap, sentence=sentence, talked_over=first < ended, wait=round(first - ended, 2), requests=len(asked), text=asked[-1])), flush=True)
