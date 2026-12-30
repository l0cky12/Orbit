import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("a quoted reply stays with its Bot until cancelled", async ({ page }) => {
  await openApp(page);
  const original = page.locator("#sidebar [data-bot][aria-current]").first();
  const active = await original.getAttribute("data-bot");
  const reply = page.locator('[data-action="reply"]').first();
  await reply.locator("xpath=ancestor::article").hover();
  await reply.click();
  const bar = page.locator("#reply-bar");
  const quote = await bar.innerText();
  await page.locator("#composer-input").fill("Reply draft");
  await page.locator('#sidebar [data-bot]:not([data-bot="' + active + '"])').first().click();
  await expect(bar).toBeHidden();
  await page.locator('#sidebar [data-bot="' + active + '"]').click();
  await expect(bar).toBeVisible();
  await expect(bar).toHaveText(quote);
  await expect(page.locator("#composer-input")).toHaveValue("Reply draft");
  await page.reload();
  await expect(page.locator("#composer-input")).toHaveValue("Reply draft");
  await expect(bar).toHaveText(quote);
  await page.getByRole("button", { name: "Cancel reply" }).click();
  await page.reload();
  await expect(page.locator("#composer-input")).toHaveValue("Reply draft");
  await expect(bar).toBeHidden();
});
