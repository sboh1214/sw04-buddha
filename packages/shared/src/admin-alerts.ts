import * as z from 'zod';
import { cursorQuerySchema } from './api/pagination.js';
import {
  NOTIFICATION_EVENT_KEY_PATTERN,
  NOTIFICATION_TYPE_PATTERN,
  notificationParamsSchema,
} from './notifications.js';

/*
 * 관리자 알림 (#397, ADR-0218; M15-Q5, M15-D6, M15-D7): an outbox any process writes to — the API
 * or the worker, in the transaction of the event it tells (@buddha/db `enqueueAdminAlert`) — and
 * ONE dispatcher, the API's, that sends what it holds through the senders the API already has
 * (알리고 for SMS, SES for mail) and records a delivery per admin: the type, the account, the
 * channel, the result and the attempts — never the number or the address it sent to. Every alert
 * stays on the admin screen's list (`/admin/alerts`) whatever its deliveries did (M15-Q5 '모두 관리자
 * 화면 목록에도 남김'). Nothing here is a release setting: the timings are code constants (M15-D6).
 */

/** How urgent an alert is: what decides its channel (M15-Q5 '긴급 SMS·정기 이메일'). */
export const ADMIN_ALERT_URGENCIES = ['urgent', 'regular'] as const;
export type AdminAlertUrgency = (typeof ADMIN_ALERT_URGENCIES)[number];
export const adminAlertUrgencySchema = z
  .enum(ADMIN_ALERT_URGENCIES)
  .meta({ id: 'AdminAlertUrgency' });

/** The outbound channels: a text to the admin's verified number, a mail to its address. */
export const ADMIN_ALERT_CHANNELS = ['sms', 'email'] as const;
export type AdminAlertChannel = (typeof ADMIN_ALERT_CHANNELS)[number];
export const adminAlertChannelSchema = z
  .enum(ADMIN_ALERT_CHANNELS)
  .meta({ id: 'AdminAlertChannel' });

/** M15-Q5: an urgent alert goes by SMS, a regular one by email. */
export const ADMIN_ALERT_CHANNEL_OF = {
  urgent: 'sms',
  regular: 'email',
} as const satisfies Record<AdminAlertUrgency, AdminAlertChannel>;

/**
 * What became of one delivery (`admin_alert_deliveries.status`):
 * - `pending` (대기): waiting for the dispatcher, a retry included.
 * - `sending` (보내는 중): taken by the dispatcher right before its own send, and handed to the
 *   sender (one at a time: a delivery not yet taken stays `pending`).
 * - `sent` (보냄): the provider took it (알리고's answer, the SMTP server's).
 * - `not_sent` (보내지 않음): the dispatcher did not hand it to a sender, for `reason`.
 * - `failed` (실패): every attempt was refused (ADMIN_ALERT_TIMING.maxAttempts).
 * - `unconfirmed` (확인 안 됨): it may have gone — an SMS whose answer was lost (or a rejection
 *   that does not say), or a send cut off mid-way (a dispatcher that stopped while sending that
 *   one) — so it is never sent again.
 */
export const ADMIN_ALERT_DELIVERY_STATUSES = [
  'pending',
  'sending',
  'sent',
  'not_sent',
  'failed',
  'unconfirmed',
] as const;
export type AdminAlertDeliveryStatus = (typeof ADMIN_ALERT_DELIVERY_STATUSES)[number];
export const adminAlertDeliveryStatusSchema = z
  .enum(ADMIN_ALERT_DELIVERY_STATUSES)
  .meta({ id: 'AdminAlertDeliveryStatus' });

/**
 * Why a delivery was not sent (`not_sent` only):
 * - `channel_off`: outbound alerts are off in this deployment (ADR-0218 결정 7 — production until
 *   the owner answers the privacy question, ADMIN_ALERT_OUTBOUND_IN_PRODUCTION), or the channel's
 *   sender is not configured (알리고 without its keys).
 * - `not_admin`: the account no longer holds the admin role (or closed) when it came to sending.
 * - `no_consent`: the account's consent step does not stand when it comes to sending — a required
 *   item (the 개인정보 수집·이용 consent among them) not agreed at a version that still holds
 *   (@buddha/db `hasStandingConsent`): a seed admin that never onboarded, or one a revision asks
 *   to agree again (ADR-0218 결정 7, I-13). Its number and address are not read.
 * - `no_contact`: no verified phone number (SMS) or no verified email address (email).
 * - `sms_daily_limit`: the day's texts — 본인확인 codes and admin alerts — reached the service's
 *   daily limit (PHONE_VERIFICATION_LIMITS.serviceDailySends).
 */
export const ADMIN_ALERT_NOT_SENT_REASONS = [
  'channel_off',
  'not_admin',
  'no_consent',
  'no_contact',
  'sms_daily_limit',
  'review_closed',
] as const;
export type AdminAlertNotSentReason = (typeof ADMIN_ALERT_NOT_SENT_REASONS)[number];
export const adminAlertNotSentReasonSchema = z
  .enum(ADMIN_ALERT_NOT_SENT_REASONS)
  .meta({ id: 'AdminAlertNotSentReason' });

/**
 * Whether a production deployment sends admin alerts by SMS and email (ADR-0218 결정 7). False
 * until the owner answers whether texting an admin's verified number through 알리고 and mailing
 * its address fit the purposes and the processing the privacy policy and the 개인정보 수집·이용
 * consent state: until then every production delivery ends `not_sent` / `channel_off` — decided
 * before any number or address is read, so none is — and the alert is on the admin list only
 * (the question: ADR-0218 결과 5).
 * On or off, a delivery is sent only to an admin whose consent step stands (`no_consent`
 * otherwise): turning this on texts and mails no admin who never agreed, or who has not agreed
 * again to a revision that asks it — so a new consent version the owner's answer brings must ask
 * again (`requiresReconsent`) for the admins' earlier agreement to stop counting (결정 7).
 * Outside production (development, the e2e stack, tests) the configured senders send — the
 * development SMS sender and Mailpit there.
 */
export const ADMIN_ALERT_OUTBOUND_IN_PRODUCTION = false;

/** The admin screen of the alerts (apps/web `/admin/alerts`): the link every alert mail carries. */
export const ADMIN_ALERTS_PATH = '/admin/alerts';

/** Daily operations (#465) counts alert records, including those without deliveries. */
export const ADMIN_ALERT_GROUPS = ['generation', 'protection', 'fault', 'urgent'] as const;
export type AdminAlertGroup = (typeof ADMIN_ALERT_GROUPS)[number];
export const ADMIN_ALERT_GROUP_TYPES = {
  generation: ['generation_failed', 'generation_refused'],
  protection: ['market_maker_protection'],
  fault: ['market_maker_fault'],
  // The reconciliation watch uses this group even when no SMS is sent.
  urgent: ['reconciliation_watch'],
} as const satisfies Record<AdminAlertGroup, readonly string[]>;

export const adminAlertsFilterSchema = z.object({
  group: z.enum(ADMIN_ALERT_GROUPS),
  // Midnight KST must still fall in a positive UTC year for the database.
  day: z.iso.date().refine((day) => day > '0001-01-01'),
});
export type AdminAlertsFilter = z.infer<typeof adminAlertsFilterSchema>;

export const adminAlertsQuerySchema = cursorQuerySchema
  .extend(adminAlertsFilterSchema.partial().shape)
  .refine(({ group, day }) => (group === undefined) === (day === undefined), {
    message: 'group and day must be supplied together',
  });
export type AdminAlertsQuery = z.infer<typeof adminAlertsQuerySchema>;

/** The dispatcher's timings: code constants, not release settings (M15-D6). */
export const ADMIN_ALERT_TIMING = {
  /** How often the dispatcher looks for due deliveries. */
  dispatchIntervalMs: 5_000,
  /** The most due deliveries one round lists (each then taken and sent one at a time). */
  batchSize: 20,
  /** Attempts before a refused delivery is `failed`. */
  maxAttempts: 3,
  /** The wait before the 2nd and the 3rd attempt. */
  retryDelaysSeconds: [60, 300],
  /** A delivery still `sending` this long after it was taken is read as cut off: `unconfirmed`. */
  sendingLeaseSeconds: 300,
} as const;

/** The most accounts one alert names (the admins are a handful; M15-D7's 당직 is one or two). */
export const ADMIN_ALERT_RECIPIENTS_MAX = 50;

/** The most parameters an alert carries. */
export const ADMIN_ALERT_PARAMS_MAX = 20;

/** An alert's type: a producer's name for what happened, as a notification's (snake_case). */
export const ADMIN_ALERT_TYPE_PATTERN = NOTIFICATION_TYPE_PATTERN;

/**
 * The event's key, unique per type and for good: the dedupe key, with no time window — once a
 * (type, key) is written, writing it again, however long after, adds no alert and no delivery
 * for an admin it already has. So a key names one occurrence (`market:<id>:stale:<detected-at>`,
 * a run's id), never a condition that can come back (`market:<id>:stale` would alert the first
 * time only); a re-alert to the same admin (#444's 10분 재알림) is a new key for each round
 * (ADR-0218 결정 1).
 */
export const ADMIN_ALERT_EVENT_KEY_PATTERN = NOTIFICATION_EVENT_KEY_PATTERN;

/** Flat parameters a producer attaches (ids, counts): never a phone number or an address. */
export const adminAlertParamsSchema = notificationParamsSchema.refine(
  (params) => Object.keys(params).length <= ADMIN_ALERT_PARAMS_MAX,
  `at most ${String(ADMIN_ALERT_PARAMS_MAX)} parameters`,
);

/**
 * What a producer hands `enqueueAdminAlert`: the type and the event's key (one alert per pair, for
 * good — a later call with the same pair adds only the recipients the first did not name), how
 * urgent it is, its parameters, and who gets it — every account holding the admin role when it is
 * written (the default), or the accounts named (M15-D7's 당직), of which only those holding the
 * role then are kept. An empty list names nobody: the alert is written with no delivery and is on
 * the admin list only (ADR-0215 I-11's alerts while #423's key is 미정; an empty 당직 set).
 */
export const adminAlertInputSchema = z.object({
  type: z.string().regex(ADMIN_ALERT_TYPE_PATTERN),
  eventKey: z.string().regex(ADMIN_ALERT_EVENT_KEY_PATTERN),
  urgency: adminAlertUrgencySchema,
  params: adminAlertParamsSchema.optional(),
  recipients: z.array(z.string().min(1).max(255)).max(ADMIN_ALERT_RECIPIENTS_MAX).optional(),
});
export type AdminAlertInput = z.input<typeof adminAlertInputSchema>;

// ---- DTOs ---------------------------------------------------------------------------------------

/** One delivery of an alert, as `GET /admin/alerts` answers it: no number, no address. */
export const adminAlertDeliverySchema = z
  .object({
    recipient: z.object({
      id: z.string(),
      /** The account's nickname; null for one closed since (탈퇴). */
      nickname: z.string().nullable(),
    }),
    channel: adminAlertChannelSchema,
    status: adminAlertDeliveryStatusSchema,
    /** Why it was not sent (`not_sent` only). */
    reason: adminAlertNotSentReasonSchema.nullable(),
    /** Attempts handed to a sender (0 for one never handed over). */
    attempts: z.number().int().min(0),
    /** When it reached its result (sent, not sent, failed, unconfirmed); null while waiting. */
    finishedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AdminAlertDelivery' });
export type AdminAlertDelivery = z.infer<typeof adminAlertDeliverySchema>;

/** One alert of the admin list (`GET /admin/alerts`), newest first, with its deliveries. */
export const adminAlertSchema = z
  .object({
    id: z.uuid(),
    type: z.string(),
    eventKey: z.string(),
    urgency: adminAlertUrgencySchema,
    params: notificationParamsSchema,
    createdAt: z.iso.datetime(),
    /** One per admin it was written for, in the account order. */
    deliveries: z.array(adminAlertDeliverySchema),
  })
  .meta({ id: 'AdminAlert' });
export type AdminAlert = z.infer<typeof adminAlertSchema>;
