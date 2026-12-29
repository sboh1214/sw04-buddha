import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import {
  cancelLockedOrders,
  cancelledMarketIds,
  createNotifications,
  lockAccountOrders,
  moderationActionEventKey,
  moderationActionNotificationInput,
  notifiedUserIds,
  orderEndNotificationInputs,
  schema,
  withTransactionRetry,
  TransactionBusyError,
  type Db,
} from '@buddha/db';
import {
  accountRestrictionEndOf,
  type AdminModerationAction,
  type ParsedAccountRestrictionBody,
} from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { PG_UNIQUE_VIOLATION, isPgError } from '../common/errors/pg-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { requireAdmin } from '../issues/issue-triage.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { ModerationService, refused, type ActionRow } from './moderation.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const AUDIT_TYPE = 'moderation_account_restriction';

function requestReused(): AppError {
  return new AppError('DUPLICATE_REQUEST', {
    message:
      'The Idempotency-Key was used for another restriction, or for one that has changed since',
  });
}

/**
 * 계정 제한 (#139; ADR-0069 decision 1 #57-12…#57-15, decision 2 #45-11, decision 3 #37-8, #37-9,
 * decision 4 #139 and #140 rows): one operator restricts a member's account at once, as every other
 * action of ModerationService. While it stands the member places no order, submits no market
 * proposal, gives no public profile item a new value and does not close the account
 * (`accountRestrictionOf`); it is brought forward (감경), lifted early (조기 해제) and cancelled (취소)
 * where a writing restriction is, by ModerationService (`shortenRestriction`, `liftRestriction`,
 * `cancel`).
 *
 * The record keeps what #57-12 asks — the reason (one of ACCOUNT_RESTRICTION_REASONS), the
 * explanation the member reads, the operator and the time — and the operators' own memo, optional
 * and never the member's (owner decision 2026-10-23). Nothing here touches a holding or a record of
 * trades (N02 §9: «잔액·기록·이의제기 경로는 유지»).
 */
@Injectable()
export class AccountRestrictionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly moderation: ModerationService,
    private readonly publisher: MarketPublisher,
  ) {}

  /**
   * `POST /admin/moderation/users/:userId/account-restriction`: the member's account restricted
   * from now for `days` (1, 3, 7 or 30, 24 hours each) or 무기한 (`null`), with the pending reports on
   * the subject, if any, resolved (조치함). A member restricted already keeps the one that ends later:
   * this is recorded as its own action and the latest end among the standing ones governs. Refused:
   * the acting operator (`own`), an unknown member (NOT_FOUND), a member who closed the account
   * (`closed`, #140), a subject not the member's (`not_theirs`).
   *
   * The member's resting orders are cancelled 계정 제한 in every market, their locks given back
   * (#178, ADR-0113; #57-13), but those in a market held for a ledger failure, which keep their
   * locks until its recovery (the owner's answer 2026-11-06) — the restriction applies all the
   * same, and the audit names both (`cancelledOrderIds`, `heldOrderIds`). They are not restored
   * when the restriction ends. The member gets one `orders_cancelled` notice of them (#134,
   * ADR-0158) and one `moderation_action_taken` of the restriction with its end (#135, ADR-0161) —
   * never who, why nor the memo.
   *
   * One request restricts once: `requestId` sent again (a retry after a lost answer) answers the
   * action it recorded while that stands as asked, and tells nobody again. With another member or
   * other terms, or once that action was cancelled, lifted, shortened or ran out, it is
   * DUPLICATE_REQUEST. Another restriction of the same member takes an id of its own.
   *
   * One transaction, its locks in this order: the admin roles, shared, under which the operator
   * must still be an admin (FORBIDDEN), at every attempt; the member's profile FOR UPDATE — every
   * order (`assertCanTrade`) and every public item write hold or lock it until they commit, so
   * nothing slips past this commit — then the subject, the order an edit of it takes them in, then
   * the markets of the member's live orders and the member's Coin accounts in them
   * (`lockAccountOrders`). The markets are not waited for: a decision that holds one may need this
   * profile, so a busy one rolls everything back and the whole transaction is tried again
   * (TRANSACTION_BUSY at worst, nothing kept). The restriction's time is the database clock after
   * those locks, so an order that got in first sorts before it. After COMMIT `market:book` goes to
   * each market an order was cancelled in (#179) and one `user:notification` to the member.
   */
  async restrict(
    adminId: string,
    userId: string,
    requestId: string,
    body: ParsedAccountRestrictionBody,
  ): Promise<AdminModerationAction> {
    const done = await withTransactionRetry(this.db, async (tx) => {
      await requireAdmin(tx, adminId);
      if (userId === adminId) throw refused('own');
      const profile = await this.moderation.lockProfile(tx, userId);
      const prior = await this.replay(tx, adminId, userId, requestId, body);
      if (prior) return prior;
      if (profile.closedAt !== null) throw refused('closed');
      const subject = body.subject;
      const { postId, commentId, target } = await this.moderation.subjectOf(tx, userId, subject);
      const orders = await lockAccountOrders(tx, userId, { wait: 'nowait' });
      const at = await clockTimestamp(tx);
      const endsAt = accountRestrictionEndOf(at, body.days);
      const ended = await cancelLockedOrders(tx, orders, { reason: 'restricted', at });
      const row: ActionRow = {
        type: 'account_restriction',
        userId,
        postId,
        commentId,
        endsAt,
        memo: body.memo,
        requestId,
      };
      const { actionId } = await this.moderation.record(
        tx,
        adminId,
        row,
        body,
        target,
        AUDIT_TYPE,
        {
          subject,
          days: body.days,
          endsAt: endsAt?.toISOString() ?? null,
          memo: body.memo,
          cancelledOrderIds: ended.cancelled.map((order) => order.id),
          heldOrderIds: ended.held.map((order) => order.id),
        },
        undefined,
        at,
      );
      // Last in the transaction (ADR-0157 결정 4): nothing locks after it but the COMMIT.
      const notified = notifiedUserIds(
        await createNotifications(tx, [
          ...orderEndNotificationInputs(ended.cancelled, {
            kind: 'cancelled',
            reason: 'restricted',
            eventKey: moderationActionEventKey(actionId),
            occurredAt: at,
          }),
          moderationActionNotificationInput({
            id: actionId,
            type: 'account_restriction',
            userId,
            endsAt,
            createdAt: at,
          }),
        ]),
      );
      return { id: actionId, at, notified, marketIds: cancelledMarketIds(ended) };
    }).catch((error: unknown) => {
      if (error instanceof TransactionBusyError) {
        throw new AppError('TRANSACTION_BUSY', {
          message: 'The account is busy; retry the restriction',
          cause: error,
        });
      }
      // The same id for two members at once: no profile lock puts them in turn.
      if (isPgError(error, PG_UNIQUE_VIOLATION, 'moderation_actions_request_unique'))
        throw requestReused();
      throw error;
    });
    await this.publisher.publishBook(done.marketIds, done.at);
    return this.moderation.answered(done, adminId);
  }

  /**
   * The restriction `requestId` made, or null; read under the member's profile lock, so that two
   * sends of one request never both find nothing. What it asked, and the end that gave, is its
   * audit row's; whether it still stands is asked as of any restriction (restrictions.ts).
   */
  private async replay(
    tx: Tx,
    adminId: string,
    userId: string,
    requestId: string,
    body: ParsedAccountRestrictionBody,
  ) {
    const { adminActions, moderationActions: actions } = schema;
    const [prior] = await tx
      .select({
        id: actions.id,
        at: actions.createdAt,
        endsAt: actions.endsAt,
        standing: sql<boolean>`${actions.cancelledAt} IS NULL AND (${actions.endsAt} IS NULL OR ${actions.endsAt} > clock_timestamp())`,
        payload: adminActions.payload,
      })
      .from(actions)
      .innerJoin(
        adminActions,
        and(eq(adminActions.type, AUDIT_TYPE), eq(adminActions.targetId, sql`${actions.id}::text`)),
      )
      .where(and(eq(actions.createdBy, adminId), eq(actions.requestId, requestId)));
    if (!prior) return null;
    const { reason, note, days, subject, memo } = body;
    const endsAt = prior.endsAt?.toISOString() ?? null;
    const asked = { userId, reason, note, days, subject, memo, endsAt };
    if (
      !prior.standing ||
      !Object.entries(asked).every(([k, v]) => isDeepStrictEqual(prior.payload?.[k], v))
    )
      throw requestReused();
    return { id: prior.id, at: prior.at, notified: [], marketIds: [] };
  }
}
