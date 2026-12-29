import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

const services = ["Gmail", "Google Calendar", "Google Sheets", "Google Docs", "Google Sites", "Google Drive", "Google Tasks", "Google Slides", "Google Contacts"];

for (const service of services.slice(1)) {
  test(`${service} connects individually`, async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+Shift+M");
    const apps = page.getByRole("dialog", { name: "Apps" });
    await apps.getByRole("combobox").fill(service);
    const card = apps.locator("[data-google-service]").filter({ hasText: service });
    await expect(card.locator(".app-tile svg")).toBeVisible();
    await card.getByRole("button", { name: `Connect ${service}` }).click();
    await expect(card.getByText("Connecting...")).toBeVisible();
    await expect(card.getByText("Connected", { exact: true })).toBeVisible();
    await expect(card).not.toContainText(/@|Default|Remove|Add another account/);
    await apps.getByRole("button", { name: "1 connected" }).click();
    await expect(apps.locator("[data-google-service]")).toHaveCount(1);
    await expect(card).toBeVisible();
  });
}

test("every Google app has its own Connect button, there is no connect-all control, and defaults stay separate", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openApp(page);
  await page.keyboard.press("Control+Shift+M");
  const apps = page.getByRole("dialog", { name: "Apps" });
  const search = apps.getByRole("combobox");
  const connected = apps.locator('[data-google-service] [data-account-state="connected"]');
  await expect(apps.getByRole("button", { name: "Connect all Google apps" })).toHaveCount(0);
  await search.fill("Connect all Google apps");
  await expect(apps.locator("[data-google-service]")).toHaveCount(0);
  await search.clear();
  for (const service of services) await expect(apps.getByRole("button", { name: `Connect ${service}`, exact: true })).toBeEnabled();
  await apps.screenshot({ path: info.outputPath("google-apps.png") });
  await apps.getByRole("button", { name: "Connect Gmail", exact: true }).click();
  await expect(connected).toHaveCount(1);
  for (const [index, service] of services.slice(1).entries()) {
    await apps.getByRole("button", { name: `Connect ${service}`, exact: true }).click();
    await page.getByRole("button", { name: "Use ana@example.com" }).click();
    await expect(connected).toHaveCount(index + 2);
  }
  await expect(apps.locator(".apps-browse")).not.toContainText("@example.com");
  await apps.getByRole("button", { name: "View Google Drive details" }).click();
  const drive = page.getByRole("region", { name: "Google Drive" });
  await drive.getByRole("button", { name: "Add another account to Google Drive" }).click();
  await drive.getByRole("button", { name: "Make b*******@example.com the default Google Drive account" }).click();
  await expect(drive.getByText("b*******@example.com · Default")).toBeVisible();
  await expect(drive.getByText("Connected", { exact: true })).toHaveCount(2);
  await drive.getByRole("button", { name: "Edit nickname for b*******@example.com" }).click();
  // A closed dialog stays in the page until its animation ends, next to the one that opens after it.
  const rename = page.getByRole("dialog", { name: "Edit account nickname" }).and(page.locator(":not(.is-closing)"));
  await rename.getByRole("textbox", { name: "Nickname" }).fill("work");
  await rename.screenshot({ path: info.outputPath("rename.png") });
  await rename.getByRole("button", { name: "Save" }).click();
  await expect(drive.getByText("work", { exact: true })).toBeVisible();
  await drive.screenshot({ path: info.outputPath("drive-accounts.png") });
  await drive.getByRole("button", { name: "Edit nickname for an*******@example.com" }).click();
  await rename.getByRole("textbox", { name: "Nickname" }).fill("personal");
  await rename.getByRole("button", { name: "Save" }).click();
  await expect(drive.getByText("personal", { exact: true })).toBeVisible();
  await drive.getByRole("button", { name: "Back to apps" }).click();
  await expect(apps.getByText("personal", { exact: true })).toHaveCount(0);
  await apps.getByRole("button", { name: "View Gmail details" }).click();
  const gmail = page.getByRole("region", { name: "Gmail" });
  await expect(gmail.getByText("an*******@example.com · Default")).toBeVisible();
  await expect(gmail.getByText("personal", { exact: true })).toBeVisible();
  await gmail.getByRole("button", { name: "Back to apps" }).click();
  await apps.getByRole("button", { name: "View Google Drive details" }).click();
  await drive.getByRole("button", { name: "Remove b*******@example.com from Google Drive" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(drive.getByText("an*******@example.com · Default")).toBeVisible();
  await expect(drive.getByText("Connected", { exact: true })).toHaveCount(1);
});

test("Reconnect and Cancel apply to the selected Google account and attempt", async ({ page }) => {
  const account = { id: "1001", email: "ana@example.com", problem: "Google ended this sign-in." };
  const services = [
    { id: "docs", label: "Google Docs", description: "Documents", accounts: [account] },
    { id: "drive", label: "Google Drive", description: "Files", accounts: [account] },
  ];
  let login: { service: string; attempt: string; account: string; state: string } | null = null;
  const writes: [string, string, { attempt: string }][] = [];
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/v1/connectors") return route.fulfill({ json: { connectors: [], presets: [] } });
    if (path === "/v1/slack") return route.fulfill({ json: { workspaces: [] } });
    if (path === "/v1/google/sharing") return route.fulfill({ json: { recipients: [{ id: "claude", label: "Claude (Anthropic)", allowed: true }], defaultId: "claude" } });
    if (path === "/v1/google/login" || path === "/v1/google/login/cancel") {
      writes.push([request.method(), path, request.postDataJSON()]);
      login = path.endsWith("/cancel") ? null : { ...request.postDataJSON(), state: "pending", url: null, error: null };
    } else if (path !== "/v1/google") return route.fulfill({ status: 404 });
    return route.fulfill({ json: { configured: true, services, login } });
  });
  await openApp(page, "/?demo&agentd");
  await page.keyboard.press("Control+Shift+M");
  await page.getByRole("button", { name: "View Google Drive details" }).click();
  const drive = page.getByRole("region", { name: "Google Drive" });
  const reconnect = drive.getByRole("button", { name: "Reconnect an*******@example.com to Google Drive" });
  await reconnect.click();
  await expect(drive.getByText("Connecting...")).toBeVisible();
  await drive.getByRole("button", { name: "Back to apps" }).click();
  await page.getByRole("button", { name: "View Google Docs details" }).click();
  await expect(page.getByRole("button", { name: "Reconnect an*******@example.com to Google Docs" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remove an*******@example.com from Google Docs" })).toBeDisabled();
  await page.getByRole("button", { name: "Back to apps" }).click();
  await page.getByRole("button", { name: "View Google Drive details" }).click();
  await expect(drive.getByRole("button", { name: /Remove/ })).toHaveCount(0);
  await drive.getByRole("button", { name: "Cancel" }).click();
  await expect(reconnect).toBeEnabled();
  expect(writes).toEqual([
    ["POST", "/v1/google/login", { service: "drive", account: "1001", attempt: expect.any(String) }],
    ["POST", "/v1/google/login/cancel", { attempt: writes[0][2].attempt }],
  ]);
});
