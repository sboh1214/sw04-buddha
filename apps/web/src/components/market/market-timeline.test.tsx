import { describe, expect, it, vi } from 'vitest';
import { TimeZoneScope } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import * as instant from '@/hooks/use-instant-reached';
import { formatInTimeZone, SEOUL_TIME_ZONE } from '@/lib/datetime';
import { marketTimeline, type TimelineMarket } from '@/lib/market-timeline';
import { byTestId, renderWithQueries } from '@/test/render';
import { MarketTimeline } from './market-timeline';
import { MarketTimelineCard } from './market-timeline-card';

const original: TimelineMarket['judgingRecord']['versions'][number] = {
  version: 1,
  result: 'YES',
  ruleVersion: 1,
  source: null,
  publishedAt: '2026-11-01T08:00:00.000Z',
  disputeDeadline: '2026-11-01T09:30:00.000Z',
  description: '처음 공개한 설명',
  fallbackReason: null,
  voidReason: null,
  correctionReason: null,
  evidence: { links: [], collectedAt: '2026-11-01T07:58:00.000Z' },
};
const corrected = {
  ...original,
  version: 2,
  result: 'NO' as const,
  description: '정정한 설명',
  correctionReason: '자료 갱신',
  publishedAt: '2026-11-01T09:00:00.000Z',
  disputeDeadline: '2026-11-01T10:30:00.000Z',
};
const open: TimelineMarket = {
  status: 'open',
  openAt: '2026-11-01T00:03:00.000Z',
  scheduledOpenAt: '2026-11-01T00:00:00.000Z',
  closeAt: '2026-11-01T07:00:00.000Z',
  scheduledJudgementAt: original.publishedAt,
  longDelayDays: 2,
  judgementTimeZone: 'America/New_York',
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  disputeUnderReview: false,
  judgementDelayed: false,
  judgementDelay: null,
  resolvedAt: null,
  settledAt: null,
  resolvedResult: null,
  judgingRecord: {
    pauses: [],
    delays: [],
    versions: [],
    cancellation: null,
    correction: null,
    payoutDelayed: false,
    disputes: { total: 0, byVersion: [], decisions: [] },
  },
};
const provisional: TimelineMarket = {
  ...open,
  status: 'provisional',
  judgementVersion: 2,
  resolvedResult: corrected.result,
  disputeOpen: true,
  disputeDeadline: corrected.disputeDeadline,
  judgingRecord: { ...open.judgingRecord, versions: [corrected, original] },
};
const before = Date.parse(corrected.disputeDeadline) - 1;
const render = (market: TimelineMarket, now = before) =>
  renderWithQueries(<MarketTimeline market={market} now={now} />);
const row = (html: string, name: string) => byTestId(html, `market-timeline-${name}`)?.text;

describe('timeline card (#468)', () => {
  it('draws the supplied schedule in the same order and zone without the live clock or record', () => {
    const timer = vi.spyOn(instant, 'useInstantReached');
    try {
      const html = renderWithQueries(
        <MarketTimelineCard
          statusLabel="개장 예정"
          judgementTimeZone="Asia/Seoul"
          rows={[
            { id: 'open', label: '공개 예정', at: open.scheduledOpenAt },
            { id: 'settled', label: '지급', at: null, note: '예정 시각 미정' },
          ]}
        />,
      );
      expect(timer).not.toHaveBeenCalled();
      expect(row(html, 'status')).toBe('개장 예정');
      expect(row(html, 'open')).toContain(formatInTimeZone(open.scheduledOpenAt!, SEOUL_TIME_ZONE));
      expect(row(html, 'settled')).toBe('지급예정 시각 미정');
      expect(html.indexOf('공개 예정')).toBeLessThan(html.indexOf('예정 시각 미정'));
      expect(byTestId(html, 'market-judging-record')).toBeUndefined();
    } finally {
      timer.mockRestore();
    }
  });
});

describe('public timeline (#460)', () => {
  it('uses actual opening rather than the plan, and separates judgement dates from any payment', () => {
    const scheduled = marketTimeline({ ...open, status: 'scheduled', openAt: null });
    expect(scheduled[0]).toMatchObject({ label: '공개 예정', at: open.scheduledOpenAt });
    const rows = marketTimeline(open);
    expect(rows.map((r) => r.id)).toEqual([
      'open',
      'close',
      'judgement',
      'final-check',
      'provisional',
      'dispute',
      'resolved',
      'settled',
    ]);
    expect(rows[0]).toMatchObject({ label: '공개', at: open.openAt });
    expect(rows[1]?.at).toBe(open.closeAt);
    expect(rows[2]).toMatchObject({ label: '판정 예정', at: open.scheduledJudgementAt });
    // Two full days even across the end of daylight saving time in New York.
    expect(rows[3]).toMatchObject({ label: '최종 확인 기한', at: '2026-11-03T08:00:00.000Z' });
    expect(rows.slice(4).every((r) => r.at === null)).toBe(true);
    expect(rows.at(-1)?.note).toBe(copy.marketTimelineBeforePayment);
    const legacy = marketTimeline({
      ...open,
      openAt: null,
      scheduledJudgementAt: null,
      longDelayDays: null,
    });
    for (const id of ['open', 'judgement', 'final-check'])
      expect(legacy.find((r) => r.id === id)?.at).toBeNull();
  });

  it('keeps both dates scheduled when the market never opened, even after closeAt', () => {
    const scheduled: TimelineMarket = { ...open, status: 'scheduled', openAt: null };
    const close = Date.parse(scheduled.closeAt);
    const timer = vi.spyOn(instant, 'useInstantReached');
    try {
      for (const now of [close - 1, close, close + 1]) {
        const html = render(scheduled, now);
        expect(row(html, 'open')).toContain(copy.marketTimelineScheduledOpen);
        expect(row(html, 'close')).toContain(copy.marketTimelineScheduledClose);
        expect(timer).toHaveBeenCalledWith(null, now);
      }
    } finally {
      timer.mockRestore();
    }
  });

  it.each(['open', 'paused'] as const)(
    'marks the close as elapsed while the close worker still reports %s',
    (status) => {
      const market = { ...open, status };
      const close = Date.parse(market.closeAt);
      expect(row(render(market, close - 1), 'close')).toContain(copy.marketTimelineScheduledClose);
      for (const now of [close, close + 1]) {
        const html = render(market, now);
        expect(row(html, 'close')).toContain(copy.marketTradingClose);
        expect(row(html, 'close')).not.toContain(copy.marketTimelineScheduledClose);
        expect(row(html, 'provisional')).toContain(copy.marketTimelineAwaitingPublication);
      }
      const timer = vi.spyOn(instant, 'useInstantReached').mockReturnValue(true);
      try {
        const html = render(market, close - 1);
        expect(timer).toHaveBeenCalledWith(market.closeAt, close - 1);
        expect(row(html, 'close')).not.toContain(copy.marketTimelineScheduledClose);
        expect(row(html, 'close')).toContain(copy.marketTradingClose);
      } finally {
        timer.mockRestore();
      }
    },
  );

  it('distinguishes a cancelled schedule from a no-fill cancellation after an actual close', () => {
    const cancelled = {
      ...open,
      status: 'cancelled' as const,
      judgingRecord: {
        ...open.judgingRecord,
        cancellation: { reason: '체결 없음', cancelledAt: '2026-11-01T07:01:00.000Z' },
      },
    };
    expect(marketTimeline({ ...cancelled, openAt: null })).toEqual([
      {
        id: 'cancelled',
        label: copy.judgingCancelled,
        at: cancelled.judgingRecord.cancellation.cancelledAt,
      },
    ]);
    const rows = marketTimeline(cancelled);
    expect(rows.map((r) => r.id)).toEqual(['open', 'close', 'cancelled']);
    expect(rows[1]?.at).toBe(open.closeAt);
  });

  it.each(['closed', 'cancelled'] as const)(
    'uses the approved early close even when %s',
    (status) => {
      const endedAt = '2026-11-01T06:15:00.000Z';
      const pause = {
        reason: 'basis_change' as const,
        note: null,
        pausedAt: '2026-11-01T06:00:00.000Z',
        resultPublishedAt: null,
        reviewResult: null,
        endKind: 'early_closed' as const,
        endedAt,
      };
      const market = {
        ...open,
        status,
        judgingRecord: {
          ...open.judgingRecord,
          pauses: [
            { ...pause, endKind: 'resumed' as const, endedAt: '2026-11-01T05:00:00.000Z' },
            pause,
          ],
        },
      };
      const html = render(market);
      expect(row(html, 'close')).toContain(copy.judgingEarlyClosedAt);
      expect(row(html, 'close-viewer-zone')).toBe(formatInTimeZone(endedAt, SEOUL_TIME_ZONE));
      expect(row(html, 'close')).not.toContain(formatInTimeZone(open.closeAt, SEOUL_TIME_ZONE));
    },
  );

  it('shows the current publication and deadline, and a single anchored record with older versions', () => {
    const html = render(provisional);
    expect(row(html, 'provisional-viewer-zone')).toBe(
      formatInTimeZone(corrected.publishedAt, SEOUL_TIME_ZONE),
    );
    expect(row(html, 'dispute')).toContain('이의 종료 예정');
    expect(row(html, 'dispute-viewer-zone')).toBe(
      formatInTimeZone(corrected.disputeDeadline, SEOUL_TIME_ZONE),
    );
    expect(row(html, 'dispute-judgement-zone')).toBeUndefined();
    expect(byTestId(html, 'market-judging-record')?.attributes.id).toBe('judging-record');
    expect(html.split('id="judging-record"')).toHaveLength(2);
    expect(byTestId(html, 'market-judging-record-previous-1')?.text).toContain(
      original.description,
    );
    const unmatched = marketTimeline({
      ...provisional,
      judgingRecord: { ...provisional.judgingRecord, versions: [original] },
    });
    expect(unmatched.find((r) => r.id === 'provisional')?.at).toBeNull();
    const local = renderWithQueries(
      <TimeZoneScope zone="Asia/Seoul" settled>
        <MarketTimeline market={provisional} now={before} />
      </TimeZoneScope>,
    );
    expect(row(local, 'dispute-judgement-zone')).toContain(
      formatInTimeZone(corrected.disputeDeadline, 'America/New_York'),
    );
  });

  it('uses the deadline boundary without inventing resolution or payment while under review', () => {
    const held = { ...provisional, disputeUnderReview: true };
    expect(row(render(held), 'status')).toBe(copy.marketStatusDisputeUnderReview);
    const reached = render(held, before + 1);
    expect(row(reached, 'dispute')).not.toContain('예정');
    expect(row(reached, 'resolved-viewer-zone')).toBeUndefined();
    expect(row(reached, 'settled-viewer-zone')).toBeUndefined();
    const nextReviewAt = '2026-11-02T02:00:00.000Z';
    const delayed = {
      ...held,
      disputeOpen: false,
      judgementDelayed: true,
      judgementDelay: { reason: '확인 중', nextReviewAt, nextReviewPassed: false },
    };
    expect(row(render(delayed), 'status')).toBe(copy.marketStatusJudgementDelayed);
    expect(row(render(delayed), 'next-review')).not.toContain(copy.marketNextReviewPassed);
    expect(row(render(delayed, Date.parse(nextReviewAt)), 'next-review')).toContain(
      copy.marketNextReviewPassed,
    );
  });

  it('keeps resolution, payout delay and actual payment distinct, including pre-version settlements', () => {
    const resolvedAt = '2026-11-01T10:31:00.000Z';
    const settledAt = '2026-11-01T10:37:00.000Z';
    const resolved = {
      ...provisional,
      status: 'resolved' as const,
      disputeOpen: false,
      resolvedAt,
    };
    expect(row(render(resolved), 'settled')).toContain(copy.marketTimelinePaymentPending);
    const settling = { ...resolved, status: 'settling' as const };
    expect(row(render(settling), 'settled')).toContain(copy.marketStatusSettling);
    expect(
      row(
        render({ ...settling, judgingRecord: { ...settling.judgingRecord, payoutDelayed: true } }),
        'settled',
      ),
    ).toContain(copy.judgingPayoutDelayed);
    const paid = render({ ...resolved, status: 'settled', settledAt });
    expect(row(paid, 'resolved-viewer-zone')).toBe(formatInTimeZone(resolvedAt, SEOUL_TIME_ZONE));
    expect(row(paid, 'settled-viewer-zone')).toBe(formatInTimeZone(settledAt, SEOUL_TIME_ZONE));
    expect(row(paid, 'settled')).toContain(copy.marketStatusSettled);
    const old = marketTimeline({ ...open, status: 'settled', resolvedAt, settledAt });
    expect(old.some((r) => r.id === 'provisional' || r.id === 'dispute')).toBe(false);
  });

  it.each([{ judgingRecordStale: true }, { publicReadRejected: true }])(
    'hides stale times and history until a fresh snapshot arrives (%j)',
    (stale) => {
      const html = render({ ...provisional, ...stale });
      expect(row(html, 'stale')).toBe(copy.judgingRecordStale);
      expect(row(html, 'close')).toBeUndefined();
      expect(row(html, 'dispute')).toBeUndefined();
      expect(row(html, 'provisional')).toBeUndefined();
      expect(html).not.toContain(original.description);
      expect(html).not.toContain(corrected.description);
      expect(byTestId(html, 'market-judging-record-stale')).toBeDefined();
    },
  );
});
