// Run after fixtures.py from app/ with Node 24+.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { previewOffice } from "../../src/core/attachments/office.ts";

const names = ["docx", "xlsx", "pptx"].map(ext => "node_modules/office-samples/sample." + ext);
const hashes = () => names.map(path => createHash("sha256").update(readFileSync(path)).digest("hex"));
const before = hashes();
const files = names.map(path => new File([readFileSync(path)], path));
const times = [];
for (let i = 0; i <= 10; i++) {
  const start = performance.now();
  const rows = [];
  for (const file of files) rows.push(...(await previewOffice(file)).rows);
  if (i) times.push(performance.now() - start);
  assert.deepEqual(rows.map(r => [r.location, r.text]), [
    ["Paragraph 1", "Lighthouse 72"], ["Table 1 row 1", "Harbor 46"],
    ["Cargo!B3", "Maple 93"], ["Cargo!D7", "Cedar 18"],
    ["Slide 1", "North 51"], ["Slide 2", "South 29"],
  ]);
}
assert.deepEqual(hashes(), before);
times.sort((a,b) => a-b);
console.log("Median ms", (times[4] + times[5]) / 2, "Peak KiB", process.resourceUsage().maxRSS);
const { build } = await import("vite");
const { output } = await build({
  configFile: false, logLevel: "silent",
  build: { write: false, minify: true, rolldownOptions: {
    input: "src/core/attachments/office.ts", preserveEntrySignatures: "strict",
  } },
});
console.log("Standalone JS bytes", Buffer.byteLength(output[0].code));
