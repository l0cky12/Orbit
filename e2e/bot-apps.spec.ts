import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("Manage saves only changed blocks and shows the current default after reload", async ({ page }) => {
  let email = "one@example.test";
  let botBlocks = {};
  await page.route("**/v1/connectors", route => route.fulfill({ json: { connectors: [] } }));
  await page.route("**/v1/slack", route => route.fulfill({ json: { workspaces: [] } }));
  await page.route("**/v1/google", route => route.fulfill({ json: {
    services: [{ id: "gmail", label: "Gmail", accounts: [{ email }] }],
  } }));
  await page.route("**/v1/permissions", route => {
    if (route.request().method() === "PUT") {
      expect(route.request().postDataJSON()).toEqual({ botId: "marlow", blocked: { "orbit-gmail": true } });
      botBlocks = { marlow: ["orbit-gmail"] };
    }
    return route.fulfill({ json: { botBlocks } });
  });
  const manage = page.locator('[data-action="manage"]').first();
  const block = page.getByRole("switch", { name: "Block Gmail" });
  await openApp(page, "/?demo&agentd&bot=marlow");
  await manage.click();
  await expect(page.getByText("Default account · " + email)).toBeVisible();
  await block.click();
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(block).toHaveCount(0);
  email = "two@example.test";
  await page.reload();
  await manage.click();
  await expect(page.getByText("Default account · " + email)).toBeVisible();
  await expect(block).toBeChecked();
});
