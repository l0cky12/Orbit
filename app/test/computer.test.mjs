import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
const { describeComputer, readDiagnostics } = await load("/src/components/dialogs/computer-status.ts");

const NOW = new Date("2026-12-24T15:30:00.000Z");
const CONNECTED = { state: "connected", url: "http://127.0.0.1:7717" };
const UNAVAILABLE = { state: "unavailable", reason: "agentd stopped" };

const report = (patch = {}) => ({
  collectedAt: NOW.toISOString(),
  skydockedVersion: "0.2.0",
  nodeVersion: "v24.24.0",
  os: { platform: "linux", name: "Debian GNU/Linux 13 (trixie)", kernel: "6.6.87.2-microsoft-standard-WSL2", arch: "x64" },
  bwrap: { available: true, version: "0.11.0" },
  daemon: { home: "~/.agentd", state: "running", url: "http://127.0.0.1:7717", workspace: "~/.agentd/workspace", config: "readable", provider: "claude-cli" },
  log: {
    path: "~/.local/share/skydocked/agentd.log",
    entries: [{ time: "2026-12-24T12:15:00.000Z", level: "info", message: "daemon started", url: "http://127.0.0.1:7717" }],
    omittedLines: 0,
  },
  ...patch,
});
const collected = (value) => readDiagnostics(async () => JSON.stringify(value));
const facts = (view) => Object.fromEntries(view.groups.flatMap(({ facts }) => facts.map(({ label, value }) => [label, value])));
const note = (view, label) => view.groups.flatMap(({ facts }) => facts).find((fact) => fact.label === label)?.note;

test("a running agentd shows the machine, Skydocked, the daemon and how long it has run", async () => {
  const view = describeComputer(CONNECTED, await collected(report()), NOW);
  assert.equal(view.health, "running");
  assert.equal(view.headline, "agentd is running");
  assert.equal(view.problem, null);
  assert.deepEqual(view.groups.map(({ title }) => title), ["This computer", "Skydocked", "agentd"]);
  assert.deepEqual(facts(view), {
    System: "Debian GNU/Linux 13 (trixie)",
    Kernel: "6.6.87.2-microsoft-standard-WSL2",
    Architecture: "x64",
    "Skydocked version": "0.2.0",
    "Node.js": "v24.24.0",
    Uptime: "3 h 15 min",
    Home: "~/.agentd",
    Workspace: "~/.agentd/workspace",
    Provider: "claude-cli",
    Sandbox: "bubblewrap 0.11.0",
  });
});

test("uptime counts days, and is unknown when the start is no longer in the log or agentd stopped after it", async () => {
  const started = (time, ...more) => report({ log: { entries: [{ time, level: "info", message: "daemon started" }, ...more] } });
  assert.equal(facts(describeComputer(CONNECTED, await collected(started("2026-12-22T12:00:00.000Z")), NOW)).Uptime, "2 d 3 h");
  assert.equal(facts(describeComputer(CONNECTED, await collected(started("2026-12-24T15:29:40.000Z")), NOW)).Uptime, "Less than a minute");
  const rolledOff = describeComputer(CONNECTED, await collected(report({ log: { entries: [{ level: "info", message: "tool call" }] } })), NOW);
  assert.equal(facts(rolledOff).Uptime, "Unknown");
  assert.match(note(rolledOff, "Uptime"), /not in its recent log/);
  const restarted = started("2026-12-24T12:00:00.000Z", { level: "info", message: "daemon stopped" });
  assert.equal(facts(describeComputer(CONNECTED, await collected(restarted), NOW)).Uptime, "Unknown");
});

test("a stopped agentd says so, drops uptime, and gives the last trouble from the redacted log", async () => {
  const stopped = report({
    daemon: { ...report().daemon, state: "stopped" },
    log: {
      entries: [
        { time: "2026-12-24T12:15:00.000Z", level: "info", message: "daemon started" },
        { time: "2026-12-24T12:16:00.000Z", level: "error", message: "provider failed", error: "Authorization: [redacted]" },
        { time: "2026-12-24T12:17:00.000Z", level: "info", message: "daemon stopped" },
      ],
    },
  });
  const view = describeComputer(UNAVAILABLE, await collected(stopped), NOW);
  assert.equal(view.health, "stopped");
  assert.equal(view.headline, "agentd is stopped");
  assert.equal(view.detail, "provider failed: Authorization: [redacted]");
  assert.equal("Uptime" in facts(view), false);
  assert.equal(facts(view).Home, "~/.agentd");
});

test("agentd that holds its lock but does not answer is running and unreachable", async () => {
  const view = describeComputer(UNAVAILABLE, await collected(report()), NOW);
  assert.equal(view.health, "unreachable");
  assert.match(view.headline, /cannot reach it/);
  assert.equal(facts(view).Uptime, "3 h 15 min");
});

test("before the desktop reports, the state comes from the report", async () => {
  assert.equal(describeComputer(null, await collected(report()), NOW).health, "running");
  assert.equal(describeComputer(null, await collected(report({ daemon: { ...report().daemon, state: "stopped" } })), NOW).health, "stopped");
  assert.equal(describeComputer({ state: "connecting" }, await collected(report()), NOW).headline, "agentd is starting");
});

test("diagnostics that fail show no facts, say why, and claim no state the desktop cannot see", async () => {
  const failed = await readDiagnostics(async () => {
    throw { kind: "unreachable", message: "agentd was not found on this computer" };
  });
  const view = describeComputer(UNAVAILABLE, failed, NOW);
  assert.equal(view.health, "unknown");
  assert.deepEqual(view.groups, []);
  assert.equal(view.problem, "Diagnostics could not be collected: agentd was not found on this computer");
  assert.equal(describeComputer(CONNECTED, failed, NOW).health, "running");
  assert.equal(describeComputer(null, failed, NOW).health, "unknown");
});

test("an older computer reports its version under the old name", async () => {
  const { skydockedVersion, ...older } = report();
  const view = describeComputer(CONNECTED, await collected({ ...older, orbitVersion: "0.1.9" }), NOW);
  assert.equal(facts(view)["Skydocked version"], "0.1.9");
});

test("after a crash the trouble is the error, not its stack or the Node.js version", async () => {
  const crashed = report({
    daemon: { ...report().daemon, state: "stopped" },
    log: {
      entries: [
        { time: "2026-12-24T12:15:00.000Z", level: "info", message: "daemon started" },
        { message: "Error: boom" },
        { message: "    at file:///opt/orbit/dist/daemon.js:12:3" },
        { message: "Node.js v24.24.0" },
      ],
    },
  });
  assert.equal(describeComputer(UNAVAILABLE, await collected(crashed), NOW).detail, "Error: boom");
  const refused = report({ daemon: { ...report().daemon, state: "stopped" }, log: { entries: [{ message: "agentd: the workspace must not contain the daemon home" }] } });
  assert.equal(describeComputer(UNAVAILABLE, await collected(refused), NOW).detail, "agentd: the workspace must not contain the daemon home");
});

test("a report that is not JSON or lacks the machine and daemon is unreadable", async () => {
  for (const text of ["not json", "[]", JSON.stringify({ os: {} }), JSON.stringify({ ...report(), daemon: null })]) {
    const view = describeComputer(CONNECTED, await readDiagnostics(async () => text), NOW);
    assert.equal(view.problem, "Diagnostics could not be collected: agentd gave a report that Skydocked cannot read", text);
    assert.deepEqual(view.groups, []);
  }
});

test("Windows names its own sandbox instead of bubblewrap", async () => {
  const windows = async (available) => describeComputer(CONNECTED, await collected(report({ os: { platform: "win32", name: null, kernel: "10.0.26200", arch: "x64" }, bwrap: { available, version: null } })), NOW);
  assert.equal(facts(await windows(true)).Sandbox, "Windows AppContainer");
  assert.equal(facts(await windows(false)).Sandbox, "Not found");
  assert.match(note(await windows(false), "Sandbox"), /Reinstall Skydocked/);
});

test("an older agentd, missing settings and no sandbox still read plainly", async () => {
  const sparse = report({
    skydockedVersion: null,
    os: { platform: "linux", name: null, kernel: "6.1.0", arch: "arm64" },
    bwrap: { available: false, version: null },
    daemon: { home: "~/.agentd", state: "stopped", url: null, config: "missing", provider: null },
    log: null,
  });
  const view = describeComputer(UNAVAILABLE, await collected(sparse), NOW);
  assert.deepEqual(facts(view), {
    System: "linux", Kernel: "6.1.0", Architecture: "arm64", "Skydocked version": "Unknown", "Node.js": "v24.24.0",
    Home: "~/.agentd", Workspace: "Unknown", Provider: "Not set", Sandbox: "Not found",
  });
  assert.match(note(view, "Sandbox"), /cannot run commands/);
  assert.equal(view.detail, null);
  const invalid = describeComputer(CONNECTED, await collected(report({ daemon: { ...report().daemon, config: "invalid", workspace: null, provider: null } })), NOW);
  for (const label of ["Workspace", "Provider"]) {
    assert.equal(facts(invalid)[label], "Unknown");
    assert.equal(note(invalid, label), "config.json cannot be read");
  }
});
