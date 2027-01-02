import { expect, test } from "@playwright/test";
import { expandDetails, focusedDescriptor, openApp, openSettingsPage, SAMPLE_BOT } from "./helpers";

test.describe("Skydocked keyboard navigation", () => {
  test("Tab and Shift+Tab walk the same controls in opposite orders with a visible focus ring", async ({ page }) => {
    await openApp(page);
    await page.locator("#identity").focus();
    const forward = [await focusedDescriptor(page)];
    for (let step = 0; step < 10; step++) {
      await page.keyboard.press("Tab");
      forward.push(await focusedDescriptor(page));
    }

    for (const stop of forward) {
      expect(stop.tag, `${stop.label} is a control, not the page`).not.toMatch(/^(BODY|)$/);
      expect(stop.focusVisible, `${stop.label} matches :focus-visible`).toBe(true);
      if (stop.tag !== "TEXTAREA" && stop.tag !== "INPUT") {
        expect(stop.outlineStyle, `${stop.label} draws a focus ring`).toBe("solid");
        expect(stop.outlineWidth, `${stop.label} draws a focus ring`).toBe("2px");
      }
    }
    expect(new Set(forward.map((stop) => stop.identity)).size).toBe(forward.length);

    const backward = [forward.at(-1)!];
    for (let step = 0; step < 10; step++) {
      await page.keyboard.press("Shift+Tab");
      backward.push(await focusedDescriptor(page));
    }
    expect(backward.map((stop) => stop.identity)).toEqual(forward.map((stop) => stop.identity).reverse());
  });

  for (const { draft, action } of [
    { draft: "", action: "Start voice chat" },
    { draft: "Hello", action: "Send" },
  ]) {
    test(`only ${action} is reachable after Dictate when the composer swaps buttons`, async ({ page }) => {
      await openApp(page);
      const composer = page.locator("#composer");
      const dictate = composer.getByRole("button", { name: "Dictate" });
      const button = composer.getByRole("button", { name: action, exact: true });
      await composer.getByRole("textbox").fill(draft);
      await dictate.focus();
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS("opacity", "1");
      await expect(button).toHaveCSS("outline-style", "solid");
      await page.keyboard.press("Tab");
      await expect(composer.locator(":focus")).toHaveCount(0);
      await page.keyboard.press("Shift+Tab");
      await expect(button).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(dictate).toBeFocused();
    });
  }

  test("keyboard activation of Send returns focus to the message field", async ({ page }) => {
    await openApp(page);
    const input = page.locator("#composer-input");
    await input.fill("Hello");
    const send = page.getByRole("button", { name: "Send", exact: true });
    await send.press("Enter");
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
  });

  test("Ctrl+I focuses the composer", async ({ page }) => {
    await openApp(page);
    await page.locator("#identity").focus();
    await page.keyboard.press("Control+i");
    await expect(page.locator("#composer-input")).toBeFocused();
  });

  test("Alt+ArrowDown and Alt+ArrowUp move to the next and previous Bot", async ({ page }) => {
    await openApp(page);
    const identity = page.locator("#identity");
    await expect(identity).toContainText(SAMPLE_BOT);
    await page.keyboard.press("Alt+ArrowDown");
    await expect(identity).toContainText("Quill");
    await page.keyboard.press("Alt+ArrowUp");
    await expect(identity).toContainText(SAMPLE_BOT);
  });

  test("Ctrl+/ opens the shortcuts and Escape gives focus back", async ({ page }) => {
    await openApp(page);
    const share = page.getByRole("button", { name: "Share", exact: true });
    await share.focus();
    await page.keyboard.press("Control+/");
    const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcuts).toBeVisible();
    await expect(shortcuts).toContainText("Find in chat");
    await page.keyboard.press("Escape");
    await expect(shortcuts).toHaveCount(0);
    await expect(share).toBeFocused();
  });

  test("? opens the shortcuts with the navigation keys, and Escape gives focus back", async ({ page }) => {
    await openApp(page);
    const row = page.locator('#sidebar [data-bot="quill"]');
    await row.focus();
    await page.keyboard.press("?");
    const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcuts).toBeVisible();
    await expect(shortcuts).toContainText("Next / previous area");
    await page.keyboard.press("Escape");
    await expect(shortcuts).toHaveCount(0);
    await expect(row).toBeFocused();
  });

  test("? is typed into a field and does nothing while a dialog is open", async ({ page }) => {
    await openApp(page);
    const composer = page.locator("#composer-input");
    await composer.focus();
    await page.keyboard.press("?");
    await expect(composer).toHaveValue("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);

    const settings = await openSettingsPage(page, "memory");
    await settings.locator('.settings-nav [data-page="memory"]').focus();
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
    await settings.getByRole("searchbox", { name: "Search memory" }).focus();
    await page.keyboard.press("?");
    await expect(settings.getByRole("searchbox", { name: "Search memory" })).toHaveValue("?");
  });

  test("? does nothing inside the model picker", async ({ page }) => {
    await openApp(page);
    await page.locator('[data-action="model-picker"]').click();
    const picker = page.getByRole("dialog", { name: "Choose a model" });
    await picker.locator(".picker-model").first().focus();
    await page.keyboard.press("?");
    await expect(picker).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveCount(0);
  });

  test("arrow keys, Home and End move through the sidebar Bots with a focus ring, and Enter opens one", async ({ page }) => {
    await openApp(page);
    const bots = page.locator("#sidebar [data-bot]");
    await bots.first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(bots.nth(1)).toBeFocused();
    expect(await focusedDescriptor(page)).toMatchObject({ focusVisible: true, outlineStyle: "solid", outlineWidth: "2px" });
    await page.keyboard.press("End");
    await expect(bots.last()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(bots.last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(bots.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(bots.nth(2)).not.toHaveAttribute("aria-current");
    await page.keyboard.press("Enter");
    await expect(bots.nth(2)).toHaveAttribute("aria-current", "true");
  });

  test("F6 and Shift+F6 move between the sidebar, the chat and the details pane", async ({ page }) => {
    await openApp(page);
    await expect(page.locator("#details")).not.toHaveAttribute("inert");
    const bot = page.locator("#sidebar [data-bot][aria-current]");
    const composer = page.locator("#composer-input");
    const tab = page.locator("#details-close");
    await page.getByRole("button", { name: "Share", exact: true }).focus();
    await page.keyboard.press("F6");
    await expect(tab).toBeFocused();
    expect(await focusedDescriptor(page)).toMatchObject({ focusVisible: true, outlineStyle: "solid", outlineWidth: "2px" });
    await page.keyboard.press("F6");
    await expect(bot).toBeFocused();
    await page.keyboard.press("F6");
    await expect(composer).toBeFocused();
    await page.keyboard.press("Shift+F6");
    await expect(bot).toBeFocused();
    await page.keyboard.press("Shift+F6");
    await expect(tab).toBeFocused();

    await page.keyboard.press("Control+Alt+b");
    await expect(page.locator("#details")).toHaveAttribute("inert");
    await composer.focus();
    await page.keyboard.press("F6");
    await expect(bot).toBeFocused();
  });

  test("the Details pages give the focus back, and arrow keys move through the Settings pages and the saved facts", async ({ page }) => {
    await openApp(page);
    const library = page.locator('#tab-panel [data-tab="library"]');
    await library.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#details-title")).toHaveText("Library");
    await expect(page.locator("#details-back")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(library).toBeFocused();

    await page.keyboard.press("Control+,");
    const nav = page.getByRole("dialog", { name: "Settings" }).locator(".settings-nav [data-page]");
    await expect(nav.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(nav.nth(1)).toBeFocused();
    await page.keyboard.press("End");
    await expect(nav.last()).toBeFocused();
    await nav.filter({ hasText: "Memory" }).focus();
    await page.keyboard.press("Enter");
    await expect(nav.filter({ hasText: "Memory" })).toHaveAttribute("aria-current", "page");

    const facts = page.locator(".memories [data-memory] button");
    await expect(facts.nth(1)).toBeVisible();
    await facts.first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(facts.nth(1)).toBeFocused();
  });

  test("arrow keys move through the routines of a Bot, and Enter opens one", async ({ page }) => {
    await openApp(page, "/?demo&bot=pip");
    await expandDetails(page, "Routines");
    await page.locator('[data-action="open-routines"]').click();
    const dialog = page.getByRole("dialog", { name: "Routines" });
    const routines = dialog.getByRole("navigation", { name: "Routines" }).locator("[data-page]");
    await expect(routines.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(routines.nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("Friday wrap-up");
  });

  test("closing the details pane from inside gives focus back to the control that opened it", async ({ page }) => {
    await openApp(page);
    const close = page.getByRole("button", { name: "Close details" });
    await close.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#details")).toHaveAttribute("inert");
    await expect(page.locator("#identity")).toBeFocused();

    const share = page.getByRole("button", { name: "Share", exact: true });
    await share.focus();
    await page.keyboard.press("Control+Alt+b");
    await expect(page.locator("#details")).not.toHaveAttribute("inert");
    await page.keyboard.press("F6");
    await expect(page.locator("#details-close")).toBeFocused();
    await page.keyboard.press("Control+Alt+b");
    await expect(page.locator("#details")).toHaveAttribute("inert");
    await expect(share).toBeFocused();

    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press("Control+Alt+b");
    await expect(page.locator("#details")).not.toHaveAttribute("inert");
    await page.keyboard.press("Shift+F6");
    await expect(page.locator("#details-close")).toBeFocused();
    await page.keyboard.press("Control+Alt+b");
    await expect(page.locator("#identity")).toBeFocused();
  });

  test("shortcuts are ignored while a dialog is open", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.keyboard.press("Control+f");
    await expect(settings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Search" })).toHaveCount(0);
    await expect(page.getByRole("search")).toBeHidden();
    await expect(page.locator("#composer-input")).toBeVisible();
  });

  test("Escape closes only the top dialog and focus returns to the opener", async ({ page }) => {
    await openApp(page);
    const settings = await openSettingsPage(page, "memory");
    const remove = settings.getByRole("button", { name: "Delete The beta opens in September" });
    await remove.click();
    const confirm = page.getByRole("dialog", { name: "Delete this fact?" });
    await expect(confirm.getByRole("button", { name: "Delete", exact: true })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(remove).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  });

  test("Escape closes the search palette", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Search" });
    await expect(palette.getByRole("combobox", { name: "Search" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
  });

  for (const { menu, trigger } of [
    { menu: "a message menu", trigger: "More" },
  ]) {
    test(`arrow keys enter ${menu}, and Escape gives focus back to its button`, async ({ page }) => {
      await openApp(page, "/?demo&bot=sprocket");
      const button = page.getByRole("button", { name: trigger, exact: true }).first();
      await button.focus();
      await page.keyboard.press("Enter");
      const opened = page.getByRole("menu");
      await expect(opened).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(opened.locator('[role^="menuitem"]').first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(opened).toHaveCount(0);
      await expect(button).toBeFocused();
    });
  }
});
