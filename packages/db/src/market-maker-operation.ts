import { runsM15Rules, type AdminMarketMakerOperation } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { readMarketMakerRiskSnapshot, type MarketMakerRiskSnapshot } from './market-maker-risk.js';
import type { MarketMakerRuntimeRow } from './market-maker-runtime.js';
import {
  marketMakerControls,
  marketMakerProtectionEvents,
  marketPauses,
  markets,
  reconciliationHolds,
  reconciliationResults,
} from './schema/index.js';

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
  observed: { marked?: boolean; validatedRiskKind?: MarketMakerRiskSnapshot['kind'] } = {},
): Promise<{ operation?: AdminMarketMakerOperation }> {
  if (!runtime) return {};
  const marked = observed.marked ?? runsM15Rules(await readMarketMakerConfig(tx, market.id));
  if (!marked) return {};
  if (!['open', 'paused'].includes(market.status) || market.closeAt <= asOf)
    return { operation: { state: 'ended', fault: null, trialRequired: false } };

  // 0073 permits a control-generation increment only for an applied control
  // or an actual stop on retry exhaustion. A late failed job can still append
  // a run, but cannot advance the generation. Never infer a stop from a run.
  const key = sql`${market.id}::uuid`;
  const [evidence] = await tx
    .select({
      held: ledgerHeldMarketSql(key),
      // The metrics read already checked the ledger before returning ready.
      assetsValid:
        observed.validatedRiskKind === undefined
          ? adminMakerAssetsValidSql(market.id)
          : sql<boolean>`${observed.validatedRiskKind === 'ready'}::boolean`,
      paused: sql<boolean>`exists(select 1 from ${marketPauses} p
      where p.market_id=${key} and p.reason='ledger_failure' and p.ended_at is null)`,
      ledgerIncident: sql<boolean>`exists(select 1 from ${marketPauses} p
      where p.market_id=${key} and p.reason='ledger_failure')
      or exists(select 1 from ${reconciliationHolds} h
        left join ${reconciliationResults} r on r.id=h.failure_result_id
        where h.market_id=${key} and (h.legacy_pause_id is not null
          or r.facts->>'status' in ('open','paused')))`,
      retryStop: sql<boolean>`${runtime.controlGeneration.toString()}::bigint >
      1+(select count(*) from ${marketMakerControls} c where c.market_id=${key})`,
      protected: sql<boolean>`coalesce((select e.state='protected' from ${marketMakerProtectionEvents} e
        where e.market_id=${key} order by e.id desc limit 1),false)`,
    })
    .from(markets)
    .where(eq(markets.id, market.id));
  if (!evidence) throw new Error('Market disappeared from the admin snapshot');
  const riskKind =
    observed.validatedRiskKind ?? (await readMarketMakerRiskSnapshot(tx, market.id)).kind;
  let fault: AdminMarketMakerOperation['fault'] = null;
  if (evidence.paused) fault = 'ledger_failure';
  else if (evidence.held) fault = 'ledger_hold';
  else if (riskKind !== 'ready' || !evidence.assetsValid) fault = 'assets';
  else if (!runtime.desiredEnabled && runtime.reason === 'retry_exhausted')
    fault = 'retry_exhausted';
  else if (runtime.state === 'error') fault = 'execution_failed';

  const trialRequired =
    evidence.protected ||
    evidence.retryStop ||
    evidence.ledgerIncident ||
    (fault !== null && fault !== 'execution_failed');
  const state =
    fault !== null
      ? 'fault'
      : !runtime.desiredEnabled
        ? 'manual_stop'
        : evidence.protected
          ? 'protected'
          : null;
  return { operation: { state, trialRequired, fault } };
}
