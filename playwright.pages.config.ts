import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "pages.spec.ts",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: "http://127.0.0.1:4174/p2p/",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium-pages", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run preview -- --base=/p2p/ --host 127.0.0.1 --port 4174 --strictPort",
    url: "http://127.0.0.1:4174/p2p/",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
