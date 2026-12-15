import {
  MARKET_REJECT_REASONS,
  MARKET_REVIEW_CHECKLIST,
  MARKET_VALIDATION_CHECKS,
  WARNING_REASON_REQUIRED,
  type MarketValidationRun,
  validationSeverity,
} from '@buddha/shared';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { type AdminMarket, ApiError, type Me } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { MARKET_EVENT_LABEL, REJECT_REASON_LABEL, REVIEW_CHECK_LABEL } from '@/lib/market-admin';
import { approvalWarningRefusal, REVIEW_CHECK_HINT } from '@/lib/market-review';
import { byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { ApproveFields, RejectFields, RescheduleFields } from './market-review-dialogs';
import { MarketReviewScreenCard, ReviewPanelBody, SubmitReviewButton } from './market-review-panel';

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const OTHER = 'a1b2c3d4-0000-4000-8000-000000000001';
const CREATOR = { id: 'creator', nickname: '만든이' };
const EDITOR = { id: 'editor', nickname: '고친이' };
const SUBMITTER = { id: 'submitter', nickname: '낸이' };
const THIRD = 'third';
const SUBMITTED_AT = '2026-11-01T01:00:00.000Z';

const base: AdminMarket = {
  representativeTheme: null,
  series: null,
  id: ID,
  slug: 'rate-cut-2026',
  title: '기준금리 인하?',
  description: '배경',
  yesCondition: '한국은행이 내리면 YES',
  noCondition: '아니면 NO',
  eventDeadline: '2026-11-19T00:00:00.000Z',
  primarySource: { name: '한국은행', url: 'https://www.bok.or.kr' },
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: 14,
  delayHandling: '무효',
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'draft',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  lastPrice24hAgo: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  scheduledOpenAt: '2026-11-10T00:00:00.000Z',
  closeAt: '2026-11-20T00:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2026-11-21T00:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
  openAt: null,
  resolvedResult: null,
  resolvedAt: null,
  settledAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  createdBy: CREATOR.id,
  openInterest: { yes: 0, no: 0 },
  settlementSteps: [],
  statusEventId: '1',
  events: [],
  tags: ['금리'],
  // No rule version (#80): not opened yet, or opened before #80 (D4).
  ruleVersion: null,
  judgingRecord: {
    versions: [],
    pauses: [],
    delays: [],
    disputes: { total: 0, byVersion: [], decisions: [] },
    cancellation: null,
    payoutDelayed: false,
    correction: null,
  },
  ruleVersions: [],
  supplement: { pending: null, log: [] },
  pause: { history: [], pending: null, log: [] },
  cancel: { pending: null, log: [] },
  // Not judged (#152): no judgement, none waiting, the dispute window decided.
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  disputes: { holding: 0, items: [] },
  judgementDelay: null,
  judgementDelays: [],
  judgement: { current: null, history: [], pending: null, log: [], disputeWindowUndecided: false },
  judgementIncident: {
    registrable: false,
    confirmable: false,
    pending: null,
    confirmed: null,
    log: [],
    compensation: null,
  },
  missingOpenItems: [],
  leadCloseGapMinutes: 60,
  priceProtectionTicks: 5,
  liquidity: { current: null, openedVersion: null, history: [] },
  assignedAdmin: null,
  openReadiness: { hold: null, knownResultHold: null, warnings: [] },
  review: {
    pending: null,
    contentVersion: {
      version: 3,
      changedItems: ['title', 'closeAt'],
      by: EDITOR,
      at: '2026-10-02T00:00:00.000Z',
    },
    createdBy: CREATOR,
    editors: [EDITOR],
    sameCondition: [],
    log: [],
    validation: null,
  },
};

/** A run of version 3 whose `failing` checks failed (#402). */
const runOf = (failing: readonly string[]): MarketValidationRun => {
  const checks = MARKET_VALIDATION_CHECKS.map((check) => ({
    check,
    severity: validationSeverity(check),
    passed: !failing.includes(check),
    details: failing.includes(check) ? ['x'] : [],
  }));
  const failed = checks.filter((check) => !check.passed);
  return {
    version: 3,
    ranAt: SUBMITTED_AT,
    result: failed.some((check) => check.severity === 'error')
      ? 'errors'
      : failed.length > 0
        ? 'warnings'
        : 'passed',
    checks,
  };
};

/** The market in review: submitted by SUBMITTER, with one other market of the same conditions. */
const inReview: AdminMarket = {
  ...base,
  status: 'review',
  review: {
    ...base.review,
    pending: { requestId: 'r1', requestedBy: SUBMITTER, requestedAt: SUBMITTED_AT },
    sameCondition: [{ id: OTHER, slug: 'rate-cut-dup', title: '금리 인하 중복?', status: 'open' }],
    log: [
      {
        type: 'submitted',
        actor: SUBMITTER,
        at: SUBMITTED_AT,
        fromStatus: 'draft',
        toStatus: 'review',
        reason: null,
        rejectReason: null,
        checklist: null,
        scheduledOpenBefore: null,
        scheduledOpenAfter: null,
        version: 3,
        author: null,
        sinceVersion: null,
        changedItems: null,
        editors: null,
        warnings: null,
        warningReason: null,
        openTiming: null,
      },
    ],
  },
};

/** The panel for `market` as read at `readAt` (0 unless given: before any close). */
const draw = (market: AdminMarket, operatorId: string | undefined, readAt = 0) =>
  renderWithQueries(
    <ReviewPanelBody market={market} readAt={readAt} operatorId={operatorId} onOpen={() => {}} />,
  );

const isOff = (html: string, testId: string) => {
  const element = byTestId(html, testId);
  expect(element, testId).toBeDefined();
  return Object.hasOwn(element?.attributes ?? {}, 'disabled');
};

/**
 * The 검수 panel as drawn (#78, ADR-0099; ADR-0093 decision 2 #172 items 4·6; ADR-0219: any one
 * admin decides), per status and per admin on screen. What each dialog may send is
 * `lib/market-review.ts`'s (market-review.test.ts), which the API refuses again; the e2e drives the
 * dialogs.
 */
describe('ReviewPanelBody', () => {
  it('offers a review’s decision to a third admin, with who submitted it and when', () => {
    const html = draw(inReview, THIRD);
    expect(byTestId(html, 'market-review')?.attributes['data-status']).toBe('review');
    expect(byTestId(html, 'market-review-pending-by')?.text).toBe('낸이');
    expect(byTestId(html, 'market-review-pending-at')?.text).toBe(formatKst(SUBMITTED_AT));
    expect(byTestId(html, 'market-review-pending')?.text).toContain(
      copy.adminMarketReviewPendingNote,
    );
    expect(
      testIdsStartingWith(html, 'market-review-').filter((id) =>
        /^market-review-(approve|reject|revert|reschedule)$/.test(id),
      ),
    ).toEqual(['market-review-approve', 'market-review-reject', 'market-review-revert']);
    for (const id of ['market-review-approve', 'market-review-reject', 'market-review-revert']) {
      expect(isOff(html, id), id).toBe(false);
    }
  });

  it.each([
    ['the creator', CREATOR.id],
    ['an editor', EDITOR.id],
    ['the submitter', SUBMITTER.id],
  ])('offers 승인, 반려 and 되돌리기 to %s too, with no note (ADR-0219)', (_who, viewer) => {
    const html = draw(inReview, viewer);
    expect(testIdsStartingWith(html, 'market-review-exclusion')).toEqual([]);
    for (const id of ['market-review-approve', 'market-review-reject', 'market-review-revert']) {
      expect(isOff(html, id), id).toBe(false);
    }
  });

  it('offers nothing until the admin on screen is known', () => {
    const html = draw(inReview, undefined);
    for (const id of ['market-review-approve', 'market-review-reject', 'market-review-revert']) {
      expect(isOff(html, id), id).toBe(true);
    }
  });

  it('lists the same-condition markets, each to its admin detail, as an aid', () => {
    const html = draw(inReview, THIRD);
    const row = byTestId(html, `market-review-same-condition-${OTHER}`);
    expect(row?.text).toContain('금리 인하 중복?');
    expect(row?.text).toContain(copy.marketStatusOpen);
    expect(byTagName(html, 'a').map((link) => link.attributes.href)).toContain(
      `/admin/markets/${OTHER}`,
    );
    expect(byTestId(html, 'market-review-same-condition')?.text).toContain(
      copy.adminMarketReviewSameConditionHint,
    );
    const none = draw({ ...inReview, review: { ...inReview.review, sameCondition: [] } }, THIRD);
    expect(byTestId(none, 'market-review-same-condition-empty')?.text).toBe(
      copy.adminMarketReviewSameConditionEmpty,
    );
  });

  it('says the 내용 버전 and what made it in one line, in every status (#399)', () => {
    for (const market of [base, inReview, { ...inReview, status: 'open' as const }]) {
      expect(byTestId(draw(market, THIRD), 'market-review-content-version')?.text).toBe(
        `${copy.adminMarketReviewContentVersion} ${copy.contentVersionName}3 · ` +
          `${copy.adminMarketReviewContentVersionChanged} ${copy.openItemTitle} · ` +
          copy.openItemCloseAt,
      );
    }
    const first = {
      ...base,
      review: {
        ...base.review,
        contentVersion: { version: 1, changedItems: [], by: null, at: null },
      },
    };
    expect(byTestId(draw(first, THIRD), 'market-review-content-version')?.text).toBe(
      `${copy.adminMarketReviewContentVersion} ${copy.contentVersionName}1 · ` +
        copy.adminMarketReviewContentVersionFirst,
    );
  });

  it('leaves the 자동 검증 to its card on the 질문 검토 화면: no line of it here (#403)', () => {
    // Passed: the approval is on.
    const passed = { ...inReview, review: { ...inReview.review, validation: runOf([]) } };
    const html = draw(passed, THIRD);
    expect(byTestId(html, 'market-review-validation')).toBeUndefined();
    expect(isOff(html, 'market-review-approve')).toBe(false);
  });

  it('turns 승인 off while the 자동 검증 finds an error, 반려 and 되돌리기 still on (AC 1·4)', () => {
    // The 사건 기한 passed before the run (SUBMITTED_AT): no 공개 방식 clears it (ADR-0226 I-11).
    const passed = { ...inReview, eventDeadline: '2026-10-31T00:00:00.000Z' };
    for (const failing of [['timeOrder'], ['knownResultByDate', 'titleComparison']]) {
      const market = { ...passed, review: { ...passed.review, validation: runOf(failing) } };
      const html = draw(market, THIRD);
      expect(isOff(html, 'market-review-approve'), failing.join()).toBe(true);
      expect(isOff(html, 'market-review-reject'), failing.join()).toBe(false);
      expect(isOff(html, 'market-review-revert'), failing.join()).toBe(false);
    }
  });

  it('leaves 승인 on for a 결과 선공개 found against the stored scheduled open alone, its dates ahead: the dialog’s 공개 방식 clears it (#404, ADR-0226 I-11)', () => {
    // The 사건 기한 (2026-11-19) is after the run: 즉시 or an earlier 예약 opens before it.
    const market = {
      ...inReview,
      review: { ...inReview.review, validation: runOf(['knownResultByDate']) },
    };
    expect(isOff(draw(market, THIRD), 'market-review-approve')).toBe(false);
    const beside = {
      ...inReview,
      review: { ...inReview.review, validation: runOf(['knownResultByDate', 'sourceUrl']) },
    };
    expect(isOff(draw(beside, THIRD), 'market-review-approve')).toBe(true);
  });

  it('holds approval alone during a pending Claude review of the saved version (#440)', () => {
    for (const status of ['pending', 'unavailable', 'reviewed'] as const) {
      const html = draw(
        {
          ...inReview,
          review: {
            ...inReview.review,
            validation: runOf([]),
            semanticReview: { status, runId: OTHER, warnings: [] },
          },
        },
        THIRD,
      );
      expect(isOff(html, 'market-review-approve')).toBe(status === 'pending');
      expect(isOff(html, 'market-review-reject')).toBe(false);
      expect(isOff(html, 'market-review-revert')).toBe(false);
      expect(byTestId(html, 'market-review-wait-for-claude')?.text).toBe(
        status === 'pending' ? copy.adminSemanticWaitForApproval : undefined,
      );
    }
  });

  it('leaves 승인 on with a warning: the dialog asks for its reason (AC 2·3)', () => {
    const market = {
      ...inReview,
      review: { ...inReview.review, validation: runOf(['titleComparison', 'exceptionCases']) },
    };
    expect(isOff(draw(market, THIRD), 'market-review-approve')).toBe(false);
  });

  it('lists who made, edited and submitted it while a draft or a review, a record', () => {
    const html = draw(inReview, EDITOR.id);
    expect(testIdsStartingWith(html, 'market-review-party-')).toEqual([
      'market-review-party-creator',
      'market-review-party-editor',
      'market-review-party-submitter',
    ]);
    expect(byTestId(html, 'market-review-party-editor')?.text).toBe(
      `고친이 ${copy.adminMarketReviewViewer} · ${copy.adminMarketReviewRoleEditor}`,
    );
    expect(byTestId(html, 'market-review-party-submitter')?.text).toBe(
      `낸이 · ${copy.adminMarketReviewRoleRequester}`,
    );
    expect(byTestId(html, 'market-review-parties')?.text).toContain(
      copy.adminMarketReviewPartiesHint,
    );
    // A draft: the creator and the editors, no submitter yet — and nothing to decide.
    const draft = draw(base, THIRD);
    expect(testIdsStartingWith(draft, 'market-review-party-')).toEqual([
      'market-review-party-creator',
      'market-review-party-editor',
    ]);
    expect(byTestId(draft, 'market-review-actions')).toBeUndefined();
    expect(byTestId(draft, 'market-review-pending')).toBeUndefined();
  });

  describe('a scheduled market', () => {
    // Opens 2026-11-10, closes 2026-11-20 (base). The panel judges the row as read at `readAt`.
    const scheduled: AdminMarket = {
      ...inReview,
      status: 'scheduled',
      review: { ...inReview.review, pending: null },
    };
    const drawAt = (readAt: string) => draw(scheduled, CREATOR.id, new Date(readAt).getTime());

    it('says it opens by itself at its scheduled open (#21), until its close passes', () => {
      // Before its scheduled open, and past it while the worker has not run yet.
      for (const now of ['2026-11-05T00:00:00.000Z', '2026-11-15T00:00:00.000Z']) {
        const html = drawAt(now);
        expect(byTestId(html, 'market-review-scheduled')?.text, now).toContain(
          copy.adminMarketReviewScheduledNote,
        );
        expect(byTestId(html, 'market-review-close-passed'), now).toBeUndefined();
      }
    });

    it('keeps the note for a row read before its close, whatever the clock says now', () => {
      // Codex review on #21: a page left open across the close holds a row the worker may have
      // opened since; the detail re-reads it at the close, and only that read may warn.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-11-21T00:00:00.000Z'));
        const html = drawAt('2026-11-19T23:59:59.999Z');
        expect(byTestId(html, 'market-review-scheduled')).toBeDefined();
        expect(byTestId(html, 'market-review-close-passed')).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it('warns in place of the note when read after its close: it never opens (#172 item 6)', () => {
      // Read at the close itself the open is refused already (`close_at > now`).
      for (const now of ['2026-11-20T00:00:00.000Z', '2026-11-21T00:00:00.000Z']) {
        const html = drawAt(now);
        const warning = byTestId(html, 'market-review-close-passed');
        expect(warning?.text, now).toContain(copy.adminMarketReviewCloseLapsed);
        expect(warning?.attributes.role, now).toBe('status');
        expect(byTestId(html, 'market-review-scheduled'), now).toBeUndefined();
        // 초안으로 되돌리기 is the way out; the reschedule stays for the server to refuse.
        expect(isOff(html, 'market-review-revert'), now).toBe(false);
        expect(isOff(html, 'market-review-reschedule'), now).toBe(false);
      }
      // It says the market will not open, and to send it back to a draft to fix its times.
      expect(copy.adminMarketReviewCloseLapsed).toContain('열리지 않습니다');
      expect(copy.adminMarketReviewCloseLapsed).toContain('초안으로 되돌려');
    });

    it('offers its reschedule and 되돌리기, and no decision', () => {
      const html = drawAt('2026-11-05T00:00:00.000Z');
      expect(byTestId(html, 'market-review-approve')).toBeUndefined();
      expect(byTestId(html, 'market-review-reject')).toBeUndefined();
      // The creator may change the time and send it back (#172 item 6).
      expect(isOff(html, 'market-review-reschedule')).toBe(false);
      expect(isOff(html, 'market-review-revert')).toBe(false);
      expect(byTestId(html, 'market-review-parties')).toBeUndefined();
      expect(byTestId(html, 'market-review-same-condition')).toBeUndefined();
    });
  });

  describe('a seed’s 개장 예정 market (ADR-0210)', () => {
    // Inserted straight into SCHEDULED by the seed, or a seed draft nobody had touched that the
    // seed moved there: no review event at all, so the 검수 기록 is empty.
    const seeded: AdminMarket = {
      ...base,
      status: 'scheduled',
      scheduledOpenAt: null,
      liquidity: { current: null, openedVersion: null, history: [] },
      review: { ...base.review, editors: [], log: [] },
    };
    const drawAt = (market: AdminMarket, readAt: string) =>
      draw(market, THIRD, new Date(readAt).getTime());

    it('says the seed made it public with no review, it never opens as it is, and leaves at its close', () => {
      const html = drawAt(seeded, '2026-11-05T00:00:00.000Z');
      const note = byTestId(html, 'market-review-seed-scheduled');
      expect(note?.text).toContain(copy.adminMarketReviewSeedScheduledNote);
      expect(note?.attributes.role).toBe('status');
      // In place of the approved market's note, which promises an open at its scheduled time.
      expect(byTestId(html, 'market-review-scheduled')).toBeUndefined();
      expect(html).not.toContain(copy.adminMarketReviewScheduledNote);
      // Both of the seed's ways in: its own list, and a seed draft it moved.
      expect(copy.adminMarketReviewSeedScheduledNote).toContain('ADR-0210');
      expect(copy.adminMarketReviewSeedScheduledNote).toContain('시드의 개장 예정 목록');
      expect(copy.adminMarketReviewSeedScheduledNote).toContain('아무도 손대지 않은 시드 초안');
      expect(copy.adminMarketReviewSeedScheduledNote).toContain('열리지 않고');
      expect(copy.adminMarketReviewSeedScheduledNote).toContain('자동으로 초안으로 내려갑니다');
      // The way they open (ADR-0213): the bulk screen, linked under the note, where one admin may
      // prepare and approve (ADR-0227, ADR-0219). The seed makes no more of them: it inserts
      // drafts since ADR-0227 (M15-D15), so a reset leaves none.
      expect(copy.adminMarketReviewSeedScheduledNote).toContain(
        '시드 시장 일괄 개장 화면에서 준비하고 승인하며, 관리자 한 명이 둘 다 해도 됩니다(ADR-0213, ADR-0227)',
      );
      expect(copy.adminMarketReviewSeedScheduledNote).toContain(
        '지금의 시드는 시장을 초안으로 넣어 이런 시장이 새로 생기지 않습니다(ADR-0227)',
      );
      expect(copy.adminMarketReviewSeedScheduledNote).not.toContain('다른 관리자가 승인');
      const link = byTestId(html, 'market-review-seed-opening-link');
      expect(link?.attributes.href).toBe('/admin/markets/seed-opening');
      expect(link?.text).toBe(copy.adminMarketReviewSeedScheduledLink);
    });

    it('offers 되돌리기 alone: no reschedule, which the server refuses, and no decision', () => {
      const html = drawAt(seeded, '2026-11-05T00:00:00.000Z');
      expect(
        testIdsStartingWith(html, 'market-review-').filter((id) =>
          /^market-review-(approve|reject|revert|reschedule)$/.test(id),
        ),
      ).toEqual(['market-review-revert']);
      expect(isOff(html, 'market-review-revert')).toBe(false);
      // Not until the admin on screen is known.
      expect(isOff(draw(seeded, undefined), 'market-review-revert')).toBe(true);
      expect(byTestId(html, 'market-review-parties')).toBeUndefined();
      expect(byTestId(html, 'market-review-log-empty')?.text).toBe(copy.adminMarketReviewLogEmpty);
    });

    it('keeps the seed note past its close, where the worker sends it back to a draft', () => {
      for (const now of ['2026-11-20T00:00:00.000Z', '2026-11-21T00:00:00.000Z']) {
        const html = drawAt(seeded, now);
        expect(byTestId(html, 'market-review-seed-scheduled'), now).toBeDefined();
        expect(byTestId(html, 'market-review-close-passed'), now).toBeUndefined();
        expect(byTestId(html, 'market-review-reschedule'), now).toBeUndefined();
      }
    });

    it('leaves an approved 개장 예정 market as it was: its note and its reschedule', () => {
      const approved: AdminMarket = {
        ...seeded,
        scheduledOpenAt: base.scheduledOpenAt,
        review: { ...inReview.review, pending: null },
      };
      const html = drawAt(approved, '2026-11-05T00:00:00.000Z');
      expect(byTestId(html, 'market-review-scheduled')?.text).toContain(
        copy.adminMarketReviewScheduledNote,
      );
      expect(byTestId(html, 'market-review-seed-scheduled')).toBeUndefined();
      expect(isOff(html, 'market-review-reschedule')).toBe(false);
      // Read after its close: the lapsed warning, not the seed note.
      const lapsed = drawAt(approved, '2026-11-21T00:00:00.000Z');
      expect(byTestId(lapsed, 'market-review-close-passed')).toBeDefined();
      expect(byTestId(lapsed, 'market-review-seed-scheduled')).toBeUndefined();
    });

    it('is no seed market once it is a draft again, nor in any other status', () => {
      for (const status of ['draft', 'review', 'open', 'closed'] as const) {
        const html = draw({ ...seeded, status }, THIRD);
        expect(byTestId(html, 'market-review-seed-scheduled'), status).toBeUndefined();
      }
    });
  });

  it('draws only the 검수 기록 past the review', () => {
    for (const status of ['open', 'closed', 'settled', 'cancelled'] as const) {
      const html = draw(
        { ...inReview, status, review: { ...inReview.review, pending: null } },
        THIRD,
      );
      expect(byTestId(html, 'market-review-actions'), status).toBeUndefined();
      expect(byTestId(html, 'market-review-parties'), status).toBeUndefined();
      expect(byTestId(html, 'market-review-log'), status).toBeDefined();
    }
  });

  it('draws the 검수 기록 newest first: what, who, when, and what it says', () => {
    const rescheduled = {
      type: 'open_rescheduled' as const,
      actor: { id: 'gone', nickname: null },
      at: '2026-11-03T00:00:00.000Z',
      fromStatus: null,
      toStatus: null,
      reason: '일찍 엽니다',
      rejectReason: null,
      checklist: null,
      scheduledOpenBefore: '2026-11-10T00:00:00.000Z',
      scheduledOpenAfter: '2026-11-09T00:00:00.000Z',
      version: null,
      author: null,
      sinceVersion: null,
      changedItems: null,
      editors: null,
      warnings: null,
      warningReason: null,
      openTiming: null,
    };
    const rejected = {
      ...rescheduled,
      type: 'rejected' as const,
      actor: EDITOR,
      at: '2026-11-02T00:00:00.000Z',
      fromStatus: 'review' as const,
      toStatus: 'draft' as const,
      reason: '마감이 늦습니다',
      rejectReason: 'leadClose' as const,
      scheduledOpenBefore: null,
      scheduledOpenAfter: null,
    };
    const market = {
      ...inReview,
      review: { ...inReview.review, log: [rescheduled, rejected, ...inReview.review.log] },
    };
    const html = draw(market, THIRD);
    expect(
      testIdsStartingWith(html, 'market-review-log-').filter((id) =>
        /^market-review-log-\d+$/.test(id),
      ),
    ).toEqual(['market-review-log-0', 'market-review-log-1', 'market-review-log-2']);
    expect(byTestId(html, 'market-review-log-0')?.attributes['data-type']).toBe('open_rescheduled');
    expect(byTestId(html, 'market-review-log-0-type')?.text).toBe(copy.eventOpenRescheduled);
    expect(byTestId(html, 'market-review-log-0-actor')?.text).toBe(copy.postAuthorFormer);
    expect(byTestId(html, 'market-review-log-0-rows')?.text).toContain(
      `${copy.reviewLogOpenAfter} ${formatKst('2026-11-09T00:00:00.000Z')}`,
    );
    expect(byTestId(html, 'market-review-log-1-type')?.text).toBe(MARKET_EVENT_LABEL.rejected);
    expect(byTestId(html, 'market-review-log-1-actor')?.text).toBe('고친이');
    const rows = byTestId(html, 'market-review-log-1-rows')?.text ?? '';
    expect(rows).toContain(
      `${copy.reviewLogStatus} ${copy.marketStatusReview} → ${copy.marketStatusDraft}`,
    );
    expect(rows).toContain(`${copy.reviewLogRejectReason} ${REVIEW_CHECK_LABEL.leadClose}`);
    expect(rows).toContain(`${copy.reviewLogDescription} 마감이 늦습니다`);
    expect(byTestId(html, 'market-review-log-2')?.text).toContain(formatKst(SUBMITTED_AT));
    expect(byTestId(html, 'market-review-log-2-rows')?.text).toContain(
      `${copy.reviewLogSubmittedVersion} v3`,
    );
    // A market never submitted.
    expect(byTestId(draw(base, THIRD), 'market-review-log-empty')?.text).toBe(
      copy.adminMarketReviewLogEmpty,
    );
  });
});

describe('MarketReviewScreenCard (#403, ADR-0225)', () => {
  /** The card for `market` as read at `readAt` (0 unless given: before any close). */
  const drawCard = (market: AdminMarket, readAt = 0) =>
    renderWithQueries(<MarketReviewScreenCard market={market} readAt={readAt} />);

  it('opens the 질문 검토 화면 from the detail, in every status', () => {
    for (const status of ['draft', 'review', 'scheduled', 'open', 'settled'] as const) {
      const html = drawCard({ ...base, status });
      expect(byTestId(html, 'market-review-screen-card')?.attributes['data-status'], status).toBe(
        status,
      );
      expect(byTestId(html, 'market-review-screen-link')?.attributes.href, status).toBe(
        `/admin/markets/reviews/${ID}`,
      );
      expect(byTestId(html, 'market-review-screen-link')?.text, status).toBe(
        copy.adminMarketReviewScreenOpen,
      );
      // The 검수 칸 itself is the screen's: nothing of it here.
      expect(byTestId(html, 'market-review'), status).toBeUndefined();
      expect(testIdsStartingWith(html, 'market-review-revert'), status).toEqual([]);
    }
  });

  it('keeps a 개장 예정 market’s notes on the detail, as the 검수 칸 draws them (ADR-0100)', () => {
    // Opens 2026-11-10, closes 2026-11-20 (base), approved: its note until the close.
    const scheduled: AdminMarket = {
      ...inReview,
      status: 'scheduled',
      review: { ...inReview.review, pending: null },
    };
    const before = drawCard(scheduled, new Date('2026-11-15T00:00:00.000Z').getTime());
    expect(byTestId(before, 'market-review-scheduled')?.text).toContain(
      copy.adminMarketReviewScheduledNote,
    );
    expect(byTestId(before, 'market-review-close-passed')).toBeUndefined();
    // Read after its close: the yellow warning that it never opens, in place of the note.
    const lapsed = drawCard(scheduled, new Date('2026-11-21T00:00:00.000Z').getTime());
    const warning = byTestId(lapsed, 'market-review-close-passed');
    expect(warning?.text).toContain(copy.adminMarketReviewCloseLapsed);
    expect(warning?.attributes.role).toBe('status');
    expect(byTestId(lapsed, 'market-review-scheduled')).toBeUndefined();
    // The way to 초안으로 되돌리기 it names: the 질문 검토 화면.
    expect(byTestId(lapsed, 'market-review-screen-link')?.attributes.href).toBe(
      `/admin/markets/reviews/${ID}`,
    );
    // A seed's 개장 예정 market: the seed note and its bulk screen, past its close too.
    const seeded: AdminMarket = {
      ...base,
      status: 'scheduled',
      scheduledOpenAt: null,
      review: { ...base.review, editors: [], log: [] },
    };
    for (const readAt of ['2026-11-05T00:00:00.000Z', '2026-11-21T00:00:00.000Z']) {
      const html = drawCard(seeded, new Date(readAt).getTime());
      expect(byTestId(html, 'market-review-seed-scheduled')?.text, readAt).toContain(
        copy.adminMarketReviewSeedScheduledNote,
      );
      expect(byTestId(html, 'market-review-seed-opening-link')?.attributes.href, readAt).toBe(
        '/admin/markets/seed-opening',
      );
      expect(byTestId(html, 'market-review-close-passed'), readAt).toBeUndefined();
      expect(byTestId(html, 'market-review-scheduled'), readAt).toBeUndefined();
    }
    // No note in any other status, whenever read.
    for (const status of ['draft', 'review', 'open', 'closed'] as const) {
      const html = drawCard(
        { ...scheduled, status },
        new Date('2026-11-21T00:00:00.000Z').getTime(),
      );
      expect(testIdsStartingWith(html, 'market-review-s'), status).toEqual([
        'market-review-screen-card',
        'market-review-screen-link',
      ]);
      expect(byTestId(html, 'market-review-close-passed'), status).toBeUndefined();
    }
  });
});

describe('공개 보류와 결과 선공개 의심 보류 (#406, ADR-0228)', () => {
  const scheduled: AdminMarket = {
    ...inReview,
    status: 'scheduled',
    review: { ...inReview.review, pending: null },
  };
  const NOW = new Date('2026-11-15T00:00:00.000Z').getTime();
  const HOLD_SET_AT = '2026-11-14T00:00:00.000Z';
  const withReadiness = (
    market: AdminMarket,
    readiness: Partial<AdminMarket['openReadiness']>,
  ): AdminMarket => ({
    ...market,
    openReadiness: { ...market.openReadiness, ...readiness },
  });

  it('says 공개 보류 with each reason in place of the 개장 예정 note, on the panel and the detail card', () => {
    const held = withReadiness(scheduled, {
      hold: {
        reasons: ['ledger_hold', 'treasury_insufficient'],
        checkedAt: '2026-11-15T00:00:00.000Z',
        recheckVersion: 1,
        requiredCoin: '10000',
        availableCoin: '400',
      },
    });
    for (const html of [
      draw(held, THIRD, NOW),
      renderWithQueries(<MarketReviewScreenCard market={held} readAt={NOW} />),
    ]) {
      expect(byTestId(html, 'market-open-hold-text')?.text).toBe(
        `${copy.adminOpenHoldPrefix} ${copy.openHoldLedgerHold} · ${copy.openHoldTreasuryInsufficient}`,
      );
      expect(byTestId(html, 'market-open-hold-note')?.text).toBe(copy.adminOpenHoldNote);
      const rows = byTestId(html, 'market-open-hold-rows')?.text ?? '';
      expect(rows).toContain(formatKst('2026-11-15T00:00:00.000Z'));
      expect(rows).toContain('10,000');
      expect(rows).toContain('400');
      expect(byTestId(html, 'market-review-scheduled')).toBeUndefined();
    }
  });

  it.each([
    [
      'issue_review_required',
      2,
      copy.openHoldIssueReviewRequired,
      copy.adminOpenHoldIssueReviewNote,
    ],
    ['market_count_limit', 3, '시장 수 한도', copy.adminOpenHoldNote],
    ['allocation_limit', 3, '배정 총액 한도', copy.adminOpenHoldNote],
    ['loss_budget', 4, copy.openHoldLossBudget, copy.adminOpenHoldLossBudgetNote],
  ] as const)(
    'shows %s and its recorded check version on both admin screens (#442, #413, #415)',
    (reason, version, label, note) => {
      const held = withReadiness(scheduled, {
        hold: {
          reasons: [reason],
          checkedAt: '2026-11-15T00:00:00.000Z',
          recheckVersion: version,
          requiredCoin: null,
          availableCoin: null,
        },
      });
      for (const html of [
        draw(held, THIRD, NOW),
        renderWithQueries(<MarketReviewScreenCard market={held} readAt={NOW} />),
      ]) {
        expect(byTestId(html, 'market-open-hold-text')?.text).toContain(label);
        expect(byTestId(html, 'market-open-hold-note')?.text).toBe(note);
        expect(byTestId(html, 'market-open-hold-rows')?.text).toContain('v' + String(version));
        expect(byTestId(html, 'market-known-result-hold')).toBeUndefined();
      }
    },
  );

  it('sends a market no scan opens back to a draft, whatever else holds it (#406 review)', () => {
    for (const reasons of [
      ['approved_version_mismatch', 'treasury_insufficient'],
      ['known_result_by_date'],
      ['lead_close_short'],
      ['market_maker_approval_missing'],
    ] as const) {
      const held = withReadiness(scheduled, {
        hold: {
          reasons: [...reasons],
          checkedAt: '2026-11-15T00:00:00.000Z',
          recheckVersion: 1,
          requiredCoin: null,
          availableCoin: null,
        },
      });
      const html = draw(held, THIRD, NOW);
      expect(byTestId(html, 'market-open-hold-note')?.text, reasons[0]).toBe(
        copy.adminOpenHoldRevertNote,
      );
      expect(byTestId(html, 'market-open-hold')?.text).not.toContain(copy.adminOpenHoldNote);
    }
  });

  it('claims no re-check on a hold read live before any attempt: a 결과 선공개 의심, no liquidity (#406 review)', () => {
    // Set after the market came due: the open has not tried it since; it opens once released.
    const suspected = withReadiness(scheduled, {
      hold: {
        reasons: ['known_result_hold'],
        checkedAt: null,
        recheckVersion: null,
        requiredCoin: null,
        availableCoin: null,
      },
    });
    const html = draw(suspected, THIRD, NOW);
    expect(byTestId(html, 'market-open-hold-note')?.text).toBe(copy.adminOpenHoldUncheckedNote);
    expect(byTestId(html, 'market-open-hold')?.text).not.toContain(copy.adminOpenHoldNote);
    expect(byTestId(html, 'market-open-hold-rows')?.text).toContain(copy.adminOpenHoldNotChecked);
    // No liquidity setting: the scan never tries it, and a 되돌리기 is the way (ADR-0228 I-6).
    const unconfigured = withReadiness(scheduled, {
      hold: {
        reasons: ['known_result_hold', 'liquidity_missing'],
        checkedAt: null,
        recheckVersion: null,
        requiredCoin: null,
        availableCoin: null,
      },
    });
    expect(byTestId(draw(unconfigured, THIRD, NOW), 'market-open-hold-note')?.text).toBe(
      copy.adminOpenHoldRevertNote,
    );
  });

  it('says 확인 대기 with its own note — the worker has not reached it — and not the recheck one (I-12)', () => {
    const waiting = withReadiness(scheduled, {
      hold: {
        reasons: ['not_checked'],
        checkedAt: null,
        recheckVersion: null,
        requiredCoin: null,
        availableCoin: null,
      },
    });
    const html = draw(waiting, THIRD, NOW);
    expect(byTestId(html, 'market-open-hold-text')?.text).toBe(
      `${copy.adminOpenHoldPrefix} ${copy.openHoldNotChecked}`,
    );
    expect(byTestId(html, 'market-open-hold-note')?.text).toBe(copy.adminOpenHoldNotCheckedNote);
    expect(byTestId(html, 'market-open-hold')?.text).not.toContain(copy.adminOpenHoldNote);
    expect(byTestId(html, 'market-open-hold-rows')?.text).toContain(copy.adminOpenHoldNotChecked);
  });

  it('keeps the 개장 예정 note on a due market nothing holds yet, as a 즉시 approval answers it', () => {
    // The server's answer for a '즉시' approval: due at its decision instant, no hold (I-12).
    const due = { ...scheduled, scheduledOpenAt: new Date(NOW).toISOString() };
    for (const html of [
      draw(due, THIRD, NOW),
      renderWithQueries(<MarketReviewScreenCard market={due} readAt={NOW} />),
    ]) {
      expect(byTestId(html, 'market-review-scheduled')).toBeDefined();
      expect(byTestId(html, 'market-open-hold')).toBeUndefined();
    }
  });

  it('keeps the 개장 예정 note while the market is not due, and the close warning past its close', () => {
    expect(byTestId(draw(scheduled, THIRD, NOW), 'market-review-scheduled')).toBeDefined();
    const closed = withReadiness(scheduled, {
      hold: {
        reasons: ['close_passed'],
        checkedAt: null,
        recheckVersion: null,
        requiredCoin: null,
        availableCoin: null,
      },
    });
    const lapsed = draw(closed, THIRD, new Date('2026-11-21T00:00:00.000Z').getTime());
    expect(byTestId(lapsed, 'market-review-close-passed')).toBeDefined();
    expect(byTestId(lapsed, 'market-open-hold')).toBeUndefined();
  });

  it('offers 결과 선공개 의심 보류 in review and 개장 예정 while none stands', () => {
    for (const market of [inReview, scheduled]) {
      const html = draw(market, THIRD, NOW);
      expect(isOff(html, 'market-known-result-hold-set'), market.status).toBe(false);
      expect(byTestId(html, 'market-known-result-hold-release'), market.status).toBeUndefined();
    }
    expect(byTestId(draw(base, THIRD, NOW), 'market-known-result-hold-set')).toBeUndefined();
    expect(isOff(draw(scheduled, undefined, NOW), 'market-known-result-hold-set')).toBe(true);
  });

  it('shows the active hold with who, when and why, and offers its release before the open', () => {
    const knownResultHold = {
      id: '42',
      setBy: CREATOR,
      setAt: HOLD_SET_AT,
      reason: '발표가 이미 났다는 제보',
      source: 'admin' as const,
    };
    for (const market of [base, inReview, scheduled]) {
      const html = draw(withReadiness(market, { knownResultHold }), THIRD, NOW);
      const notice = byTestId(html, 'market-known-result-hold')?.text ?? '';
      expect(notice, market.status).toContain(copy.adminKnownResultHoldActive);
      expect(notice).toContain('발표가 이미 났다는 제보');
      expect(notice).toContain('만든이');
      expect(notice).toContain(formatKst(HOLD_SET_AT));
      expect(isOff(html, 'market-known-result-hold-release'), market.status).toBe(false);
      expect(byTestId(html, 'market-known-result-hold-set'), market.status).toBeUndefined();
    }
  });

  it('warns when the 담당 관리자 lost the admin role (M15-D14)', () => {
    const html = renderWithQueries(
      <MarketReviewScreenCard
        market={withReadiness(scheduled, { warnings: ['assigned_admin_not_admin'] })}
        readAt={NOW}
      />,
    );
    const warning = byTestId(html, 'market-open-warning');
    expect(warning?.text).toContain(copy.adminOpenWarning);
    expect(warning?.text).toContain(copy.openWarningAssignedAdminNotAdmin);
    expect(byTestId(drawCardless(scheduled), 'market-open-warning')).toBeUndefined();
  });
});

/** The detail card with no 공개 준비 to show. */
const drawCardless = (market: AdminMarket) =>
  renderWithQueries(<MarketReviewScreenCard market={market} readAt={0} />);

describe('SubmitReviewButton', () => {
  const me = { id: THIRD } as Me;
  /** The button for `admin` on screen; `null` while `GET /me` has not answered. */
  const drawn = (market: AdminMarket, admin: Me | null = me) =>
    renderWithQueries(
      <SubmitReviewButton market={market} />,
      admin === null ? [] : [[ME_QUERY_KEY, admin]],
    );

  it('submits a complete draft as the admin on screen', () => {
    const html = drawn(base);
    expect(byTestId(html, 'market-review-submit')?.text).toBe(copy.adminMarketReviewSubmit);
    expect(isOff(html, 'market-review-submit')).toBe(false);
  });

  it('is off while the open-items check finds something missing, or the admin is unknown', () => {
    expect(isOff(drawn({ ...base, missingOpenItems: ['tags'] }), 'market-review-submit')).toBe(
      true,
    );
    expect(isOff(drawn(base, null), 'market-review-submit')).toBe(true);
  });

  it('is only a draft’s', () => {
    for (const status of ['review', 'scheduled', 'open'] as const) {
      expect(drawn({ ...base, status }), status).toBe('');
    }
  });
});

describe('the review dialogs’ fields', () => {
  it('draws the three checklist items as checkboxes with their name and line, then the reason', () => {
    const html = renderWithQueries(
      <ApproveFields
        checked={['knownResult', 'independence']}
        onToggle={() => {}}
        reason=""
        onReason={() => {}}
        reasonError={null}
        checklistError={null}
        disabled={false}
      />,
    );
    expect(testIdsStartingWith(html, 'market-review-check-')).toEqual(
      MARKET_REVIEW_CHECKLIST.map((item) => `market-review-check-${item}`),
    );
    for (const item of MARKET_REVIEW_CHECKLIST) {
      const box = byTestId(html, `market-review-check-${item}`);
      expect(box?.text, item).toContain(REVIEW_CHECK_LABEL[item]);
      expect(box?.text, item).toContain(REVIEW_CHECK_HINT[item]);
      expect(box?.attributes['data-state'], item).toBe(
        item === 'knownResult' || item === 'independence' ? 'checked' : 'unchecked',
      );
    }
    expect(MARKET_REVIEW_CHECKLIST).toEqual(['knownResult', 'ambiguity', 'independence']);
    expect(html).toContain(copy.adminMarketReviewChecklistHint);
    expect(byTestId(html, 'market-review-approve-reason')?.attributes.maxLength).toBe('500');
    // No warning: no 경고 무시 사유 field.
    expect(byTestId(html, 'market-review-warning-reason')).toBeUndefined();
  });

  it('asks for the 경고 무시 사유 under the warnings when the version warns (#402)', () => {
    const html = renderWithQueries(
      <ApproveFields
        checked={[]}
        onToggle={() => {}}
        reason=""
        onReason={() => {}}
        reasonError={null}
        checklistError={null}
        disabled={false}
        warning={{
          line: '자동 검증: 경고 — 제목',
          value: '관행',
          onChange: () => {},
          error: copy.errMarketReviewWarningReason,
        }}
      />,
    );
    expect(byTestId(html, 'market-review-approve-warnings')?.text).toContain(
      '자동 검증: 경고 — 제목',
    );
    expect(byTestId(html, 'market-review-warning-reason')?.text).toBe('관행');
    expect(byTestId(html, 'market-review-warning-reason')?.attributes.maxLength).toBe('500');
    expect(html).toContain(copy.adminMarketReviewWarningReason);
    expect(byTestId(html, 'market-review-warning-reason-error')?.text).toBe(
      copy.errMarketReviewWarningReason,
    );
  });

  it('shows approval-time source names, link numbers, the schedule conflict and only valid admin links (#437)', () => {
    const warning = approvalWarningRefusal(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        message: 'rating',
        details: [
          { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
          {
            path: ['validation', 'sourceUnreachable'],
            message: 'primarySource, fallbackSources.1, backgroundLinks.3',
          },
          { path: ['validation', 'evidenceTimeMissing'], message: '0' },
          { path: ['validation', 'scheduleConflict'], message: 'judgementBeforeAnnouncement' },
          { path: ['validation', 'similarMarkets'], message: `${OTHER}, ../private` },
        ],
      }),
    );
    const html = renderWithQueries(
      <ApproveFields
        checked={[]}
        onToggle={() => {}}
        reason=""
        onReason={() => {}}
        reasonError={null}
        checklistError={null}
        disabled={false}
        warning={{ ...warning!, value: '', onChange: () => {}, error: null }}
      />,
    );
    const notice = byTestId(html, 'market-review-approve-warnings')?.text;
    for (const text of [
      copy.openItemPrimarySource,
      `${copy.openItemFallbackSources} 2`,
      `${copy.openItemBackgroundLinks} 4`,
      `${copy.openItemBackgroundLinks} 1`,
      copy.validationJudgementBeforeAnnouncement,
      `${copy.validationSimilarCandidate} 1`,
    ])
      expect(notice).toContain(text);
    expect(byTestId(html, `market-review-approve-similar-${OTHER}`)?.attributes).toMatchObject({
      href: `/admin/markets/${OTHER}`,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    expect(html).not.toContain('../private');
    expect(html).not.toContain('fallbackSources.1');
  });

  it('says a refusal of the checklist and of the reason where they are', () => {
    const html = renderWithQueries(
      <ApproveFields
        checked={[]}
        onToggle={() => {}}
        reason="x"
        onReason={() => {}}
        reasonError={copy.errMarketReviewReason}
        checklistError={copy.errMarketReviewChecklist}
        disabled={false}
      />,
    );
    expect(byTestId(html, 'market-review-checklist-error')?.text).toBe(
      copy.errMarketReviewChecklist,
    );
    expect(byTestId(html, 'market-review-approve-reason-error')?.text).toBe(
      copy.errMarketReviewReason,
    );
  });

  it('offers the 반려 사유 from the list, after a placeholder, and asks for the 설명', () => {
    const html = renderWithQueries(
      <RejectFields
        value=""
        onValue={() => {}}
        description=""
        onDescription={() => {}}
        reasonError={null}
        descriptionError={null}
        disabled={false}
      />,
    );
    const options = byTagName(html, 'option');
    expect(options.map((option) => option.attributes.value)).toEqual([
      '',
      ...MARKET_REJECT_REASONS,
    ]);
    expect(options.map((option) => option.text)).toEqual([
      copy.adminMarketReviewRejectReasonPlaceholder,
      ...MARKET_REJECT_REASONS.map((reason) => REJECT_REASON_LABEL[reason]),
    ]);
    expect(html).toContain(copy.adminMarketReviewRejectDescription);
    expect(byTestId(html, 'market-review-reject-description')).toBeDefined();
  });

  it('draws the reschedule’s KST input with the order rule under it', () => {
    const html = renderWithQueries(
      <RescheduleFields
        market={base}
        local="2026-11-20T09:00"
        onLocal={() => {}}
        atError={copy.errMarketTimeOpenBeforeClose}
        reason=""
        onReason={() => {}}
        reasonError={null}
        disabled={false}
      />,
    );
    const input = byTestId(html, 'market-review-reschedule-at');
    expect(input?.attributes.type).toBe('datetime-local');
    expect(input?.attributes.value).toBe('2026-11-20T09:00');
    expect(byTestId(html, 'market-review-reschedule-at-error')?.text).toBe(
      copy.errMarketTimeOpenBeforeClose,
    );
    expect(byTestId(html, 'market-review-reschedule-current')?.text).toContain(
      formatKst(base.closeAt),
    );
    expect(html).toContain(copy.adminMarketReviewRescheduleAt);
    expect(copy.adminMarketReviewRescheduleAt).toContain('(KST)');
  });
});
