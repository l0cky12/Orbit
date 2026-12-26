import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

const currentMatchText = (page: Page) =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get("find-current") ?? [])];
    return range?.toString() ?? "";
  });

test.describe("Orbit search", () => {
  test("Find in chat counts matches, steps through them both ways and closes", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const find = page.getByRole("search");
    const input = find.getByRole("textbox", { name: "Find in chat" });
    await expect(input).toBeFocused();

    await input.fill("windows");
    const count = page.locator("#find-count");
    await expect(count).toHaveText("1/3");
    await expect.poll(() => currentMatchText(page)).toMatch(/^windows$/i);

    await input.press("Enter");
    await expect(count).toHaveText("2/3");
    await input.press("Enter");
    await expect(count).toHaveText("3/3");
    await input.press("Enter");
    await expect(count).toHaveText("1/3");
    await input.press("Shift+Enter");
    await expect(count).toHaveText("3/3");
    await find.getByRole("button", { name: "Previous match" }).click();
    await expect(count).toHaveText("2/3");
    await find.getByRole("button", { name: "Next match" }).click();
    await expect(count).toHaveText("3/3");

    await input.fill("no such words anywhere");
    await expect(count).toHaveText("No matches");
    await expect.poll(() => currentMatchText(page)).toBe("");

    await input.press("Escape");
    await expect(find).toBeHidden();
  });

  test("Find in chat closes from its close button", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const find = page.getByRole("search");
    await find.getByRole("textbox", { name: "Find in chat" }).fill("poster");
    await expect(page.locator("#find-count")).toHaveText("1/1");
    await find.getByRole("button", { name: "Close find" }).click();
    await expect(find).toBeHidden();
  });

  test("sidebar Search jumps to a message in another conversation", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Search" });
    await palette.getByRole("combobox", { name: "Search" }).fill("yesterday's high tide");
    await palette.getByRole("option", { name: /yesterday's high tide/ }).click();
    await expect(palette).toHaveCount(0);
    await expect(page.locator("#identity")).toContainText("Sprocket");
    await expect(page.locator(".msg[data-jumped]", { hasText: "yesterday's high tide after midnight" })).toBeInViewport();
  });

  test("a message search result opens its conversation scrolled to the message", async ({ page }) => {
    const target = page.locator(".msg", { hasText: "yesterday's high tide after midnight" });
    await openApp(page, "/?demo&bot=sprocket");
    await expect(target).toHaveCount(1);
    await expect(target).not.toBeInViewport();

    await openApp(page, "/?demo&bot=marlow");
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Search" });
    await palette.getByRole("combobox", { name: "Search" }).fill("yesterday's high tide");
    const result = palette.getByRole("option", { name: /yesterday's high tide/ });
    await expect(result).toHaveCount(1);
    await result.click();

    await expect(page.locator(".msg[data-jumped]", { hasText: "yesterday's high tide after midnight" })).toHaveCount(1);
    await expect(palette).toHaveCount(0);
    await expect(page.locator("#identity")).toContainText("Sprocket");
    await expect(target).toBeInViewport();
  });
});
