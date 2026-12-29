import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  createNotifications,
  isNicknameHeld,
  lockNicknames,
  moderationActionNotificationInput,
  moderationCancelNotificationInput,
  notifiedUserIds,
  restrictionEndChangeNotificationInput,
  schema,
  type Db,
  type NotificationInput,
} from '@buddha/db';
import {
  AUTO_NICKNAME_ALPHABET,
  AUTO_NICKNAME_PREFIX,
  AUTO_NICKNAME_SUFFIX_LENGTH,
  RESTRICTION_ACTION_TYPES,
  isAutoNickname,
  notificationEvent,
  type AdminActionType,
  type AdminModerationAction,
  type AdminReport,
  type ModerationActionType,
  type ModerationNotAllowedDetails,
  type ModerationReason,
  type ModerationRefusal,
  type ParsedModerationActionBody,
  type ParsedWarningBody,
  type ParsedWritingRestrictionBody,
  type ReportTargetType,
  type RestrictionActionType,
  type RestrictionEndChangeKind,
  type WarningSubject,
  writingRestrictionEndOf,
} from '@buddha/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { PG_UNIQUE_VIOLATION, isPgError } from '../common/errors/pg-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { requireAdmin } from '../issues/issue-triage.service.js';
import { NICKNAME_UNIQUE_INDEX } from '../me/nickname.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { ModerationReadsService } from './moderation-reads.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * The reason every action carries: a report reason — an account restriction's own list (#139) —
 * and the explanation the member reads.
 */
export interface ActionReason {
  reason: ModerationReason;
  note: string | null;
}

/** What an action is written with, besides its reason. */
export interface ActionRow {
  type: ModerationActionType;
  userId: string;
  postId?: string | null;
  commentId?: string | null;
  /** A writing or an account restriction's end (null: 무기한); none for the other types. */
  endsAt?: Date | null;
  /** An account restriction's operators' memo (null: none); none for the other types. */
  memo?: string | null;
  /** An account restriction's request id; none for the other types. */
  requestId?: string;
}

/** What a warning or a restriction is about, resolved against the member's items. */
export interface ResolvedSubject {
  postId: string | null;
  commentId: string | null;
  /** The target whose pending reports the action resolves; null for none. */
  target: ReportTarget | null;
}

/** A target whose pending reports an action resolves. */
export interface ReportTarget {
  targetType: ReportTargetType;
  targetKey: string;
}

/** An action's row as `record` wrote it: its id and its time (`created_at`). */
export interface RecordedAction {
  actionId: string;
  at: Date;
}

/** What a write's transaction hands on: the action, the time, whom its notice reached (#135). */
export interface Notified {
  id: string;
  at: Date;
  notified: string[];
}

/** The standing-hiding indexes: a second hiding of one item at once. */
const STANDING_HIDE_INDEXES = [
  'moderation_actions_standing_post_hide_idx',
  'moderation_actions_standing_comment_hide_idx',
];

/** Whether an action is a restriction, whose end moves (`changeEnd`). */
const isRestriction = (type: string): type is RestrictionActionType =>
  (RESTRICTION_ACTION_TYPES as readonly string[]).includes(type);

/** How many auto nicknames a reset draws before it gives up (the sign-up trigger's ten). */
const NICKNAME_DRAWS = 10;

/**
 * The lock an action takes on its post or comment (the class doc): the one its UPDATE of
 * `hidden_at` takes, as the author's own edit and deletion lock their row (ADR-0083 7-13).
 */
const ITEM_LOCK = 'no key update';

/**
 * 운영 처리 (#50, ADR-0081; ADR-0069 decision 2 #45-5, #45-11…#45-14, decision 3 #37-10, decision
 * 4 #50 rows): what an operator does on the admin screen — hide a 근거 글 or a comment, warn a
 * member, give a nickname back to an auto nickname, empty a 소개, remove a profile image, restrict a
 * member's writing (#185, ADR-0082), bring a writing or an account restriction's end forward or
 * lift it, cancel an action, dismiss reports (기각). Restricting an account, which also cancels the
 * member's orders, is AccountRestrictionService's. Chosen by the violation's weight, from the
 * report queue or directly without a report (decision 4 #50, #185); never step by step and never by
 * a count of reports (#45-10, #45-11).
 *
 * Every write is one transaction with its records: the effect (the item's `hidden_at`, the
 * profile), the `moderation_actions` row (reason, operator, time — what the member reads, without
 * the operator, #45-13), the pending reports on the same target resolved as `actioned` (the
 * reporters read 조치함), and the `admin_actions` audit row (admin-audit.test.ts). Effects are
 * immediate (#45-13).
 *
 * An operator may hide their own post or comment, show it again and dismiss reports on themselves,
 * but never warns or restricts themselves, takes away their own profile items or eases an action on
 * themselves: MODERATION_NOT_ALLOWED `own`, and the tables' CHECKs hold it whoever writes. The
 * item's row is locked FOR NO KEY UPDATE first (`ITEM_LOCK`): a report on it
 * holds it shared (ReportsService), so every report committed before the action is resolved by it
 * and none lands on a hidden item after; a new comment or like waits likewise (ADR-0074, ADR-0076).
 * Not FOR UPDATE — no action changes the item's key, and the foreign-key check (FOR KEY SHARE) of a
 * write that names the item in the repeated-link records (`link_uses`, `link_flags`, #187) waits
 * for no action: that write holds the post's comment count from its own comment's insert (#48's
 * trigger) when it names the item, and a hiding's `hidden_at` moves that count, so with FOR UPDATE
 * the two waited for each other (ADR-0083 7-13).
 *
 * Notices (#135, ADR-0161; 52-16, 52-17, 135-1, 135-2, 135-6): every action on a member, its
 * cancellation and a restriction's 감경 and 조기 해제 tell the member acted on, last in the
 * transaction (`notify`, ADR-0157 결정 4) — the action's kind and, for a restriction, its own end;
 * never the operator, a reporter or a reason — and after COMMIT `user:notification` goes to them.
 * A notice's failure fails the write (500, nothing kept — 188-2). A dismissal tells nobody (135-1),
 * nor are the reporters of an actioned report told (52-17: they read 조치함 in their 내역). A second
 * warning or restriction is its own action and its own notice (53-4).
 */
@Injectable()
export class ModerationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly reads: ModerationReadsService,
    private readonly publisher: MarketPublisher,
  ) {}

  /**
   * `POST /admin/moderation/posts/:postId/hide` (#45-5): out of the community list and the
   * profile, the placeholder on its page, no new comment, no edit by its author (who may delete
   * it); its images are served to nobody. Refused: the author's own deletion (`deleted` — the
   * public sees it gone or as its placeholder already) and a hidden post (`hidden`). The author is
   * told '숨김' (#135, M1 — not which item: 135-2).
   */
  async hidePost(
    adminId: string,
    postId: string,
    body: ParsedModerationActionBody,
  ): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      const { posts } = schema;
      const [post] = await tx
        .select({ authorId: posts.authorId, deletedAt: posts.deletedAt, hiddenAt: posts.hiddenAt })
        .from(posts)
        .where(eq(posts.id, postId))
        .for(ITEM_LOCK);
      if (!post) throw notFound('Post');
      if (post.deletedAt !== null) throw refused('deleted');
      if (post.hiddenAt !== null) throw refused('hidden');
      const now = await clockTimestamp(tx);
      await tx.update(posts).set({ hiddenAt: now }).where(eq(posts.id, postId));
      const row: ActionRow = { type: 'hide', userId: post.authorId, postId };
      const recorded = await this.record(
        tx,
        adminId,
        row,
        body,
        { targetType: 'post', targetKey: postId },
        'moderation_post_hide',
        { postId },
      );
      return this.notifyTaken(tx, row, recorded);
    });
    return this.answered(done, adminId);
  }

  /** `POST /admin/moderation/comments/:commentId/hide`: the same for a 댓글 or a 대댓글. */
  async hideComment(
    adminId: string,
    commentId: string,
    body: ParsedModerationActionBody,
  ): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      const { postComments } = schema;
      const [comment] = await tx
        .select({
          authorId: postComments.authorId,
          deletedAt: postComments.deletedAt,
          hiddenAt: postComments.hiddenAt,
        })
        .from(postComments)
        .where(eq(postComments.id, commentId))
        .for(ITEM_LOCK);
      if (!comment) throw notFound('Comment');
      if (comment.deletedAt !== null) throw refused('deleted');
      if (comment.hiddenAt !== null) throw refused('hidden');
      const now = await clockTimestamp(tx);
      await tx.update(postComments).set({ hiddenAt: now }).where(eq(postComments.id, commentId));
      const row: ActionRow = { type: 'hide', userId: comment.authorId, commentId };
      const recorded = await this.record(
        tx,
        adminId,
        row,
        body,
        { targetType: 'comment', targetKey: commentId },
        'moderation_comment_hide',
        { commentId },
      );
      return this.notifyTaken(tx, row, recorded);
    });
    return this.answered(done, adminId);
  }

  /**
   * `POST /admin/moderation/users/:userId/warn` (#45-11: a record and the member's notice only).
   * With a subject — the member's post, comment or profile — the pending reports on it are
   * resolved by the warning; one not the member's is `not_theirs`. Never on an account its member
   * closed (`closed`, #140).
   */
  async warn(
    adminId: string,
    userId: string,
    body: ParsedWarningBody,
  ): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      if (userId === adminId) throw refused('own');
      await this.lockOpenProfile(tx, userId);
      const subject = body.subject;
      const { postId, commentId, target } = await this.subjectOf(tx, userId, subject);
      const row: ActionRow = { type: 'warning', userId, postId, commentId };
      const recorded = await this.record(tx, adminId, row, body, target, 'moderation_warning', {
        subject,
      });
      return this.notifyTaken(tx, row, recorded);
    });
    return this.answered(done, adminId);
  }

  /**
   * `POST /admin/moderation/users/:userId/writing-restriction` (작성 제한, #185, ADR-0082; ADR-0069
   * decision 2 #45-12, decision 4 #185 rows): the member writes no post, comment or 대댓글, edits
   * none of their own and gives no public profile item a new value (#37-9) until it ends — `days`
   * from now (1, 3, 7 or 30, 24 hours each), or 무기한 (`null`) until an operator lifts it — with
   * the reason the member reads. From the report queue (a subject, a warning's: its pending reports
   * are resolved, 조치함) or directly (decision 4 #185 «운영자가 사용자를 골라 직접 걸 수 있다»).
   * Effective at its commit (#45-13): the member's profile row is locked FOR UPDATE first — every
   * post, comment and edit holds it shared until its commit (`assertWriter`), and every public item
   * write locks it — so a write in flight commits before it and none after gets past it. A member
   * restricted already keeps the one that ends later (#45-12): this is recorded as its own action
   * and the latest end among the standing ones governs (`writingRestrictionOf`), so a shorter one
   * changes nothing and a longer one takes over at once. Never on the acting operator (`own`), nor
   * on an account its member closed (`closed`, #140 — owner decision 2026-10-23 (2차) 1). What the
   * member wrote stays as it is (#139·#45-12 «그대로 둔다»).
   */
  async restrictWriting(
    adminId: string,
    userId: string,
    body: ParsedWritingRestrictionBody,
  ): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      if (userId === adminId) throw refused('own');
      await this.lockOpenProfile(tx, userId);
      const subject = body.subject;
      const { postId, commentId, target } = await this.subjectOf(tx, userId, subject);
      const now = await clockTimestamp(tx);
      const endsAt = writingRestrictionEndOf(now, body.days);
      const row: ActionRow = { type: 'writing_restriction', userId, postId, commentId, endsAt };
      const recorded = await this.record(
        tx,
        adminId,
        row,
        body,
        target,
        'moderation_writing_restriction',
        { subject, days: body.days, endsAt: endsAt?.toISOString() ?? null },
        undefined,
        now,
      );
      return this.notifyTaken(tx, row, recorded);
    });
    return this.answered(done, adminId);
  }

  /**
   * `POST /admin/moderation/actions/:actionId/shorten` (감경, ADR-0069 decision 2 #45-14: «감경은
   * 운영자가 사유를 남기고 제한의 끝나는 시각을 앞당기는 기능», 무기한 to a term included): a
   * writing or an account restriction's end brought forward to `endsAt`, which is still
   * to come — a lift ends it now — and earlier than its end now. The change is recorded with the
   * end before, the reason (operators only, as a cancellation's) and who and when
   * (`restriction_end_changes`, `admin_actions`). The member reads the new end.
   */
  async shortenRestriction(
    adminId: string,
    actionId: string,
    endsAt: Date,
    reason: string,
  ): Promise<AdminModerationAction> {
    return this.answered(
      await this.changeEnd(adminId, actionId, 'shorten', reason, endsAt),
      adminId,
    );
  }

  /**
   * `POST /admin/moderation/actions/:actionId/lift` (조기 해제, ADR-0069 decision 2 #45-12: «운영자가
   * 일찍 풀 수 있다»): the restriction ends now — its end set to the database clock's now, the
   * action kept as it was given (unlike a cancellation, which voids it). Recorded as a shortening
   * is, of the kind `lift`. Other standing restrictions of the member, if any, stand: each is
   * lifted on its own.
   */
  async liftRestriction(
    adminId: string,
    actionId: string,
    reason: string,
  ): Promise<AdminModerationAction> {
    return this.answered(await this.changeEnd(adminId, actionId, 'lift', reason), adminId);
  }

  /**
   * `POST /admin/moderation/users/:userId/nickname-reset` (#37-10): the nickname back to an auto
   * nickname, drawn as the sign-up trigger draws one (`user_` and four of AUTO_NICKNAME_ALPHABET)
   * under the same rules (#57-6) — never one another account has, ignoring case, nor one held from
   * the member (`nickname_held()`), each candidate under its nickname lock. The nickname taken away
   * is held for NICKNAME_HOLD_DAYS from everybody, the member included (owner decision 2026-10-21:
   * the hold other accounts get — a `nickname_holds` row naming no account, ADR-0081), and kept for
   * operators (`profile_item_removals`). The hold names the action (`action_id`) and starts at the
   * action's own time, so its cancellation finds it (`cancel`) and the member's 조치·신고 내역 counts
   * its 30 days from the action. The member's 30-day change interval is waived (the same
   * decision): `nickname_changed_at` is cleared, so they pick a new nickname at once, and that pick
   * starts the 30 days again (NicknameService). An auto nickname already is `nothing_to_remove`.
   */
  async resetNickname(
    adminId: string,
    userId: string,
    body: ParsedModerationActionBody,
  ): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      if (userId === adminId) throw refused('own');
      const profile = await this.lockProfile(tx, userId);
      // A closed account has no nickname at all (#140): nothing to take away either.
      const { nickname } = profile;
      if (nickname === null || isAutoNickname(nickname)) throw refused('nothing_to_remove');
      const now = await clockTimestamp(tx);
      await this.giveAutoNickname(tx, userId, nickname);
      await tx
        .update(schema.profiles)
        .set({ nicknameChangedAt: null })
        .where(eq(schema.profiles.userId, userId));
      const row: ActionRow = { type: 'nickname_reset', userId };
      const recorded = await this.record(
        tx,
        adminId,
        row,
        body,
        { targetType: 'profile', targetKey: userId },
        'moderation_nickname_reset',
        {},
        { nickname },
        now,
      );
      await tx
        .insert(schema.nicknameHolds)
        .values({ nickname, userId: null, releasedAt: now, actionId: recorded.actionId });
      // After the hold: the notice is the transaction's last statement (ADR-0157 결정 4).
      return this.notifyTaken(tx, row, recorded);
    });
    return this.answered(done, adminId);
  }

  /** `POST /admin/moderation/users/:userId/bio-clear` (#37-10): the 소개 emptied, kept for operators. */
  async clearBio(
    adminId: string,
    userId: string,
    body: ParsedModerationActionBody,
  ): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      if (userId === adminId) throw refused('own');
      const profile = await this.lockProfile(tx, userId);
      if (profile.bio === null) throw refused('nothing_to_remove');
      await tx.update(schema.profiles).set({ bio: null }).where(eq(schema.profiles.userId, userId));
      const row: ActionRow = { type: 'bio_clear', userId };
      const recorded = await this.record(
        tx,
        adminId,
        row,
        body,
        { targetType: 'profile', targetKey: userId },
        'moderation_bio_clear',
        {},
        { bio: profile.bio },
      );
      return this.notifyTaken(tx, row, recorded);
    });
    return this.answered(done, adminId);
  }

  /**
   * `POST /admin/moderation/users/:userId/image-remove` (#37-10, ADR-0079 7-6): the profile lets go
   * of its image, and the image stays — its `media_objects` row and its bytes, attached and named
   * by no profile, so `GET /media/:mediaId` serves it to nobody — kept for operators
   * (`profile_item_removals`, read at `GET /admin/media/:mediaId`) until #184 removes it.
   */
  async removeImage(
    adminId: string,
    userId: string,
    body: ParsedModerationActionBody,
  ): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      if (userId === adminId) throw refused('own');
      const profile = await this.lockProfile(tx, userId);
      if (profile.imageId === null) throw refused('nothing_to_remove');
      await tx
        .update(schema.profiles)
        .set({ imageId: null })
        .where(eq(schema.profiles.userId, userId));
      const row: ActionRow = { type: 'image_remove', userId };
      const recorded = await this.record(
        tx,
        adminId,
        row,
        body,
        { targetType: 'profile', targetKey: userId },
        'moderation_image_remove',
        {},
        { imageId: profile.imageId },
      );
      return this.notifyTaken(tx, row, recorded);
    });
    return this.answered(done, adminId);
  }

  /**
   * `POST /admin/moderation/actions/:actionId/cancel` (decision 4 #50 «사유를 남기고 취소», #45-14:
   * how an accepted appeal is answered): the action no longer stands — a hiding's item shows again
   * (`hidden_at` cleared); a restriction ends at once (only standing ones count, restrictions.ts —
   * its end is left as it was, the record of what was given, ended or not; the orders an account
   * restriction cancelled stay cancelled); a profile item is not restored (#37-10: the member sets
   * it again). A
   * nickname reset's hold of the nickname it took away becomes the member's (owner decision
   * 2026-10-22: «그 보류가 본인의 것이 됨 … 닉네임을 저절로 되살리지는 않음»): the hold the reset wrote
   * (`action_id`) names the member from then on, so they may pick that nickname again, and every
   * other account stays held for the rest of the 30 days from the reset — the hold a member's own
   * change gives (`nickname_held()`). No interval is written: while that hold stands the member
   * picks that nickname with no interval even after changing to another since the reset — once:
   * taken back and given up again, it waits the interval — and any other nickname keeps the
   * interval (NicknameService's `handedBack`, owner decisions 2026-10-22 (2차) 1 and (4차) 1,
   * ADR-0081 7-13). Past the hold (30 days from the reset) there is nothing left to hand:
   * the nickname is anybody's, the member's interval applies to it as to any. Under
   * that nickname's lock (`lockNicknames`), the lock a pick of it takes: a pick in flight is
   * answered before the hold changes hands, and one that comes while this runs waits for it and
   * reads the hold as handed. The reports it resolved stay resolved (조치함 is what was done).
   * Refused: an operator whose admin role was revoked meanwhile (FORBIDDEN, asked under the
   * admin-roles lock, the first one taken), an action on the acting operator but a hiding (`own`)
   * and one cancelled already (`cancelled`). The member is told of the cancellation and the kind
   * (#135, M8; 52-16 '그 취소' — an ended restriction's too), never the reason.
   */
  async cancel(adminId: string, actionId: string, reason: string): Promise<AdminModerationAction> {
    const done = await this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      const { moderationActions, posts, postComments } = schema;
      const [action] = await tx
        .select()
        .from(moderationActions)
        .where(eq(moderationActions.id, actionId))
        .for('update');
      if (!action) throw notFound('Action');
      if (action.userId === adminId && action.type !== 'hide') throw refused('own');
      if (action.cancelledAt !== null) throw refused('cancelled');
      if (action.type === 'hide') {
        // The item's row after the action's. A hiding of the same item meanwhile holds the item
        // first and finds it hidden (`hidden`) before it reaches the action: no lock is waited for
        // in the other order.
        if (action.postId !== null) {
          await tx.update(posts).set({ hiddenAt: null }).where(eq(posts.id, action.postId));
        } else if (action.commentId !== null) {
          await tx
            .update(postComments)
            .set({ hiddenAt: null })
            .where(eq(postComments.id, action.commentId));
        }
      } else if (action.type === 'nickname_reset') {
        await this.handHoldOver(tx, action.id, action.userId);
      }
      const now = await clockTimestamp(tx);
      await tx
        .update(moderationActions)
        .set({ cancelledAt: now, cancelledBy: adminId, cancelReason: reason })
        .where(eq(moderationActions.id, actionId));
      await this.audit(tx, adminId, 'moderation_cancel', 'moderation_action', actionId, {
        actionId,
        type: action.type,
        userId: action.userId,
        reason,
      });
      return {
        id: actionId,
        at: now,
        notified: await this.notify(tx, [moderationCancelNotificationInput(action, now)]),
      };
    });
    return this.answered(done, adminId);
  }

  /**
   * `POST /admin/reports/dismiss` (기각: nothing done to anyone, #45-11): the reports named — the
   * ones the operator's screen showed, so one that arrived since stays pending — each pending, one
   * on the acting operator's own item or profile too. The reporters read 기각; nobody is notified
   * (#135: 135-1 — nothing was done to the reported member; 52-17 — nor the reporters). The
   * reports are locked in id order, the order an action takes the ones it resolves
   * (`resolveReports`), so a dismissal and an action on the same reports wait for each other
   * instead of deadlocking. Its one `report_dismiss` record names every report it closed in
   * `payload.reportIds` — always the whole array: the observation metrics (#96, ADR-0169) read it
   * to know which reports one dismissal closed (ADR-0167 결과 5).
   */
  async dismiss(
    adminId: string,
    reportIds: readonly string[],
    reason: string,
  ): Promise<AdminReport[]> {
    const ids = [...new Set(reportIds)];
    await this.db.transaction(async (tx) => {
      const { reports } = schema;
      const rows = await tx
        .select({ id: reports.id, status: reports.status })
        .from(reports)
        .where(inArray(reports.id, ids))
        .orderBy(reports.id)
        .for('update');
      if (rows.length !== ids.length) {
        throw new AppError('NOT_FOUND', {
          message: 'Report not found',
          details: [{ path: ['reportIds'], message: 'no such report' }],
        });
      }
      if (rows.some((row) => row.status !== 'pending')) throw refused('resolved');
      const now = await clockTimestamp(tx);
      await tx
        .update(reports)
        .set({ status: 'dismissed', resolvedAt: now, resolvedBy: adminId, dismissalReason: reason })
        .where(inArray(reports.id, ids));
      await this.audit(tx, adminId, 'report_dismiss', null, null, { reportIds: ids, reason });
    });
    return this.reads.reports(this.db, inArray(schema.reports.id, ids), adminId);
  }

  /**
   * The records of an action, in its transaction: the action, what a profile action took away, the
   * pending reports on `target` resolved by it, and the audit row. Answers the action's id and
   * time. `at` is the action's time when the caller wrote something at that instant (a nickname
   * reset's hold); the database clock's now otherwise. Also AccountRestrictionService's.
   */
  async record(
    tx: Tx,
    adminId: string,
    row: ActionRow,
    body: ActionReason,
    target: ReportTarget | null,
    auditType: AdminActionType,
    payload: Record<string, unknown>,
    removed?: { nickname?: string; bio?: string; imageId?: string },
    at?: Date,
  ): Promise<RecordedAction> {
    const { moderationActions, profileItemRemovals } = schema;
    const now = at ?? (await clockTimestamp(tx));
    let action: { id: string } | undefined;
    try {
      [action] = await tx
        .insert(moderationActions)
        .values({
          type: row.type,
          userId: row.userId,
          postId: row.postId ?? null,
          commentId: row.commentId ?? null,
          reason: body.reason,
          note: body.note,
          memo: row.memo ?? null,
          requestId: row.requestId ?? null,
          createdBy: adminId,
          createdAt: now,
          endsAt: row.endsAt ?? null,
        })
        .returning({ id: moderationActions.id });
    } catch (error) {
      // Another operator's hiding of the same item committed first, past this one's row lock
      // only if the item was never locked — kept as the database's answer.
      if (STANDING_HIDE_INDEXES.some((index) => isPgError(error, PG_UNIQUE_VIOLATION, index))) {
        throw refused('hidden');
      }
      throw error;
    }
    const actionId = action!.id;
    if (removed !== undefined) {
      await tx.insert(profileItemRemovals).values({
        actionId,
        nickname: removed.nickname ?? null,
        bio: removed.bio ?? null,
        imageId: removed.imageId ?? null,
      });
    }
    const resolved =
      target === null ? [] : await this.resolveReports(tx, adminId, target, actionId, now);
    await this.audit(tx, adminId, auditType, 'moderation_action', actionId, {
      actionId,
      userId: row.userId,
      ...payload,
      reason: body.reason,
      note: body.note,
      reportIds: resolved.map((report) => report.id),
    });
    return { actionId, at: now };
  }

  /**
   * The member's `moderation_action_taken` notice of an action `record` wrote (#135, M1–M7): the
   * kind and a restriction's own end (135-6), last in the transaction.
   */
  private async notifyTaken(tx: Tx, row: ActionRow, recorded: RecordedAction): Promise<Notified> {
    const input = moderationActionNotificationInput({
      id: recorded.actionId,
      type: row.type,
      userId: row.userId,
      endsAt: row.endsAt ?? null,
      createdAt: recorded.at,
    });
    return { id: recorded.actionId, at: recorded.at, notified: await this.notify(tx, [input]) };
  }

  /**
   * The write's ONE `createNotifications` call (ADR-0157 결정 4): last in its transaction — nothing
   * locks after it but the COMMIT. Answers the accounts it reached, for `answered` to signal.
   */
  private async notify(tx: Tx, inputs: readonly NotificationInput[]): Promise<string[]> {
    return notifiedUserIds(await createNotifications(tx, inputs));
  }

  /**
   * After COMMIT: `user:notification` to whom the write's notice reached (best effort,
   * MarketPublisher — a failure names no member), then the action as the operator reads it. Also
   * AccountRestrictionService's.
   */
  async answered(done: Notified, adminId: string): Promise<AdminModerationAction> {
    await Promise.all(
      done.notified.map((userId) => this.publisher.publishUser(userId, notificationEvent(done.at))),
    );
    return this.answer(done.id, adminId);
  }

  /**
   * The pending reports on `target`, resolved as `actioned` by the action: locked first in id
   * order — the order a dismissal locks the reports it names (`dismiss`) — and only then updated.
   * A dismissal takes no lock on the item or the profile, so nothing else puts the two in turn; an
   * UPDATE alone would take the rows in its scan's order (intake time, or where they lie), and a
   * dismissal and an action on the same reports at once could each hold one the other waits for
   * (a deadlock, 40P01 — a 500 to one operator). After a wait the lock reads the row again, so a
   * report a dismissal closed meanwhile is no longer pending and is left as it was.
   */
  private async resolveReports(
    tx: Tx,
    adminId: string,
    target: ReportTarget,
    actionId: string,
    now: Date,
  ): Promise<{ id: string }[]> {
    const { reports } = schema;
    const pending = await tx
      .select({ id: reports.id })
      .from(reports)
      .where(
        and(
          eq(reports.status, 'pending'),
          eq(reports.targetType, target.targetType),
          eq(reports.targetKey, target.targetKey),
        ),
      )
      .orderBy(reports.id)
      .for('update');
    if (pending.length === 0) return [];
    return tx
      .update(reports)
      .set({ status: 'actioned', resolvedAt: now, resolvedBy: adminId, actionId })
      .where(
        and(
          inArray(
            reports.id,
            pending.map((report) => report.id),
          ),
          eq(reports.status, 'pending'),
        ),
      )
      .returning({ id: reports.id });
  }

  /**
   * What a warning or a restriction is about (`subject`, optional): the member's post or comment,
   * locked for the write after the member's profile (the order an edit of it takes them in,
   * `assertWriter`), or their profile — the target whose pending reports the action resolves. One
   * not the member's is `not_theirs`; one unknown NOT_FOUND. Also AccountRestrictionService's.
   */
  async subjectOf(
    tx: Tx,
    userId: string,
    subject: WarningSubject | null,
  ): Promise<ResolvedSubject> {
    if (subject?.type === 'post') {
      const [post] = await tx
        .select({ authorId: schema.posts.authorId })
        .from(schema.posts)
        .where(eq(schema.posts.id, subject.postId))
        .for(ITEM_LOCK);
      if (!post) throw notFound('Post');
      if (post.authorId !== userId) throw refused('not_theirs');
      return {
        postId: subject.postId,
        commentId: null,
        target: { targetType: 'post', targetKey: subject.postId },
      };
    }
    if (subject?.type === 'comment') {
      const [comment] = await tx
        .select({ authorId: schema.postComments.authorId })
        .from(schema.postComments)
        .where(eq(schema.postComments.id, subject.commentId))
        .for(ITEM_LOCK);
      if (!comment) throw notFound('Comment');
      if (comment.authorId !== userId) throw refused('not_theirs');
      return {
        postId: null,
        commentId: subject.commentId,
        target: { targetType: 'comment', targetKey: subject.commentId },
      };
    }
    if (subject?.type === 'profile') {
      return {
        postId: null,
        commentId: null,
        target: { targetType: 'profile', targetKey: userId },
      };
    }
    return { postId: null, commentId: null, target: null };
  }

  /**
   * A writing or an account restriction's end brought forward (`shortenRestriction`,
   * `liftRestriction`), in one transaction: the admin role read again under its lock (FORBIDDEN
   * once revoked), the action locked, the rules, the new end, its `restriction_end_changes` row and
   * the audit row. Refused: an action on the acting operator (`own` — another operator lifts an
   * operator's, as they cancel it, decision 4 #50), another type (`not_restriction`), a cancelled
   * one (`cancelled`), one ended already (`ended` — by the database clock, read after the lock),
   * and for a shortening an end not to come (`end_passed`) or not earlier than the end now
   * (`not_earlier`; any is, for 무기한). The trigger `moderation_actions_keep_record` holds the same:
   * earlier only, never 무기한 again, never once ended. No lock on the member's profile: an earlier
   * end only opens what a write in flight was refused. Last, the member's notice of the change
   * (#135, M9: the kind, the change and the new end — 52-16, 135-5 (h)).
   */
  private async changeEnd(
    adminId: string,
    actionId: string,
    kind: RestrictionEndChangeKind,
    reason: string,
    requested?: Date,
  ): Promise<Notified> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      const { moderationActions, restrictionEndChanges } = schema;
      const [action] = await tx
        .select({
          userId: moderationActions.userId,
          type: moderationActions.type,
          endsAt: moderationActions.endsAt,
          cancelledAt: moderationActions.cancelledAt,
        })
        .from(moderationActions)
        .where(eq(moderationActions.id, actionId))
        .for('update');
      if (!action) throw notFound('Action');
      if (action.userId === adminId) throw refused('own');
      if (!isRestriction(action.type)) throw refused('not_restriction');
      if (action.cancelledAt !== null) throw refused('cancelled');
      const now = await clockTimestamp(tx);
      if (action.endsAt !== null && action.endsAt.getTime() <= now.getTime()) {
        throw refused('ended');
      }
      const endsAt = kind === 'lift' ? now : requested!;
      if (kind === 'shorten') {
        if (endsAt.getTime() <= now.getTime()) throw refused('end_passed');
        if (action.endsAt !== null && endsAt.getTime() >= action.endsAt.getTime()) {
          throw refused('not_earlier');
        }
      }
      await tx.update(moderationActions).set({ endsAt }).where(eq(moderationActions.id, actionId));
      const [change] = await tx
        .insert(restrictionEndChanges)
        .values({
          actionId,
          kind,
          previousEndsAt: action.endsAt,
          endsAt,
          reason,
          createdBy: adminId,
          createdAt: now,
        })
        .returning({ id: restrictionEndChanges.id });
      await this.audit(
        tx,
        adminId,
        kind === 'lift' ? 'moderation_restriction_lift' : 'moderation_restriction_shorten',
        'moderation_action',
        actionId,
        {
          actionId,
          userId: action.userId,
          previousEndsAt: action.endsAt?.toISOString() ?? null,
          endsAt: endsAt.toISOString(),
          reason,
        },
      );
      const input = restrictionEndChangeNotificationInput(
        { id: change!.id, kind, endsAt, createdAt: now },
        { id: actionId, type: action.type, userId: action.userId },
      );
      return { id: actionId, at: now, notified: await this.notify(tx, [input]) };
    });
  }

  /** The `admin_actions` row of a write (admin-audit.test.ts), in its transaction. */
  private async audit(
    tx: Tx,
    adminId: string,
    type: AdminActionType,
    targetType: string | null,
    targetId: string | null,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.insert(schema.adminActions).values({ adminId, type, targetType, targetId, payload });
  }

  /**
   * A cancelled nickname reset's hold, handed to the member (`cancel`): the hold the reset wrote
   * (`nickname_holds.action_id`) names the member from now on. Taken under that nickname's lock
   * (`lockNicknames`, `lock_nickname` in SQL), as every nickname write and every pick of
   * a nickname is, after the action's row: nothing takes a nickname's lock and then an action's.
   * A reset whose hold is gone (#184 removes it past the 30 days) hands nothing.
   */
  private async handHoldOver(tx: Tx, actionId: string, userId: string): Promise<void> {
    const { nicknameHolds, profiles } = schema;
    // A member who closed the account gets nothing back (#140, ADR-0081 결과 5): the closure cut
    // every hold's link to it (#57-18 «계정과의 연결을 끊은 채»), and this one stays held from
    // everybody for the rest of its 30 days. FOR KEY SHARE waits for a closure in flight (it holds
    // the profile FOR UPDATE), so its commit is seen; taken before the nickname's lock, the order
    // the closure takes them in. `nickname_holds_open_account` refuses a hold naming a closed
    // account anyway.
    const [member] = await tx
      .select({ closedAt: profiles.closedAt })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1)
      .for('key share');
    if (member?.closedAt != null) return;
    const [hold] = await tx
      .select({ id: nicknameHolds.id, nickname: nicknameHolds.nickname })
      .from(nicknameHolds)
      .where(eq(nicknameHolds.actionId, actionId))
      .limit(1);
    if (!hold) return;
    await lockNicknames(tx, [hold.nickname]);
    await tx.update(nicknameHolds).set({ userId }).where(eq(nicknameHolds.id, hold.id));
  }

  /**
   * The member's profile row, locked for the write (a report on the profile holds it shared). Also
   * AccountRestrictionService's.
   */
  async lockProfile(tx: Tx, userId: string) {
    const { profiles } = schema;
    const [profile] = await tx
      .select({
        nickname: profiles.nickname,
        bio: profiles.bio,
        imageId: profiles.imageId,
        closedAt: profiles.closedAt,
      })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1)
      .for('update');
    if (!profile) throw notFound('User');
    return profile;
  }

  /**
   * The member's profile row locked as `lockProfile` does, for a new action against them — a
   * warning, a writing restriction (an account restriction asks the same itself): refused
   * (`closed`) once the member closed the account (탈퇴 #140, owner decision 2026-10-23 (2차) 1,
   * ADR-0086). The closure holds the same row FOR UPDATE from its start, so an action in flight
   * commits before it (and the closure, refused by none of them but a standing restriction, sees
   * it), and one that comes later waits for the closure and reads the account closed.
   */
  private async lockOpenProfile(tx: Tx, userId: string) {
    const profile = await this.lockProfile(tx, userId);
    if (profile.closedAt !== null) throw refused('closed');
    return profile;
  }

  /**
   * Draws an auto nickname for the member and writes it (`resetNickname`): each candidate under the
   * nickname locks of the one given up and itself (`lockNicknames`, the order every nickname write
   * takes them in), skipped while held from the member or taken by another account in any case.
   * The write runs in a savepoint, so a candidate that turns out taken after all is one more draw.
   */
  private async giveAutoNickname(tx: Tx, userId: string, current: string): Promise<void> {
    const { profiles } = schema;
    for (let draw = 1; draw <= NICKNAME_DRAWS; draw += 1) {
      let candidate = AUTO_NICKNAME_PREFIX;
      for (let i = 0; i < AUTO_NICKNAME_SUFFIX_LENGTH; i += 1) {
        candidate += AUTO_NICKNAME_ALPHABET[randomInt(AUTO_NICKNAME_ALPHABET.length)];
      }
      await lockNicknames(tx, [current, candidate]);
      if (await isNicknameHeld(tx, candidate, userId)) continue;
      const [taken] = await tx
        .select({ one: sql`1` })
        .from(profiles)
        .where(sql`lower(${profiles.nickname}) = lower(${candidate})`)
        .limit(1);
      if (taken) continue;
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint
            .update(profiles)
            .set({ nickname: candidate })
            .where(eq(profiles.userId, userId));
        });
        return;
      } catch (error) {
        if (isPgError(error, PG_UNIQUE_VIOLATION, NICKNAME_UNIQUE_INDEX)) continue;
        throw error;
      }
    }
    throw new AppError('INTERNAL', {
      message: `No free auto nickname after ${String(NICKNAME_DRAWS)} draws`,
    });
  }

  /** The action as operators read it, after its commit. */
  private async answer(actionId: string, adminId: string): Promise<AdminModerationAction> {
    const [action] = await this.reads.actions(
      this.db,
      eq(schema.moderationActions.id, actionId),
      adminId,
    );
    if (!action) throw notFound('Action');
    return action;
  }
}

export function refused(reason: ModerationRefusal): AppError {
  const details: ModerationNotAllowedDetails = { reason };
  return new AppError('MODERATION_NOT_ALLOWED', { message: `Not allowed: ${reason}`, details });
}

export function notFound(what: 'Post' | 'Comment' | 'User' | 'Action'): AppError {
  return new AppError('NOT_FOUND', { message: `${what} not found` });
}
