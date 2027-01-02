import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  contrastRatio,
  focusedDescriptor,
  openApp,
  openOnboarding,
  openSettingsPage,
  parseRgb,
  sendChat,
  tabUntil,
} from "./helpers";

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa"];

async function runAxe(page: Parameters<typeof openApp>[0], name: string) {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  await test.info().attach(`axe-${name}.json`, {
    body: JSON.stringify(
      results.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.map((node) => ({ target: node.target, summary: node.failureSummary })),
      })),
      null,
      2,
    ),
    contentType: "application/json",
  });
  return results.violations;
}

test.describe("Skydocked accessibility", () => {
  test("tabs through the main chrome with visible focus rings, except in the message field", async ({ page }) => {
    await openApp(page);
    await page.locator("body").click({ position: { x: 4, y: 4 } });

    await tabUntil(page, async () => (await focusedDescriptor(page)).action === "open-palette");
    const search = await focusedDescriptor(page);
    expect(search.outlineStyle).toBe("solid");
    expect(search.outlineWidth).toBe("2px");

    await tabUntil(page, async () => (await page.evaluate(() => document.activeElement?.id === "composer-input")));
    const composer = await focusedDescriptor(page);
    expect(composer.id).toBe("composer-input");
    expect(composer.outlineStyle).toBe("none");
    // The field shows focus with a grey border, which is not a ring.
    for (const theme of ["dark", "light"]) {
      await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
      const border = () => page.locator("#composer").evaluate((el) => getComputedStyle(el).borderTopColor);
      const focused = await border();
      await page.locator("#composer-input").evaluate((el) => el.blur());
      expect(focused, theme).not.toBe(await border());
      await page.locator("#composer-input").focus();
    }
  });

  test("keeps Settings in a modal tab cycle and closes it with Escape", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    await expect(settings.locator('[data-page="general"]')).toBeFocused();

    for (let step = 0; step < 12; step++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => Boolean(document.activeElement?.closest("dialog[open]")));
      expect(inside).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(page.locator("#composer-input")).toBeVisible();
  });

  test("closes the model picker and onboarding wizard with Escape", async ({ page }) => {
    await openApp(page);
    const trigger = page.locator('[data-action="model-picker"]');
    await trigger.click();
    const picker = page.getByRole("dialog", { name: "Choose a model" });
    await expect(picker).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await openOnboarding(page);
    const wizard = page.getByRole("dialog", { name: "Set up Skydocked" });
    await expect(wizard.getByRole("textbox", { name: "Your name" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(wizard).toHaveCount(0);
  });

  test("records axe findings for the main views without blocking the suite", async ({ page }) => {
    await openApp(page);
    const main = await runAxe(page, "main");
    expect(main.every((violation) => violation.id === "color-contrast" || violation.impact !== "critical")).toBe(true);

    await openOnboarding(page);
    const onboarding = await runAxe(page, "onboarding");
    expect(onboarding.filter((violation) => violation.impact === "critical")).toEqual([]);

    await openApp(page);
    await page.locator('[data-action="model-picker"]').click();
    await expect(page.getByRole("dialog", { name: "Choose a model" })).toBeVisible();
    const picker = await runAxe(page, "model-picker");
    expect(picker.every((violation) => violation.id === "color-contrast" || violation.impact !== "critical")).toBe(true);

    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+,");
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    await page.locator('.settings-nav [data-page="providers"]').click();
    await expect(page.getByRole("searchbox", { name: "Search providers" })).toBeVisible();
    const providers = await runAxe(page, "settings-providers");
    expect(providers.filter((violation) => violation.impact === "critical")).toEqual([]);
    await page.getByRole("button", { name: /^Anthropic/ }).click();
    await page.getByRole("button", { name: "Add API key" }).click();
    const accounts = await runAxe(page, "settings-provider-add-account");
    expect(accounts.filter((violation) => violation.impact === "critical")).toEqual([]);

    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+M");
    await expect(page.getByRole("dialog", { name: "Apps" })).toBeVisible();
    await page.getByRole("dialog", { name: "Apps", exact: true }).getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Skills", exact: true }).click();
    await expect(page.locator('.skills [data-skill="weekly-report"]')).toBeVisible();
    const skills = await runAxe(page, "connect-apps-skills");
    expect(skills.filter((violation) => violation.impact === "critical")).toEqual([]);

    await page.getByRole("button", { name: "Connect P-Stack" }).click();
    await expect(page.getByRole("region", { name: "P-Stack" }).getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    const pack = await runAxe(page, "skill-pack");
    expect(pack.filter((violation) => violation.impact === "critical")).toEqual([]);
    await page.keyboard.press("Escape");

    await page.keyboard.press("Escape");
    await page.locator('[data-action="composer-menu"]').click();
    await page.getByRole("menuitem", { name: "Use a skill" }).click();
    await expect(page.getByRole("option", { name: /Weekly report/ })).toBeVisible();
    const skillPicker = await runAxe(page, "skill-picker");
    expect(skillPicker.filter((violation) => violation.impact === "critical")).toEqual([]);
  });

  for (const theme of ["dark", "light"]) {
    test(`finds no axe violations on the skill pages in ${theme} mode`, async ({ page }) => {
      const scan = async (name: string) => expect(await runAxe(page, `${name}-${theme}`)).toEqual([]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/?demo&theme=${theme}`);
      await expect(page.locator("#composer-input")).toBeVisible();
      await page.keyboard.press("Control+,");
      await page.locator('.settings-nav [data-page="skills"]').click();
      const work = page.getByRole("switch", { name: "Work skills" });
      await expect(work).toBeChecked();
      await scan("skills");
      await work.click();
      await expect(work).not.toBeChecked();
      await scan("skills-off");
      await page.locator('.skill-open[data-category="work"]').click();
      await page.locator(".skill-row [data-skill]").first().click();
      await expect(page.getByRole("button", { name: /^Category/ })).toBeVisible();
      await scan("category-off");
      await work.click();
      await expect(work).toBeChecked();
      await page.locator(".skill-row [data-skill]").first().hover();
      await scan("category");
      await page.keyboard.press("Escape");

      await page.keyboard.press("Control+Shift+m");
      await page.getByRole("button", { name: "Connect Obsidian" }).click();
      const obsidian = page.getByRole("switch", { name: "Obsidian skills" });
      await expect(obsidian).toBeChecked();
      await scan("obsidian");
      await obsidian.click();
      await expect(obsidian).not.toBeChecked();
      await scan("obsidian-off");
    });
  }

  for (const theme of ["dark", "light"]) {
    test(`finds no axe violations on meetings in ${theme} mode`, async ({ page }) => {
      const scan = async (name: string, inside: string) => {
        const { violations } = await new AxeBuilder({ page }).include(inside).withTags(AXE_TAGS).analyze();
        expect(violations.map(({ id, nodes }) => [id, nodes.map(({ target }) => target)]), `${name} ${theme}`).toEqual([]);
      };
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openApp(page, `/?demo&bot=juno&theme=${theme}`);
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await scan("cards", "#messages");
      await page.getByRole("button", { name: /Tidepool 2\.0 launch plan/ }).click();
      await page.locator("#meeting-panel").getByText("Transcript", { exact: true }).click();
      await scan("report", "#meeting-panel");
      await page.setViewportSize({ width: 390, height: 780 });
      await scan("narrow report", "#meeting-panel");
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.keyboard.press("Escape");
      await sendChat(page, "join the meeting https://meet.google.com/abc-defg-hij");
      await expect(page.getByRole("region", { name: "Recording" })).toBeVisible();
      await scan("recording", ".recording");
      await openSettingsPage(page, "meetings");
      await expect(page.getByRole("button", { name: "Open Harbor map review" })).toBeVisible();
      await scan("settings", ".meetings-page");
    });
  }

  test("meets WCAG AA contrast for primary chrome text", async ({ page }) => {
    await openApp(page);
    const samples = await page.evaluate(() => {
      const read = (selector: string) => {
        const el = document.querySelector(selector);
        if (!(el instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
        const style = getComputedStyle(el);
        let background = style.backgroundColor;
        let parent: HTMLElement | null = el;
        while (parent && (background === "rgba(0, 0, 0, 0)" || background === "transparent")) {
          parent = parent.parentElement;
          background = parent ? getComputedStyle(parent).backgroundColor : "rgb(18, 18, 18)";
        }
        return { color: style.color, background, fontSize: style.fontSize };
      };
      return {
        body: read("body"),
        identity: read(".identity-name"),
        share: read(".share"),
        botBubble: read(".msg.from-bot .bubble"),
      };
    });

    for (const [name, sample] of Object.entries(samples)) {
      const foreground = parseRgb(sample.color);
      const background = parseRgb(sample.background);
      expect(foreground, `${name} foreground`).not.toBeNull();
      expect(background, `${name} background`).not.toBeNull();
      const ratio = contrastRatio(foreground!, background!);
      expect(ratio, `${name} contrast ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
