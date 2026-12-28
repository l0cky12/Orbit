import { expect, test, type Page } from "@playwright/test";
import { openApp, sendChat } from "./helpers";

const currentMatchText = (page: Page) =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get("find-current") ?? [])];
    return range?.toString() ?? "";
  });

test.describe("Skydocked search", () => {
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
    await expect.poll(() => page.evaluate(() =>
      CSS.highlights.has("find") || CSS.highlights.has("find-current"),
    )).toBe(false);

    await page.keyboard.press("Control+f");
    await find.getByRole("textbox", { name: "Find in chat" }).fill("poster");
    await expect(page.locator("#find-count")).toHaveText("1/1");
    await expect.poll(() => currentMatchText(page)).toBe("poster");
  });

  test("Find in chat includes messages added while it is open", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const input = page.getByRole("textbox", { name: "Find in chat" });
    const count = page.locator("#find-count");
    await input.fill("zinc bookmark");
    await expect(count).toHaveText("No matches");

    await sendChat(page, "A zinc bookmark would help.");
    await expect(count).toHaveText("1/1");
    await input.press("Enter");
    await expect.poll(() => currentMatchText(page)).toBe("zinc bookmark");
    await expect(page.locator(".msg.from-user", { hasText: "A zinc bookmark would help." })).toBeInViewport();
  });

  test("Find in chat updates highlights after text edits and replacement", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+f");
    const input = page.getByRole("textbox", { name: "Find in chat" });
    const count = page.locator("#find-count");
    await input.fill("windows");
    await expect(count).toHaveText("1/3");

    const paragraph = page.locator(".bubble p", { hasText: "Mostly shop windows" });
    await paragraph.evaluate((element) => {
      if (!(element.firstChild instanceof Text)) throw new Error("Expected a message text node");
      element.firstChild.insertData(0, "WINDOWS. ");
    });
    await expect(count).toHaveText("1/4");
    await input.press("Enter");
    await expect(count).toHaveText("2/4");
    await expect.poll(() => currentMatchText(page)).toBe("WINDOWS");

    await paragraph.evaluate((element) => {
      const text = element.firstChild;
      if (!(text instanceof Text)) throw new Error("Expected a message text node");
      text.replaceWith(new Text(text.data));
    });
    await expect.poll(() => paragraph.evaluate((element) => {
      const range = CSS.highlights.get("find-current")?.values().next().value;
      return range?.startContainer === element.firstChild && range.toString() === "WINDOWS";
    })).toBe(true);
    await expect(count).toHaveText("2/4");
  });

  test("Find in chat ignores previews and tracks searchable containers", async ({ page }) => {
    await openApp(page, "/?demo&bot=marlow");
    await page.keyboard.press("Control+f");
    const input = page.getByRole("textbox", { name: "Find in chat" });
    const count = page.locator("#find-count");
    await input.fill("windows");
    await expect(count).toHaveText("1/3");

    const message = page.locator(".msg.from-user", { hasText: "Mostly shop windows" });
    const paragraph = message.locator("p");
    const visibility = await paragraph.evaluate(async (element) => {
      const highlights = CSS.highlights.get("find");
      const range = [...(highlights ?? [])].find(({ startContainer }) => element.contains(startContainer));
      const preview = document.createElement("a");
      preview.className = "link-card";
      preview.innerHTML = '<span class="link-card-title">Windows preview</span>';
      element.parentElement?.after(preview);
      element.classList.add("preview-ready");
      element.setAttribute("hidden", "");
      await new Promise(requestAnimationFrame);
      const hidden = range?.getClientRects().length === 0;
      element.removeAttribute("hidden");
      await new Promise(requestAnimationFrame);
      return {
        hidden,
        shown: (range?.getClientRects().length ?? 0) > 0,
        keptHighlights: CSS.highlights.get("find") === highlights,
      };
    });
    expect(visibility).toEqual({ hidden: true, shown: true, keptHighlights: true });
    await expect(count).toHaveText("1/3");

    const previewTitle = message.locator(".link-card-title");
    await previewTitle.evaluate((element) => { element.textContent = "WINDOWS preview"; });
    await expect(count).toHaveText("1/3");
    await previewTitle.evaluate((element) => element.classList.add("card-title"));
    await expect(count).toHaveText("1/4");
    await previewTitle.evaluate((element) => element.classList.remove("card-title"));
    await expect(count).toHaveText("1/3");

    await paragraph.evaluate((element) => element.parentElement?.classList.remove("bubble"));
    await expect(count).toHaveText("1/2");
    await paragraph.evaluate((element) => element.parentElement?.classList.add("bubble"));
    await expect(count).toHaveText("1/3");

    await input.press("Enter");
    await expect(count).toHaveText("2/3");
    await paragraph.evaluate((element) => {
      const bubble = element.parentElement;
      bubble?.remove();
      bubble?.classList.remove("bubble");
    });
    await expect(count).toHaveText("2/2");
    await expect.poll(() => page.evaluate(() => {
      const range = CSS.highlights.get("find-current")?.values().next().value;
      return range?.startContainer.parentElement?.closest(".option-label")?.textContent;
    })).toBe("A3 for windows");

    await page.locator('#sidebar [data-key="sprocket"]').first().click();
    await expect(input).toBeHidden();
    await expect.poll(() => page.evaluate(() =>
      CSS.highlights.has("find") || CSS.highlights.has("find-current"),
    )).toBe(false);
    await page.keyboard.press("Control+f");
    const newQuery = "yesterday's high tide after midnight";
    await input.fill(newQuery);
    await expect(count).toHaveText("1/1");
    await expect.poll(() => currentMatchText(page)).toBe(newQuery);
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
