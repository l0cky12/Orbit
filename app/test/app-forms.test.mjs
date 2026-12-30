import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { appFormFields, vaultForm } = await load("/src/core/cards/vault-form.ts");
const { addEvents, emptyChat } = await load("/src/native/events.ts");

const form = { title: "Connect Hetzner Cloud", reason: "Open a project.", note: "The Bot learns only whether it works.", button: "Connect", fields: [{ name: "token", label: "API token" }] };

test("shows the form that agentd worded, with every field masked, in place of what the Bot wrote", () => {
  const at = new Date().toISOString();
  const { items } = addEvents(emptyChat, [
    { seq: 1, at, kind: "turn_started", turnId: "t", text: "Connect Hetzner" },
    { seq: 2, at, kind: "tool_call", turnId: "t", callId: "c", tool: "connect_cloud", input: { cloud: "hetzner" }, access: "needs_approval" },
    { seq: 3, at, kind: "waiting_approval", turnId: "t", callId: "c", reason: "connects your account", form },
  ]);
  const card = items.find(({ id }) => id === "c");
  assert.equal(card.title, form.title);
  assert.deepEqual(card.vaultForm.fields.map(({ kind, optional }) => [kind, optional]), [["secret", false]]);
  assert.deepEqual(card.vaultForm.app, { note: form.note, button: "Connect" });
  assert.deepEqual(vaultForm(JSON.parse(JSON.stringify(card.vaultForm))), card.vaultForm);
});

test("lets the user leave out a value that agentd can do without", () => {
  const { vaultForm: shown } = appFormFields({ ...form, fields: [{ ...form.fields[0], optional: true }] });
  assert.deepEqual(shown.fields.map(({ kind, optional }) => [kind, optional]), [["secret", true]]);
});

test("ignores a form that it cannot read, so the approval stays an ordinary one", () => {
  for (const broken of [undefined, null, {}, { ...form, fields: "token" }]) assert.equal(appFormFields(broken), null);
});
