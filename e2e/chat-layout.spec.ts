import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test("typing keeps the draft and selection through a live reply", async ({ page }) => {
  await openApp(page);
  const input = page.locator("#composer-input");
  await input.fill("hello world");
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 4));
  await page.evaluate(() => {
    const { Orbit } = window as Window & {
      Orbit: { state: { selected: string }; messages(): unknown[]; data: { conversations: Record<string, unknown[]> } };
    };
    Orbit.data.conversations = {
      [Orbit.state.selected]: [...Orbit.messages(), { kind: "text", id: "live", from: "bot", md: "Live reply" }],
    };
  });
  await expect(page.locator('[data-id="live"]')).toContainText("Live reply");
  await expect(input).toBeFocused();
  await page.keyboard.type("i");
  await expect(input).toHaveValue("hio world");
  await page.reload();
  await expect(input).toHaveValue("hio world");
});

test("room and page layout rules follow the active pane", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  // Native room and page services are unavailable in the browser preview.
  const chat = page.locator("#chat");
  const details = page.locator("#details");
  const selected = page.locator("#sidebar .row[aria-current]");
  const transparent = "rgba(0, 0, 0, 0)";
  // Descendants of the transcript must not select the surrounding app.
  await page.locator("#messages").evaluate((el) => {
    const nested = document.createElement("div");
    nested.className = "room-pane page-panel";
    el.append(nested);
  });
  await expect(details).not.toHaveCSS("display", "none");
  await expect(chat).toBeVisible();
  await page.locator("#messages .page-panel").evaluate((el) => el.remove());
  await chat.evaluate((el) => el.classList.add("room-pane"));
  await expect(details).toHaveCSS("display", "none");
  await expect(selected).toHaveCSS("background-color", transparent);
  await chat.evaluate((el) => {
    el.classList.remove("room-pane");
    const panel = document.createElement("aside");
    panel.className = "page-panel";
    el.after(panel);
  });
  await expect(details).not.toHaveCSS("display", "none");
  await expect(selected).not.toHaveCSS("background-color", transparent);
  const panel = page.locator(".app > .page-panel");
  await expect(panel).toBeVisible();
  expect(await panel.boundingBox()).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
  await expect(chat).toHaveCSS("visibility", "hidden");
  await expect(details).toHaveCSS("visibility", "hidden");
  await expect(page.locator("#sidebar")).toHaveCSS("visibility", "hidden");
  await expect(page.locator("#composer-input")).toBeVisible();
  await panel.evaluate((el) => el.remove());
  await expect(details).toBeVisible();
  await expect(page.locator("#sidebar")).toBeVisible();
  await expect(chat).toBeVisible();
});

test("the composer hides horizontal overflow and remembers word wrap", async ({ page }) => {
  await openApp(page);
  const input = page.locator("#composer-input");
  const draft = "A long link https://example.org/" + "a".repeat(180);
  const toggleWrap = async () => {
    const settings = await openSettingsPage(page, "general");
    await settings.getByRole("switch", { name: "Word wrap" }).click();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  };

  await expect(input).toHaveCSS("overflow-x", "hidden");
  await input.fill(draft);
  await input.press("End");
  await expect.poll(() => input.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  const singleLine = await input.evaluate((el) => el.clientHeight);
  await input.press("Home");
  await expect.poll(() => input.evaluate((el) => el.scrollLeft)).toBe(0);

  await toggleWrap();
  await expect(input).toHaveValue(draft);
  await expect(input).toHaveCSS("overflow-x", "hidden");
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBeGreaterThan(singleLine);
  expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.reload();
  await expect(input).toHaveAttribute("wrap", "soft");
  await toggleWrap();
  await expect(input).toHaveValue(draft);
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBe(singleLine);
  await input.press("Control+End");
  await input.press("Shift+Enter");
  await expect(input).toHaveValue(draft + "\n");
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBeGreaterThan(singleLine);
});
