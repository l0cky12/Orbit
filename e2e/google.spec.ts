import { expect, test } from "@playwright/test";
import { allowGoogleSharing, openApp } from "./helpers";

const services = ["Gmail", "Google Calendar", "Google Sheets", "Google Docs", "Google Sites", "Google Drive", "Google Tasks", "Google Slides", "Google Contacts"];

for (const service of services.slice(1)) {
  test(`${service} connects individually`, async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+Shift+M");
    const apps = page.getByRole("dialog", { name: "Connect apps" });
    await apps.getByRole("searchbox").fill(service);
    const card = apps.locator("[data-google-service]").filter({ hasText: service });
    await expect(card.locator(".app-tile svg")).toBeVisible();
    await card.getByRole("button", { name: `Connect ${service}` }).click();
    await allowGoogleSharing(page);
    await expect(card.getByText("Connecting...")).toBeVisible();
    await expect(card.getByText("ana@example.com · Default")).toBeVisible();
    await expect(card.getByText("Connected", { exact: true })).toBeVisible();
    await apps.getByRole("button", { name: "1 connected" }).click();
    await expect(apps.locator("[data-google-service]")).toHaveCount(1);
    await expect(card).toBeVisible();
  });
}

test("Connect all lists every permission before sign-in and keeps defaults separate", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openApp(page);
  await page.keyboard.press("Control+Shift+M");
  const apps = page.getByRole("dialog", { name: "Connect apps" });
  const search = apps.getByRole("searchbox");
  const connectAll = apps.getByRole("button", { name: "Connect all Google apps" });
  const review = page.locator('dialog[open][aria-label="Connect all Google apps"]');
  const proceed = review.getByRole("button", { name: "Continue to Google" });
  const drive = apps.locator('[data-google-service="drive"]');
  await apps.screenshot({ path: info.outputPath("google-apps.png") });
  await search.fill("Google Drive");
  await connectAll.click();
  await expect(review.getByRole("listitem").locator("b")).toHaveText(services);
  await expect(review.getByText(/send mail/)).toBeVisible();
  await expect(review.getByText(/metadata across Drive/)).toBeVisible();
  await expect(review.getByText(/Read your contacts/)).toBeVisible();
  await review.screenshot({ path: info.outputPath("google-permissions.png") });
  await review.getByRole("button", { name: "Cancel" }).click();
  await expect(review).toHaveCount(0);
  await expect(drive.getByRole("button", { name: "Connect Google Drive" })).toBeEnabled();
  await connectAll.click();
  await proceed.click();
  await expect(review).toHaveCount(0);
  await allowGoogleSharing(page);
  await expect(drive.getByRole("button", { name: "Connect Google Drive" })).toBeDisabled();
  await search.fill("vercel");
  await apps.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(connectAll).toHaveCount(0);
  await search.fill("Connect all Google apps");
  await expect(apps.locator("[data-google-service]")).toHaveCount(0);
  await connectAll.click();
  await proceed.click();
  await expect(review).toHaveCount(0);
  await search.clear();
  await expect(apps.getByText("ana@example.com · Default")).toHaveCount(9);
  await drive.getByRole("button", { name: "Add another account to Google Drive" }).click();
  await drive.getByRole("button", { name: "Make bo@example.com the default Google Drive account" }).click();
  await expect(drive.getByText("bo@example.com · Default")).toBeVisible();
  await expect(apps.getByText("ana@example.com · Default")).toHaveCount(8);
  await connectAll.click();
  await proceed.click();
  await expect(review).toHaveCount(0);
  await expect(apps.getByText("Connected", { exact: true })).toHaveCount(18);
  await expect(drive.getByText("bo@example.com · Default")).toBeVisible();
  await expect(apps.getByText("ana@example.com · Default")).toHaveCount(8);
  await drive.screenshot({ path: info.outputPath("drive-accounts.png") });
  await drive.getByRole("button", { name: "Remove bo@example.com from Google Drive" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(apps.getByText("ana@example.com · Default")).toHaveCount(9);
  await expect(apps.getByText("Connected", { exact: true })).toHaveCount(17);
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
  const drive = page.locator('[data-google-service="drive"]');
  const reconnect = drive.getByRole("button", { name: "Reconnect ana@example.com to Google Drive" });
  await reconnect.click();
  await expect(page.getByRole("button", { name: "Reconnect ana@example.com to Google Docs" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remove ana@example.com from Google Docs" })).toBeDisabled();
  await expect(drive.getByText("Connecting...")).toBeVisible();
  await expect(drive.getByRole("button", { name: /Remove/ })).toHaveCount(0);
  await drive.getByRole("button", { name: "Cancel" }).click();
  await expect(reconnect).toBeEnabled();
  expect(writes).toEqual([
    ["POST", "/v1/google/login", { service: "drive", account: "1001", attempt: expect.any(String) }],
    ["POST", "/v1/google/login/cancel", { attempt: writes[0][2].attempt }],
  ]);
});

test("the permission list scrolls on a short screen without hiding the actions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto("/?demo");
  await expect(page.locator("#composer-input")).toBeVisible();
  await page.keyboard.press("Control+Shift+M");
  await page.getByRole("button", { name: "Connect all Google apps" }).click();
  const review = page.getByRole("dialog", { name: "Connect all Google apps" });
  const contacts = review.getByText("Google Contacts", { exact: true });
  await contacts.scrollIntoViewIfNeeded();
  await expect(contacts).toBeInViewport();
  await expect(review.getByRole("button", { name: "Continue to Google" })).toBeInViewport();
  await expect(review.getByRole("button", { name: "Cancel" })).toBeInViewport();
});
