import { defineConfig } from '@playwright/test';

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost';

export default defineConfig({
  testDir: './e2e',
  testMatch: /vehicles\.spec\.ts/,
  timeout: 180_000,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL,
    ignoreHTTPSErrors: true,
    viewport: { width: 480, height: 300 },
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath: executablePath ?? undefined,
      args: ['--use-fake-device-for-media-stream'],
    },
  },
});
