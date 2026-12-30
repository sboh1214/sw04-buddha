import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The version each consent item is at (`CONSENT_DOCUMENTS` in @buddha/shared), for the specs'
 * API-level onboarding (helpers.ts `agreeThroughApi`): the launch day, LEGAL_FIRST_EFFECTIVE_DATE,
 * read from the source of the one place it is written. Playwright runs the specs straight from
 * source and only TYPE-imports @buddha/shared, so a spec never depends on that package having been
 * built. src/lib/consent.test.ts holds these to the shared table, so a new version fails the unit
 * tests before it fails a whole e2e run.
 */
const consentSource = readFileSync(
  path.resolve(__dirname, '../../../packages/shared/src/consent.ts'),
  'utf8',
);
const launchDay = /LEGAL_FIRST_EFFECTIVE_DATE = '(\d{4}-\d{2}-\d{2})'/.exec(consentSource)?.[1];
if (launchDay === undefined) throw new Error('packages/shared/src/consent.ts: no launch day');

export const E2E_CONSENT_VERSIONS = {
  terms: launchDay,
  privacy: launchDay,
  age: launchDay,
  marketing: launchDay,
} as const;
