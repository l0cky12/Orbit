import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("Manage saves only changed blocks and shows the current default after reload", async ({ page }) => {
  let email = "one@example.test";
  let botBlocks = {};
  await page.route("**/v1/connectors", route => route.fulfill({ json: { connectors: [], presets: [] } }));
  await page.route("**/v1/slack", route => route.fulfill({ json: { workspaces: [] } }));
  await page.route("**/v1/google", route => route.fulfill({ json: {
    services: [{ id: "gmail", label: "Gmail", description: "Email", accounts: [{ email }] }],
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
  await page.getByRole("button", { name: "Connect apps", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Apps" })).toBeVisible();
  email = "updated@example.test";
  await page.keyboard.press("Escape");
  await expect(page.getByText("Default account · " + email)).toBeVisible();
  await expect(block).toBeChecked();
  await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await expect(block).toHaveCount(0);
  email = "two@example.test";
  await page.reload();
  await manage.click();
  await expect(page.getByText("Default account · " + email)).toBeVisible();
  await expect(block).toBeChecked();
});

test("Manage keeps drafts across views and saves rules from Settings", async ({ page }) => {
  await openApp(page, "/?demo&bot=marlow");
  const gear = page.getByRole("button", { name: "Manage Bot", exact: true });
  await gear.click();
  const manager = page.getByRole("dialog", { name: "Manage Marlow" });
  const knowledge = manager.getByRole("button", { name: "Knowledge" });
  const settings = manager.getByRole("button", { name: "Settings", exact: true });
  await expect(settings).toHaveAttribute("aria-pressed", "true");
  await manager.locator(".bot-card button").click();
  await expect(page.getByRole("dialog", { name: "Voice of Marlow" })).toBeVisible();
  await page.keyboard.press("Escape");
  await knowledge.click();
  await manager.getByLabel("Rules").fill("Use short sentences.");
  await settings.click();
  await manager.getByRole("button", { name: "Save", exact: true }).click();
  await expect(manager).toHaveCount(0);
  await gear.click();
  await knowledge.click();
  await expect(manager.getByLabel("Rules")).toHaveValue("Use short sentences.");
  await manager.getByRole("button", { name: "Manage skills" }).click();
  await expect(page.getByRole("dialog", { name: "Apps" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(manager).toBeVisible();
  expect(await manager.locator("form").evaluate(form => form.scrollWidth <= form.clientWidth)).toBe(true);
});
