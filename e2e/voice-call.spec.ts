import { expect, test, type Page } from "@playwright/test";
import { openApp, sendChat } from "./helpers";

const island = (page: Page, name = "Marlow") => page.getByRole("group", { name: `Call with ${name}` });
const start = (page: Page) => page.getByRole("button", { name: "Start voice chat" }).click();
const heightOf = async (page: Page, name?: string) => (await island(page, name).boundingBox())?.height ?? 0;

test.describe("Skydocked voice call", () => {
  test("the island opens into the stage and folds back without moving the chat", async ({ page }) => {
    await openApp(page);
    const message = page.locator(".msg").last();
    const before = await message.boundingBox();
    await start(page);
    await expect(island(page)).toBeVisible();
    expect(await message.boundingBox()).toEqual(before);
    await expect.poll(() => heightOf(page)).toBe(38);

    await island(page).getByRole("button", { name: "Open the call with Marlow" }).click();
    await expect.poll(() => heightOf(page)).toBeGreaterThan(500);
    await expect(island(page)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Back to the chat" })).toBeFocused();
    await expect(page.locator(".chat-scroll")).toHaveAttribute("inert", "");
    await expect(island(page).getByRole("timer")).toHaveText(/^0:\d\d$/);

    await page.keyboard.press("Escape");
    await expect.poll(() => heightOf(page)).toBe(38);
    await page.keyboard.press("Tab");
    await expect(page.locator("#call-open")).toBeFocused();
    await expect(page.locator(".chat-scroll")).not.toHaveAttribute("inert", "");
    expect(await message.boundingBox()).toEqual(before);
  });

  test("a click on the island opens it, and mute and end work in both sizes", async ({ page }) => {
    await openApp(page);
    await start(page);
    const mute = island(page).getByRole("button", { name: "Mute", exact: true });
    await mute.click();
    await expect(mute).toHaveAttribute("aria-pressed", "true");
    await expect(island(page).getByRole("status")).toHaveText("Muted");
    await island(page).getByRole("status").click();
    await expect.poll(() => heightOf(page)).toBeGreaterThan(500);
    await expect(mute).toHaveAttribute("aria-pressed", "true");
    await mute.click();
    await expect(mute).toHaveAttribute("aria-pressed", "false");
    await island(page).getByRole("button", { name: "End voice chat" }).click();
    await expect(island(page)).toHaveCount(0);
    await expect(page.locator("#identity")).toBeVisible();
  });

  test("mute works while the call connects, and the island goes on to show what the Bot does", async ({ page }) => {
    await openApp(page);
    await start(page);
    const during = (callStatus: "Connecting" | "Listening" | "Speaking") => page.evaluate((now) => window.Skydocked!.set({ callStatus: now }), callStatus);
    const mute = island(page).getByRole("button", { name: "Mute", exact: true });
    const word = island(page).getByRole("status");
    await during("Connecting");
    await expect(mute).toHaveText("Mute");
    await mute.click();
    await expect(mute).toHaveText("Muted");
    await expect(word).toHaveText("Connecting");
    await during("Listening");
    await expect(word).toHaveText("Muted");
    await during("Speaking");
    await expect(word).toHaveText("Speaking");
    await expect(island(page)).toHaveAttribute("data-state", "speaking");
    await expect(mute).toHaveAttribute("aria-pressed", "true");

    await page.locator("#composer-input").focus();
    await page.keyboard.press("Control+d");
    await expect(mute).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Control+d");
    await page.locator("#call-open").click();
    await expect.poll(() => heightOf(page)).toBeGreaterThan(500);
    await expect(island(page).locator("footer")).toContainText("Muted");
    await expect(mute).toHaveAttribute("aria-pressed", "true");
  });

  test("the call follows into other chats and Settings, and opens again from there", async ({ page }) => {
    await openApp(page);
    await start(page);
    await page.locator("#call-open").click();
    await expect.poll(() => heightOf(page)).toBeGreaterThan(500);
    await page.locator('#sidebar [data-bot="quill"]').click();
    await expect.poll(() => heightOf(page)).toBe(38);
    await expect(page.locator("#identity")).toContainText("Quill");
    await expect(page.locator("#identity")).toBeVisible();

    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    const [pill, dialog] = [await settings.getByRole("group", { name: "Call with Marlow" }).boundingBox(), await settings.boundingBox()];
    expect(pill!.y + pill!.height).toBeLessThan(dialog!.y);
    await settings.getByRole("button", { name: "Open the call with Marlow" }).click();
    await expect(settings).toBeHidden();
    await expect(page.locator("#composer-input")).toHaveAttribute("placeholder", "Message Marlow");
    await expect.poll(() => heightOf(page)).toBeGreaterThan(500);
  });

  test("the stage shows a question that waits, and Allow answers it", async ({ page }) => {
    await openApp(page, "/?demo&bot=sprocket");
    await start(page);
    await page.locator("#call-open").click();
    const question = island(page, "Sprocket").getByRole("region", { name: "Approval request" });
    await expect(question).toContainText("Allow Sprocket to open a pull request?");
    await question.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(question).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(".card.receipt .receipt-note")).toHaveText("Allowed · Pull requests in tidepool");
  });

  test("a typed message folds the stage, so that its answer is in view", async ({ page }) => {
    await openApp(page);
    await start(page);
    await page.locator("#call-open").click();
    await expect.poll(() => heightOf(page)).toBeGreaterThan(500);
    await sendChat(page, "Use the library colours");
    await expect.poll(() => heightOf(page)).toBe(38);
    await expect(page.locator(".msg.from-user").last()).toContainText("Use the library colours");
  });

  test("the island stays inside a small window, below the header", async ({ page }) => {
    await openApp(page);
    await page.setViewportSize({ width: 400, height: 700 });
    await start(page);
    const box = (await island(page).boundingBox())!;
    const header = (await page.locator("#identity").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(400);
    expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
    for (const [width, callStatus, mode] of [[400, "Review in chat", "standard"], [400, "Hearing you", "offline"], [320, "Review in chat", "standard"]] as const) {
      await page.setViewportSize({ width, height: 700 });
      await page.evaluate((now) => window.Skydocked!.set({ callStatus: now.callStatus, voiceChat: { botId: "marlow", mode: now.mode, speech: "off" } }), { callStatus, mode });
      const end = (await island(page).getByRole("button", { name: "End voice chat" }).boundingBox())!;
      const pill = (await island(page).boundingBox())!;
      expect(end.x + end.width, `${callStatus} at ${width}`).toBeLessThanOrEqual(pill.x + pill.width);
    }
  });

  test("with reduced motion the island opens at once and the face rests", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openApp(page);
    await start(page);
    await page.locator("#call-open").click();
    expect(await heightOf(page)).toBeGreaterThan(500);
    expect(await island(page).evaluate((el) => el.style.getPropertyValue("--level"))).toBe("0");
  });
});
