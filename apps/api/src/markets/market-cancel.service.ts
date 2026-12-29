import { Inject, Injectable } from '@nestjs/common';
import {
  cancelScheduledMarket,
  createNotifications,
  lockAdminRoles,
  lockMarketOrders,
  marketAudience,
  marketEventKey,
  marketNotificationInputs,
  notifiedUserIds,
  orderEndNotificationInputs,
  schema,
  type Db,
} from '@buddha/db';
import {
  MARKET_CANCEL_APPROVAL_KIND,
  MARKET_CANCEL_REFUSALS,
  notificationEvent,
  type AdminMarket,
  type CancelMarketBody,
  type MarketCancelActionPayload,
  type MarketCancelRequestPayload,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { ApprovalService } from '../approvals/approval.service.js';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { MarketAdminService, decisionInstant, snapshot } from './market-admin.service.js';
import { fieldError, lockedMarketRow } from './market-item-rules.js';
import { lockMarket } from './market-lock.js';
import { readMarketSources } from './market-sources.js';
import { marketTagNames } from './market.service.js';

type Refusals = typeof MARKET_CANCEL_REFUSALS;
type RefusalPath = keyof Refusals;

/** The top-level message of each refusal MARKET_CANCEL_REFUSALS keys by its path and case. */
const REFUSAL_MESSAGES: {
  readonly [P in RefusalPath]: Readonly<Record<keyof Refusals[P], string>>;
} = {
  status: { notScheduled: 'Only a scheduled market is cancelled by an operator' },
  cancel: { stale: 'The market was sent back and approved again since the screen read it' },
};

/** VALIDATION_ERROR naming `path` with its MARKET_CANCEL_REFUSALS message for `refusal`. */
function refused<P extends RefusalPath>(path: P, refusal: keyof Refusals[P]): AppError {
  const detail = MARKET_CANCEL_REFUSALS[path][refusal] as string;
  return fieldError(path, REFUSAL_MESSAGES[path][refusal], detail);
}

/**
 * 시장 취소 of a SCHEDULED market (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로';
 * ADR-0093 decision 1 #173 item 10, decision 2 #172 item 6; market-cancel.ts in @buddha/shared and
 * @buddha/db): one admin cancels a market approved for opening, with a reason — the cancel's
 * public reason, which the public judging record shows from #24. One action: a `market_cancel`
 * approval request (#171, ApprovalService) on the market, asked for and approved by that admin,
 * payload `{statusEventId}` (the SCHEDULED state it ended), and `cancelScheduledMarket` (the
 * `cancelled` event, the admin its actor, the result type left empty; its watchers'
 * `market_cancelled` notice, #54, ADR-0159); after COMMIT `market:status` (cancelled), the
 * delayed open and close jobs removed and `user:notification` to each watcher told. No operator
 * path leaves OPEN, PAUSED or CLOSED for CANCELLED: an OPEN market ends by its close, or by a pause
 * and its early close, either cancelling it when nobody traded (the worker's close,
 * `endMarketPause`).
 *
 * It is one transaction with its `admin_actions` row (`market_cancel`), under MarketAdminService's
 * lock order: the market lock (`lockMarket`), the market row FOR UPDATE, the shared admin-roles
 * lock, then the market's orders and their owners' Coin accounts (`lockMarketOrders`) last before
 * the clock. So a cancel serialises with the worker's open and close and with every other writer of
 * the market — of two at once the second finds it cancelled (`status` 'not scheduled') — and its
 * instant is the database clock's after every lock.
 */
@Injectable()
export class MarketCancelService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly markets: MarketAdminService,
    private readonly approvals: ApprovalService,
    private readonly jobs: MarketJobs,
    private readonly publisher: MarketPublisher,
  ) {}

  /**
   * Cancels a SCHEDULED market with a reason (whatever its scheduled open or close: no time is
   * checked). Refused, in this order: `status` 'not scheduled' (opened, sent back or cancelled
   * since), then `cancel` 'stale' (SCHEDULED again, but not in the state the screen showed —
   * `statusEventId`).
   *
   * The `cancelled` event — the admin, payload `{cancelledAt, source: 'operator', reason,
   * approvalId}` — the market CANCELLED with its result type null, and every live order 만료 (none:
   * a SCHEDULED market takes no order). `market_cancel` records the request, the reason and the
   * market before and after; then, last, one call: the `orders_expired` notices of its expired
   * orders (#134, none) and one `market_cancelled` notice per watcher of the market (#54, ADR-0159;
   * 52-5 — read at the event, the admin too when they watch, 54-8), keyed by the event. After
   * COMMIT `market:status` (cancelled, the event's key), `market:book` only if an order expired,
   * the delayed `market.open` (at the scheduled open) and `market.close` (at the close) removed —
   * hygiene, as a 되돌리기's: both jobs find a cancelled market under the market lock and skip it —
   * and `user:notification` to each member told.
   */
  async cancel(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<CancelMarketBody>,
  ): Promise<AdminMarket> {
    const { market, book, registered, notified } = await this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      await lockAdminRoles(tx, 'shared');
      // The market's live orders and their owners' Coin accounts, last before the clock: every
      // entry into CANCELLED ends what is live (none here, a SCHEDULED market takes no order).
      const orders = await lockMarketOrders(tx, id);
      if (current.status !== 'scheduled') throw refused('status', 'notScheduled');
      if (current.statusEventId === null) {
        throw new AppError('INTERNAL', { message: `Scheduled market ${id} has no status event` });
      }
      if (String(current.statusEventId) !== body.statusEventId) throw refused('cancel', 'stale');
      const payload: MarketCancelRequestPayload = { statusEventId: current.statusEventId };
      const approval = await this.approvals.requestAndApprove(
        {
          kind: MARKET_CANCEL_APPROVAL_KIND,
          targetType: 'market',
          targetId: id,
          payload: { ...payload },
          requestedBy: adminId,
          reason: body.reason,
        },
        tx,
      );
      const at = decisionInstant(approval);
      const result = await cancelScheduledMarket(tx, {
        market: current,
        orders,
        now: at,
        approverId: adminId,
        approvalId: approval.id,
        reason: approval.requestReason,
      });
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_cancel',
        targetType: 'market',
        targetId: id,
        payload: {
          approvalId: approval.id,
          reason: approval.requestReason,
          before: snapshot(current, tags, sources),
          after: snapshot(result.market, tags, sources),
        } satisfies MarketCancelActionPayload,
        createdAt: at,
      });
      const market = await this.markets.toAdminMarket(tx, result.market, tags, sources);
      const eventKey = marketEventKey(result.eventId);
      // The transaction's one call, last (ADR-0157 결정 4): 52-5's two halves — the 만료 notice of
      // each member whose orders it expired (#134, ADR-0158: always none, a SCHEDULED market takes
      // no order, but wired so the order half is never forgotten) and the `market_cancelled`
      // notice of each watcher (#54, ADR-0159; a SCHEDULED market has no holder).
      const notices = [
        ...orderEndNotificationInputs(result.expired.expired, {
          kind: 'expired',
          cause: 'cancelled',
          market: { id: result.market.id, title: result.market.title },
          eventKey,
          occurredAt: at,
        }),
        ...marketNotificationInputs(await marketAudience(tx, id), result.market, {
          kind: 'cancelled',
          eventKey,
          occurredAt: at,
        }),
      ];
      return {
        market,
        book: { marketIds: result.expired.expired.length > 0 ? [id] : [], at },
        // The instants the review's approval (or a reschedule) registered the jobs under.
        registered: { scheduledOpenAt: current.scheduledOpenAt, closeAt: current.closeAt },
        notified: notifiedUserIds(await createNotifications(tx, notices)),
      };
    });
    // Outside the transaction, as every market write publishes: a subscriber answers
    // `market:status` with a REFETCH, which must find the committed row.
    await Promise.all([
      this.markets.publishStatus(market),
      this.publisher.publishBook(book.marketIds, book.at),
      registered.scheduledOpenAt ? this.jobs.cancelOpen(id, registered.scheduledOpenAt) : undefined,
      this.jobs.cancelClose(id, registered.closeAt),
      ...notified.map((userId) => this.publisher.publishUser(userId, notificationEvent(book.at))),
    ]);
    return market;
  }
}
