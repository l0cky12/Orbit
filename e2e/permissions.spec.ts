import { readFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { openApp } from "./helpers";

async function openPermissions(page: Page) {
  await page.keyboard.press("Control+,");
  await page.locator('.settings-nav [data-page="permissions"]').click();
  await expect(page.getByRole("heading", { name: "Approvals", exact: true })).toBeVisible();
}

async function pick(page: Page, control: string, choice: string) {
  await page.getByRole("button", { name: control, exact: true }).click();
  await page.getByRole("menuitemradio", { name: choice, exact: true }).click();
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  await page.getByRole("dialog", { name: "Settings" }).screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });
}

test.describe("Permissions settings", () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await openPermissions(page);
  });

  test("saves and deletes exception rules, and keeps saved settings after reload", async ({ page }, info) => {
    await screenshot(page, info, "permissions");
    await pick(page, "Review mode: Auto-review", "Run everything");
    await expect(page.getByRole("button", { name: "Review mode: Run everything" })).toBeVisible();

    await page.getByRole("button", { name: "Add Ask first rule" }).click();
    await page.getByRole("textbox", { name: "Ask first rule" }).fill("Purchases over $50");
    await screenshot(page, info, "ask-first");
    await page.getByRole("button", { name: "Save Ask first rule" }).click();
    await expect(page.getByText("Purchases over $50")).toBeVisible();

    await page.getByRole("button", { name: "Add Never ask rule" }).click();
    await page.getByRole("textbox", { name: "Never ask rule" }).fill("Emails to my team at example.test");
    await screenshot(page, info, "never-ask");
    await page.getByRole("button", { name: "Cancel Never ask rule" }).click();
    await expect(page.getByText("Emails to my team at example.test")).toHaveCount(0);

    await page.getByRole("button", { name: "Add Never ask rule" }).click();
    await page.getByRole("textbox", { name: "Never ask rule" }).fill("Emails to my team at example.test");
    await page.getByRole("button", { name: "Save Never ask rule" }).click();
    await expect(page.getByText("Emails to my team at example.test")).toBeVisible();
    await pick(page, "On this computer: Auto-review", "Ask every time");
    await expect(page.getByRole("button", { name: "On this computer: Ask every time" })).toBeVisible();

    await page.reload();
    await expect(page.locator("#composer-input")).toBeVisible();
    await openPermissions(page);
    await expect(page.getByRole("button", { name: "Review mode: Run everything" })).toBeVisible();
    await expect(page.getByRole("button", { name: "On this computer: Ask every time" })).toBeVisible();
    await expect(page.getByText("Emails to my team at example.test")).toBeVisible();
    await page.getByRole("button", { name: "Edit Ask first rule 1" }).click();
    await page.getByRole("textbox", { name: "Ask first rule" }).fill("Purchases over $75");
    await page.getByRole("button", { name: "Save Ask first rule" }).click();
    await expect(page.getByText("Purchases over $75")).toBeVisible();
    await page.getByRole("button", { name: "Delete Ask first rule 1" }).click();
    await expect(page.getByText("Purchases over $75")).toHaveCount(0);
  });

  test("sets connector groups and overrides and exports history", async ({ page }, info) => {
    await page.getByRole("button", { name: "Open apps" }).click();
    await page.getByRole("button", { name: "Open Calendar" }).click();
    await expect(page.getByRole("button", { name: "Reads 1" })).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("button", { name: "Writes 1" })).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Writes 1" }).click();
    await screenshot(page, info, "connector-tools");
    await pick(page, "Reads: Auto-review", "Ask every time");
    await pick(page, "Create event: Auto-review", "Never allow");
    await expect(page.getByRole("button", { name: "Create event: Never allow" })).toBeVisible();

    await page.getByRole("button", { name: "All apps" }).click();
    await page.getByRole("button", { name: "Open Calendar" }).click();
    await expect(page.getByRole("button", { name: "Reads: Ask every time" })).toBeVisible();
    await page.getByRole("button", { name: "Writes 1" }).click();
    await pick(page, "Create event: Never allow", "Auto-review");
    await expect(page.getByRole("button", { name: "Create event: Auto-review" })).toBeVisible();

    await page.getByRole("button", { name: "All apps" }).click();
    await page.getByRole("button", { name: "Permissions", exact: true }).last().click();
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "JSON", exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^orbit-approvals-.+\.json$/);
    expect(JSON.parse(await readFile(await download.path(), "utf8")).entries).toHaveLength(2);
  });

  test("shows the cloud route and adds, inspects and removes a test CA", async ({ page }, info) => {
    const routing = page.getByRole("switch", { name: "Route through this computer" });
    await expect(page.getByText("Direct cloud internet")).toBeVisible();
    await routing.click();
    const activeRoute = page.getByText("Through this computer", { exact: true });
    await expect(activeRoute).toBeVisible();
    await activeRoute.scrollIntoViewIfNeeded();
    await screenshot(page, info, "cloud-network");
    await routing.click();
    await expect(page.getByText("Direct cloud internet")).toBeVisible();
    await page.getByRole("button", { name: "Add certificate" }).click();
    const input = page.getByRole("textbox", { name: "PEM certificate" });
    await input.fill("-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----");
    await page.getByRole("button", { name: "Save certificate" }).click();
    await expect(page.getByRole("alert")).toContainText("Private keys are not accepted.");
    const pem = await readFile(new URL("./fixtures/permissions-test-ca.pem", import.meta.url), "utf8");
    await input.fill(pem);
    await page.getByRole("button", { name: "Save certificate" }).click();
    await page.reload();
    await expect(page.locator("#composer-input")).toBeVisible();
    await openPermissions(page);
    await page.getByRole("button", { name: "Inspect Orbit Permissions Test CA" }).click();
    await expect(page.getByText("Orbit Permissions Test CA", { exact: true })).toBeVisible();
    await expect(page.getByText("Expires", { exact: false })).toBeVisible();
    await expect(page.locator(".permission-pem")).toContainText("BEGIN CERTIFICATE");
    await screenshot(page, info, "trusted-ca");
    await page.getByRole("button", { name: "Remove Orbit Permissions Test CA" }).click();
    await expect(page.getByText("Orbit Permissions Test CA", { exact: true })).toHaveCount(0);
  });

  test("shows Tailscale only after a Marketplace account connects", async ({ page }) => {
    await expect(page.getByText("Tailscale", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+m");
    const marketplace = page.getByRole("dialog", { name: "Connect apps" });
    await marketplace.getByRole("searchbox").fill("Tailscale");
    await marketplace.getByRole("button", { name: "Connect Tailscale" }).click();
    const connector = page.getByRole("dialog", { name: "Tailscale", exact: true });
    await connector.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(connector.locator('[data-account-state="connected"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await marketplace.getByRole("button", { name: "Close" }).click();
    await openPermissions(page);
    await expect(page.getByText("Tailscale", { exact: true })).toBeVisible();
    await expect(page.getByText("Connected in Marketplace", { exact: true })).toBeVisible();
  });

  test("keeps settings controls within the dialog at mobile width", async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const panel = page.locator(".settings-page");
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.getByRole("button", { name: "Add Ask first rule" }).click();
    await page.getByRole("textbox", { name: "Ask first rule" }).fill("Purchases over $50");
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await screenshot(page, info, "permissions-mobile");
  });

});
