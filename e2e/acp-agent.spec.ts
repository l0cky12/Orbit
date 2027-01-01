import { expect, test } from "@playwright/test";
import { openApp, openSettingsPage } from "./helpers";

test("reviews a registry entry, preserves spaced arguments and manages a custom agent", async ({ page }) => {
  await openApp(page);
  const settings = await openSettingsPage(page, "providers");
  await settings.getByRole("button", { name: "Add your own agent" }).click();
  await settings.getByText("Search the ACP registry").press("Enter");
  const agents = Array.from({ length: 1000 }, (_, i) => ({
    name: `Research Agent ${i}`,
    distribution: { npx: { package: `@example/research-assistant-${i}@1.2.3`, args: ["--profile", "Personal research"] } },
  }));
  await settings.getByLabel(/^Add registry source/).setInputFiles({
    name: "registry.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ agents })),
  });
  await settings.getByRole("searchbox", { name: "Search agents" }).fill("Agent 924");
  await settings.getByRole("button", { name: /Research Agent 924/ }).press("Enter");
  await expect(settings.getByLabel("Name", { exact: true })).toBeFocused();
  await expect(settings.getByLabel("Argument 2", { exact: true })).toHaveValue("Personal research");
  await settings.getByRole("button", { name: "Add argument" }).press("Enter");
  await expect(settings.getByLabel("Argument 3", { exact: true })).toBeFocused();
  await settings.getByRole("button", { name: "Remove argument 3" }).press("Enter");
  await settings.getByText("Advanced settings", { exact: true }).click();
  await settings.getByLabel("Working folder inside the sandbox").fill("Daily research");
  await settings.getByLabel("Accent color").fill("#659fea");
  const trust = settings.getByRole("checkbox", { name: /^I trust/ });
  await trust.check();
  await settings.getByRole("button", { name: "Add agent", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Research Agent 924" })).toBeVisible();
  await settings.getByRole("button", { name: "Edit agent" }).click();
  await expect(settings.getByLabel("Argument 2", { exact: true })).toHaveValue("Personal research");
  await settings.getByText("Advanced settings", { exact: true }).click();
  await expect(settings.getByLabel("Working folder inside the sandbox")).toHaveValue("Daily research");
  await trust.check();
  await settings.getByRole("button", { name: "Save changes" }).click();
  await settings.getByRole("button", { name: "Disable agent" }).click();
  await expect(settings.getByRole("button", { name: "Enable agent" })).toBeVisible();
});

test("private Home only offers ACP installs with a usable authentication path", async ({ page }) => {
  await page.addInitScript(() => {
    const agent = (brand: string, name: string, keyName: string | null) => ({
      provider: `acp-${brand}`, brand, name, description: name, keyName, isCustom: false, website: null,
      path: null, version: null, problem: null, signedIn: null, worksSignedOut: false, methods: [], models: [], login: null,
      install: { command: `npm install ${brand}@1.0.0`, run: null },
    });
    const answers: Record<string, unknown> = {
      desktop_status: { agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" } },
      home_status: { kind: "home", server: "https://skydocked.test", account: { id: "owner", email: "owner@skydocked.test" } },
      home_profile: { revision: 1, byBot: { ada: "chat" }, botByRoutine: {}, bots: [{ id: "ada", name: "Ada", profile: null, selection: null, instructions: "" }] },
      home_revision: 1,
      load_documents: { onboarding_completed: JSON.stringify({ version: 1, value: true }) },
      provider_overview: {
        configured: { provider: "fake" }, privateHomeCli: true, accounts: [], cli: [], api: [],
        agents: [agent("github-copilot", "GitHub Copilot", null), agent("gemini", "Gemini CLI", "Gemini API key")],
      },
    };
    Object.assign(globalThis, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1, unregisterCallback() {},
        invoke: async (command: string) => answers[command] ?? null,
      },
    });
  });
  await page.goto("/");
  await expect(page.locator("#sidebar [data-bot]")).toBeVisible();
  const settings = await openSettingsPage(page, "providers");
  await settings.locator('.provider[data-provider="github-copilot"] button').click();
  await expect(settings.getByRole("button", { name: /^Install/ })).toHaveCount(0);
  await expect(settings.getByText(/requires sign-in on the server/)).toBeVisible();
  await settings.getByRole("button", { name: "All providers" }).click();
  await settings.locator('.provider[data-provider="gemini"] button').click();
  await expect(settings.getByRole("button", { name: /^Install/ })).toBeVisible();
});
