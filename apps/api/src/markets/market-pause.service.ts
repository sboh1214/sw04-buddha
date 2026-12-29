import { Inject, Injectable } from '@nestjs/common';
import {
  activeReconciliationHold,
  cancelledMarketIds,
  createNotifications,
  currentMarketPause,
  endMarketPause,
  lockAdminRoles,
  lockMarketOrders,
  marketAudience,
  marketEventKey,
  marketNotificationInputs,
  notifiedUserIds,
  orderEndNotificationInputs,
  pauseMarket,
  ReconciliationError,
  reconciliationMarketKey,
  requestMarketMakerRefresh,
  runMarketReconciliation,
  schema,
  type Db,
  type EndPauseSkipReason,
  type MarketNotice,
  type MarketPauseRow,
  type PauseSkipReason,
  type ReconciliationRecoveryEvidence,
} from '@buddha/db';
import {
  MARKET_PAUSE_DECISION_APPROVAL_KIND,
  MARKET_PAUSE_REFUSALS,
  RECONCILIATION_WATCH_PAUSE_NOTE,
  notificationEvent,
  pauseDecisionRefusal,
  type AdminMarket,
  type AppendPauseNoticeBody,
  type MarketPauseActionPayload,
  type MarketPauseDecisionActionPayload,
  type MarketPauseDecisionRefusal,
  type MarketPauseDecisionRequestPayload,
  type MarketPauseNoticeActionPayload,
  type PauseDecisionBody,
  type PauseMarketBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { ApprovalService } from '../approvals/approval.service.js';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { MarketAdminService, decisionInstant, snapshot } from './market-admin.service.js';
import { fieldError, lockedMarketRow, type Tx } from './market-item-rules.js';
import { lockMarket } from './market-lock.js';
import { readMarketSources } from './market-sources.js';
import { marketTagNames, type MarketRow } from './market.service.js';

type Refusals = typeof MARKET_PAUSE_REFUSALS;
type RefusalPath = keyof Refusals;

/**
 * The top-level message of each refusal MARKET_PAUSE_REFUSALS keys by its path and case (the
 * publication instant's `required` and `earlyResultOnly` are the body's, which the pipe answers).
 */
const REFUSAL_MESSAGES: {
  readonly [P in RefusalPath]: Readonly<Record<keyof Refusals[P], string>>;
} = {
  status: {
    notOpen: 'A pause needs an open market',
    notPaused: 'The market is not paused: its pause has no next path to decide',
  },
  closeAt: { closed: 'The market has closed: its close came, and it closes on schedule' },
  pause: { stale: 'The pause named is not the market’s current one' },
  reviewResult: {
    required: 'A basis_change pause’s next path is taken with its review result',
    basisChangeOnly: 'Only a basis_change pause’s next path carries a review result',
  },
  path: {
    earlyCloseOnly:
      'This pause closes early only: a pause for an early result, or a market its rules cannot ' +
      'judge, is not resumed',
  },
  nextNoticeAt: { notAfterNow: 'The next notice must be scheduled after this confirmation' },
  expectedRevision: { stale: 'The notice revision has changed' },
  resultPublishedAt: {
    required: 'An early_result pause records when the result was published',
    earlyResultOnly: 'Only an early_result pause records when the result was published',
    afterPause: 'The result cannot have been published after the pause',
  },
};

/** VALIDATION_ERROR naming `path` with its MARKET_PAUSE_REFUSALS message for `refusal`. */
function refused<P extends RefusalPath>(path: P, refusal: keyof Refusals[P]): AppError {
  const detail = MARKET_PAUSE_REFUSALS[path][refusal] as string;
  return fieldError(path, REFUSAL_MESSAGES[path][refusal], detail);
}

/** Match the trigger's profile lock before taking the confirmation timestamp. */
async function lockNoticeAdmin(tx: Tx, adminId: string) {
  await lockAdminRoles(tx, 'shared');
  const { profiles } = schema;
  const [admin] = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(and(eq(profiles.userId, adminId), eq(profiles.role, 'admin'), isNull(profiles.closedAt)))
    .for('share');
  if (!admin) throw new AppError('FORBIDDEN', { message: 'Admin only' });
}

function noticeTime(value: string, now: Date) {
  const next = new Date(value);
  if (next.getTime() <= now.getTime()) throw refused('nextNoticeAt', 'notAfterNow');
  return next;
}

/** Both write routes require publicNoticeConfirmed=true. Never copy an older pause's note. */
async function recordNotice(
  tx: Tx,
  adminId: string,
  pauseId: string,
  revision: number,
  body: Pick<AppendPauseNoticeBody, 'note' | 'publicNoticeConfirmed' | 'nextNoticeAt'>,
  confirmedAt: Date,
) {
  const nextNoticeAt = noticeTime(body.nextNoticeAt, confirmedAt);
  const notice = { pauseId, revision, note: body.note };
  await tx
    .insert(schema.marketPauseNotices)
    .values({ ...notice, confirmedAt, nextNoticeAt, adminId });
  return {
    ...notice,
    nextNoticeAt: nextNoticeAt.toISOString(),
  } satisfies MarketPauseNoticeActionPayload;
}

/** A next path the pause's reason refuses (`pauseDecisionRefusal`), with its message. */
function decisionRefused(refusal: MarketPauseDecisionRefusal): AppError {
  return refusal.path === 'path'
    ? refused('path', 'earlyCloseOnly')
    : refused(
        'reviewResult',
        refusal.message === MARKET_PAUSE_REFUSALS.reviewResult.required
          ? 'required'
          : 'basisChangeOnly',
      );
}

/** Why `pauseMarket` paused nothing, as the route answers it. */
const PAUSE_SKIPS: Readonly<Record<PauseSkipReason, () => AppError>> = {
  not_open: () => refused('status', 'notOpen'),
  close_passed: () => refused('closeAt', 'closed'),
  published_after_pause: () => refused('resultPublishedAt', 'afterPause'),
  notice_expired: () => refused('nextNoticeAt', 'notAfterNow'),
};

/** Why `endMarketPause` ended nothing, as the route answers it. */
const END_SKIPS: Readonly<Record<EndPauseSkipReason, () => AppError>> = {
  not_paused: () => refused('status', 'notPaused'),
  close_passed: () => refused('closeAt', 'closed'),
  stale: () => refused('pause', 'stale'),
};

/**
 * 거래 일시 중단·재개·조기 마감 (#114, ADR-0102; ADR-0093 decision 1 #173 items 1–4, decision 3
 * '#114 조기 결과의 공개 시각', the owner's answers Q1·Q2 of 2026-11-02; market-pause.ts in
 * @buddha/shared and @buddha/db):
 *
 * - 일시 중단 (OPEN → PAUSED): one admin, at once (#173 item 2), with one of the three reasons, a
 *   note and — for `early_result` — the result's publication instant (`pauseMarket`: the `paused`
 *   event and the `market_pauses` row) and `market_pause`. After COMMIT `market:status`. The
 *   close job stays: the close still comes at `close_at`, on schedule (#173 item 3), and the
 *   worker closes a PAUSED market and ends its pause (`closed_at_close`).
 * - 재개 (PAUSED → OPEN) and 조기 마감 (PAUSED → CLOSED): one admin, at once, takes the next path of
 *   the pause they saw, refused once it is not the lasting one ('stale') — a `basis_change` pause
 *   with its review result, `not_judgeable` the early close alone, and an `early_result` pause
 *   the early close alone too (ADR-0223). A `market_pause_decision` approval request (#171,
 *   ApprovalService) on the market, asked for and approved by that admin, payload `{pauseId, path,
 *   reviewResult, recovery}`, and `endMarketPause` (the `resumed` or `closed` event and the
 *   pause's end — for an early close of a market with no fill a person's account is on, the
 *   `cancelled` event instead, PAUSED → CANCELLED with the result type empty, #20, ADR-0117) are
 *   one transaction; after COMMIT `market:status` and, for an early close, the close job cancelled
 *   (hygiene: the worker would skip a closed or cancelled market).
 *
 * Every write here is one transaction with its `admin_actions` row (`market_pause`,
 * `market_pause_notice`, `market_pause_decision`), under MarketAdminService's lock order: the
 * market lock (`lockMarket`), the market row FOR UPDATE, then the shared admin-roles lock. So a
 * pause write serialises with the worker's close and with every other writer of the market — of two
 * next paths at once the second finds the pause ended (`status` 'not paused', or `pause` 'stale'
 * when the market paused again) — and the instant each records is the database clock's after every
 * lock. The close by the clock (#173 item 3: never extended) refuses a pause and a next path once
 * `close_at` has come, before the worker ran too, as #80's 'closed' (ADR-0101 9-9).
 *
 * Orders (#178, ADR-0113): the pause cancels the market's resting orders — people's and the 운영
 * 마켓메이커's — as 취소 완료(일시 중단) at its instant, their locks given back, in its transaction
 * (`pauseMarket`; ADR-0107 결정 5 '#119 일시 중단 때 대기 주문'). A `ledger_failure` pause cancels
 * none: they keep their locks (an owner's cancel is refused, MARKET_NOT_OPEN) until its 재개 or
 * 조기 마감 — the recovery — cancels them the same way at the decision's instant, before the status
 * changes (`endMarketPause`, 결정 4 #178 rows). Both take the market's orders and their owners' Coin
 * accounts (`lockMarketOrders`) after the shared admin-roles lock and before the clock, so balance
 * rows come last. A refusal rolls every cancel back. Last in
 * the transaction, its one `createNotifications` call: the members' 거래 notices (#134, ADR-0158;
 * 52-3·52-4) — one `orders_cancelled` per member whose orders a pause or its end cancelled
 * (`paused`, the market named), one `orders_expired` per member whose orders a 조기 마감 expired
 * (52-5: 거래 마감 or 시장 취소) — then the market's notice to its watchers and holders (#54,
 * ADR-0159; 52-1·52-8·52-9, 54-2), read without a lock of its own at the event (`marketAudience`):
 * `market_paused` with the pause's reason (a `ledger_failure` pause's too), `market_resumed` with
 * the ended pause's reason, `market_closed` (early) or `market_cancelled`. After COMMIT, when it
 * cancelled or expired any (a non-held 조기 마감's expiry, #120), `market:book` beside
 * `market:status` (#179, ADR-0114: the public book changed), and `user:notification` to each
 * member a notice reached — still no `user:position` or `user:balance` (ADR-0113 12-11); a
 * `ledger_failure` pause cancels none and publishes no book (a lock change alone has no event).
 * The acting admin is told like anyone when they watch or hold (54-8); no response, record or log
 * says who or how many were told (ADR-0064). The intake (#119) refuses new orders on a paused
 * market as 일시 중단 (ADR-0112 10-13). The 조기 마감 of a market not held gets the close's
 * processing (#120, ADR-0115): an order still live then (none: the pause cancelled them) ends 만료
 * after the transition, as at `close_at`.
 */
@Injectable()
export class MarketPauseService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly markets: MarketAdminService,
    private readonly approvals: ApprovalService,
    private readonly jobs: MarketJobs,
    private readonly publisher: MarketPublisher,
  ) {}

  /**
   * 일시 중단 (#173 items 2·3): any admin pauses an OPEN market whose close is ahead, by the clock,
   * with a reason, a note and, for `early_result`, the result's publication instant (the body's own
   * rule: required for it, refused otherwise). Refused, in this order: `status` 'not open' (a
   * PAUSED market included), `closeAt` 'closed', `resultPublishedAt` 'after the pause' (the
   * database clock's instant, read after the market lock, is the pause's). `pauseMarket` writes the
   * `paused` event (the admin its actor, payload `{pauseId, reason, resultPublishedAt}`) and the
   * pause row, then cancels the market's resting orders (the class's Orders); `market_pause`
   * records the pause, the note and the market before and after; then, last, one call: the
   * `paused` `orders_cancelled` notice of each member whose orders it cancelled (#134, ADR-0158)
   * and the `market_paused` notice, with the reason, of each watcher and holder (#54, ADR-0159).
   * After COMMIT `market:status` (paused, the event's key), when it cancelled any order
   * `market:book` (#179), and `user:notification` to each member a notice reached.
   */
  async pause(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<PauseMarketBody>,
  ): Promise<AdminMarket> {
    const { market, book, notified } = await this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      await lockNoticeAdmin(tx, adminId);
      // Its resting orders and their owners' Coin accounts, before the clock (#178): the pause
      // cancels them at its instant (but for `ledger_failure`, whose orders wait for the recovery).
      const orders = await lockMarketOrders(tx, id);
      // After the market lock (clock.ts): the pause sorts after whatever committed on the market
      // while this transaction queued — the worker's close among them.
      const now = await clockTimestamp(tx);
      const result = await pauseMarket(tx, {
        market: current,
        orders,
        now,
        actorId: adminId,
        reason: body.reason,
        note: body.note,
        nextNoticeAt: new Date(body.nextNoticeAt),
        resultPublishedAt: body.resultPublishedAt == null ? null : new Date(body.resultPublishedAt),
      });
      if (!result.paused) throw PAUSE_SKIPS[result.reason]();
      const notice = await recordNotice(tx, adminId, result.pause.id, 1, body, now);
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      const { pause } = result;
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_pause',
        targetType: 'market',
        targetId: current.id,
        payload: {
          pauseId: pause.id,
          reason: pause.reason,
          note: pause.note,
          nextNoticeAt: notice.nextNoticeAt,
          resultPublishedAt: pause.resultPublishedAt?.toISOString() ?? null,
          before: snapshot(current, tags, sources),
          after: snapshot(result.market, tags, sources),
        } satisfies MarketPauseActionPayload,
        createdAt: now,
      });
      const market = await this.markets.toAdminMarket(tx, result.market, tags, sources);
      const eventKey = marketEventKey(result.eventId);
      // #134 (ADR-0158, 52-3·52-4): one 취소 notice per member whose orders it cancelled. A
      // `ledger_failure` pause cancelled none: none.
      // A bot deadline can beat this pause (#424). Keep those rows for the book event only.
      const cancelled = orderEndNotificationInputs(
        result.cancelled.cancelled.filter((row) => row.status !== 'expired'),
        {
          kind: 'cancelled',
          reason: 'paused',
          market: { id: result.market.id, title: result.market.title },
          eventKey,
          occurredAt: now,
        },
      );
      // #54 (ADR-0159; 52-1·52-9): the watchers' and holders' 일시 중단 notice with its reason —
      // a `ledger_failure` pause's too — appended to the same call, the transaction's last.
      const paused = marketNotificationInputs(await marketAudience(tx, id), result.market, {
        kind: 'paused',
        reason: pause.reason,
        eventKey,
        occurredAt: now,
      });
      return {
        market,
        book: { marketIds: cancelledMarketIds(result.cancelled), at: now },
        notified: notifiedUserIds(await createNotifications(tx, [...cancelled, ...paused])),
      };
    });
    // Outside the transaction, as every market write publishes: a subscriber answers
    // `market:status` with a REFETCH, which must find the committed row.
    await Promise.all([
      this.markets.publishStatus(market),
      this.publisher.publishBook(book.marketIds, book.at),
      ...this.publishNotified(notified, book.at),
    ]);
    return market;
  }

  /**
   * #462: a public update belongs to the exact episode and revision the admin saw.
   * A scheduled close awaiting ledger recovery does not end a pause. Only its actual
   * end does. Re-announce the unchanged status after commit
   * so readers refetch, without creating a second transition or notifying holders.
   */
  async appendNotice(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<AppendPauseNoticeBody>,
  ): Promise<AdminMarket> {
    const market = await this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      await lockNoticeAdmin(tx, adminId);
      if (current.status !== 'paused') throw refused('status', 'notPaused');
      const { marketPauses } = schema;
      const [pause] = await tx
        .select({ id: marketPauses.id })
        .from(marketPauses)
        .where(
          and(
            eq(marketPauses.marketId, current.id),
            eq(marketPauses.id, body.pauseId),
            isNull(marketPauses.endedAt),
          ),
        )
        .for('update');
      if (!pause) throw refused('pause', 'stale');
      const notices = schema.marketPauseNotices;
      const [latest] = await tx
        .select({ revision: notices.revision })
        .from(notices)
        .where(eq(notices.pauseId, pause.id))
        .orderBy(desc(notices.revision))
        .limit(1);
      if ((latest?.revision ?? 0) !== body.expectedRevision) {
        throw refused('expectedRevision', 'stale');
      }
      const now = await clockTimestamp(tx);
      const payload = await recordNotice(
        tx,
        adminId,
        pause.id,
        body.expectedRevision + 1,
        body,
        now,
      );
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_pause_notice',
        targetType: 'market',
        targetId: current.id,
        payload,
        createdAt: now,
      });
      return this.markets.toAdminMarket(
        tx,
        current,
        await marketTagNames(tx, id),
        await readMarketSources(tx, id),
      );
    });
    await this.markets.publishStatus(market);
    return market;
  }

  /**
   * 재개·조기 마감 (#173 item 4, Q1·Q2): any admin, on a PAUSED market whose close is ahead, ends its
   * current pause — the one the body names, the pause its author saw — with a path and a reason.
   * Refused, in this order: `status` 'not paused' (the worker closed it at its close, or another
   * admin ended the pause), `closeAt` 'closed' (its close has come, by the clock too), `pause`
   * 'stale' (the body's pause is not the lasting one: it ended and the market paused again since, so
   * what the author weighed was another pause's), then what the pause's reason allows
   * (`pauseDecisionRefusal`): `reviewResult` 'required' (a `basis_change` pause's) or 'only for
   * basis_change', then `path` 'early close only' (재개 with `not_judgeable`, or of an
   * `early_result` pause — ADR-0223: every market's rules say it closes early); then, for a market
   * held for its ledger, `reconciliation` 'not_passed' (its fresh check found a difference).
   *
   * The end is recorded as a `market_pause_decision` request, payload `{pauseId, path,
   * reviewResult, recovery}`, asked for and approved by the admin with the one reason; then
   * `endMarketPause` at the decision's instant, the admin its actor: for a 재개, and for
   * the 조기 마감 of a market held for a ledger failure (it is the recovery, ADR-0107 결정
   * 4 #178), first the market's live orders cancelled 일시 중단 (the class's Orders), then 재개 —
   * the `resumed` event, payload `{pauseId, approvalId, reviewResult}`, the market
   * OPEN again with its `open_at` kept; 조기 마감 — the `closed` event, payload `{closedAt, source:
   * 'early_close', …}`, the market CLOSED with `close_at` kept as the scheduled close (#80's
   * rule-version item) — or, with no fill a person's account is on, the `cancelled` event, payload
   * `{cancelledAt, source: 'early_close', reason, …}` with the system sentence, the market
   * CANCELLED with its result type empty and no judgement to follow (#20, ADR-0117; ADR-0107 결정
   * 4 '#120·#20') — and the close's own processing after it: a live order left on a market not
   * held ends 만료 at that instant (#120, ADR-0107 결정 5 '#120 조기 마감과 CLOSED 뒤 재개'); and the
   * pause's end with the review result. A held market's end runs the reconciliation again in this
   * transaction and recovers the hold only when it passes (`recoverPausedMarketReconciliation`,
   * #93). `market_pause_decision` records the request, the reason and the market before and after
   * (`after.status` closed or cancelled for an early close); then, last, one call: the 거래
   * notices of the members whose orders the end cancelled
   * (`orders_cancelled`, `paused`) or expired (`orders_expired`, the market's status after it as
   * the cause) (#134, ADR-0158), and the watchers' and holders' `market_resumed` (the ended
   * pause's reason), `market_closed` (early) or `market_cancelled` (#54, ADR-0159), all keyed by
   * the end's event. After COMMIT `market:status` (open, closed or cancelled, the event's key),
   * `market:book` when the end cancelled or expired any order (#179), `user:notification` to each
   * member a notice reached and, for an early close, the close job under `close_at` cancelled. No
   * `user:position` or `user:balance`: the end only moves locks (ADR-0113 12-11).
   */
  async decide(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<PauseDecisionBody>,
  ): Promise<AdminMarket> {
    const { market, book, cancelCloseAt, notified, maker } = await this.db.transaction(
      async (tx) => {
        await lockMarket(tx, id);
        const current = await lockedMarketRow(tx, id);
        await lockAdminRoles(tx, 'shared');
        // The market's live orders and their owners' Coin accounts, last before the clock (#178):
        // the end cancels them at the decision's instant, before the status changes.
        const orders = await lockMarketOrders(tx, id);
        const now = await clockTimestamp(tx);
        if (current.status !== 'paused') throw refused('status', 'notPaused');
        if (current.closeAt.getTime() <= now.getTime()) throw refused('closeAt', 'closed');
        // The pause its author saw, read under the market lock that every pause and end holds: one
        // resumed since, the market paused again, is not the pause decided about.
        const pause = await lastingPause(tx, current);
        if (pause.id !== body.pauseId) throw refused('pause', 'stale');
        const decision = { path: body.path, reviewResult: body.reviewResult ?? null };
        const refusal = pauseDecisionRefusal(pause.reason, decision);
        if (refusal !== null) throw decisionRefused(refusal);
        const hold = await recoveredHold(tx, pause, adminId);
        const approval = await this.approvals.requestAndApprove(
          {
            kind: MARKET_PAUSE_DECISION_APPROVAL_KIND,
            targetType: 'market',
            targetId: id,
            payload: {
              pauseId: pause.id,
              ...decision,
              recovery:
                hold === null
                  ? null
                  : {
                      holdId: hold.holdId,
                      failureResultId:
                        hold.failureResultId === null ? null : String(hold.failureResultId),
                    },
            } satisfies MarketPauseDecisionRequestPayload,
            requestedBy: adminId,
            reason: body.reason,
          },
          tx,
        );
        const at = decisionInstant(approval);
        // At the decision's instant, after every lock: a close reached since `now` is refused as one
        // reached before (`endMarketPause` judges it again), rolling the decision back.
        const result = await endMarketPause(tx, {
          market: current,
          orders,
          pause,
          now: at,
          approverId: adminId,
          ...decision,
          approvalId: approval.id,
          recovery: hold,
        }).catch((error: unknown) => {
          if (error instanceof ReconciliationError) {
            throw fieldError(
              'reconciliation',
              'Reconciliation recovery is not available',
              error.code,
            );
          }
          throw error;
        });
        if (!result.ended) throw END_SKIPS[result.reason]();
        const tags = await marketTagNames(tx, id);
        const sources = await readMarketSources(tx, id);
        await tx.insert(schema.adminActions).values({
          adminId,
          type: 'market_pause_decision',
          targetType: 'market',
          targetId: id,
          payload: {
            approvalId: approval.id,
            pauseId: pause.id,
            ...decision,
            reason: approval.requestReason,
            before: snapshot(current, tags, sources),
            after: snapshot(result.market, tags, sources),
          } satisfies MarketPauseDecisionActionPayload,
          createdAt: at,
        });
        const market = await this.markets.toAdminMarket(tx, result.market, tags, sources);
        const eventKey = marketEventKey(result.eventId);
        // #134 (ADR-0158, 52-3·52-4·52-5): the members whose orders the end cancelled (일시 중단,
        // the ledger-failure recovery's included) and those whose orders a non-held 조기 마감
        // expired; then #54's (ADR-0159; 52-8·52-9, 54-2): the watchers' and holders' 재개 with the
        // ended pause's reason, 조기 마감 or 시장 취소, read at the decision (AC 5) — three types
        // under the one event key (53-4), one call, last in the transaction.
        const notices = [
          ...orderEndNotificationInputs(
            result.cancelled.cancelled.filter((row) => row.status !== 'expired'),
            {
              kind: 'cancelled',
              reason: 'paused',
              market: { id: result.market.id, title: result.market.title },
              eventKey,
              occurredAt: at,
            },
          ),
          ...(result.expired.expired.length === 0
            ? []
            : orderEndNotificationInputs(result.expired.expired, {
                kind: 'expired',
                cause: expiryCause(result.market),
                market: { id: result.market.id, title: result.market.title },
                eventKey,
                occurredAt: at,
              })),
          ...marketNotificationInputs(await marketAudience(tx, id), result.market, {
            ...endNotice(result.market, result.pause),
            eventKey,
            occurredAt: at,
          }),
        ];
        const notified = notifiedUserIds(await createNotifications(tx, notices));
        return {
          market,
          notified,
          // #425. Resume under the same market lock as the status event. Closing
          // and cancelling orders never depend on the normal queue or its timer.
          maker:
            result.market.status === 'open'
              ? await requestMarketMakerRefresh(tx, id, { normal: true })
              : null,
          // The early close's expiry is this market's alone; `publishBook` names it once.
          book: {
            marketIds: [
              ...cancelledMarketIds(result.cancelled),
              ...(result.expired.expired.length > 0 ? [id] : []),
            ],
            at,
          },
          // The delayed close job is keyed by market AND instant (marketCloseJobId); the early close
          // keeps `close_at`, so the job under it is the one to cancel.
          cancelCloseAt: decision.path === 'early_close' ? current.closeAt : null,
        };
      },
    );
    await Promise.all([
      this.markets.publishStatus(market),
      this.publisher.publishBook(book.marketIds, book.at),
      ...this.publishNotified(notified, book.at),
      cancelCloseAt ? this.jobs.cancelClose(market.id, cancelCloseAt) : undefined,
      maker?.desiredEnabled ? this.jobs.refreshMarketMaker(market.id, maker.generation) : undefined,
    ]);
    return market;
  }

  /**
   * `user:notification` to each member the transaction's notices reached — 거래 (#134, ADR-0158)
   * and 시장 (#54, ADR-0159), once each — after COMMIT and best effort, beside the market's events.
   */
  private publishNotified(userIds: readonly string[], at: Date): Promise<void>[] {
    return userIds.map((userId) => this.publisher.publishUser(userId, notificationEvent(at)));
  }
}

/**
 * Why an early close expired its orders (#134, ADR-0158, 52-5): the market's status after it —
 * 거래 마감 or 시장 취소. Only an early close expires (`endMarketPause`), so any other status
 * with expired orders is a broken invariant: INTERNAL, rolling the end back.
 */
function expiryCause(market: Pick<MarketRow, 'id' | 'status'>): 'closed' | 'cancelled' {
  if (market.status === 'closed' || market.status === 'cancelled') return market.status;
  throw new AppError('INTERNAL', {
    message: `Market ${market.id} expired orders but is ${market.status}`,
  });
}

/**
 * The #54 notice of a pause's end (ADR-0159), by the status it left the market in: 재개 (OPEN)
 * with the ended pause's reason (52-9, 54-2), 조기 마감 (CLOSED, `early`, 52-8) or 시장 취소
 * (CANCELLED: no fill a person's account is on, 52-5). Any other status is a broken invariant:
 * INTERNAL, rolling the end back.
 */
function endNotice(market: Pick<MarketRow, 'id' | 'status'>, pause: MarketPauseRow): MarketNotice {
  switch (market.status) {
    case 'open':
      return {
        kind: 'resumed',
        reason: pause.reason,
        ...(pause.pausedBy === null && pause.note === RECONCILIATION_WATCH_PAUSE_NOTE
          ? { tradeCheck: true }
          : {}),
      };
    case 'closed':
      return { kind: 'closed', early: true };
    case 'cancelled':
      return { kind: 'cancelled' };
    default:
      throw new AppError('INTERNAL', {
        message: `Market ${market.id} ended its pause but is ${market.status}`,
      });
  }
}

/**
 * A PAUSED market's lasting pause, read under the market lock: exactly one while it is PAUSED,
 * which `pauseMarket` and `endMarketPause` keep (both hold that lock), so none is a broken
 * invariant — INTERNAL, never an answer.
 */
async function lastingPause(tx: Tx, market: MarketRow): Promise<MarketPauseRow> {
  const pause = await currentMarketPause(tx, market.id);
  if (!pause) {
    throw new AppError('INTERNAL', { message: `Paused market ${market.id} has no lasting pause` });
  }
  return pause;
}

/**
 * The hold a market held for its ledger is recovered from, as its pause's end names it; null for a
 * market not held. It is the market's active hold — or, for a `ledger_failure` pause an admin made
 * with no hold yet, the one this check opens: a check that finds a difference ends nothing
 * (`reconciliation` 'not_passed').
 */
async function recoveredHold(
  tx: Tx,
  pause: MarketPauseRow,
  adminId: string,
): Promise<ReconciliationRecoveryEvidence | null> {
  const active = await activeReconciliationHold(tx, reconciliationMarketKey(pause.marketId));
  if (active !== null) return { holdId: active.id, failureResultId: active.failureResultId };
  if (pause.reason !== 'ledger_failure') return null;
  const checked = await runMarketReconciliation(tx, pause.marketId, {
    source: 'recovery',
    actorId: adminId,
  });
  if (!checked.result.passed) {
    throw fieldError('reconciliation', 'Reconciliation has not passed', 'not_passed');
  }
  // #54 B′: a PAUSED market's run pauses nothing, so it has no notice to deliver, and it opens the
  // hold of an unrecovered pause; anything else is a broken invariant.
  if (checked.systemPause !== null || checked.hold === null) {
    throw new AppError('INTERNAL', {
      message: `Paused market ${pause.marketId} has no hold to recover`,
    });
  }
  return { holdId: checked.hold.id, failureResultId: checked.hold.failureResultId };
}
