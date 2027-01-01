const port = Number(process.env.SKYDOCKED_E2E_PORT ?? 4173);
const baseURL = `http://127.0.0.1:${port}`;

export default {
  testDir: "../../../../e2e",
  forbidOnly: true,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  // Escape leaves the previous dialog mounted for 160 ms.
  use: { baseURL, launchOptions: { slowMo: 180 }, screenshot: "only-on-failure" },
  webServer: {
    command: `npm --prefix app run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: "../../../..",
    url: baseURL,
    reuseExistingServer: false,
  },
};
