import { Inject, Injectable } from '@nestjs/common';
import { type Db } from '@buddha/db';
import {
  LEAD_CLOSE_GAP_SETTING,
  PRICE_PROTECTION_TICKS_SETTING,
  SEED_OPENING_CHUNK_MAX,
  SEED_OPENING_MIN_CLOSE_LEAD_MS,
  SEED_OPENING_NOT_IN_BATCH,
  SEED_OPENING_OTHER_ADMIN_BATCH,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_VALIDATION_WARNING_CHECKS,
  OPEN_ITEMS,
  WARNING_REASON_REQUIRED,
  recordedContentVersion,
  type AdminSeedOpening,
  type AdminSeedOpeningCandidate,
  type AdminSeedOpeningReview,
  type ApproveSeedOpeningBody,
  type CursorQuery,
  type MarketValidationCheck,
  type OpenItem,
  type PrepareSeedOpeningBody,
  type SeedOpeningApproveAnswer,
  type SeedOpeningApproveResult,
  type SeedOpeningCandidatesQuery,
  type SeedOpeningError,
  type SeedOpeningPrepareAnswer,
  type SeedOpeningPrepareResult,
  type SeedOpeningQuery,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';
import { type Page } from '../wallet/wallet.service.js';
import { fieldError } from './market-item-rules.js';
import { MarketAdminService } from './market-admin.service.js';
import { SOURCE_PROBE, probeUrls, type SourceProbe } from './review-evidence.js';
import {
  listSeedOpeningReviews,
  otherBatchPreparer,
  pageSeedOpeningMarkets,
  readSeedOpeningBatches,
  readSeedOpeningMarkets,
  readSeedOpeningRequest,
  seedChunkUrls,
  seedOpeningWaitReason,
  type SeedOpeningMarket,
} from './seed-opening.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * A refusal for one market of a chunk, as the single route would have answered it (`code`, the
 * first detail's field and message, and for OPEN_ITEMS_MISSING every missing item its details
 * name — one detail per item, `openItemsMissing`), or null for anything but a refusal: an INTERNAL
 * or any other 5xx is a broken invariant, which the chunk does not swallow — the request fails,
 * the markets done before it stay done, and a rerun finds them `already_prepared` or
 * `already_approved`.
 */
function refusalOf(
  error: unknown,
): { error: SeedOpeningError; warnings?: MarketValidationCheck[] } | null {
  if (!(error instanceof AppError) || error.status >= 500) return null;
  const details = Array.isArray(error.details)
    ? (error.details as { path?: unknown[]; message?: unknown }[])
    : [];
  const [detail] = details;
  const field = detail?.path?.[0];
  const refusal: SeedOpeningError = {
    code: error.code,
    field: typeof field === 'string' ? field : null,
    reason: typeof detail?.message === 'string' ? detail.message : null,
    missingItems:
      error.code === 'OPEN_ITEMS_MISSING'
        ? details.flatMap(({ path }) => {
            const item = path?.[0];
            return isOpenItem(item) ? [item] : [];
          })
        : [],
  };
  // Approval rolls back the run. Only the single approval's validation details describe
  // what just failed. A fresh GET may still show a successful probe from submission.
  if (
    refusal.code !== 'VALIDATION_ERROR' ||
    refusal.field !== 'warningReason' ||
    refusal.reason !== WARNING_REASON_REQUIRED
  )
    return { error: refusal };
  const warnings: MarketValidationCheck[] = [];
  for (const check of MARKET_VALIDATION_WARNING_CHECKS) {
    const finding = details.find(({ path }) => path?.[0] === 'validation' && path[1] === check);
    if (typeof finding?.message !== 'string' || !finding.message) continue;
    warnings.push({
      check,
      severity: 'warning',
      passed: false,
      details: finding.message.split(', '),
    });
  }
  return warnings.length ? { error: refusal, warnings } : { error: refusal };
}

function isOpenItem(value: unknown): value is OpenItem {
  return (OPEN_ITEMS as readonly unknown[]).includes(value);
}

/**
 * 시드 시장 일괄 개장 (ADR-0213; ADR-0227): the screen's reads and the two bulk writes, over the
 * seed's drafts (ADR-0227) and the 개장 예정 markets a seed before it made (ADR-0210). The writes
 * take a chunk of at most SEED_OPENING_CHUNK_MAX markets (the body schema) one market after
 * another, each in its own transaction — the prepare through
 * `MarketAdminService.prepareSeedMarket`, the approval through the unchanged single approval
 * (`MarketAdminService.approve`) — so a refusal for one market is that market's result and the rest
 * go on, and the answer lists every market in the order sent. Nothing here bypasses a rule of the
 * single routes: the review's approval, the open-items check and the open's own gates all hold per
 * market. One admin may prepare and approve (ADR-0219, M15-D40; ADR-0227 dropped the tool's own
 * two-admin turn, `no_approver`): every market keeps its own request, decision and record, and the
 * approval names the approving admin the 담당 관리자 of a market that stores none.
 */
@Injectable()
export class SeedOpeningService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly markets: MarketAdminService,
    private readonly settings: ReleaseSettingsService,
    @Inject(SOURCE_PROBE) private readonly probe: SourceProbe,
  ) {}

  /**
   * The states over one read-only snapshot, the clock read in it: the two release settings the
   * open-items check needs, and the markets.
   */
  private async readMarkets(
    tx: Tx,
    categoryId: number | undefined,
  ): Promise<{ markets: SeedOpeningMarket[]; now: Date }> {
    const now = await clockTimestamp(tx);
    const gap = await this.settings.get(LEAD_CLOSE_GAP_SETTING, tx);
    const ticks = await this.settings.get(PRICE_PROTECTION_TICKS_SETTING, tx);
    const markets = await readSeedOpeningMarkets(tx, {
      categoryId,
      now,
      gap: gap.status === 'undecided' ? null : gap.value,
      ticks: ticks.status === 'undecided' ? null : ticks.value,
    });
    return { markets, now };
  }

  /**
   * `GET /admin/seed-opening`: the counts, what is missing, the creators and the batches.
   * `noApprover` is always 0 (ADR-0227: the value stays in the contract, as ADR-0219 I-2 kept its
   * refusals).
   */
  async summary(query: SeedOpeningQuery): Promise<AdminSeedOpening> {
    return this.db.transaction(
      async (tx) => {
        const { markets, now } = await this.readMarkets(tx, query.categoryId);
        const counts = {
          eligible: 0,
          touched: 0,
          noApprover: 0,
          closeSoon: 0,
          openItemsMissing: 0,
          knownResult: 0,
          validationWarnings: 0,
        };
        const missing = new Map<OpenItem, number>();
        const creators = new Map<
          string,
          { actor: SeedOpeningMarket['createdBy']; count: number }
        >();
        for (const market of markets) {
          switch (market.state) {
            case 'eligible': {
              counts.eligible += 1;
              const held = creators.get(market.createdBy.id);
              creators.set(market.createdBy.id, {
                actor: market.createdBy,
                count: (held?.count ?? 0) + 1,
              });
              break;
            }
            case 'touched':
              counts.touched += 1;
              break;
            case 'no_approver':
              // Never computed since ADR-0227 (`seedOpeningStateOf`).
              counts.noApprover += 1;
              break;
            case 'close_soon':
              counts.closeSoon += 1;
              break;
            case 'open_items_missing':
              counts.openItemsMissing += 1;
              for (const item of market.missingItems)
                missing.set(item, (missing.get(item) ?? 0) + 1);
              break;
            case 'known_result':
              counts.knownResult += 1;
              break;
            case 'validation_warnings':
              counts.validationWarnings += 1;
              break;
          }
        }
        return {
          minCloseLeadHours: SEED_OPENING_MIN_CLOSE_LEAD_MS / (60 * 60 * 1000),
          chunkMax: SEED_OPENING_CHUNK_MAX,
          counts,
          missingItems: [...missing.entries()].map(([item, count]) => ({ item, count })),
          creators: [...creators.values()].sort(
            (a, b) => b.count - a.count || a.actor.id.localeCompare(b.actor.id),
          ),
          batches: await readSeedOpeningBatches(tx, now),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** `GET /admin/seed-opening/candidates`: one state's markets, the earliest close first. */
  async candidates(query: SeedOpeningCandidatesQuery): Promise<Page<AdminSeedOpeningCandidate>> {
    return this.db.transaction(
      async (tx) => {
        const { markets } = await this.readMarkets(tx, query.categoryId);
        return pageSeedOpeningMarkets(markets, query.state, query);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /** `GET /admin/seed-opening/batches/:batchId/reviews`: the batch's pending reviews. */
  reviews(batchId: string, query: CursorQuery): Promise<Page<AdminSeedOpeningReview>> {
    return listSeedOpeningReviews(this.db, batchId, query);
  }

  /**
   * `POST /admin/seed-opening/prepare` (ADR-0213 결정 4): a batch id another admin's prepare used
   * already is refused before anything is written (VALIDATION_ERROR on `batchId`, 'other admin'),
   * so a batch is one preparer's; then every market in the order sent (`prepareSeedMarket`). A
   * refusal of one market's steps rolled back that market alone: it is `failed` with the refusal.
   */
  async prepare(
    adminId: string,
    body: WithoutExpectedAccount<PrepareSeedOpeningBody>,
  ): Promise<SeedOpeningPrepareAnswer> {
    if ((await otherBatchPreparer(this.db, body.batchId, adminId)) !== null) {
      throw fieldError(
        'batchId',
        'This batch was prepared by another admin',
        SEED_OPENING_OTHER_ADMIN_BATCH,
      );
    }
    const results: SeedOpeningPrepareResult[] = [];
    const probed = await probeUrls(this.probe, await seedChunkUrls(this.db, body));
    for (const marketId of body.marketIds) {
      try {
        const prepared = await this.markets.prepareSeedMarket(
          adminId,
          marketId,
          {
            batchId: body.batchId,
            scheduledOpenAt: body.scheduledOpenAt,
            settings: body.settings,
            m15Rules: body.m15Rules ?? false,
            reason: body.reason,
          },
          probed,
        );
        results.push(
          prepared.outcome === 'skipped'
            ? {
                marketId,
                outcome: 'skipped',
                requestId: null,
                reason: prepared.reason,
                missingItems: prepared.missingItems,
                ...(prepared.warnings && { warnings: prepared.warnings }),
                error: null,
              }
            : {
                marketId,
                outcome: prepared.outcome,
                requestId: prepared.requestId,
                reason: null,
                missingItems: [],
                error: null,
              },
        );
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal === null) throw error;
        results.push({
          marketId,
          outcome: 'failed',
          requestId: null,
          reason: null,
          missingItems: [],
          ...refusal,
        });
      }
    }
    return { batchId: body.batchId, results };
  }

  /**
   * `POST /admin/seed-opening/batches/:batchId/approve` (ADR-0213 결정 5): per market, in the order
   * sent, the request named must be a `market_review` of that market whose payload carries this
   * batch — else `refused`, VALIDATION_ERROR on `requestId`, `not_in_batch`, and nothing is
   * decided; one already approved is `already_approved` — also when an overlapping approve
   * decided it after that read and the single approval refused it on `status`; anything else goes
   * to the single approval, unchanged, whose refusals (`retracted`, `decided`, `status`,
   * OPEN_ITEMS_MISSING, `closeAt`, …) are the market's `refused`. That approval is one admin's
   * (ADR-0219): it takes the preparer, the creator and the editors too, and nothing here or on the
   * screen refuses them (ADR-0227, M15-D40). It names the approving admin the 담당 관리자 of a
   * market that stores none (#401, ADR-0222), a seed draft above all. An approval that opened the
   * market is `opened`; one that left it SCHEDULED is `scheduled` with why
   * (`seedOpeningWaitReason`). The approval names the 내용 버전 the request records (#399, ADR-0220;
   * version 1 for a request prepared before it, `recordedContentVersion`).
   */
  async approve(
    adminId: string,
    batchId: string,
    body: WithoutExpectedAccount<ApproveSeedOpeningBody>,
  ): Promise<SeedOpeningApproveAnswer> {
    const results: SeedOpeningApproveResult[] = [];
    const probed = await probeUrls(
      this.probe,
      await seedChunkUrls(this.db, { batchId, items: body.items }),
    );
    for (const { marketId, requestId } of body.items) {
      const request = await readSeedOpeningRequest(this.db, requestId);
      if (
        request === null ||
        request.kind !== MARKET_REVIEW_APPROVAL_KIND ||
        request.targetType !== 'market' ||
        request.targetId !== marketId ||
        request.batchId !== batchId
      ) {
        results.push({
          marketId,
          outcome: 'refused',
          waitReason: null,
          error: {
            code: 'VALIDATION_ERROR',
            field: 'requestId',
            reason: SEED_OPENING_NOT_IN_BATCH,
            missingItems: [],
          },
        });
        continue;
      }
      if (request.status === 'approved') {
        results.push({ marketId, outcome: 'already_approved', waitReason: null, error: null });
        continue;
      }
      try {
        const market = await this.markets.approve(
          adminId,
          marketId,
          {
            requestId,
            // The 내용 버전 the prepare submitted (#399, ADR-0220): a market changed since is refused
            // on `version` as the single approval refuses it.
            version: recordedContentVersion(request.payload),
            checklist: body.checklist,
            reason: body.reason,
          },
          probed,
        );
        results.push(
          market.status === 'open'
            ? { marketId, outcome: 'opened', waitReason: null, error: null }
            : {
                marketId,
                outcome: 'scheduled',
                waitReason: await seedOpeningWaitReason(
                  this.db,
                  marketId,
                  requestId,
                  market.scheduledOpenAt === null ? null : new Date(market.scheduledOpenAt),
                ),
                error: null,
              },
        );
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal === null) throw error;
        // The read above holds no lock: an overlapping approve of the same chunk (a second tab, a
        // resent request) may have approved the request between it and the market lock, and the
        // single approval then refuses the market as no longer in review. Read the request again:
        // approved now, it is `already_approved`, as a rerun would find it — not a refusal.
        if (refusal.error.code === 'VALIDATION_ERROR' && refusal.error.field === 'status') {
          const again = await readSeedOpeningRequest(this.db, requestId);
          if (again?.status === 'approved') {
            results.push({ marketId, outcome: 'already_approved', waitReason: null, error: null });
            continue;
          }
        }
        results.push({ marketId, outcome: 'refused', waitReason: null, ...refusal });
      }
    }
    return { batchId, results };
  }
}
