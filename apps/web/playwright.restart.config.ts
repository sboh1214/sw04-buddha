import { defineConfig } from '@playwright/test';
import base, { e2eReporters } from './playwright.config';

/** The restart fixture owns its servers and runs setup once they are ready. */
export default defineConfig({
  ...base,
  metadata: { ...base.metadata, marketMakerProfile: 'restart' },
  testMatch: '**/restart.e2e.ts',
  grepInvert: undefined,
  workers: 1,
  fullyParallel: false,
  globalSetup: undefined,
  webServer: [],
  reporter: e2eReporters('restart'),
});
