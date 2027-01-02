import { expect, test } from "@playwright/test";
import { expandDetails, openApp } from "./helpers";

test("the first page names the Bot and leads to its computer, files, routines and skills", async ({ page }) => {
  await openApp(page, "/?demo&bot=pip");
  const details = page.locator("#details");
  await expect(details.locator("#details-title")).toHaveText("Bot details");
  await expect(details.locator('[data-section="library"]')).toContainText("9 files");
  await expect(details.locator('[data-tab="routines"]')).toContainText("1 on");

  await details.locator('[data-action="open-recent-file"]').first().click();
  await expect(page.getByRole("dialog", { name: "Seating plan.png" })).toBeVisible();
  await page.keyboard.press("Escape");
  await details.locator('[data-action="open-computer"]').click();
  await expect(page.getByRole("dialog", { name: "Pip's computer" })).toBeVisible();
  await page.keyboard.press("Escape");

  for (const name of ["Library", "Routines", "Skills", "Browser"] as const) {
    await expandDetails(page, name);
    await expect(details.locator("#details-title")).toHaveText(name);
  }
});

test("Run now works in the background and only its result comes to the chat", async ({ page }) => {
  await openApp(page, "/?demo&bot=pip");
  await expandDetails(page, "Routines");
  const card = page.locator(".routine", { hasText: "Morning brief" });
  const messages = page.locator("#messages");
  const sent = await messages.locator(".from-user").count();
  await card.getByRole("button", { name: "Run now" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  await card.getByRole("button", { name: "Needs your answer" }).click();
  const runs = page.getByRole("dialog", { name: "Routines" });
  await runs.getByRole("button", { name: "Allow", exact: true }).click();
  await page.keyboard.press("Escape");
  const line = messages.locator(".msg-routine", { hasText: "Morning brief" });
  await expect(line).toHaveCount(1);
  await expect(line.locator("..")).toContainText("Ran");
  await expect(line).toBeInViewport();
  await expect(messages.locator(".from-user")).toHaveCount(sent);

  await page.reload();
  await expect(line).toHaveCount(1);
  await line.click();
  await expect(runs).toBeVisible();
});

test("Change writes in the message box, keeps what was typed, and says what it cannot do", async ({ page }) => {
  await openApp(page, "/?demo&bot=pip");
  await expandDetails(page, "Routines");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("weekdays at 9 am");
  const card = page.locator(".routine", { hasText: "Morning brief" });
  await card.getByRole("button", { name: "Change" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(input).toHaveValue("Change routine “Morning brief”: weekdays at 9 am");
  await page.locator('[data-action="cancel-change"]').click();
  await expect(input).toHaveValue("weekdays at 9 am");

  await card.getByRole("button", { name: "Change" }).click();
  await input.press("Enter");
  await expect(card.locator(".routine-text")).toContainText("Weekdays at 9:00 AM");
  await expect(page.locator("#messages .msg-routine")).toContainText("Morning brief");

  await card.getByRole("button", { name: "Change" }).click();
  await input.press("Enter");
  await expect(page.locator(".chat-follow-up-problem")).toBeVisible();
  await expect(input).toHaveValue("Change routine “Morning brief”: ");
});

test("a delete in the message box waits for the confirmation, and the message goes only with the routine", async ({ page }) => {
  await openApp(page, "/?demo&bot=pip");
  await expandDetails(page, "Routines");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const card = page.locator(".routine", { hasText: "Morning brief" });
  const dialog = page.locator("dialog.routine-delete");
  await card.getByRole("button", { name: "Change" }).click();
  await input.pressSequentially("delete it");
  await input.press("Enter");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveValue("Change routine “Morning brief”: delete it");
  await expect(card).toHaveCount(1);

  await input.press("Enter");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(card).toHaveCount(0);
  await expect(input).toHaveValue("");
});

test("notifications are off for one Bot and stay off after a reload", async ({ page }) => {
  await openApp(page, "/?demo&bot=pip");
  const pip = page.getByRole("switch", { name: "Notifications from Pip" });
  await pip.click();
  await page.reload();
  await expect(pip).not.toBeChecked();
  await page.locator('#sidebar [data-bot="quill"]').click();
  await expect(page.getByRole("switch", { name: "Notifications from Quill" })).toBeChecked();
});

test("a skill can be taken from one Bot only", async ({ page }) => {
  await openApp(page, "/?demo&bot=pip");
  await expandDetails(page, "Skills");
  const poster = page.getByRole("switch", { name: "Poster" });
  await poster.click();
  await expect(poster).not.toBeChecked();
  await page.locator('#sidebar [data-bot="marlow"]').click();
  await expect(poster).toBeChecked();
});

for (const width of [320, 390]) {
  test(`every page fits a phone that is ${width}px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto("/?demo&bot=pip");
    await page.locator("#identity").click();
    const wide = () => page.evaluate(() => [...document.querySelectorAll("#details *")]
      .filter((el) => el.checkVisibility() && el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.className.toString()));
    await expect.poll(wide).toEqual([]);
    for (const name of ["Library", "Routines", "Skills", "Browser"] as const) {
      await expandDetails(page, name);
      await expect.poll(wide).toEqual([]);
    }
  });
}
