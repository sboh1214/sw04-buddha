import {
  type AdminAlertChannel,
  type AdminAlertDeliveryStatus,
  type AdminAlertNotSentReason,
  type AdminAlertUrgency,
  formatCoin,
  marketMakerSignalFactsSchema,
  seriesDraftFailureSchema,
  uuidSchema,
} from '@buddha/shared';
import type { Route } from 'next';
import { copy } from '@/copy';
import { issueDetailPath } from '@/lib/admin-issues';
import { adminMarketPath } from '@/lib/admin-operations';
import { type AdminAlert, type AdminAlertDelivery } from '@/lib/api';
import { marketReviewScreenPath } from '@/lib/market-review';
import { protectionFacts } from '../market-makers/protection';
import { SERIES_DRAFT_FAILURE_TEXT } from '../series/series-copy';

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

type OperationsAlert = {
  title: string;
  lines: string[];
  link: { href: Route; label: string } | null;
};

const reviews = { href: '/admin/markets/reviews', label: copy.adminMarketReviews } as const;
const issues = { href: '/admin/issues', label: copy.adminNavIssues } as const;

function generationTask(kind: unknown) {
  switch (kind) {
    case 'classification':
      return { label: copy.adminAlertsClassification, link: issues };
    case 'draft':
      return { label: copy.adminAlertsDraft, link: issues };
    case 'validation':
      return { label: copy.adminSemanticReview, link: reviews };
    case 'weekly':
      return {
        label: copy.adminAlertsWeekly,
        link: { href: '/admin/series/plans', label: copy.adminAlertsWeeklyPlans } as const,
      };
  }
}

function outageCause(cause: unknown): string | null {
  switch (cause) {
    case 'auth':
      return copy.adminAlertsClaudeAuth;
    case 'billing':
      return copy.adminAlertsClaudeBilling;
    case 'request':
      return copy.adminAlertsClaudeRequest;
    case 'rate_limited':
    case 'server':
    case 'timeout':
    case 'network':
      return copy.adminAlertsClaudeNoAnswer;
    default:
      return null;
  }
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** #450. Interpret only the fields written by each producer. In particular, never
 * print arbitrary provider text, feed URLs or extra fields in a known alert. */
export function operationsAlert({
  type,
  params,
}: Pick<AdminAlert, 'type' | 'params'>): OperationsAlert | null {
  const { reason } = params;
  const lines: string[] = [];
  switch (type) {
    case 'generation_failed':
    case 'generation_refused': {
      if (params.kind === 'series') {
        const failure = seriesDraftFailureSchema.safeParse(reason).data;
        const seriesId = uuidSchema.safeParse(params.seriesId).data;
        return {
          title: copy.adminAlertsSeriesFailed,
          lines: failure ? [SERIES_DRAFT_FAILURE_TEXT[failure]] : [],
          link: {
            href: seriesId ? (`/admin/series/${seriesId}` as Route) : '/admin/series',
            label: copy.adminNavSeries,
          },
        };
      }
      const task = generationTask(params.kind);
      const issueId = params.kind === 'draft' && uuidSchema.safeParse(params.issueId).data;
      if (task)
        lines.push(
          params.urgent === true ? `${copy.adminAlertsUrgent} · ${task.label}` : task.label,
        );
      if (type === 'generation_failed') {
        if (reason === 'provider_error') lines.push(copy.adminAlertsProviderError);
        if (reason === 'invalid_response') lines.push(copy.adminAlertsInvalidResponse);
        if (reason === 'max_tokens') lines.push(copy.adminAlertsMaxTokens);
        if (reason === 'draft_rejected' && params.kind === 'draft')
          lines.push(copy.adminAlertsDraftRejected);
      }
      return {
        title:
          type === 'generation_failed'
            ? copy.adminAlertsGenerationFailed
            : copy.adminAlertsGenerationRefused,
        lines,
        link: issueId
          ? { href: issueDetailPath(issueId), label: copy.adminNavIssues }
          : (task?.link ?? null),
      };
    }
    case 'claude_unavailable': {
      if (params.fake === true) lines.push(copy.adminAlertsSimulated);
      const cause = outageCause(params.cause);
      if (cause) lines.push(cause);
      lines.push(copy.adminAlertsClaudeResume);
      return { title: copy.adminAlertsClaudeUnavailable, lines, link: reviews };
    }
    case 'claude_budget_limit': {
      const { period, periodStart, limitUsd, fake } = params;
      if (fake === true) lines.push(copy.adminAlertsSimulated);
      if (period === 'daily' || period === 'monthly') {
        const daily = period === 'daily';
        const date = daily ? /^\d{4}-\d\d-\d\d$/ : /^\d{4}-\d\d$/;
        const parts: string[] = [
          daily ? copy.adminAlertsClaudeDaily : copy.adminAlertsClaudeMonthly,
        ];
        if (typeof limitUsd === 'number' && limitUsd > 0 && Number.isFinite(limitUsd)) {
          parts.push(`${limitUsd.toLocaleString('ko-KR', { minimumFractionDigits: 2 })} USD`);
        }
        if (typeof periodStart === 'string' && date.test(periodStart))
          parts.push(`${periodStart} KST`);
        lines.push(parts.join(' · '));
      }
      if (reason === 'reached') lines.push(copy.adminAlertsClaudeReached);
      if (reason === 'insufficient_headroom') lines.push(copy.adminAlertsClaudeHeadroom);
      return {
        title: copy.adminAlertsClaudeBudget,
        lines,
        link: { href: '/admin/settings', label: copy.adminReleaseSettings },
      };
    }
    case 'market_maker_fault':
    case 'market_maker_protection': {
      const marketId = uuidSchema.safeParse(params.marketId).data;
      const fault = type === 'market_maker_fault';
      if (fault) {
        if (reason === 'execution_failed') lines.push(copy.marketMakerFaultExecution);
        if (reason === 'retry_exhausted') lines.push(copy.marketMakerFaultRetry);
        const runId = uuidSchema.safeParse(params.runId).data;
        if (runId) lines.push(`${copy.adminAlertsMakerRun} ${runId}`);
      } else {
        if (reason === 'directional_flow') lines.push(copy.adminAlertsDirectionalFlow);
        if (reason === 'cumulative_risk') lines.push(copy.adminAlertsCumulativeRisk);
        if (reason === 'trial_timeout') lines.push(copy.adminAlertsTrialTimeout);
        const signal = marketMakerSignalFactsSchema.safeParse(params).data;
        if (signal) lines.push(protectionFacts(signal));
        const { eventId } = params;
        if (typeof eventId === 'string' && /^[1-9]\d*$/.test(eventId))
          lines.push(`${copy.adminAlertsProtectionEvent} ${eventId}`);
      }
      return {
        title: fault ? copy.adminAlertsMakerFault : copy.adminAlertsMakerProtection,
        lines,
        link: marketId
          ? {
              href: adminMarketPath(marketId),
              label: `${copy.adminAlertsReconciliationMarket} ${marketId}`,
            }
          : null,
      };
    }
    case 'market_maker_loss_budget': {
      if (params.partial === true) lines.push(copy.makerConsoleLimitPartial);
      for (const [label, value] of [
        [copy.makerConsoleLossStoppedAt, params.budgetCoin],
        [copy.makerConsoleRealized, params.realizedCoin],
        [copy.makerConsoleOngoing, params.reservedCoin],
      ] as const) {
        if (typeof value === 'string' && /^\d+$/.test(value))
          lines.push(`${label} ${formatCoin(BigInt(value))}`);
      }
      return {
        title: copy.adminAlertsLossBudget,
        lines,
        link: { href: '/admin/market-makers', label: copy.adminMarketMakers },
      };
    }
    case 'collection_stale': {
      const { sourceId } = params;
      if (reason === 'stale') lines.push(copy.adminAlertsCollectionStale);
      if (reason === 'failures') lines.push(copy.adminAlertsCollectionFailures);
      if (count(sourceId) && sourceId > 0) lines.push(`${copy.adminSourceId} ${sourceId}`);
      return {
        title: copy.adminAlertsCollection,
        lines,
        link: { href: '/admin/sources', label: copy.adminNavSources },
      };
    }
    case 'operations_digest': {
      const { slot, unreviewedDrafts, pendingReviews } = params;
      if (typeof slot === 'string' && /^\d{4}-\d\d-\d\d (09|18):00$/.test(slot))
        lines.push(`${copy.adminAlertsDigestSlot} ${slot} KST`);
      if (count(unreviewedDrafts))
        lines.push(
          copy.adminAlertsDrafts.replace('{count}', unreviewedDrafts.toLocaleString('ko-KR')),
        );
      if (count(pendingReviews))
        lines.push(
          copy.adminAlertsPendingReviews.replace('{count}', pendingReviews.toLocaleString('ko-KR')),
        );
      return { title: copy.adminAlertsDigest, lines, link: reviews };
    }
    default:
      return null;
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
 * (alert-content.test.ts).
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
