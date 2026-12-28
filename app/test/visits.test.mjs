import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { Visits } = await load("/src/ui/visits.ts");

test("visits skip deleted and repeated Bots in both directions and reset with Skydocked", () => {
  const visits = new Visits();
  const present = new Set(["a", "b", "c"]);
  for (const bot of ["a", "b", "gone", "b"]) visits.leave(bot);
  assert.equal(visits.step(-1, "c", present), "b");
  assert.equal(visits.step(-1, "b", present), "a");
  assert.equal(visits.step(-1, "a", present), undefined);
  present.delete("b");
  assert.equal(visits.step(1, "a", present), "c");
  visits.clear();
  assert.equal(visits.step(-1, "c", present), undefined);
  assert.equal(visits.step(1, "c", present), undefined);
});

test("the trail is bounded, and changing course drops the old forward path", () => {
  const visits = new Visits();
  const ids = Array.from({ length: 102 }, (_, n) => String(n));
  for (const id of ids.slice(0, -1)) visits.leave(id);
  const present = new Set(ids);
  for (let n = 101; n > 1; n--) assert.equal(visits.step(-1, String(n), present), String(n - 1));
  assert.equal(visits.step(-1, "1", present), undefined);
  visits.leave("1");
  assert.equal(visits.step(1, "0", present), undefined);
});
