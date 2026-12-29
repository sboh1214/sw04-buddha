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
  withTransactionRetry,
  TransactionBusyError,
  type Db,
} from '@buddha/db';
import {
  accountRestrictionEndOf,
  type AdminModerationAction,
  type ParsedAccountRestrictionBody,
} from '@buddha/shared';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { ModerationService, refused, type ActionRow } from './moderation.service.js';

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
   * One transaction, its locks in this order: the member's profile FOR UPDATE — every order
   * (`assertCanTrade`) and every public item write hold or lock it until they commit, so nothing
   * slips past this commit — then the subject, the order an edit of it takes them in, then the
   * markets of the member's live orders and the member's Coin accounts in them
   * (`lockAccountOrders`). The markets are not waited for: a decision that holds one may need this
   * profile, so a busy one rolls everything back and the whole transaction is tried again
   * (TRANSACTION_BUSY at worst, nothing kept). The restriction's time is the database clock after
   * those locks, so an order that got in first sorts before it. After COMMIT `market:book` goes to
   * each market an order was cancelled in (#179) and one `user:notification` to the member.
   */
  async restrict(
    adminId: string,
    userId: string,
    body: ParsedAccountRestrictionBody,
  ): Promise<AdminModerationAction> {
    const done = await withTransactionRetry(this.db, async (tx) => {
      if (userId === adminId) throw refused('own');
      await this.moderation.lockOpenProfile(tx, userId);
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
      };
      const { actionId } = await this.moderation.record(
        tx,
        adminId,
        row,
        body,
        target,
        'moderation_account_restriction',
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
      throw error;
    });
    await this.publisher.publishBook(done.marketIds, done.at);
    return this.moderation.answered(done, adminId);
  }
}
