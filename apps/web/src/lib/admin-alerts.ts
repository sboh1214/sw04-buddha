import {
  type AdminAlertChannel,
  type AdminAlertDeliveryStatus,
  type AdminAlertNotSentReason,
  type AdminAlertUrgency,
  uuidSchema,
} from '@buddha/shared';
import { copy } from '@/copy';
import { adminMarketPath } from './admin-operations';
import { type AdminAlert, type AdminAlertDelivery } from './api';
import { marketReviewScreenPath } from './market-review';

/** #423. The transition in this audit is historical. An already paused
 * or closed market can also report false. Never infer its current state. */
export function reconciliationAlert(alert: Pick<AdminAlert, 'type' | 'params'>) {
  if (alert.type !== 'reconciliation_watch') return null;
  const { cause, automaticPause, resultId } = alert.params;
  const marketId = uuidSchema.safeParse(alert.params.marketId).data;
  return {
    cause: reconciliationCause(cause),
    pause:
      typeof automaticPause === 'boolean'
        ? automaticPause
          ? copy.adminAlertsAutomaticPause
          : copy.adminAlertsNoNewPause
        : null,
    resultId: typeof resultId === 'string' && /^[1-9]\d*$/.test(resultId) ? resultId : null,
    market: marketId ? { id: marketId, href: adminMarketPath(marketId) } : null,
  };
}

function reconciliationCause(cause: unknown): string {
  switch (cause) {
    case 'asset_mismatch':
      return copy.adminAlertsAssetMismatch;
    case 'post_close_fill':
      return copy.reconciliationPostCloseFill;
    case 'duplicate_payout':
      return copy.reconciliationDuplicatePayout;
    case 'duplicate_active_strategy':
      return copy.reconciliationDuplicateStrategy;
    default:
      return copy.adminAlertsReconciliation;
  }
}

/** Only explicit draft review alerts may link to an internal review. */
export function draftReviewAlertLink(alert: Pick<AdminAlert, 'type' | 'params'>) {
  if (alert.type !== 'draft_review_ready' && alert.type !== 'draft_review_reminder') return null;
  const marketId = uuidSchema.safeParse(alert.params.marketId).data;
  if (!marketId) return null;
  return {
    href: marketReviewScreenPath(marketId),
    label:
      alert.type === 'draft_review_ready'
        ? copy.adminDraftReviewReadyLink
        : copy.adminDraftReviewReminderLink,
  };
}

/**
 * 관리자 알림 (#397, ADR-0218) as the admin screen reads it: what `GET /admin/alerts` answers, in
 * words. Kept out of the component so vitest can run it under its node environment
 * (admin-alerts.test.ts).
 */

const URGENCY_LABELS: Readonly<Record<AdminAlertUrgency, string>> = {
  urgent: copy.adminAlertsUrgent,
  regular: copy.adminAlertsRegular,
};

const CHANNEL_LABELS: Readonly<Record<AdminAlertChannel, string>> = {
  sms: copy.adminAlertsChannelSms,
  email: copy.adminAlertsChannelEmail,
};

const STATUS_LABELS: Readonly<Record<AdminAlertDeliveryStatus, string>> = {
  pending: copy.adminAlertsStatusPending,
  sending: copy.adminAlertsStatusSending,
  sent: copy.adminAlertsStatusSent,
  not_sent: copy.adminAlertsStatusNotSent,
  failed: copy.adminAlertsStatusFailed,
  unconfirmed: copy.adminAlertsStatusUnconfirmed,
};

const REASON_LABELS: Readonly<Record<AdminAlertNotSentReason, string>> = {
  channel_off: copy.adminAlertsReasonChannelOff,
  not_admin: copy.adminAlertsReasonNotAdmin,
  no_consent: copy.adminAlertsReasonNoConsent,
  no_contact: copy.adminAlertsReasonNoContact,
  sms_daily_limit: copy.adminAlertsReasonSmsDailyLimit,
  review_closed: copy.adminAlertsReasonReviewClosed,
};

/** The badge colour of each result: done green, waiting blue, not sent grey, the rest warm. */
const STATUS_PALETTES: Readonly<Record<AdminAlertDeliveryStatus, string>> = {
  pending: 'blue',
  sending: 'blue',
  sent: 'green',
  not_sent: 'gray',
  failed: 'red',
  unconfirmed: 'orange',
};

export function adminAlertUrgencyLabel(urgency: AdminAlert['urgency']): string {
  return URGENCY_LABELS[urgency];
}

export function adminAlertChannelLabel(channel: AdminAlertDelivery['channel']): string {
  return CHANNEL_LABELS[channel];
}

/** A delivery's result: `보냄`, or `보내지 않음 · 발송 꺼짐` with the reason of one not sent. */
export function adminAlertStatusText(
  delivery: Pick<AdminAlertDelivery, 'status' | 'reason'>,
): string {
  const label = STATUS_LABELS[delivery.status];
  return delivery.reason === null ? label : `${label} · ${REASON_LABELS[delivery.reason]}`;
}

export function adminAlertStatusPalette(status: AdminAlertDelivery['status']): string {
  return STATUS_PALETTES[status];
}

/** How often it was handed to a sender: `시도 2회`; nothing for one never handed over. */
export function adminAlertAttemptsText(attempts: number): string | null {
  return attempts === 0
    ? null
    : `${copy.adminAlertsAttempts} ${attempts.toLocaleString('ko-KR')}${copy.adminAlertsAttemptsUnit}`;
}

/** The alert's parameters as `name: value` lines, in the order written. */
export function adminAlertParamLines(params: AdminAlert['params']): string[] {
  return Object.entries(params).map(([name, value]) => `${name}: ${String(value)}`);
}
