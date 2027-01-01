import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
const { publicDetails, readDiagnostics } = await load("/src/components/dialogs/computer-status.ts");
const { looksPrivate, describeDetails, hasHiddenCharacters } = await load("/src/core/bug-report.ts");

const diagnostics = (patch = {}) => readDiagnostics(async () => JSON.stringify({
  skydockedVersion: "0.1.0",
  nodeVersion: "v24.22.1",
  os: { platform: "linux", name: "Personal OS", kernel: "private-build", arch: "x64" },
  daemon: { state: "running", home: "/home/person", workspace: "/my/project", provider: "private", config: "readable" },
  bwrap: { available: true },
  log: { path: "/private", entries: [{ level: "error", message: "private conversation", error: "token=private" }] },
  ...patch,
}));

test("only reviewed technical facts survive, with the installed app version instead of the daemon version", async () => {
  const details = publicDetails("0.2.0", await diagnostics());
  assert.deepEqual(details, {
    version: "0.2.0", node: "24.22.1", platform: "linux", arch: "x64",
    daemon: "running", config: "readable", sandbox: true, errors: 1,
  });
  assert.equal(describeDetails(details), "Skydocked 0.2.0 · linux x64 · Node.js 24.22.1 · Daemon running · Config readable · Sandbox available · Recent errors: 1");
});

test("unexpected text in approved fields, missing logs and collection failures stay private", async () => {
  const details = publicDetails("private", await diagnostics({
    nodeVersion: "v24.0.0\nsecret", os: { arch: "private", platform: "private", kernel: "unknown" },
    daemon: { state: "private", config: "private", home: "private" }, log: null,
  }));
  assert.deepEqual(details, { daemon: "unknown", config: "invalid", sandbox: true });
  const failed = await readDiagnostics(async () => { throw new Error("private path"); });
  assert.deepEqual(publicDetails("0.2.0", failed), { version: "0.2.0" });
  assert.deepEqual(publicDetails("", failed), {});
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
