import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { markdown } = await load("/src/components/markdown.ts");
const header = "| Name | Price |";

test("pipe-prefixed lines stay text while streaming unless the delimiter matches the header", () => {
  assert.equal(markdown(header), `<p>${header}</p>`);
  for (const next of ["| Ada | $5 |", "| --- |", "| --- | text |", "| -- | : |"]) {
    assert.equal(markdown(`${header}\n${next}`), `<p>${header}<br>${next}</p>`);
  }
  const table = `${header}\n| :--- | ---: |  `;
  assert.match(markdown(table), /<table>.*<th>Name<\/th><th>Price<\/th>/);
  assert.match(markdown(`${table}\n| Ada | $5 |`), /<td>Ada<\/td><td>\$5<\/td>/);
});

test("a streamed table becomes a table only when the delimiter has the header's column count", () => {
  const row = cells => "| " + cells.join(" | ") + " |";
  for (let width = 2; width <= 8; width++) {
    const names = Array.from({ length: width }, (_, i) => "Column " + i);
    for (let count = 1; count <= width + 1; count++) {
      const delimiter = row(Array(count).fill("---"));
      const source = row(names) + "\n" + delimiter;
      const html = markdown(source);
      assert.equal(html.includes("<table>"), count === width, source);
      for (const name of names) assert.ok(html.includes(name), html);
    }
  }
});
