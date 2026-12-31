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
    await expect(page.getByText("Reviewer model", { exact: true })).toBeVisible();
    await pick(page, "Review mode: Auto-review", "Run everything");
    await expect(page.getByText("Reviewer model", { exact: true })).toHaveCount(0);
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

    await page.reload();
    await expect(page.locator("#composer-input")).toBeVisible();
    await openPermissions(page);
    await expect(page.getByRole("button", { name: "Review mode: Run everything" })).toBeVisible();
    await expect(page.getByText("Emails to my team at example.test")).toBeVisible();
    await page.getByRole("button", { name: "Edit Ask first rule 1" }).click();
    await page.getByRole("textbox", { name: "Ask first rule" }).fill("Purchases over $75");
    await page.getByRole("button", { name: "Save Ask first rule" }).click();
    await expect(page.getByText("Purchases over $75")).toBeVisible();
    await page.getByRole("button", { name: "Delete Ask first rule 1" }).click();
    await expect(page.getByText("Purchases over $75")).toHaveCount(0);
  });

  test("exports history without exposing old permission controls", async ({ page }) => {
    await expect(page.getByText("App permissions")).toHaveCount(0);
    await expect(page.getByText("On this computer")).toHaveCount(0);
    await expect(page.getByText("Tool rules")).toHaveCount(0);
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "JSON", exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^skydocked-approvals-.+\.json$/);
    expect(JSON.parse(await readFile(await download.path(), "utf8")).entries).toHaveLength(2);
  });

  test("shows the cloud route and adds, inspects and removes a test CA", async ({ page }, info) => {
    await page.locator('.settings-nav [data-page="account"]').click();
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
    await page.locator('.settings-nav [data-page="account"]').click();
    await page.getByRole("button", { name: "Inspect Skydocked Permissions Test CA" }).click();
    await expect(page.getByText("Skydocked Permissions Test CA", { exact: true })).toBeVisible();
    await expect(page.getByText("Expires", { exact: false })).toBeVisible();
    await expect(page.locator(".permission-pem")).toContainText("BEGIN CERTIFICATE");
    await screenshot(page, info, "trusted-ca");
    await page.getByRole("button", { name: "Remove Skydocked Permissions Test CA" }).click();
    await expect(page.getByText("Skydocked Permissions Test CA", { exact: true })).toHaveCount(0);
  });

  test("shows Tailscale only after a Marketplace account connects", async ({ page }) => {
    await page.locator('.settings-nav [data-page="account"]').click();
    await expect(page.getByText("Tailscale", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+m");
    const marketplace = page.getByRole("dialog", { name: "Apps" });
    await marketplace.getByRole("combobox").fill("Tailscale");
    await marketplace.getByRole("button", { name: "Connect Tailscale" }).click();
    const connector = page.getByRole("dialog", { name: "Tailscale", exact: true });
    await connector.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(connector.locator('[data-account-state="connected"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await marketplace.getByRole("button", { name: "Close" }).click();
    await openPermissions(page);
    await page.locator('.settings-nav [data-page="account"]').click();
    await expect(page.getByText("Tailscale", { exact: true })).toBeVisible();
    await expect(page.getByText("Connected in Marketplace", { exact: true })).toBeVisible();
  });

  test("wraps 100 long rules, then clears old blocks without losing them", async ({ page }, info) => {
    await page.evaluate(() => {
      sessionStorage.setItem("skydocked.demo.permissions", JSON.stringify({
        mode: "auto", askFirst: [], neverAsk: [], neverAllow: Array.from({ length: 100 }, (_, i) => i + "x".repeat(995)),
        computer: "deny", groups: { "mcp__calendar:writes": "deny" }, routeThroughComputer: false, certs: [], cloud: true,
      }));
      sessionStorage.setItem("skydocked.demo.tool-rules", JSON.stringify({ write_file: "deny" }));
    });
    await page.reload();
    await expect(page.locator("#composer-input")).toBeVisible();
    await openPermissions(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(page.getByLabel("Add Never allow rule")).toBeDisabled();
    await expect(page.getByRole("button", { name: /^Clear block on/ })).toHaveCount(3);
    expect(await page.locator(".settings-page").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await screenshot(page, info, "long-rules");
    for (const label of ["write_file", "calendar writes", "Files and commands on this computer"]) {
      await page.getByRole("button", { name: "Clear block on " + label }).click();
    }
    await expect(page.getByRole("button", { name: /^Clear block on/ })).toHaveCount(0);
    await expect(page.getByLabel("Edit Never allow rule 100")).toHaveCount(1);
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
