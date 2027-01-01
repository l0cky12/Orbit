import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
const { firstView, parseView, withTelemetry } = await load("/src/ui/state.ts");
const reopened = (prefs) => parseView(JSON.parse(JSON.stringify({ ...firstView, prefs }))).prefs;

test("reports are off at first, and in settings that were saved before the switch existed", () => {
  assert.equal("telemetryId" in firstView.prefs, false);
  assert.equal("telemetryId" in reopened(firstView.prefs), false);
});

test("turning reports on makes a random version 4 id that survives a restart", () => {
  const on = withTelemetry(firstView.prefs, true);
  assert.match(on.telemetryId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(reopened(on), on);
});

test("turning reports off deletes the id, and turning them on again makes a new one", () => {
  const on = withTelemetry(firstView.prefs, true);
  const off = withTelemetry(on, false);
  assert.deepEqual(off, firstView.prefs);
  assert.notEqual(withTelemetry(off, true).telemetryId, on.telemetryId);
});
