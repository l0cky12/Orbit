import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

async function openRoutines(page: Page, bot: string) {
  await openApp(page, `/?demo&bot=${bot}`);
  await page.locator('[data-action="open-routines"]').click();
  const dialog = page.getByRole("dialog", { name: "Routines" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Skydocked routines", () => {
  test("the preview distinguishes runs within a minute and preserves seconds on save", async ({ page }) => {
    await page.clock.setFixedTime(new Date(2030, 0, 1, 9, 0, 0));
    await openApp(page, "/?demo&bot=quill");
    await page.locator('[data-action="add-routine"]').click();
    const editor = page.getByRole("dialog", { name: "New routine" });
    await editor.locator('[name="title"]').fill("Check for jobs");
    await editor.locator('[name="repeat"][value="advanced"]').click();
    const when = editor.locator('[name="when"]');
    const times = editor.locator(".schedule-preview time");
    await when.fill("Every 90 seconds");
    await expect(times.first()).toContainText("9:01:30 AM");
    await when.fill("*/15 * * * * *");
    await expect(times).toContainText(["9:00:15 AM", "9:00:30 AM", "9:00:45 AM", "9:01:00 AM", "9:01:15 AM"]);
    await editor.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator(".routine-text", { hasText: "Check for jobs" }).click();
    await expect(page.getByRole("dialog", { name: "Edit routine" }).locator('[name="when"]')).toHaveValue("*/15 * * * * *");
  });

  test("lists a Bot's routines and opens one with its run history", async ({ page }) => {
    const dialog = await openRoutines(page, "pip");
    const nav = dialog.getByRole("navigation", { name: "Routines" });
    await expect(nav.locator("[data-page] b")).toHaveText(["Morning brief", "Friday wrap-up"]);
    const wrapUp = nav.getByRole("button", { name: /Friday wrap-up/ });
    await expect(wrapUp.locator("small")).toHaveText("Paused");

    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Morning brief");
    await expect(dialog.locator(".routines-none")).toHaveText("No runs yet");

    await wrapUp.click();
    await expect(wrapUp).toHaveAttribute("aria-current", "page");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Friday wrap-up");
    await expect(dialog.locator(".routine-when")).toHaveText("Paused · Fridays around 4:00 PM");
    await expect(dialog.getByRole("heading", { name: "History" })).toBeVisible();

    const runs = dialog.locator("[data-run]");
    await expect(runs).toHaveCount(2);
    await expect(runs.locator('[data-action="toggle-run"] [role="status"]')).toHaveText(["Completed", "Completed"]);

    const [newest, oldest] = [runs.nth(0), runs.nth(1)];
    await expect(newest.locator('[data-action="toggle-run"]')).toHaveAttribute("aria-expanded", "true");
    await expect(newest.locator(".run-items")).toContainText("Allowed · Send mail");
    await expect(oldest.locator('[data-action="toggle-run"]')).toHaveAttribute("aria-expanded", "false");
    await expect(oldest.locator(".run-items")).toHaveCount(0);

    await oldest.locator('[data-action="toggle-run"]').click();
    await expect(oldest.locator('[data-action="toggle-run"]')).toHaveAttribute("aria-expanded", "true");
    await expect(oldest.locator(".run-items")).toContainText("Denied · Send mail");
  });

  test("adds a run to the history with Run now", async ({ page }) => {
    const dialog = await openRoutines(page, "pip");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Morning brief");
    await dialog.getByRole("button", { name: "Run now" }).click();

    const runs = dialog.locator("[data-run]");
    await expect(runs).toHaveCount(1);
    await dialog.getByRole("button", { name: "Run now" }).click();
    await expect(dialog.locator('.routine-notice[data-notice="busy"]')).toContainText("The last run is still going");
    await expect(runs).toHaveCount(1);
    await expect(runs.first().locator('[data-action="toggle-run"] [role="status"]')).toHaveText("Waiting for your approval");
    await expect(runs.first().locator(".run-items")).toContainText('Save the notes from "Morning brief"?');
  });

  test("edits change-only alerts and keeps a pending decision when paused", async ({ page }) => {
    const dialog = await openRoutines(page, "pip");
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Edit routine" });
    const changeAlerts = editor.getByRole("checkbox", { name: "Alert only when the result changes" });
    await expect(changeAlerts).not.toBeChecked();
    await changeAlerts.check();
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByText("Comparison value", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Run now" }).click();
    const outcome = dialog.locator('[data-run] [role="status"]');
    await expect(outcome).toHaveText("Waiting for your approval");
    await dialog.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Resume" })).toBeVisible();
    await expect(outcome).toHaveText("Waiting for your approval");
  });

  test("shows the empty state once every routine is deleted", async ({ page }) => {
    const dialog = await openRoutines(page, "pip");
    for (const title of ["Morning brief", "Friday wrap-up"]) {
      await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(title);
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
      const confirm = page.getByRole("dialog", { name: `Delete ${title}?` });
      await confirm.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(confirm).toHaveCount(0);
    }
    await expect(dialog.locator("[data-page]")).toHaveCount(0);
    await expect(dialog.locator(".routines-none")).toHaveText("No routines yet");
  });

  test("offers only Add for a Bot without routines", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await expect(page.locator('[data-action="add-routine"]')).toBeVisible();
    await expect(page.locator('[data-action="open-routines"]')).toHaveCount(0);
    await expect(page.locator(".routine[data-routine]")).toHaveCount(0);
  });
});
