import { expect, test, type Page } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

const SAMPLE_FACTS = [
  "Prefers short answers with the result first",
  "Works in the Europe/Berlin time zone",
  "The beta opens in September",
];

const savedFacts = (page: Page) => page.locator("[data-memory] b");

async function deleteFact(page: Page, fact: string) {
  await page.getByRole("button", { name: `Delete ${fact}` }).click();
  const confirm = page.getByRole("dialog", { name: "Delete this fact?" });
  await expect(confirm).toContainText(fact);
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(confirm).toHaveCount(0);
}

test.describe("Skydocked memory", () => {
  test("adds a fact to the top of the list and deletes it", async ({ page }) => {
    await openApp(page);
    const settings = await openSettingsPage(page, "memory");
    await expect(settings.getByRole("heading", { name: "Saved facts" })).toBeVisible();
    await expect(savedFacts(page)).toHaveText(SAMPLE_FACTS);

    await settings.getByLabel("Fact", { exact: true }).fill("Standup is at ten");
    await settings.getByLabel("Who or what it is about (optional)").fill("Sample team");
    await settings.getByRole("button", { name: "Save fact" }).click();
    await expect(page.locator(".toast", { hasText: "Saved to memory" })).toBeVisible();
    await expect(savedFacts(page)).toHaveText(["Standup is at ten", ...SAMPLE_FACTS]);
    await expect(page.locator("[data-memory]").first().locator("small")).toContainText("Sample team · About you");
    await expect(settings.getByLabel("Fact", { exact: true })).toHaveValue("");

    await deleteFact(page, "Standup is at ten");
    await expect(page.locator(".toast", { hasText: "Deleted from memory" })).toBeVisible();
    await expect(savedFacts(page)).toHaveText(SAMPLE_FACTS);
  });

  test("keeps the fact when the delete confirmation is cancelled", async ({ page }) => {
    await openApp(page);
    const settings = await openSettingsPage(page, "memory");
    await page.getByRole("button", { name: `Delete ${SAMPLE_FACTS[0]}` }).click();
    const confirm = page.getByRole("dialog", { name: "Delete this fact?" });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(savedFacts(page)).toHaveText(SAMPLE_FACTS);
  });

  test("says when no fact matches the search", async ({ page }) => {
    await openApp(page);
    const settings = await openSettingsPage(page, "memory");
    const search = settings.getByRole("searchbox", { name: "Search memory" });
    await search.fill("berlin");
    await expect(savedFacts(page)).toHaveText([SAMPLE_FACTS[1]!]);
    await search.fill("nothing like this");
    await expect(savedFacts(page)).toHaveCount(0);
    await expect(settings.getByRole("status").filter({ hasText: "No fact matches." })).toBeVisible();
    await search.fill("");
    await expect(savedFacts(page)).toHaveText(SAMPLE_FACTS);
  });

  test("shows the empty state after every fact is deleted", async ({ page }) => {
    await openApp(page);
    const settings = await openSettingsPage(page, "memory");
    for (const fact of SAMPLE_FACTS) await deleteFact(page, fact);
    await expect(savedFacts(page)).toHaveCount(0);
    await expect(settings.getByRole("status").filter({ hasText: "Nothing is saved yet." })).toBeVisible();
  });

  test("opens the message that a fact comes from", async ({ page }) => {
    await openApp(page);
    const settings = await openSettingsPage(page, "memory");
    const typed = settings.locator('[data-memory="1"] [data-memory-source]');
    await expect(typed).toHaveText(/^Added by you/);
    expect(await typed.evaluate((element) => element.tagName)).toBe("SMALL");
    const source = settings.locator('[data-memory="3"] button[data-memory-source]');
    await expect(source).toHaveText(/^Pip, from your chat/);
    await source.click();
    await expect(settings).toHaveCount(0);
    const message = page.locator(".msg.from-user[data-jumped]");
    await expect(message).toContainText("Move my focus block if the dentist runs late");
    await expect(message).toBeInViewport();
  });

  test("shows the sharing rules and the earlier facts", async ({ page }) => {
    await openApp(page);
    const settings = await openSettingsPage(page, "memory");
    await settings.getByText("What your Bots share with each other").click();
    await expect(settings.getByRole("heading", { name: "They ask you first about these" })).toBeVisible();
    await settings.getByText("Earlier facts (1)").click();
    await expect(settings.locator("[data-old-memory]")).toContainText("Replaced by “The beta opens in September”");
    await expect(savedFacts(page)).toHaveText(SAMPLE_FACTS);
  });
});
