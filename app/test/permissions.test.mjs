import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("the shell lets a window run every command the page asks for", async () => {
  const asked = [...(await read("app/src/native/bridge.ts")).matchAll(/invoke<.+>\("(\w+)"/g)].map(([, name]) => name);
  const registered = [...(await read("src-tauri/build.rs")).matchAll(/^ {4}"(\w+)",$/gm)].map(([, name]) => name);
  const files = await readdir(new URL("src-tauri/capabilities/", root));
  const allowed = (await Promise.all(files.map((name) => read(`src-tauri/capabilities/${name}`)))).flatMap((text) => JSON.parse(text).permissions);

  assert.ok(asked.includes("save_attachment"));
  assert.deepEqual(asked.filter((name) => !registered.includes(name)), [], "missing from COMMANDS in src-tauri/build.rs");
  assert.deepEqual(asked.filter((name) => !allowed.includes(`allow-${name.replaceAll("_", "-")}`)), [], "missing from src-tauri/capabilities");
});
