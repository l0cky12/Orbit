"""Click through a list of x,y points and save a screenshot after each. Finds where the controls are."""
import subprocess, sys, time
from pathlib import Path
home = Path.home()
time.sleep(7)
def shot(name): subprocess.run(["import", "-window", "root", str(home / f"{name}.png")], check=True)
shot("0")
for n, point in enumerate(sys.argv[1:], 1):
    x, y = point.split(",")
    subprocess.run(["xdotool", "mousemove", x, y, "click", "1"], check=True)
    time.sleep(2.5)
    shot(str(n))
