import { expect, test, type Page } from "@playwright/test";
import { allowGoogleSharing } from "./helpers";

async function marketplace(page: Page, theme = "dark") {
  await page.goto(`/?demo&theme=${theme}`);
  await expect(page.locator("#composer-input")).toBeVisible();
  await page.keyboard.press("Control+Shift+m");
  const dialog = page.getByRole("dialog", { name: "Connect apps" });
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await expect(dialog.getByText("Google Sites", { exact: true })).toBeVisible();
  return dialog;
}

/** A dialog stays on the page while it fades out, and another one with the same name would then be the second. */
const closed = (page: Page) => expect(page.locator("dialog")).toHaveCount(1);

test("search, filter and open a skill or a custom connector", async ({ page }) => {
  const dialog = await marketplace(page);
  const search = dialog.getByRole("combobox");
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
  await expect(dialog.getByRole("button", { name: "Edit Meeting notes" })).toBeFocused();
  await expect(dialog.locator('[data-category="Skills"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
});

test("connect and remove a simulated account, then start a bot from a template", async ({ page }) => {
  const dialog = await marketplace(page);
  await dialog.getByRole("button", { name: "Connect Gmail" }).click();
  await allowGoogleSharing(page);
  await expect(dialog.getByText("Finish signing in with Google in your browser")).toBeVisible();
  await dialog.getByRole("button", { name: "1 connected" }).click();
  await expect(dialog.locator("[data-google-service]")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Remove ana@example.com from Gmail" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(dialog.getByText("No connected apps yet.")).toBeVisible();
  await page.context().route("https://orbital-bot-templates.vercel.app/**", (route) => route.fulfill({ body: "Catalog" }));
  const opened = page.context().waitForEvent("page");
  await dialog.getByRole("button", { name: "Bot templates" }).click();
  const catalog = await opened;
  await expect(catalog).toHaveURL(/^https:\/\/orbital-bot-templates\.vercel\.app\/#from=[a-f0-9-]{36}$/);
  await catalog.close();
  await dialog.locator('.apps-categories [aria-haspopup="menu"]').click();
  await page.getByRole("menuitem", { name: "Browse in Skydocked" }).click();
  await dialog.getByRole("button", { name: "Review Copy editor template" }).click();
  const draft = page.getByRole("dialog", { name: "Create new Bot" });
  await expect(draft.getByLabel("Name")).toHaveValue("Copy editor");
  await expect(draft.getByLabel("Instructions")).toHaveValue(/Preserve facts/);
  await draft.getByRole("button", { name: "Cancel" }).click();
  await dialog.getByRole("button", { name: "Start blank" }).click();
  await page.getByRole("menuitem", { name: "Blue nova" }).click();
  await expect(draft.getByLabel("Name")).toHaveValue("");
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

test("a catalog category can show just skills or both skills and templates", async ({ page }) => {
  const dialog = await marketplace(page);
  await dialog.locator('[data-category="Skills"]').click();
  await dialog.getByRole("button", { name: "All categories" }).click();
  await page.getByRole("menuitemradio", { name: "Writing" }).click();
  await expect(dialog.getByRole("button", { name: "Download Humanizer" })).toBeVisible();
  await expect(dialog.locator("[data-pack]")).toHaveCount(1);
  await expect(dialog.locator("[data-template]")).toHaveCount(0);

  await dialog.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Writing" }).click();
  await expect(dialog.getByRole("button", { name: "Download Humanizer" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Review Copy editor template" })).toBeVisible();
  await expect(dialog.locator("[data-pack]")).toHaveCount(1);
  await expect(dialog.locator("[data-template]")).toHaveCount(1);
});

test("search, preview, approve a subset and remove a skill pack", async ({ page }) => {
  const dialog = await marketplace(page);
  const search = dialog.getByRole("combobox");
  await search.fill("P-Stack");
  await search.press("Tab");
  await dialog.locator('[data-category="Skills"]').click();
  await expect(search).toHaveValue("P-Stack");
  const open = dialog.getByRole("button", { name: "Download P-Stack" });
  await open.click();
  const pack = page.getByRole("dialog", { name: "P-Stack" });
  await expect(pack.getByRole("checkbox", { name: "All skills" })).toBeChecked();
  const bots = pack.getByRole("button", { name: /^Who can use P-Stack/ });
  await expect(bots).toHaveText("All Bots");
  await pack.getByRole("button", { name: "Preview Sharpen" }).click();
  await expect(pack.locator("pre")).toContainText("Sample instructions for Sharpen");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog:has([data-pack-skill])")).toHaveCount(0);
  await open.click();
  const approve = pack.getByRole("button", { name: "Approve & download" });
  await pack.getByRole("checkbox", { name: "All skills" }).uncheck();
  await expect(approve).toBeDisabled();
  await pack.getByRole("checkbox", { name: "Sharpen" }).check();
  await bots.click();
  const menu = page.getByRole("dialog", { name: "Who can use P-Stack" });
  await menu.getByRole("button", { name: "Quill" }).click();
  await menu.getByRole("button", { name: "Quill" }).click();
  await page.keyboard.press("Escape");
  await expect(bots).toHaveText("No Bots");
  await expect(approve).toBeDisabled();
  await bots.click();
  await menu.getByRole("button", { name: "Quill" }).click();
  await page.keyboard.press("Escape");
  await expect(pack.getByRole("status")).toContainText("1 skill for 1 bot");
  await approve.click();
  await closed(page);
  await dialog.getByRole("button", { name: "Manage P-Stack" }).click();
  await expect(bots).toHaveText("Quill only");
  await expect(pack.locator("[data-pack-skill]:checked")).toHaveCount(1);
  await expect(pack.getByRole("checkbox", { name: "Sharpen" })).toBeChecked();
  await pack.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog", { name: "Remove P-Stack?" }).getByRole("button", { name: "Remove" }).click();
  await expect(open).toBeVisible();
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
      const searchWidth = process.platform === "win32" ? 1018 : 1016;
      const pillWidth = process.platform === "win32" ? 99 : 98;
      await expect.poll(() => dialog.evaluate((el) => {
        const boxes = el.querySelectorAll(".apps-tools label, .apps-group:first-child .app-tile, .apps-group:first-child .pill");
        return [el, ...boxes].map((item) => {
          const { x, y, width, height } = item.getBoundingClientRect();
          return [x, y, width, height].map(Math.round);
        });
      })).toEqual([
        [110, 71, 1352, 938], [159, 223, searchWidth, 48],
        ...[442, 541, 640, 739, 838].flatMap((y) => [
          [159, y, 60, 60], [762 - pillWidth, y + 12, pillWidth, 36],
          [810, y, 60, 60], [1413 - pillWidth, y + 12, pillWidth, 36],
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
  test(`Obsidian connects, keeps its choices and disconnects in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const dialog = await marketplace(page, theme);
    await dialog.getByRole("combobox").fill("oBsIdIaN");
    const row = dialog.locator(".setting-row");
    await expect(row).toHaveCount(1);
    await expect.poll(() => row.locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await row.getByRole("button", { name: "Connect Obsidian" }).click();
    const detail = page.getByRole("dialog", { name: "Obsidian", exact: true });
    await expect(detail.getByText("It does not link a vault")).toBeVisible();
    await expect(detail.getByRole("switch", { checked: true })).toHaveCount(8);

    await detail.getByRole("switch", { name: "knap" }).click();
    await expect(detail.getByRole("switch", { name: "knap" })).not.toBeChecked();
    const all = detail.getByRole("switch", { name: "Obsidian skills" });
    await all.click();
    await expect(detail.getByRole("switch", { checked: true })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: "Disconnect Obsidian" })).toBeVisible();
    await all.click();
    await expect(detail.getByRole("switch", { checked: true })).toHaveCount(7);
    await expect(detail.getByRole("switch", { name: "knap" })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await closed(page);
    await row.getByRole("button", { name: "Manage Obsidian" }).click();
    await expect(detail.getByRole("switch", { name: "knap" })).not.toBeChecked();

    await detail.getByRole("button", { name: "Disconnect Obsidian" }).click();
    await expect(detail.getByRole("switch")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(row.getByRole("button", { name: "Connect Obsidian" })).toBeVisible();
  });
}

test("Obsidian connects and changes with only the keyboard", async ({ page }) => {
  const dialog = await marketplace(page);
  await page.keyboard.type("obsidian");
  await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "Obsidian", exact: true });
  const reach = async (name: string, role: "button" | "switch") => {
    const target = detail.getByRole(role, { name });
    for (let i = 0; i < 20 && !(await target.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
  };
  await reach("Connect Obsidian", "button");
  await page.keyboard.press("Enter");
  await expect(detail.getByRole("switch", { checked: true })).toHaveCount(8);
  await reach("Obsidian skills", "switch");
  await page.keyboard.press("Space");
  await expect(detail.getByRole("switch", { checked: true })).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(detail.getByRole("switch", { checked: true })).toHaveCount(8);
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("combobox")).toBeFocused();
});

test("skills from providers are in Settings and work without an approval", async ({ page }) => {
  const dialog = await marketplace(page);
  await dialog.locator('[data-category="Skills"]').click();
  await expect(dialog.getByRole("button", { name: "New skill" })).toBeVisible();
  await expect(dialog.getByText(/Waiting for your approval|Release notes/)).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Reject|Review/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Skills" }).click();
  await expect(settings.getByRole("switch", { checked: true })).toHaveCount(3);
  await settings.getByRole("button", { name: /^Work/ }).click();
  await expect(settings.getByRole("switch", { name: "Release notes" })).toBeChecked();
  await settings.getByRole("button", { name: /^Who can use Work skills/ }).click();
  await page.getByRole("dialog", { name: "Who can use Work skills" }).getByRole("button", { name: "Quill" }).click();
  await page.keyboard.press("Escape");
  await settings.locator(".skills-back").click();
  await expect(settings.getByRole("button", { name: /^Work/ })).toContainText("Quill only");

  await page.keyboard.press("Enter");
  const heading = settings.getByRole("heading", { level: 2 });
  await expect(heading).toHaveText("Work");
  for (let left = await settings.locator(".skill-row").count(); left > 0; left--) {
    await settings.locator(".skill-row [data-skill]").first().focus();
    await page.keyboard.press("Enter");
    await settings.getByRole("button", { name: "Category: Work" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitemradio", { name: "Work" })).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitemradio", { name: "Personal" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(settings.locator(".skill-tiles, .skill-row")).toHaveCount(left > 1 ? left - 1 : 1);
    await expect(heading).toBeFocused();
  }
  await expect(heading).toHaveText("Skills");
});

test("review and edit a Dr. Eggbot proposal before creating the bot", async ({ page }) => {
  await page.goto("/?demo");
  await expect(page.locator("#composer-input")).toBeVisible();
  await page.evaluate(() => {
    const orbit = window.Orbit!;
    const id = orbit.current()!.id;
    orbit.data.bots = orbit.data.bots.map((bot) => bot.id === id ? { ...bot, templateId: "dr-eggbot", name: "Dr. Eggbot" } : bot);
    orbit.data.conversations = {
      [id]: [{ kind: "text", id: "proposal", from: "bot", md: "````orbit-bot\nNotes bot\nSummarizes notes.\nReport tasks and owners.\n```\nTask: owner\n```\nNever guess.\n````" }],
    };
  });
  await page.getByRole("button", { name: "Review bot: Notes bot" }).click();
  const form = page.getByRole("dialog", { name: "Review bot" });
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("Notes bot");
  await expect(form.getByLabel("Description")).toHaveValue("Summarizes notes.");
  await expect(form.getByLabel("Instructions")).toHaveValue("Report tasks and owners.\n```\nTask: owner\n```\nNever guess.");
  await form.getByLabel("Instructions").fill("List open tasks. Never assign an owner.");
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await expect(form).not.toBeVisible();
  const created = await page.evaluate(() => window.Orbit!.current());
  expect(created?.name).toBe("Notes bot");
  expect(created?.instructions).toBe("List open tasks. Never assign an owner.");
  expect(created?.templateId).toBeUndefined();
});

test("app suggestions wrap, stay visible, and preview Google permissions without signing in", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 570 });
  const dialog = await marketplace(page);
  const search = dialog.getByRole("combobox", { name: "Search apps" });
  await search.fill("app");
  const options = dialog.getByRole("option");
  await expect(options).toHaveCount(8);
  await expect(dialog.getByRole("option", { name: "Obsidian" })).toBeVisible();
  await search.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await expect(options.last()).toBeInViewport({ ratio: 0.95 });
  await expect(search).toBeFocused();
  await search.press("ArrowDown");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await search.fill("Google Drive");
  await search.press("Enter");
  await expect(dialog.getByRole("listbox")).toHaveCount(0);
  const drive = page.getByRole("dialog", { name: "Google Drive" });
  await expect(drive.getByText(/other metadata across Drive/)).toBeVisible();
  await expect(drive.getByRole("button", { name: "Connect Google Drive" })).toBeEnabled();
  await expect(page.locator("dialog[open]")).toHaveCount(2);
  await drive.getByRole("button", { name: "Connect Google Drive" }).click();
  await expect(page.getByRole("dialog", { name: /Share Google data/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drive.getByRole("button", { name: "Connect Google Drive" })).toBeEnabled();
});

test("Obsidian suggestions open its page before anything is connected", async ({ page }) => {
  const dialog = await marketplace(page);
  const search = dialog.getByRole("combobox", { name: "Search apps" });
  await search.fill("ob");
  await search.press("s");
  await dialog.getByRole("option", { name: "Obsidian" }).click();
  const detail = page.getByRole("dialog", { name: "Obsidian", exact: true });
  await expect(detail.getByText("obsidian-markdown", { exact: true })).toBeVisible();
  await expect(detail.getByRole("switch")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("obs");
  await expect(dialog.getByRole("button", { name: "Connect Obsidian" })).toBeVisible();
  await closed(page);
  await search.press("ArrowDown");
  await search.press("Enter");
  await detail.getByRole("button", { name: "Connect Obsidian" }).click();
  await expect(detail.getByRole("switch", { name: "obsidian-markdown" })).toBeChecked();
});

test("app suggestions obey category, dismiss on Tab and open a matching pack by skill", async ({ page }) => {
  const dialog = await marketplace(page);
  const search = dialog.getByRole("combobox", { name: "Search apps" });
  await dialog.locator('[data-category="Communication"]').click();
  await search.fill("obs");
  await expect(dialog.getByRole("listbox")).toHaveCount(0);
  await dialog.locator('[data-category="All"]').click();
  await search.fill("sharpen");
  await expect(dialog.getByRole("option", { name: /P-Stack/ })).toBeVisible();
  await search.press("Tab");
  await expect(dialog.getByRole("listbox")).toHaveCount(0);
  await search.click();
  await search.press("Enter");
  await expect(page.getByRole("dialog", { name: "P-Stack" })).toBeVisible();
});

test("every app opens its own detail page from the catalog and search", async ({ page }) => {
  const dialog = await marketplace(page);
  const search = dialog.getByRole("combobox", { name: "Search apps" });
  const names = [
    "GitHub", "Google Workspace", "Tailscale", "Vercel", "Your own server", "Obsidian", "Slack", "Gmail",
    "Google Calendar", "Google Sheets", "Google Sites", "Google Docs", "Google Drive", "Google Slides",
    "Google Tasks", "Google Contacts",
  ];
  for (const name of names) {
    const detail = page.getByRole("dialog", { name, exact: true });
    await dialog.getByRole("button", { name: `View ${name} details`, exact: true }).click();
    await expect(detail.locator(".app-detail > .setting-row b")).toHaveText(name);
    await expect(detail.locator(".app-detail section").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await closed(page);
    await search.fill(name);
    await search.press("Enter");
    await expect(detail.locator(".app-detail > .setting-row b")).toHaveText(name);
    await expect(page.locator("dialog[open]")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(search).toHaveValue(name);
    await search.clear();
  }
  await expect(dialog.getByRole("button", { name: "0 connected" })).toBeVisible();
});

test("GitHub shows capabilities before setup and reflects a new connection", async ({ page }) => {
  const dialog = await marketplace(page);
  await dialog.getByRole("combobox").fill("app");
  await dialog.getByRole("option", { name: /GitHub/ }).click();
  const detail = page.locator(".dialog-app-detail[open]");
  await expect(detail.getByText("Pull requests", { exact: true })).toBeVisible();
  await expect(page.locator(".connector-page")).toHaveCount(0);
  await detail.getByRole("button", { name: "Connect" }).click();
  await expect(page.locator(".connector-page")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detail.getByRole("button", { name: "Manage" })).toBeVisible();
});

test("Google tabs switch in place and keep the original search and account controls", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 570 });
  const catalog = await marketplace(page);
  const search = catalog.getByRole("combobox");
  await search.fill("Google Drive");
  await search.press("Enter");
  const detail = page.locator(".dialog-app-detail[open]");
  const tabs = detail.getByRole("tablist", { name: "Google apps" });
  const selected = tabs.getByRole("tab", { selected: true });
  await expect(selected).toHaveText("Drive");
  await expect(tabs.getByRole("tab")).toHaveCount(10);
  for (const name of ["Workspace", "Gmail", "Calendar", "Drive", "Docs", "Sheets", "Slides", "Sites", "Tasks", "Contacts"]) {
    await tabs.getByRole("tab", { name, exact: true }).click();
    const label = name === "Gmail" ? name : `Google ${name}`;
    await expect(detail).toHaveAccessibleName(label);
    await expect(detail.getByRole("tabpanel", { name }).locator(".app-detail > .setting-row b")).toHaveText(label);
    await expect(page.locator("dialog[open]")).toHaveCount(2);
  }
  await selected.press("ArrowRight");
  await expect(selected).toHaveText("Workspace");
  await expect(selected).toBeFocused();
  await selected.press("ArrowLeft");
  await expect(selected).toHaveText("Contacts");
  await selected.press("Home");
  await selected.press("ArrowRight");
  await detail.getByRole("button", { name: "Connect Gmail" }).click();
  await expect(page.getByRole("dialog", { name: /Share Google data/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(selected).toHaveText("Gmail");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("Google Drive");
});
