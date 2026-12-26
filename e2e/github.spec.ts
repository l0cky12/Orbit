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
