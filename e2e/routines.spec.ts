import { expect, test, type Page } from "@playwright/test";
import { expandDetails, openApp } from "./helpers";

async function openRoutines(page: Page, bot: string) {
  await openApp(page, `/?demo&bot=${bot}`);
  await expandDetails(page, "Routines");
  await page.locator('[data-action="open-routines"]').click();
  const dialog = page.getByRole("dialog", { name: "Routines" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Skydocked routines", () => {
  test("the preview distinguishes runs within a minute and preserves seconds on save", async ({ page }) => {
    await page.clock.setFixedTime(new Date(2030, 0, 1, 9, 0, 0));
    await openApp(page, "/?demo&bot=quill");
    await expandDetails(page, "Routines");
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
      const confirm = page.getByRole("dialog", { name: `Delete “${title}”` });
      await confirm.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(confirm).toHaveCount(0);
    }
    await expect(dialog.locator("[data-page]")).toHaveCount(0);
    await expect(dialog.locator(".routines-none")).toHaveText("No routines yet");
  });

  test("keeps the manual editor available for a Bot without routines", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await expandDetails(page, "Routines");
    await expect(page.locator('[data-action="add-routine"]')).toBeVisible();
    await expect(page.locator('[data-action="open-routines"]')).toHaveCount(0);
    await expect(page.locator(".routine[data-routine]")).toHaveCount(0);
  });
});

test.describe("Routine setup in chat", () => {
  test.use({ timezoneId: "America/Chicago", viewport: { width: 1706, height: 720 } });

  test("creates a morning weather check, reviews the answers and manages it from Bot details", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await expandDetails(page, "More details");
    const create = page.getByRole("button", { name: "Create a routine", exact: true });
    await create.click();
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(input).toBeFocused();
    expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionEnd - el.selectionStart)).toBe((await input.inputValue()).length);
    await input.press("End");
    await input.pressSequentially(" to check the weather for me every day");
    await input.press("Enter");
    const card = page.getByRole("region", { name: "Routine setup" });
    await card.getByRole("radio", { name: "New York" }).click();
    await expect(card.getByRole("heading")).toContainText("Central time");
    await card.getByRole("radio", { name: "6:00 AM" }).click();
    const wear = card.getByRole("checkbox", { name: "What to wear" });
    await wear.click();
    await expect(wear.locator(".chip")).toHaveCSS("background-color", "rgb(16, 117, 214)");
    await page.locator('#sidebar [data-bot="pip"]').click();
    await expect(card).toHaveCount(0);
    await page.locator('#sidebar [data-bot="marlow"]').click();
    await expect(wear).toBeChecked();
    await card.getByRole("button", { name: "Back" }).click();
    await card.getByRole("button", { name: "Next" }).click();
    await expect(wear).toBeChecked();
    await card.getByRole("button", { name: "Done" }).click();
    const title = "Daily New York Weather & What to Wear";
    const review = page.getByRole("region", { name: "Answered question" });
    await expect(review).toContainText("New York");
    await review.getByRole("button", { name: "Next" }).click();
    await expect(review).toContainText("6:00 AM");
    await expandDetails(page, "Routines");
    const row = page.locator(".routine-text", { hasText: title });
    const nextRun = page.locator(".routine dd").first();
    await expect(row).toContainText("Every day around 6:00 AM");
    const toggle = page.getByRole("switch", { name: title });
    await toggle.click();
    await expect(nextRun).toHaveText("Paused");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Resume" }).click();
    await expect(toggle).toBeChecked();
    await page.reload();
    await expandDetails(page, "Routines");
    await expect(toggle).toBeChecked();
    await row.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Change", exact: true }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(`Change routine “${title}”: `);
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await input.pressSequentially("weekdays at 7 am");
    await input.press("Enter");
    await expect(row).toContainText("Weekdays at 7:00 AM");
    await expect(input).toHaveValue("");
    await row.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Edit routine" });
    await expect(editor.locator('[name="prompt"]')).toHaveValue(/New York.*What to wear/);
    await expect(editor.locator('[name="prompt"]')).toHaveValue(/weather_forecast.*local date/);
    await editor.getByRole("button", { name: "Cancel" }).click();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog", { name: /Delete “Daily/ });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(toggle).toBeChecked();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expandDetails(page, "More details");
    await expect(create).toBeVisible();
    await expect(row).toHaveCount(0);
  });

  test("replacing the selected starter stays in setup and Skip opens the manual editor", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await expandDetails(page, "More details");
    await page.getByRole("button", { name: "Create a routine", exact: true }).click();
    const input = page.locator("#composer-input");
    await input.fill("Check the weather each morning");
    await input.press("Enter");
    const card = page.getByRole("region", { name: "Routine setup" });
    await expect(card.getByRole("heading")).toContainText("Which city");
    await page.setViewportSize({ width: 390, height: 740 });
    await card.getByRole("textbox").fill("Saint-Jean-sur-Richelieu, Québec 🇨🇦");
    await card.getByRole("textbox").press("Enter");
    await card.getByRole("radio", { name: "7:00 AM" }).click();
    await expect(card.getByRole("checkbox", { name: /bad weather/ })).toBeVisible();
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await card.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByRole("dialog", { name: "New routine" })).toBeVisible();
  });

  test("preserves an existing message and supports a custom task and time", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await expandDetails(page, "More details");
    const input = page.locator("#composer-input");
    const create = page.getByRole("button", { name: "Create a routine", exact: true });
    await input.fill("Unfinished message");
    await create.click();
    await page.getByRole("dialog", { name: "New routine" }).getByText("Cancel").click();
    await expect(input).toHaveValue("Unfinished message");
    await input.clear();
    await create.click();
    await input.press("Enter");
    const card = page.getByRole("region", { name: "Routine setup" });
    const other = card.getByRole("textbox");
    await other.fill("Summarize messages from the Montréal team");
    await other.press("Enter");
    await other.fill("25:15");
    await other.press("Enter");
    await expect(card.getByRole("alert")).toContainText("Enter a time");
    await other.fill("14:30");
    await other.press("Enter");
    await card.getByRole("radio", { name: "Weekdays" }).click();
    await card.getByRole("button", { name: "Done" }).click();
    await expandDetails(page, "Routines");
    await expect(page.locator(".routine-text", { hasText: /Montréal team.*Weekdays/ })).toBeVisible();
  });
});
