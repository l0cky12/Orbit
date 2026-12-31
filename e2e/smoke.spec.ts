import { expect, test } from "@playwright/test";
import { openApp, openOnboarding, SAMPLE_BOT, sendChat, waitForBotReply } from "./helpers";

test.describe("Skydocked smoke", () => {
  test("loads the sample conversation and composer", async ({ page }) => {
    await openApp(page);
    await expect(page).toHaveTitle("Skydocked");
    await expect(page.locator("#identity")).toContainText(SAMPLE_BOT);
    await expect(page.locator("#composer-input")).toHaveAttribute("placeholder", `Message ${SAMPLE_BOT}`);
    await expect(page.locator(".msg-note")).toHaveText("Simulated conversation. No model is connected.");
    await expect(page.locator("#sidebar [data-bot]")).toHaveCount(8);
    await expect(page.locator('[data-action="model-picker"]')).toBeVisible();
  });

  test("walks through onboarding and reaches the chat", async ({ page }) => {
    await openOnboarding(page);
    const wizard = page.getByRole("dialog", { name: "Set up Skydocked" });
    await expect(wizard.getByRole("heading", { name: "Welcome to Skydocked" })).toBeVisible();
    await expect(wizard.getByRole("button", { name: "Try the offline demo" })).toBeVisible();
    await wizard.getByRole("textbox", { name: "Your name" }).fill("Sam");
    await wizard.getByRole("button", { name: "Continue" }).click();
    await expect(wizard.getByRole("heading", { name: "Sam" })).toBeVisible();
    await expect(wizard.locator(".onboarding-status")).toContainText("This preview simulates the answers. No model is connected.");
    await wizard.getByRole("button", { name: "Set up later" }).click();
    await expect(wizard).toHaveCount(0);
    await expect(page.locator("#composer-input")).toBeVisible();
    await expect(page.locator("#composer-input")).toBeFocused();
  });

  test("sends a chat message and renders the mock reply", async ({ page }) => {
    await openApp(page);
    const message = "Hello from Playwright";
    await sendChat(page, message);
    await expect(page.locator(".msg.from-user .bubble", { hasText: message })).toBeVisible();
    await expect(page.locator("#status .status-label")).toHaveText("Thinking");
    await waitForBotReply(page, message);
    const reply = page.locator(".msg.from-bot .bubble").last();
    await expect(reply).toBeVisible();
    await expect(reply).not.toHaveText("");
    await expect(page.locator("#composer-input")).toHaveValue("");
  });

  test("sends a chat message with the Send button", async ({ page }) => {
    await openApp(page);
    const message = "Hello from Playwright";
    const input = page.locator("#composer-input");
    await input.fill(message);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await waitForBotReply(page, message);
    await expect(input).toHaveValue("");
  });

  test("switches models from the chat bar picker", async ({ page }) => {
    await openApp(page);
    const trigger = page.locator('[data-action="model-picker"]');
    await expect(trigger).toHaveAttribute("aria-label", /^Model: /);
    await expect(trigger).not.toHaveAttribute("aria-label", /Sonnet/);
    await trigger.click();
    const picker = page.getByRole("dialog", { name: "Choose a model" });
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("textbox", { name: "Search models" })).toBeVisible();
    await picker.locator('.picker-model[data-model="claude-cli:claude-sonnet-5-6"]').click();
    await expect(trigger).toContainText("Sonnet");
    await expect(trigger).toHaveAttribute("aria-label", /Model: Sonnet/);
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(trigger).toContainText("Sonnet");
  });

  test("opens Settings and shows provider controls", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("heading", { name: "General" })).toBeVisible();
    await expect(settings.locator('[data-pick="theme"]')).toBeVisible();
    await settings.locator('.settings-nav [data-page="providers"]').click();
    await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
    await expect(settings.getByRole("heading", { name: "Subscriptions" })).toBeVisible();
    await expect(settings.getByText("4 accounts", { exact: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: "Codex 0 accounts" })).toBeVisible();
    await expect(settings.getByRole("button", { name: "Claude Code 1 account" })).toBeVisible();
    await expect(settings.getByRole("heading", { name: "API keys" })).toBeVisible();
    await settings.getByRole("button", { name: "Anthropic 1 account" }).click();
    await expect(settings.locator(".account-summary")).toHaveCount(0);
    await expect(settings.getByRole("button", { name: "All providers" })).toBeFocused();
    await settings.getByRole("button", { name: "Saved key", expanded: false }).click();
    await expect(settings.locator("#setup-anthropic")).toBeVisible();
    await expect(settings.getByRole("button", { name: "Check again" })).toBeVisible();
    await settings.getByRole("button", { name: "Add account" }).click();
    await settings.getByLabel("Account name").fill("Work");
    await settings.getByLabel("Anthropic API key").fill("sample-key-for-preview");
    await settings.getByRole("button", { name: "Save key" }).click();
    await expect(settings.getByText("Key saved", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Set Work as default" }).click();
    await expect(settings.getByRole("button", { name: "Work", expanded: false })).toBeFocused();
    await expect(settings.getByRole("button", { name: "Set Saved key as default" })).toBeVisible();
    await settings.getByRole("button", { name: "All providers" }).click();
    await expect(settings.getByText("5 accounts", { exact: true })).toBeVisible();
    await expect(settings.getByText("Work", { exact: true })).toHaveCount(0);
    const anthropic = settings.getByRole("button", { name: "Anthropic 2 accounts", exact: true });
    await expect(anthropic).toBeFocused();
    await anthropic.press("Enter");
    await expect(settings.getByRole("button", { name: "Work", expanded: false })).toBeVisible();
    await expect(settings.getByRole("button", { name: "Set Saved key as default" })).toBeVisible();
    await settings.getByRole("button", { name: "All providers" }).click();
    const list = settings.locator(".settings-page");
    const position = await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    expect(position).toBeGreaterThan(0);
    await settings.getByRole("button", { name: "Ollama Running" }).click();
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
    await settings.getByRole("button", { name: "All providers" }).click();
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(position);
  });
});
