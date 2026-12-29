import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { suite } from "./checks.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const html = await readFile(process.env.ORBIT_PAGE || join(root, "app/dist/index.html"));
const server = createServer((_, response) => response.setHeader("Content-Type", "text/html").end(html));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { check, run } = suite(`http://127.0.0.1:${server.address().port}/`);

const js = JSON.stringify;
const equal = (actual, expected, what) => {
  if (js(actual) !== js(expected)) throw new Error(`${what}: ${js(actual)} is not ${js(expected)}`);
};

const PASSWORD = "dummy-p4ssword+1";
const LOGIN = {
  name: "EXAMPLE_LOGIN",
  title: "Sign in to example.com",
  reason: "I need it to read this month's invoices.",
  fields: [
    { name: "username", label: "Username or email", kind: "username" },
    { name: "password", label: "Password" },
    { name: "url", label: "Address", kind: "url", optional: true },
  ],
};
const KEY = { name: "EXAMPLE_API_KEY", title: "Example API key", fields: [{ name: "api_key", label: "API key" }], replace: true };

function desktopShell(form) {
  const callbacks = new Map();
  const answered = [];
  let serial = 0;
  let sent = 0;
  let seq = 0;
  let send = () => {};
  const push = (kind, more) => send({ index: sent++, message: { kind, ...more } });
  const say = (...events) => push("events", { events: events.map((event) => ({ seq: ++seq, at: "2026-11-01T09:00:00.000Z", callId: "call-1", ...event })) });
  const answers = {
    chat_reminders: () => ({ items: [] }),
    claim_reminders: () => ({ bots: [] }),
    home_status: () => ({ kind: 'local' }),
    chat_reminders: () => ({ items: [] }),
    load_documents: () => ({ onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
    desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" }, trayShown: true, notifications: null, hyprland: null, openAtLogin: false }),
    follow({ updates }) {
      send = callbacks.get(updates.id);
      push("opening", { lastSeq: 3 });
      say(
        { kind: "turn_started", turnId: "turn-1", text: "Get my invoices" },
        { kind: "tool_call", tool: "request_secret_form", input: form, access: "needs_approval" },
        { kind: "waiting_approval", reason: "asks you for a secret and saves it in the Vault" },
      );
    },
    answer_vault_form(answer) {
      answered.push(answer);
      if (answer.values?.password === "wrong-place") throw { kind: "refused", message: "The keychain is not available." };
      const decision = answer.values ? "approve" : "deny";
      const status = answer.values ? "ok" : "denied";
      setTimeout(() => say({ kind: "approval_decided", decision }, { kind: "tool_started" }, { kind: "tool_result", status, output: "saved" }));
    },
  };
  Object.assign(globalThis, {
    isTauri: true, answered, shellCallbacks: callbacks,
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: (callback) => (callbacks.set(++serial, callback), serial),
      unregisterCallback: (id) => callbacks.delete(id),
      invoke: async (command, args) => answers[command]?.(args) ?? null,
    },
  });
}

async function openForm(t, form) {
  await t.call("Page.addScriptToEvaluateOnNewDocument", { source: `(${desktopShell})(${js(form)})` });
  await t.open(t.url);
  await t.see(".vault-form", form.title);
}
const field = (name) => `.vault-form [name="${name}"]`;
async function fill(t, name, text) {
  await t.evaluate(`document.querySelector(${js(field(name))}).select()`);
  await t.type(text);
}
const seenIn = (t, text) => t.evaluate(`document.documentElement.innerHTML.includes(${js(text)}) || Object.values(localStorage).some((saved) => saved.includes(${js(text)}))`);

async function shot(t, name) {
  if (!process.env.ORBIT_SHOTS) return;
  await mkdir(process.env.ORBIT_SHOTS, { recursive: true });
  await writeFile(join(process.env.ORBIT_SHOTS, `${name}.png`), await t.screenshot());
}

for (const theme of ["dark", "light"]) {
  check(`a sign-in form masks the password, sends it once and locks, in ${theme}`, async (t) => {
    await openForm(t, LOGIN);
    equal(await t.evaluate(`[...document.querySelectorAll(".vault-form input")].map(({ name, type, required }) => [name, type, required])`), [["username", "text", true], ["password", "password", true], ["url", "url", false]], "the fields");
    await shot(t, `form-${theme}`);
    await fill(t, "username", "ada@example.com");
    await fill(t, "password", PASSWORD);
    await shot(t, `filled-${theme}`);
    await t.act("vault-reveal");
    equal(await t.evaluate(`document.querySelector(${js(field("password"))}).type`), "text", "the type after Show");
    await t.act("vault-reveal");
    equal(await t.evaluate(`document.querySelector(${js(field("password"))}).type`), "password", "the type after Hide");
    await t.evaluate(`(() => { const save = document.querySelector('[data-action="vault-save"]'); save.click(); save.click(); })()`);
    await t.see(".vault-done", "Saved to Vault");
    await t.see(".vault-done", LOGIN.name);
    equal(await t.evaluate("answered.map(({ callId, isRun, values }) => ({ callId, isRun, values }))"), [{ callId: "call-1", isRun: false, values: { username: "ada@example.com", password: PASSWORD, url: "" } }], "what the shell got");
    equal(await t.evaluate(`document.querySelectorAll(".vault-form, .msg input, .msg[data-kind=tool]").length`), 0, "what can still be filled in");
    equal(await seenIn(t, PASSWORD), false, "the password in the page or in saved data");
    await shot(t, `saved-${theme}`);
  }, { query: `theme=${theme}` });
}

check("Cancel sends no values and closes the form", async (t) => {
  await openForm(t, KEY);
  await t.see(".vault-note", "Replaces EXAMPLE_API_KEY");
  await fill(t, "api_key", PASSWORD);
  await t.act("vault-dismiss");
  await t.see(".vault-done", "Dismissed, nothing was saved");
  equal(await t.evaluate("answered.map(({ values }) => values)"), [null], "what the shell got");
  equal(await seenIn(t, PASSWORD), false, "the key in the page or in saved data");
  await shot(t, "dismissed");
}, { query: "theme=dark" });

check("a failed save says why and keeps the form open", async (t) => {
  await openForm(t, LOGIN);
  await t.act("vault-save");
  equal(await t.evaluate("answered.length"), 0, "answers from an empty form");
  await fill(t, "username", "ada");
  await fill(t, "password", "wrong-place");
  await t.act("vault-save");
  await t.see(".vault-trouble", "The keychain is not available.");
  await fill(t, "password", PASSWORD);
  await t.act("vault-save");
  await t.see(".vault-done", "Saved to Vault");
}, { query: "theme=dark" });

check("a form fits a narrow window, with long words", async (t) => {
  const long = "W".repeat(60);
  await openForm(t, { ...LOGIN, name: `A${"B".repeat(63)}`, title: long, fields: [{ name: "password", label: long }] });
  equal(await t.evaluate(`(() => { const card = document.querySelector(".vault-form"); return card.scrollWidth > card.clientWidth; })()`), false, "words that stick out of the card");
  await shot(t, "narrow");
}, { width: 420, height: 800, query: "theme=dark" });

await run(process.argv.slice(2));
server.close();
