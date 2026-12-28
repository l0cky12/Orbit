import { expect, test } from "@playwright/test";
import { allowGoogleSharing, openApp } from "./helpers";

test("Gmail lets people cancel, connect two accounts, change the default and remove it", async ({ page }, info) => {
  await openApp(page);
  await page.keyboard.press("Control+Shift+M");
  const gmail = page.locator('[data-google-service="gmail"]');
  const connect = gmail.getByRole("button", { name: "Connect Gmail" });
  await expect(connect).toBeEnabled();
  await gmail.screenshot({ path: info.outputPath("gmail-connect.png") });
  await connect.click();
  await allowGoogleSharing(page);
  await expect(gmail.getByText("Connecting...")).toBeVisible();
  await gmail.getByRole("button", { name: "Cancel" }).click();
  await expect(connect).toBeEnabled();
  await connect.click();
  await expect(gmail.getByText("ana@example.com · Default")).toBeVisible();
  await expect(gmail.getByText("Connected", { exact: true })).toBeVisible();
  await gmail.getByRole("button", { name: "Add another account to Gmail" }).click();
  await gmail.getByRole("button", { name: "Make bo@example.com the default Gmail account" }).click();
  await expect(gmail.getByText("bo@example.com · Default")).toBeVisible();
  await expect(gmail.getByText("Connected", { exact: true })).toHaveCount(2);
  await gmail.screenshot({ path: info.outputPath("gmail-accounts.png") });
  await gmail.getByRole("button", { name: "Remove bo@example.com from Gmail" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(gmail.getByText("ana@example.com · Default")).toBeVisible();
  await expect(gmail.getByText(/bo@example.com/)).toHaveCount(0);
});
