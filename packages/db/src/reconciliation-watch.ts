import {
  RECONCILIATION_AUTO_PAUSE_SETTING,
  RELEASE_SETTINGS,
  type ReconciliationFinding,
} from '@buddha/shared';
import { enqueueAdminAlert } from './admin-alerts.js';
import type { Db } from './client.js';
import {
  watchAssets,
  watchSignature,
  readPriorMakerWatch,
  readMakerWatch,
  isSettlementWatchFinding,
} from './maker-watch.js';
import { readSettlementWatch } from './settlement-watch.js';
import { getReleaseSetting } from './release-settings.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const causes = {
  postCloseFill: 'post_close_fill',
  duplicateStrategy: 'duplicate_active_strategy',
  duplicatePayout: 'duplicate_payout',
} as const;
type Cause = (typeof causes)[keyof typeof causes] | 'asset_mismatch';

// An append-only evidence marker is "largest record id:total count".
// Sequence gaps and out-of-order commits do not affect the count.
const incidentCount = (marker: string | null | undefined) =>
  marker == null ? 0n : BigInt(marker.slice(marker.lastIndexOf(':') + 1));

export async function readAutoPausePolicy(tx: Tx) {
  return (
    (await getReleaseSetting(tx, RELEASE_SETTINGS, RECONCILIATION_AUTO_PAUSE_SETTING)).value ===
    true
  );
}

// Other details can start with a text holder ID, even one matching
// the collateral account's numeric ID.
const accountFindings = new Set<ReconciliationFinding['code']>([
  'balance_missing',
  'account_balance',
  'account_ledger_copy',
  'coin_lock',
  'negative_coin',
]);

// Classify only the differences that actually triggered this audit's
// alert. A previous watch alone cannot reveal an intervening repair by an
// older worker. Keep category names, not holder IDs or balances, here.
export function freshAssetCategories(
  findings: readonly ReconciliationFinding[],
  collateralId?: number,
) {
  const names = new Set<'asset' | 'settlement' | 'collateral'>();
  for (const f of findings) {
    if (
      isSettlementWatchFinding(f) ||
      [
        'settlement_books',
        'unexpected_settlement_records',
        'settled_live_orders',
        'duplicate_payout',
      ].includes(f.code)
    ) {
      names.add('settlement');
    } else if (
      f.code.startsWith('pair_') ||
      (collateralId !== undefined &&
        accountFindings.has(f.code) &&
        f.detail?.split(':')[0] === String(collateralId))
    ) {
      names.add('collateral');
    } else names.add('asset');
  }
  return [...names].sort();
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
  enabled: boolean,
  earlyPayout: boolean,
) {
  const current = await readMakerWatch(tx, marketId, at);
  const prior = await readPriorMakerWatch(tx, marketId);
  // The same unmatched payout can first appear before SETTLING. Observe
  // its immutable identity throughout, even when a legacy gap is suppressed.
  const settlement =
    earlyPayout || existing.some((f) => f.code === 'settlement_books')
      ? await readSettlementWatch(tx, marketId)
      : [];
  const { active, baseline, known } = await watchAssets(
    tx,
    marketId,
    [...existing, ...settlement],
    prior,
  );
  const assets = [...new Set(active.map(watchSignature))].sort();
  // Keep every measured discrepancy, including the payout entry identity,
  // even if the legacy hold carries only the first settlement error.
  const watch = { ...current, assets, baseline, ...(settlement.length ? { settlement } : {}) };
  const fresh: Cause[] = [];
  const extra: ReconciliationFinding[] = [];
  const freshAssets = active.filter((f) => !known.has(watchSignature(f)));
  if (freshAssets.length) fresh.push('asset_mismatch');
  // The credit's identity is independent of any aggregate collateral gap.
  if (earlyPayout)
    extra.push(
      ...freshAssets.filter(
        (f) => f.code === 'pair_ledger' && f.detail?.startsWith('settlement:payout:'),
      ),
    );
  for (const key of Object.keys(causes) as (keyof typeof causes)[]) {
    const evidence = current[key];
    if (evidence === null || evidence === prior?.[key]) continue;
    const code = causes[key];
    fresh.push(code);
    extra.push({
      code,
      expected: '0',
      actual: String(incidentCount(evidence) - incidentCount(prior?.[key])),
    });
  }
  return {
    watch,
    freshAssets,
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
