import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

async function clippedSidebar(page: Page) {
  await openApp(page);
  await page.addStyleTag({ content: ".sidebar-scroll { max-height: 220px; }" });
}

/** Gives every Bot a reason to move. */
const markUnread = (page: Page) => page.evaluate(() => {
  const { data } = window.Skydocked!;
  data.bots = data.bots.map((bot) => ({ ...bot, unread: true }));
});

test("sidebar avatars pause outside the scrollport and resume the same animation", async ({ page }) => {
  await clippedSidebar(page);
  await markUnread(page);
  const body = page.locator("#pinned .avatar-body").first();
  const last = page.locator("#roster .row").last();
  const eye = last.locator(".eye").first();
  await expect(body).toHaveCSS("animation-name", "done-sway");
  await expect(body).toHaveCSS("animation-play-state", "running");
  await expect(eye).toHaveCSS("animation-play-state", "paused");
  const sway = await body.evaluateHandle((el) => el.getAnimations().find((one) => one instanceof CSSAnimation)!);
  await last.scrollIntoViewIfNeeded();
  await expect(eye).toHaveCSS("animation-play-state", "running");
  await expect.poll(() => sway.evaluate((a) => a.playState)).toBe("paused");
  await last.hover();
  await expect(eye).toHaveCSS("animation-name", "none");
  await page.mouse.move(600, 400);
  await expect(eye).toHaveCSS("animation-name", "eye-blink");
  await page.locator(".sidebar-scroll").evaluate((el) => { el.scrollTop = 0; });
  await expect.poll(() => sway.evaluate((a) => a.playState)).toBe("running");
  await expect(eye).toHaveCSS("animation-play-state", "paused");

  await page.locator("#sidebar-toggle").click();
  await expect(page.locator("#sidebar-toggle")).toHaveAttribute("aria-expanded", "false");
  await last.scrollIntoViewIfNeeded();
  await expect(eye).toHaveCSS("animation-play-state", "running");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(eye).toHaveCSS("animation-name", "none");
  await expect(body).toHaveCSS("animation-name", "none");
});

test("sidebar animation still works without IntersectionObserver", async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, "IntersectionObserver"));
  await clippedSidebar(page);
  await markUnread(page);
  await expect(page.locator("#roster .row").last().locator(".eye").first()).toHaveCSS("animation-play-state", "running");
});

test("removed rows leave the shared observer", async ({ page }) => {
  await page.addInitScript(() => {
    window.IntersectionObserver = class extends IntersectionObserver {
      override observe(target: Element) {
        target.removeAttribute("data-unobserved");
        super.observe(target);
      }
      override unobserve(target: Element) {
        super.unobserve(target);
        target.setAttribute("data-unobserved", "");
      }
    };
  });
  await openApp(page);
  const row = page.locator("#roster .row").last();
  const removed = await row.evaluateHandle((el) => el);
  await removed.evaluate((el) => {
    const skydocked = window.Skydocked!;
    skydocked.data.bots = skydocked.data.bots.filter((bot) => bot.id !== el.getAttribute("data-bot"));
  });
  await expect.poll(() => removed.evaluate((el) => !el.isConnected && el.hasAttribute("data-unobserved"))).toBe(true);
});
