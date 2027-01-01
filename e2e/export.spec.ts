import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

async function exportConversation(page: Page, bot: string, format: "Markdown" | "JSON") {
  await page.locator(`#sidebar [data-bot="${bot}"]`).click({ button: "right" });
  const downloading = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: `Export as ${format}` }).click();
  const download = await downloading;
  const name = download.suggestedFilename();
  await expect(page.locator(".toast", { hasText: `Downloading ${name}` })).toBeVisible();
  return { name, text: await readFile(await download.path(), "utf8") };
}

test.describe("Skydocked export", () => {
  test("exports a conversation as Markdown", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    const firstUserMessage = (await page.locator(".msg.from-user .bubble").first().innerText()).trim();
    const { name, text } = await exportConversation(page, "marlow", "Markdown");

    expect(name).toBe("skydocked-marlow.md");
    expect(text).toMatch(/^# Marlow\n/);
    expect(text).toMatch(/\n$/);
    expect(text).toContain("**You:**");
    expect(text).toContain("**Marlow:**");
    expect(text).toContain(firstUserMessage);
    expect(text).not.toContain("Simulated conversation");
  });

  test("exports a conversation as JSON", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    const firstUserMessage = (await page.locator(".msg.from-user .bubble").first().innerText()).trim();
    const { name, text } = await exportConversation(page, "marlow", "JSON");

    expect(name).toBe("skydocked-marlow.json");
    const exported = JSON.parse(text);
    expect(exported).toMatchObject({ format: "skydocked-conversation", version: 1, bot: { id: "marlow", name: "Marlow" } });
    expect(new Date(exported.exportedAt).toISOString()).toBe(exported.exportedAt);
    expect(exported.items).toContainEqual(expect.objectContaining({ kind: "text", from: "user", md: firstUserMessage }));
    expect(exported.items).toContainEqual(expect.objectContaining({ kind: "text", from: "bot" }));
  });

  test("exports another Bot's conversation with its own name and its approval outcome", async ({ page }) => {
    await openApp(page, "/?demo&bot=sprocket");
    await page.getByRole("region", { name: "Approval request" }).getByRole("button", { name: "Deny" }).click();
    await expect(page.locator(".card.receipt .receipt-note")).toHaveText("Denied · Pull requests in tidepool");

    const { name, text } = await exportConversation(page, "sprocket", "Markdown");
    expect(name).toBe("skydocked-sprocket.md");
    expect(text).toMatch(/^# Sprocket\n/);
    expect(text).toContain("**Sprocket asked for approval:** Allow Sprocket to open a pull request?");
    expect(text).toContain("Denied · Pull requests in tidepool");
  });
});
