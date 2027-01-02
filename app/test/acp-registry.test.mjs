import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { readRegistry } = await load("/src/core/providers/acp-registry.ts");

test("registry imports offer only pinned npm packages, never a program, environment or sign-in", () => {
  const entry = (spec, extra = {}) => ({
    name: "Agent", website: "file:///settings", distribution: { npx: { package: spec, args: ["one two", "$(date)", ""], ...extra } },
  });
  const found = readRegistry({ agents: [
    entry("@demo/agent@1.2.3"), null, { ...entry("pkg@1.0.0"), name: "unsafe\u202e" }, entry("pkg@1.0.0", { args: ["bad\0"] }), entry("/usr/bin/bash"), entry("pkg@latest"), entry("pkg@01.2.3"), entry("pkg@1.0.0-beta.tgz"),
    entry("pkg@1.2.3", { args: ["text\u202E"] }), entry("pkg@1.2.3", { env: { NODE_OPTIONS: "foo" } }),
    entry("pkg@1.2.3", { args: [true] }), entry("pkg@1.2.3", { args: Array(51).fill("ok") }),
  ] });
  assert.deepEqual(found, [{ name: "Agent", command: "@demo/agent@1.2.3", args: ["one two", "$(date)", ""] }]);
  assert.throws(() => readRegistry({ agents: "bad" }));
  assert.throws(() => readRegistry({ agents: [] }), /pinned/);
  assert.throws(() => readRegistry({ agents: Array(5001).fill(entry("a@1.0.0")) }), /5,000/);
});
