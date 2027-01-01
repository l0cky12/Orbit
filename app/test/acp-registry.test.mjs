import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { registryEntries } = await load("/src/core/providers/acp-registry.ts");

test("registry imports only reviewable, pinned npm commands, without credentials or injected configuration", () => {
  const entry = (spec, extra = {}) => ({ name: "Example", distribution: { npx: { package: spec, args: ["two words", ""], ...extra } } });
  const entries = registryEntries({ agents: [
    null, entry("pkg@latest"), entry("/tmp/script"), entry("a@1.0.0", { args: ["bad\0"] }),
    entry("a@1.0.0", { env: { DO_NOT_COPY: "fixture" } }), entry("@scope/pkg@1.0.0"),
  ] });
  assert.deepEqual(entries, [{ name: "Example", command: "@scope/pkg@1.0.0", args: ["two words", ""] }]);
  assert.throws(() => registryEntries({ agents: [] }), /pinned/);
  assert.throws(() => registryEntries({ agents: Array(5001).fill(entry("a@1.0.0")) }), /5,000/);
});
