import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  hasStandingConsent,
  awaitingDraftReview,
  nextAllowedReviewDelivery,
  processDraftReviewAlerts,
  schema,
  type Db,
} from '@buddha/db';
import {
  ADMIN_ALERT_TIMING,
  ADMIN_ALERTS_PATH,
  type AdminAlertChannel,
  type AdminAlertNotSentReason,
  PHONE_VERIFICATION_LIMITS,
} from '@buddha/shared';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { type Env } from '../config/env.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { MAILER } from '../mail/mail.provider.js';
import { type Mailer } from '../mail/mailer.js';
import { MAIL_TEMPLATES } from '../mail/templates.js';
import { lockSends } from '../phone-verification/phone-verification.service.js';
import { SMS_SENDER, type SmsSender, sendOutcome } from '../sms/sms-sender.js';
import { ADMIN_ALERT_OUTBOUND } from './admin-alert-outbound.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const deliveries = schema.adminAlertDeliveries;

/** The most rounds of ADMIN_ALERT_TIMING.batchSize one pass goes through; the rest wait. */
const ROUNDS_PER_PASS = 10;

/** A delivery taken for its send, with the contact read for this send only. */
interface Taken {
  readonly id: string;
  readonly channel: AdminAlertChannel;
  readonly attempts: number;
  /** The verified number (SMS) or address (email): held in memory for the send, never stored. */
  readonly contact: string;
}

/** What one `dispatchDue` did, by result (the tests' and the log's; no account, no contact). */
export interface AdminAlertDispatchSummary {
  sent: number;
  notSent: number;
  deferred: number;
  retried: number;
  failed: number;
  unconfirmed: number;
}

/**
 * 관리자 알림 발송기 (#397, ADR-0218): the ONE dispatcher of the admin alert outbox, in the API —
 * the process that holds the senders (알리고, SES). Whatever wrote the alert (an API request, a
 * worker job: @buddha/db `enqueueAdminAlert`), its deliveries go out from here.
 *
 * Every ADMIN_ALERT_TIMING.dispatchIntervalMs (off under NODE_ENV=test, whose suites call
 * `dispatchDue`), one pass:
 * 1. A delivery left `sending` past the lease (a dispatcher that stopped while sending it) is
 *    `unconfirmed`: it may have gone, so it is never sent again.
 * 2. It lists the due `pending` deliveries and takes them ONE AT A TIME, each in its own
 *    transaction (FOR UPDATE SKIP LOCKED, so two API containers during a deploy never take one
 *    twice): `not_sent` for an account no longer an admin, for outbound off or a sender with no
 *    configuration (`channel_off`: production until the owner's answer, ADR-0218 결정 7), for an
 *    admin whose consent step does not stand (`no_consent`: a seed admin that never onboarded,
 *    or one a revision asks to agree again — 결정 7, I-13) — all three decided before any contact
 *    is read — then for no verified number or address, or for the day's SMS limit — the 본인확인
 *    codes and the admin texts of the last 24 hours, counted under the lock every code send
 *    takes, against PHONE_VERIFICATION_LIMITS.serviceDailySends. Otherwise `sending`, an attempt
 *    counted.
 * 3. After that commits it sends that one and records the result: `sent`; a refusal (알리고's,
 *    the mail server's) waits ADMIN_ALERT_TIMING.retryDelaysSeconds and is `failed` after
 *    maxAttempts; an SMS whose answer was lost (or whose rejection does not say) is
 *    `unconfirmed`, never resent. Only then is the next one taken.
 *
 * So `sending` is only ever the one delivery in a sender's hands: a stop — a deploy's SIGTERM, a
 * crash, a database error recording a result — leaves every delivery not yet taken `pending`, and
 * shutdown takes no new one once it starts.
 *
 * The number or the address is read only for a delivery about to be sent — an admin's whose
 * consent step stands, with outbound on and its channel's sender configured — and only its
 * channel's, then handed to the sender; neither is stored, logged or answered. With outbound off
 * (production until the owner's answer, ADR-0218 결정 7) no contact is read at all.
 */
@Injectable()
export class AdminAlertDispatcher implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('AdminAlertDispatcher');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private reviewSweep: Promise<unknown> | undefined;
  /** Set when shutdown starts: no delivery is taken after it. */
  private stopping = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(ADMIN_ALERT_OUTBOUND) private readonly outbound: boolean,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') return;
    if (!this.outbound) {
      this.logger.log(
        'outbound admin alerts are off in this deployment (ADR-0218): every delivery is ' +
          'recorded as not sent (channel_off) and the alerts stay on the admin list',
      );
    }
    this.timer = setInterval(() => {
      this.tick();
    }, ADMIN_ALERT_TIMING.dispatchIntervalMs);
    // Never what keeps the process (or a test runner) alive.
    this.timer.unref();
  }

  /**
   * Takes no new delivery and waits for the one being sent, if any: the rest stay `pending` for
   * the next API. A send that outlives the container's grace period is the only `sending` left.
   */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await Promise.all([this.running, this.reviewSweep]);
  }

  // The in-app queue and its reminders run even when outbound is disabled.
  // Never let a slow sender hold up the sweep or a failed sweep stop delivery.
  private tick(): void {
    if (this.stopping) return;
    if (this.reviewSweep === undefined) {
      this.reviewSweep = processDraftReviewAlerts(this.db)
        .catch(() => {
          this.logger.error('draft review alert sweep failed');
        })
        .finally(() => {
          this.reviewSweep = undefined;
        });
    }
    if (this.running !== undefined) return;
    this.running = this.dispatchDue()
      .catch((error: unknown) => {
        this.logger.error(
          `admin alert dispatch failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        this.running = undefined;
      });
  }

  /**
   * Expires the stale sends, then takes and sends the due deliveries one by one, a round of
   * ADMIN_ALERT_TIMING.batchSize at a time, until none is left, ROUNDS_PER_PASS rounds went or
   * shutdown started (the rest wait for the next pass). The tests' entry point.
   */
  async dispatchDue(): Promise<AdminAlertDispatchSummary> {
    const summary: AdminAlertDispatchSummary = {
      sent: 0,
      notSent: 0,
      deferred: 0,
      retried: 0,
      failed: 0,
      unconfirmed: 0,
    };
    summary.unconfirmed += await this.expireStaleSends();
    for (let round = 0; round < ROUNDS_PER_PASS && !this.stopping; round += 1) {
      const due = await this.dueIds();
      let decided = 0;
      for (const id of due) {
        if (this.stopping) break;
        const taken = await this.take(id);
        // Another dispatcher holds it (a deploy's second API), or it is no longer due.
        if (taken === undefined) continue;
        decided += 1;
        if (taken === 'not_sent') summary.notSent += 1;
        else if (taken === 'deferred') summary.deferred += 1;
        else summary[await this.send(taken)] += 1;
      }
      if (decided === 0 || due.length < ADMIN_ALERT_TIMING.batchSize) break;
    }
    if (summary.sent + summary.retried + summary.failed + summary.unconfirmed > 0) {
      this.logger.log(
        `admin alerts: ${String(summary.sent)} sent, ${String(summary.notSent)} not sent, ` +
          `${String(summary.retried)} to retry, ${String(summary.failed)} failed, ` +
          `${String(summary.unconfirmed)} unconfirmed`,
      );
    }
    return summary;
  }

  /** Step 1: `sending` past the lease is `unconfirmed`. Returns how many. */
  private async expireStaleSends(): Promise<number> {
    const rows = await this.db
      .update(deliveries)
      .set({ status: 'unconfirmed', finishedAt: sql`now()` })
      .where(
        and(
          eq(deliveries.status, 'sending'),
          lte(
            deliveries.claimedAt,
            sql`now() - make_interval(secs => ${ADMIN_ALERT_TIMING.sendingLeaseSeconds})`,
          ),
        ),
      )
      .returning({ id: deliveries.id });
    return rows.length;
  }

  /** The due `pending` deliveries, oldest due first, a round's worth (unlocked: `take` locks). */
  private async dueIds(): Promise<string[]> {
    const rows = await this.db
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(and(eq(deliveries.status, 'pending'), lte(deliveries.nextAttemptAt, sql`now()`)))
      .orderBy(asc(deliveries.nextAttemptAt), asc(deliveries.id))
      .limit(ADMIN_ALERT_TIMING.batchSize);
    return rows.map((row) => row.id);
  }

  /**
   * Step 2, in one transaction for one delivery: still `pending` and due, and not held by another
   * dispatcher, it is decided — `not_sent` with its reason, or `sending` with an attempt counted
   * (returned with its contact, to be sent at once). Undefined when it was not there to take.
   * `not_admin` and `channel_off` are decided from the locked row alone, `no_consent` from the
   * account's consent records (the gate 본인확인 asks too, `hasStandingConsent`): the contact is
   * read only after them (`contactOf`), so outbound off reads no number and no address, and
   * neither is read for an admin who never agreed or has to agree again.
   */
  private async take(id: string): Promise<Taken | 'not_sent' | 'deferred' | undefined> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          recipientId: deliveries.recipientId,
          channel: deliveries.channel,
          attempts: deliveries.attempts,
          type: schema.adminAlerts.type,
          runId: sql<string | null>`${schema.adminAlerts.params} ->> 'runId'`,
          role: schema.profiles.role,
          closedAt: schema.profiles.closedAt,
        })
        .from(deliveries)
        .innerJoin(schema.adminAlerts, eq(schema.adminAlerts.id, deliveries.alertId))
        .leftJoin(schema.profiles, eq(schema.profiles.userId, deliveries.recipientId))
        .where(
          and(
            eq(deliveries.id, id),
            eq(deliveries.status, 'pending'),
            lte(deliveries.nextAttemptAt, sql`now()`),
          ),
        )
        .for('update', { of: deliveries, skipLocked: true });
      if (row === undefined) return undefined;

      const channel = row.channel as AdminAlertChannel;
      const refuse = async (reason: AdminAlertNotSentReason) => {
        await tx
          .update(deliveries)
          .set({ status: 'not_sent', reason, finishedAt: sql`now()` })
          .where(eq(deliveries.id, id));
        return 'not_sent' as const;
      };
      if (row.role !== 'admin' || row.closedAt !== null) return refuse('not_admin');
      if (!this.outbound || !this.configured(channel)) return refuse('channel_off');
      // A daytime alert or a refused attempt may only become due at night.
      // Leave the same row pending until opening, preserving the attempt count.
      const review = row.type === 'draft_review_ready' || row.type === 'draft_review_reminder';
      const checkReview = async (claim = false) => {
        if (!review) return;
        if (!(await awaitingDraftReview(tx, row.runId, claim))) return refuse('review_closed');
        const next = await nextAllowedReviewDelivery(
          tx,
          row.runId,
          row.recipientId,
          await clockTimestamp(tx),
        );
        if (!next) return;
        await tx.update(deliveries).set({ nextAttemptAt: next }).where(eq(deliveries.id, id));
        return 'deferred' as const;
      };
      const beforeContact = await checkReview();
      if (beforeContact) return beforeContact;
      // The 개인정보 수집·이용 consent is what lets the number and the address be used at all
      // (ADR-0218 결정 7): no send to an admin whose consent step does not stand now.
      if (!(await hasStandingConsent(tx, row.recipientId))) return refuse('no_consent');
      const contact = await this.contactOf(tx, row.recipientId, channel);
      if (contact === null || contact === '') return refuse('no_contact');
      const limitReached = channel === 'sms' && (await this.smsRoom(tx)) < 1;
      // The shared SMS lock can cross 23:00 or a change of duty.
      const beforeSend = await checkReview(true);
      if (beforeSend) return beforeSend;
      if (limitReached) return refuse('sms_daily_limit');

      await tx
        .update(deliveries)
        .set({
          status: 'sending',
          attempts: sql`${deliveries.attempts} + 1`,
          claimedAt: sql`now()`,
        })
        .where(eq(deliveries.id, id));
      return { id, channel, attempts: row.attempts + 1, contact };
    });
  }

  /**
   * The one contact a send needs (ADR-0218 I-5): the verified number for SMS
   * (`phone_verifications`), the login address once confirmed (`email_verified`) for email —
   * null when there is none. Called only for a delivery about to be sent (`take`).
   */
  private async contactOf(
    tx: Tx,
    recipientId: string,
    channel: AdminAlertChannel,
  ): Promise<string | null> {
    if (channel === 'sms') {
      const [row] = await tx
        .select({ phone: schema.phoneVerifications.phone })
        .from(schema.phoneVerifications)
        .where(eq(schema.phoneVerifications.userId, recipientId));
      return row?.phone ?? null;
    }
    const [row] = await tx
      .select({ email: schema.user.email, emailVerified: schema.user.emailVerified })
      .from(schema.user)
      .where(eq(schema.user.id, recipientId));
    return row?.emailVerified === true ? row.email : null;
  }

  /**
   * Whether the channel's sender can send at all: 알리고 without its keys cannot, and a delivery
   * by it is 보내지 않음, not a refusal to retry. Mail always can — SMTP_HOST is required in
   * production (deploy/compose.yaml) and is Mailpit elsewhere.
   */
  private configured(channel: AdminAlertChannel): boolean {
    return channel === 'email' || this.sms.configured;
  }

  /**
   * How many more texts the service may send today: the daily limit less the 본인확인 codes and
   * the admin texts of the last 24 hours, counted under the lock every code send takes
   * (phone-verification.service.ts `lockSends`). The dispatcher never sends an admin text past
   * the limit counted that way, one taken at a time — but a code send counts only the codes, so
   * the two together may pass it (ADR-0218 I-4: an admin alert never stops a member's 본인확인).
   */
  private async smsRoom(tx: Tx): Promise<number> {
    await lockSends(tx);
    const result = await tx.execute<{ codes: number; alerts: number }>(sql`
      SELECT
        (SELECT count(*)::int FROM ${schema.phoneVerificationCodes}
          WHERE ${schema.phoneVerificationCodes.sentAt} > now() - interval '24 hours') AS codes,
        (SELECT count(*)::int FROM ${deliveries}
          WHERE ${deliveries.channel} = 'sms'
            AND ${deliveries.claimedAt} > now() - interval '24 hours'
            AND ${deliveries.status} IN ('sending', 'sent', 'unconfirmed')) AS alerts
    `);
    const row = result.rows[0];
    const used = Number(row?.codes ?? 0) + Number(row?.alerts ?? 0);
    return Math.max(0, PHONE_VERIFICATION_LIMITS.serviceDailySends - used);
  }

  /** Step 3: hands one taken delivery to its sender and records what came of it. */
  private async send(delivery: Taken): Promise<'sent' | 'retried' | 'failed' | 'unconfirmed'> {
    let outcome: 'sent' | 'refused' | 'unknown';
    try {
      if (delivery.channel === 'sms') {
        await this.sms.sendAdminAlert({ to: delivery.contact });
      } else {
        const url = new URL(
          ADMIN_ALERTS_PATH,
          this.config.get('BETTER_AUTH_URL', { infer: true }),
        ).toString();
        await this.mailer.send({ to: delivery.contact, ...MAIL_TEMPLATES.adminAlert({ url }) });
      }
      outcome = 'sent';
    } catch (error) {
      // An SMS whose answer was lost may have gone, and so may one whose rejection does not say
      // (not an SmsSendError — the SmsSender contract); a refused one did not. A mail the server
      // did not take is a refusal (I-3). The message names the provider's answer, never the
      // contact.
      outcome = delivery.channel === 'sms' ? sendOutcome(error) : 'refused';
      this.logger.warn(
        `admin alert ${delivery.channel} delivery ${delivery.id} attempt ` +
          `${String(delivery.attempts)}: ${outcome} (${error instanceof Error ? error.name : 'error'})`,
      );
    }

    const { maxAttempts, retryDelaysSeconds } = ADMIN_ALERT_TIMING;
    const sending = and(eq(deliveries.id, delivery.id), eq(deliveries.status, 'sending'));
    if (outcome === 'sent' || outcome === 'unknown') {
      const status = outcome === 'sent' ? 'sent' : 'unconfirmed';
      await this.db
        .update(deliveries)
        .set({ status, finishedAt: sql`now()` })
        .where(sending);
      return status;
    }
    if (delivery.attempts >= maxAttempts) {
      await this.db
        .update(deliveries)
        .set({ status: 'failed', finishedAt: sql`now()` })
        .where(sending);
      return 'failed';
    }
    const delay = retryDelaysSeconds[delivery.attempts - 1] ?? retryDelaysSeconds.at(-1) ?? 60;
    await this.db
      .update(deliveries)
      .set({
        status: 'pending',
        nextAttemptAt: sql`now() + make_interval(secs => ${delay})`,
      })
      .where(sending);
    return 'retried';
  }
}
