import {
  MARKET_MAKER_CONTROL_KIND,
  MARKET_MAKER_OPERATION_KIND,
  MARKET_MAKER_STAGE_SETTINGS,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  approvalReasonSchema,
  MAX_COIN_AMOUNT,
  runsM15Rules,
  marketLiquiditySettingsInputSchema,
  marketMakerControlChangeSchema,
  marketMakerControlPayloadSchema,
  marketMakerDemandSnapshotSchema,
  marketMakerSettingsChangeSchema,
  marketMakerSettingsGroup,
  type ApplyMarketMakerSettingsBody,
  type MarketMakerControlPayload,
  type RequestMarketMakerControlBody,
  type MARKET_MAKER_CONTROL_REFUSALS,
} from '@buddha/shared';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { findLedgerAccount, lockLedgerAccounts, recordLedgerEntry } from './ledger.js';
import { ledgerHeldMarketIds } from './ledger-held-markets.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readMarketMakerStageSettings } from './market-maker-settings.js';
import { readAdminTreasurySnapshot } from './treasury-snapshot.js';
import { cancelOrder, prepareMakerOrderStop } from './order-cancel.js';
import { checkMarketMakerBudget } from './market-maker-budget.js';
import { runMarketReconciliation } from './reconciliation-audit.js';
import {
  adminActions,
  releaseSettings,
  approvalRequests,
  balances,
  marketLiquidityVersions,
  marketMakerControls,
  marketMakerProtectionEvents,
  marketMakerRuntime,
  marketMakerTrialObservations,
  markets,
  profiles,
} from './schema/index.js';
import { clockTimestamp, lockAdminRoles, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type MarketMakerControlRow = typeof marketMakerControls.$inferSelect;
export class MarketMakerControlError extends Error {
  readonly code: (typeof MARKET_MAKER_CONTROL_REFUSALS)[number];
  constructor(code: MarketMakerControlError['code']) {
    super(`Market maker control: ${code}`);
    this.name = 'MarketMakerControlError';
    this.code = code;
  }
}
const refuse = (code: MarketMakerControlError['code']): never => {
  throw new MarketMakerControlError(code);
};

export async function assertMarketMakerControlAdmin(tx: Tx, actorId: string): Promise<void> {
  await lockAdminRoles(tx, 'shared');
  const [actor] = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(eq(profiles.userId, actorId), eq(profiles.role, 'admin'), isNull(profiles.closedAt)),
    );
  if (!actor) refuse('approval');
}
const configWire = (c: NonNullable<Awaited<ReturnType<typeof readMarketMakerConfig>>>) => ({
  budgetCoin: c.budgetCoin.toString(),
  maxLossCoin: c.maxLossCoin.toString(),
  b: c.b,
  levels: c.levels,
  quantity: c.quantity,
  safetyTicks: c.safetyTicks,
});

async function context(
  tx: Tx,
  marketId: string,
  payload: Pick<MarketMakerControlPayload, 'baseVersion' | 'baseControlGeneration' | 'change'>,
) {
  await lockMarket(tx, marketId);
  const [market] = await tx.select().from(markets).where(eq(markets.id, marketId)).for('update');
  if (!market) return refuse('not_found');
  const config = await readMarketMakerConfig(tx, marketId);
  const runtime = await readMarketMakerRuntime(tx, marketId);
  if (!config || !runtime || market.openedLiquidityVersion === null) return refuse('not_allocated');
  if (
    config.version !== payload.baseVersion ||
    runtime.controlGeneration.toString() !== payload.baseControlGeneration
  )
    refuse('stale');
  const action = payload.change.action;
  if (
    market.status !== 'open' &&
    !(market.status === 'paused' && (action === 'stop' || action === 'settings'))
  )
    refuse('state');
  if ((await ledgerHeldMarketIds(tx, [marketId])).has(marketId)) refuse('held');
  if (market.closeAt <= (await clockTimestamp(tx))) refuse('close_passed');
  if (action === 'resume' && runsM15Rules(config)) {
    const [pending] = await tx
      .select({
        incident: sql<string | null>`public.market_maker_trial_incident(${marketId}::uuid)`,
      })
      .from(marketMakerRuntime)
      .where(eq(marketMakerRuntime.marketId, marketId));
    if (pending?.incident) refuse('state');
  }
  if (
    (action === 'stop' && !runtime.desiredEnabled) ||
    (action === 'resume' && runtime.desiredEnabled)
  )
    refuse('unchanged');
  const terms = configWire(config);
  const caps = {
    supplyIncreaseCap: config.supplyIncreaseCap,
    supplyDecreaseCap: config.supplyDecreaseCap,
    trialCap: config.trialCap,
  };
  if (payload.change.action === 'settings') {
    const checked = marketMakerSettingsChangeSchema.safeParse(payload.change);
    if (!checked.success) return refuse('settings');
    const { b, supplyIncreaseCap, supplyDecreaseCap, trialCap, ...volume } = checked.data.settings;
    Object.assign(terms, volume);
    if (b !== undefined) terms.b = b;
    if (supplyIncreaseCap !== undefined || supplyDecreaseCap !== undefined) {
      if (
        !runsM15Rules(config) ||
        supplyIncreaseCap === undefined ||
        supplyDecreaseCap === undefined
      )
        return refuse('settings');
      caps.supplyIncreaseCap = supplyIncreaseCap;
      caps.supplyDecreaseCap = supplyDecreaseCap;
    }
    if (trialCap !== undefined) {
      if (!runsM15Rules(config)) return refuse('settings');
      caps.trialCap = trialCap;
    }
  }
  if (payload.change.action === 'increase')
    terms.budgetCoin = (config.budgetCoin + BigInt(payload.change.additionalCoin)).toString();
  const parsed = marketLiquiditySettingsInputSchema.safeParse(terms);
  if (!parsed.success) return refuse('settings');
  const next = { ...parsed.data, ...caps };
  if (action === 'settings') {
    const group = marketMakerSettingsGroup(config, next);
    if (group === 'unchanged') refuse('unchanged');
    if (group === 'mixed') refuse('mixed_settings');
    if (group === 'sensitivity' && market.status !== 'paused') refuse('pause_required');
    if (next.trialCap !== config.trialCap) {
      // Keep the latest trial's signed fill history tied to the approved cap
      // through a manual stop, observation pass or return to protection.
      const event = marketMakerProtectionEvents;
      const observation = marketMakerTrialObservations;
      const [latest] = await tx
        .select({ expansion: observation.expansionActionId })
        .from(event)
        .leftJoin(observation, eq(observation.trialId, event.id))
        .where(and(eq(event.marketId, marketId), eq(event.state, 'trial')))
        .orderBy(desc(event.id))
        .limit(1);
      if (latest?.expansion === null) refuse('trial_locked');
    }
  }
  return { market, config, runtime, next };
}

/** Captures evidence under the market lock; no numeric demand threshold or personal snapshot. */
export async function prepareMarketMakerControlRequest(
  tx: Tx,
  marketId: string,
  actorId: string,
  body: RequestMarketMakerControlBody | ApplyMarketMakerSettingsBody,
): Promise<MarketMakerControlPayload> {
  await lockMarket(tx, marketId);
  await assertMarketMakerControlAdmin(tx, actorId);
  const { config, runtime } = await context(tx, marketId, body);
  const change =
    body.change.action === 'increase'
      ? {
          ...body.change,
          demand: {
            ...body.change.demand,
            from: new Date(body.change.demand.from).toISOString(),
            to: new Date(body.change.demand.to).toISOString(),
          },
        }
      : body.change;
  let demandSnapshot: MarketMakerControlPayload['demandSnapshot'] = null;
  if (change.action === 'increase') {
    const at = await clockTimestamp(tx);
    const { from, to } = change.demand;
    if (new Date(to) > at) refuse('settings');
    const { rows } = await tx.execute<{ snapshot: unknown }>(
      sql`SELECT market_maker_demand_snapshot(${marketId}::uuid, ${from}::timestamptz, ${to}::timestamptz, ${at.toISOString()}::timestamptz, NULL) AS snapshot`,
    );
    demandSnapshot = marketMakerDemandSnapshotSchema.parse(rows[0]?.snapshot);
  }
  return marketMakerControlPayloadSchema.parse({
    baseVersion: body.baseVersion,
    baseControlGeneration: body.baseControlGeneration,
    change,
    beforeConfig: configWire(config),
    beforeDesiredEnabled: runtime.desiredEnabled,
    demandSnapshot,
  });
}

/** Complete asset lock set BEFORE the approval row. Missing allocated assets never get made. */
export async function lockMarketMakerControl(
  tx: Tx,
  marketId: string,
  payload: MarketMakerControlPayload,
) {
  const current = await context(tx, marketId, payload);
  if (payload.change.action === 'resume') {
    // A stopped bot can have no orders for the global stop to lock. Hold the
    // three stage rows in key order through execution, as trial approval does.
    // A missing row cannot become a valid unlocked input during the read.
    const keys = MARKET_MAKER_STAGE_SETTINGS.map(({ key }) => key);
    const locked = await tx
      .select({ key: releaseSettings.key })
      .from(releaseSettings)
      .where(inArray(releaseSettings.key, keys))
      .orderBy(releaseSettings.key)
      .for('share');
    if (locked.length !== keys.length || (await readMarketMakerStageSettings(tx)).kind !== 'ready')
      refuse('settings');
  }
  const collateral = await findLedgerAccount(tx, { kind: 'market_collateral', marketId });
  const refs = [
    { kind: 'market_maker_funds' as const, marketId },
    ...(collateral ? [{ kind: 'market_collateral' as const, marketId }] : []),
  ];
  const all =
    payload.change.action === 'increase' ? [...refs, { kind: 'treasury' as const }] : refs;
  for (const ref of all) {
    const account = await findLedgerAccount(tx, ref);
    if (!account) refuse(ref.kind === 'treasury' ? 'treasury' : 'assets');
    const [balance] = await tx
      .select({ id: balances.accountId })
      .from(balances)
      .where(eq(balances.accountId, account!.id));
    if (!balance) refuse(ref.kind === 'treasury' ? 'treasury' : 'assets');
  }
  await lockLedgerAccounts(tx, all);
  const risk = await readMarketMakerRiskSnapshot(tx, marketId);
  if (risk.kind !== 'ready') return refuse('assets');
  const { rows } = await tx.execute<{ valid: boolean }>(
    sql`SELECT market_maker_control_assets_valid(${marketId}::uuid) AS valid`,
  );
  if (!rows[0]?.valid) refuse('assets');
  if (payload.change.action === 'increase') {
    const treasury = await readAdminTreasurySnapshot(tx);
    if (treasury.status !== 'ready' || treasury.availableCoin === null) return refuse('treasury');
    const delta = BigInt(payload.change.additionalCoin);
    if (await checkMarketMakerBudget(tx, 'increase', delta)) refuse('allocation_limit');
    if (BigInt(treasury.availableCoin) < delta) refuse('insufficient_treasury');
    if (risk.book.coin + delta > MAX_COIN_AMOUNT) refuse('capacity');
  }
  // Last lock may have waited beyond close; neither the payload nor process time can extend it.
  await context(tx, marketId, payload);
  return { ...current, risk };
}

/** Same transaction as ApprovalService.approve. SQL independently binds every economic effect. */
export async function applyMarketMakerControl(tx: Tx, input: { approvalId: string }) {
  const [identity] = await tx
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, input.approvalId));
  if (
    !identity ||
    (identity.kind !== MARKET_MAKER_CONTROL_KIND &&
      identity.kind !== MARKET_MAKER_OPERATION_KIND) ||
    identity.targetType !== 'market' ||
    !identity.targetId
  )
    return refuse('not_found');
  const marketId = identity.targetId;
  await lockMarket(tx, marketId);
  await lockAdminRoles(tx, 'shared');
  const [prior] = await tx
    .select()
    .from(marketMakerControls)
    .where(eq(marketMakerControls.approvalId, input.approvalId));
  if (prior)
    return {
      outcome: 'duplicate' as const,
      execution: prior,
      cancelledOrderIds: [] as string[],
      generation: prior.afterGeneration,
      bookChanged: false,
      refreshRequested: false,
    };
  const payload = marketMakerControlPayloadSchema.parse(identity.payload);
  const immediate = identity.kind === MARKET_MAKER_OPERATION_KIND;
  if (
    immediate
      ? payload.change.action === 'increase'
      : !marketMakerControlChangeSchema.safeParse(payload.change).success
  )
    return refuse('approval');
  const current = await lockMarketMakerControl(tx, marketId, payload);
  const [approval] = await tx
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, input.approvalId))
    .for('update');
  if (
    !approval ||
    approval.status !== 'approved' ||
    !approval.decidedBy ||
    (approval.decidedBy === approval.requestedBy) !== immediate
  )
    return refuse('approval');
  const admins = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(
        inArray(profiles.userId, [approval.requestedBy, approval.decidedBy]),
        eq(profiles.role, 'admin'),
        isNull(profiles.closedAt),
      ),
    );
  if (admins.length !== (immediate ? 1 : 2)) refuse('requester');
  if (
    JSON.stringify(payload.beforeConfig) !== JSON.stringify(configWire(current.config)) ||
    payload.beforeDesiredEnabled !== current.runtime.desiredEnabled
  )
    refuse('stale');
  const action = payload.change.action;
  const changesVersion = action === 'settings' || action === 'increase';
  const cancelledOrderIds: string[] = [];
  if (action === 'stop' || changesVersion) {
    for (const order of current.risk.liveOrders) {
      const result = await cancelOrder(tx, {
        ownerId: current.risk.ownerId,
        orderId: order.id,
        reason: 'by_owner',
      });
      if (result.kind !== 'cancelled') refuse('assets');
      cancelledOrderIds.push(order.id);
    }
  }
  if (changesVersion) {
    // Keep the old version in effect through cancellation and reconciliation.
    // Any failure rolls back both the control and the release of its locks.
    const checked = await runMarketReconciliation(tx, marketId, {
      source: 'manual',
      actorId: approval.decidedBy,
    });
    if (!checked.result.passed || checked.hold) refuse('reconciliation');
  }
  const at = await clockTimestamp(tx);
  if (at >= current.market.closeAt) refuse('close_passed');
  let ledgerEntryId: number | null = null;
  if (payload.change.action === 'increase') {
    const transfer = await recordLedgerEntry(tx, {
      type: 'BOT_ALLOCATION',
      from: { kind: 'treasury' },
      to: { kind: 'market_maker_funds', marketId },
      marketId,
      amountCoin: BigInt(payload.change.additionalCoin),
      refType: 'approval_request',
      refId: approval.id,
      idempotencyKey: approval.id,
      at,
    });
    if (transfer.outcome !== 'recorded') return refuse('approval');
    ledgerEntryId = transfer.entry.id;
  }
  const nextVersion = current.config.version + (changesVersion ? 1 : 0);
  const desiredEnabled =
    action === 'stop' ? false : action === 'resume' ? true : current.runtime.desiredEnabled;
  const [execution] = await tx
    .insert(marketMakerControls)
    .values({
      approvalId: approval.id,
      marketId,
      action,
      requestedBy: approval.requestedBy,
      approvedBy: approval.decidedBy,
      beforeVersion: current.config.version,
      afterVersion: nextVersion,
      beforeControlGeneration: current.runtime.controlGeneration,
      afterControlGeneration: current.runtime.controlGeneration + 1n,
      beforeGeneration: current.runtime.generation,
      afterGeneration: current.runtime.generation + 1n,
      beforeDesiredEnabled: current.runtime.desiredEnabled,
      afterDesiredEnabled: desiredEnabled,
      additionalCoin:
        payload.change.action === 'increase' ? BigInt(payload.change.additionalCoin) : null,
      ledgerEntryId,
      performedAt: at,
      appliedTxid: sql`pg_current_xact_id()::text`,
    })
    .returning();
  if (changesVersion) {
    await tx.insert(marketLiquidityVersions).values({
      marketId,
      version: nextVersion,
      ...current.next,
      // Every control keeps the M15 운영 규칙 표시 the market opened with.
      m15Rules: current.config.m15Rules,
      createdBy: approval.decidedBy,
      reason: approval.decisionReason!,
      createdAt: at,
    });
    await tx
      .update(markets)
      .set({ currentLiquidityVersion: nextVersion, updatedAt: sql`${markets.updatedAt}` })
      .where(eq(markets.id, marketId));
  }
  await tx
    .update(marketMakerRuntime)
    .set({
      desiredEnabled,
      controlGeneration: current.runtime.controlGeneration + 1n,
      normalDueAt: null,
      generation: current.runtime.generation + 1n,
      state: desiredEnabled ? 'waiting' : 'stopped',
      reason:
        action === 'stop' ? 'operator_stopped' : desiredEnabled ? null : current.runtime.reason,
      updatedAt: at,
    })
    .where(eq(marketMakerRuntime.marketId, marketId));
  return {
    outcome: 'applied' as const,
    execution: execution!,
    cancelledOrderIds,
    generation: current.runtime.generation + 1n,
    bookChanged: cancelledOrderIds.length > 0 || action === 'settings' || action === 'resume',
    refreshRequested: action !== 'stop',
  };
}

/** #422. Cycles take the shared side before any market lock. Waiting for
 * active cycles here covers markets without a quote when the button was
 * pressed. A later cycle reads the undecided stage before posting. */
export async function stopAllMarketMakerOrders(
  tx: Tx,
  adminId: string,
  reason: string,
  stop: () => Promise<void>,
) {
  const checked = approvalReasonSchema.parse(reason);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:bot_supply'), 1)`);
  const endOrders = await prepareMakerOrderStop(tx);
  await assertMarketMakerControlAdmin(tx, adminId);
  await stop();
  const [stage] = await tx
    .select({ status: releaseSettings.status })
    .from(releaseSettings)
    .where(eq(releaseSettings.key, MARKET_MAKER_HALT_AT_BP_SETTING.key))
    .for('share');
  if (stage && stage.status !== 'undecided') return refuse('settings');
  const performedAt = await clockTimestamp(tx);
  const { changedMarketIds, heldMarkets, cancelledOrders } = await endOrders(performedAt);
  const refreshes: { marketId: string; generation: bigint }[] = [];
  if (changedMarketIds.length) {
    refreshes.push(
      ...(await tx
        .update(marketMakerRuntime)
        .set({
          generation: sql`${marketMakerRuntime.generation}+1`,
          normalDueAt: null,
          updatedAt: performedAt,
        })
        .where(inArray(marketMakerRuntime.marketId, changedMarketIds))
        .returning({
          marketId: marketMakerRuntime.marketId,
          generation: marketMakerRuntime.generation,
        })),
    );
  }
  const counts = {
    stoppedMarkets: changedMarketIds.length,
    cancelledOrders,
    heldMarkets,
  };
  await tx.insert(adminActions).values({
    adminId,
    type: 'market_maker_stop_all',
    targetType: 'release_setting',
    targetId: MARKET_MAKER_HALT_AT_BP_SETTING.key,
    payload: { reason: checked, ...counts },
    createdAt: performedAt,
  });
  return { ...counts, changedMarketIds, performedAt, refreshes };
}
