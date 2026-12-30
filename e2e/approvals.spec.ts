import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

const DENIED_REPLY = "Understood, I won't do that. Tell me what you'd like instead.";

test.describe("Skydocked approvals", () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page, "/?demo&bot=sprocket");
    const card = page.getByRole("region", { name: "Approval request" });
    await expect(card.locator(".card-title")).toHaveText("Allow Sprocket to open a pull request?");
    await expect(page.locator("#status .status-label")).toHaveText("Waiting for your approval");
  });

  test("Allow runs the request and settles the card as allowed", async ({ page }) => {
    const card = page.getByRole("region", { name: "Approval request" });
    await card.getByRole("button", { name: "Allow", exact: true }).click();

    const receipt = page.locator(".card.receipt");
    await expect(receipt.locator(".receipt-note")).toHaveText("Allowed · Pull requests in tidepool");
    await expect(receipt.locator(".receipt-mark")).toHaveAttribute("data-ok", "true");
    await expect(card).toHaveCount(0);
    await expect(page.locator(".msg.from-bot .bubble").last()).toHaveText("Done. This was a simulation, so nothing left this window.");
  });

  test("Deny settles the card as denied and the Bot acknowledges it", async ({ page }) => {
    const card = page.getByRole("region", { name: "Approval request" });
    await card.getByRole("button", { name: "Deny" }).click();

    const receipt = page.locator(".card.receipt");
    await expect(receipt.locator(".receipt-note")).toHaveText("Denied · Pull requests in tidepool");
    await expect(receipt.locator(".receipt-mark")).toHaveAttribute("data-ok", "false");
    await expect(card).toHaveCount(0);
    await expect(page.locator(".msg.from-bot .bubble").last()).toHaveText(DENIED_REPLY);
  });

  test("a settled approval stays settled after a reload", async ({ page }) => {
    await page.getByRole("region", { name: "Approval request" }).getByRole("button", { name: "Deny" }).click();
    await expect(page.locator(".msg.from-bot .bubble").last()).toHaveText(DENIED_REPLY);

    await page.reload();
    await expect(page.locator("#composer-input")).toBeVisible();
    await expect(page.locator(".card.receipt .receipt-note")).toHaveText("Denied · Pull requests in tidepool");
    await expect(page.getByRole("region", { name: "Approval request" })).toHaveCount(0);
  });

  test("stopping a pending approval keeps it stopped after a reload", async ({ page }) => {
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    const receipt = page.locator(".card.receipt .receipt-note");
    await expect(receipt).toHaveText("Stopped · Pull requests in tidepool");

    await page.reload();
    await expect(receipt).toHaveText("Stopped · Pull requests in tidepool");
    await expect(page.getByRole("region", { name: "Approval request" })).toHaveCount(0);
  });

  test("approvals apply to one action and work with the keyboard", async ({ page }) => {
    const card = page.getByRole("region", { name: "Approval request" });
    await expect(card.getByRole("button", { name: "More allow options" })).toHaveCount(0);
    await card.getByRole("button", { name: "Deny" }).focus();
    await page.keyboard.press("Tab");
    await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".card.receipt .receipt-note")).toHaveText("Allowed · Pull requests in tidepool");
  });
});
