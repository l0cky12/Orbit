import { defineConfig, devices } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const e2eDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(e2eDir, "..");
const port = Number(process.env.SKYDOCKED_E2E_PORT ?? 4173);
const baseURL = process.env.SKYDOCKED_E2E_BASE_URL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: e2eDir,
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [["list"], ["html", { outputFolder: resolve(e2eDir, "playwright-report"), open: "never" }]],
  timeout: 45_000,
  expect: { timeout: 12_000 },
  outputDir: resolve(e2eDir, "test-results"),
  use: {
    baseURL,
    ...((process.platform === "win32" || process.env.SKYDOCKED_CHROME_SANDBOX === "1") && { launchOptions: { chromiumSandbox: true } }),
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "off",
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm --prefix app run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: repoRoot,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
