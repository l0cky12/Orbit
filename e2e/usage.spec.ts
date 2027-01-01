import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test.use({ locale: "en-US", timezoneId: "America/Chicago" });

test("explains the busiest day, then filters the same week by provider", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date("2026-12-24T18:00:00Z"));
  await openApp(page);
  const dialog = await openSettingsPage(page, "usage");
  const picker = dialog.getByRole("button", { name: /^Group by/ });
  const legend = dialog.getByRole("list", { name: "Weekly breakdown" });
  const plot = dialog.getByRole("group", { name: "Daily tokens" });
  const capture = (name: string) => dialog.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled" });
  const group = async (name: string, total = "1,000") => {
    await picker.click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
    await expect(picker).toHaveText(name);
    await expect(dialog.getByText(total + " tokens", { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Dec 21 .* Dec 27/)).toBeVisible();
  };

  await expect(picker).toHaveText("By source");
  await expect(dialog.getByText("Demo data")).toBeVisible();
  await expect(legend).toContainText("You525");
  await expect(plot.getByRole("button", { disabled: true })).toHaveCount(3);
  await capture("source");
  const tuesday = plot.getByRole("button", { name: /Tue Dec 22, 580 tokens/ });
  await tuesday.hover();
  const day = plot.getByRole("status");
  await expect(day).toContainText("You300");
  await expect(day).toContainText("Routines120");
  await expect(day).toContainText("Bot160");
  await capture("tuesday");
  await page.mouse.move(0, 0);
  await picker.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowRight");
  await expect(tuesday).toBeFocused();
  await expect(day).toContainText("580 tokens");
  await page.keyboard.press("End");
  await expect(day).toContainText("135 tokens");

  await group("By Bot");
  await expect(legend).toContainText("Deleted Bots70");
  await capture("bot");
  await group("By routine");
  await expect(legend).toContainText("Deleted routines5 <1%");
  await expect(legend).toContainText("Bot to Bot285");
  await expect(legend).toContainText("Not from a routine525");
  await capture("routine");
  await group("By model");
  await expect(legend).toContainText("gpt-4.1 · OpenRouter250");
  await expect(legend).toContainText("gpt-4.1 · OpenAI600");
  await capture("model");
  await group("By provider");
  await capture("provider");
  await dialog.getByRole("button", { name: /Show models for OpenAI,/ }).click();
  await expect(picker).toHaveText("By model");
  await expect(picker).toBeFocused();
  await expect(dialog.getByText("750 tokens")).toBeVisible();
  await expect(legend.getByRole("listitem")).toHaveText(["gpt-4.1600 80%", "gpt-4.1-mini150 20%"]);
  await expect(plot.getByRole("button", { name: /Tue Dec 22, 490 tokens/ })).toBeVisible();
  await capture("filtered");
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(await dialog.locator(".setting-card").evaluateAll((cards) => cards.map((el) => el.scrollWidth - el.clientWidth))).toEqual([0, 0]);
  await capture("narrow");
  await group("By source", "750");
  await dialog.getByRole("button", { name: "Clear provider filter: OpenAI" }).click();
  await expect(dialog.getByText("1,000 tokens")).toBeVisible();
  await expect(legend).toContainText("You525");
});

test("limits a Bot and a routine, picks what happens then, and removes a limit", async ({ page }, info) => {
  await openApp(page);
  const dialog = await openSettingsPage(page, "usage");
  const limit = async (item: string, title: string, tokens: string) => {
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
    const form = page.getByRole("dialog", { name: "Weekly limit for " + title });
    await form.getByLabel("Tokens each week").fill(tokens);
    await form.getByRole("button", { name: "Save" }).click();
    return form;
  };
  const after = dialog.getByRole("button", { name: /^At the limit/ });
  await expect(after).toHaveText("Stop");

  const form = await limit("Marlow", "Marlow", "lots");
  await expect(form.getByRole("alert")).toHaveText("Enter a number of tokens, such as 3M or 500k.");
  await form.getByLabel("Tokens each week").fill("3M");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  await expect(dialog.getByText("0 of 3M tokens")).toBeVisible();
  await expect(after).toHaveText("Use qwen3:8b");

  await limit("Morning brief (routine)", "Morning brief", "500k");
  await expect(dialog.getByText("Routine · 0 of 500K tokens")).toBeVisible();
  await after.click();
  await page.getByRole("menuitemradio", { name: "Use llama3.2:3b" }).click();
  await expect(after).toHaveText("Use llama3.2:3b");
  await after.scrollIntoViewIfNeeded();
  await dialog.screenshot({ path: info.outputPath("limits.png"), animations: "disabled" });

  await dialog.getByRole("button", { name: "Change the limit for Marlow" }).click();
  const again = page.getByRole("dialog", { name: "Weekly limit for Marlow" });
  await expect(again.getByLabel("Tokens each week")).toHaveValue("3,000,000");
  await again.getByLabel("Tokens each week").fill("");
  await again.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("0 of 3M tokens")).toBeHidden();
});
