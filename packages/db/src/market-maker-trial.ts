import { MARKET_MAKER_STAGE_SETTINGS, runsM15Rules } from '@buddha/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import { isMarketMakerTypeSql } from './account-types.js';
import type { Db } from './client.js';
import { lockOrderHolders } from './contracts.js';
import { ledgerHeldMarketIds } from './ledger-held-markets.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { assertMarketMakerControlAdmin, MarketMakerControlError } from './market-maker-control.js';
import {
  trialExpansionSignal,
  writeProtectionBeforeClose,
} from './market-maker-protection-signals.js';
import { latestTrial } from './market-maker-trial-observation.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readMarketMakerStageSettings } from './market-maker-settings.js';
import { cancelOrder } from './order-cancel.js';
import {
  adminActions,
  fills,
  marketMakerLossWindows,
  marketMakerProtectionEvents,
  marketMakerRuntime,
  marketMakerTrialObservations,
  markets,
  releaseSettings,
} from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Keep all three required settings stable through commit. Missing rows cannot
 * authorize a trial even if a concurrent first decision inserts them later. */
async function trialStageReady(tx: Tx) {
  const keys = MARKET_MAKER_STAGE_SETTINGS.map(({ key }) => key);
  const locked = await tx
    .select({ key: releaseSettings.key })
    .from(releaseSettings)
    .where(inArray(releaseSettings.key, keys))
    .orderBy(releaseSettings.key)
    .for('share');
  return locked.length === keys.length && (await readMarketMakerStageSettings(tx)).kind === 'ready';
}

/** #420. One current administrator approves one incident. No control
 * request is manufactured and no treasury or inventory value is reset. */
type Decision = {
  marketId: string;
  adminId: string;
  baseVersion: number;
  baseControlGeneration: string;
  reason: string;
};
async function verifyTrialDecision(tx: Tx, input: Decision) {
  const { marketId, adminId, baseVersion, baseControlGeneration } = input;
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) throw new MarketMakerControlError('approval');
  await lockMarket(tx, marketId);
  await assertMarketMakerControlAdmin(tx, adminId);
  const [market] = await tx.select().from(markets).where(eq(markets.id, marketId)).for('update');
  if (!market) throw new MarketMakerControlError('not_found');
  if (market.status !== 'open') throw new MarketMakerControlError('state');
  if ((await ledgerHeldMarketIds(tx, [marketId])).has(marketId))
    throw new MarketMakerControlError('held');
  const config = await readMarketMakerConfig(tx, marketId);
  const runtime = await readMarketMakerRuntime(tx, marketId);
  if (!config || !runtime) throw new MarketMakerControlError('not_allocated');
  if (
    config.version !== baseVersion ||
    runtime.controlGeneration.toString() !== baseControlGeneration
  )
    throw new MarketMakerControlError('stale');
  // A failure before retry exhaustion hides the incident key but does not advance its generation.
  if (runtime.state === 'error') throw new MarketMakerControlError('state');
  if (!runsM15Rules(config) || config.trialCap === null || !(await trialStageReady(tx)))
    throw new MarketMakerControlError('settings');
  const risk = await readMarketMakerRiskSnapshot(tx, marketId);
  if (risk.kind !== 'ready') throw new MarketMakerControlError('assets');
  await lockOrderHolders(tx, marketId, [risk.ownerId]);
  const key = sql`${marketId}::uuid`;
  const [evidence] = await tx
    .select({
      key: sql<string | null>`public.market_maker_trial_incident(${key})`,
      count: sql<string>`public.market_maker_trial_fault_count(${key})::text`,
      valid: sql<boolean>`public.market_maker_control_assets_valid(${key})`,
      cursor: sql<string>`(select coalesce(max(${fills.id}),0)::text from ${fills}
        where ${fills.marketId}=${key}
        and (${isMarketMakerTypeSql(fills.incomingAccountType)} or ${isMarketMakerTypeSql(fills.restingAccountType)}))`,
    })
    .from(marketMakerRuntime)
    .where(eq(marketMakerRuntime.marketId, marketId));
  if (!evidence?.valid) throw new MarketMakerControlError('assets');
  return { runtime, config, market, evidence, risk, reason };
}

export async function approveMarketMakerTrial(tx: Tx, input: Decision & { incidentKey: string }) {
  const { marketId, adminId, incidentKey, baseVersion, baseControlGeneration } = input;
  const { runtime, config, market, evidence, risk, reason } = await verifyTrialDecision(tx, input);
  if (!evidence.key || evidence.key !== incidentKey) throw new MarketMakerControlError('stale');
  // No live quote may be silently reclassified as part of a new approval.
  for (const order of risk.liveOrders) {
    const result = await cancelOrder(tx, {
      ownerId: risk.ownerId,
      orderId: order.id,
      reason: 'by_owner',
    });
    if (result.kind !== 'cancelled') throw new MarketMakerControlError('assets');
  }
  const performedAt = await clockTimestamp(tx);
  if (market.closeAt <= performedAt) throw new MarketMakerControlError('close_passed');
  const generation = runtime.generation + 1n;
  const controlGeneration = runtime.controlGeneration + 1n;
  const [action] = await tx
    .insert(adminActions)
    .values({
      adminId,
      type: 'market_maker_trial_approve',
      targetType: 'market',
      targetId: marketId,
      payload: {
        baseVersion,
        baseControlGeneration,
        incidentKey,
        limitQty: config.trialCap,
        reason,
      },
      createdAt: performedAt,
    })
    .returning({ id: adminActions.id });
  const inserted = await writeProtectionBeforeClose(tx, marketId, 'event', (savepoint) =>
    savepoint.insert(marketMakerProtectionEvents).values({
      marketId,
      state: 'trial',
      reason: 'trial_approved',
      liquidityVersion: baseVersion,
      controlGeneration,
      trialActionId: action!.id,
      trialAfterFillId: BigInt(evidence.cursor),
      trialStartImbalance: risk.book.noQty - risk.book.yesQty,
      trialFaultCount: BigInt(evidence.count),
      trialGeneration: generation,
      createdAt: performedAt,
    }),
  );
  if (inserted === null) throw new MarketMakerControlError('close_passed');
  await applyTrialDecision(tx, marketId, generation, controlGeneration, performedAt);
  return { generation, bookChanged: risk.liveOrders.length > 0, performedAt };
}

/** M15-D23. Both approvals require a fresh crossing below and back above
 * the loss threshold. Keep holdings and directional history intact. */
async function applyTrialDecision(
  tx: Tx,
  marketId: string,
  generation: bigint,
  controlGeneration: bigint,
  performedAt: Date,
) {
  await tx.delete(marketMakerLossWindows).where(eq(marketMakerLossWindows.marketId, marketId));
  await tx
    .update(marketMakerRuntime)
    .set({
      controlGeneration,
      generation,
      desiredEnabled: true,
      state: 'waiting',
      reason: null,
      updatedAt: performedAt,
    })
    .where(eq(marketMakerRuntime.marketId, marketId));
}

/** #421. The last successful trial remains capped until this separate decision. */
export async function expandMarketMakerTrial(tx: Tx, input: Decision) {
  const { marketId, adminId, baseVersion, baseControlGeneration } = input;
  const { runtime, market, evidence, risk, reason } = await verifyTrialDecision(tx, input);
  const trial = await latestTrial(tx, marketId);
  if (
    evidence.key ||
    !runtime.desiredEnabled ||
    runtime.state === 'error' ||
    !trial?.window?.passedAt ||
    risk.trialRemainingQty === undefined
  )
    throw new MarketMakerControlError('state');
  const generation = runtime.generation + 1n,
    controlGeneration = runtime.controlGeneration + 1n;
  const [action] = await tx
    .insert(adminActions)
    .values({
      adminId,
      type: 'market_maker_trial_expand',
      targetType: 'market',
      targetId: marketId,
      payload: { baseVersion, baseControlGeneration, trialId: String(trial.id), reason },
    })
    .returning({ id: adminActions.id, performedAt: adminActions.createdAt });
  // 0120 stamps the decision after locking all signal inputs. A refusal
  // rolls back this audit insert along with the rest of the decision.
  const { performedAt } = action!;
  if (market.closeAt <= performedAt) throw new MarketMakerControlError('close_passed');
  if (await trialExpansionSignal(tx, marketId, risk.book, performedAt))
    throw new MarketMakerControlError('state');
  const expanded = await writeProtectionBeforeClose(tx, marketId, 'expansion', (savepoint) =>
    savepoint
      .update(marketMakerTrialObservations)
      .set({
        expansionActionId: action!.id,
        expansionGeneration: generation,
        expansionControlGeneration: controlGeneration,
      })
      .where(eq(marketMakerTrialObservations.trialId, trial.id)),
  );
  if (expanded === null) throw new MarketMakerControlError('close_passed');
  await applyTrialDecision(tx, marketId, generation, controlGeneration, performedAt);
  return { generation, bookChanged: false, performedAt };
}
