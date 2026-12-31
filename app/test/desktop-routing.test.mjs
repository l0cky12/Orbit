import assert from "node:assert/strict";
import { test } from "node:test";
import { corpus } from "./desktop/evaluate.mjs";
import { desktopRoute, linuxLaunch } from "../src/core/desktop-intent.ts";

test("direct chat drafts route without consulting a provider", () => {
  const rows = [...corpus("examples.txt"), ...corpus("held-out.txt")];
  assert.ok(new Set(rows.map(([text]) => text)).size >= 150);
  for (const [text, kind] of rows) assert.equal(desktopRoute(text).kind, kind, text);
});

test("Linux launches only the requested app, never an argument or a second copy on focus", () => {
  assert.equal(linuxLaunch("Open the file manager and show Downloads"), "Files");
  assert.equal(linuxLaunch("Switch to Calculator"), undefined);
  assert.equal(linuxLaunch("Use Computer Use to open a text editor"), "Editor");
  assert.equal(linuxLaunch("Open Calculator --version"), undefined);
});

test("questions, quoted examples and deferred instructions never authorize control", () => {
  for (const text of [
    "Open Calculator, but ask me first", "Open Calculator, but only after I confirm",
    "Click the button to continue — is this grammatically correct?",
    "In Calculator, what does CE mean?", "Click the button — translate this to Spanish",
    "Open the file manager, but only if I say yes", "Open Calculator, not yet",
    "Write a script to open Notepad", "Open Notepad, but wait for me",
    "Please don't actually launch Calculator", "Click the blue button is an example",
  ]) assert.equal(desktopRoute(text).kind, "chat", text);
  assert.equal(linuxLaunch("Open the Spotify app"), "Spotify");
  assert.equal(linuxLaunch("Open the Calculator app"), "Calculator");
  assert.equal(linuxLaunch("Open Discord"), "Discord");
  assert.equal(linuxLaunch("Open the Files app"), "Files");
  assert.equal(desktopRoute("Open a text editor").program, "Notepad");
});
