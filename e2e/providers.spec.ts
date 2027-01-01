import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test("finds Codex, adds named API accounts and switches defaults in the browser sample", async ({ page }) => {
  await openApp(page);
  const settings = await openSettingsPage(page, "providers");
  const search = settings.getByRole("searchbox", { name: "Search providers" });
  const personal = "Personal – International Research and Development Department";
  for (const account of ["Work", personal]) {
    await settings.getByRole("button", { name: "Add provider" }).click();
    await expect(search).toBeFocused();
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
