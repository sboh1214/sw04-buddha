import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { schema, type Db } from '@buddha/db';
import {
  ADMIN_ALERT_TIMING,
  type AdminAlertChannel,
  type AdminAlertNotSentReason,
  PHONE_VERIFICATION_LIMITS,
} from '@buddha/shared';
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { type Env } from '../config/env.js';
import { DB } from '../infra/db/db.provider.js';
import { MAILER } from '../mail/mail.provider.js';
import { type Mailer } from '../mail/mailer.js';
import { MAIL_TEMPLATES } from '../mail/templates.js';
import { SMS_SENDER, type SmsSender, SmsSendError } from '../sms/sms-sender.js';
import { ADMIN_ALERT_OUTBOUND } from './admin-alert-outbound.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const deliveries = schema.adminAlertDeliveries;

/** The admin list a mail points to, under the web origin (BETTER_AUTH_URL is the web host). */
export const ADMIN_ALERT_LIST_PATH = '/admin/alerts';

/** A delivery claimed for sending, with the contact read for this send only. */
interface Claimed {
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
 * 1. A delivery left `sending` past the lease (a dispatcher that stopped mid-send) is
 *    `unconfirmed`: it may have gone, so it is never sent again.
 * 2. It claims the due `pending` deliveries (FOR UPDATE SKIP LOCKED, so two API containers during
 *    a deploy never take one twice) and decides each in that transaction: `not_sent` for an
 *    account no longer an admin, for outbound off (`channel_off`: production until the owner's
 *    answer, ADR-0218 결과 2), for no verified number or address, or for the day's SMS limit — the
 *    본인확인 codes and the admin texts of the last 24 hours, counted under the lock every code
 *    send takes, against PHONE_VERIFICATION_LIMITS.serviceDailySends. The rest become `sending`,
 *    an attempt counted.
 * 3. After that commits it sends each, one at a time, and records the result: `sent`; a refusal
 *    (알리고's, the mail server's) waits ADMIN_ALERT_TIMING.retryDelaysSeconds and is `failed`
 *    after maxAttempts; an SMS whose answer was lost is `unconfirmed`, never resent.
 *
 * The number and the address are read in the claim and handed to the sender; neither is stored,
 * logged or answered.
 */
@Injectable()
export class AdminAlertDispatcher implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('AdminAlertDispatcher');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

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

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  /** One timer pass, skipped while the previous one still runs. */
  private tick(): void {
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
   * Expires the stale sends, then claims and sends the due deliveries batch by batch until none is
   * left (or ten batches went, the rest waiting for the next pass). The tests' entry point.
   */
  async dispatchDue(): Promise<AdminAlertDispatchSummary> {
    const summary: AdminAlertDispatchSummary = {
      sent: 0,
      notSent: 0,
      retried: 0,
      failed: 0,
      unconfirmed: 0,
    };
    summary.unconfirmed += await this.expireStaleSends();
    for (let round = 0; round < 10; round += 1) {
      const { claimed, notSent, due } = await this.claim();
      summary.notSent += notSent;
      for (const delivery of claimed) {
        const outcome = await this.send(delivery);
        summary[outcome] += 1;
      }
      if (due < ADMIN_ALERT_TIMING.batchSize) break;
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

  /**
   * Step 2, in one transaction: the due `pending` deliveries, each decided — `not_sent` with its
   * reason, or `sending` with an attempt counted. Returns the ones to send, with their contact.
   */
  private async claim(): Promise<{ claimed: Claimed[]; notSent: number; due: number }> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({
          id: deliveries.id,
          channel: deliveries.channel,
          attempts: deliveries.attempts,
          role: schema.profiles.role,
          closedAt: schema.profiles.closedAt,
          email: schema.user.email,
          emailVerified: schema.user.emailVerified,
          phone: schema.phoneVerifications.phone,
        })
        .from(deliveries)
        .innerJoin(schema.user, eq(schema.user.id, deliveries.recipientId))
        .leftJoin(schema.profiles, eq(schema.profiles.userId, deliveries.recipientId))
        .leftJoin(
          schema.phoneVerifications,
          eq(schema.phoneVerifications.userId, deliveries.recipientId),
        )
        .where(and(eq(deliveries.status, 'pending'), lte(deliveries.nextAttemptAt, sql`now()`)))
        .orderBy(asc(deliveries.nextAttemptAt), asc(deliveries.id))
        .limit(ADMIN_ALERT_TIMING.batchSize)
        .for('update', { of: deliveries, skipLocked: true });

      const refused = new Map<AdminAlertNotSentReason, string[]>();
      const refuse = (id: string, reason: AdminAlertNotSentReason) => {
        refused.set(reason, [...(refused.get(reason) ?? []), id]);
      };
      const ready: Claimed[] = [];
      for (const row of rows) {
        const channel = row.channel as AdminAlertChannel;
        const contact = channel === 'sms' ? row.phone : row.emailVerified ? row.email : null;
        if (row.role !== 'admin' || row.closedAt !== null) refuse(row.id, 'not_admin');
        else if (!this.outbound) refuse(row.id, 'channel_off');
        else if (contact === null || contact === '') refuse(row.id, 'no_contact');
        else ready.push({ id: row.id, channel, attempts: row.attempts + 1, contact });
      }

      const texts = ready.filter((delivery) => delivery.channel === 'sms');
      const room = texts.length === 0 ? 0 : await this.smsRoom(tx);
      const overLimit = new Set(texts.slice(room).map((delivery) => delivery.id));
      for (const id of overLimit) refuse(id, 'sms_daily_limit');
      const claimed = ready.filter((delivery) => !overLimit.has(delivery.id));

      for (const [reason, ids] of refused) {
        await tx
          .update(deliveries)
          .set({ status: 'not_sent', reason, finishedAt: sql`now()` })
          .where(inArray(deliveries.id, ids));
      }
      if (claimed.length > 0) {
        await tx
          .update(deliveries)
          .set({
            status: 'sending',
            attempts: sql`${deliveries.attempts} + 1`,
            claimedAt: sql`now()`,
          })
          .where(
            inArray(
              deliveries.id,
              claimed.map((delivery) => delivery.id),
            ),
          );
      }
      const notSent = [...refused.values()].reduce((total, ids) => total + ids.length, 0);
      return { claimed, notSent, due: rows.length };
    });
  }

  /**
   * How many more texts the service may send today: the daily limit less the 본인확인 codes and
   * the admin texts of the last 24 hours. Under the lock every code send takes
   * (phone-verification.service.ts `lockSends`, the same key spelled here), so a code send and
   * this count never pass the limit together.
   */
  private async smsRoom(tx: Tx): Promise<number> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('buddha:phone-verification:sends'), 0)`,
    );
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

  /** Step 3: hands one claimed delivery to its sender and records what came of it. */
  private async send(delivery: Claimed): Promise<'sent' | 'retried' | 'failed' | 'unconfirmed'> {
    let outcome: 'sent' | 'refused' | 'unknown';
    try {
      if (delivery.channel === 'sms') {
        await this.sms.sendAdminAlert({ to: delivery.contact });
      } else {
        const url = new URL(
          ADMIN_ALERT_LIST_PATH,
          this.config.get('BETTER_AUTH_URL', { infer: true }),
        ).toString();
        await this.mailer.send({ to: delivery.contact, ...MAIL_TEMPLATES.adminAlert({ url }) });
      }
      outcome = 'sent';
    } catch (error) {
      // An SMS whose answer was lost may have gone; a refused one, or a mail the server did not
      // take, did not. The error's message names the provider's answer, never the contact.
      outcome =
        error instanceof SmsSendError && error.outcome === 'unknown' ? 'unknown' : 'refused';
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
