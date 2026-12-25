import { expect, test } from "@playwright/test";
import { focusedDescriptor, openApp, openSettingsPage, SAMPLE_BOT } from "./helpers";

test.describe("Orbit keyboard navigation", () => {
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
    expect(new Set(forward.map((stop) => stop.position)).size).toBe(forward.length);

    const backward = [forward.at(-1)!];
    for (let step = 0; step < 10; step++) {
      await page.keyboard.press("Shift+Tab");
      backward.push(await focusedDescriptor(page));
    }
    expect(backward.map((stop) => stop.position)).toEqual(forward.map((stop) => stop.position).reverse());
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
    const share = page.getByRole("button", { name: "Share" });
    await share.focus();
    await page.keyboard.press("Control+/");
    const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcuts).toBeVisible();
    await expect(shortcuts).toContainText("Find in chat");
    await page.keyboard.press("Escape");
    await expect(shortcuts).toHaveCount(0);
    await expect(share).toBeFocused();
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
    { menu: "the approval menu", trigger: "More allow options" },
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
