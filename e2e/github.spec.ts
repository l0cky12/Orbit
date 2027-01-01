import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("GitHub Connect opens a local tab and follows the remote account without a CLI", async ({ page, context }) => {
  const url = "https://github.com/login/device";
  await context.route(url, (route) => route.fulfill({ body: "GitHub device approval" }));
  const preset = { id: "github", label: "GitHub", description: "Repositories", fields: [], cli: null };
  const auth = { type: "oauth", signedIn: false, account: "" };
  const connector = {
    name: "github", preset: "github", enabled: true, status: "needs_sign_in",
    server: { type: "http", url: "https://api.githubcopilot.com/mcp/", auth },
    tools: [], health: { checkedAt: null, toolErrors: [] },
    login: null as null | { state: string; userCode: string; url: string },
  };
  let installed = false;
  const requests: string[] = [];
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith("/v1/connectors") && path !== "/v1/google" && path !== "/v1/slack") return route.fulfill({ status: 404 });
    if (path === "/v1/google") return route.fulfill({ json: { services: [] } });
    if (path === "/v1/slack") return route.fulfill({ json: { workspaces: [] } });
    if (request.method() === "GET" && path === "/v1/connectors")
      return route.fulfill({ json: { presets: [preset], connectors: installed ? [connector] : [] } });
    requests.push(path);
    if (path === "/v1/connectors") {
      expect(request.postDataJSON()).toEqual({ preset: "github", values: {} });
      installed = true;
    } else if (path === "/v1/connectors/github/login") {
      connector.login = { state: "pending", userCode: "ABCD-EFGH", url };
    } else if (path === "/v1/connectors/github/login/cancel") connector.login = null;
    return route.fulfill({ json: { connector } });
  });
  await openApp(page, "/?demo&agentd");
  await page.keyboard.press("Control+Shift+M");
  for (const label of ["Connect GitHub", "Sign in"]) {
    const opened = context.waitForEvent("page");
    await page.getByRole("button", { name: label, exact: true }).click();
    const tab = await opened;
    await expect(tab).toHaveURL(url);
    await tab.close();
    await expect(page.getByText("ABCD-EFGH")).toBeVisible();
    await expect(page.locator(".dialog-connector input")).toHaveCount(0);
    if (label === "Connect GitHub") await page.getByRole("button", { name: "Cancel", exact: true }).click();
  }
  connector.login = null;
  connector.status = "connected";
  auth.signedIn = true;
  auth.account = "octocat";
  await expect(page.getByText("Signed in as octocat")).toBeVisible();
  expect(requests).toEqual(["/v1/connectors", "/v1/connectors/github/login", "/v1/connectors/github/login/cancel", "/v1/connectors/github/login"]);
});

for (const method of ["cli", "token"] as const) {
  test(`GitHub Connect offers ${method === "cli" ? "GitHub CLI" : "a token"} without a device client`, async ({ page, context }) => {
    const preset = {
      id: "github", label: "GitHub", description: "Repositories",
      setup: "Create a token on GitHub.", setupUrl: "https://github.com/settings/personal-access-tokens/new",
      fields: [{ name: "token", label: "Personal access token", secret: true }],
      cli: { program: "gh", command: "gh auth login" },
    };
    const login = method === "cli" ? { state: "ready", account: "octocat" } : { state: "missing" };
    const auth = method === "cli" ? { type: "cli", program: "gh" } : { type: "token", header: "Authorization", hasToken: true };
    const connector = {
      name: "github", preset: "github", enabled: true, status: "connected",
      server: { type: "http", url: "https://api.githubcopilot.com/mcp/", auth },
      tools: [], health: { checkedAt: null, toolErrors: [] }, login: null,
    };
    const writes: unknown[] = [];
    await context.route("https://github.com/login/device", (route) => route.abort());
    await page.route("**/v1/**", (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/v1/google") return route.fulfill({ json: { services: [] } });
      if (path === "/v1/slack") return route.fulfill({ json: { workspaces: [] } });
      if (path === "/v1/connectors/cli/gh") return route.fulfill({ json: { login } });
      if (path === "/v1/connectors" && request.method() === "GET")
        return route.fulfill({ json: { presets: [preset], connectors: writes.length ? [connector] : [] } });
      if (!path.startsWith("/v1/connectors")) return route.fulfill({ status: 404 });
      writes.push([path, request.postDataJSON()]);
      return route.fulfill({ json: { connector } });
    });
    await openApp(page, "/?demo&agentd");
    await page.keyboard.press("Control+Shift+M");
    await page.getByRole("button", { name: "Connect GitHub" }).click();
    const token = page.getByLabel("Personal access token");
    await expect(token).toHaveAttribute("type", "password");
    expect(writes).toEqual([]);
    if (method === "cli") {
      await expect(page.getByText(/signed in .*octocat/)).toBeVisible();
      await page.getByRole("button", { name: "Use this sign-in" }).click();
    } else {
      await token.fill("test-token");
      await page.getByRole("button", { name: "Connect", exact: true }).click();
    }
    await expect(page.getByRole("dialog", { name: "GitHub", exact: true })).toContainText(method === "cli" ? "Uses the sign-in of gh" : "Token saved");
    expect(writes).toEqual([["/v1/connectors", method === "cli" ? { preset: "github", cli: true } : { preset: "github", values: { token: "test-token" } }]]);
    expect(context.pages()).toHaveLength(1);
  });
}

test("GitHub App opens the broker once and shows personal and organization repository access", async ({ page, context }, info) => {
  const url = "https://oauth.example.com/oauth/github/start?app_state=sample";
  const setupUrl = "https://github.com/apps/skydocked-example/installations/new";
  const preset = { id: "github", label: "GitHub", githubApp: true, description: "Repositories", setupUrl, fields: [], cli: null };
  const auth = { type: "oauth", signedIn: false };
  const connector = {
    name: "github", preset: "github", enabled: true, status: "needs_sign_in",
    server: { type: "http", url: "https://api.githubcopilot.com/mcp/", auth },
    tools: [], health: { checkedAt: null, toolErrors: [] },
    login: null as null | { state: string; phase: string; url: string },
  };
  let added = false;
  await context.route(url, (route) => route.fulfill({ body: "GitHub account picker" }));
  await page.route("**/v1/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/v1/google") return route.fulfill({ json: { services: [] } });
    if (path === "/v1/slack") return route.fulfill({ json: { workspaces: [] } });
    if (request.method() === "GET" && path === "/v1/connectors")
      return route.fulfill({ json: { presets: [preset], connectors: added ? [connector] : [] } });
    if (path === "/v1/connectors") added = true;
    else if (path === "/v1/connectors/github/login") connector.login = { state: "pending", phase: "authorize", url };
    else if (path === "/v1/connectors/github/login/cancel") connector.login = null;
    else return route.fulfill({ status: 404 });
    return route.fulfill({ json: { connector } });
  });
  await openApp(page, "/?demo&agentd");
  await page.keyboard.press("Control+Shift+M");
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Sign in with GitHub" }).click();
  const tab = await opened;
  await expect(tab).toHaveURL(url);
  expect(context.pages()).toHaveLength(2);
  await tab.close();
  const dialog = page.getByRole("dialog", { name: "GitHub", exact: true });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const retry = context.waitForEvent("page");
  await dialog.getByRole("button", { name: "Sign in with GitHub" }).click();
  const second = await retry;
  await expect(second).toHaveURL(url);
  await second.close();
  connector.login = { state: "pending", phase: "install", url: setupUrl };
  await expect(page.getByRole("link", { name: "Choose repositories" })).toHaveAttribute("href", setupUrl);
  await dialog.screenshot({ path: info.outputPath("install.png") });
  connector.login = null;
  connector.status = "connected";
  Object.assign(auth, { signedIn: true, account: "octocat", installations: [
    { owner: "octocat", id: 12, organization: false, selection: "all" },
    { owner: "octo-org", id: 14, organization: true, selection: "selected" },
  ] });
  await expect(dialog.getByText("Signed in as octocat")).toBeVisible();
  await expect(dialog.getByText("All repositories", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Selected repositories", { exact: true })).toBeVisible();
  const links = dialog.getByRole("link", { name: "Manage access" });
  await expect(links.first()).toHaveAttribute("href", "https://github.com/settings/installations/12");
  await expect(links.last()).toHaveAttribute("href", "https://github.com/organizations/octo-org/settings/installations/14");
  await dialog.screenshot({ path: info.outputPath("access.png") });
  const again = context.waitForEvent("page");
  await dialog.getByRole("button", { name: "Sign in again" }).click();
  await (await again).close();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog.getByText("Signed in as octocat")).toBeVisible();
});

test("GitHub keeps its catalog description and moves controls behind Manage", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Control+Shift+M");
  const apps = page.getByRole("dialog", { name: "Apps" });
  const row = apps.locator(".setting-row").filter({ has: page.getByRole("button", { name: "View GitHub details" }) });
  const description = await row.locator("small").innerText();
  await row.getByRole("button", { name: "Connect GitHub" }).click();
  const dialog = page.getByRole("dialog", { name: "GitHub", exact: true });
  await expect(dialog.getByText("Connected, 3 tools")).toBeVisible();
  await dialog.getByRole("button", { name: "Check now" }).click();
  await expect(dialog.getByText(/Answered in 42 ms/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await apps.getByRole("combobox").fill("pull requests");
  await apps.getByRole("combobox").press("Tab");
  await expect(row.locator("small")).toHaveText(description);
  await expect(row.locator("button")).toHaveCount(2);
  await expect(row).not.toContainText(/Connected|checked at|\d+ tools|\d+ ms/);
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const manage = row.getByRole("button", { name: "Manage GitHub" });
  await manage.click();
  const detail = apps.getByRole("region", { name: "GitHub", exact: true });
  await expect(dialog).toBeHidden();
  await expect(detail.locator(".app-permissions > summary")).toBeVisible();
  await detail.getByRole("switch", { name: "Use github" }).click();
  await expect(detail.getByText("Turned off")).toBeVisible();
  await expect(detail.locator(".app-permissions")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await expect(row.locator("small")).toHaveText(description);
  await expect(manage).toBeVisible();
  await expect(row.getByRole("switch")).toHaveCount(0);
});
