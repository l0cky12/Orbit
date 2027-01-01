import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

const row = (page: Page, id: string) => page.locator(`#sidebar [data-bot="${id}"]`);

/** What moves in the avatar of a row now, paused or not. */
const moving = (page: Page, id: string) => row(page, id).locator(".row-place").evaluate((el) =>
  [...new Set(el.getAnimations({ subtree: true }).flatMap((one) => (one instanceof CSSTransition ? [] : one instanceof CSSAnimation ? one.animationName : "script")))].toSorted());

const change = (page: Page, id: string, bot: object) => page.evaluate(([id, bot]) => {
  const { data } = window.Skydocked!;
  data.bots = data.bots.map((each) => (each.id === id ? { ...each, ...bot } : each));
}, [id, bot] as const);

test("a Bot moves only with a reason, and its name says which", async ({ page }) => {
  await openApp(page);
  // Juno is idle and Fern sleeps.
  for (const [id, name] of [["juno", "Juno"], ["fern", "Fern"]] as const) {
    expect(await moving(page, id)).toEqual([]);
    await expect(row(page, id)).toHaveAccessibleName(name);
  }
  await change(page, "juno", { unread: true });
  await expect(row(page, "juno")).toHaveAccessibleName("Juno, unread");
  expect(await moving(page, "juno")).toEqual(["done-sway", "eye-blink"]);
  await change(page, "juno", { unread: false });
  await expect(row(page, "juno")).toHaveAccessibleName("Juno");
  expect(await moving(page, "juno")).toEqual([]);

  await row(page, "juno").click();
  // A Bot under the pointer opens its eyes wide instead of blinking.
  await page.mouse.move(600, 400);
  await page.locator("#composer-input").fill("Not sent yet");
  await expect(row(page, "juno")).toHaveAccessibleName("Juno, draft not sent");
  await expect(row(page, "juno")).toHaveAttribute("title", /Draft on this device: Not sent yet$/);
  expect(await moving(page, "juno")).toEqual(["draft-look", "eye-blink"]);
  await page.locator("#composer-input").fill("");
  await expect(row(page, "juno")).toHaveAccessibleName("Juno");
  expect(await moving(page, "juno")).toEqual([]);

  // The faces of the same Bots in the chat keep their own idle motion.
  await expect(page.locator("#identity .eye").first()).toHaveCSS("animation-name", "eye-blink");
});

test("a request for the user shows while it waits, and goes as soon as it is answered", async ({ page }) => {
  await openApp(page);
  await row(page, "marlow").click();
  await page.mouse.move(600, 400);
  await expect(row(page, "marlow")).toHaveAccessibleName("Marlow");
  await page.locator("#composer-input").fill("Book a venue");
  await page.keyboard.press("Enter");
  await expect(row(page, "marlow")).toHaveAccessibleName("Marlow, working");
  await expect(row(page, "marlow")).toHaveAccessibleName("Marlow, asks you");
  await expect(row(page, "marlow").locator(".row-word")).toHaveText("Asks you");
  expect(await moving(page, "marlow")).toEqual(["ask-hop", "eye-blink"]);
  await page.locator('[data-action="approval-allow"]').last().click();
  await expect(row(page, "marlow")).not.toHaveAccessibleName(/asks you/);
});

test("a row that asks out of sight gets a button that leads to it", async ({ page }) => {
  await openApp(page);
  await page.setViewportSize({ width: 1280, height: 300 });
  const away = page.getByRole("button", { name: "2 need you. Show Tally" });
  for (const width of [200, 228]) {
    await page.evaluate((sidebarWidth) => { const { state } = window.Skydocked!; state.prefs = { ...state.prefs, sidebarWidth }; }, width);
    await expect(page.locator("#sidebar")).toHaveCSS("width", `${width}px`);
    await page.locator("#sidebar").getByRole("button", { name: "Search" }).click({ trial: true, position: { x: 30, y: 16 } });
  }
  await away.click();
  await expect(row(page, "tally")).toBeFocused();
  await expect(row(page, "tally")).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator(".sidebar-away")).toHaveCount(0);
});

/** The distance between the middle of the notch and the middle of the row of the open chat. */
const notchGap = (page: Page) => page.evaluate(() => {
  const middle = (el: Element) => { const { top, height } = el.getBoundingClientRect(); return top + height / 2; };
  const notches = document.querySelectorAll("#sidebar .notch");
  return notches.length === 1 ? Math.abs(middle(notches[0]!) - middle(document.querySelector("#sidebar [aria-current]")!)) : NaN;
});

test("the button in the collapsed sidebar counts the row that it covers", async ({ page }) => {
  await openApp(page);
  await page.locator("#sidebar-toggle").click();
  await expect(page.locator("#sidebar")).toHaveCSS("width", "68px");
  const asking = page.locator("#sidebar .row[data-asks]");
  await expect(asking).toHaveCount(2);
  await expect(asking.first()).toHaveCSS("height", "48px");
  await expect(page.locator(".sidebar-top")).toHaveCSS("height", "90px");
  // Ends the window so that the first of the two is in view and the second is not.
  const [list, first] = [await page.locator(".sidebar-scroll").boundingBox(), await asking.first().boundingBox()];
  await page.setViewportSize({ width: 1280, height: Math.ceil(page.viewportSize()!.height - (list!.y + list!.height) + first!.y + first!.height + 4) });
  await expect(page.getByRole("button", { name: /^2 need you/ })).toBeVisible();
});

test("the notch stays on the row of the open chat", async ({ page }) => {
  await openApp(page);
  for (const id of ["juno", "pip", "quill"]) await row(page, id).click();
  await expect(row(page, "quill")).toHaveAttribute("aria-current", "true");
  await expect.poll(() => notchGap(page)).toBeLessThan(1);
  for (let i = 0; i < 5; i++) await page.locator("#sidebar-toggle").click();
  await expect.poll(() => notchGap(page)).toBeLessThan(1);
  await page.setViewportSize({ width: 1280, height: 300 });
  await page.locator(".sidebar-scroll").evaluate((el) => { el.scrollTop = 80; });
  await expect.poll(() => notchGap(page)).toBeLessThan(1);
});

test("the strip beside the sidebar belongs to the chat", async ({ page }) => {
  await openApp(page);
  const { width, height } = (await page.locator("#sidebar").boundingBox())!;
  const hit = (x: number, y: number) => page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x!, y!)?.closest("#chat")), [x, y]);
  expect(await hit(width + 12, height / 2)).toBe(true);
  expect(await hit(width - 12, height / 2)).toBe(false);

  // The face of a Bot that asks reaches over the edge of the collapsed sidebar.
  await page.locator("#sidebar-toggle").click();
  await expect(page.locator("#sidebar")).toHaveCSS("width", "68px");
  const face = (await row(page, "tally").locator(".row-place").boundingBox())!;
  expect(face.x + face.width).toBeGreaterThan(70);
  expect(await hit(70, face.y + face.height / 2)).toBe(true);
});

test("a width that the user saved before the new sidebar stays", async ({ page }) => {
  await openApp(page);
  const edge = page.getByRole("separator", { name: "Resize sidebar" });
  await expect(page.locator("#sidebar")).toHaveCSS("width", "228px");
  await page.evaluate(() => { const { state } = window.Skydocked!; state.prefs = { ...state.prefs, sidebarWidth: 340 }; });
  await expect(page.locator("#sidebar")).toHaveCSS("width", "340px");
  await page.reload();
  await expect(page.locator("#sidebar")).toHaveCSS("width", "340px");
  await expect(edge).toHaveAttribute("aria-valuemin", "200");
});

test("the plus creates a Bot or a section", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Create new", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Create Bot", "Create section"]);
  await page.getByRole("menuitem", { name: "Create Bot" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

// Today's limits: the chat is never narrower than beside the sidebar of 280px.
for (const [width, least] of [[1101, 520], [1099, 800], [901, 610], [899, 830], [621, 552], [619, 619]] as const) {
  test(`the open sidebar leaves room for the chat in a window of ${width}px`, async ({ page }) => {
    await openApp(page);
    await page.setViewportSize({ width, height: 800 });
    const toggle = page.locator(width < 620 ? "#menu-button" : "#sidebar-toggle");
    if (width < 900) await toggle.click();
    await expect(page.locator("#sidebar")).toHaveCSS("width", "228px");
    await expect.poll(async () => (await page.locator("#chat").boundingBox())!.width).toBeGreaterThanOrEqual(least);
  });
}

test("a new density resizes the rows at once, and a collapse moves them", async ({ page }) => {
  await openApp(page);
  const change = (apply: string) => row(page, "juno").evaluate((el, apply) => {
    const before = el.getBoundingClientRect().height;
    if (apply === "compact") document.documentElement.dataset.density = apply;
    else document.getElementById("app")!.classList.add(apply);
    return [before, el.getBoundingClientRect().height];
  }, apply);
  expect(await change("compact")).toEqual([42, 38]);
  // The collapse starts at the height that the row has.
  expect(await change("is-compact")).toEqual([38, 38]);
  await expect(row(page, "juno")).toHaveCSS("height", "48px");
});
