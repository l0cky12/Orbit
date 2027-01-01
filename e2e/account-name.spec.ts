import { expect, test, type Page } from "@playwright/test";
import { firstRunShell } from "./fixtures/first-run-shell.mjs";

/** The desktop shell is simulated by `firstRunShell`, and a reload acts like a restart. */
async function launch(page: Page) {
  await page.addInitScript(firstRunShell, { claude: "signed-in" });
  await page.goto("/");
}

async function finishSetup(page: Page, name: string) {
  const wizard = page.getByRole("dialog", { name: "Set up Skydocked" });
  await wizard.getByRole("textbox", { name: "Your name" }).fill(name);
  await wizard.getByRole("button", { name: "Continue", exact: true }).click();
  await wizard.locator('[data-action="onboarding-done"]').click();
  await expect(wizard).toHaveCount(0);
}

async function expectAccount(page: Page, name: string) {
  await expect(page.locator(".sidebar-account-name")).toHaveText(name);
  await expect(page.getByRole("button", { name: `Account menu, ${name}`, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.locator(".people li")).toHaveText([`${name}Owner`]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".people")).toHaveCount(0);
}

test("without a name, the account is this computer, also after a restart", async ({ page }) => {
  await launch(page);
  await finishSetup(page, "");
  await expectAccount(page, "This computer");
  await page.reload();
  await expectAccount(page, "This computer");
});

test("the account has the name from setup, until the user deletes it in Memory", async ({ page }) => {
  await launch(page);
  await finishSetup(page, "Robin Vale");
  await expectAccount(page, "Robin Vale");
  await page.reload();
  await expectAccount(page, "Robin Vale");
  await page.evaluate(() => (globalThis as any).firstRun.set({ agentd: { state: "connecting" } }));
  await expectAccount(page, "Robin Vale");
  await page.evaluate(() => localStorage.setItem("fixture:memories", "[]"));
  await page.reload();
  await page.evaluate(() => (globalThis as any).firstRun.set({ agentd: { state: "connected", url: "http://127.0.0.1" } }));
  await expectAccount(page, "This computer");
});

test("the demo keeps its sample account", async ({ page }) => {
  await page.goto("/?demo");
  await expectAccount(page, "Sam Okafor");
});
