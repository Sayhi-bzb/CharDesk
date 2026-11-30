import { defineConfig, devices } from "@playwright/test";
import { assertCellBrowserHost, isCellTestListing } from "../../scripts/cell-ui/browser-batch.mjs";

if (!isCellTestListing(process.argv.slice(2))) assertCellBrowserHost();

const preview = process.env.CELL_UI_PREVIEW === "1";
const port = process.env.PLAYWRIGHT_PORT ?? (preview ? "5191" : "5190");
const baseURL = process.env.CELL_UI_BASE_URL ?? `http://127.0.0.1:${port}`;
const connect = (wsEndpoint?: string) => wsEndpoint ? { connectOptions: { wsEndpoint } } : {};
const managed = process.env.CHARDESK_CELL_E2E_CHROMIUM_WS || process.env.CHARDESK_CELL_E2E_WEBKIT_WS;
const reporter = process.env.CI ? "line" : "html";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: managed ? [[reporter], ["../../scripts/cell-ui/browser-startup-reporter.mjs"]] : reporter,
  use: { baseURL, trace: "on-first-retry" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], ...connect(process.env.CHARDESK_CELL_E2E_CHROMIUM_WS) } },
    { name: "webkit", use: { ...devices["Desktop Safari"], ...connect(process.env.CHARDESK_CELL_E2E_WEBKIT_WS) } },
  ],
  webServer: process.env.CELL_UI_BASE_URL ? undefined : {
    command: preview
      ? `npm run preview -w @chardesk/cell-ui-site -- --port ${port}`
      : `npm run dev -w @chardesk/cell-ui-site -- --port ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI && !process.env.PLAYWRIGHT_PORT,
  },
});
