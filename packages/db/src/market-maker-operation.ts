import {
  marketMakerProtectionSignalSchema,
  trialLiveQty,
  type AdminMarketMakerOperation,
  type MarketMakerProtectionReason,
} from '@buddha/shared';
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
    cap?: number;
    snapshot?: MarketMakerRiskSnapshot;
    validatedRiskKind?: MarketMakerRiskSnapshot['kind'];
  } = {},
): Promise<AdminMarketMakerOperation> {
  const idle: AdminMarketMakerOperation = {
    state: null,
    fault: null,
    trialRequired: false,
    trialCapLocked: false,
    incidentKey: null,
    protection: null,
    trial: null,
  };
  if (!runtime) return idle;
  if (!['open', 'paused'].includes(market.status) || market.closeAt <= asOf)
    return { ...idle, state: 'ended' };
  const cap = observed.cap ?? (await readMarketMakerConfig(tx, market.id))?.trialCap ?? null;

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
      latest: sql<{
        state: 'protected' | 'trial';
        reason: MarketMakerProtectionReason;
        at: string;
        signal: unknown;
      } | null>`(select jsonb_build_object('state',e.state,'reason',e.reason,'signal',e.signal,
          'at',extract(epoch from e.created_at)*1000) from ${marketMakerProtectionEvents} e
        where e.market_id=${key} order by e.id desc limit 1)`,
    })
    .from(markets)
    .where(eq(markets.id, market.id));
  if (!evidence) throw new Error('Market disappeared from the admin snapshot');
  const risk = observed.snapshot ?? (await readMarketMakerRiskSnapshot(tx, market.id));
  const activeTrial =
    evidence.latest?.state === 'trial' &&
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
        : evidence.latest?.state === 'protected'
          ? 'protected'
          : activeTrial
            ? 'trial'
            : null;
  const operation: AdminMarketMakerOperation = {
    ...idle,
    state,
    trialRequired,
    fault,
    trialCapLocked: evidence.trialCapLocked,
  };
  if (evidence.latest?.state === 'protected')
    operation.protection = {
      reason: evidence.latest.reason,
      enteredAt: new Date(Number(evidence.latest.at)).toISOString(),
      signal: marketMakerProtectionSignalSchema.parse(evidence.latest.signal),
    };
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
      observation,
      limitQty: cap,
      filledQty: cap - risk.trialRemainingQty,
      liveQty,
      remainingQty: Math.max(0, risk.trialRemainingQty - liveQty),
    };
  }
  return operation;
}
