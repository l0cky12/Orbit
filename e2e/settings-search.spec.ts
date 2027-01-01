import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { settingsShell } from "./fixtures/settings-shell.mjs";

const BUILDS = { web: null, desktop: { hyprland: true, cloud: true }, home: { home: true, cloud: true }, synced: { synced: true, locked: true } } as const;
type Build = keyof typeof BUILDS;

async function open(page: Page, build: Build = "web") {
  const shell = BUILDS[build];
  if (shell) await page.addInitScript(settingsShell, shell);
  await page.goto(shell ? "/" : "/?demo");
  await page.locator("#sidebar [data-bot]").first().waitFor({ state: "attached" });
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  return { settings, search: settings.getByRole("combobox", { name: "Search settings" }), options: settings.getByRole("option") };
}

const currentPage = (page: Page) => page.locator('.settings-nav [aria-current="page"]');

test("typing and Enter open the setting, show its path and move the focus to its control", async ({ page }) => {
  const { settings, search, options } = await open(page);
  await expect(currentPage(page)).toBeFocused();
  await settings.locator('[data-page="memory"]').click();
  await search.fill("space between");
  await expect(options.first()).toContainText("DensityGeneral › Appearance");
  await expect(options.first()).toContainText("Space between messages");
  await expect(settings.getByRole("status").first()).toHaveText("1 result");
  await search.press("Enter");
  await expect(currentPage(page)).toHaveText("General");
  const density = settings.getByRole("button", { name: /^Density/ });
  await expect(density).toBeFocused();
  await expect(density).toBeInViewport();
  await expect(search).toHaveValue("");
});

test("the arrow keys move through the results and around both ends", async ({ page }) => {
  const { search, options } = await open(page);
  await search.fill("approval");
  const count = await options.count();
  expect(count).toBeGreaterThan(2);
  await search.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(search).toHaveAttribute("aria-activedescendant", (await options.nth(1).getAttribute("id"))!);
  await search.press("ArrowUp");
  await search.press("ArrowUp");
  await expect(options.nth(count - 1)).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowDown");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
});

test("Escape clears the search and keeps the page and its scroll position, then closes Settings", async ({ page }) => {
  const { settings, search } = await open(page);
  const body = settings.locator(".settings-page");
  await body.evaluate((node) => { node.scrollTop = 300; });
  for (const width of [1280, 420]) {
    await page.setViewportSize({ width, height: 800 });
    const before = await body.evaluate((node) => node.scrollTop);
    expect(before).toBeGreaterThan(0);
    await search.fill("zebra");
    await expect(settings.getByText("No settings found")).toBeVisible();
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(currentPage(page)).toHaveText("General");
    expect(await body.evaluate((node) => node.scrollTop)).toBe(before);
  }
  await search.press("Escape");
  await expect(settings).toHaveCount(0);
});

test("a result on the open page keeps what is typed there", async ({ page }) => {
  const { settings, search } = await open(page);
  await settings.locator('[data-page="memory"]').click();
  const fact = settings.getByLabel("Fact", { exact: true });
  await fact.fill("An unsaved fact");
  await search.fill("memory category");
  await search.press("Enter");
  await expect(settings.getByRole("button", { name: /^Category/ })).toBeFocused();
  await expect(fact).toHaveValue("An unsaved fact");
});

test("a result opens another tab and a closed group of Voice", async ({ page }) => {
  const { settings, search } = await open(page);
  for (const [query, tab] of [["microphone", "Microphone"], ["read aloud", "Read aloud"]] as const) {
    await search.fill(query);
    await search.press("Enter");
    await expect(settings.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
    await expect(settings.getByRole("tab", { name: tab })).toBeFocused();
  }
  await search.fill("clean up transcripts");
  await search.press("Enter");
  await expect(settings.getByRole("switch", { name: "Clean up transcripts" })).toBeFocused();
});

for (const scheme of ["light", "dark"] as const) {
  for (const width of [1280, 420]) {
    test(`results pass axe and fit at ${width} pixels, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 800 });
      const { settings, search } = await open(page);
      for (const query of ["", "a", "zebra", "W".repeat(300)]) {
        await search.fill(query);
        const scan = await new AxeBuilder({ page }).include(".settings-side").analyze();
        expect(scan.violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
        expect(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
    });
  }
}

/** Rows that stand for saved things and states, not for settings. */
const DATA = [
  /^Website logins need the desktop app$/, /^Needs the desktop app$/, /^No logins saved$/, /^Updates$/, /^Check for updates$/, /^Skydocked is up to date$/,
  /^Don't save passwords/, /^Earlier facts/, /^Advanced/, /^No message drafts$/, /^(Bots|All Bots|Bot changes|Saved)/, /@/, /^No microphone was found$/, /^No model chosen$/, /^Unlock Home Vault$/, /^Check saved settings on this device/,
];

for (const build of Object.keys(BUILDS) as Build[]) {
  test(`each result leads to a visible place in the ${build} build, and each setting has a result`, async ({ page }) => {
    test.setTimeout(90_000);
    const { settings, search, options } = await open(page, build);
    const offered = new Map<string, string>();
    for (const letter of "abcdefghijklmnopqrstuvwxyz") {
      await search.fill(letter);
      for (const text of await options.evaluateAll((all) => all.map((each) => `${each.querySelector("b")!.textContent}|${each.querySelector("small")!.textContent}`))) offered.set(text, letter);
    }
    expect(offered.size).toBeGreaterThan(50);
    const lost: string[] = [];
    const known = new Set([...offered.keys()].map((text) => text.split("|")[0]!));
    const unknown = new Set<string>();
    for (const [name, letter] of offered) {
      const [label, path] = name.split("|") as [string, string];
      await search.fill(letter);
      const index = await options.evaluateAll((all, wanted) => all.findIndex((each) => `${each.querySelector("b")!.textContent}|${each.querySelector("small")!.textContent}` === wanted), name);
      await options.nth(index).click();
      if (path === "Settings page") {
        await expect(currentPage(page)).toHaveText(label);
      } else {
        // Pages take the focus, move or load their rows at first, so this looks for the place where it ends.
        if (/^(Boxes|Account|Voice)/.test(path)) await page.waitForTimeout(300);
        const arrived = await page.waitForFunction((wanted) => {
          const mark = document.querySelector("[data-found]");
          if (!mark?.textContent?.includes(wanted) && mark?.getAttribute("aria-label") !== wanted) return false;
          const box = mark.getBoundingClientRect();
          const view = mark.closest(".settings-page")!.getBoundingClientRect();
          return box.height > 0 && box.top < view.bottom - 20 && box.bottom > view.top && mark.contains(document.activeElement);
        }, label, { timeout: 2500 }).then(() => true, () => false);
        if (!arrived) lost.push(`${name}: ${await settings.locator("[data-found]").textContent({ timeout: 100 }).catch(() => "nothing")}`);
      }
      const rows = await settings.locator(".settings-page").evaluate((root) => {
        const names = [...root.querySelectorAll("h3, summary, .setting-row b")]
          .filter((node) => !node.closest("[data-memory], [data-old-memory], .voice-models, .memory-rules div, .box-details, .vault-list, .account-directory"))
          .filter((node) => !node.closest('[aria-label="Speech recognition models"]') && !node.querySelector("*"));
        const inList = (node: Element, title: string) => [...(node.closest("section")?.querySelectorAll("h3") ?? [])].some((each) => each.textContent === title);
        return names.filter((node) => node.matches("h3, summary") || !["Roster", "Voice models"].some((title) => inList(node, title))).map((node) => node.textContent!.trim());
      });
      for (const row of rows) if (!known.has(row) && !DATA.some((each) => each.test(row))) unknown.add(row);
    }
    expect(lost).toEqual([]);
    expect([...unknown]).toEqual([]);
  });
}

test("holding Enter does not press the control that the result leads to", async ({ page }) => {
  const { settings, search } = await open(page);
  await search.fill("word wrap");
  await page.keyboard.down("Enter");
  const wrap = settings.getByRole("switch", { name: "Word wrap" });
  await expect(wrap).toBeFocused();
  for (let repeat = 0; repeat < 3; repeat++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(wrap).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Enter");
  await expect(wrap).toHaveAttribute("aria-checked", "false");
});

test("in a narrow window Close works during a search, and the current page stays in view after it", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  const { settings, search } = await open(page);
  await search.fill("vault");
  await search.press("Enter");
  await expect(currentPage(page)).toHaveText("Vault");
  await expect(currentPage(page)).toBeInViewport();
  await search.fill("zebra");
  await search.press("Escape");
  await expect(currentPage(page)).toBeInViewport();
  await search.fill("zebra");
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await expect(settings).toHaveCount(0);
});

test("a section opens at the top, with its settings below it", async ({ page }) => {
  const { settings, search } = await open(page, "desktop");
  await search.fill("diagnostics");
  await search.press("Enter");
  await expect(settings.getByText("Debug mode", { exact: true })).toBeInViewport();
});

test("a search follows the settings that the page shows now", async ({ page }) => {
  const { settings, search, options } = await open(page);
  await search.fill("reviewer model");
  await expect(options.first()).toContainText("Reviewer model");
  await search.press("Enter");
  await expect(settings.getByRole("button", { name: /^Reviewer model/ })).toBeFocused();
  await settings.getByRole("button", { name: /^Review mode/ }).click();
  await page.getByRole("menuitemradio", { name: "Run everything" }).or(page.getByRole("menuitem", { name: "Run everything" })).click();
  await expect(settings.getByRole("button", { name: /^Reviewer model/ })).toHaveCount(0);
  await search.fill("reviewer model");
  await expect(settings.getByText("No settings found")).toBeVisible();
});

test("a click without a pointer keeps the focus in the menu that it opens", async ({ page }) => {
  const { settings, search } = await open(page);
  await search.fill("theme");
  await search.press("Enter");
  const theme = settings.getByRole("button", { name: /^Theme/ });
  await expect(theme).toBeFocused();
  await theme.evaluate((node) => (node as HTMLElement).click());
  await expect(page.locator(".menu")).toBeVisible();
  await page.waitForTimeout(700);
  await expect(page.locator(".menu")).toBeFocused();
});

test("Your hosts leaves the form for a new host", async ({ page }) => {
  const { settings, search } = await open(page);
  await settings.locator('[data-page="boxes"]').click();
  await settings.locator('[data-action="add-host"]').click();
  await search.fill("your hosts");
  await search.press("Enter");
  await expect(settings.getByRole("heading", { name: "Your hosts" })).toBeFocused();
});

test("Escape from the clear button clears the search first", async ({ page }) => {
  const { settings, search } = await open(page);
  await search.fill("theme");
  await page.keyboard.press("Tab");
  await expect(settings.getByRole("button", { name: "Clear search" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
});

test("Ctrl K finds a single setting and opens it, and a page still opens on its button", async ({ page }) => {
  await page.goto("/?demo");
  await expect(page.locator("#composer-input")).toBeVisible();
  const palette = page.getByRole("dialog", { name: "Search" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  for (const [query, control] of [["space between", /^Density/], ["at the limit", /^At the limit/]] as const) {
    await page.keyboard.press("Control+k");
    await palette.getByRole("combobox").fill(query);
    await page.keyboard.press("Enter");
    await expect(settings.getByRole("button", { name: control })).toBeFocused();
    await expect(settings.getByRole("button", { name: control })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(page.locator(".dialog-settings")).toHaveCount(0);
  }
  await page.keyboard.press("Control+k");
  await palette.getByRole("combobox").fill("permissions");
  await page.keyboard.press("Enter");
  await expect(currentPage(page)).toHaveText("Permissions");
  await expect(currentPage(page)).toBeFocused();
});
