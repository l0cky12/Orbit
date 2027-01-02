import { expect, type Page } from "@playwright/test";

export const SAMPLE_BOT = "Marlow";

export async function openApp(page: Page, path = "/?demo") {
  await page.goto(path);
  await expect(page.locator("#composer-input")).toBeVisible();
  await expect(page.locator("#sidebar")).toBeVisible();
}

/** Opens the page or the closed group of this name in the details pane. */
export async function expandDetails(page: Page, group: "Routines" | "Library" | "Skills" | "Browser" | "More details") {
  const back = page.locator("#details-back");
  if (await back.isVisible()) await back.click();
  if (group === "More details") await page.locator("#details summary").filter({ hasText: group }).click();
  else await page.locator(`#tab-panel [data-tab="${group.toLowerCase()}"]`).click();
}

export async function openOnboarding(page: Page) {
  await page.goto("/?onboarding");
  await expect(page.getByRole("dialog", { name: "Set up Skydocked" })).toBeVisible();
}

export async function openSettingsPage(page: Page, name: string) {
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  const tab = settings.locator(`.settings-nav [data-page="${name}"]`);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-current", "page");
  return settings;
}

export async function sendChat(page: Page, text: string) {
  const input = page.locator("#composer-input");
  await input.fill(text);
  await input.press("Enter");
}

export async function waitForBotReply(page: Page, userText: string) {
  const userMessage = page.locator(".msg.from-user", { hasText: userText });
  await expect(userMessage).toBeVisible();
  await expect(page.locator("#status .status-label")).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate((text) => {
        const user = [...document.querySelectorAll(".msg.from-user")].find((node) => node.textContent?.includes(text));
        if (!user) return "";
        let next = user.nextElementSibling;
        while (next) {
          if (next.classList.contains("from-bot")) {
            const bubble = next.querySelector(".bubble");
            const said = bubble?.textContent?.trim() ?? "";
            if (said) return said;
          }
          next = next.nextElementSibling;
        }
        return "";
      }, userText),
    )
    .not.toBe("");
}

export async function tabUntil(page: Page, predicate: () => Promise<boolean>, limit = 80) {
  for (let step = 0; step < limit; step++) {
    if (await predicate()) return step;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Did not reach the expected control within ${limit} Tab presses`);
}

export async function focusedDescriptor(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement)) return { tag: "", identity: "", focusVisible: false, label: "", outline: "" };
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      // Loading status rows can move a control within the document during a Tab sequence.
      identity: el.dataset.focusTestId ??= crypto.randomUUID(),
      focusVisible: el.matches(":focus-visible"),
      id: el.id,
      action: el.getAttribute("data-action"),
      label: el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 80) || "",
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
    };
  });
}

export function parseRgb(value: string): [number, number, number] | null {
  const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function contrastRatio(foreground: [number, number, number], background: [number, number, number]) {
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ([r, g, b]: [number, number, number]) =>
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const first = luminance(foreground);
  const second = luminance(background);
  const [hi, lo] = first > second ? [first, second] : [second, first];
  return (hi + 0.05) / (lo + 0.05);
}

export const CLAUDE = "Claude (Anthropic)";
