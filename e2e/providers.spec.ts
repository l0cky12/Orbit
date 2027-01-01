import { expect, test, type Page } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test("finds Codex, adds named API accounts and switches defaults in the browser sample", async ({ page }) => {
  await openApp(page);
  const settings = await openSettingsPage(page, "providers");
  const search = settings.getByRole("searchbox", { name: "Search providers" });
  const personal = "Personal – International Research and Development Department";
  for (const account of ["Work", personal]) {
    await settings.getByRole("button", { name: "Add provider" }).click();
    await expect(search).toBeFocused();
    await expect(search).toBeInViewport({ ratio: 1 });
    expect(await settings.locator(".settings-page").evaluate((page) => page.scrollTop)).toBe(0);
    await search.fill("Codex");
    await settings.locator('[data-provider="openai"] button').click();
    const form = settings.getByRole("form", { name: "Add account" });
    const name = form.getByLabel("Account name");
    await expect(name).toBeFocused();
    await name.fill(account);
    const method = form.getByLabel("Authentication method");
    await expect(method).toContainText("Codex");
    await expect(method).toContainText("device code");
    await method.selectOption({ label: "OpenAI API key" });
    await form.getByLabel("OpenAI API key", { exact: true }).fill("sample-provider-key");
    await form.getByRole("button", { name: "Verify and save" }).click();
    await expect(settings.getByRole("button", { name: account, exact: true })).toBeVisible();
    if (account === "Work") await settings.getByRole("button", { name: "All providers" }).click();
  }
  await settings.getByRole("button", { name: `Set ${personal} as default` }).click();
  await expect(settings.getByRole("button", { name: "Set Work as default" })).toBeVisible();
  await settings.getByRole("button", { name: personal, exact: true }).click();
  await expect(settings.getByRole("button", { name: "Rename" })).toBeVisible();
  await expect(settings).not.toContainText("sample-provider-key");
});

test("searches all providers and adds a keyless custom endpoint at narrow width in the browser sample", async ({ page }) => {
  await openApp(page);
  const settings = await openSettingsPage(page, "providers");
  await page.setViewportSize({ width: 360, height: 720 });
  await settings.getByRole("button", { name: "Add provider" }).click();
  const search = settings.getByRole("searchbox", { name: "Search providers" });
  for (const name of ["Fireworks AI", "MiniMax", "Qwen", "Together AI", "Groq", "GLM"]) {
    await search.fill(name);
    await expect(settings.locator("li.provider")).toHaveCount(1);
  }
  await search.fill("no match");
  await expect(settings.getByText("No matching providers")).toBeVisible();
  await search.fill("LM Studio");
  await settings.getByRole("button", { name: /OpenAI-compatible server/ }).click();
  const form = settings.getByRole("form", { name: "Add account" });
  await form.getByLabel("Account name").fill("Local server");
  await form.getByLabel("Server address").fill("http://localhost:1234/v1");
  expect(await form.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await form.getByRole("button", { name: "Verify and save" }).click();
  await settings.getByRole("button", { name: "Local server" }).click();
  await expect(settings.getByText("http://localhost:1234/v1")).toBeVisible();
});

async function addSecondAnthropicKey(page: Page) {
  const settings = await openSettingsPage(page, "providers");
  await settings.getByRole("button", { name: "Anthropic 2 accounts" }).click();
  await settings.getByRole("button", { name: "Add API key" }).click();
  await settings.getByLabel("Anthropic API key").fill("sample-key-for-preview");
  await settings.getByRole("button", { name: "Save key" }).click();
  await expect(settings.getByRole("button", { name: "Set Account 2 as default" })).toBeVisible();
  return settings;
}

test("chat and Bot can pin the sole API account before another becomes the default", async ({ page }) => {
  await openApp(page);
  const trigger = page.locator('[data-action="model-picker"]');
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  const account = picker.getByLabel("API account", { exact: true });
  const opus = page.locator('[data-model="anthropic:claude-opus-5-6"]');
  await trigger.click();
  await picker.locator('[data-shelf="anthropic"]').click();
  await expect(account.locator("option:checked")).toHaveText("Default · Saved key");
  await account.selectOption({ label: "Saved key" });
  await opus.click();
  await expect(trigger).toContainText("Saved key");
  await page.keyboard.press("Escape");

  const manage = page.getByRole("button", { name: "Manage Bot", exact: true });
  const model = page.locator('[data-setting="model"]');
  const botAccount = page.getByLabel("Anthropic API account", { exact: true });
  await manage.click();
  await model.click();
  await botAccount.selectOption({ label: "Saved key" });
  await opus.click();
  await expect(model).toBeFocused();
  await page.keyboard.press("Escape");

  const settings = await addSecondAnthropicKey(page);
  await settings.getByRole("button", { name: "Set Account 2 as default" }).click();
  await expect(settings.getByRole("button", { name: "Set Saved key as default" })).toBeVisible();
  await page.keyboard.press("Escape");

  await trigger.click();
  await expect(account.locator('option[value=""]')).toHaveText("Default · Account 2");
  await expect(account.locator("option:checked")).toHaveText("Saved key");
  await page.keyboard.press("Escape");
  await manage.click();
  await model.click();
  await expect(botAccount.locator("option:checked")).toHaveText("Saved key");
});

test("browses a named API account and pins it only after a model is chosen in the browser sample", async ({ page }) => {
  await openApp(page);
  const settings = await addSecondAnthropicKey(page);
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  const trigger = page.locator('[data-action="model-picker"]');
  await trigger.click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker.locator('[data-shelf="anthropic"]').click();
  const account = picker.getByLabel("API account", { exact: true });
  await account.selectOption({ label: "Account 2" });
  await expect(trigger).not.toContainText("Account 2");
  await expect(picker.locator('[data-model="anthropic:claude-opus-5-6"]')).toBeInViewport({ ratio: 1 });
  await picker.locator('[data-model="anthropic:claude-opus-5-6"]').click();
  await expect(trigger).toContainText("Account 2");
  await page.keyboard.press("Escape");
  await trigger.click();
  await expect(account.locator("option:checked")).toHaveText("Account 2");
  const pinned = picker.locator('[data-model="anthropic:claude-opus-5-6"]');
  await expect(pinned).toHaveAttribute("aria-pressed", "true");
  await picker.locator('[data-shelf="openrouter"]').click();
  await picker.locator('[data-shelf="anthropic"]').click();
  await expect(pinned).toHaveAttribute("aria-pressed", "true");
  await expect(account.locator('option[value=""]')).toHaveText("Default · Saved key");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Manage Bot", exact: true }).click();
  const model = page.locator('[data-setting="model"]');
  await model.click();
  const botAccount = page.getByLabel("Anthropic API account", { exact: true });
  await botAccount.selectOption({ label: "Account 2" });
  await page.locator('[data-model="anthropic:claude-opus-5-6"]').click();
  await expect(model).toBeFocused();
  await model.click();
  await expect(botAccount.locator("option:checked")).toHaveText("Account 2");
});
