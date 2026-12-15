import { Inject, Injectable } from '@nestjs/common';
import {
  clockTimestamp,
  ledgerHeldMarketIds,
  readAdminMarketMakerOperation,
  marketMakerControlWindowOpen,
  readMarketMakerOpenAttempt,
  readMarketMakerRuntime,
  schema,
  type Db,
} from '@buddha/db';
import {
  isOrderIntakeOpen,
  MARKET_MAKER_STAGE_SETTINGS,
  marketMakerStageSettings,
  ORDER_ACCEPTING_SETTING,
  runsM15Rules,
  type AdminMarketMaker,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { readAdminMarketLiquidity } from '../markets/market-liquidity.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';

/** A SELECT-only snapshot. Reading a legacy/open market neither allocates nor creates a bot. */
@Injectable()
export class AdminMarketMakerService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: ReleaseSettingsService,
  ) {}

  get(marketId: string): Promise<AdminMarketMaker> {
    return this.db.transaction((tx) => this.readIn(tx, marketId), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  /** Same-transaction snapshot for control writes; SELECT only, including cleanup on damaged assets. */
  async readIn(
    tx: Parameters<Parameters<Db['transaction']>[0]>[0],
    marketId: string,
  ): Promise<AdminMarketMaker> {
    // The first DB read dates the snapshot, independent of HTTP completion.
    const asOf = await clockTimestamp(tx);
    const [market] = await tx.select().from(schema.markets).where(eq(schema.markets.id, marketId));
    if (!market) throw new AppError('NOT_FOUND', { message: 'Market not found' });
    const liquidity = await readAdminMarketLiquidity(tx, market);
    const runtime = await readMarketMakerRuntime(tx, marketId);
    const openAttempt = await readMarketMakerOpenAttempt(tx, marketId);
    const [recall] = await tx
      .select({
        terminalStatus: schema.marketMakerRecalls.terminalStatus,
        fundsAccountId: schema.marketMakerRecalls.fundsAccountId,
        amountCoin: schema.marketMakerRecalls.amountCoin,
        ledgerEntryId: schema.marketMakerRecalls.ledgerEntryId,
        completedAt: schema.marketMakerRecalls.completedAt,
      })
      .from(schema.marketMakerRecalls)
      .where(eq(schema.marketMakerRecalls.marketId, marketId));
    const [recallAttempt] = await tx
      .select()
      .from(schema.marketMakerRecallAttempts)
      .where(eq(schema.marketMakerRecallAttempts.marketId, marketId));
    // The three risk stages of ADR-0124 결정 4, from the one list of the keys whose 미정 holds the
    // bot (#410, ADR-0232 결정 6): no M15 key is read here.
    const [reduceAt, haltAt, reduceRatio] = MARKET_MAKER_STAGE_SETTINGS;
    const readings = {
      reduceAtBp: await this.settings.get(reduceAt, tx),
      haltAtBp: await this.settings.get(haltAt, tx),
      reduceRatioBp: await this.settings.get(reduceRatio, tx),
    };
    const stage = marketMakerStageSettings(readings);
    const intake = await this.settings.get(ORDER_ACCEPTING_SETTING, tx);
    const held = (await ledgerHeldMarketIds(tx, [marketId])).has(marketId);
    const blockers: AdminMarketMaker['readiness']['blockers'] = [];
    if (market.status !== 'open') blockers.push('market_not_open');
    if (held) blockers.push('ledger_hold');
    if (!liquidity.current) blockers.push('liquidity_missing');
    if (stage.kind === 'unavailable')
      blockers.push(
        stage.reason === 'undecided' ? 'risk_settings_missing' : 'risk_settings_invalid',
      );
    if (!isOrderIntakeOpen(intake)) blockers.push('intake_closed');
    if (!runtime) blockers.push('not_allocated');
    else if (!runtime.desiredEnabled) blockers.push('disabled');
    const { operation } = await readAdminMarketMakerOperation(tx, market, runtime, asOf, {
      marked: runsM15Rules(liquidity.current),
      cap: liquidity.current?.trialCap ?? null,
    });
    return {
      marketId,
      controlWindowOpen: marketMakerControlWindowOpen(market, asOf),
      ...(operation && { operation, operationAsOf: asOf.toISOString() }),
      config: liquidity.current,
      openedVersion: liquidity.openedVersion,
      runtime:
        runtime === null
          ? null
          : {
              desiredEnabled: runtime.desiredEnabled,
              controlGeneration: runtime.controlGeneration.toString(),
              generation: runtime.generation.toString(),
              completedGeneration: runtime.completedGeneration.toString(),
              state: runtime.state,
              reason: runtime.reason,
              lastConfigVersion: runtime.lastConfigVersion,
              lastAttemptAt: runtime.lastAttemptAt?.toISOString() ?? null,
              lastSuccessAt: runtime.lastSuccessAt?.toISOString() ?? null,
              lastFailureAt: runtime.lastFailureAt?.toISOString() ?? null,
              lastError: runtime.lastError,
              consecutiveFailures: runtime.consecutiveFailures,
              updatedAt: runtime.updatedAt.toISOString(),
            },
      stageSettings: { status: stage.kind === 'ready' ? 'ready' : stage.reason, ...readings },
      readiness: { blockers },
      recallAttempt: recallAttempt
        ? {
            attempts: recallAttempt.attempts,
            state: recallAttempt.state,
            reason: recallAttempt.reason as NonNullable<
              AdminMarketMaker['recallAttempt']
            >['reason'],
            lastAttemptAt: recallAttempt.lastAttemptAt.toISOString(),
            lastFailureAt: recallAttempt.lastFailureAt?.toISOString() ?? null,
            lastFailureReason: recallAttempt.lastFailureReason as NonNullable<
              AdminMarketMaker['recallAttempt']
            >['lastFailureReason'],
          }
        : null,
      recall: recall
        ? {
            status: 'completed',
            outcome:
              recall.fundsAccountId === null
                ? 'not_allocated'
                : recall.amountCoin === 0n
                  ? 'empty'
                  : 'transferred',
            terminalStatus: recall.terminalStatus,
            amountCoin: recall.amountCoin.toString(),
            ledgerEntryId: recall.ledgerEntryId?.toString() ?? null,
            completedAt: recall.completedAt.toISOString(),
          }
        : {
            status:
              market.status === 'settled' || market.status === 'cancelled' ? 'pending' : 'not_due',
          },
      lastOpenAttempt:
        openAttempt === null
          ? null
          : {
              lastAttemptAt: openAttempt.lastAttemptAt.toISOString(),
              reason: openAttempt.reason,
              requiredCoin: openAttempt.requiredCoin?.toString() ?? null,
              availableCoin: openAttempt.availableCoin?.toString() ?? null,
              liquidityVersion: openAttempt.liquidityVersion,
              succeededAt: openAttempt.succeededAt?.toISOString() ?? null,
            },
    };
  }
}
