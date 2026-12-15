import {
  APPROVAL_REASON_MAX_LENGTH,
  COMPARISON_KINDS,
  EXCEPTION_CASES,
  KNOWN_RESULT_DATES,
  KNOWN_RESULT_HOLD_ACTIVE,
  KNOWN_RESULT_HOLD_CHANGED,
  KNOWN_RESULT_HOLD_NOT_ACTIVE,
  LEAD_CLOSE_GAP_UNDECIDED,
  MARKET_REJECT_REASONS,
  MARKET_REVIEW_CHECKLIST,
  MARKET_REVIEW_RECORDED_CHECKLIST,
  MARKET_STATUSES,
  MARKET_VALIDATION_CHECKS,
  MARKET_VALIDATION_WARNING_CHECKS,
  type MarketReviewChecklistItem,
  type MarketValidationCheckCode,
  type MarketValidationRun,
  OPEN_AFTER_KNOWN_RESULT,
  OPEN_TIMING_REQUIRED,
  SCHEDULED_OPEN_MOVED,
  SCHEDULED_OPEN_NOT_AHEAD,
  SEED_OPENING_BATCH_REVIEW,
  SEMANTIC_WARNINGS,
  SEMANTIC_REVIEW_PENDING,
  OPEN_ITEMS,
  TIME_ORDER_RULES,
  validationSeverity,
  TIME_RULE_MESSAGES,
  WARNING_REASON_REQUIRED,
} from '@buddha/shared';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ApiError, type MarketReviewLogEntry } from './api';
import { formatKst } from './datetime';
import {
  MARKET_STATUS_LABEL,
  OPEN_ITEM_LABEL,
  REJECT_REASON_LABEL,
  REVIEW_CHECK_LABEL,
  VALIDATION_CHECK_LABEL,
  validationDetailsText,
} from './market-admin';
import {
  REVIEW_CHECK_HINT,
  type ReviewParties,
  approvalOverride,
  approvalWarnings,
  approvalWarningRefusal,
  approveDraft,
  approveOpenDraft,
  contentVersionLine,
  initialOpenChoice,
  isSeedScheduled,
  marketReviewScreenPath,
  rejectDraft,
  rejectReasonOf,
  rescheduleDraft,
  resultConfirmation,
  semanticApprovalBlocked,
  revertDraft,
  reviewActorName,
  reviewFailure,
  reviewLogRows,
  reviewParties,
  reviewReasonDraft,
  reviewWriteSuccess,
  scheduledCloseLapsed,
  scheduledOpenMoved,
  showsReviewParties,
  validationBlocksApproval,
  validationCheckRows,
  validationLine,
  validationOpenClearable,
  validationWarns,
  withCompletedReview,
} from './market-review';

const refused = (status: number, code: string, details?: unknown) =>
  new ApiError(status, {
    code,
    message: 'x',
    ...(details === undefined ? {} : { details }),
  } as never);

const CREATOR = { id: 'creator', nickname: '만든이' };
const EDITOR = { id: 'editor', nickname: '고친이' };
const SUBMITTER = { id: 'submitter', nickname: '낸이' };

/** A market in review: made by CREATOR, edited by EDITOR and CREATOR, submitted by SUBMITTER. */
const inReview: ReviewParties = {
  createdBy: CREATOR,
  editors: [EDITOR, CREATOR],
  pending: { requestId: 'r1', requestedBy: SUBMITTER, requestedAt: '2026-11-01T00:00:00.000Z' },
};

const entry = (fields: Partial<MarketReviewLogEntry>): MarketReviewLogEntry => ({
  type: 'submitted',
  actor: SUBMITTER,
  at: '2026-11-01T00:00:00.000Z',
  fromStatus: null,
  toStatus: null,
  reason: null,
  rejectReason: null,
  checklist: null,
  scheduledOpenBefore: null,
  scheduledOpenAfter: null,
  version: null,
  author: null,
  sinceVersion: null,
  changedItems: null,
  editors: null,
  warnings: null,
  warningReason: null,
  openTiming: null,
  ...fields,
});

const rows = (fields: Partial<MarketReviewLogEntry>) =>
  reviewLogRows(entry(fields), MARKET_STATUS_LABEL, formatKst);

describe('the review checklist and its 반려 사유 (#78, #172 item 4)', () => {
  it('names the three items of meaning with a line of what to confirm (#402, M15-D9)', () => {
    expect(Object.keys(REVIEW_CHECK_HINT)).toEqual([...MARKET_REVIEW_CHECKLIST]);
    expect(MARKET_REVIEW_CHECKLIST.map((item) => REVIEW_CHECK_LABEL[item])).toEqual([
      '결과가 이미 알려진 질문',
      '모호한 기준',
      '독립 판정',
    ]);
    for (const item of MARKET_REVIEW_CHECKLIST) {
      expect(REVIEW_CHECK_HINT[item], item).toMatch(/[가-힣]/);
      expect(REVIEW_CHECK_HINT[item], item).not.toBe(REVIEW_CHECK_LABEL[item]);
    }
  });

  it('keeps the eight names an approval recorded before #402, the 반려 사유 among them', () => {
    expect(Object.keys(REVIEW_CHECK_LABEL)).toEqual([...MARKET_REVIEW_RECORDED_CHECKLIST]);
    expect(MARKET_REVIEW_RECORDED_CHECKLIST.map((item) => REVIEW_CHECK_LABEL[item])).toEqual([
      '결과가 이미 알려진 질문',
      '모호한 기준',
      '동일 조건의 중복',
      '필수 항목',
      '시각 순서',
      '선행 마감',
      '독립 판정',
      '봇 예산·유동성 설정',
    ]);
    // The open-items check's own names for the two time relations.
    expect(REVIEW_CHECK_LABEL.timeOrder).toBe(copy.openItemTimeOrder);
    expect(REVIEW_CHECK_LABEL.leadClose).toBe(copy.openItemLeadClose);
  });

  it('offers the eight items and 기타 as the 반려 사유, nothing else', () => {
    expect(Object.keys(REJECT_REASON_LABEL)).toEqual([...MARKET_REJECT_REASONS]);
    expect(REJECT_REASON_LABEL.other).toBe('기타');
    for (const item of MARKET_REVIEW_RECORDED_CHECKLIST) {
      expect(REJECT_REASON_LABEL[item]).toBe(REVIEW_CHECK_LABEL[item]);
    }
    expect(rejectReasonOf('ambiguity')).toBe('ambiguity');
    expect(rejectReasonOf('duplicate')).toBe('duplicate');
    expect(rejectReasonOf('other')).toBe('other');
    expect(rejectReasonOf('')).toBeNull();
    expect(rejectReasonOf('bot')).toBeNull();
  });
});

describe('who made, edited and submitted a review (#78; a record since ADR-0219)', () => {
  it('names the automated author without attributing an admin role', () => {
    expect(
      reviewParties(
        {
          createdBy: { id: 'automatic', nickname: '자동 생성' },
          editors: [],
          pending: null,
        },
        'admin',
      ),
    ).toEqual([{ id: 'automatic', name: '자동 생성', roles: '작성자', viewer: false }]);
    expect(copy.adminMarketReviewsColCreatedBy).toBe('작성자');
  });
  it('lists every account once, its places joined, the admin on screen marked', () => {
    expect(reviewParties(inReview, EDITOR.id)).toEqual([
      { id: CREATOR.id, name: '만든이', roles: '작성자 · 수정한 관리자', viewer: false },
      { id: EDITOR.id, name: '고친이', roles: '수정한 관리자', viewer: true },
      { id: SUBMITTER.id, name: '낸이', roles: '제출한 관리자', viewer: false },
    ]);
    // A draft: no submitter yet. A closed account: '탈퇴한 사용자'.
    expect(
      reviewParties({ createdBy: { id: 'gone', nickname: null }, editors: [], pending: null }, 'x'),
    ).toEqual([{ id: 'gone', name: copy.postAuthorFormer, roles: '작성자', viewer: false }]);
    // The creator who also submitted: one row.
    expect(
      reviewParties(
        { ...inReview, editors: [], pending: { ...inReview.pending!, requestedBy: CREATOR } },
        undefined,
      ),
    ).toEqual([{ id: CREATOR.id, name: '만든이', roles: '작성자 · 제출한 관리자', viewer: false }]);
    // The list says they decide too: no word of a refusal.
    expect(copy.adminMarketReviewPartiesHint).toContain('승인하거나 반려할 수 있습니다');
    expect(copy.adminMarketReviewSubmitted).not.toContain('다른 관리자');
  });

  it('shows that list while a draft or a review, and not past the decision', () => {
    expect(showsReviewParties('draft')).toBe(true);
    expect(showsReviewParties('review')).toBe(true);
    for (const status of ['scheduled', 'open', 'closed', 'cancelled'] as const) {
      expect(showsReviewParties(status), status).toBe(false);
    }
  });
});

describe('the 검수 기록 (#78)', () => {
  it('keeps the result confirmation separate from the warning override in history (#440)', () => {
    expect(
      rows({
        type: 'approved',
        warnings: ['claudeResultKnown'],
        warningReason: '직접 검토',
        resultUnconfirmed: true,
        resultUnconfirmedReason: '공식 발표 전입니다.',
      }),
    ).toEqual([
      { label: copy.reviewLogWarnings, value: copy.validationCheckClaudeResultKnown },
      { label: copy.reviewLogWarningReason, value: '직접 검토' },
      { label: copy.reviewLogResultUnconfirmedReason, value: '공식 발표 전입니다.' },
    ]);
  });

  it('names the warnings the admin accepted in check order and keeps the override reason (#437)', () => {
    expect(
      rows({
        type: 'approved',
        warnings: [
          'scheduleConflict',
          'similarMarkets',
          'sourceUnreachable',
          'evidenceTimeMissing',
        ],
        warningReason: '자료를 직접 확인했습니다.',
      }),
    ).toEqual([
      {
        label: copy.reviewLogWarnings,
        value: [
          copy.validationCheckSourceUnreachable,
          copy.validationCheckEvidenceTimeMissing,
          copy.validationCheckSimilarMarkets,
          copy.validationCheckScheduleConflict,
        ].join(' · '),
      },
      { label: copy.reviewLogWarningReason, value: '자료를 직접 확인했습니다.' },
    ]);
  });

  it('says each record with its status change and what it carries', () => {
    expect(rows({ type: 'submitted', fromStatus: 'draft', toStatus: 'review' })).toEqual([
      { label: '상태', value: '초안 → 검수 중' },
    ]);
    expect(
      rows({
        type: 'approved',
        fromStatus: 'review',
        toStatus: 'scheduled',
        checklist: [...MARKET_REVIEW_CHECKLIST],
        reason: '기준이 분명합니다',
        warnings: [],
        warningReason: null,
      }),
    ).toEqual([
      { label: '상태', value: '검수 중 → 개장 예정' },
      { label: '체크리스트', value: '3개 항목 확인' },
      { label: '사유', value: '기준이 분명합니다' },
    ]);
    // #402: the warnings an approval passed, by name, and their 경고 무시 사유.
    expect(
      rows({
        type: 'approved',
        checklist: [...MARKET_REVIEW_CHECKLIST],
        reason: '기준이 분명합니다',
        warnings: ['titleComparison', 'exceptionCases'],
        warningReason: '연기는 다음 경기로 본다',
      }),
    ).toEqual([
      { label: '체크리스트', value: '3개 항목 확인' },
      { label: '사유', value: '기준이 분명합니다' },
      {
        label: '넘긴 경고',
        value: `${copy.validationCheckTitleComparison} · ${copy.validationCheckExceptionCases}`,
      },
      { label: '경고 무시 사유', value: '연기는 다음 경기로 본다' },
    ]);
    // An approval from before #402: its eight items, no run.
    expect(
      rows({ type: 'approved', checklist: [...MARKET_REVIEW_RECORDED_CHECKLIST], reason: '확인' }),
    ).toEqual([
      { label: '체크리스트', value: '8개 항목 확인' },
      { label: '사유', value: '확인' },
    ]);
    // A 반려: the reason from the list, then its 설명.
    expect(
      rows({
        type: 'rejected',
        fromStatus: 'review',
        toStatus: 'draft',
        rejectReason: 'leadClose',
        reason: '발표 직전에 마감합니다',
      }),
    ).toEqual([
      { label: '상태', value: '검수 중 → 초안' },
      { label: '반려 사유', value: '선행 마감' },
      { label: '설명', value: '발표 직전에 마감합니다' },
    ]);
    expect(
      rows({ type: 'reverted', fromStatus: 'scheduled', toStatus: 'draft', reason: '출처 교체' }),
    ).toEqual([
      { label: '상태', value: '개장 예정 → 초안' },
      { label: '사유', value: '출처 교체' },
    ]);
    // A reschedule changes no status: its times in KST, then why.
    expect(
      rows({
        type: 'open_rescheduled',
        scheduledOpenBefore: '2026-11-10T00:00:00.000Z',
        scheduledOpenAfter: '2026-11-09T03:00:00.000Z',
        reason: '일찍 엽니다',
      }),
    ).toEqual([
      { label: '이전 예정 개장', value: formatKst('2026-11-10T00:00:00.000Z') },
      { label: '이후 예정 개장', value: formatKst('2026-11-09T03:00:00.000Z') },
      { label: '사유', value: '일찍 엽니다' },
    ]);
    // A reschedule of a market that had none: '—'.
    expect(
      rows({ type: 'open_rescheduled', scheduledOpenAfter: '2026-11-09T03:00:00.000Z' })[0],
    ).toEqual({ label: '이전 예정 개장', value: '—' });
  });

  it('says the 내용 버전 a submission and an approval were about, and an approval’s changes (#399)', () => {
    expect(rows({ type: 'submitted', version: 2 })).toEqual([{ label: '제출 버전', value: 'v2' }]);
    expect(
      rows({
        type: 'approved',
        version: 4,
        author: CREATOR,
        sinceVersion: 1,
        changedItems: ['liquidity', 'closeAt'],
        editors: [EDITOR, { id: 'gone', nickname: null }],
        reason: '확인',
      }),
    ).toEqual([
      { label: '승인 버전', value: 'v4' },
      { label: '이전 승인 버전', value: 'v1' },
      { label: '작성자', value: '만든이' },
      { label: '바뀐 항목', value: `${copy.openItemCloseAt} · 봇 설정·배정 예산` },
      { label: '고친 관리자', value: `고친이 · ${copy.postAuthorFormer}` },
      { label: '사유', value: '확인' },
    ]);
    // The first approval of version 1: nothing changed since the creation, its author named — a
    // closed account as every byline names it.
    expect(
      rows({
        type: 'approved',
        version: 1,
        author: { id: 'gone', nickname: null },
        sinceVersion: null,
        changedItems: [],
        editors: [],
      }),
    ).toEqual([
      { label: '승인 버전', value: 'v1' },
      { label: '작성자', value: copy.postAuthorFormer },
      { label: '바뀐 항목', value: '없음' },
      { label: '고친 관리자', value: '없음' },
    ]);
    // Its changes left unrecorded by an edit from before #399: no 바뀐 항목 or 고친 관리자 at all.
    expect(
      rows({ type: 'approved', version: 2, author: CREATOR, changedItems: null, editors: null }),
    ).toEqual([
      { label: '승인 버전', value: 'v2' },
      { label: '작성자', value: '만든이' },
    ]);
    // An approval from before #399: version 1, its author and changes unrecorded — not said as
    // none.
    expect(rows({ type: 'approved', version: 1 })).toEqual([{ label: '승인 버전', value: 'v1' }]);
    // A 반려, a 되돌리기 and a reschedule name no version.
    expect(rows({ type: 'rejected', version: null, reason: 'x' })).toEqual([
      { label: '설명', value: 'x' },
    ]);
  });

  it('says a 승인 해제’s versions and changes, and an approval’s 공개 방식 (#404)', () => {
    expect(
      rows({
        type: 'approval_released',
        fromStatus: 'scheduled',
        toStatus: 'review',
        version: 3,
        sinceVersion: 2,
        changedItems: ['yesCondition'],
      }),
    ).toEqual([
      { label: '상태', value: '개장 예정 → 검수 중' },
      { label: '새 버전', value: 'v3' },
      { label: '해제된 승인 버전', value: 'v2' },
      { label: '바뀐 항목', value: copy.openItemYesCondition },
    ]);
    expect(rows({ type: 'approved', version: 1, openTiming: 'immediate' })).toEqual([
      { label: '승인 버전', value: 'v1' },
      { label: '공개 방식', value: '즉시 공개' },
    ]);
    expect(
      rows({
        type: 'approved',
        version: 1,
        openTiming: 'scheduled',
        scheduledOpenAfter: '2026-11-10T00:00:00.000Z',
      }),
    ).toEqual([
      { label: '승인 버전', value: 'v1' },
      { label: '공개 방식', value: `예약 공개 · ${formatKst('2026-11-10T00:00:00.000Z')}` },
    ]);
  });

  it('says the current 내용 버전 in one line (#399)', () => {
    expect(
      contentVersionLine({
        version: 3,
        changedItems: ['title', 'liquidity'],
        by: EDITOR,
        at: '2026-11-01T00:00:00.000Z',
      }),
    ).toBe(`내용 버전 v3 · 바뀐 항목: ${copy.openItemTitle} · 봇 설정·배정 예산`);
    expect(contentVersionLine({ version: 1, changedItems: [], by: null, at: null })).toBe(
      '내용 버전 v1 · 처음 버전',
    );
    // A version no record names (a test fixture's): the number alone.
    expect(contentVersionLine({ version: 2, changedItems: [], by: null, at: null })).toBe(
      '내용 버전 v2',
    );
  });

  it('names who wrote it by nickname, a gone account as every byline names it', () => {
    expect(reviewActorName(SUBMITTER)).toBe('낸이');
    expect(reviewActorName({ id: 'x', nickname: null })).toBe(copy.postAuthorFormer);
    expect(reviewActorName(null)).toBe(copy.postAuthorFormer);
  });
});

describe('what the review dialogs may send', () => {
  const everything: MarketReviewChecklistItem[] = [...MARKET_REVIEW_CHECKLIST];

  it('takes a reason of 1 to 500 characters, trimmed', () => {
    expect(reviewReasonDraft('  이유  ')).toEqual({ reason: '이유', error: null });
    expect(reviewReasonDraft('   ').error).toBe(copy.errMarketReviewReason);
    expect(reviewReasonDraft('가'.repeat(APPROVAL_REASON_MAX_LENGTH)).error).toBeNull();
    expect(reviewReasonDraft('가'.repeat(APPROVAL_REASON_MAX_LENGTH + 1)).error).toBe(
      copy.errMarketReviewReason,
    );
  });

  it('approves only once every checklist item is confirmed and a reason is typed', () => {
    expect(approveDraft([], '이유').ready).toBe(false);
    for (const left of MARKET_REVIEW_CHECKLIST) {
      expect(
        approveDraft(
          everything.filter((item) => item !== left),
          '이유',
        ).ready,
        left,
      ).toBe(false);
    }
    expect(approveDraft(everything, '  ').ready).toBe(false);
    // Checked in any order, sent in the checklist's.
    const draft = approveDraft([...everything].reverse(), '  모두 확인 ');
    expect(draft).toEqual({
      ready: true,
      checklist: everything,
      reason: '모두 확인',
      warningReason: undefined,
    });
  });

  it('asks for a 경고 무시 사유 only while the version warns, and sends it only then (#402)', () => {
    expect(approveDraft(everything, '확인', '', true).ready).toBe(false);
    expect(approveDraft(everything, '확인', '   ', true).ready).toBe(false);
    expect(
      approveDraft(everything, '확인', '가'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), true).ready,
    ).toBe(false);
    expect(approveDraft(everything, '확인', ' 제목은 관행대로 ', true)).toEqual({
      ready: true,
      checklist: everything,
      reason: '확인',
      warningReason: '제목은 관행대로',
    });
    // No warning: the field is not asked, and what was typed is not sent.
    expect(approveDraft(everything, '확인', '남은 글', false)).toMatchObject({
      ready: true,
      warningReason: undefined,
    });
  });

  it('rejects once a reason is picked from the list and a 설명 typed', () => {
    expect(rejectDraft('', '설명').ready).toBe(false);
    expect(rejectDraft('ambiguity', ' ').ready).toBe(false);
    expect(rejectDraft('ambiguity', ' 기준이 모호 ')).toEqual({
      ready: true,
      rejectReason: 'ambiguity',
      reason: '기준이 모호',
    });
    expect(rejectDraft('other', '그 밖의 이유').ready).toBe(true);
  });

  it('reverts once a reason is typed', () => {
    expect(revertDraft('').ready).toBe(false);
    expect(revertDraft(' 고칩니다 ')).toEqual({ ready: true, reason: '고칩니다' });
  });

  describe('예정 개장 시각 변경', () => {
    // Opens 2026-11-10 09:00 KST, closes 2026-11-20 09:00 KST, judged 2026-11-21 09:00 KST.
    const scheduled = {
      scheduledOpenAt: '2026-11-10T00:00:00.000Z',
      closeAt: '2026-11-20T00:00:00.000Z',
      scheduledAnnouncementAt: null,
      scheduledJudgementAt: '2026-11-21T00:00:00.000Z',
      judgementTimeZone: 'Asia/Seoul',
      eventDeadline: '2026-11-19T00:00:00.000Z',
      leadCloseGapMinutes: 60,
    };

    it('waits until the time moves, and the reason is typed', () => {
      // The field opens on the stored time: not sendable, and nothing said.
      const same = rescheduleDraft('2026-11-10T09:00', '이유', scheduled);
      expect(same).toMatchObject({ ready: false, unchanged: true, atError: null });
      expect(rescheduleDraft('2026-11-09T12:00', ' ', scheduled).ready).toBe(false);
      expect(rescheduleDraft('', '이유', scheduled)).toMatchObject({
        ready: false,
        scheduledOpenAt: null,
        atError: null,
      });
      expect(rescheduleDraft('2026-11-09T12:00', ' 앞당김 ', scheduled)).toEqual({
        ready: true,
        scheduledOpenAt: '2026-11-09T03:00:00.000Z',
        atError: null,
        unchanged: false,
        reason: '앞당김',
      });
    });

    it('says the order rule under the field once the open is not before the close (A1)', () => {
      for (const local of ['2026-11-20T09:00', '2026-11-20T09:00:30', '2026-11-25T09:00']) {
        const draft = rescheduleDraft(local, '이유', scheduled);
        expect(draft.atError, local).toBe(copy.errMarketTimeOpenBeforeClose);
        expect(draft.ready, local).toBe(false);
      }
      // A minute before the close is in order.
      expect(rescheduleDraft('2026-11-20T08:59', '이유', scheduled).ready).toBe(true);
    });

    it('allows a past instant: the reschedule then opens the market at once (#21)', () => {
      expect(rescheduleDraft('2020-01-01T00:00', '이유', scheduled).ready).toBe(true);
    });

    it('says an unreadable time under the field', () => {
      expect(rescheduleDraft('not a time', '이유', scheduled).atError).toBe(
        copy.errMarketReviewRescheduleTime,
      );
    });
  });

  describe('공개 방식 (#404, M15-D11)', () => {
    const market = {
      scheduledOpenAt: null,
      closeAt: '2026-11-20T00:00:00.000Z',
      scheduledAnnouncementAt: null,
      scheduledJudgementAt: '2026-11-21T00:00:00.000Z',
      judgementTimeZone: 'Asia/Seoul',
      eventDeadline: '2026-11-19T00:00:00.000Z',
      leadCloseGapMinutes: 60,
    };
    // 2026-11-05 09:00 KST.
    const now = Date.parse('2026-11-05T00:00:00.000Z');

    it('opens on 예약 at a scheduled open ahead, 즉시 past it, and on none without one', () => {
      expect(initialOpenChoice('2026-11-10T00:00:00.000Z', now)).toEqual({
        timing: 'scheduled',
        local: '2026-11-10T09:00',
      });
      expect(initialOpenChoice('2026-11-01T00:00:00.000Z', now)).toEqual({
        timing: 'immediate',
        local: '',
      });
      expect(initialOpenChoice(null, now)).toEqual({ timing: null, local: '' });
    });

    it('holds the dialog when the stored scheduled open moved after it opened', () => {
      // An edit in review moves it without a new 내용 버전 (ADR-0220), so the version check misses
      // it; the dialog's 예약 default would send the old instant over the new one.
      const at = '2026-11-10T00:00:00.000Z';
      expect(scheduledOpenMoved(at, at)).toBe(false);
      expect(scheduledOpenMoved(at, '2026-11-10T00:00:00Z')).toBe(false);
      expect(scheduledOpenMoved(null, null)).toBe(false);
      expect(scheduledOpenMoved(at, '2026-11-11T00:00:00.000Z')).toBe(true);
      expect(scheduledOpenMoved(at, null)).toBe(true);
      expect(scheduledOpenMoved(null, at)).toBe(true);
      expect(copy.adminMarketReviewOpenMoved).toContain('예정 개장 시각이 바뀌었습니다');
    });

    it('names the approval as the plan does, and says what releases it', () => {
      // #404's title and the prototype's button; M15-D10's release, in the dialog's body.
      expect(copy.adminMarketReviewApprove).toBe('승인하고 공개 준비');
      expect(copy.adminMarketReviewApproveBody).toContain(
        '승인 뒤 질문 내용이나 봇 설정·배정 예산을 바꾸면 승인이 해제되어 다시 검수합니다',
      );
    });

    it('is ready on 즉시, waits for a choice, and sends no time but 예약’s', () => {
      expect(approveOpenDraft(null, '', market, now)).toMatchObject({ ready: false });
      expect(approveOpenDraft('immediate', '2026-11-10T09:00', market, now)).toEqual({
        ready: true,
        openTiming: 'immediate',
        scheduledOpenAt: null,
        atError: null,
      });
      expect(approveOpenDraft('scheduled', '2026-11-10T09:00', market, now)).toEqual({
        ready: true,
        openTiming: 'scheduled',
        scheduledOpenAt: '2026-11-10T00:00:00.000Z',
        atError: null,
      });
    });

    it('sends the stored scheduled open itself for a 예약 left in its minute', () => {
      // A stored open with seconds (API or seed paths): the field shows its minute, and the default
      // left as it was neither moves it to :00 nor reads it as not ahead in its last minute.
      const stored = { ...market, scheduledOpenAt: '2026-11-10T00:00:30.000Z' };
      const local = initialOpenChoice(stored.scheduledOpenAt, now).local;
      expect(local).toBe('2026-11-10T09:00');
      expect(approveOpenDraft('scheduled', local, stored, now)).toEqual({
        ready: true,
        openTiming: 'scheduled',
        scheduledOpenAt: '2026-11-10T00:00:30.000Z',
        atError: null,
      });
      const lastMinute = Date.parse('2026-11-10T00:00:10.000Z');
      expect(initialOpenChoice(stored.scheduledOpenAt, lastMinute).timing).toBe('scheduled');
      expect(approveOpenDraft('scheduled', local, stored, lastMinute)).toMatchObject({
        ready: true,
        scheduledOpenAt: '2026-11-10T00:00:30.000Z',
        atError: null,
      });
      // Another minute typed is sent as typed.
      expect(approveOpenDraft('scheduled', '2026-11-10T09:01', stored, now)).toMatchObject({
        scheduledOpenAt: '2026-11-10T00:01:00.000Z',
      });
    });

    it('says a 예약 time not ahead, not before the close, or unreadable under the field', () => {
      expect(approveOpenDraft('scheduled', '', market, now)).toMatchObject({
        ready: false,
        atError: null,
      });
      for (const [local, message] of [
        ['2026-11-05T09:00', copy.errMarketReviewOpenNotAhead],
        ['2026-11-01T09:00', copy.errMarketReviewOpenNotAhead],
        ['2026-11-20T09:00', copy.errMarketTimeOpenBeforeClose],
        ['not a time', copy.errMarketReviewRescheduleTime],
        // ADR-0226 I-11: at or after the 사건 기한 (in its minute) or the announcement.
        ['2026-11-19T09:00', copy.errMarketReviewRescheduleKnownResult],
        ['2026-11-19T10:00', copy.errMarketReviewRescheduleKnownResult],
      ] as const) {
        expect(approveOpenDraft('scheduled', local, market, now), local).toMatchObject({
          ready: false,
          atError: message,
        });
      }
      const announced = { ...market, scheduledAnnouncementAt: '2026-11-12T00:00:00.000Z' };
      expect(approveOpenDraft('scheduled', '2026-11-12T09:00', announced, now)).toMatchObject({
        ready: false,
        atError: copy.errMarketReviewRescheduleKnownResult,
      });
      expect(approveOpenDraft('scheduled', '2026-11-12T08:59', announced, now)).toMatchObject({
        ready: true,
        atError: null,
      });
    });
  });
});

describe('what a review write that went through says (#21, ADR-0100)', () => {
  it('says the approval opened the market when the answer is OPEN, else that it waits', () => {
    // ADR-0093 decision 2 #172 item 6: an approval past the scheduled open opens it at once.
    expect(reviewWriteSuccess('approve', 'open')).toBe(copy.adminMarketReviewApprovedOpened);
    expect(reviewWriteSuccess('approve', 'scheduled')).toBe(copy.adminMarketReviewApproved);
    expect(copy.adminMarketReviewApprovedOpened).toBe('승인해 거래를 열었습니다.');
    // #404 (M15-D11): 즉시 waits for the next open scan; 예약 for its time.
    expect(reviewWriteSuccess('approve', 'scheduled', 'immediate')).toBe(
      copy.adminMarketReviewApprovedImmediate,
    );
    expect(reviewWriteSuccess('approve', 'scheduled', 'scheduled')).toBe(
      copy.adminMarketReviewApproved,
    );
  });

  it('says the reschedule opened the market when the answer is OPEN, else that it moved', () => {
    // Decision 3 '#21 앞당긴 개장': to open sooner, the scheduled open moves to now or earlier.
    expect(reviewWriteSuccess('reschedule', 'open')).toBe(copy.adminMarketReviewRescheduledOpened);
    expect(reviewWriteSuccess('reschedule', 'scheduled')).toBe(copy.adminMarketReviewRescheduled);
    expect(copy.adminMarketReviewRescheduledOpened).toBe(
      '예정 개장 시각을 바꿔 거래를 열었습니다.',
    );
  });

  it('says the market opens by itself at its scheduled open, or as the approval chose', () => {
    expect(copy.adminMarketReviewScheduledNote).toContain('예정 개장 시각에 자동으로 열립니다');
    // #404 (M15-D11): the approval chooses 즉시 or 예약.
    expect(copy.adminMarketReviewApproveBody).toContain('고른 공개 방식대로 자동으로 열립니다');
    expect(copy.adminMarketReviewRescheduleAtHint).toContain('바로 열립니다');
  });

  it('names the 담당 관리자 beside the scheduled open as what changes without a new review (#401)', () => {
    expect(copy.adminMarketReviewScheduledNote).toContain(
      '예정 개장 시각과 담당 관리자는 새 검수 없이 사유와 함께 바꿉니다',
    );
    // #404 (M15-D10): the content and the liquidity release the approval.
    expect(copy.adminMarketReviewScheduledNote).toContain('승인이 해제되어 다시 검수합니다');
  });
});

describe('scheduledCloseLapsed (#21, ADR-0100; #172 item 6)', () => {
  const closeAt = '2026-11-20T00:00:00.000Z';
  const at = (iso: string) => new Date(iso).getTime();

  it('is a scheduled market read once its close had come: it never opens, back to a draft', () => {
    const scheduled = { status: 'scheduled' as const, closeAt };
    expect(scheduledCloseLapsed(scheduled, at('2026-11-19T23:59:59.999Z'))).toBe(false);
    // Read at the close itself: the open needs the close ahead (`close_at > now`).
    expect(scheduledCloseLapsed(scheduled, at(closeAt))).toBe(true);
    expect(scheduledCloseLapsed(scheduled, at('2026-12-01T00:00:00.000Z'))).toBe(true);
  });

  it('judges when the row was read, not the clock now: a row read before says nothing', () => {
    // Codex review on #21: the page left open across the close still holds the row read before
    // it, which the worker may have opened and the close job closed since. Only a read from
    // after the close counts, whatever the clock says now.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-01T00:00:00.000Z'));
      const readBefore = at('2026-11-19T00:00:00.000Z');
      expect(scheduledCloseLapsed({ status: 'scheduled', closeAt }, readBefore)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is never another status’s, nor an unreadable close', () => {
    const later = at('2026-12-01T00:00:00.000Z');
    for (const status of MARKET_STATUSES.filter((value) => value !== 'scheduled')) {
      expect(scheduledCloseLapsed({ status, closeAt }, later), status).toBe(false);
    }
    expect(scheduledCloseLapsed({ status: 'scheduled', closeAt: 'nope' }, later)).toBe(false);
  });
});

describe('isSeedScheduled (ADR-0210)', () => {
  it('is a 개장 예정 market with an empty 검수 기록: the seed made it public with no review', () => {
    expect(isSeedScheduled({ status: 'scheduled', review: { log: [] } })).toBe(true);
  });

  it('is never an approved one, whose submission and approval stay in the record', () => {
    const approved = [
      entry({ type: 'approved', fromStatus: 'review', toStatus: 'scheduled' }),
      entry({}),
    ];
    expect(isSeedScheduled({ status: 'scheduled', review: { log: approved } })).toBe(false);
    // A reschedule alone is an approved market's too: the seed's is refused.
    const rescheduled = [entry({ type: 'open_rescheduled', fromStatus: null, toStatus: null })];
    expect(isSeedScheduled({ status: 'scheduled', review: { log: rescheduled } })).toBe(false);
  });

  it('is never another status’s, an empty record or not', () => {
    for (const status of MARKET_STATUSES.filter((value) => value !== 'scheduled')) {
      expect(isSeedScheduled({ status, review: { log: [] } }), status).toBe(false);
    }
  });
});

describe('reviewFailure', () => {
  const approval = (message: string) =>
    reviewFailure(refused(409, 'APPROVAL_NOT_ALLOWED', [{ path: ['request'], message }]));
  const invalid = (path: string, message = 'bad') =>
    reviewFailure(refused(400, 'VALIDATION_ERROR', [{ path: [path], message }]));

  it('explains which stage check blocked approval and refreshes the question (#442)', () => {
    expect(invalid('issueId', 'issue stage')).toEqual({
      kind: 'alert',
      message: copy.errMarketIssueStage,
      refresh: true,
    });
    expect(invalid('yesCondition', 'official announcement')).toEqual({
      kind: 'alert',
      message: copy.errMarketOfficialAnnouncement,
      refresh: true,
    });
    expect(invalid('issueId')).toMatchObject({ message: copy.errMarketInvalid });
  });

  it('says an approval refusal as every approval screen does, and asks the screen again', () => {
    // A review meets `decided` and `retracted` alone since ADR-0219; the rest are an older API's.
    expect(approval('retracted')).toEqual({
      kind: 'alert',
      message: copy.errApprovalRetracted,
      refresh: true,
    });
    expect(approval('creator')).toMatchObject({ message: copy.errApprovalCreator });
    expect(approval('editor')).toMatchObject({ message: copy.errApprovalEditor });
    expect(approval('requester')).toMatchObject({ message: copy.errApprovalRequester });
    expect(approval('decided')).toMatchObject({ message: copy.errApprovalDecided });
    expect(approval('something new')).toMatchObject({ message: copy.errUnknown });
  });

  it('names what the approval found missing, and the close already passed', () => {
    expect(
      reviewFailure(
        refused(422, 'OPEN_ITEMS_MISSING', [{ path: ['liquidity'], message: 'required' }]),
      ),
    ).toEqual({
      kind: 'alert',
      message: `${copy.errMarketReviewOpenItems}: ${copy.openItemLiquidity}`,
      refresh: true,
    });
    expect(
      reviewFailure(
        refused(422, 'OPEN_ITEMS_MISSING', [{ path: ['category'], message: 'inactive' }]),
      ),
    ).toEqual({
      kind: 'alert',
      message: `${copy.errMarketReviewOpenItems}: ${copy.openItemCategory}`,
      refresh: true,
    });
    expect(reviewFailure(refused(422, 'OPEN_ITEMS_MISSING'))).toMatchObject({
      message: `${copy.errMarketReviewOpenItems}.`,
    });
    expect(invalid('closeAt', 'must be in the future')).toEqual({
      kind: 'alert',
      message: copy.errMarketReviewCloseAtPassed,
      refresh: true,
    });
    expect(invalid('status', 'market is draft')).toEqual({
      kind: 'alert',
      message: copy.errMarketStatus,
      refresh: true,
    });
    // #404 (ADR-0226 I-9): a seed batch's market in review, and its request's stale pin.
    expect(invalid('status', SEED_OPENING_BATCH_REVIEW)).toEqual({
      kind: 'alert',
      message: copy.errMarketSeedBatchReview,
      refresh: true,
    });
    expect(invalid('requestId', SEED_OPENING_BATCH_REVIEW)).toEqual({
      kind: 'alert',
      message: copy.errMarketSeedBatchStale,
      refresh: true,
    });
    expect(invalid('requestId', 'unknown')).toEqual({
      kind: 'alert',
      message: copy.errMarketInvalid,
      refresh: false,
    });
    expect(invalid('version', SEMANTIC_REVIEW_PENDING)).toEqual({
      kind: 'alert',
      message: copy.adminSemanticWaitForApproval,
      refresh: true,
    });
    // #399: the content changed since the screen read it — read again, approve the new version.
    expect(invalid('version', 'not the latest version')).toEqual({
      kind: 'alert',
      message: copy.errMarketReviewVersionNotLatest,
      refresh: true,
    });
    expect(copy.errMarketReviewVersionNotLatest).toContain('최신 버전이 아니');
    // It names no cause the server does not know (another admin, or this one in another tab).
    expect(copy.errMarketReviewVersionNotLatest).not.toContain('다른 관리자');
    // A `version` the body lacked (a body this screen never sends): read again, no 'not latest'.
    expect(invalid('version', 'Invalid input: expected number, received undefined')).toEqual({
      kind: 'alert',
      message: copy.errMarketInvalid,
      refresh: true,
    });
    // #404 (ADR-0226 I-6): the stored scheduled open moved since the dialog read it — read again,
    // and the dialog holds its confirm saying the same.
    expect(invalid('expectedScheduledOpenAt', SCHEDULED_OPEN_MOVED)).toEqual({
      kind: 'alert',
      message: copy.adminMarketReviewOpenMoved,
      refresh: true,
    });
    expect(invalid('expectedScheduledOpenAt', 'Invalid ISO datetime')).toEqual({
      kind: 'alert',
      message: copy.errMarketInvalid,
      refresh: true,
    });
    // #406: the '결과 선공개 의심' hold set or released by another admin, or released and set again
    // after the release dialog read it — read again.
    expect(invalid('knownResultHold', KNOWN_RESULT_HOLD_ACTIVE)).toEqual({
      kind: 'alert',
      message: copy.errKnownResultHoldActive,
      refresh: true,
    });
    expect(invalid('knownResultHold', KNOWN_RESULT_HOLD_NOT_ACTIVE)).toMatchObject({
      message: copy.errKnownResultHoldNotActive,
      refresh: true,
    });
    expect(invalid('holdId', KNOWN_RESULT_HOLD_CHANGED)).toEqual({
      kind: 'alert',
      message: copy.errKnownResultHoldChanged,
      refresh: true,
    });
    expect(invalid('holdId', 'Invalid string')).toMatchObject({ message: copy.errMarketInvalid });
    expect(reviewFailure(refused(404, 'NOT_FOUND'))).toMatchObject({
      message: copy.adminMarketNotFound,
      refresh: true,
    });
    // #402: the 자동 검증's errors at the approval, by name in the checks' order; the detail is
    // read again so the panel's line says them too.
    expect(
      reviewFailure(
        refused(422, 'MARKET_VALIDATION_FAILED', [
          { path: ['knownResultByDate'], message: 'scheduledAnnouncementAt' },
          { path: ['sourceUrl'], message: 'fallbackSources' },
        ]),
      ),
    ).toEqual({
      kind: 'alert',
      message: `${copy.errMarketReviewValidation}: ${copy.validationCheckSourceUrl} · ${copy.validationCheckKnownResultByDate}`,
      refresh: true,
    });
    expect(reviewFailure(refused(422, 'MARKET_VALIDATION_FAILED'))).toMatchObject({
      message: `${copy.errMarketReviewValidation}.`,
    });
  });

  it('puts a field’s refusal under that field', () => {
    expect(invalid('reason')).toEqual({
      kind: 'field',
      field: 'reason',
      message: copy.errMarketReviewReason,
      refresh: false,
    });
    expect(invalid('rejectReason')).toMatchObject({ field: 'rejectReason' });
    for (const key of ['resultUnconfirmed', 'resultUnconfirmedReason']) {
      expect(invalid(key)).toMatchObject({
        kind: 'field',
        field: 'resultUnconfirmedReason',
        message: copy.errSemanticResult,
        refresh: true,
      });
    }
    // #402: a warning the screen had not read — the detail is read again and the field appears.
    expect(invalid('warningReason', 'required while the version has warnings')).toEqual({
      kind: 'field',
      field: 'warningReason',
      message: copy.errMarketReviewWarningReason,
      refresh: true,
    });
    expect(invalid('checklist', 'every item must be confirmed')).toEqual({
      kind: 'field',
      field: 'checklist',
      message: copy.errMarketReviewChecklist,
      refresh: false,
    });
    // 'unchanged': the time on screen is out of date, so the detail is read again.
    expect(invalid('scheduledOpenAt', 'unchanged')).toEqual({
      kind: 'field',
      field: 'scheduledOpenAt',
      message: copy.errMarketReviewRescheduleUnchanged,
      refresh: true,
    });
    expect(invalid('scheduledOpenAt', TIME_RULE_MESSAGES.openBeforeClose.scheduledOpenAt)).toEqual({
      kind: 'field',
      field: 'scheduledOpenAt',
      message: copy.errMarketTimeOpenBeforeClose,
      refresh: false,
    });
    // #402: the 사건 기한 or the announcement at or before the open, or passed — read again.
    expect(invalid('scheduledOpenAt', OPEN_AFTER_KNOWN_RESULT)).toEqual({
      kind: 'field',
      field: 'scheduledOpenAt',
      message: copy.errMarketReviewRescheduleKnownResult,
      refresh: true,
    });
    expect(invalid('scheduledOpenAt', 'Invalid input')).toMatchObject({
      message: copy.errMarketReviewRescheduleTime,
    });
    // #404 (M15-D11): the approval's 공개 방식 and its 예약 time.
    expect(invalid('openTiming', OPEN_TIMING_REQUIRED)).toEqual({
      kind: 'field',
      field: 'openTiming',
      message: copy.errMarketReviewOpenTiming,
      refresh: true,
    });
    expect(invalid('scheduledOpenAt', SCHEDULED_OPEN_NOT_AHEAD)).toEqual({
      kind: 'field',
      field: 'scheduledOpenAt',
      message: copy.errMarketReviewOpenNotAhead,
      refresh: false,
    });
    expect(invalid('somethingElse')).toEqual({
      kind: 'alert',
      message: copy.errMarketInvalid,
      refresh: false,
    });
  });

  it('closes on another account’s cookie, and says a revoked role or an unreachable API', () => {
    expect(
      reviewFailure(
        refused(403, 'FORBIDDEN', [{ path: ['expectedAccountId'], message: 'another account' }]),
      ),
    ).toEqual({ kind: 'toast', message: copy.sessionChanged });
    expect(reviewFailure(refused(403, 'FORBIDDEN'))).toMatchObject({ message: copy.adminOnly });
    expect(reviewFailure(refused(401, 'UNAUTHENTICATED'))).toMatchObject({
      message: copy.errUnauthenticated,
    });
    expect(reviewFailure(new TypeError('fetch failed'))).toMatchObject({
      message: copy.errNetwork,
    });
  });
});

describe('the 자동 검증 line (#402, ADR-0224)', () => {
  const run = (failing: readonly string[]): MarketValidationRun => {
    const checks = MARKET_VALIDATION_CHECKS.map((check) => ({
      check,
      severity: validationSeverity(check),
      passed: !failing.includes(check),
      details: failing.includes(check) ? ['x'] : [],
    }));
    const failed = checks.filter((check) => !check.passed);
    return {
      version: 2,
      ranAt: '2026-11-01T00:00:00.000Z',
      result: failed.some((check) => check.severity === 'error')
        ? 'errors'
        : failed.length > 0
          ? 'warnings'
          : 'passed',
      checks,
    };
  };

  it('says a pass, or the result and its failed checks; warnings never under the error label', () => {
    expect(validationLine(null)).toBeNull();
    expect(validationLine(run([]))).toBe('자동 검증: 통과');
    expect(validationLine(run(['exceptionCases', 'titleComparison']))).toBe(
      `자동 검증: 경고(사유를 남기면 승인할 수 있음) — ${copy.validationCheckTitleComparison} · ${copy.validationCheckExceptionCases}`,
    );
    expect(validationLine(run(['sourceUrl', 'timeOrder']))).toBe(
      `자동 검증: 오류(승인할 수 없음) — ${copy.validationCheckTimeOrder} · ${copy.validationCheckSourceUrl}`,
    );
    // A run with both: the errors under '오류', then the warnings under their own '경고'.
    expect(validationLine(run(['titleComparison', 'knownResultByDate', 'exceptionCases']))).toBe(
      `자동 검증: 오류(승인할 수 없음) — ${copy.validationCheckKnownResultByDate} / 경고 — ${copy.validationCheckTitleComparison} · ${copy.validationCheckExceptionCases}`,
    );
  });

  // The run's instant is 2026-11-01 00:00Z: dates after it have not passed.
  const ahead = { eventDeadline: '2026-11-10T00:00:00.000Z', scheduledAnnouncementAt: null };
  const passed = { eventDeadline: '2026-10-31T00:00:00.000Z', scheduledAnnouncementAt: null };

  it('acknowledges only the displayed variable findings with a reason (#437)', () => {
    const first = run([
      'evidenceTimeMissing',
      'similarMarkets',
      'sourceUnreachable',
      'scheduleConflict',
    ]);
    const id = '7ba1b7bd-451a-444d-bc64-719a2054ff5a';
    for (const check of first.checks) {
      if (check.check === 'evidenceTimeMissing') check.details = ['1', '1', '-1'];
      if (check.check === 'similarMarkets') check.details = [id, '../private', id.toUpperCase()];
      if (check.check === 'sourceUnreachable')
        check.details = ['backgroundLinks.0', 'fallbackSources.3'];
      if (check.check === 'scheduleConflict') check.details = ['judgementBeforeAnnouncement'];
    }
    const warnings = approvalWarnings(first, ahead);
    expect(warnings?.line).toBe(validationLine(first));
    expect(approvalOverride('확인', warnings)).toEqual({
      warningReason: '확인',
      acknowledgedFindings: [
        { check: 'sourceUnreachable', details: ['backgroundLinks.0'] },
        { check: 'evidenceTimeMissing', details: ['1'] },
        { check: 'similarMarkets', details: [id] },
      ],
    });
    expect(approvalOverride(undefined, warnings)).toEqual({});
    expect(approvalOverride('확인', null)).toEqual({});
    expect(approvalWarnings(run([]), ahead)).toBeNull();
    expect(approvalOverride('확인', approvalWarnings(run(['titleComparison']), ahead))).toEqual({
      warningReason: '확인',
    });
  });

  it('holds a pending refusal through a failed refetch with a cached terminal receipt (#440)', () => {
    for (const status of ['unavailable', 'reviewed'] as const) {
      expect(semanticApprovalBlocked(status, null, 3)).toBe(false);
      expect(semanticApprovalBlocked(status, 3, 3)).toBe(true);
      expect(semanticApprovalBlocked(status, 3, undefined)).toBe(true);
      expect(semanticApprovalBlocked(status, 3, 4)).toBe(false);
    }
    expect(semanticApprovalBlocked('pending', null, 3)).toBe(true);
    expect(semanticApprovalBlocked('pending', 3, 4)).toBe(true);
    expect(semanticApprovalBlocked(undefined, 3, 4)).toBe(true);
    expect(semanticApprovalBlocked(undefined, null, 3)).toBe(false);
  });

  it('binds semantic acknowledgements to the displayed run including in a fresh refusal (#440)', () => {
    const id = 'f295ef9e-a0cc-4cc2-af27-ad142118109f';
    const checks = run(SEMANTIC_WARNINGS);
    for (const item of checks.checks) if (!item.passed) item.details = [id];
    const warnings = approvalWarnings(checks, ahead);
    expect(warnings?.line).toContain(copy.adminMarketResultWarnings);
    const prior = approvalWarningRefusal(
      refused(400, 'VALIDATION_ERROR', [
        { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
        { path: ['validation', 'sourceUnreachable'], message: 'primarySource' },
      ]),
    );
    const completed = withCompletedReview(prior, checks, ahead);
    expect(completed?.acknowledgedFindings).toEqual([
      { check: 'sourceUnreachable', details: ['primarySource'] },
      ...SEMANTIC_WARNINGS.map((check) => ({ check, details: [id] })),
    ]);
    expect(withCompletedReview(completed, checks, ahead)).toBe(completed);
    expect(withCompletedReview(completed, run([]), ahead)).toBe(completed);
    expect(withCompletedReview(null, checks, ahead)).toEqual(warnings);
    for (const field of ['resultUnconfirmed', 'resultUnconfirmedReason']) {
      const required = approvalWarningRefusal(
        refused(400, 'VALIDATION_ERROR', [
          { path: [field], message: 'required' },
          { path: ['validation', 'claudeResultKnown'], message: id },
        ]),
      );
      expect(required?.acknowledgedFindings).toEqual([
        { check: 'claudeResultKnown', details: [id] },
      ]);
    }
    expect(warnings?.rows.map((row) => row.details)).toEqual(
      SEMANTIC_WARNINGS.map(() => `${copy.validationClaudeRun} ${id}`),
    );
    expect(approvalOverride('검토', warnings)).toEqual({
      warningReason: '검토',
      acknowledgedFindings: SEMANTIC_WARNINGS.map((check) => ({ check, details: [id] })),
    });
    const latest = 'ee8e3cef-b671-4870-8394-85d9ba83cbdd';
    const fresh = approvalWarningRefusal(
      refused(400, 'VALIDATION_ERROR', [
        { path: ['warningReason'], message: WARNING_REASON_REQUIRED },
        { path: ['validation', 'claudeTitleMismatch'], message: 'untrusted text' },
        { path: ['validation', 'claudeAllegationAsFact'], message: `${latest}, ${id}` },
        { path: ['validation', 'claudeResultKnown'], message: latest },
      ]),
      checks,
    );
    expect(fresh?.acknowledgedFindings).toEqual([
      { check: 'claudeResultKnown', details: [latest] },
    ]);
    expect(fresh?.rows.map((row) => row.details)).toEqual([
      '',
      '',
      `${copy.validationClaudeRun} ${latest}`,
    ]);
    expect(resultConfirmation(fresh, false, '발표 전입니다.')).toBeNull();
    expect(resultConfirmation(fresh, true, '  ')).toBeNull();
    expect(resultConfirmation(fresh, true, 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1))).toBeNull();
    expect(resultConfirmation(fresh, true, ' 발표 전입니다. ')).toEqual({
      resultUnconfirmed: true,
      resultUnconfirmedReason: '발표 전입니다.',
    });
    expect(
      resultConfirmation(approvalWarnings(run(['claudeTitleMismatch']), ahead), true, '남은 입력'),
    ).toEqual({});
    expect(resultConfirmation(null, true, '남은 입력')).toEqual({});
  });

  it('keeps text and source findings visible while each late semantic finding names its own run', () => {
    const first = 'f295ef9e-a0cc-4cc2-af27-ad142118109f';
    const second = 'ee8e3cef-b671-4870-8394-85d9ba83cbdd';
    const before = run([
      'titleComparison',
      'exceptionCases',
      'backgroundSentences',
      'sourceUnreachable',
    ]);
    before.checks.find((item) => item.check === 'sourceUnreachable')!.details = ['primarySource'];
    const held = approvalWarnings(before, ahead)!;
    const initial = run(['claudeTitleMismatch']);
    initial.checks.find((item) => item.check === 'claudeTitleMismatch')!.details = [first];
    const opened = withCompletedReview(held, initial, ahead)!;
    expect(opened.line).toContain(held.line);
    expect(opened.line).toContain(copy.adminSemanticNewWarnings);
    expect(opened.line).toContain(copy.validationCheckTitleComparison);
    expect(opened.line).toContain(copy.validationCheckExceptionCases);
    expect(opened.line).toContain(copy.validationCheckBackgroundSentences);
    const combined = run(['claudeTitleMismatch', 'claudeResultKnown']);
    combined.checks.find((item) => item.check === 'claudeTitleMismatch')!.details = [second];
    combined.checks.find((item) => item.check === 'claudeResultKnown')!.details = [first];
    const updated = withCompletedReview(opened, combined, ahead)!;
    expect(updated.line).toBe(opened.line);
    expect(updated.rows.map((row) => row.details)).toEqual([
      copy.openItemPrimarySource,
      `${copy.validationClaudeRun} ${second}`,
      `${copy.validationClaudeRun} ${first}`,
    ]);
    expect(updated.acknowledgedFindings).toEqual([
      { check: 'sourceUnreachable', details: ['primarySource'] },
      { check: 'claudeTitleMismatch', details: [second] },
      { check: 'claudeResultKnown', details: [first] },
    ]);
    expect(withCompletedReview(updated, combined, ahead)).toBe(updated);
    const malformed = run(['claudeTitleMismatch']);
    malformed.checks.find((item) => item.check === 'claudeTitleMismatch')!.details = [
      first.toUpperCase(),
    ];
    expect(approvalWarnings(malformed, ahead)?.acknowledgedFindings).toEqual([]);
  });

  it('replaces the previous findings with the approval refusal even after a clean read (#437)', () => {
    const required = { path: ['warningReason'], message: WARNING_REASON_REQUIRED };
    const failure = refused(400, 'VALIDATION_ERROR', [
      required,
      { path: ['validation', 'similarMarkets'], message: 'private UUID' },
      { path: ['validation', 'sourceUnreachable'], message: 'primarySource, fallbackSources.0' },
      {
        path: ['validation', 'sourceUnreachable'],
        message: 'fallbackSources.0, backgroundLinks.0, unknown',
      },
      { path: ['validation', 'evidenceTimeMissing'], message: '2, 3' },
      { path: ['validation', 'scheduleConflict'], message: 'closeAfterDeadline' },
      { path: ['validation', 'unknown'], message: 'raw detail' },
      { path: ['validation', 'sourceUrl'], message: 'not a warning' },
    ]);
    const fresh = approvalWarningRefusal(failure);
    const mixed = approvalWarningRefusal(
      failure,
      run(['titleComparison', 'exceptionCases', 'backgroundSentences']),
    );
    expect(mixed?.rows.slice(0, 3).map((row) => row.check)).toEqual([
      'titleComparison',
      'exceptionCases',
      'backgroundSentences',
    ]);
    expect(mixed?.rows.slice(3)).toEqual(fresh?.rows);
    expect(mixed?.acknowledgedFindings).toEqual(fresh?.acknowledgedFindings);
    expect(fresh?.line).toBe(copy.adminMarketReviewApprovalWarnings);
    expect(fresh?.rows.map((row) => row.details)).toEqual([
      `${copy.openItemPrimarySource} · ${copy.openItemFallbackSources} 1 · ${copy.openItemBackgroundLinks} 1`,
      `${copy.openItemBackgroundLinks} 3 · ${copy.openItemBackgroundLinks} 4`,
      '',
      copy.validationCloseAfterDeadline,
    ]);
    expect(approveDraft(MARKET_REVIEW_CHECKLIST, '확인', ' ', fresh !== null).ready).toBe(false);
    const draft = approveDraft(MARKET_REVIEW_CHECKLIST, '확인', ' 직접 확인 ', fresh !== null);
    expect(approvalOverride(draft.warningReason, fresh)).toEqual({
      warningReason: '직접 확인',
      acknowledgedFindings: [
        {
          check: 'sourceUnreachable',
          details: ['primarySource', 'fallbackSources.0', 'backgroundLinks.0'],
        },
        { check: 'evidenceTimeMissing', details: ['2', '3'] },
      ],
    });
    expect(approvalWarningRefusal(refused(400, 'VALIDATION_ERROR', [required]))).toEqual({
      line: copy.adminMarketReviewApprovalWarnings,
      rows: [],
      acknowledgedFindings: [],
    });
    expect(
      approvalWarningRefusal(
        refused(400, 'VALIDATION_ERROR', [{ ...required, message: 'unrelated' }]),
      ),
    ).toBeNull();
    expect(
      approvalWarningRefusal(
        refused(400, 'VALIDATION_ERROR', [{ ...required, path: ['version'] }]),
      ),
    ).toBeNull();
  });

  it('turns the approval off on an error, and asks a reason on a warning only', () => {
    expect(validationBlocksApproval(run(['sourceUrl']), ahead)).toBe(true);
    expect(validationBlocksApproval(run(['knownResultByDate']), passed)).toBe(true);
    expect(validationBlocksApproval(run(['titleComparison']), ahead)).toBe(false);
    expect(validationBlocksApproval(run([]), ahead)).toBe(false);
    expect(validationBlocksApproval(null, ahead)).toBe(false);
    expect(validationWarns(run(['titleComparison']))).toBe(true);
    expect(validationWarns(run([]))).toBe(false);
    expect(validationWarns(null)).toBe(false);
  });

  it('leaves the approval on for a known result found against the stored open alone, which the 공개 방식 clears (#404, ADR-0226 I-11)', () => {
    // No date passed at the run: 즉시 or an earlier 예약 opens before them.
    expect(validationOpenClearable(run(['knownResultByDate']), ahead)).toBe(true);
    expect(validationBlocksApproval(run(['knownResultByDate']), ahead)).toBe(false);
    const announced = { eventDeadline: null, scheduledAnnouncementAt: '2026-11-03T00:00:00.000Z' };
    expect(validationOpenClearable(run(['knownResultByDate']), announced)).toBe(true);
    // A date passed already, or any other error beside it: no 공개 방식 clears it.
    expect(validationOpenClearable(run(['knownResultByDate']), passed)).toBe(false);
    expect(validationOpenClearable(run(['knownResultByDate', 'sourceUrl']), ahead)).toBe(false);
    expect(validationBlocksApproval(run(['knownResultByDate', 'sourceUrl']), ahead)).toBe(true);
    expect(validationOpenClearable(run(['titleComparison']), ahead)).toBe(false);
    expect(validationOpenClearable(null, ahead)).toBe(false);
    // Its warnings still ask their reason, and the line says the approval may go on.
    expect(validationWarns(run(['knownResultByDate', 'titleComparison']))).toBe(true);
    expect(validationLine(run(['knownResultByDate']), true)).toBe(
      `자동 검증: ${copy.adminMarketValidationErrorsOpen} — ${copy.validationCheckKnownResultByDate}`,
    );
    expect(validationLine(run(['knownResultByDate']))).toBe(
      `자동 검증: 오류(승인할 수 없음) — ${copy.validationCheckKnownResultByDate}`,
    );
  });

  it('names every check, each in Korean and none twice', () => {
    const names = MARKET_VALIDATION_CHECKS.map((check) => validationLine(run([check])));
    expect(new Set(names).size).toBe(MARKET_VALIDATION_CHECKS.length);
    for (const name of names) expect(name).toMatch(/[가-힣]/);
  });
});

describe('the 자동 검증 card’s rows (#403, ADR-0225)', () => {
  /** A failed check of `code` naming `details`. */
  const failed = (code: MarketValidationCheckCode, details: string[]) => ({
    check: code,
    severity: validationSeverity(code),
    passed: false,
    details,
  });
  const text = (code: MarketValidationCheckCode, details: string[], gap: number | null = 60) =>
    validationDetailsText(failed(code, details), gap);

  it('lists every check in order, the errors then the warnings, with its mark and its name', () => {
    const run: MarketValidationRun = {
      version: 3,
      ranAt: '2026-11-01T00:00:00.000Z',
      result: 'errors',
      // Out of order on purpose: the card keeps MARKET_VALIDATION_CHECKS's.
      checks: [...MARKET_VALIDATION_CHECKS]
        .reverse()
        .map((code) =>
          code === 'sourceUrl'
            ? failed(code, ['primarySource'])
            : code === 'exceptionCases'
              ? failed(code, ['postpone'])
              : { check: code, severity: validationSeverity(code), passed: true, details: [] },
        ),
    };
    const rows = validationCheckRows(run, 60);
    expect(rows.map((row) => row.check)).toEqual([...MARKET_VALIDATION_CHECKS]);
    expect(rows.map((row) => row.label)).toEqual(
      MARKET_VALIDATION_CHECKS.map((code) => VALIDATION_CHECK_LABEL[code]),
    );
    expect(rows.map((row) => row.severity)).toEqual([
      'error',
      'error',
      'error',
      'error',
      'error',
      ...MARKET_VALIDATION_WARNING_CHECKS.map(() => 'warning'),
    ]);
    expect(rows.filter((row) => !row.passed).map((row) => [row.check, row.details])).toEqual([
      ['sourceUrl', copy.openItemPrimarySource],
      ['exceptionCases', copy.validationExceptionPostpone],
    ]);
    expect(rows.filter((row) => row.passed).every((row) => row.details === '')).toBe(true);
  });

  it('leaves out a check the run does not hold', () => {
    const run: MarketValidationRun = {
      version: 1,
      ranAt: '2026-11-01T00:00:00.000Z',
      result: 'passed',
      checks: [{ check: 'timeOrder', severity: 'error', passed: true, details: [] }],
    };
    expect(validationCheckRows(run, null).map((row) => row.check)).toEqual(['timeOrder']);
  });

  it('says what each failed check found in the open-items notice’s words', () => {
    expect(text('requiredItems', ['yesCondition', 'tags'])).toBe(
      `${copy.openItemYesCondition} · ${copy.openItemTags}`,
    );
    expect(text('timeOrder', ['openBeforeClose', 'closeByJudgement'])).toBe(
      `${copy.openItemRuleOpenBeforeClose} / ${copy.openItemRuleCloseByJudgement}`,
    );
    expect(text('leadClose', ['leadClose'], 90)).toBe(
      `${copy.openItemRuleLeadCloseBefore} 90${copy.openItemRuleLeadCloseTail}`,
    );
    expect(text('leadClose', [LEAD_CLOSE_GAP_UNDECIDED], 90)).toBe(
      copy.openItemRuleLeadCloseUndecided,
    );
    // No gap to name: the undecided line, as the notice says it.
    expect(text('leadClose', ['leadClose'], null)).toBe(copy.openItemRuleLeadCloseUndecided);
    expect(text('sourceUrl', ['primarySource', 'fallbackSources'])).toBe(
      `${copy.openItemPrimarySource} · ${copy.openItemFallbackSources}`,
    );
    expect(text('knownResultByDate', ['eventDeadline', 'scheduledAnnouncementAt'])).toBe(
      `${copy.openItemEventDeadline} · ${copy.openItemScheduledAnnouncementAt}`,
    );
    expect(
      text('titleComparison', ['title:atLeast', 'yesCondition:over', 'yesCondition:atMost']),
    ).toBe(
      `${copy.openItemTitle}: ${copy.validationComparisonAtLeast} / ${copy.openItemYesCondition}: ` +
        `${copy.validationComparisonOver}·${copy.validationComparisonAtMost}`,
    );
    expect(text('exceptionCases', ['cancel', 'unpublished'])).toBe(
      `${copy.validationExceptionCancel} · ${copy.validationExceptionUnpublished}`,
    );
    expect(text('backgroundSentences', ['5'])).toBe(`${copy.validationSentenceCount} 5`);
  });

  it('numbers source paths and background links from one and ignores unknown details (#437)', () => {
    expect(
      text('sourceUnreachable', [
        'primarySource',
        'fallbackSources.0',
        'fallbackSources.2',
        'fallbackSources.3',
        'fallbackSources.-1',
        'backgroundLinks.0',
        'backgroundLinks.4',
        'backgroundLinks.5',
        'other',
      ]),
    ).toBe(
      `${copy.openItemPrimarySource} · ${copy.openItemFallbackSources} 1 · ${copy.openItemFallbackSources} 3 · ` +
        `${copy.openItemBackgroundLinks} 1 · ${copy.openItemBackgroundLinks} 5`,
    );
    expect(text('evidenceTimeMissing', ['0', '2', '4', '5', '01', 'constructor'])).toBe(
      `${copy.openItemBackgroundLinks} 1 · ${copy.openItemBackgroundLinks} 3 · ${copy.openItemBackgroundLinks} 5`,
    );
    expect(text('scheduleConflict', ['closeAfterDeadline', 'other'])).toBe(
      copy.validationCloseAfterDeadline,
    );
    expect(text('scheduleConflict', ['judgementBeforeAnnouncement'])).toBe(
      copy.validationJudgementBeforeAnnouncement,
    );
    expect(text('similarMarkets', ['bad-id'])).toBe('');
  });

  it('names every detail the checks can hold, and leaves out one it does not know', () => {
    for (const item of OPEN_ITEMS) {
      expect(text('requiredItems', [item]), item).toBe(OPEN_ITEM_LABEL[item]);
    }
    for (const rule of TIME_ORDER_RULES) expect(text('timeOrder', [rule]), rule).not.toBe('');
    for (const date of KNOWN_RESULT_DATES) {
      expect(text('knownResultByDate', [date]), date).not.toBe('');
    }
    for (const kind of COMPARISON_KINDS) {
      expect(text('titleComparison', [`title:${kind}`]), kind).toMatch(/[가-힣]/);
    }
    for (const exception of EXCEPTION_CASES) {
      expect(text('exceptionCases', [exception]), exception).toMatch(/[가-힣]/);
    }
    // Unknown entries, an inherited key among them, are left out rather than shown raw.
    expect(text('requiredItems', ['constructor', 'nothing', 'tags'])).toBe(copy.openItemTags);
    expect(text('titleComparison', ['title:most', 'subtitle:over'])).toBe('');
    expect(text('backgroundSentences', ['many'])).toBe('');
    expect(text('leadClose', [])).toBe('');
    // A passed check says nothing, whatever it holds.
    expect(
      validationDetailsText(
        { check: 'requiredItems', severity: 'error', passed: true, details: ['tags'] },
        60,
      ),
    ).toBe('');
  });

  it('opens the 질문 검토 화면 in the 질문 검토 area (ADR-0216 결정 3)', () => {
    expect(marketReviewScreenPath('m1')).toBe('/admin/markets/reviews/m1');
  });
});
