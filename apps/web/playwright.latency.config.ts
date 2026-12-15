import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// This runner measures an already built local stack. No server fallback, retries,
// ordinary report, screenshots, trace, console attachments or video (#431).
export default defineConfig({
  ...base,
  testMatch: '**/latency.e2e.ts',
  webServer: [],
  globalSetup: './e2e/latency/setup.ts',
  retries: 0,
  outputDir: 'test-results/latency',
  preserveOutput: 'never',
  reporter: [['./e2e/latency/reporter.ts']],
  use: { ...base.use, screenshot: 'off', trace: 'off', video: 'off' },
});
