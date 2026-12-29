import { expect, test, type Page } from "@playwright/test";
import { allowGoogleSharing, CLAUDE, openApp, openSettingsPage } from "./helpers";

const CODEX = "Codex (OpenAI)";
const PRIVACY = "https://www.skydocked.com/privacy#sharing";
const consentFor = (page: Page, label = CLAUDE) => page.getByRole("dialog", { name: `Share Google data with ${label}?` });
const apps = (page: Page) => page.getByRole("dialog", { name: "Apps" });
const card = (page: Page) => page.getByRole("dialog", { name: "Settings" }).locator("[data-google-sharing]");
const row = (page: Page, label: string) => card(page).locator(".setting-row").filter({ has: page.getByText(label, { exact: true }) });

async function openApps(page: Page) {
  await openApp(page);
  await page.keyboard.press("Control+Shift+M");
  await expect(apps(page)).toBeVisible();
}

async function showSharing(page: Page) {
  await page.keyboard.press("Escape");
  await expect(apps(page)).toHaveCount(0);
  await openSettingsPage(page, "permissions");
  await expect(card(page)).toBeVisible();
}

async function returnToApps(page: Page) {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await page.keyboard.press("Control+Shift+M");
  await expect(apps(page)).toBeVisible();
}

test.describe("simulated app", () => {
  test("declining connects nothing and shares nothing, however it is dismissed", async ({ page }, info) => {
    await openApps(page);
    const gmail = apps(page).locator('[data-google-service="gmail"]');
    await expect(apps(page).locator("[data-google-sharing]")).toHaveCount(0);
    await gmail.getByRole("button", { name: "Connect Gmail" }).click();
    const consent = consentFor(page);
    await expect(consent).toBeVisible();
    await expect(consent.getByText("Sharing is separate from Google sign-in.")).toBeVisible();
    await expect(consent.getByText(/Your account email addresses and contacts, mail and drafts, documents, spreadsheets, presentations and files, and calendar event and task details\./)).toBeVisible();
    await expect(consent.getByText(/past chat results and new data, even while you’re away/)).toBeVisible();
    await expect(consent.getByText("Only allow providers whose terms and settings rule out training shared models on your Google data.")).toBeVisible();
    await expect(consent.getByRole("link", { name: /How sharing works/ })).toHaveAttribute("href", PRIVACY);
    await expect(consent.getByRole("button", { name: `Allow ${CLAUDE} and continue to Google` })).toBeVisible();
    await consent.screenshot({ path: info.outputPath("google-sharing-consent.png") });
    await consent.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator("dialog.dialog-google-sharing")).toHaveCount(0);
    await gmail.getByRole("button", { name: "Connect Gmail" }).click();
    await expect(consent).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(consent).toHaveCount(0);
    await expect(apps(page)).toBeVisible();
    await expect(gmail.getByText("Connecting...")).toHaveCount(0);
    await expect(gmail.getByRole("button", { name: "Connect Gmail" })).toBeEnabled();
    await expect(apps(page).getByText("Connected", { exact: true })).toHaveCount(0);
    await expect(apps(page).getByText("ana@example.com", { exact: false })).toHaveCount(0);
    await showSharing(page);
    await expect(row(page, CLAUDE).locator("[data-sharing-state]")).toHaveText("Not sharing");
    await expect(row(page, CODEX).locator("[data-sharing-state]")).toHaveText("Not sharing");
  });

  test("one yes covers a single app now and every later app, account and reconnect", async ({ page }, info) => {
    await openApps(page);
    const gmail = apps(page).locator('[data-google-service="gmail"]');
    const calendar = apps(page).locator('[data-google-service="calendar"]');
    await gmail.getByRole("button", { name: "Connect Gmail" }).click();
    await allowGoogleSharing(page);
    await expect(gmail.getByText("ana@example.com · Default")).toBeVisible();
    const search = apps(page).getByRole("combobox");
    await search.fill("Google Calendar");
    await calendar.getByRole("button", { name: "Connect Google Calendar" }).click();
    await page.getByRole("button", { name: "Use ana@example.com" }).click();
    await search.clear();
    await expect(consentFor(page)).toHaveCount(0);
    await expect(calendar.getByText("Connecting...")).toBeVisible();
    await expect(calendar.getByText("ana@example.com · Default")).toBeVisible();
    await gmail.getByRole("button", { name: "Add another account to Gmail" }).click();
    await expect(consentFor(page)).toHaveCount(0);
    await expect(gmail.getByText("Connecting...")).toBeVisible();
    await expect(gmail.getByText("Connected", { exact: true })).toHaveCount(2);
    await showSharing(page);
    await expect(row(page, CLAUDE).locator("[data-sharing-state]")).toHaveText("Sharing");
    await expect(row(page, CLAUDE).locator("[data-sharing-chosen]")).toBeVisible();
    await expect(row(page, CODEX).locator("[data-sharing-state]")).toHaveText("Not sharing");
    await card(page).screenshot({ path: info.outputPath("google-sharing-card.png") });
  });

  test("connecting an app asks once, and cancelling the question connects nothing", async ({ page }) => {
    await openApps(page);
    const gmail = apps(page).locator('[data-google-service="gmail"]');
    await gmail.getByRole("button", { name: "Connect Gmail" }).click();
    await expect(consentFor(page)).toBeVisible();
    await consentFor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(consentFor(page)).toHaveCount(0);
    await expect(apps(page).getByText("Connecting...")).toHaveCount(0);
    await gmail.getByRole("button", { name: "Connect Gmail" }).click();
    await allowGoogleSharing(page);
    await expect(gmail.getByText("ana@example.com · Default")).toBeVisible();
    await apps(page).locator('[data-google-service="docs"]').getByRole("button", { name: "Connect Google Docs" }).click();
    await expect(consentFor(page)).toHaveCount(0);
  });

  test("stopping is confirmed, keeps the accounts, and the next connect asks again", async ({ page }, info) => {
    await openApps(page);
    const docs = apps(page).locator('[data-google-service="docs"]');
    await docs.getByRole("button", { name: "Connect Google Docs" }).click();
    await allowGoogleSharing(page);
    await expect(docs.getByText("ana@example.com · Default")).toBeVisible();
    await showSharing(page);
    const stop = card(page).getByRole("button", { name: `Stop sharing Google data with ${CLAUDE}` });
    await stop.click();
    const confirm = page.getByRole("dialog", { name: `Stop sharing Google data with ${CLAUDE}?` });
    await expect(confirm.getByText(/Your Google accounts stay connected/)).toBeVisible();
    await confirm.screenshot({ path: info.outputPath("google-sharing-stop.png") });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    // The closing animation keeps the old dialog mounted briefly.
    await expect(page.locator("dialog.dialog-google-sharing")).toHaveCount(0);
    await expect(row(page, CLAUDE).locator("[data-sharing-state]")).toHaveText("Sharing");
    await stop.click();
    await confirm.getByRole("button", { name: "Stop sharing", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(row(page, CLAUDE).locator("[data-sharing-state]")).toHaveText("Not sharing");
    await returnToApps(page);
    await expect(docs.getByText("ana@example.com · Default")).toBeVisible();
    await docs.getByRole("button", { name: "Add another account to Google Docs" }).click();
    await expect(consentFor(page)).toBeVisible();
    await consentFor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(docs.getByText("Connected", { exact: true })).toHaveCount(1);
  });

  test("another provider can be approved from Settings without touching the chosen one", async ({ page }) => {
    await openApps(page);
    await showSharing(page);
    await card(page).getByRole("button", { name: `Allow sharing Google data with ${CODEX}` }).click();
    const consent = consentFor(page, CODEX);
    await expect(consent.getByRole("button", { name: `Allow sharing with ${CODEX}` })).toBeVisible();
    await expect(consent.getByText("To leave sharing off, cancel before choosing Allow.")).toBeVisible();
    await consent.getByRole("button", { name: `Allow sharing with ${CODEX}` }).click();
    await expect(consent).toHaveCount(0);
    await expect(row(page, CODEX).locator("[data-sharing-state]")).toHaveText("Sharing");
    await expect(row(page, CLAUDE).locator("[data-sharing-state]")).toHaveText("Not sharing");
    await returnToApps(page);
    await expect(apps(page).getByText("Connecting...")).toHaveCount(0);
    await apps(page).locator('[data-google-service="gmail"]').getByRole("button", { name: "Connect Gmail" }).click();
    await expect(consentFor(page)).toBeVisible();
  });

  test("the consent scrolls on a short screen without hiding its two buttons", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    await page.goto("/?demo");
    await expect(page.locator("#composer-input")).toBeVisible();
    await page.keyboard.press("Control+Shift+M");
    await apps(page).getByRole("button", { name: "Connect Gmail" }).click();
    const consent = consentFor(page);
    await expect(consent.getByRole("button", { name: `Allow ${CLAUDE} and continue to Google` })).toBeInViewport();
    await expect(consent.getByRole("button", { name: "Cancel" })).toBeInViewport();
    const link = consent.getByRole("link", { name: /How sharing works/ });
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeInViewport();
  });
});

type Write = [string, string, unknown];
interface Setup {
  allowed?: boolean;
  readFails?: boolean;
  grantStays?: boolean;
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
  let allowed = setup.allowed ?? false;
  let label = CLAUDE;
  let login: unknown = null;
  let heldFor = 0;
  const account = { id: "1001", email: "ana@example.com", problem: setup.signedOut ? "Google ended this sign-in." : null };
  const services = [
    { id: "docs", label: "Google Docs", description: "Documents", accounts: [account, ...(setup.others ?? [])] },
    { id: "tasks", label: "Google Tasks", description: "Tasks", accounts: [] },
  ];
  const sharing = () => ({ recipients: [{ id: "claude", label, allowed }, { id: "codex", label: CODEX, allowed: false }], defaultId: "claude" });
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/v1/connectors") return route.fulfill({ json: { connectors: [], presets: [] } });
    if (pathname === "/v1/slack") return route.fulfill({ json: { workspaces: [] } });
    if (pathname === "/v1/google/sharing") {
      if (request.method() === "GET") return setup.readFails ? route.fulfill({ status: 500, json: { error: "agentd could not read the sharing choice." } }) : route.fulfill({ json: sharing() });
      writes.push([request.method(), pathname, request.postDataJSON()]);
      if (!setup.grantStays) allowed = request.postDataJSON().allowed;
      return route.fulfill({ json: sharing() });
    }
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
  return { writes, rename: () => void (label = "Claude (renamed)") };
}

test.describe("agentd", () => {
  test("declining sends neither a grant nor a sign-in", async ({ page }) => {
    const { writes } = await daemon(page);
    const docs = apps(page).locator('[data-google-service="docs"]');
    await docs.getByRole("button", { name: "Add another account to Google Docs" }).click();
    await consentFor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(consentFor(page)).toHaveCount(0);
    expect(writes).toEqual([]);
    await expect(docs.getByText("Connecting...")).toHaveCount(0);
  });

  test("granting writes exactly the recipient and the yes, and only then signs in", async ({ page }) => {
    const { writes } = await daemon(page);
    await apps(page).locator('[data-google-service="docs"]').getByRole("button", { name: "Add another account to Google Docs" }).click();
    await allowGoogleSharing(page);
    await expect(apps(page).getByText("Connecting...").first()).toBeVisible();
    expect(writes).toEqual([
      ["PUT", "/v1/google/sharing", { recipient: "claude", allowed: true }],
      ["POST", "/v1/google/login", { service: "docs", attempt: expect.any(String) }],
    ]);
  });

  test("Reconnect asks like any other way in, and an approved provider skips the question", async ({ page }) => {
    const { writes } = await daemon(page, { signedOut: true });
    const reconnect = apps(page).getByRole("button", { name: "Reconnect ana@example.com to Google Docs" });
    await reconnect.click();
    await consentFor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator("dialog.dialog-google-sharing")).toHaveCount(0);
    expect(writes).toEqual([]);
    await reconnect.click();
    await allowGoogleSharing(page);
    await expect(apps(page).getByText("Connecting...").first()).toBeVisible();
    expect(writes.map(([method, path]) => `${method} ${path}`)).toEqual(["PUT /v1/google/sharing", "POST /v1/google/login"]);
  });

  test("an approved provider connects with no question and no grant", async ({ page }) => {
    const { writes } = await daemon(page, { allowed: true });
    await apps(page).getByRole("button", { name: "Add another account to Google Docs" }).click();
    await expect(apps(page).getByText("Connecting...").first()).toBeVisible();
    await expect(consentFor(page)).toHaveCount(0);
    expect(writes.map(([method, path]) => `${method} ${path}`)).toEqual(["POST /v1/google/login"]);
  });

  test("a second app offers the connected account and lets the user switch", async ({ page }, info) => {
    const { writes } = await daemon(page, { allowed: true });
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
    const { writes } = await daemon(page, { allowed: true, slowAfterCancel: true });
    const tasks = apps(page).locator('[data-google-service="tasks"]');
    await tasks.getByRole("button", { name: "Connect Google Tasks" }).click();
    await page.getByRole("button", { name: "Use ana@example.com" }).click();
    await tasks.getByRole("button", { name: "Use another account" }).click();
    await expect.poll(() => writes.length).toBe(3);
    expect(writes[2]).toEqual(["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String) }]);
  });

  test("a late answer to a cancel leaves the next sign-in on the page", async ({ page }) => {
    await daemon(page, { allowed: true, lateCancelAnswer: true });
    const tasks = apps(page).locator('[data-google-service="tasks"]');
    await apps(page).getByRole("button", { name: "Add another account to Google Docs" }).click();
    const answered = page.waitForResponse("**/v1/google/login/cancel");
    await apps(page).getByRole("button", { name: "Cancel", exact: true }).click();
    await tasks.getByRole("button", { name: "Connect Google Tasks" }).click();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(tasks.getByText("Connecting...")).toBeVisible();
    await answered;
    await page.waitForTimeout(500);
    // Read once: a later overview would repair the page and hide the loss.
    expect(await tasks.getByText("Connecting...").count()).toBe(1);
  });

  test("when Google refuses the connected account, another account is still one click away", async ({ page }) => {
    const { writes } = await daemon(page, { allowed: true, refusesKnown: true });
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
    const { writes } = await daemon(page, { allowed: true });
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
      const { writes } = await daemon(page, { allowed: true, ...setup, others: "others" in setup ? [...setup.others] : [] });
      await apps(page).getByRole("button", { name: "Connect Google Tasks" }).click();
      await expect(page.getByRole("button", { name: "Use ana@example.com" })).toBeVisible();
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(apps(page).getByText("Connecting...").first()).toBeVisible();
      expect(writes).toEqual([["POST", "/v1/google/login", { service: "tasks", attempt: expect.any(String) }]]);
    });
  }

  test("stopping writes allowed:false and leaves the sign-in alone", async ({ page }) => {
    const { writes } = await daemon(page, { allowed: true });
    await showSharing(page);
    await card(page).getByRole("button", { name: `Stop sharing Google data with ${CLAUDE}` }).click();
    await page.getByRole("dialog", { name: `Stop sharing Google data with ${CLAUDE}?` }).getByRole("button", { name: "Stop sharing", exact: true }).click();
    await expect(row(page, CLAUDE).locator("[data-sharing-state]")).toHaveText("Not sharing");
    expect(writes).toEqual([["PUT", "/v1/google/sharing", { recipient: "claude", allowed: false }]]);
  });

  test("when the choice cannot be read, nothing is granted, nothing connects and the person is told", async ({ page }) => {
    const writes: Write[] = [];
    await page.route("**/v1/google/sharing", (route) => route.fulfill({ status: 500, json: { error: "agentd could not read the sharing choice." } }));
    await page.route("**/v1/google/login", (route) => {
      writes.push(["POST", "/v1/google/login", null]);
      return route.fulfill({ status: 500 });
    });
    await page.route("**/v1/connectors", (route) => route.fulfill({ json: { connectors: [], presets: [] } }));
    await page.route("**/v1/slack", (route) => route.fulfill({ json: { workspaces: [] } }));
    await page.route("**/v1/google", (route) => route.fulfill({ json: { configured: true, services: [{ id: "docs", label: "Google Docs", description: "Documents", accounts: [] }], login: null } }));
    await openApp(page, "/?demo&agentd");
    await openSettingsPage(page, "permissions");
    await expect(card(page).getByRole("alert")).toContainText("could not check who may receive your Google data");
    await expect(card(page).getByRole("button", { name: /sharing Google data/ })).toHaveCount(0);
    await returnToApps(page);
    await apps(page).getByRole("button", { name: "Connect Google Docs" }).click();
    await expect(page.locator(".toast", { hasText: "Google was not connected" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: /Share Google data/ })).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test("a grant the daemon does not confirm signs nobody in", async ({ page }) => {
    const { writes } = await daemon(page, { grantStays: true });
    await apps(page).getByRole("button", { name: "Add another account to Google Docs" }).click();
    await consentFor(page).getByRole("button", { name: `Allow ${CLAUDE} and continue to Google` }).click();
    await expect(consentFor(page).getByRole("alert")).toContainText("could not confirm");
    await consentFor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(apps(page).getByText("Connecting...")).toHaveCount(0);
    expect(writes.map(([method, path]) => `${method} ${path}`)).toEqual(["PUT /v1/google/sharing"]);
  });

  test("a provider renamed while the consent was open is not granted", async ({ page }) => {
    const { writes, rename } = await daemon(page);
    await apps(page).getByRole("button", { name: "Add another account to Google Docs" }).click();
    await expect(consentFor(page)).toBeVisible();
    rename();
    await consentFor(page).getByRole("button", { name: `Allow ${CLAUDE} and continue to Google` }).click();
    await expect(consentFor(page).getByRole("alert")).toContainText("changed while you were reading");
    await consentFor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(apps(page).getByText("Connecting...")).toHaveCount(0);
    expect(writes).toEqual([]);
  });
});
