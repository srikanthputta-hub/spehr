import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";
import { APP_PORT, APP_URL, NOW, SERVER_MOCK_URL, SUPABASE_URL } from "./e2e/env";

/**
 * End-to-end smoke suite: `npm run test:e2e`. The app is real, everything behind it is mocked; see e2e/README.md.
 *
 * Browser: E2E_CHROMIUM if set, else the sandbox's preinstalled Chromium when it is there, else the one that
 * `npx playwright install chromium` fetched (CI).
 */
const SANDBOX_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath =
  process.env.E2E_CHROMIUM ??
  (!process.env.CI && existsSync(SANDBOX_CHROMIUM) ? SANDBOX_CHROMIUM : undefined);

const key = "e2e-publishable-key";

export default defineConfig({
  testDir: "./e2e",
  // Pictures, not tests: only `npm run shots` takes them.
  testIgnore:
    process.argv.some((a) => a.includes("e2e/shots")) || process.env.SHOTS_DIR
      ? []
      : ["**/shots/**"],
  outputDir: "./e2e-results/artifacts",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A retry in CI is reported as "flaky", not hidden; locally a flaky test should fail.
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 4 : undefined,
  timeout: 30_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI
    ? [["list"], ["github"], ["html", { open: "never", outputFolder: "e2e-results/report" }]]
    : [["list"]],
  use: {
    baseURL: APP_URL,
    viewport: { width: 1440, height: 900 },
    timezoneId: "America/New_York",
    locale: "en-US",
    reducedMotion: "reduce",
    trace: process.env.CI ? "on-first-retry" : "off",
    screenshot: "only-on-failure",
    launchOptions: { executablePath },
  },
  webServer: {
    command: "node e2e/serve.mjs",
    url: APP_URL,
    timeout: 240_000,
    reuseExistingServer: false,
    env: {
      PORT: String(APP_PORT),
      E2E_NOW: NOW,
      VITE_SUPABASE_URL: SUPABASE_URL,
      VITE_SUPABASE_PUBLISHABLE_KEY: key,
      SUPABASE_URL: SERVER_MOCK_URL,
      SUPABASE_PUBLISHABLE_KEY: key,
      SUPABASE_SERVICE_ROLE_KEY: "e2e-service-role-key",
    },
  },
});
