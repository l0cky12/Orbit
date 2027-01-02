import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
const { serviceDetails, readDiagnostics } = await load("/src/components/dialogs/computer-status.ts");
const { looksPrivate, describeDetails, hasHiddenCharacters, isEmail, reportText, trimLog, VERSION } = await load("/src/core/bug-report.ts");

const diagnostics = (patch = {}) => readDiagnostics(async () => JSON.stringify({
  skydockedVersion: "0.1.0",
  nodeVersion: "v24.22.1",
  os: { platform: "linux", name: "Personal OS", kernel: "private-build", arch: "x64" },
  daemon: { state: "running", home: "/home/person", workspace: "/my/project", provider: "claude-cli", config: "readable" },
  bwrap: { available: true },
  log: { path: "/private", entries: [{ level: "error", message: "private conversation", error: "token=private" }] },
  ...patch,
}));

test("agentd adds only its state, its settings and the kind of the model service", async () => {
  assert.deepEqual(serviceDetails(await diagnostics()), { provider: "claude-cli", daemon: "running", config: "readable" });
  const daemon = { home: "/home/person", state: "stopped", provider: null };
  assert.deepEqual(serviceDetails(await diagnostics({ daemon: { ...daemon, config: "missing" } })), { provider: "built-in", daemon: "stopped", config: "missing" });
  assert.deepEqual(serviceDetails(await diagnostics({ daemon: { ...daemon, config: "invalid" } })), { daemon: "stopped", config: "invalid" });
  const windows = { platform: "win32", name: null, kernel: "10.0.26200", arch: "x64" };
  assert.equal(serviceDetails(await diagnostics({ os: windows })).system, "Windows 10.0.26200");
});

test("unexpected text and a failed collection stay out of a report", async () => {
  const details = serviceDetails(await diagnostics({
    os: { arch: "private", platform: "win32", kernel: "private build" },
    daemon: { state: "private", config: "private", home: "private", provider: "https://private" },
  }));
  assert.deepEqual(details, { daemon: "unknown", config: "invalid" });
  assert.deepEqual(serviceDetails(await readDiagnostics(async () => { throw new Error("private path"); })), {});
});

test("the number of a nightly build is a version, and other labels are not", () => {
  for (const version of ["0.2.2", "0.2.2-nightly.20261231.115"]) assert.equal(VERSION.test(version), true, version);
  for (const version of ["", "0.2", "0.2.2-alice", "0.2.2-nightly.alice.1", "v0.2.2"]) assert.equal(VERSION.test(version), false, version);
});

test("the report reads as text with the words of the user first, and says which facts are missing", () => {
  const text = reportText({
    id: "x", description: "It broke.", steps: "Open it.", email: "sam@example.com", log: "System\n\nLog\nline\n",
    diagnostics: { version: "0.2.0", package: "deb", platform: "linux", system: "Debian 13", desktop: "GNOME", session: "wayland", home: true },
  });
  assert.equal(text, "Skydocked problem report\n\nWhat went wrong\nIt broke.\n\nSteps\nOpen it.\n\nReply to\nsam@example.com\n\nFacts\n" +
    "Skydocked: 0.2.0, .deb package\nSystem: Debian 13\nDesktop: GNOME, Wayland\nUses Skydocked Home: yes\nDefault model service: not available\n" +
    "Service: not available\nSettings: not available\nSandbox: not available\n\nSystem\n\nLog\nline\n");
  assert.equal(describeDetails({})[0], "Skydocked: unknown version");
});

test("a long log keeps its head and its newest lines within the limit", () => {
  const head = "System\nSkydocked: 0.2.0\n\nLog, 900 lines, oldest first, times in UTC\n";
  const log = head + Array.from({ length: 900 }, (_, line) => `line ${line} …`).join("\n") + "\n";
  const short = trimLog(log, 1000);
  assert.ok(new TextEncoder().encode(short).length <= 1000);
  assert.ok(short.startsWith(`${head}(older lines left out)\nline `));
  assert.ok(short.endsWith("line 898 …\nline 899 …\n"));
  assert.equal(trimLog(log), log);
  assert.ok(trimLog("x".repeat(2000), 1000).length <= 1000, "one endless line");
});

test("an email address is checked for its shape only", () => {
  for (const email of ["sam@example.com", "s.o+tag@mail.example.co"]) assert.equal(isEmail(email), true, email);
  for (const email of ["sam", "sam@example", "sam @example.com", "a@b.co, c@d.co", "<a@b.co>"]) assert.equal(isEmail(email), false, email);
});

test("warn before sending common pasted credentials without blocking a description of a sign-in problem", () => {
  for (const text of ["ghp_1234567890abcdef", "Bearer example123", "Authorization: Bearer example", "a".repeat(64), "api_key=example", '"password": "example"', "-----BEGIN RSA PRIVATE KEY-----",
    "Basic dXNlcjpwYXNz", "Cookie: sid=abc123", "token: ab12CDE", "npm_0123456789abcdefghijklmnopqrstuvwxyz"]) {
    assert.equal(looksPrivate(text), true, text);
  }
  for (const text of ["My password reset keeps timing out after sign-in.", "Basic functionality is broken", "The basic settings screen crashes",
    "Cookie: banner never closes", "token: expired after restart", "The secret: nothing happens", "Setting npm_config_registry_override breaks install",
    "Basic Settings page crashes", "After update: token: expired.", "Error says password: incorrect",
    "credentials: missing after restart", "Authorization: denied when opening Gmail", "Login fails with Bearer tokens disabled"]) {
    assert.equal(looksPrivate(text), false, text);
  }
});

test("pasted direction marks and control characters are flagged, ordinary multilingual text is accepted", () => {
  assert.equal(hasHiddenCharacters("Start\u200f over"), true);
  assert.equal(hasHiddenCharacters("Error\u0000"), true);
  assert.equal(hasHiddenCharacters("خطأ\n\tשגיאה"), false);
});
