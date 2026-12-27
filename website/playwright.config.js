import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { baseURL, reducedMotion: "reduce", trace: "retain-on-failure" },
  projects: ["chromium", "firefox", "webkit"].map(browserName => ({
    name: browserName,
    use: { browserName },
  })),
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4173 --strictPort",
    url: baseURL,
  },
});
