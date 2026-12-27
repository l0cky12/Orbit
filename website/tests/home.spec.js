import { expect, test } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

const install = `sudo pacman -S --needed base-devel git &&
git clone https://github.com/l0cky12/Orbit.git &&
cd Orbit/packaging/arch &&
makepkg -si`;

test("missing downloads return 404 and the static site works without GitHub", async ({ page, request, baseURL }) => {
  expect((await request.get("/missing.AppImage")).status()).toBe(404);
  const robots = await request.get("/robots.txt");
  expect(await robots.text()).toContain("User-agent: *");
  const remote = [];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) return route.continue();
    remote.push(url.hostname);
    return route.abort();
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Install on Arch Linux" }).click();
  await expect(page.locator(".steps pre").first()).toHaveText(install);
  await expect(page.locator("[download], a[href*='/releases/']")).toHaveCount(0);
  expect(remote).toEqual([]);
});

test("the page works without a release server or client-side scripts", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, javaScriptEnabled: false });
  const remote = [];
  page.on("request", request => {
    if (new URL(request.url()).origin !== baseURL) remote.push(request.url());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Linux desktop");
  await expect(page.locator(".screen img")).toBeVisible();
  await expect(page.locator("[download], a[href*='/releases/']")).toHaveCount(0);
  await page.getByRole("link", { name: "Install on Arch Linux" }).click();
  await expect(page.locator("#install h2")).toBeInViewport();
  expect(await page.locator(".steps pre").first().textContent()).toBe(install);
  await expect(page.locator("[data-copy]:visible")).toHaveCount(0);
  await expect(page.locator(".stage:visible")).toHaveCount(3);
  expect(remote).toEqual([]);
  await page.close();
});

test("every local link has a destination, including keyboard shortcuts to content", async ({ page }) => {
  await page.goto("/");
  const missing = await page.locator("a[href^='#']").evaluateAll(links =>
    links.map(link => link.hash).filter(hash => !document.getElementById(hash.slice(1)))
  );
  expect(missing).toEqual([]);
  await page.keyboard.press("Tab");
  await expect(page.getByText("Skip to content")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
  for (const link of await page.locator(".masthead nav a, .hero a, footer a[href='#top']").all()) {
    const id = await link.getAttribute("href");
    await link.click();
    await expect(page.locator(id)).toBeInViewport();
    expect(new URL(page.url()).hash).toBe(id);
  }
});

test("installation, the task choices and the app are visible on arrival", async ({ page }) => {
  for (const [width, height] of [[375, 812], [768, 1024], [1280, 720], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole("link", { name: "Install on Arch Linux" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("group", { name: "Choose an example" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("Sample conversations", { exact: true })).toBeInViewport();
    await expect(page.getByRole("img", { name: /Sample conversation in Orbit/ })).toBeInViewport({ ratio: .25 });
  }
});

test("tapping a sample opens that chat and leaves the task selected", async ({ browser, baseURL }) => {
  const page = await browser.newPage({
    baseURL, viewport: { width: 375, height: 812 }, hasTouch: true, reducedMotion: "reduce",
  });
  await page.goto("/");
  const option = page.getByRole("button", { name: "Check code" });
  await option.tap();
  await expect(option).toHaveAttribute("aria-pressed", "true");
  const capture = page.locator(".screen img");
  await expect(capture).toHaveAttribute("alt", /Sample conversation in Orbit. Sprocket/);
  await capture.tap();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".viewer img")).toHaveAttribute("src", /sprocket-narrow/);
  await page.getByRole("button", { name: "Close example" }).tap();
  await expect(option).toHaveAttribute("aria-pressed", "true");
  await page.close();
});

test("the selected chat, caption and image size stay in sync", async ({ page }) => {
  await page.goto("/");
  const image = page.locator(".screen img");
  for (const [width, variant] of [[375, "narrow"], [768, "rail"], [1440, "wide"]]) {
    await page.setViewportSize({ width, height: 900 });
    for (const bot of ["quill", "sprocket", "tally", "juno"]) {
      const button = page.locator(`[data-example="${bot}"]`);
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator('.choices [aria-pressed="true"]')).toHaveCount(1);
      await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth && img.currentSrc))
        .toContain(`/screens/${bot}-${variant}.webp`);
      await expect(page.getByRole("status").first()).toHaveText(await image.getAttribute("alt"));
    }
  }
  const enlarge = page.getByRole("button", { name: "Enlarge example conversation" });
  await enlarge.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".viewer img")).toHaveAttribute("src", /juno-wide@2x\.webp$/);
  await expect(page.getByRole("button", { name: "Close example" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(enlarge).toBeFocused();
  await enlarge.click();
  await page.getByRole("button", { name: "Close example" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("high-density displays get a crisp screenshot for each layout", async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, deviceScaleFactor: 2, reducedMotion: "reduce" });
  for (const [width, variant] of [[375, "narrow"], [768, "rail"], [1920, "wide"]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    for (const bot of ["juno", "quill"]) {
      await page.locator(`[data-example="${bot}"]`).click();
      await expect.poll(() => page.locator(".screen img").evaluate(img => img.complete && img.naturalWidth && img.currentSrc))
        .toContain(`/screens/${bot}-${variant}@2x.webp`);
    }
  }
  await page.close();
});

test("the viewer keeps the original if the large image is unavailable", async ({ page }) => {
  await page.route("**/screens/*@2x.webp", route => route.abort());
  await page.goto("/");
  const failed = page.waitForEvent("requestfailed", req => req.url().includes("@2x.webp"));
  await page.locator(".enlarge").click();
  await failed;
  const original = page.locator(".viewer img");
  await expect(original).toHaveAttribute("src", /juno-wide\.webp$/);
  await expect(original).toBeVisible();
});

test("the phone viewer zooms in place, scrolls by keyboard and resets on close", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByText("Read notes").click();
  await expect(page.getByText("Read notes")).toHaveAttribute("aria-pressed", "true");
  const opener = page.locator(".enlarge");
  await opener.click();
  const image = page.locator(".viewer img");
  const frame = page.getByRole("region", { name: "Read notes" });
  const zoom = page.getByRole("button", { name: "Zoom in" });
  await expect(image).toHaveAttribute("alt", /Quill/);
  const start = await zoom.boundingBox();
  await zoom.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Zoom out" })).toBeFocused();
  const after = await page.locator("[data-zoom]").boundingBox();
  expect(Math.abs(after.y - start.y)).toBeLessThan(2);
  const { width } = await image.boundingBox();
  expect(width).toBeGreaterThan(375 * 1.4);
  await frame.focus();
  const previous = await frame.evaluate(element => element.scrollLeft);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => frame.evaluate(element => element.scrollLeft)).toBeGreaterThan(previous);
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(zoom).toBeVisible();
  await expect(frame).toHaveJSProperty("scrollLeft", 0);
  await page.mouse.click(2, 8);
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("a failed screenshot can be retried without losing the last good chat", async ({ page }) => {
  await page.route("**/screens/juno-*", route => route.abort(), { times: 1 });
  await page.goto("/");
  await expect(page.locator(".unavailable")).toContainText("Juno");
  await page.getByText("Plan a trip").click();
  await expect(page.locator(".screen img")).toBeVisible();
  await page.route("**/screens/quill-*", route => route.abort(), { times: 1 });
  await page.getByText("Read notes").click();
  await expect(page.locator(".sample-status")).toContainText("retry");
  await expect(page.getByText("Plan a trip")).toHaveAttribute("aria-pressed", "true");
  await page.getByText("Read notes").click();
  await expect(page.getByText("Read notes")).toHaveAttribute("aria-pressed", "true");
});

test("a recovered responsive image clears the missing image notice", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/screens/juno-narrow*", route => route.abort());
  await page.goto("/");
  await expect(page.locator(".sample-status")).toContainText("retry");
  await expect(page.locator(".enlarge")).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".screen img")).toBeVisible();
  await expect(page.locator(".enlarge")).toBeVisible();
  await expect(page.locator(".sample-status")).toBeEmpty();
});

test("a delayed request cannot replace a newer choice", async ({ page }) => {
  const { promise, resolve } = Promise.withResolvers();
  await page.route("**/screens/quill-*", async route => {
    await promise;
    await route.continue();
  });
  await page.goto("/");
  const started = page.waitForRequest("**/screens/quill-*");
  await page.getByText("Read notes").click();
  await started;
  await page.getByText("Review bills").click();
  await expect(page.locator(".screen img")).toHaveAttribute("alt", /Tally/);
  const finished = page.waitForResponse("**/screens/quill-*");
  resolve();
  await finished;
  await page.getByText("Review bills").focus();
  await expect(page.locator(".screen img")).toHaveAttribute("alt", /Tally/);
});

test("approve, deny, reset and change workflows by keyboard", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Details", { exact: true }).click();
  await expect(page.locator(".approval details")).toContainText("tide parser");
  for (const decision of ["Deny", "Allow"]) {
    await page.getByRole("button", { name: decision, exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(page.locator("#outcome")).toContainText(decision === "Allow" ? "Allowed" : "Denied");
    await expect(page.getByText("Try again")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Deny" })).toBeFocused();
  }
  const approvals = page.getByRole("button", { name: "Approve a command" });
  const routine = page.getByRole("button", { name: "Schedule a recap" });
  const voice = page.getByRole("button", { name: "Talk by voice" });
  await approvals.focus();
  await page.keyboard.press("ArrowUp");
  await expect(voice).toBeFocused();
  await page.keyboard.press("Home");
  await expect(approvals).toBeFocused();
  await page.keyboard.press("End");
  await expect(voice).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(routine).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Weekly design recap")).toBeVisible();
  await expect(page.locator("#command-demo")).toBeHidden();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(routine).toHaveAttribute("aria-expanded", "true");
  await routine.press("Space");
  await expect(page.locator(".stage:visible")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("#command-demo")).toBeVisible();
});

test("magnifying the text also switches the workflow controls to the stacked layout", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("/");
  const routine = page.getByRole("button", { name: "Schedule a recap" });
  await routine.click();
  await page.evaluate(() => { document.documentElement.style.fontSize = "150%"; });
  await expect(page.locator(".workflows")).toHaveCSS("display", "block");
  await expect(routine).toBeEnabled();
  await routine.press("Enter");
  await expect(page.locator(".stage:visible")).toHaveCount(0);
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await expect(page.locator("#command-demo")).toBeVisible();
});

test("speech starts on demand and stops when switching workflows", async ({ page }) => {
  await page.goto("/");
  const audio = page.locator("audio");
  await expect(audio).toHaveJSProperty("paused", true);
  await page.getByText("Talk by voice").click();
  // Test the media clock without requiring speakers on the test machine.
  await audio.evaluate(element => { element.muted = true; });
  await page.getByText("Play reply").click();
  await expect.poll(() => audio.evaluate(element => element.currentTime)).toBeGreaterThan(0);
  await page.getByText("Pause reply").click();
  await expect(audio).toHaveJSProperty("paused", true);
  await page.getByText("Play reply").click();
  await page.getByText("Schedule a recap").click();
  await expect(audio).toHaveJSProperty("paused", true);
});

test("a missing clip leaves the transcript available", async ({ page }) => {
  await page.route("**/voice/*", route => route.fulfill({ status: 404 }));
  await page.goto("/");
  await page.getByText("Talk by voice").click();
  await page.getByText("Play reply").click();
  await expect(page.locator("#voice-demo [role=status]")).toContainText("Couldn’t play");
  await expect(page.locator("#transcript")).toBeVisible();
});

test("copy both commands and fall back to manual selection when denied", async ({ page, context, browserName }) => {
  await page.goto("/#install");
  await page.getByText("Quick Chat on Hyprland").click();
  await page.getByText("Connect your first model").click();
  const buttons = page.locator("[data-copy]");
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    for (const [i, expected] of [install, "orbit --quick-chat"].entries()) {
      await buttons.nth(i).click();
      await expect(buttons.nth(i)).toHaveText("Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    }
    await expect(buttons.first()).toHaveText("Copy");
  }
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  for (const [i, expected] of [install, "orbit --quick-chat"].entries()) {
    await buttons.nth(i).focus();
    await page.keyboard.press("Enter");
    await expect(buttons.nth(i)).toHaveAttribute("data-state", "manual");
    expect(await page.evaluate(() => getSelection().toString())).toBe(expected);
  }
});

test("layout tolerates long versions, text zoom and reduced motion", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    await document.fonts.ready;
    document.getElementById("package-version").textContent = "1.2.3-rc.456+" + "a".repeat(128);
    for (const details of document.querySelectorAll("details")) details.open = true;
  });
  for (const width of [320, 375, 641, 768, 977, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const size of ["100%", "200%"]) {
      const overflow = await page.evaluate(size => {
        document.documentElement.style.fontSize = size;
        return document.documentElement.scrollWidth - innerWidth;
      }, size);
      expect(overflow, `${width}px at ${size}`).toBe(0);
    }
  }
  await page.getByText("Read notes").click();
  await expect(page.getByText("Read notes")).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test("axe finds no violations on the page, in the viewer or in expanded controls", async ({ page }) => {
  const check = async () => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map(({ id, nodes }) => [id, nodes.map(node => node.target)])).toEqual([]);
  };
  await page.goto("/");
  await check();
  await page.locator(".enlarge").click();
  await check();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByText("Talk by voice").click();
  await page.getByText("Quick Chat on Hyprland").click();
  await page.getByText("Connect your first model").click();
  await check();
});
