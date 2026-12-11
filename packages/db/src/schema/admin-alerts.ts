import {
  ADMIN_ALERT_CHANNELS,
  ADMIN_ALERT_DELIVERY_STATUSES,
  ADMIN_ALERT_EVENT_KEY_PATTERN,
  ADMIN_ALERT_NOT_SENT_REASONS,
  ADMIN_ALERT_TYPE_PATTERN,
  ADMIN_ALERT_URGENCIES,
  type NotificationParams,
} from '@buddha/shared';
import { desc, sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { createdAt, timestampTz } from './columns.js';

/** A fixed list as the SQL list a CHECK holds a column to. */
const sqlList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

/**
 * 관리자 알림 (#397, ADR-0218; M15-Q5): one row per event a producer told the admins about — its
 * type, the event's key, how urgent it is and its flat parameters. Written by @buddha/db
 * `enqueueAdminAlert` from any process (the API or the worker), in the event's transaction; the
 * same (type, event key) is one alert however often it is written (the unique key). Listed on the
 * admin screen (`GET /admin/alerts`) whatever its deliveries did, newest first.
 *
 * Never changed or removed by the app: buddha_app may INSERT and SELECT only (migration 0087).
 * Kept with no period, like the other operational records (ADR-0218 결정 10 I-6).
 */
export const adminAlerts = pgTable(
  'admin_alerts',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The producer's name for what happened (ADMIN_ALERT_TYPE_PATTERN). */
    type: varchar({ length: 48 }).notNull(),
    /** The event's key, unique per type for good (ADMIN_ALERT_EVENT_KEY_PATTERN): an occurrence. */
    eventKey: varchar({ length: 128 }).notNull(),
    /** ADMIN_ALERT_URGENCIES: what decides the channel of its deliveries (M15-Q5). */
    urgency: varchar({ length: 16 }).notNull(),
    /** Flat parameters (ids, counts) — never a phone number or an address. */
    params: jsonb().$type<NotificationParams>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique('admin_alerts_type_event_key_unique').on(t.type, t.eventKey),
    check(
      'admin_alerts_type_check',
      sql`${t.type} ~ ${sql.raw(`'${ADMIN_ALERT_TYPE_PATTERN.source}'`)}`,
    ),
    check(
      'admin_alerts_event_key_check',
      sql`${t.eventKey} ~ ${sql.raw(`'${ADMIN_ALERT_EVENT_KEY_PATTERN.source}'`)}`,
    ),
    check('admin_alerts_urgency_check', sql`${t.urgency} IN (${sqlList(ADMIN_ALERT_URGENCIES)})`),
    check('admin_alerts_params_check', sql`jsonb_typeof(${t.params}) = 'object'`),
    /** The admin list: newest first, the keyset `(created_at, id)`. */
    index('admin_alerts_created_at_id_idx').on(desc(t.createdAt), desc(t.id)),
  ],
);

/**
 * 전달 기록 (#397, ADR-0218): one row per alert and admin it was written for — the channel its
 * urgency gives (M15-Q5), what became of it and how many attempts it took. Never the number or the
 * address it went to: the dispatcher reads them when it sends and keeps neither. One per (alert,
 * account): an alert written again for the same admin adds nothing ('관리자마다 한 번만').
 *
 * - `status` / `reason`: ADMIN_ALERT_DELIVERY_STATUSES, and ADMIN_ALERT_NOT_SENT_REASONS for a
 *   `not_sent` one only (the CHECK).
 * - `attempts`: the times it was handed to a sender; `next_attempt_at`: when a `pending` one is
 *   due (the insert's instant, or a retry's); `claimed_at`: when the dispatcher last took it;
 *   `finished_at`: when it reached a result other than `pending`/`sending`.
 *
 * Written by `enqueueAdminAlert` (insert) and the API's dispatcher (its progress): buddha_app may
 * INSERT and SELECT, UPDATE only the progress columns (status, reason, attempts, next_attempt_at,
 * claimed_at, finished_at) and never DELETE (migration 0087) — no app write moves a delivery to
 * another alert, account or channel. The recipient is RESTRICT, as every other reference to an
 * admin (accounts are never deleted).
 */
export const adminAlertDeliveries = pgTable(
  'admin_alert_deliveries',
  {
    id: uuid().primaryKey().defaultRandom(),
    alertId: uuid()
      .notNull()
      .references(() => adminAlerts.id, { onDelete: 'restrict' }),
    recipientId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    /** ADMIN_ALERT_CHANNELS, from the alert's urgency when it was written. */
    channel: varchar({ length: 8 }).notNull(),
    status: varchar({ length: 16 }).notNull().default('pending'),
    reason: varchar({ length: 32 }),
    attempts: smallint().notNull().default(0),
    nextAttemptAt: timestampTz().defaultNow().notNull(),
    claimedAt: timestampTz(),
    finishedAt: timestampTz(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('admin_alert_deliveries_alert_id_recipient_id_unique').on(t.alertId, t.recipientId),
    check(
      'admin_alert_deliveries_channel_check',
      sql`${t.channel} IN (${sqlList(ADMIN_ALERT_CHANNELS)})`,
    ),
    check(
      'admin_alert_deliveries_status_check',
      sql`${t.status} IN (${sqlList(ADMIN_ALERT_DELIVERY_STATUSES)})`,
    ),
    check(
      'admin_alert_deliveries_reason_check',
      sql`(${t.status} = 'not_sent') = (${t.reason} IS NOT NULL) AND (${t.reason} IS NULL OR ${t.reason} IN (${sqlList(ADMIN_ALERT_NOT_SENT_REASONS)}))`,
    ),
    check('admin_alert_deliveries_attempts_check', sql`${t.attempts} >= 0`),
    /** The dispatcher's round: the due `pending` ones, oldest due first. */
    index('admin_alert_deliveries_due_idx')
      .on(t.nextAttemptAt, t.id)
      .where(sql`${t.status} = 'pending'`),
    /**
     * The stale-send sweep of every pass: the `sending` ones only — the one a dispatcher has in
     * its sender's hands — so the sweep never reads the finished history.
     */
    index('admin_alert_deliveries_sending_idx')
      .on(t.claimedAt)
      .where(sql`${t.status} = 'sending'`),
    /** The SMS attempts of the last 24 hours (the daily limit). */
    index('admin_alert_deliveries_claimed_at_idx')
      .on(t.claimedAt)
      .where(sql`${t.claimedAt} IS NOT NULL`),
  ],
);
