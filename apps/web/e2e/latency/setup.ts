import type { FullConfig } from '@playwright/test';
import globalSetup from '../global-setup';

// Browser wall time and API confirmation time must be on the same runner.
// Check the actual origins before the usual DB fixture and disposable signups.
export function checkLocalOrigin(origin: string): void {
  const url = URL.canParse(origin) ? new URL(origin) : undefined;
  if (
    !url ||
    url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('Synthetic latency tests require local HTTP origins');
  }
}

export default async function setup(config: FullConfig) {
  for (const project of config.projects) checkLocalOrigin(project.use.baseURL ?? '');
  checkLocalOrigin(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000');
  checkLocalOrigin(process.env.MAILPIT_URL ?? 'http://localhost:8025');
  await globalSetup(config);
}
