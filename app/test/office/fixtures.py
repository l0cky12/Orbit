"""Run from app/ with python-docx, openpyxl and python-pptx installed."""
from pathlib import Path
from time import perf_counter
from statistics import median
import ctypes
import sys
from docx import Document
from openpyxl import Workbook, load_workbook
from pptx import Presentation

out = Path("node_modules/office-samples")
out.mkdir(exist_ok=True)
word, book, deck = [out / ("sample." + ext) for ext in ("docx", "xlsx", "pptx")]
doc = Document()
doc.add_paragraph("Lighthouse 72")
doc.add_table(1, 1).cell(0, 0).text = "Harbor 46"
doc.save(word)
wb = Workbook()
wb.active.title = "Cargo"
wb.active["B3"], wb.active["D7"] = "Maple 93", "Cedar 18"
wb.save(book)
slides = Presentation()
for title in ["North 51", "South 29"]:
    slides.slides.add_slide(slides.slide_layouts[5]).shapes.title.text = title
slides.save(deck)

def read():
    d = Document(word)
    w = load_workbook(book)
    p = Presentation(deck)
    return [
        *[(f"Paragraph {i}", para.text) for i, para in enumerate(d.paragraphs, 1)],
        *[(f"Table {t} row {i}", " | ".join(c.text for c in row.cells))
          for t, table in enumerate(d.tables, 1) for i, row in enumerate(table.rows, 1)],
        *[(s.title + "!" + c.coordinate, c.value) for s in w for row in s for c in row if c.value],
        *[(f"Slide {i}", slide.shapes.title.text) for i, slide in enumerate(p.slides, 1)],
    ]

print(read())
times = []
for _ in range(10):
    start = perf_counter()
    read()
    times.append((perf_counter() - start) * 1000)
print("Median ms", median(times))
if sys.platform == "win32":
    counters = (ctypes.c_size_t * 12)()
    ctypes.windll.psapi.GetProcessMemoryInfo(ctypes.c_void_p(-1), ctypes.byref(counters), ctypes.sizeof(counters))
    print("Peak working set bytes", counters[1])
