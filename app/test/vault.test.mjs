import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.requestAnimationFrame = setImmediate;
const { agentdVault } = await load("/src/components/vault/client.ts");
const { sampleVault } = await load("/src/components/vault/sample.ts");
const { agoOf, detailOf, explain, matches, savedText, usageOf } = await load("/src/core/vault.ts");

const SECRET = "dummy-secret-7f3a";
const titled = async (client, title) => (await client.overview()).entries.find((entry) => entry.title === title);

test("each Vault action calls its agentd route and sends no token of its own", async () => {
  const calls = [];
  const client = agentdVault(async (path, { method, headers, body }) => {
    calls.push([method, path, body && JSON.parse(body)]);
    assert.equal(new Headers(headers).has("authorization"), false);
    return Response.json({ bundle: "sealed", entries: [], presets: [] });
  });
  await client.overview();
  await client.setLocked(true);
  await client.add("api_key", { name: "A_KEY", value: SECRET });
  await client.update("a/b", { value: SECRET });
  await client.remove("one");
  await client.test("one");
  await client.code("one");
  await client.previewImport("A_KEY=1");
  await client.importRows("A_KEY=1", [0, 2], [2]);
  assert.equal(await client.backUp("a passphrase"), "sealed");
  await client.restore("sealed", "a passphrase");
  assert.deepEqual(calls, [
    ["GET", "/v1/vault", undefined],
    ["PUT", "/v1/vault/lock", { locked: true }],
    ["POST", "/v1/vault/entries", { category: "api_key", name: "A_KEY", value: SECRET }],
    ["PATCH", "/v1/vault/entries/a%2Fb", { value: SECRET }],
    ["DELETE", "/v1/vault/entries/one", undefined],
    ["POST", "/v1/vault/entries/one/test", {}],
    ["GET", "/v1/vault/entries/one/code", undefined],
    ["POST", "/v1/vault/import/preview", { text: "A_KEY=1" }],
    ["POST", "/v1/vault/import", { text: "A_KEY=1", rows: [0, 2], replace: [2] }],
    ["POST", "/v1/vault/backup", { passphrase: "a passphrase" }],
    ["POST", "/v1/vault/restore", { bundle: "sealed", passphrase: "a passphrase" }],
  ]);
});

test("a refused Vault action fails with the reason agentd gave", async () => {
  const client = agentdVault(async () => Response.json({ error: "This passphrase does not open the backup. Nothing was changed." }, { status: 400 }));
  await assert.rejects(client.restore("sealed", "wrong"), /does not open the backup/);
});

test("the simulated Vault has an entry in every tab, and keeps no secret of a new or changed one", async () => {
  const client = sampleVault();
  assert.deepEqual([...new Set((await client.overview()).entries.map(({ category }) => category))].sort(), ["api_key", "card", "contact", "login"]);
  await client.add("api_key", { name: "NEW_KEY", value: SECRET, provider: null });
  await client.add("login", { title: "Shop", url: "https://shop.example", username: "ana", password: SECRET, totp: SECRET });
  await client.add("card", { cardholder: "Ana", number: "5555 5555 5555 4444", expiry: "01/30", billingZip: "" });
  await client.update((await titled(client, "NEW_KEY")).id, { name: "OTHER_KEY", value: SECRET });
  await client.update((await titled(client, "Shop")).id, { username: "bo", password: SECRET, totp: null });
  assert.equal((await titled(client, "OTHER_KEY")).category, "api_key");
  assert.deepEqual([(await titled(client, "Shop")).username, (await titled(client, "Shop")).hasTotp], ["bo", false]);
  assert.equal((await titled(client, "Card ending in 4444")).last4, "4444");
  assert.doesNotMatch(JSON.stringify(await client.overview()), new RegExp(`${SECRET}|5555`));
  await client.setLocked(true);
  assert.deepEqual(await client.overview(), { locked: true, entries: [], presets: [] });
  await client.setLocked(false);
  await client.remove((await titled(client, "Shop")).id);
  assert.equal(await titled(client, "Shop"), undefined);
});

test("a simulated backup opens only with its passphrase", async () => {
  const client = sampleVault();
  const bundle = await client.backUp("a passphrase");
  assert.doesNotMatch(bundle, /a passphrase/);
  await assert.rejects(client.restore(bundle, "wrong"), /does not open the backup/);
  assert.equal((await client.restore(bundle, "a passphrase")).added, 0);
});

test("the last use is short and never in the future", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const at = (seconds) => new Date(now - seconds * 1000).toISOString();
  assert.deepEqual([-5, 30, 125, 7_300, 200_000].map((seconds) => agoOf(at(seconds), now)), ["just now", "just now", "2m ago", "2h ago", "2d ago"]);
  assert.match(agoOf(at(90 * 86_400), now), /^on Sep \d+, 2026$/);
  assert.equal(usageOf({ lastUsed: { by: "Scout", at: at(125) } }, now), "Last used by Scout · 2m ago");
  assert.equal(usageOf({ lastUsed: null }, now), "Not used yet");
});

test("the details of an entry leave out what is empty", () => {
  assert.equal(detailOf({ category: "login", url: "https://www.github.com/login", username: "ana" }), "ana · github.com");
  assert.equal(detailOf({ category: "login", url: "", username: "" }), "");
  assert.equal(detailOf({ category: "card", cardholder: "Ana", expiry: "08/29", billingZip: "" }), "Ana · Expires 08/29");
  const shipping = { street: "1 Main St", street2: "", city: "Springfield", region: "IL", postalCode: "62701", country: "" };
  assert.equal(detailOf({ category: "contact", email: "", phone: "+1 555", shipping, billing: null }), "+1 555 · 1 Main St, Springfield, IL 62701");
});

test("search finds a contact by either address", () => {
  const at = (city) => ({ street: "", street2: "", city, region: "", postalCode: "", country: "" });
  const contact = { category: "contact", title: "Ana Example", email: "ana@example.com", phone: "", shipping: at("Springfield"), billing: at("Shelbyville") };
  for (const query of ["", "ana springfield", "SHELBY"]) assert.equal(matches(contact, query), true);
  assert.equal(matches(contact, "ana boston"), false);
});

test("a problem that agentd found names the field in plain words", () => {
  assert.equal(explain("✖ must look like 08/29\n  → at expiry"), "The expiry must look like 08/29.");
  assert.equal(explain("✖ must not be empty\n  → at fullName\n✖ must have at most 20 characters\n  → at shipping.postalCode"), "The full name must not be empty. The postal code must have at most 20 characters.");
  assert.equal(explain("OPENAI_API_KEY is already in the Vault."), "OPENAI_API_KEY is already in the Vault.");
});

test("a finished import says what it did", () => {
  assert.equal(savedText({ added: 2, updated: 1, unchanged: 0 }), "2 added, 1 updated");
  assert.equal(savedText({ added: 0, updated: 0, unchanged: 0 }), "Nothing to save");
});

test("a late Vault read or preview cannot change which rows Save replaces", async () => {
  const { importReader } = await load("/src/core/vault.ts");
  for (const delay of ["read", "preview", "error"]) {
    const slow = Promise.withResolvers();
    const calls = [];
    const seen = [];
    const errors = [];
    const previewA = { rows: [{ index: 0, status: "changed", isSuggested: false }] };
    const previewB = { rows: [{ index: 0, status: "new", isSuggested: true }, { index: 1, status: "changed", isSuggested: false }] };
    const choose = importReader({
      previewImport: (text) => text === "A" ? slow.promise : previewB,
      importRows: (...args) => calls.push(args),
    }, (read) => seen.push(read), (error) => errors.push(error));
    const first = choose({ size: 1, text: () => delay === "read" ? slow.promise : Promise.resolve("A") });
    await Promise.resolve();
    await choose(new File(["B"], "b.csv"));
    if (delay === "error") slow.reject(new Error("late failure"));
    else slow.resolve(delay === "read" ? "A" : previewA);
    await first;
    assert.deepEqual(errors, []);
    assert.deepEqual(seen.map(({ preview }) => preview), [previewB]);
    const [read] = seen;
    await read.save(read.suggested);
    await read.save(new Set([...read.suggested, 1]));
    assert.deepEqual(calls, [["B", [0], []], ["B", [0, 1], [1]]]);
    if (delay === "preview") {
      await choose("A");
      assert.notEqual(seen[1].id, read.id);
      assert.deepEqual([...seen[1].suggested], []);
    }
  }
});
