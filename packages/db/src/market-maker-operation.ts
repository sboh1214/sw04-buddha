import { runsM15Rules, trialLiveQty, type AdminMarketMakerOperation } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { readMarketMakerRiskSnapshot, type MarketMakerRiskSnapshot } from './market-maker-risk.js';
import { trialObservation } from './market-maker-trial-observation.js';
import { trialCapLockedSql } from './market-maker-trial-risk.js';
import type { MarketMakerRuntimeRow } from './market-maker-runtime.js';
import { marketMakerProtectionEvents, marketPauses, markets } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Market = Pick<typeof markets.$inferSelect, 'id' | 'status' | 'closeAt'>;

/** The matching checks alone cannot detect the two mutable balances
 * drifting together. Use the control's immutable proof on both admin reads. */
export function adminMakerAssetsValidSql(marketId: string) {
  return sql<boolean>`public.market_maker_control_assets_valid(${marketId}::uuid)`;
}

/** #418. The three admin reads share one interpretation. Never expose this
 * through the public price/depth readers. An ordinary wait is a runtime
 * observation, not a manual stop or a protection transition. */
export async function readAdminMarketMakerOperation(
  tx: Tx,
  market: Market,
  runtime: MarketMakerRuntimeRow | null,
  asOf: Date,
  observed: {
    marked?: boolean;
    cap?: number | null;
    snapshot?: MarketMakerRiskSnapshot;
    validatedRiskKind?: MarketMakerRiskSnapshot['kind'];
  } = {},
): Promise<{ operation?: AdminMarketMakerOperation }> {
  if (!runtime) return {};
  const config =
    observed.marked === undefined ? await readMarketMakerConfig(tx, market.id) : undefined;
  const marked = observed.marked ?? runsM15Rules(config ?? null);
  const cap = observed.cap ?? config?.trialCap ?? null;
  if (!marked) return {};
  if (!['open', 'paused'].includes(market.status) || market.closeAt <= asOf)
    return { operation: { state: 'ended', fault: null, trialRequired: false } };

  const key = sql`${market.id}::uuid`;
  const [evidence] = await tx
    .select({
      held: ledgerHeldMarketSql(key),
      trialCapLocked: trialCapLockedSql(market.id),
      // The metrics read already checked the ledger before returning ready.
      assetsValid:
        observed.validatedRiskKind === undefined
          ? adminMakerAssetsValidSql(market.id)
          : sql<boolean>`${observed.validatedRiskKind === 'ready'}::boolean`,
      paused: sql<boolean>`exists(select 1 from ${marketPauses} p
      where p.market_id=${key} and p.reason='ledger_failure' and p.ended_at is null)`,
      incidentKey: sql<string | null>`public.market_maker_trial_incident(${key})`,
      latest: sql<string | null>`(select e.state from ${marketMakerProtectionEvents} e
        where e.market_id=${key} order by e.id desc limit 1)`,
    })
    .from(markets)
    .where(eq(markets.id, market.id));
  if (!evidence) throw new Error('Market disappeared from the admin snapshot');
  const risk = observed.snapshot ?? (await readMarketMakerRiskSnapshot(tx, market.id));
  const activeTrial =
    evidence.latest === 'trial' &&
    !evidence.incidentKey &&
    risk.kind === 'ready' &&
    risk.trialRemainingQty !== undefined;
  const riskKind = observed.validatedRiskKind ?? risk.kind;
  let fault: AdminMarketMakerOperation['fault'] = null;
  if (evidence.paused) fault = 'ledger_failure';
  else if (evidence.held) fault = 'ledger_hold';
  else if (riskKind !== 'ready' || !evidence.assetsValid) fault = 'assets';
  else if (!runtime.desiredEnabled && runtime.reason === 'retry_exhausted')
    fault = 'retry_exhausted';
  else if (runtime.state === 'error') fault = 'execution_failed';

  const trialRequired = !!evidence.incidentKey || (fault !== null && fault !== 'execution_failed');
  const state =
    fault !== null
      ? 'fault'
      : !runtime.desiredEnabled
        ? 'manual_stop'
        : evidence.latest === 'protected'
          ? 'protected'
          : activeTrial
            ? 'trial'
            : null;
  const operation: AdminMarketMakerOperation = { state, trialRequired, fault };
  if (evidence.trialCapLocked) operation.trialCapLocked = true;
  if (
    market.status === 'open' &&
    cap !== null &&
    evidence.incidentKey &&
    (fault === null || fault === 'retry_exhausted')
  ) {
    operation.incidentKey = evidence.incidentKey;
  }
  if (
    activeTrial &&
    cap !== null &&
    riskKind === 'ready' &&
    risk.kind === 'ready' &&
    risk.trialRemainingQty !== undefined
  ) {
    const liveQty = trialLiveQty(risk.book, risk.liveOrders);
    const observation = await trialObservation(tx, market.id, asOf);
    operation.trial = {
      ...(observation ? { observation } : {}),
      limitQty: cap,
      filledQty: cap - risk.trialRemainingQty,
      liveQty,
      remainingQty: Math.max(0, risk.trialRemainingQty - liveQty),
    };
  }
  return { operation };
}
