import os, sys, time, array

with open(os.path.expanduser("~/sink.raw"), "wb") as out:
    while block := sys.stdin.buffer.read(480):
        print(time.time(), out.tell(), max(map(abs, array.array("h", block))), flush=True)
        out.write(block)
