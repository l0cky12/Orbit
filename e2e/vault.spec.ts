import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openApp(page);
  await openSettingsPage(page, "vault");
});

test("Vault filters the current section and returns focus after search", async ({ page }) => {
  const rows = page.locator(".vault-entry");
  await expect(rows).toHaveCount(6);
  await expect(page.getByRole("tab", { name: /All.*6/ })).toHaveAttribute("aria-selected", "true");
  const search = page.getByRole("button", { name: "Search Vault" });
  await search.click();
  const input = page.getByRole("searchbox", { name: "Search Vault" });
  await expect(input).toBeFocused();
  await input.fill("ANA");
  await expect(rows).toHaveCount(4);
  await page.getByRole("tab", { name: /Logins.*2/ }).click();
  await expect(rows).toHaveCount(2);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: /Payments.*1/ })).toBeFocused();
  await expect(rows).toHaveCount(1);
  await input.fill("github");
  await expect(page.getByText("Nothing matches.")).toBeVisible();
  await input.press("Escape");
  await expect(search).toBeFocused();
  await expect(rows).toHaveCount(1);
  await rows.click();
  await expect(page.locator(".vault-details")).toContainText("•••• 4242");
});

test("Add item opens a masked entry, supports editing, and confirms removal", async ({ page }) => {
  const add = page.getByRole("button", { name: "Add item" });
  await add.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Login", "Card", "Contact info", "Environment secret", "Import"]);
  await page.getByRole("menuitem", { name: "Environment secret" }).click();
  await page.getByLabel("Variable", { exact: true }).fill("DEMO_KEY");
  const fakeValue = "fake-only-for-this-test";
  await page.getByLabel("Value", { exact: true }).fill(fakeValue);
  await page.getByRole("button", { name: "Save key" }).click();
  await page.locator('[data-entry="DEMO_KEY"]').click();
  const details = page.locator(".vault-view[open]");
  await expect(details.locator(".vault-mask")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(fakeValue);
  await details.getByText("Edit").click();
  await expect(page.getByLabel("New value", { exact: true })).toHaveValue("");
  await page.getByLabel("Variable", { exact: true }).fill("RENAMED_KEY");
  await page.getByRole("button", { name: "Save key" }).click();
  const row = page.locator('[data-entry="RENAMED_KEY"]');
  await row.click();
  await details.getByText("Remove").click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await row.click();
  await details.getByText("Remove").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});

test("Contact edits retain separate billing and shipping addresses at narrow widths", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  const row = page.locator('[data-entry="Ana Example"]');
  await row.click();
  await page.locator(".vault-view[open]").getByText("Edit").click();
  const form = page.getByRole("dialog", { name: "Edit contact info" });
  await expect(form.getByLabel("Full name")).toHaveValue("Ana Example");
  await form.getByLabel("Billing address is the same").uncheck();
  await form.locator('[name="billing.city"]').fill("Seattle");
  await form.getByText("Save contact").click();
  await row.click();
  const details = page.locator(".vault-view[open]");
  await expect(details).toContainText("Portland");
  await expect(details).toContainText("Seattle");
  await details.getByText("Done").click();
  await expect(row).toBeFocused();
  await expect(page.locator(".vault-tools [data-action=restore-vault]")).toBeHidden();
  await page.getByText("Vault tools").click();
  await expect(page.getByText("Restore", { exact: true })).toBeVisible();
});
