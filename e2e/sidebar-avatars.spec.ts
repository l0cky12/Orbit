import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

async function clippedSidebar(page: Page) {
  await openApp(page);
  await page.addStyleTag({ content: ".sidebar-scroll { max-height: 220px; }" });
}

test("sidebar avatars pause outside the scrollport and resume the same animation", async ({ page }) => {
  await clippedSidebar(page);
  const pin = page.locator("#pinned .avatar").first();
  const last = page.locator("#roster .row").last();
  const eye = last.locator(".eye").first();
  await expect(pin).toHaveCSS("animation-play-state", "running");
  await expect(eye).toHaveCSS("animation-play-state", "paused");
  const float = await pin.evaluateHandle((el) => el.getAnimations()[0]);
  await last.scrollIntoViewIfNeeded();
  await expect(eye).toHaveCSS("animation-play-state", "running");
  await expect.poll(() => float.evaluate((a) => a.playState)).toBe("paused");
  await last.hover();
  await expect(eye).toHaveCSS("animation-name", "none");
  await page.mouse.move(600, 400);
  await expect(eye).toHaveCSS("animation-name", "eye-blink");
  await page.locator(".sidebar-scroll").evaluate((el) => { el.scrollTop = 0; });
  await expect.poll(() => float.evaluate((a) => a.playState)).toBe("running");
  await expect(eye).toHaveCSS("animation-play-state", "paused");

  await page.locator("#sidebar-toggle").click();
  await expect(page.locator("#sidebar-toggle")).toHaveAttribute("aria-expanded", "false");
  await last.scrollIntoViewIfNeeded();
  await expect(eye).toHaveCSS("animation-play-state", "running");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(eye).toHaveCSS("animation-name", "none");
  await expect(pin).toHaveCSS("animation-name", "none");
});

test("sidebar animation still works without IntersectionObserver", async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, "IntersectionObserver"));
  await clippedSidebar(page);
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

test("the Skydocked shelf wraps pins without clipping avatars or hiding the roster", async ({ page }) => {
  await openApp(page);
  const sidebar = page.locator("#sidebar");
  await expect(sidebar.locator(".sidebar-brand")).toHaveText("Skydocked");
  await expect(sidebar.locator(".sidebar-top button:visible")).toHaveCount(1);
  await expect(sidebar.locator(".unread, .unread-count")).toHaveCount(0);
  await page.evaluate(() => {
    const { data } = window.Skydocked!;
    data.bots = data.bots.map((bot, i) => ({ ...bot, pinned: i < 7 }));
  });
  const pins = sidebar.locator("#pinned .pin");
  await expect(pins).toHaveCount(7);
  const faces = await pins.locator(".pin-face").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
  expect(faces[3].top).toBe(faces[0].top);
  expect(faces[4].top).toBeGreaterThan(faces[0].bottom);
  for (const face of faces) {
    expect(face.left).toBeGreaterThanOrEqual(0);
    expect(face.right).toBeLessThanOrEqual(280);
  }
  await expect(sidebar.locator("#roster .row").first()).toBeInViewport();
  await pins.last().click();
  await expect(pins.last()).toHaveAttribute("aria-current", "true");
});
