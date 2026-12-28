import config from "../../../../e2e/playwright.config";

// Escape leaves the old dialog mounted for 160 ms before the next search opens it again.
export default {
  ...config,
  timeout: 90_000,
  use: { ...config.use, launchOptions: { ...config.use?.launchOptions, slowMo: 180 } },
};
