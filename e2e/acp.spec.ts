import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test("reviews a registry entry and manages a local command in the demo", async ({ page }, info) => {
  await openApp(page);
  const settings = await openSettingsPage(page, "providers");
  const button = (name: string | RegExp) => settings.getByRole("button", { name, exact: typeof name === "string" });
  await button("Add your own agent").click();
  await settings.getByText("Search the ACP registry").press("Enter");
  const registry = { agents: [
    { name: "Example assistant", distribution: { npx: { package: "@example/demo@1.0.0", args: ["one two", ""] } } },
    { name: "Unpinned", distribution: { npx: { package: "demo@latest" } } },
  ] };
  await settings.getByLabel(/^Add registry source/).setInputFiles({
    name: "registry.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(registry)),
  });
  await settings.getByLabel("Search agents").fill("example");
  await button(/^Review Example assistant/).click();
  await expect(settings.getByLabel(/^npm package/)).toHaveValue("@example/demo@1.0.0");
  await expect(settings.getByLabel("Argument 1", { exact: true })).toHaveValue("one two");
  await button("Remove argument 2").click();
  await button("Add argument").click();
  await settings.getByLabel("Argument 2", { exact: true }).fill("--demo");
  await settings.getByLabel(/^npm package/).fill("/opt/demo/agent");
  await settings.getByLabel(/^Accent color/).fill("#2266ff");
  await button("Add agent").click();
  const trust = settings.getByRole("checkbox", { name: /^I trust/ });
  await expect(trust).toBeFocused();
  await trust.check();
  await page.screenshot({ path: info.outputPath("acp-command-demo.png") });
  await button("Add agent").click();
  await button("Disable agent").click();
  await expect(button("Test connection")).toBeDisabled();
  await button("Enable agent").click();
  await button("Test connection").click();
  await expect(settings.getByText(/The demo cannot run commands/)).toBeVisible();
  await button("Edit agent").click();
  await expect(settings.getByLabel("Argument 2", { exact: true })).toHaveValue("--demo");
  await settings.getByLabel("Name", { exact: true }).fill("Renamed assistant");
  await trust.check();
  await button("Save changes").click();
  await expect(settings.getByText("Agent updated.")).toBeVisible();
  await button("Remove this agent").click();
  await button("Remove agent").click();
  await expect(button("Add your own agent")).toBeVisible();
});
