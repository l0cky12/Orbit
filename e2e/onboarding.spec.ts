import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { firstRunShell } from "./fixtures/first-run-shell.mjs";
import { tabUntil } from "./helpers";

/** Every provider, sign-in, install and sandbox here is simulated by `firstRunShell`. */
type State = Parameters<typeof firstRunShell>[0];

const wizardOf = (page: Page) => page.getByRole("dialog", { name: "Set up Skydocked" });
const statusOf = (page: Page) => wizardOf(page).locator(".onboarding-status");
const rowOf = (page: Page, provider: string) => wizardOf(page).locator(`[data-provider="${provider}"]`);
const composerOf = (page: Page) => page.locator("#composer-input");
const nextOf = (page: Page) => wizardOf(page).getByRole("button", { name: "Continue", exact: true });
const nameOf = (page: Page) => wizardOf(page).getByRole("textbox", { name: "Your name" });
const botNameOf = (page: Page) => wizardOf(page).getByRole("textbox", { name: "Name your Bot" });
const doneOf = (page: Page) => wizardOf(page).locator('[data-action="onboarding-done"]');

async function launch(page: Page, state: State = {}, path = "/") {
  await page.addInitScript(firstRunShell, state);
  await page.goto(path);
}
/** The first page asks about the user and their Bot. */
async function openAbout(page: Page, state: State = {}, path = "/") {
  await launch(page, state, path);
  await expect(nextOf(page)).toBeVisible();
}
/** Goes past the first page without an answer, to the AI accounts. */
async function firstLaunch(page: Page, state: State = {}, path = "/") {
  await openAbout(page, state, path);
  await nextOf(page).click();
  await expect(statusOf(page)).toBeVisible();
}
const change = (page: Page, state: State) => page.evaluate((next) => (globalThis as any).firstRun.set(next), state);
const sent = (page: Page) => page.evaluate<{ text: string; selection?: { provider: string } }[]>(() => (globalThis as any).firstRun.sent);
const said = (page: Page) => page.evaluate<string[]>(() => (globalThis as any).firstRun.said);
const opened = (page: Page) => page.evaluate<string[]>(() => (globalThis as any).firstRun.opened);
const memories = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("fixture:memories") ?? "[]").map(({ subject, text }: any) => [subject, text]));

async function saveOpenAiKey(page: Page) {
  const wizard = wizardOf(page);
  await wizard.getByText("Use an API key instead").click();
  await wizard.getByRole("button", { name: "OpenAI", exact: true }).click();
  await wizard.locator('input[name="key"]').fill("fake-key-for-tests-only");
  await wizard.locator('input[name="key"]').press("Enter");
}
async function rename(page: Page, name: string) {
  const field = page.getByRole("textbox", { name: "Bot name" });
  await field.fill(name);
  await field.press("Enter");
  await expect(page.locator("#identity")).toContainText(name);
}
async function send(page: Page, text: string) {
  await composerOf(page).fill(text);
  await composerOf(page).press("Enter");
}
/** A part that is still fading in has too little contrast for a moment. The Bot itself never stops moving. */
const still = (page: Page) => page.waitForFunction(() => document.getAnimations().every(({ effect, playState }) => playState !== "running" || effect?.getComputedTiming().iterations === Infinity));
async function violationsOf(page: Page, selector: string) {
  const { violations } = await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.join(" ")).join(", ")}`);
}

const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

test.describe("First run on Windows", () => {
  test.use({ userAgent: WINDOWS });

  test("the command check names the Windows sandbox and never asks for a Linux package", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in", sandbox: "other", platform: "win32" });
    await wizardOf(page).getByText("Bots can't run commands yet").click();
    await expect(wizardOf(page).locator('[data-check="commands"]')).toContainText("Install Skydocked again to repair it.");
    await expect(wizardOf(page)).not.toContainText("bubblewrap");
    await expect(statusOf(page)).toContainText("Ready to chat");
  });
});

test.describe("First run", () => {
  test.use({ userAgent: LINUX });

  test("a signed-in program is ready at once, and the first message gets an answer", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in" });
    await expect(statusOf(page)).toContainText("Ready to chat");
    await expect(rowOf(page, "claude-cli")).toContainText("In use");
    await doneOf(page).click();
    await expect(wizardOf(page)).toHaveCount(0);
    await expect(composerOf(page)).toBeFocused();
    await page.getByRole("button", { name: "Plan my day" }).click();
    await expect(composerOf(page)).toHaveValue(/^Help me plan my day/);
    await expect(composerOf(page)).toBeFocused();
    expect(await sent(page)).toEqual([]);
    await composerOf(page).press("Enter");
    await expect(page.locator(".msg.from-bot", { hasText: "Here is a first plan." })).toBeVisible();
    expect((await sent(page))[0]?.selection?.provider).toBe("claude-cli");
    expect(await memories(page)).toEqual([]);
    await expect(page.locator(".starters")).toHaveCount(0);
  });

  test("the first page makes the Bot the user's own, and the chat goes on from there", async ({ page }) => {
    await openAbout(page, { claude: "signed-in" });
    const heading = wizardOf(page).getByRole("heading", { level: 2 });
    await page.keyboard.type("Sam");
    await expect(heading).toHaveText("Nice to meet you, Sam");
    await botNameOf(page).fill("Scout");
    await expect(wizardOf(page)).toContainText("I'm Scout.");
    await wizardOf(page).getByRole("radio", { name: "teal" }).click();
    await wizardOf(page).locator('[data-shape="clover"][role="radio"]').click();
    await expect(wizardOf(page).locator(".onboarding-host .avatar")).toHaveAttribute("data-shape", "clover");
    await wizardOf(page).getByRole("button", { name: "Writing" }).click();
    await wizardOf(page).getByRole("button", { name: "Coding" }).click();
    expect(await memories(page), "nothing is saved before setup closes").toEqual([]);
    await nextOf(page).click();
    await expect(heading).toHaveText("You're all set, Sam");
    await expect(statusOf(page)).toContainText("Scout answers with this model.");
    await doneOf(page).click();
    await expect(page.locator(".msg.from-bot")).toHaveText(/Nice to meet you, Sam\. I'm Scout\. What can I help you with\?/);
    await expect(page.locator("#identity")).toContainText("Scout");
    await expect(page.locator("#identity .avatar")).toHaveAttribute("data-shape", "clover");
    await expect(page.locator("#interview-bar")).toHaveCount(0);
    await expect(page.locator(".starters button")).toHaveText(["Write an email", "Work on some code", "What can you do?"]);
    expect(await memories(page)).toEqual([["Name", "Sam"]]);
    expect(await opened(page)).toEqual(["Scout"]);
    expect(await sent(page)).toEqual([]);
    await page.reload();
    await expect(page.locator("#identity")).toContainText("Scout");
    await expect(page.locator(".starters button").first()).toHaveText("Write an email");
    await expect(wizardOf(page)).toHaveCount(0);
    expect(await memories(page)).toEqual([["Name", "Sam"]]);
  });

  test("answers that nobody gave are not asked for again", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in" });
    await expect(wizardOf(page).getByRole("heading", { level: 2 })).toHaveText("You're all set");
    await doneOf(page).click();
    await expect(page.locator(".msg.from-bot")).toContainText("Hi. I'm your Chief of Staff.");
    await expect(page.locator("#interview-bar")).toHaveCount(0);
    expect(await memories(page)).toEqual([]);
    expect(await opened(page)).toEqual([]);
  });

  test("a double-click on Continue does not also close setup", async ({ page }) => {
    await openAbout(page, { claude: "signed-out" });
    await nextOf(page).dblclick();
    await expect(statusOf(page)).toContainText("One step left");
    await page.waitForTimeout(300);
    await expect(doneOf(page)).toBeVisible();
    await doneOf(page).click();
    await expect(wizardOf(page)).toHaveCount(0);
  });

  test("Back and a restart keep what the user wrote", async ({ page }) => {
    await openAbout(page, { claude: "signed-out" });
    await nameOf(page).fill("Sam");
    await botNameOf(page).fill("Scout");
    await page.reload();
    await expect(nameOf(page)).toHaveValue("Sam");
    await nextOf(page).click();
    await wizardOf(page).getByRole("button", { name: "Back" }).click();
    await expect(nameOf(page)).toBeFocused();
    await expect(botNameOf(page)).toHaveValue("Scout");
    await nextOf(page).click();
    await page.reload();
    await expect(wizardOf(page).getByRole("heading", { name: "Almost there, Sam" })).toBeVisible();
    await expect(statusOf(page)).toContainText("One step left");
    expect(await memories(page)).toEqual([]);
  });

  test("names given before the background service runs are saved once it does", async ({ page }) => {
    await openAbout(page, { claude: "signed-in", agentd: { state: "connecting" } });
    await nameOf(page).fill("Sam");
    await botNameOf(page).fill("Scout");
    await nextOf(page).click();
    await expect(wizardOf(page).locator(".onboarding-host .avatar")).toHaveAttribute("data-state", "thinking");
    await doneOf(page).click();
    await expect(page.locator("#identity")).toContainText("Scout");
    await page.reload();
    await expect(page.locator("#identity")).toContainText("Scout");
    expect(await memories(page)).toEqual([]);
    await change(page, { agentd: { state: "connected", url: "http://127.0.0.1" } });
    await expect.poll(() => memories(page)).toEqual([["Name", "Sam"]]);
    await expect.poll(() => opened(page)).toEqual(["Scout"]);
    await page.reload();
    await expect(composerOf(page)).toBeVisible();
    await page.waitForTimeout(300);
    expect(await memories(page)).toEqual([["Name", "Sam"]]);
  });

  test("a Bot name that agentd refuses is taken back, and the user is told", async ({ page }) => {
    await openAbout(page, { claude: "signed-in", refusesName: true });
    await botNameOf(page).fill("Scout");
    await nextOf(page).click();
    await doneOf(page).click();
    await expect(page.locator(".toast")).toContainText("agentd does not accept this name.");
    await expect(page.locator("#identity")).toContainText("Chief of Staff");
    await expect(page.locator(".msg.from-bot")).toContainText("I'm your Chief of Staff.");
  });

  test("a crash while setup closes loses no answer", async ({ page }) => {
    await openAbout(page, { claude: "signed-in", agentd: { state: "connecting" } });
    await nameOf(page).fill("Sam");
    await botNameOf(page).fill("Scout");
    await nextOf(page).click();
    await change(page, { losesDocument: "introduction" });
    await doneOf(page).click();
    await expect(wizardOf(page)).toHaveCount(0);
    await change(page, { losesDocument: null });
    await page.reload();
    await expect(page.locator("#identity")).toContainText("Scout");
    await change(page, { agentd: { state: "connected", url: "http://127.0.0.1" } });
    await expect.poll(() => memories(page)).toEqual([["Name", "Sam"]]);
    await expect.poll(() => opened(page)).toEqual(["Scout"]);
  });

  test("a disk that refuses the Bot's new name gets it again at the next launch", async ({ page }) => {
    await openAbout(page, { claude: "signed-in" });
    await nameOf(page).fill("Sam");
    await botNameOf(page).fill("Scout");
    await wizardOf(page).getByRole("radio", { name: "teal" }).click();
    await nextOf(page).click();
    await change(page, { refusesDocument: "skydocked" });
    await doneOf(page).click();
    await expect(wizardOf(page)).toHaveCount(0);
    await page.waitForTimeout(300);
    await change(page, { refusesDocument: null });
    await page.reload();
    await expect(page.locator("#identity")).toContainText("Scout");
    await expect.poll(() => memories(page)).toEqual([["Name", "Sam"]]);
    await expect.poll(() => opened(page)).toEqual(["Scout"]);
  });

  test("setup that is finished after a crash does not undo a newer name", async ({ page }) => {
    await openAbout(page, { claude: "signed-in" });
    await nameOf(page).fill("Sam");
    await botNameOf(page).fill("Scout");
    await change(page, { losesDocument: "introduction" });
    await page.keyboard.press("Escape");
    await rename(page, "Juniper");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("shell:skydocked"))).toContain("Juniper");
    await change(page, { losesDocument: null });
    await page.reload();
    await expect.poll(() => memories(page)).toContainEqual(["Name", "Sam"]);
    await expect(page.locator("#identity")).toContainText("Juniper");
  });

  test("a corrected greeting keeps the user's own words", async ({ page }) => {
    await openAbout(page, { claude: "signed-in", refusesName: true });
    await nameOf(page).fill("I'm Scout");
    await botNameOf(page).fill("Scout");
    await page.keyboard.press("Escape");
    await expect(page.locator(".msg.from-bot")).toContainText("Nice to meet you, I'm Scout. I'm your Chief of Staff.");
  });

  test("a name that the user gives the Bot after setup wins over the one from setup", async ({ page }) => {
    await openAbout(page, { claude: "signed-in", agentd: { state: "connecting" } });
    await botNameOf(page).fill("Scout");
    await page.keyboard.press("Escape");
    await rename(page, "Chief of Staff");
    await change(page, { agentd: { state: "connected", url: "http://127.0.0.1" } });
    await page.waitForTimeout(400);
    await expect(page.locator("#identity")).toContainText("Chief of Staff");
    expect(await opened(page)).toEqual([]);
  });

  test("a late refusal of the name from setup leaves a newer name alone", async ({ page }) => {
    await openAbout(page, { claude: "signed-in", refusesName: true, holdsName: true });
    await botNameOf(page).fill("Scout");
    await page.keyboard.press("Escape");
    await rename(page, "Juniper");
    await change(page, { holdsName: false });
    await expect(page.locator(".toast")).toContainText("agentd does not accept this name.");
    await expect(page.locator("#identity")).toContainText("Juniper");
  });

  test("the Bot shows what setup is doing, and with reduced motion nothing stays hidden", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await firstLaunch(page, { claude: "signed-out", login: "waits" });
    const face = wizardOf(page).locator(".onboarding-host .avatar");
    await expect(face).toHaveAttribute("data-state", "idle");
    await wizardOf(page).getByRole("button", { name: "Sign in: Claude Code" }).click();
    await expect(face).toHaveAttribute("data-state", "working");
    await change(page, { login: "completes" });
    await expect(statusOf(page)).toContainText("Ready to chat");
    await expect(face).toHaveAttribute("data-state", "idle");
    expect(await page.evaluate(() => [...document.querySelectorAll(".onboarding :is(header, section, li, button, h2 span)")].filter((el) => getComputedStyle(el).opacity !== "1").length)).toBe(0);
    await change(page, { agentd: { state: "unavailable", reason: "agentd stopped" } });
    await expect(face).toHaveAttribute("data-state", "sleeping");
  });

  test("a new computer says what is needed and never says ready", async ({ page }) => {
    await firstLaunch(page);
    await expect(statusOf(page)).toContainText("Connect an AI account");
    await expect(wizardOf(page)).not.toContainText("Ready");
    await expect(rowOf(page, "codex-cli")).toContainText("ChatGPT subscription");
    await expect(doneOf(page)).toHaveText("Set up later");
    await doneOf(page).click();
    await expect(page.locator("#no-provider")).toContainText("Connect an AI account to get answers");
    await expect(page.locator(".starters")).toHaveCount(0);
    await page.locator("#no-provider").getByRole("button", { name: "Set up" }).click();
    await expect(wizardOf(page)).toBeVisible();
  });

  test("setup opens again while the last one is still fading out", async ({ page }) => {
    await firstLaunch(page);
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('[data-action="onboarding-done"]')!.click();
      document.querySelector<HTMLElement>('#no-provider [data-action="open-providers"]')!.click();
    });
    await expect(page.locator(".dialog-onboarding.is-closing")).toHaveCount(0);
    await expect(wizardOf(page)).toBeVisible();
  });

  test("Set up leads to the sign-in and then to ready, without another choice", async ({ page }) => {
    await firstLaunch(page);
    await wizardOf(page).getByRole("button", { name: "Set up: Claude Code" }).click();
    await expect(rowOf(page, "claude-cli")).toContainText("Installing");
    await expect(rowOf(page, "claude-cli").getByRole("link", { name: "Open sign-in page" })).toBeVisible();
    await expect(statusOf(page)).toContainText("Ready to chat");
  });

  const lastSelection = async (page: Page) => (await sent(page)).at(-1)?.selection as { provider: string; model: string; effort?: string } | undefined;
  async function firstAnswer(page: Page) {
    await doneOf(page).click();
    await send(page, "Hello");
    await expect(page.locator(".msg.from-bot", { hasText: "Here is a first plan." })).toBeVisible();
    return lastSelection(page);
  }

  test("person 1 chooses Ollama, and gets the best model that fits the computer", async ({ page }) => {
    await firstLaunch(page);
    await wizardOf(page).getByRole("button", { name: "Set up: Ollama" }).click();
    await expect(rowOf(page, "ollama")).toContainText("gemma4:12b fits GeForce RTX 4070.");
    await expect(rowOf(page, "ollama")).toContainText("Skydocked downloads 9.8 GB.");
    await wizardOf(page).getByRole("button", { name: "Download and set up" }).click();
    await expect(rowOf(page, "ollama")).toContainText("Downloading gemma4:12b. 4.0 GB of 8.0 GB");
    await expect(statusOf(page)).toContainText("Ready to chat", { timeout: 15_000 });
    await expect(rowOf(page, "ollama")).toContainText("In use");
    expect(await firstAnswer(page)).toEqual({ provider: "ollama", model: "gemma4:12b" });
  });

  test("person 2 chooses Claude, and gets the model that fits the plan", async ({ page }) => {
    await firstLaunch(page, { plans: { claude: "max" } });
    await wizardOf(page).getByRole("button", { name: "Set up: Claude Code" }).click();
    await expect(statusOf(page)).toContainText("Ready to chat", { timeout: 15_000 });
    await expect(statusOf(page)).toContainText("your Max plan");
    await expect(statusOf(page)).toContainText("You can change it here at any time.");
    expect(await firstAnswer(page)).toEqual({ provider: "claude-cli", model: "claude-haiku-5-5", effort: "high" });
  });

  test("person 3 chooses ChatGPT, says which plan it is, and changes the model later", async ({ page }) => {
    await firstLaunch(page);
    await wizardOf(page).getByRole("button", { name: "Set up: Codex" }).click();
    await expect(statusOf(page)).toContainText("Codex doesn't say which plan you have.", { timeout: 15_000 });
    await statusOf(page).getByRole("button", { name: "Pro", exact: true }).click();
    await expect(statusOf(page)).toContainText("Your Pro plan has room for this stronger model.");
    expect(await firstAnswer(page)).toEqual({ provider: "codex-cli", model: "gpt-6.2-sol", effort: "medium" });
    // The normal model picker. The choice stays after a restart, another plan and a new sign-in.
    await page.locator("#composer").getByRole("button", { name: /Sol/ }).click();
    await page.getByRole("button", { name: /^GPT-6-Luna/ }).first().click();
    await page.keyboard.press("Escape");
    await change(page, { plans: { codex: "plus" }, claude: "signed-in" });
    await page.reload();
    await send(page, "Hello again");
    await expect.poll(async () => (await lastSelection(page))?.model).toBe("gpt-6-luna");
  });

  test("a plan that the user is not sure about is asked once", async ({ page }) => {
    await firstLaunch(page, { codex: "signed-in" });
    await statusOf(page).getByRole("button", { name: "I'm not sure" }).click();
    await expect(statusOf(page)).toContainText("Skydocked picked a model that makes your usage last.");
    await page.reload();
    await expect(statusOf(page)).toContainText("Skydocked picked a model that makes your usage last.");
    expect(await firstAnswer(page)).toMatchObject({ provider: "codex-cli", model: "gpt-6.1-terra", effort: "medium" });
  });

  test("a second provider does not take over until the user chooses Use", async ({ page }) => {
    await firstLaunch(page, { codex: "signed-in", plans: { codex: "plus", claude: "pro" } });
    await expect(rowOf(page, "codex-cli")).toContainText("In use");
    await wizardOf(page).getByRole("button", { name: "Use Codex" }).waitFor({ state: "detached" });
    await wizardOf(page).getByRole("button", { name: "Set up: Claude Code" }).click();
    await expect(wizardOf(page).getByRole("button", { name: "Use Claude Code" })).toBeVisible({ timeout: 15_000 });
    await expect(rowOf(page, "codex-cli")).toContainText("In use");
    await wizardOf(page).getByRole("button", { name: "Use Claude Code" }).click();
    await expect(rowOf(page, "claude-cli")).toContainText("In use");
    expect(await firstAnswer(page)).toMatchObject({ provider: "claude-cli", model: "claude-haiku-5-5" });
  });

  test("a computer that is too slow for a local model says so before and after a try, and offers the cloud", async ({ page }) => {
    await firstLaunch(page, { localAi: "slow" });
    await wizardOf(page).getByRole("button", { name: "Set up: Ollama" }).click();
    await expect(rowOf(page, "ollama")).toContainText("This computer has no graphics card that a model can use.");
    await expect(rowOf(page, "ollama").getByRole("button", { name: "Use Ollama's cloud" })).toBeInViewport({ ratio: 1 });
    await wizardOf(page).getByRole("button", { name: "Try it anyway" }).click();
    await expect(rowOf(page, "ollama")).toContainText("The first answer of a chat would take about 12 minutes.", { timeout: 15_000 });
    await expect(doneOf(page)).toHaveText("Set up later");
  });

  test("a full disk downloads nothing, and a setup can be cancelled", async ({ page }) => {
    await firstLaunch(page, { localAi: "full" });
    await wizardOf(page).getByRole("button", { name: "Set up: Ollama" }).click();
    await expect(rowOf(page, "ollama")).toContainText("there is not enough free disk space");
    await expect(wizardOf(page).getByRole("button", { name: "Download and set up" })).toHaveCount(0);
    await change(page, { localAi: "fits" });
    await page.reload();
    await wizardOf(page).getByRole("button", { name: "Set up: Ollama" }).click();
    await wizardOf(page).getByRole("button", { name: "Download and set up" }).click();
    await wizardOf(page).getByRole("button", { name: "Cancel: Ollama" }).click();
    await expect(rowOf(page, "ollama")).toContainText("Setup cancelled.");
    await expect(wizardOf(page).getByRole("button", { name: "Set up: Ollama" })).toHaveText("Try again");
  });

  test("a failed install keeps its reason and can be tried again", async ({ page }) => {
    await firstLaunch(page, { install: "fails" });
    await wizardOf(page).getByRole("button", { name: "Set up: Codex" }).click();
    await expect(rowOf(page, "codex-cli")).toContainText("npm could not write to ~/.local.");
    await change(page, { install: "completes" });
    await wizardOf(page).getByRole("button", { name: "Try again: Codex" }).click();
    await expect(rowOf(page, "codex-cli")).toContainText("In use");
  });

  test("a sign-in can be cancelled, can fail, and can be started again", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-out", login: "waits" });
    await expect(statusOf(page)).toContainText("Claude Code is installed on this computer. Sign in to use it.");
    await wizardOf(page).getByRole("button", { name: "Sign in: Claude Code" }).click();
    await wizardOf(page).getByRole("button", { name: "Cancel: Claude Code" }).click();
    await expect(rowOf(page, "claude-cli")).toContainText("Sign-in cancelled.");
    await change(page, { login: "failed" });
    await wizardOf(page).getByRole("button", { name: "Sign in: Claude Code" }).click();
    await expect(rowOf(page, "claude-cli")).toContainText("The sign-in failed. Start again.");
    await expect(doneOf(page)).toHaveText("Set up later");
    await change(page, { login: "completes" });
    await wizardOf(page).getByRole("button", { name: "Sign in: Claude Code" }).click();
    await expect(statusOf(page)).toContainText("Ready to chat");
  });

  test("a new sign-in never looks signed out while it is confirmed", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-out" });
    await expect(rowOf(page, "claude-cli")).toContainText("Signed out");
    await change(page, { overviewMs: 1500 });
    await page.evaluate(() => {
      const seen: string[] = ((globalThis as any).seen = []);
      const look = () => {
        seen.push(document.querySelector('[data-provider="claude-cli"] .provider-chip')!.textContent!);
        requestAnimationFrame(look);
      };
      look();
    });
    await wizardOf(page).getByRole("button", { name: "Sign in: Claude Code" }).click();
    await expect(rowOf(page, "claude-cli").locator(".provider-chip")).toHaveText(/^(In use|Signed in)$/);
    const seen: string[] = await page.evaluate(() => (globalThis as any).seen);
    expect(seen.slice(seen.indexOf("Signing in"))).not.toContain("Signed out");
    expect(seen).toContain("Checking");
  });

  test("an accepted key for another provider can be used at once", async ({ page }) => {
    await firstLaunch(page);
    await saveOpenAiKey(page);
    await expect(wizardOf(page).locator('[data-provider="openai"]')).toBeVisible();
    await expect(statusOf(page)).toContainText("Ready to chat");
    await doneOf(page).click();
    await page.getByRole("button", { name: "What can you do?" }).click();
    await composerOf(page).press("Enter");
    await expect(page.locator(".msg.from-bot", { hasText: "Here is a first plan." })).toBeVisible();
    expect((await sent(page))[0]?.selection?.provider).toBe("openai");
    expect(await page.content()).not.toContain("fake-key-for-tests-only");
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("fake-key-for-tests-only");
  });

  test("a rejected key says so and never counts as ready", async ({ page }) => {
    await firstLaunch(page, { rejectsKey: true });
    await saveOpenAiKey(page);
    await expect(wizardOf(page)).toContainText("OpenAI did not accept the API key.");
    await expect(statusOf(page)).not.toContainText("Ready");
    await expect(wizardOf(page).locator('input[name="key"], [data-action="replace-key"], .key-form button').first()).toBeVisible();
  });

  test("a program that Skydocked cannot use counts as no provider", async ({ page }) => {
    await firstLaunch(page, { codex: "outdated" });
    await expect(wizardOf(page)).toContainText("this is version 0.9.0");
    await page.keyboard.press("Escape");
    await expect(page.locator("#no-provider")).toBeVisible();
  });

  test("a program that reports no sign-in is offered as unconfirmed, not as ready", async ({ page }) => {
    await firstLaunch(page, { claude: "silent" });
    await expect(rowOf(page, "claude-cli")).toContainText("Can't tell");
    await rowOf(page, "claude-cli").getByRole("button", { name: "try it as it is" }).click();
    await expect(statusOf(page)).toContainText("This account is not confirmed");
    await expect(statusOf(page)).not.toContainText("Ready");
    await expect(doneOf(page)).toHaveClass(/is-quiet/);
    await doneOf(page).click();
    await send(page, "Hello");
    await expect.poll(async () => (await sent(page))[0]?.selection?.provider).toBe("claude-cli");
  });

  test("a failed check says so and can be repeated", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in", overview: "fails" });
    await expect(statusOf(page)).toContainText("couldn't check your AI accounts");
    await expect(wizardOf(page)).not.toContainText("Ready");
    await change(page, { overview: "answers" });
    await wizardOf(page).getByRole("button", { name: "Check again" }).click();
    await expect(statusOf(page)).toContainText("Ready to chat");
  });

  test("a repeated check never shows the answer from before the failure", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in" });
    await expect(statusOf(page)).toContainText("Ready to chat");
    await change(page, { overview: "fails" });
    await wizardOf(page).getByRole("button", { name: "Check again" }).click();
    await expect(statusOf(page)).toContainText("couldn't check your AI accounts");
    await change(page, { overview: "hangs" });
    await wizardOf(page).getByRole("button", { name: "Check again" }).click();
    await expect(statusOf(page)).toContainText("Checking your AI accounts");
    await expect(rowOf(page, "claude-cli")).toContainText("Not checked");
    await expect(wizardOf(page)).not.toContainText(/Ready|In use/);
    await expect(wizardOf(page).getByRole("button", { name: /^Use / })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(wizardOf(page)).toHaveCount(0);
    await page.keyboard.press("Control+,");
    await page.locator('[data-action="open-onboarding"]').click();
    await expect(statusOf(page)).toContainText("Checking your AI accounts");
    await expect(wizardOf(page)).not.toContainText(/Ready|In use/);
  });

  test("a failed check takes back what a row said about the sign-in", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in", models: false });
    await expect(rowOf(page, "claude-cli")).toContainText("You are signed in, but Claude Code lists no models.");
    await change(page, { overview: "fails" });
    await wizardOf(page).getByRole("button", { name: "Check again" }).click();
    await expect(rowOf(page, "claude-cli")).toContainText("Not checked");
    await expect(wizardOf(page)).not.toContainText("You are signed in");
  });

  test("a refused key keeps its place until the user chooses the account that works", async ({ page }) => {
    await firstLaunch(page, { configured: "openai", key: "rejected", claude: "signed-in" });
    await expect(statusOf(page)).toContainText("OpenAI did not accept the API key.");
    await expect(wizardOf(page).locator('[data-provider="openai"]')).toContainText("Not working");
    await wizardOf(page).getByRole("button", { name: "Use Claude Code" }).click();
    await expect(statusOf(page)).toContainText("Ready to chat");
    await expect(rowOf(page, "claude-cli")).toContainText("In use");
  });

  test("the key of a named account cannot be replaced or deleted by mistake", async ({ page }) => {
    await firstLaunch(page, { key: true, namedAccount: "Work" });
    await wizardOf(page).getByText("Use an API key instead").click();
    await wizardOf(page).getByRole("button", { name: "OpenAI", exact: true }).click();
    await expect(wizardOf(page)).toContainText("OpenAI uses the key of the account “Work”.");
    await expect(wizardOf(page).getByRole("button", { name: /Delete key|Replace key/ })).toHaveCount(0);
    await wizardOf(page).getByRole("button", { name: "Change accounts in Settings" }).click();
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  });

  test("a command check that got no answer can be repeated", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in", sandbox: "unknown" });
    await wizardOf(page).getByText("Skydocked couldn't check whether Bots can run commands").click();
    await change(page, { sandbox: "works" });
    await wizardOf(page).getByRole("button", { name: "Check commands again" }).click();
    await expect(wizardOf(page)).toContainText("Bots can run commands on this computer");
  });

  test("a check that never ends blocks neither the demo nor the chat", async ({ page }) => {
    await firstLaunch(page, { overview: "hangs" });
    await expect(statusOf(page)).toContainText("Checking your AI accounts");
    await expect(wizardOf(page).getByRole("button", { name: "Try the offline demo" })).toBeEnabled();
    await doneOf(page).click();
    await expect(composerOf(page)).toBeFocused();
  });

  test("a stopped background service gives a way back, and setup goes on when it returns", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-in", agentd: { state: "unavailable", reason: "agentd: config.json is not valid" } });
    await expect(statusOf(page)).toContainText("choose Quit Skydocked in the tray menu");
    await statusOf(page).getByText("Technical details").click();
    await expect(statusOf(page)).toContainText("config.json is not valid");
    await change(page, { agentd: { state: "connecting" } });
    await expect(statusOf(page)).toContainText("Starting Skydocked");
    await change(page, { agentd: { state: "connected", url: "http://127.0.0.1" } });
    await expect(statusOf(page)).toContainText("Ready to chat");
  });

  for (const [sandbox, summary, detail] of [
    ["missing", "Bots can't run commands yet. Chat works without them.", "sudo apt install bubblewrap"],
    ["blocked", "Bots can't run commands yet. Chat works without them.", "AppArmor profile"],
    ["other", "Bots can't run commands yet. Chat works without them.", "agentctl doctor"],
    ["unknown", "Skydocked couldn't check whether Bots can run commands", "agentd took too long to answer"],
  ] as const) {
    test(`commands that are ${sandbox} do not stand in the way of the chat`, async ({ page }) => {
      await firstLaunch(page, { claude: "signed-in", sandbox });
      await wizardOf(page).getByText(summary).click();
      await expect(wizardOf(page).locator('[data-check="commands"]')).toContainText(detail);
      await expect(statusOf(page)).toContainText("Ready to chat");
      await doneOf(page).click();
      await send(page, "Hello");
      await expect(page.locator(".msg.from-bot", { hasText: "Here is a first plan." })).toBeVisible();
    });
  }

  test("a look at the demo is not a setup, so the next start offers setup again", async ({ page }) => {
    await firstLaunch(page);
    await wizardOf(page).getByRole("button", { name: "Try the offline demo" }).click();
    await expect(page.locator(".demo-bar")).toBeVisible();
    await expect(wizardOf(page)).toHaveCount(0);
    await send(page, "Hello from the demo");
    await expect(page.locator(".msg.from-user", { hasText: "Hello from the demo" })).toBeVisible();
    expect(await sent(page)).toEqual([]);
    await page.locator(".demo-bar").getByRole("button", { name: "Set up Skydocked" }).click();
    await expect(wizardOf(page)).toBeVisible();
    await page.goto("/");
    await expect(wizardOf(page)).toBeVisible();
    await expect(page.getByText("Hello from the demo")).toHaveCount(0);
  });

  test("setup that was interrupted starts again, and setup that was closed does not", async ({ page }) => {
    await firstLaunch(page, { claude: "signed-out", login: "waits" });
    await wizardOf(page).getByRole("button", { name: "Sign in: Claude Code" }).click();
    await page.reload();
    await expect(wizardOf(page)).toBeVisible();
    await expect(rowOf(page, "claude-cli").getByRole("button", { name: /Cancel|Sign in/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(wizardOf(page)).toHaveCount(0);
    await page.reload();
    await expect(composerOf(page)).toBeVisible();
    await expect(page.locator("#no-provider")).toBeVisible();
    await expect(wizardOf(page)).toHaveCount(0);
  });

  test("Settings opens setup again, and nothing that was saved changes", async ({ page }) => {
    await openAbout(page, { claude: "signed-in" });
    await page.keyboard.press("Escape");
    await send(page, "Sam");
    await expect(page.locator("#interview-bar")).toContainText("Question 2 of 2");
    await page.reload();
    await expect(composerOf(page)).toBeVisible();
    await expect(wizardOf(page)).toHaveCount(0);
    await page.keyboard.press("Control+,");
    await page.getByRole("dialog", { name: "Settings" }).locator('[data-page="general"]').click();
    await page.locator('[data-action="open-onboarding"]').click();
    await expect(wizardOf(page)).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
    await expect(statusOf(page)).toBeVisible();
    await expect(nameOf(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(await memories(page)).toEqual([["Name", "Sam"]]);
    await expect(page.locator("#interview-bar")).toContainText("Question 2 of 2");
  });

  test("the first question waits for the wizard, and the composer says what an answer is", async ({ page }) => {
    await openAbout(page, { claude: "signed-in" });
    await page.waitForTimeout(400);
    expect(await said(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await said(page)).join(" ")).toContain("What's your name?");
    await expect(composerOf(page)).toHaveAttribute("placeholder", "Type your name");
    await send(page, "Sam");
    await expect(composerOf(page)).toHaveAttribute("placeholder", "Type a name for your Bot");
    await send(page, "Scout");
    await expect(composerOf(page)).toHaveAttribute("placeholder", "Message Scout");
    expect(await memories(page)).toEqual([["Name", "Sam"]]);
    expect(await sent(page)).toEqual([]);
  });

  test("the keyboard alone goes from the first screen to the first answer", async ({ page }) => {
    await openAbout(page, { claude: "signed-out" });
    await expect(nameOf(page)).toBeFocused();
    await page.keyboard.type("Sam");
    await page.keyboard.press("Enter");
    await expect(wizardOf(page).getByRole("heading", { name: "Almost there, Sam" })).toBeFocused();
    const focusIs = (label: RegExp) => () => page.evaluate((source) => {
      const { activeElement } = document;
      return new RegExp(source).test(activeElement?.getAttribute("aria-label") ?? activeElement?.textContent ?? "");
    }, label.source);
    await tabUntil(page, focusIs(/^Sign in: Claude Code$/), 12);
    await page.keyboard.press("Enter");
    await expect(statusOf(page)).toContainText("Ready to chat");
    await tabUntil(page, focusIs(/^Start chatting$/), 25);
    await expect(page.locator(":focus")).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Enter");
    await expect(composerOf(page)).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await tabUntil(page, () => page.evaluate(() => document.activeElement?.id === "composer-input"), 5);
    for (let step = 0; step < 12 && !(await focusIs(/^Plan my day$/)()); step++) await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("button", { name: "Plan my day" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(composerOf(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".msg.from-bot", { hasText: "Here is a first plan." })).toBeVisible();
  });

  for (const theme of ["dark", "light"]) {
    for (const [size, viewport] of [["standard", { width: 1280, height: 800 }], ["narrow", { width: 420, height: 640 }]] as const) {
      test(`every setup state fits and has no accessibility violation, ${theme} and ${size}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await openAbout(page, { claude: "failed", codex: "outdated", sandbox: "missing" }, `/?theme=${theme}`);
        const check = async (name: string) => {
          expect(await violationsOf(page, ".dialog-onboarding"), name).toEqual([]);
          expect(await page.evaluate(() => {
            const body = document.querySelector(".onboarding-body")!;
            return body.scrollWidth - body.clientWidth;
          }), `${name}: content wider than the wizard`).toBeLessThanOrEqual(0);
          await expect(wizardOf(page).locator("footer .pill").last()).toBeInViewport({ ratio: 1 });
        };
        await nameOf(page).fill("Maximiliana-Alexandrina von Hohenzollern-Sigmaringen");
        await wizardOf(page).getByRole("button", { name: "Writing" }).click();
        await still(page);
        await check("about");
        await nextOf(page).click();
        await expect(rowOf(page, "codex-cli")).toContainText("Not usable");
        await page.evaluate(() => document.querySelectorAll<HTMLDetailsElement>(".onboarding details").forEach((each) => { each.open = true; }));
        await expect(wizardOf(page)).toContainText("sudo apt install bubblewrap");
        await still(page);
        await check("trouble");
        await change(page, { claude: "signed-in", codex: "signed-in" });
        await wizardOf(page).getByRole("button", { name: "Check again" }).click();
        await expect(statusOf(page)).toContainText("Ready to chat");
        await still(page);
        await check("ready");
        await change(page, { agentd: { state: "unavailable", reason: "agentd: /home/someone/.agentd/config.json is not valid → at provider.kind" } });
        await expect(statusOf(page)).toContainText("not running");
        await still(page);
        await check("stopped");
        await change(page, { agentd: { state: "connected", url: "http://127.0.0.1" } });
        await expect(statusOf(page)).toContainText("Ready to chat");
        await doneOf(page).click();
        await expect(wizardOf(page)).toHaveCount(0);
        await expect(page.locator(".starters")).toBeVisible();
        await still(page);
        expect(await violationsOf(page, "#composer, .starters, #interview-bar"), "starters").toEqual([]);
      });
    }
  }
});
