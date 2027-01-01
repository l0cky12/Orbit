import { expect, test, type Page } from "@playwright/test";
import { expandDetails, openApp } from "./helpers";

const gearOf = (page: Page) => page.getByRole("button", { name: "Manage Bot", exact: true });
const settingsOf = (page: Page) => page.getByRole("dialog", { name: "Manage Marlow" });
const ruleTexts = (page: Page) => settingsOf(page).locator("[data-rule]").evaluateAll((fields) => fields.map((field) => (field as HTMLTextAreaElement).value));

async function openSettings(page: Page, path = "/?demo&bot=marlow") {
  await openApp(page, path);
  await gearOf(page).click();
  return settingsOf(page);
}

interface Apps { email: string; blocks: string[]; extra?: number; refuse?: boolean; wait?: Promise<void> }
async function serveApps(page: Page, apps: Apps) {
  const connectors = Array.from({ length: apps.extra ?? 0 }, (_, index) => (
    { name: `notes-${index}`, preset: null, enabled: true, status: "connected", tools: [], server: { type: "http", url: "https://notes.example", auth: { type: "none" } } }
  ));
  await page.route("**/v1/connectors", async (route) => {
    await apps.wait;
    await route.fulfill({ json: { connectors, presets: [] } });
  });
  await page.route("**/v1/slack", (route) => route.fulfill({ json: { workspaces: [] } }));
  await page.route("**/v1/google", (route) => route.fulfill({ json: {
    services: [{ id: "gmail", label: "Gmail", description: "Email", accounts: [{ email: apps.email }] }],
  } }));
  const changes: unknown[] = [];
  await page.route("**/v1/permissions", (route) => {
    if (route.request().method() === "PUT") {
      const change = route.request().postDataJSON() as { blocked: Record<string, boolean> };
      changes.push(change);
      if (apps.refuse) return route.fulfill({ status: 500, json: { error: "The disk is full" } });
      for (const [name, deny] of Object.entries(change.blocked)) apps.blocks = [...apps.blocks.filter((each) => each !== name), ...(deny ? [name] : [])];
    }
    return route.fulfill({ json: { botBlocks: { marlow: apps.blocks } } });
  });
  return changes;
}

test("the Apps menu saves only the changed app and shows its account after a reload", async ({ page }) => {
  const apps: Apps = { email: "one@example.test", blocks: [] };
  const changes = await serveApps(page, apps);
  const settings = await openSettings(page, "/?demo&agentd&bot=marlow");
  const item = settings.locator('[data-setting="apps"]');
  const gmail = page.getByRole("switch", { name: /Gmail/ });
  await expect(item).toContainText("1 allowed");
  await item.click();
  await expect(gmail).toContainText("one@example.test");
  await gmail.click();
  await expect(gmail).not.toBeChecked();
  await expect(item).toContainText("0 of 1 allowed");
  await expect(settings.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  expect(changes).toEqual([{ botId: "marlow", blocked: { "orbit-gmail": true } }]);

  await page.getByRole("button", { name: "Connect an app" }).click();
  await expect(page.getByRole("dialog", { name: "Apps" })).toBeVisible();
  apps.email = "two@example.test";
  await page.keyboard.press("Escape");
  await item.click();
  await expect(gmail).toContainText("Blocked");
  await gmail.click();
  await expect(gmail).toContainText("two@example.test");

  await page.reload();
  await gearOf(page).click();
  await expect(item).toContainText("1 allowed");
});

test("an app change that agentd refuses goes back and says why", async ({ page }) => {
  await serveApps(page, { email: "one@example.test", blocks: [], refuse: true });
  const settings = await openSettings(page, "/?demo&agentd&bot=marlow");
  await settings.locator('[data-setting="apps"]').click();
  const gmail = page.getByRole("switch", { name: /Gmail/ });
  await gmail.click();
  await expect(page.locator(".toast")).toContainText("The disk is full");
  await expect(gmail).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(gmail).toHaveCount(0);
  await expect(settings).toBeVisible();
});

test("a change made while the apps are read again keeps what was chosen", async ({ page }) => {
  const apps: Apps = { email: "one@example.test", blocks: [] };
  await serveApps(page, apps);
  const settings = await openSettings(page, "/?demo&agentd&bot=marlow");
  const item = settings.locator('[data-setting="apps"]');
  await item.click();
  await page.getByRole("button", { name: "Connect an app" }).click();
  await expect(page.getByRole("dialog", { name: "Apps" })).toBeVisible();
  let answer = () => {};
  apps.wait = new Promise((resolve) => { answer = resolve; });
  await page.keyboard.press("Escape");
  await item.click();
  const gmail = page.getByRole("switch", { name: /Gmail/ });
  await gmail.click();
  answer();
  await expect.poll(() => apps.blocks).toEqual(["orbit-gmail"]);
  await expect(settings.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(gmail).not.toBeChecked();
});

test("the Apps menu stays on the screen when its list arrives late", async ({ page }) => {
  let answer = () => {};
  await serveApps(page, { email: "one@example.test", blocks: [], extra: 12, wait: new Promise((resolve) => { answer = resolve; }) });
  const settings = await openSettings(page, "/?demo&agentd&bot=marlow");
  await settings.locator('[data-setting="apps"]').click();
  const connect = page.getByRole("button", { name: "Connect an app" });
  await expect(connect).toBeFocused();
  answer();
  await expect(page.getByRole("switch")).toHaveCount(13);
  await expect(connect).toBeInViewport({ ratio: 1 });
});

test("a long list of apps scrolls inside its menu and can be searched", async ({ page }) => {
  await serveApps(page, { email: "one@example.test", blocks: [], extra: 12 });
  const settings = await openSettings(page, "/?demo&agentd&bot=marlow");
  await settings.locator('[data-setting="apps"]').click();
  const menu = page.getByRole("dialog", { name: "Apps", exact: true });
  await expect(menu.getByRole("switch")).toHaveCount(13);
  await expect(menu.getByRole("button", { name: "Connect an app" })).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("textbox", { name: "Find an app" })).toBeFocused();
  await page.keyboard.type("gmail");
  await expect(menu.getByRole("switch")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(menu.getByRole("switch")).not.toBeChecked();
  for (let press = 0; press < 5; press++) await page.keyboard.press("Tab");
  expect(await menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(settings).toBeVisible();
  await expect(settings.locator('[data-setting="apps"]')).toBeFocused();
});

test("each rule is a line of its own and saves without a button", async ({ page }) => {
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "Add a rule" }).click();
  await page.keyboard.type("Use short sentences.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ask first.");
  expect(await ruleTexts(page)).toEqual(["Use short sentences.", "Ask first."]);
  await page.keyboard.press("Home");
  for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  expect(await ruleTexts(page)).toEqual(["Use short sentences.", "Ask", " first."]);
  await settings.getByRole("textbox", { name: "Rule 3" }).fill("");
  await page.keyboard.press("Backspace");
  await expect(settings.getByRole("textbox", { name: "Rule 2" })).toBeFocused();
  await settings.getByRole("textbox", { name: "Rule 1" }).hover();
  await settings.getByRole("button", { name: "Remove rule 1" }).click();
  expect(await ruleTexts(page)).toEqual(["Ask"]);
  // Closing right after the last key must not lose it.
  await settings.getByRole("textbox", { name: "Rule 1" }).press("End");
  await page.keyboard.type(" me.");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(gearOf(page)).toBeFocused();
  await page.reload();
  await gearOf(page).click();
  expect(await ruleTexts(page)).toEqual(["Ask me."]);
});

test("a held Backspace stops at the rule it empties", async ({ page }) => {
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "Add a rule" }).click();
  await page.keyboard.type("Hi");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ask first.");
  await settings.getByRole("textbox", { name: "Rule 1" }).press("End");
  for (let repeat = 0; repeat < 8; repeat++) await page.keyboard.down("Backspace");
  await page.keyboard.up("Backspace");
  expect(await ruleTexts(page)).toEqual(["", "Ask first."]);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  expect(await ruleTexts(page)).toEqual(["Ask first."]);
});

test("the name, profile and look save as they change", async ({ page }) => {
  const settings = await openSettings(page);
  await settings.getByRole("textbox", { name: "Name" }).fill("");
  await page.keyboard.press("Enter");
  await expect(settings.getByRole("textbox", { name: "Name" })).toHaveValue("Marlow");
  await settings.getByRole("textbox", { name: "Name" }).fill("M");
  await expect(page.locator('#sidebar [data-bot="marlow"]')).not.toContainText("Marlow");
  await settings.getByRole("textbox", { name: "Name" }).fill("");
  await page.keyboard.press("Enter");
  await expect(page.locator('#sidebar [data-bot="marlow"]')).toContainText("Marlow");
  await settings.getByRole("textbox", { name: "Name" }).fill("Marla");
  await expect(page.locator("#sidebar")).toContainText("Marla");
  await settings.getByRole("textbox", { name: "Profile" }).fill("Paints signs.");
  await settings.getByRole("button", { name: "Edit look" }).click();
  await settings.getByRole("radio", { name: "red" }).click();
  await expect(page.locator('#sidebar [data-bot="marlow"] .avatar').first()).toHaveAttribute("style", /--bot-red/);
  await settings.getByRole("button", { name: "Back to chat" }).click();
  await expect(settings).toHaveCount(0);
  await expandDetails(page, "More details");
  await expect(page.locator("p.about")).toHaveText("Paints signs.");
  await page.locator("p.about").click();
  await expect(page.getByRole("textbox", { name: "Profile" })).toBeFocused();
});

test("the model decides whether the Bot has a reasoning level", async ({ page }) => {
  const settings = await openSettings(page);
  const model = settings.locator('[data-setting="model"]');
  const reasoning = settings.locator('[data-setting="reasoning"]');
  // Without a model of its own, the Bot shows the one that its chat uses.
  const answering = (await page.locator('.composer [data-action="model-picker"]').innerText()).split("\n")[0]!;
  await expect(model).toContainText(answering);
  await model.click();
  const choices = page.locator("[data-model]");
  await expect(page.locator('[data-model][aria-pressed="true"]')).toContainText(answering);
  await expect(page.getByRole("dialog", { name: "Model" })).not.toContainText("Default model");
  const other = page.locator('[data-model][aria-pressed="false"]').first();
  const name = await other.locator("b").innerText();
  expect(await choices.count()).toBeGreaterThan(1);
  await other.click();
  await expect(model).toBeFocused();
  await expect(model).toContainText(name);
  await reasoning.click();
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click();
  await expect(reasoning).toContainText("High");
  await page.reload();
  await gearOf(page).click();
  await expect(reasoning).toContainText("High");
  await expect(model).toContainText(name);
});

test("a reasoning level keeps the model that already answers", async ({ page }) => {
  const settings = await openSettings(page);
  const model = settings.locator('[data-setting="model"]');
  const before = await model.innerText();
  await expect(settings.locator('[data-setting="reasoning"]')).toContainText("Medium"); // What the chat uses.
  await settings.locator('[data-setting="reasoning"]').click();
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click();
  await expect(settings.locator('[data-setting="reasoning"]')).toContainText("High");
  expect(await model.innerText()).toBe(before);
});

test("the other settings open from the page and Google Meet is not one of them", async ({ page }) => {
  const settings = await openSettings(page);
  await expect(settings).not.toContainText("Google Meet");
  await settings.locator('[data-setting="voice"]').click();
  await expect(page.getByRole("dialog", { name: "Voice of Marlow" })).toBeVisible();
  await page.keyboard.press("Escape");
  await settings.locator('[data-setting="computer"]').click();
  await expect(page.getByRole("dialog", { name: "Marlow's computer" })).toBeVisible();
  await page.keyboard.press("Escape");
  await settings.locator('[data-setting="skills"]').click();
  await page.getByRole("menuitem", { name: "Manage skills" }).click();
  await expect(page.getByRole("dialog", { name: "Apps" })).toBeVisible();
  await page.keyboard.press("Escape");
  await settings.locator('[data-setting="references"]').click();
  await page.getByRole("menuitem", { name: "Open the Library" }).click();
  await expect(settings).toHaveCount(0);
  await expect(page.locator("#tab-library")).toHaveAttribute("aria-selected", "true");
});

test("deleting the Bot asks first and then closes the page", async ({ page }) => {
  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "Delete Bot" }).click();
  const question = page.getByRole("dialog", { name: "Delete Marlow?" });
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Delete Bot" }).click();
  await question.getByRole("button", { name: "Delete" }).click();
  await expect(settings).toHaveCount(0);
  await expect(page.locator('#sidebar [data-bot="marlow"]')).toHaveCount(0);
});

for (const width of [320, 390, 728, 1180]) {
  test(`nothing runs off the page at ${width}px`, async ({ page }) => {
    await serveApps(page, { email: "a.very.long.address.for.this.menu@example.test", blocks: [], extra: 9 });
    const settings = await openSettings(page, "/?demo&agentd&bot=marlow");
    await settings.getByRole("textbox", { name: "Name" }).fill("Release coordinator for Ålesund and Oslo");
    await settings.getByRole("button", { name: "Add a rule" }).click();
    await page.keyboard.type("Post the release notes before telling anyone, and name everyone who worked on it. https://example.test/a/very/long/address/without/any/breaks");
    await page.setViewportSize({ width, height: 700 });
    const isWide = () => page.locator(".bot-page").evaluate((element) => element.scrollWidth > element.clientWidth);
    expect(await isWide()).toBe(false);
    await settings.getByRole("button", { name: "Edit look" }).click();
    expect(await isWide()).toBe(false);
    expect(await settings.locator("textarea").evaluateAll((fields) => fields.every((field) => field.scrollHeight <= field.clientHeight + 1))).toBe(true);
    await settings.locator('[data-setting="apps"]').click();
    const box = (await page.locator(".bot-menu-frame").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(700);
  });
}
