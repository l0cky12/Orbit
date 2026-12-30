import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

const AI_ACCESS = "Your AI provider can use data from the Google apps you connect.";
const apps = (page: Page) => page.getByRole("dialog", { name: "Apps" });

async function openApps(page: Page) {
  await openApp(page);
  await page.keyboard.press("Control+Shift+M");
  await expect(apps(page)).toBeVisible();
}

test("Apps says once that the AI provider can use Google data, and offers no sharing controls", async ({ page }, info) => {
  await openApps(page);
  await expect(apps(page).getByText(AI_ACCESS)).toHaveCount(1);
  await expect(apps(page).getByText(AI_ACCESS)).toBeVisible();
  await expect(apps(page).getByText(/Google data and AI|Stop sharing|Not sharing/)).toHaveCount(0);
  await apps(page).screenshot({ path: info.outputPath("apps.png") });
  const search = apps(page).getByRole("combobox");
  await search.fill("GitHub");
  await expect(apps(page).getByText(AI_ACCESS)).toHaveCount(0);
  await search.clear();
  await apps(page).getByRole("button", { name: "View Gmail details" }).click();
  await expect(page.getByRole("region", { name: "Gmail" }).getByText(AI_ACCESS)).toBeVisible();
  await page.screenshot({ path: info.outputPath("gmail.png") });
});

type Write = [string, string, unknown];
interface Setup {
  signedOut?: boolean;
  others?: { id: string; email: string; problem: string | null }[];
  /** After a cancel, the first overview arrives while a newer poll still waits for its own. */
  slowAfterCancel?: boolean;
  /** The cancel works at once, but its answer comes after a poll and after the next sign-in, whose own overviews are slow. */
  lateCancelAnswer?: boolean;
  /** Google refuses a sign-in that names the connected account. */
  refusesKnown?: boolean;
}

/** A stand-in agentd that records every write, so a test can show what did not happen. */
async function daemon(page: Page, setup: Setup = {}) {
  const writes: Write[] = [];
  let login: unknown = null;
  let heldFor = 0;
  const account = { id: "1001", email: "ana@example.com", problem: setup.signedOut ? "Google ended this sign-in." : null };
  const services = [
    { id: "docs", label: "Google Docs", description: "Documents", accounts: [account, ...(setup.others ?? [])] },
    { id: "tasks", label: "Google Tasks", description: "Tasks", accounts: [] },
  ];
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/v1/connectors") return route.fulfill({ json: { connectors: [], presets: [] } });
    if (pathname === "/v1/slack") return route.fulfill({ json: { workspaces: [] } });
    if (pathname === "/v1/google/login" || pathname === "/v1/google/login/cancel") {
      writes.push([request.method(), pathname, request.postDataJSON()]);
      const refused = setup.refusesKnown && request.postDataJSON().account;
      login = pathname.endsWith("/cancel") ? null : { ...request.postDataJSON(), url: null, ...(refused ? { state: "failed", error: "The administrator blocks this access." } : { state: "pending", error: null }) };
      heldFor = setup.slowAfterCancel && pathname.endsWith("/cancel") ? 1_300 : 0;
      if (setup.lateCancelAnswer && pathname.endsWith("/cancel")) return new Promise((resolve) => setTimeout(resolve, 3_000)).then(() => route.fulfill({ json: { configured: true, services, login: null } }));
      if (setup.lateCancelAnswer && writes.length > 1) heldFor = 8_000;
    } else if (heldFor > 0 && pathname === "/v1/google") {
      const wait = heldFor;
      const answer = { configured: true, services, login };
      heldFor = 1_800;
      return new Promise((resolve) => setTimeout(resolve, wait)).then(() => route.fulfill({ json: answer }));
    } else if (pathname !== "/v1/google") return route.fulfill({ status: 404 });
    return route.fulfill({ json: { configured: true, services, login } });
  });
  await openApp(page, "/?demo&agentd");
  await page.keyboard.press("Control+Shift+M");
  await expect(apps(page)).toBeVisible();
  await expect(apps(page).locator('[data-google-service="docs"]')).toBeVisible();
  return { writes };
}

test.describe("agentd", () => {
  test("Reconnect names the account that Google signed out", async ({ page }) => {
    const { writes } = await daemon(page, { signedOut: true });
    await apps(page).getByRole("button", { name: "View Google Docs details" }).click();
    await apps(page).getByRole("button", { name: "Reconnect an*******@example.com to Google Docs" }).click();
    await expect(page.getByRole("region", { name: "Google Docs" }).getByText("Connecting...")).toBeVisible();
    expect(writes).toEqual([["POST", "/v1/google/login", { service: "docs", account: "1001", attempt: expect.any(String) }]]);
  });

  test("adding an account goes straight to the Google sign-in", async ({ page }) => {
    const { writes } = await daemon(page);
    await apps(page).getByRole("button", { name: "View Google Docs details" }).click();
    await apps(page).getByRole("button", { name: "Add another account to Google Docs" }).click();
    await expect(page.getByRole("region", { name: "Google Docs" }).getByText("Connecting...")).toBeVisible();
    expect(writes.map(([method, path]) => `${method} ${path}`)).toEqual(["POST /v1/google/login"]);
  });

  test("a second app offers the connected account and lets the user switch", async ({ page }, info) => {
    const { writes } = await daemon(page);
    const tasks = apps(page).locator('[data-google-service="tasks"]');
    await tasks.getByRole("button", { name: "Connect Google Tasks" }).click();
    await page.getByRole("button", { name: "Use ana@example.com" }).click();
    const other = tasks.getByRole("button", { name: "Use another account" });
    await expect(other).toBeVisible();
    await page.setViewportSize({ width: 390, height: 800 });
    await tasks.scrollIntoViewIfNeeded();
    expect(await apps(page).evaluate((dialog) => dialog.scrollWidth - dialog.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath("another-account-phone.png") });
    await other.click();
    await expect(other).toHaveCount(0);
    await expect(tasks.getByText("Connecting...")).toBeVisible();
    expect(writes).toEqual([
      ["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String), account: "1001" }],
      ["POST", "/v1/google/login/cancel", { attempt: expect.any(String) }],
      ["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String) }],
    ]);
  });

  test("choosing another account still signs in when the answer after the cancel is slow", async ({ page }) => {
    const { writes } = await daemon(page, { slowAfterCancel: true });
    const tasks = apps(page).locator('[data-google-service="tasks"]');
    await tasks.getByRole("button", { name: "Connect Google Tasks" }).click();
    await page.getByRole("button", { name: "Use ana@example.com" }).click();
    await tasks.getByRole("button", { name: "Use another account" }).click();
    await expect.poll(() => writes.length).toBe(3);
    expect(writes[2]).toEqual(["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String) }]);
  });

  test("a late answer to a cancel leaves the next sign-in on the page", async ({ page }) => {
    await daemon(page, { lateCancelAnswer: true });
    const tasks = apps(page).locator('[data-google-service="tasks"]');
    await apps(page).getByRole("button", { name: "View Google Docs details" }).click();
    await apps(page).getByRole("button", { name: "Add another account to Google Docs" }).click();
    const answered = page.waitForResponse("**/v1/google/login/cancel");
    await apps(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await apps(page).getByRole("button", { name: "Back to apps" }).click();
    await tasks.getByRole("button", { name: "Connect Google Tasks" }).click();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(tasks.getByText("Connecting...")).toBeVisible();
    await answered;
    await page.waitForTimeout(500);
    // Read once: a later overview would repair the page and hide the loss.
    expect(await tasks.getByText("Connecting...").count()).toBe(1);
  });

  test("when Google refuses the connected account, another account is still one click away", async ({ page }) => {
    const { writes } = await daemon(page, { refusesKnown: true });
    const tasks = apps(page).locator('[data-google-service="tasks"]');
    await tasks.getByRole("button", { name: "Connect Google Tasks" }).click();
    await page.getByRole("button", { name: "Use ana@example.com" }).click();
    await expect(tasks.getByRole("alert")).toHaveText("The administrator blocks this access.");
    await tasks.getByRole("button", { name: "Use another account" }).click();
    await expect(tasks.getByText("Connecting...")).toBeVisible();
    await expect(tasks.getByRole("alert")).toHaveCount(0);
    expect(writes.at(-1)).toEqual(["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String) }]);
  });

  test("Connect on an app's own page can reuse a connected account", async ({ page }) => {
    const { writes } = await daemon(page);
    await apps(page).getByRole("button", { name: "View Google Tasks details" }).click();
    const detail = page.getByRole("region", { name: "Google Tasks" });
    await detail.getByRole("button", { name: "Connect Google Tasks" }).click();
    await page.getByRole("button", { name: "Use ana@example.com" }).click();
    await expect(detail.getByRole("button", { name: "Use another account" })).toBeVisible();
    expect(writes).toEqual([["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String), account: "1001" }]]);
  });

  for (const [name, setup] of [
    ["two accounts work", { others: [{ id: "1002", email: "bo@example.com", problem: null }] }],
    ["the only account is signed out", { signedOut: true }],
  ] as const) {
    test(`the account picker offers another sign-in when ${name}`, async ({ page }) => {
      const { writes } = await daemon(page, { ...setup, others: "others" in setup ? [...setup.others] : [] });
      await apps(page).getByRole("button", { name: "Connect Google Tasks" }).click();
      await expect(page.getByRole("button", { name: "Use ana@example.com" })).toBeVisible();
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(apps(page).getByText("Connecting...").first()).toBeVisible();
      expect(writes).toEqual([["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String) }]]);
    });
  }
});
