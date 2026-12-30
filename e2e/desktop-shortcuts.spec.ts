import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test.beforeEach(async ({ page }) => {
  page.on("console", (entry) => { if (entry.type() === "error") throw new Error(entry.text()); });
  page.on("pageerror", (error) => { throw error; });
  page.on("response", (response) => expect(response.status()).toBeLessThan(500));
  await openApp(page);
});

test("visits follow clicks, preserve drafts and discard forward history on a branch", async ({ page }) => {
  const chat = page.locator("#identity");
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("Résumé 🌓");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(chat).toContainText("Quill");
  await page.locator('#sidebar [data-bot="quill"]').click();
  await page.keyboard.press("Control+[");
  await expect(chat).toContainText("Marlow");
  await expect(draft).toHaveValue("Résumé 🌓");
  await page.keyboard.press("Control+]");
  await expect(chat).toContainText("Quill");
  await page.keyboard.press("Control+[");
  await page.locator('#sidebar [data-bot="pip"]').click();
  await page.keyboard.press("Control+]");
  await expect(chat).toContainText("Pip");
  await page.reload();
  await expect(chat).toContainText("Pip");
  await page.keyboard.press("Control+[");
  await expect(chat).toContainText("Pip");
});

test("a completed reset clears visits even when the same Bots return", async ({ page }) => {
  const chat = page.locator("#identity");
  await page.locator('#sidebar [data-bot="quill"]').click();
  await page.locator('#sidebar [data-bot="pip"]').click();
  await expect(chat).toContainText("Pip");
  const settings = await openSettingsPage(page, "account");
  await settings.getByRole("button", { name: "Reset", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Go back to the sample data?" });
  await confirm.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(chat).toContainText("Marlow");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Control+[");
  await expect(chat).toContainText("Marlow");
});

test("Bot switch previews until Control is released and Escape cancels", async ({ page }) => {
  const chat = page.locator("#identity");
  await page.keyboard.down("Control");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("status").filter({ hasText: "Quill" })).toBeVisible();
  await expect(chat).toContainText("Marlow");
  await page.keyboard.press("Escape");
  await page.keyboard.up("Control");
  await expect(chat).toContainText("Marlow");
  await page.keyboard.press("Control+Tab");
  await expect(chat).toContainText("Quill");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(chat).toContainText("Marlow");
});

test("Ctrl+L carries selected text once, keeps the existing draft and ignores dialogs", async ({ page }) => {
  const draft = page.locator("#composer-input");
  await draft.fill("Notes");
  const text = await page.locator("#messages .bubble").first().evaluate((bubble) => {
    window.getSelection()!.selectAllChildren(bubble);
    return window.getSelection()!.toString();
  });
  expect(text.length).toBeGreaterThan(0);
  await page.keyboard.press("Control+l");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Notes\n" + text);
  await page.keyboard.press("Control+l");
  await page.keyboard.type("!");
  await expect(draft).toHaveValue("Notes\n" + text + "!");
  await page.keyboard.press("Control+Shift+w");
  await expect(page.getByRole("dialog", { name: "Apps" })).toBeVisible();
  await page.keyboard.press("Control+l");
  await expect(draft).not.toBeFocused();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(draft).toHaveValue("Notes\n" + text + "!");
});

test("Your apps stays clear of the Close button across window sizes", async ({ page }) => {
  await page.keyboard.press("Control+Shift+M");
  const apps = page.getByRole("dialog", { name: "Apps" });
  const filter = apps.getByRole("button", { name: "Your apps", exact: true });
  const close = apps.getByRole("button", { name: "Close", exact: true });
  await expect(filter).toBeVisible();
  for (const width of [1280, 838, 621, 620, 390]) {
    await page.setViewportSize({ width, height: 668 });
    const [left, right] = await Promise.all([filter.boundingBox(), close.boundingBox()]);
    expect(left!.x + left!.width, `Your apps at ${width}px`).toBeLessThan(right!.x);
  }
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await close.click();
  await expect(apps).toBeHidden();
});

test("Escape clears catalog search before dismissing the dialog", async ({ page }) => {
  await page.keyboard.press("Control+Shift+w");
  const search = page.getByRole("combobox", { name: "Search apps" });
  await search.fill("calendar");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(page.getByRole("dialog", { name: "Apps" })).toHaveCount(0);
});

test("the spelling preference reaches the composer and survives reload", async ({ page }) => {
  await page.keyboard.press("Control+,");
  await page.getByRole("switch", { name: "Check spelling while typing" }).click();
  await page.keyboard.press("Escape");
  const draft = page.locator("#composer-input");
  await expect(draft).toHaveJSProperty("spellcheck", false);
  await page.reload();
  await expect(draft).toHaveJSProperty("spellcheck", false);
});

test("the pane edges resize, survive reload, reset and disappear in drawers", async ({ page }) => {
  const left = page.getByRole("separator", { name: "Resize sidebar" });
  const right = page.getByRole("separator", { name: "Resize details" });
  const box = (await left.boundingBox())!;
  await page.mouse.move(box.x + 2, 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 52, 200, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator("#sidebar")).toHaveCSS("width", "330px");
  await right.press("ArrowLeft");
  await expect(page.locator("#details")).toHaveCSS("width", "310px");
  await page.reload();
  await expect(page.locator("#sidebar")).toHaveCSS("width", "330px");
  await expect(page.locator("#details")).toHaveCSS("width", "310px");
  await page.setViewportSize({ width: 1100, height: 800 });
  await right.press("End");
  await left.press("End");
  expect((await page.locator("#chat").boundingBox())!.width).toBeGreaterThanOrEqual(480);
  await left.dblclick();
  await expect(page.locator("#sidebar")).toHaveCSS("width", "280px");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(left).toHaveCount(0);
  await expect(right).toHaveCount(0);
  await page.keyboard.press("Control+/");
  const keys = page.locator(".keys-grid");
  await expect(keys).toBeVisible();
  expect(await keys.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test("chat keeps its minimum width throughout a window resize with both panes maximized", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const left = page.getByRole("separator", { name: "Resize sidebar" });
  const right = page.getByRole("separator", { name: "Resize details" });
  await expect(left).toHaveAttribute("aria-valuemax", "460");
  await left.press("End");
  await right.press("End");
  const chat = page.locator("#chat");
  await expect(chat).toHaveCSS("width", "490px");
  const measurements = await chat.evaluateHandle((element) => {
    const widths: number[] = [];
    const observer = new ResizeObserver(() => widths.push(element.getBoundingClientRect().width));
    observer.observe(element);
    return { widths, observer };
  });
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(() => measurements.evaluate(({ widths }) => widths)).toContain(480);
  await expect(left).toHaveAttribute("aria-valuemax", "300");
  await page.setViewportSize({ width: 1440, height: 800 });
  await expect(chat).toHaveCSS("width", "490px");
  const observed = await measurements.evaluate(({ widths, observer }) => {
    observer.disconnect();
    return widths;
  });
  expect(Math.min(...observed)).toBe(480);
});

test("Ctrl+Enter submits once from the header, never while editing another field", async ({ page }) => {
  const draft = page.locator("#composer-input");
  const message = "Skydocked keyboard submission";
  await draft.fill(message);
  await page.keyboard.press("Control+f");
  await expect(page.locator("#find-input")).toBeFocused();
  await page.keyboard.press("Control+Enter");
  await expect(draft).toHaveValue(message);
  await page.keyboard.press("Escape");
  await page.locator("#identity").focus();
  await page.keyboard.press("Control+Enter");
  await expect(draft).toHaveValue("");
  await expect(page.getByText(message, { exact: true }).and(page.locator("#messages *"))).toHaveCount(1);
});

test("read aliases toggle the same Bot and an unavailable room cannot be created", async ({ page }) => {
  await page.locator('#sidebar [data-bot="marlow"]').click();
  const unread = page.locator('#sidebar [aria-current="true"] .unread');
  await expect(unread).toHaveCount(0);
  await page.keyboard.press("Control+Alt+u");
  await expect.poll(() => page.evaluate(() => !!window.Orbit!.current()?.unread)).toBe(true);
  await expect(unread).toHaveCount(0);
  await page.keyboard.press("Control+Shift+u");
  await expect.poll(() => page.evaluate(() => !!window.Orbit!.current()?.unread)).toBe(false);
  await expect(unread).toHaveCount(0);
  await page.keyboard.press("Control+Shift+n");
  await expect(page.getByText("Rooms need a connected Skydocked desktop")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
