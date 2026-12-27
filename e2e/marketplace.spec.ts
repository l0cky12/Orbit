import { expect, test, type Page } from "@playwright/test";

async function marketplace(page: Page, theme = "dark") {
  await page.goto(`/?demo&theme=${theme}`);
  await expect(page.locator("#composer-input")).toBeVisible();
  await page.keyboard.press("Control+Shift+m");
  const dialog = page.getByRole("dialog", { name: "Connect apps" });
  await expect(dialog.getByRole("searchbox")).toBeFocused();
  await expect(dialog.getByText("Google Sites", { exact: true })).toBeVisible();
  return dialog;
}

test("search, filter and open a skill or a custom connector", async ({ page }) => {
  const dialog = await marketplace(page);
  const search = dialog.getByRole("searchbox");
  await search.fill("no match for this query");
  await expect(dialog.getByText("No apps match that search.")).toBeVisible();
  await search.clear();
  await dialog.getByText("View all").first().click();
  await expect(dialog.getByText("GitHub", { exact: true })).toHaveCount(0);
  await dialog.getByText("Communication", { exact: true }).click();
  await expect(dialog.locator("[data-google-service]")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Connect Slack" }).click();
  await expect(page.getByRole("dialog", { name: "Slack" })).toBeVisible();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Custom servers" }).click();
  await dialog.getByRole("button", { name: "Add your own server" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "All", exact: true }).click();
  await search.fill("meeting notes");
  await dialog.getByRole("button", { name: "Open Meeting notes" }).click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
});

test("connect and remove a simulated account, then start a bot from a template", async ({ page }) => {
  const dialog = await marketplace(page);
  await dialog.getByRole("button", { name: "Connect Gmail" }).click();
  await expect(dialog.getByText("Finish signing in with Google in your browser")).toBeVisible();
  await dialog.getByRole("button", { name: "1 connected" }).click();
  await expect(dialog.locator("[data-google-service]")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Remove ana@example.com from Gmail" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog.getByText("No connected apps yet.")).toBeVisible();
  await dialog.getByRole("button", { name: "Bot templates" }).click();
  await page.getByRole("menuitem", { name: "Blue nova" }).click();
  await expect(page.getByRole("dialog", { name: "Create new Bot" })).toBeVisible();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

for (const width of [390, 1280, 1766, 2048]) {
  test(`catalog fits and scrolls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width >= 1766 ? 1066 : 800 });
    const dialog = await marketplace(page);
    const results = dialog.locator(".apps-results");
    await expect.poll(() => results.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    const tiles = dialog.locator(".google-service .app-tile");
    const positions = await tiles.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().x));
    expect(new Set(positions).size).toBe(width < 950 ? 1 : 2);
    if (width === 1766) {
      await expect.poll(() => dialog.evaluate((el) => {
        const boxes = el.querySelectorAll(".apps-tools label, .apps-group:first-child .app-tile, .apps-group:first-child .pill");
        return [el, ...boxes].map((item) => {
          const { x, y, width, height } = item.getBoundingClientRect();
          return [x, y, width, height].map(Math.round);
        });
      })).toEqual([
        [110, 71, 1352, 938], [159, 223, 1016, 48],
        ...[442, 541, 640, 739, 838].flatMap((y) => [
          [159, y, 60, 60], [664, y + 12, 98, 36],
          [810, y, 60, 60], [1315, y + 12, 98, 36],
        ]),
      ]);
    }
    await dialog.getByRole("button", { name: "Open Weekly report" }).scrollIntoViewIfNeeded();
    await expect.poll(() => results.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await dialog.getByRole("button", { name: "Developer tools" }).click();
    await expect(dialog.getByRole("button", { name: "Connect GitHub" })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
}

for (const [theme, width] of [["light", 390], ["dark", 1280]] as const) {
  test(`Obsidian installs as one bundle and can be removed in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const dialog = await marketplace(page, theme);
    await dialog.getByRole("searchbox").fill("oBsIdIaN");
    const row = dialog.locator(".setting-row");
    await expect(row).toHaveCount(1);
    await expect(row.locator("img")).toBeVisible();
    await expect.poll(() => row.locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const install = row.getByRole("button", { name: "Install Obsidian" });
    await install.click();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("7 skills installed");
    await row.getByRole("button", { name: "Manage Obsidian" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByText("obsidian-markdown", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Remove Obsidian" }).click();
    await expect(settings.getByText("obsidian-markdown", { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(install).toBeVisible();
  });
}
