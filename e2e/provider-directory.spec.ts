import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test("adds named accounts from the searchable provider directory", async ({ page }) => {
  await openApp(page);
  const settings = await openSettingsPage(page, "providers");
  const search = settings.getByRole("searchbox", { name: "Search providers" });
  await settings.getByRole("button", { name: "Add provider", exact: true }).click();
  await expect(search).toBeFocused();
  for (const [query, brand] of [["Google", "gemini"], ["open router", "openrouter"], ["GLM", "zai"], ["Codex", "openai"]]) {
    await search.fill(query);
    await expect(settings.locator(`.provider[data-provider="${brand}"]`)).toBeVisible();
  }
  await settings.locator('.provider[data-provider="openai"] button').press("Enter");
  const setup = settings.getByRole("form", { name: "Add account" });
  await expect(setup.getByLabel("Account name")).toBeFocused();
  await setup.getByRole("button", { name: "Cancel" }).click();
  const api = settings.locator('.account-detail[data-provider="openai"]');
  for (const name of ["Work", "Personal"]) {
    await api.getByRole("button", { name: "Add API key" }).click();
    await api.getByLabel("Account name").fill(name);
    await api.getByLabel("OpenAI API key").fill("sk-test-illustrative-key");
    await api.getByRole("button", { name: "Save key" }).click();
    await expect(api.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await api.getByRole("button", { name: "Set Personal as default" }).click();
  await expect(api.getByRole("button", { name: "Personal", exact: true })).toBeFocused();
  const codex = settings.locator('.account-detail[data-provider="codex-cli"]');
  await codex.getByLabel("Account name").fill("Research");
  await codex.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(codex.getByRole("button", { name: "Research", exact: true })).toBeVisible();
  await expect(codex.getByRole("link", { name: "Open sign-in page" })).toBeVisible();
});
