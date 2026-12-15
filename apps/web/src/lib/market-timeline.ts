import { isPreCloseMarketStatus, longDelayDeadline } from '@buddha/shared';
import { copy } from '@/copy';
import { type Market } from './api';
import { shownJudgementDelay } from './market-detail';

type DisputeRules = Pick<
  Market,
  'status' | 'disputeWindowMinutes' | 'judgingRecordStale' | 'publicReadRejected'
>;

export function disputeWindowText(market: DisputeRules): string {
  if (market.judgingRecordStale || market.publicReadRejected) return copy.judgingRecordStale;
  if (market.status === 'cancelled') return copy.judgingCancelledNoJudgement;
  const minutes = market.disputeWindowMinutes;
  if (minutes == null) return copy.rulesDisputeWindowUnknown;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  const duration = [
    hours && `${hours}${copy.unitHour}`,
    remainder && `${remainder}${copy.unitMinute}`,
  ]
    .filter(Boolean)
    .join(' ');
  // The setting may change up to the first publication. Corrections retain
  // that version's duration but count it from their own publication.
  const text =
    isPreCloseMarketStatus(market.status) || market.status === 'closed'
      ? copy.rulesDisputeWindowCurrent
      : copy.rulesDisputeWindowFixed;
  return text.replace('{duration}', duration);
}

export type TimelineMarket = Pick<
  Market,
  | 'status'
  | 'openAt'
  | 'scheduledOpenAt'
  | 'closeAt'
  | 'scheduledJudgementAt'
  | 'longDelayDays'
  | 'judgementVersion'
  | 'disputeDeadline'
  | 'disputeOpen'
  | 'disputeUnderReview'
  | 'judgementDelayed'
  | 'judgementDelay'
  | 'judgementTimeZone'
  | 'judgingRecord'
  | 'judgingRecordStale'
  | 'resolvedResult'
  | 'resolvedAt'
  | 'settledAt'
  | 'publicReadRejected'
>;

interface Milestone {
  id:
    | 'open'
    | 'close'
    | 'cancelled'
    | 'judgement'
    | 'final-check'
    | 'provisional'
    | 'dispute'
    | 'next-review'
    | 'resolved'
    | 'settled';
  label: string;
  at: string | null;
  note?: string;
}

function paymentLabel({ status, judgingRecord }: TimelineMarket): string {
  switch (status) {
    case 'settled':
      return copy.marketStatusSettled;
    case 'settling':
      return judgingRecord.payoutDelayed ? copy.judgingPayoutDelayed : copy.marketStatusSettling;
    case 'resolved':
      return copy.marketTimelinePaymentPending;
    default:
      return copy.marketTimelineBeforePayment;
  }
}

// Only these markets can close on the clock while the worker catches up.
// An expired schedule may never have opened for trading.
export function closesOnSchedule(status: TimelineMarket['status']): boolean {
  return status === 'open' || status === 'paused';
}

/** The public milestones (#460). Only published events establish completion.
 * The clock changes the deadline labels, never the judgement or payment. */
export function marketTimeline(market: TimelineMarket, now?: number): Milestone[] {
  if (market.judgingRecordStale || market.publicReadRejected) return [];
  const { status, judgingRecord, scheduledJudgementAt } = market;
  const rows: Milestone[] = [];
  const add = (id: Milestone['id'], label: string, at: string | null, note?: string) => {
    rows.push({ id, label, at, ...(note ? { note } : {}) });
  };
  const passed = (iso: string) => now !== undefined && now >= Date.parse(iso);
  const earlyClose = judgingRecord.pauses.find(
    (pause) => pause.endKind === 'early_closed',
  )?.endedAt;
  const cancelled = status === 'cancelled';
  if (status === 'scheduled') {
    add('open', copy.marketTimelineScheduledOpen, market.scheduledOpenAt);
  } else if (!cancelled || market.openAt) {
    add('open', copy.marketTimelineOpen, market.openAt);
  }
  // A no-fill cancellation can follow an actual early close. A cancellation
  // before opening has no trading milestones, even if the rules had dates.
  if (earlyClose) add('close', copy.judgingEarlyClosedAt, earlyClose);
  else if (!cancelled || market.openAt) {
    const closed =
      !isPreCloseMarketStatus(status) || (closesOnSchedule(status) && passed(market.closeAt));
    add(
      'close',
      closed ? copy.marketTradingClose : copy.marketTimelineScheduledClose,
      market.closeAt,
    );
  }
  if (cancelled) {
    add('cancelled', copy.judgingCancelled, judgingRecord.cancellation?.cancelledAt ?? null);
    return rows;
  }

  add('judgement', copy.marketJudgementAt, scheduledJudgementAt);
  add(
    'final-check',
    copy.marketFinalCheckBy,
    longDelayDeadline(scheduledJudgementAt, market.longDelayDays),
  );
  const waiting = isPreCloseMarketStatus(status) || status === 'closed';
  const confirmed = status === 'resolved' || status === 'settling' || status === 'settled';
  const version = judgingRecord.versions.find((v) => v.version === market.judgementVersion);
  // Pre-version results can have a real confirmation but no public
  // provisional judgement. Do not substitute a different version's times.
  if (waiting) {
    add(
      'provisional',
      copy.marketTimelineProvisional,
      null,
      copy.marketTimelineAwaitingPublication,
    );
    add('dispute', copy.marketTimelineDisputeDue, null, copy.marketTimelineAfterPublication);
  } else if (!confirmed || market.judgementVersion !== null) {
    add('provisional', copy.marketTimelineProvisional, version?.publishedAt ?? null);
    const deadline = market.disputeDeadline;
    const ended = deadline && (confirmed || !market.disputeOpen || passed(deadline));
    add(
      'dispute',
      ended ? copy.marketTimelineDisputeEnded : copy.marketTimelineDisputeDue,
      deadline,
    );
  }
  const delay = shownJudgementDelay(market);
  if (delay) {
    add(
      'next-review',
      copy.marketNextReviewAt,
      delay.nextReviewAt,
      delay.nextReviewPassed || passed(delay.nextReviewAt)
        ? copy.marketNextReviewPassed
        : undefined,
    );
  }
  add(
    'resolved',
    copy.marketStatusResolved,
    confirmed ? market.resolvedAt : null,
    confirmed ? undefined : copy.marketTimelineAwaitingResolution,
  );
  add(
    'settled',
    copy.marketTimelineSettlement,
    status === 'settled' ? market.settledAt : null,
    paymentLabel(market),
  );
  return rows;
}
