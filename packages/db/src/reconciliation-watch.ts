import { createHash } from 'node:crypto';
import {
  RECONCILIATION_AUTO_PAUSE_SETTING,
  RELEASE_SETTINGS,
  type ReconciliationFinding,
} from '@buddha/shared';
import { enqueueAdminAlert } from './admin-alerts.js';
import type { Db } from './client.js';
import { filterMakerWatchFindings, makerWatchDelta, readMakerWatch } from './maker-watch.js';
import { getReleaseSetting } from './release-settings.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const causes = {
  postCloseFill: 'post_close_fill',
  duplicateStrategy: 'duplicate_active_strategy',
  duplicatePayout: 'duplicate_payout',
} as const;
type Cause = (typeof causes)[keyof typeof causes] | 'asset_mismatch';

/** Keep the same incident when an unrelated balanced transfer changes the
 * totals without changing their discrepancy. Never expose a person's id,
 * balances or strategy identifiers in the alert or its deduplication key. */
function fingerprint(active: readonly ReconciliationFinding[]) {
  if (!active.length) return null;
  const signatures = active
    .map((f) => JSON.stringify([f.code, f.detail, makerWatchDelta(f)]))
    .sort();
  return createHash('sha256').update(JSON.stringify(signatures)).digest('hex');
}

/** #423. Called under the same market and asset locks as the audit.
 * The watch supplements the established ledger checks, which always block.
 * Persist observations even while disabled. Enabling cannot replay a
 * previously observed fill or payout as a new incident during recovery. */
export async function marketWatch(
  tx: Tx,
  marketId: string,
  at: Date,
  existing: readonly ReconciliationFinding[],
  previous: unknown,
) {
  const current = await readMakerWatch(tx, marketId, at);
  const assetMismatch = existing.length
    ? fingerprint(await filterMakerWatchFindings(tx, marketId, existing))
    : null;
  const watch = { ...current, assetMismatch };
  const prior =
    typeof previous === 'object' && previous !== null ? (previous as Record<string, unknown>) : {};
  const fresh: Cause[] = [];
  const extra: ReconciliationFinding[] = [];
  if (assetMismatch && assetMismatch !== prior.assetMismatch) fresh.push('asset_mismatch');
  for (const key of Object.keys(causes) as (keyof typeof causes)[]) {
    const evidence = current[key];
    if (evidence === null || evidence === prior[key]) continue;
    const code = causes[key];
    fresh.push(code);
    extra.push({ code, expected: '0', actual: '1' });
  }
  const enabled =
    fresh.length > 0 &&
    (await getReleaseSetting(tx, RELEASE_SETTINGS, RECONCILIATION_AUTO_PAUSE_SETTING)).value ===
      true;
  return {
    watch,
    blocking: enabled ? extra : [],
    async notify(resultId: number, automaticPause: boolean) {
      for (const cause of fresh)
        await enqueueAdminAlert(tx, {
          type: 'reconciliation_watch',
          eventKey: `market:${marketId}:audit:${resultId}:${cause}`,
          urgency: 'urgent',
          params: { marketId, resultId: String(resultId), cause, automaticPause },
          ...(enabled ? {} : { recipients: [] }),
        });
    },
  };
}
