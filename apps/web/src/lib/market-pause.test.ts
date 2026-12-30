import {
  APPROVAL_REASON_MAX_LENGTH,
  MARKET_PAUSE_END_KINDS,
  MARKET_PAUSE_PATHS,
  MARKET_PAUSE_REASONS,
  MARKET_PAUSE_REFUSALS,
  MARKET_PAUSE_REVIEW_RESULTS,
  MARKET_STATUSES,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import {
  type AdminMarket,
  type AdminMarketPause,
  ApiError,
  type MarketSupplementLogEntry,
} from './api';
import { formatKst, isoToKstLocal } from './datetime';
import {
  PAUSE_END_KIND_LABEL,
  PAUSE_PATH_HINT,
  PAUSE_PATH_LABEL,
  PAUSE_REASON_HINT,
  PAUSE_REVIEW_RESULT_HINT,
  currentPause,
  pauseActorName,
  pauseDecisionDraft,
  pauseDecisionSuccess,
  pauseDecisionUnavailable,
  pauseDraft,
  pauseEndLabel,
  pauseFailure,
  pauseNoticeChanged,
  pauseNoticeDraft,
  pauseNoticeTarget,
  pauseOffer,
  pauseRows,
  pauseUnavailable,
  publishedAtWait,
  showsPausePanel,
} from './market-pause';

const apiError = (status: number, code: string, details?: unknown) =>
  new ApiError(status, {
    code,
    message: 'x',
    ...(details === undefined ? {} : { details }),
  } as never);
const refused = (path: string, message: string) =>
  apiError(400, 'VALIDATION_ERROR', [{ path: [path], message }]);

const PAUSER = { id: 'pauser', nickname: '멈춘이' };
const REQUESTER = { id: 'requester', nickname: '요청한이' };
const DECIDER = { id: 'decider', nickname: '정한이' };
const PAUSE_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const OLD_PAUSE_ID = 'a1b2c3d4-0000-4000-8000-000000000002';
const PAUSED_AT = '2026-11-05T03:00:00.000Z';
/** Before the close (11-29 15:00 UTC) and after it. */
const BEFORE_CLOSE = Date.parse('2026-11-10T00:00:00.000Z');
const AFTER_CLOSE = Date.parse('2026-11-29T15:00:00.000Z');

/** The pause lasting now: 실질 기준 변경, no end yet. */
const lasting: AdminMarketPause = {
  id: PAUSE_ID,
  reason: 'basis_change',
  note: '발표 일정이 앞당겨졌습니다.',
  resultPublishedAt: null,
  pausedAt: PAUSED_AT,
  pausedBy: PAUSER,
  notices: [],
  reviewResult: null,
  endKind: null,
  endedAt: null,
  endedBy: null,
  endReason: null,
};

/** An earlier pause for a ledger failure, resumed by an admin. */
const resumed: AdminMarketPause = {
  id: OLD_PAUSE_ID,
  reason: 'ledger_failure',
  note: '원장 점검이 어긋났습니다.',
  resultPublishedAt: null,
  pausedAt: '2026-11-03T01:00:00.000Z',
  pausedBy: PAUSER,
  notices: [],
  reviewResult: null,
  endKind: 'resumed',
  endedAt: '2026-11-04T00:00:00.000Z',
  endedBy: DECIDER,
  endReason: '점검을 다시 통과했습니다.',
};

const open = {
  status: 'open',
  closeAt: '2026-11-29T15:00:00.000Z',
  pause: { history: [] },
  supplement: { pending: null, log: [] },
} satisfies Pick<AdminMarket, 'status' | 'closeAt' | 'pause' | 'supplement'>;

type Market = Pick<AdminMarket, 'status' | 'closeAt' | 'pause' | 'supplement'>;

const paused: Market = {
  ...open,
  status: 'paused',
  pause: { history: [lasting, resumed] },
};

describe('the names', () => {
  it('names every reason hint, review result hint, path, path hint and end', () => {
    expect(Object.keys(PAUSE_REASON_HINT)).toEqual([...MARKET_PAUSE_REASONS]);
    expect(Object.keys(PAUSE_REVIEW_RESULT_HINT)).toEqual([...MARKET_PAUSE_REVIEW_RESULTS]);
    expect(Object.keys(PAUSE_PATH_LABEL)).toEqual([...MARKET_PAUSE_PATHS]);
    expect(Object.keys(PAUSE_END_KIND_LABEL)).toEqual([...MARKET_PAUSE_END_KINDS]);
    expect(Object.keys(PAUSE_PATH_HINT)).toEqual([...MARKET_PAUSE_PATHS]);
    expect(PAUSE_PATH_LABEL).toEqual({ resume: '재개', early_close: '조기 마감' });
    expect(PAUSE_END_KIND_LABEL).toEqual({
      resumed: '재개',
      early_closed: '조기 마감',
      closed_at_close: '예정 마감',
    });
    expect(pauseEndLabel(lasting)).toBe(copy.pauseOngoing);
    expect(pauseEndLabel(resumed)).toBe('재개');
  });

  it('says a schedule moved earlier belongs to 실질 기준 변경 (Q2), and 판정 불가 is early close only', () => {
    expect(PAUSE_REASON_HINT.basis_change).toContain('사건 일정이 앞당겨져');
    // An early result's pause closes early alone (ADR-0223): said before it is picked too.
    expect(PAUSE_REASON_HINT.early_result).toContain('재개하지 않고 조기 마감합니다');
    expect(copy.pauseEarlyResultEarlyCloseOnly).toContain(copy.rulesEarlyResult);
    expect(copy.pauseEarlyResultEarlyCloseOnly).toContain('조기 마감만');
    // The recovery of a held, paused market keeps its pause's reason: the audit screen's and the
    // pause panel's guides say an early result's is the early close alone too (ADR-0223).
    for (const text of [copy.reconciliationPausePath, copy.reconciliationPauseGuide]) {
      expect(text).toContain('재개 또는 조기 마감(사건 선공개로 멈춘 시장은 조기 마감만)');
    }
    expect(PAUSE_REVIEW_RESULT_HINT.not_judgeable).toContain('조기 마감만');
    expect(PAUSE_REVIEW_RESULT_HINT.not_judgeable).toContain('무효 규칙');
    // A market no person traded is cancelled at the early close instead, with no judgement (#20).
    expect(PAUSE_REVIEW_RESULT_HINT.not_judgeable).toContain('판정 없이 취소됩니다');
    // VOID is the judgement's, after the close, and pays nothing back (#173 item 4, N03 §6).
    for (const text of Object.values(copy).filter((value) => value.includes('무효'))) {
      expect(text).not.toMatch(/환불|원금/);
    }
  });

  it('says a decision takes effect at once, and an early close cancels a market no person traded (#20)', () => {
    expect(copy.adminMarketPauseDecideBody).toContain('바로 처리합니다');
    expect(PAUSE_PATH_HINT.resume).toContain('거래가 바로 다시 열리고');
    // endMarketPause and the close job both go PAUSED → CANCELLED with no human fill, whatever
    // the review result: neither place may promise only a close and a judgement.
    expect(PAUSE_PATH_HINT.early_close).toContain(
      '사용자가 낀 체결이 한 건도 없던 시장은 마감 대신 취소되어',
    );
    expect(copy.adminMarketPauseDecideUnavailableClosed).toContain(
      '사용자가 낀 체결이 없던 시장은 취소됩니다',
    );
  });

  it('names no second person: one admin pauses, resumes and closes early', () => {
    const texts = Object.entries(copy).filter(([key]) =>
      /^(adminMarketPause|errMarketPause|pausePath)/.test(key),
    );
    expect(texts.length).toBeGreaterThan(0);
    for (const [key, text] of texts) {
      expect(text, key).not.toMatch(/다른 관리자|승인|요청|철회/);
    }
  });
});

describe('what the panel offers', () => {
  it('draws on an open or paused market, and on any with a pause', () => {
    for (const status of MARKET_STATUSES) {
      expect(showsPausePanel({ status, pause: open.pause }), status).toBe(
        status === 'open' || status === 'paused',
      );
    }
    expect(showsPausePanel({ status: 'closed', pause: paused.pause })).toBe(true);
  });

  it('reads the current pause as the newest while it has no end', () => {
    expect(currentPause(paused)).toEqual(lasting);
    expect(currentPause({ pause: { history: [resumed] } })).toBeNull();
    expect(currentPause(open)).toBeNull();
  });

  it('offers 거래 일시 중단 on an open market before its close, judged at the row’s read', () => {
    expect(pauseUnavailable(open, BEFORE_CLOSE)).toBeNull();
    expect(pauseUnavailable(open, AFTER_CLOSE)).toBe('closed');
    expect(pauseUnavailable({ ...open, closeAt: 'nope' }, BEFORE_CLOSE)).toBe('closed');
    for (const status of MARKET_STATUSES.filter((value) => value !== 'open')) {
      expect(pauseUnavailable({ ...open, status }, BEFORE_CLOSE), status).toBe('status');
    }
  });

  it('offers 재개·조기 마감 on a paused market before its close', () => {
    expect(pauseDecisionUnavailable(paused, BEFORE_CLOSE)).toBeNull();
    expect(pauseDecisionUnavailable(paused, AFTER_CLOSE)).toBe('closed');
    expect(pauseDecisionUnavailable(open, BEFORE_CLOSE)).toBe('status');
    // A paused row with no pause lasting (only a factory makes one): nothing to decide.
    expect(pauseDecisionUnavailable({ ...paused, pause: { history: [] } }, BEFORE_CLOSE)).toBe(
      'status',
    );
  });

  it('names an account gone since and the worker', () => {
    expect(pauseActorName(PAUSER)).toBe('멈춘이');
    expect(pauseActorName({ nickname: null })).toBe(copy.postAuthorFormer);
    expect(pauseActorName(null)).toBe(copy.eventSystem);
  });
});

describe('pauseOffer (#172 item 15: the 의미 변경 반려 leads to the pause)', () => {
  const rejected: MarketSupplementLogEntry = {
    requestId: 's1',
    requestedBy: REQUESTER,
    requestedAt: '2026-11-06T00:00:00.000Z',
    baseVersion: 1,
    items: ['yesCondition'],
    changes: { yesCondition: '새 조건' },
    reason: '조건을 고칩니다.',
    settlementImpact: '없음',
    status: 'rejected',
    decidedBy: DECIDER,
    decidedAt: '2026-11-06T01:00:00.000Z',
    decisionReason: '조건의 뜻이 바뀝니다.',
    rejectReason: 'meaning_change',
    retractedAt: null,
    version: null,
  };
  const afterReject: Market = { ...open, supplement: { pending: null, log: [rejected] } };

  it('suggests 실질 기준 변경 with the 반려’s 설명 on an open market not paused since', () => {
    expect(pauseOffer(afterReject, BEFORE_CLOSE)).toEqual({
      reason: 'basis_change',
      note: '조건의 뜻이 바뀝니다.',
    });
    // A pause before the 반려 (resumed since) does not answer it.
    expect(
      pauseOffer({ ...afterReject, pause: { history: [resumed] } }, BEFORE_CLOSE),
    ).not.toBeNull();
  });

  it('suggests nothing once paused after it, for another reason, behind a newer request, or past the close', () => {
    const pausedSince = {
      ...resumed,
      pausedAt: '2026-11-06T02:00:00.000Z',
      endedAt: '2026-11-06T03:00:00.000Z',
    };
    expect(
      pauseOffer({ ...afterReject, pause: { history: [pausedSince] } }, BEFORE_CLOSE),
    ).toBeNull();
    // A 반려 while paused (resumed since): whoever resumed it decided after it.
    const resumedSince = { ...resumed, endedAt: '2026-11-06T02:00:00.000Z' };
    expect(
      pauseOffer({ ...afterReject, pause: { history: [resumedSince] } }, BEFORE_CLOSE),
    ).toBeNull();
    expect(
      pauseOffer(
        { ...open, supplement: { pending: null, log: [{ ...rejected, rejectReason: 'other' }] } },
        BEFORE_CLOSE,
      ),
    ).toBeNull();
    expect(
      pauseOffer(
        {
          ...open,
          supplement: { pending: null, log: [{ ...rejected, status: 'pending' }, rejected] },
        },
        BEFORE_CLOSE,
      ),
    ).toBeNull();
    expect(pauseOffer(afterReject, AFTER_CLOSE)).toBeNull();
    expect(pauseOffer({ ...afterReject, status: 'paused' }, BEFORE_CLOSE)).toBeNull();
    expect(pauseOffer(open, BEFORE_CLOSE)).toBeNull();
  });
});

describe('the 일시 중단 기록’s rows', () => {
  it('says a pause: reason, note, who and when, then how it ended, who ended it and why', () => {
    const time = (iso: string) => formatKst(iso);
    expect(pauseRows(resumed, time)).toEqual([
      { label: '중단 사유', value: '담보·원장 장애' },
      { label: '설명', value: resumed.note },
      { label: '중단한 관리자', value: '멈춘이' },
      { label: '중단 시각', value: formatKst(resumed.pausedAt) },
      { label: '끝난 시각', value: formatKst('2026-11-04T00:00:00.000Z') },
      { label: '끝낸 관리자', value: '정한이' },
      { label: '끝낸 사유', value: '점검을 다시 통과했습니다.' },
    ]);
    // Lasting: no end. Closed by the worker at its close: an end nobody made, with no reason.
    expect(pauseRows(lasting, time).map((row) => row.label)).toEqual([
      '중단 사유',
      '설명',
      '중단한 관리자',
      '중단 시각',
    ]);
    const closedAtClose: AdminMarketPause = {
      ...lasting,
      endKind: 'closed_at_close',
      endedAt: '2026-11-29T15:00:00.000Z',
    };
    expect(pauseRows(closedAtClose, time).map((row) => row.label)).toEqual([
      '중단 사유',
      '설명',
      '중단한 관리자',
      '중단 시각',
      '끝난 시각',
    ]);
  });

  it('says an early result’s publication instant and a basis change’s review result', () => {
    const time = (iso: string) => formatKst(iso);
    const early: AdminMarketPause = {
      ...lasting,
      reason: 'early_result',
      resultPublishedAt: '2026-11-05T02:30:00.000Z',
    };
    expect(pauseRows(early, time).slice(0, 3)).toEqual([
      { label: '중단 사유', value: '사건 선공개(조기 결과)' },
      { label: '설명', value: lasting.note },
      { label: '결과 공개 시각', value: formatKst('2026-11-05T02:30:00.000Z') },
    ]);
    const earlyClosed: AdminMarketPause = {
      ...lasting,
      reviewResult: 'not_judgeable',
      endKind: 'early_closed',
      endedAt: '2026-11-06T00:00:00.000Z',
      endedBy: DECIDER,
      endReason: '기존 규칙으로 판정할 수 없습니다.',
    };
    expect(pauseRows(earlyClosed, time)).toContainEqual({ label: '검토 결과', value: '판정 불가' });
  });
});

describe('the initial announcement and later updates (#462)', () => {
  const now = Date.parse('2026-11-05T03:00:00.000Z');
  const next = '2026-11-05T12:01';
  const announcement = {
    revision: 1,
    note: '발표 일정을 확인 중입니다.',
    confirmedAt: '2026-11-05T03:00:00.000Z',
    nextNoticeAt: '2026-11-05T03:01:00.000Z',
  };

  it('requires a confirmed public note and a strictly future KST time even on a prefilled pause', () => {
    const draft = (value: string) => pauseNoticeDraft(announcement.note, true, value, now);
    expect(draft(next).publication).toEqual({
      note: announcement.note,
      nextNoticeAt: announcement.nextNoticeAt,
    });
    expect(draft('').publication).toBeNull();
    expect(draft('not-a-time').error).toBe(copy.errMarketPauseNoticeTime);
    expect(draft('2027-02-30T12:00').error).toBe(copy.errMarketPauseNoticeTime);
    for (const time of ['2026-11-05T12:00', '2026-11-04T12:00']) {
      expect(draft(time)).toMatchObject({
        publication: null,
        error: copy.errMarketPauseNoticeFuture,
      });
    }
    expect(pauseNoticeDraft(announcement.note, true, next, now + 60_000).publication).toBeNull();
    expect(pauseNoticeDraft(announcement.note, false, next, now).publication).toBeNull();
    expect(pauseNoticeDraft(' ', true, next, now).publication).toBeNull();
    for (const blank of ['\u3164', ' \u200b\u2800 ', '\u{1d159}']) {
      expect(pauseNoticeDraft(blank, true, next, now)).toMatchObject({
        publication: null,
        noteError: copy.errMarketPauseNote,
      });
      expect(pauseDraft('basis_change', blank, '', now).ready).toBe(false);
    }
    expect(pauseNoticeDraft('x'.repeat(501), true, next, now).publication).toBeNull();
    expect(pauseNoticeDraft('  첫 공지 ', true, next, now).publication?.note).toBe('첫 공지');
  });

  it('targets only this open pause and its last revision', () => {
    const initial = pauseNoticeTarget(paused);
    expect(initial).toEqual({ pauseId: lasting.id, expectedRevision: 0 });
    expect(pauseNoticeChanged(initial, paused)).toBe(false);
    const updated = {
      ...paused,
      pause: {
        history: [{ ...lasting, notices: [{ ...announcement, revision: 2 }, announcement] }],
      },
    };
    expect(pauseNoticeChanged(initial, updated)).toBe(true);
    expect(pauseNoticeTarget(updated)).toEqual({ pauseId: lasting.id, expectedRevision: 2 });
    expect(pauseNoticeChanged(initial, open)).toBe(true);
    expect(
      pauseNoticeChanged(initial, {
        ...paused,
        pause: { history: [{ ...lasting, id: resumed.id }] },
      }),
    ).toBe(true);
    expect(pauseNoticeChanged(null, paused)).toBe(true);
  });

  it('explains rejected times and stale append targets, refreshing only the latter', () => {
    for (const write of ['pause', 'notice'] as const) {
      expect(
        pauseFailure(
          refused('nextNoticeAt', MARKET_PAUSE_REFUSALS.nextNoticeAt.notAfterNow),
          write,
        ),
      ).toEqual({
        kind: 'field',
        field: 'nextNoticeAt',
        message: copy.errMarketPauseNoticeFuture,
      });
      expect(pauseFailure(refused('nextNoticeAt', 'invalid'), write)).toMatchObject({
        field: 'nextNoticeAt',
        message: copy.errMarketPauseNoticeTime,
      });
    }
    for (const [path, refusal] of [
      ['expectedRevision', MARKET_PAUSE_REFUSALS.expectedRevision.stale],
      ['pause', MARKET_PAUSE_REFUSALS.pause.stale],
      ['status', MARKET_PAUSE_REFUSALS.status.notPaused],
    ] as const) {
      expect(pauseFailure(refused(path, refusal), 'notice')).toEqual({
        kind: 'alert',
        refresh: true,
        message: copy.errMarketPauseNoticeChanged,
      });
    }
  });
});

describe('what each write may send', () => {
  const NOW = Date.parse('2026-11-05T03:00:30.000Z');
  const local = (iso: string) => isoToKstLocal(iso);

  it('pauses with a reason and a note, the note trimmed and 1..500', () => {
    expect(pauseDraft('ledger_failure', '  원장 장애  ', '', NOW)).toEqual({
      ready: true,
      reason: 'ledger_failure',
      note: '원장 장애',
      resultPublishedAt: null,
      publishedAtError: null,
    });
    expect(pauseDraft('', '원장 장애', '', NOW).ready).toBe(false);
    expect(pauseDraft('bot_stop', '원장 장애', '', NOW).reason).toBeNull();
    expect(pauseDraft('ledger_failure', ' ', '', NOW).ready).toBe(false);
    expect(
      pauseDraft('ledger_failure', 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), '', NOW).ready,
    ).toBe(false);
  });

  it('takes the publication instant for an early result alone, in KST, not after now (decision 3)', () => {
    const published = '2026-11-05T02:40:00.000Z';
    expect(pauseDraft('early_result', '보도', local(published), NOW)).toMatchObject({
      ready: true,
      resultPublishedAt: published,
      publishedAtError: null,
    });
    // Required: blank says nothing, the confirm stays off.
    expect(pauseDraft('early_result', '보도', '', NOW)).toMatchObject({
      ready: false,
      resultPublishedAt: null,
      publishedAtError: null,
    });
    // The minute now is in is not after it; the next one is.
    expect(pauseDraft('early_result', '보도', local('2026-11-05T03:00:00.000Z'), NOW).ready).toBe(
      true,
    );
    expect(
      pauseDraft('early_result', '보도', local('2026-11-05T03:01:00.000Z'), NOW),
    ).toMatchObject({
      ready: false,
      resultPublishedAt: null,
      publishedAtError: copy.errMarketPausePublishedAtAfter,
    });
    expect(pauseDraft('early_result', '보도', 'garbage', NOW).publishedAtError).toBe(
      copy.errMarketPausePublishedAtTime,
    );
    expect(pauseDraft('early_result', '보도', '0099-12-31T23:00', NOW).publishedAtError).toBe(
      copy.errMarketPausePublishedAtTime,
    );
    // Any other reason sends none, whatever the field held before the reason changed.
    for (const reason of ['ledger_failure', 'basis_change']) {
      expect(pauseDraft(reason, '보도', local(published), NOW)).toMatchObject({
        ready: true,
        resultPublishedAt: null,
        publishedAtError: null,
      });
    }
  });

  it('asks a 실질 기준 변경 pause’s review result, and 판정 불가 closes early only (Q1, #173 item 4)', () => {
    expect(pauseDecisionDraft('basis_change', 'resume', '', '재개합니다')).toMatchObject({
      ready: false,
      reviewResult: null,
      refusal: { path: 'reviewResult', message: MARKET_PAUSE_REFUSALS.reviewResult.required },
      resumeOff: null,
    });
    expect(pauseDecisionDraft('basis_change', 'resume', 'judgeable', '재개합니다')).toMatchObject({
      ready: true,
      path: 'resume',
      reviewResult: 'judgeable',
      refusal: null,
    });
    expect(
      pauseDecisionDraft('basis_change', 'early_close', 'judgeable', '마감합니다'),
    ).toMatchObject({ ready: true, path: 'early_close' });
    expect(
      pauseDecisionDraft('basis_change', 'resume', 'not_judgeable', '재개합니다'),
    ).toMatchObject({
      ready: false,
      refusal: { path: 'path', message: MARKET_PAUSE_REFUSALS.path.earlyCloseOnly },
      resumeOff: 'not_judgeable',
    });
    expect(
      pauseDecisionDraft('basis_change', 'early_close', 'not_judgeable', '마감합니다'),
    ).toMatchObject({ ready: true, resumeOff: 'not_judgeable' });
    expect(pauseDecisionDraft('basis_change', '', 'judgeable', '')).toMatchObject({
      resumeOff: null,
    });
  });

  it('lets the operator pick either path for a ledger failure, with no review result', () => {
    for (const path of MARKET_PAUSE_PATHS) {
      // A review result left in the control is not sent.
      expect(pauseDecisionDraft('ledger_failure', path, 'judgeable', '사유'), path).toEqual({
        ready: true,
        path,
        reviewResult: null,
        reason: '사유',
        refusal: null,
        resumeOff: null,
      });
    }
    expect(pauseDecisionDraft('ledger_failure', '', '', '사유').ready).toBe(false);
    expect(pauseDecisionDraft('ledger_failure', 'resume', '', ' ').ready).toBe(false);
  });

  it('leaves an early result the early close alone, 재개 off from the start (ADR-0223)', () => {
    // Before a path is picked too: the dialog says why under the paths at once.
    expect(pauseDecisionDraft('early_result', '', '', '')).toMatchObject({
      ready: false,
      path: null,
      refusal: null,
      resumeOff: 'early_result',
    });
    expect(pauseDecisionDraft('early_result', 'resume', 'judgeable', '재개합니다')).toEqual({
      ready: false,
      path: 'resume',
      reviewResult: null,
      reason: '재개합니다',
      refusal: { path: 'path', message: MARKET_PAUSE_REFUSALS.path.earlyCloseOnly },
      resumeOff: 'early_result',
    });
    expect(pauseDecisionDraft('early_result', 'early_close', 'judgeable', '마감합니다')).toEqual({
      ready: true,
      path: 'early_close',
      reviewResult: null,
      reason: '마감합니다',
      refusal: null,
      resumeOff: 'early_result',
    });
  });

  it('waits for the minute typed when it is after now, so the dialog draws again as it comes', () => {
    const published = '2026-11-05T03:01:00.000Z';
    // After now by 30 s: drawn again a second past it, and then the draft is ready.
    const wait = publishedAtWait(local(published), NOW);
    expect(wait).toBe(30_000 + 1_000);
    expect(pauseDraft('early_result', '보도', local(published), NOW + (wait ?? 0))).toMatchObject({
      ready: true,
      resultPublishedAt: published,
      publishedAtError: null,
    });
    // Not after now (the minute now is in, or earlier), or unreadable: nothing to wait for.
    expect(publishedAtWait(local('2026-11-05T03:00:00.000Z'), NOW)).toBeNull();
    expect(publishedAtWait(local(published), Date.parse(published))).toBeNull();
    expect(publishedAtWait('garbage', NOW)).toBeNull();
    expect(publishedAtWait('', NOW)).toBeNull();
    // Far ahead: a day at most, waited again from the draw it ends in.
    expect(publishedAtWait(local('2026-11-09T03:00:00.000Z'), NOW)).toBe(24 * 60 * 60 * 1_000);
  });

  it('says what a decision did by the status it answered', () => {
    expect(pauseDecisionSuccess('open')).toBe(copy.adminMarketPauseResumed);
    expect(pauseDecisionSuccess('closed')).toBe(copy.adminMarketPauseEarlyClosed);
    // #20: an early close with no fill of a person's account cancels the market.
    expect(pauseDecisionSuccess('cancelled')).toBe(copy.adminMarketPauseEarlyCancelled);
  });
});

describe('pauseFailure', () => {
  it('closes on another account’s cookie, and says a session or a role gone', () => {
    const another = apiError(403, 'FORBIDDEN', [
      { path: ['expectedAccountId'], message: 'session belongs to another account' },
    ]);
    expect(pauseFailure(another, 'pause')).toEqual({ kind: 'toast', message: copy.sessionChanged });
    expect(pauseFailure(apiError(401, 'UNAUTHENTICATED'), 'decision')).toEqual({
      kind: 'alert',
      message: copy.errUnauthenticated,
      refresh: false,
    });
    expect(pauseFailure(apiError(403, 'FORBIDDEN'), 'decision')).toEqual({
      kind: 'alert',
      message: copy.adminOnly,
      refresh: false,
    });
    expect(pauseFailure(apiError(404, 'NOT_FOUND'), 'pause')).toEqual({
      kind: 'alert',
      message: copy.adminMarketNotFound,
      refresh: true,
    });
    expect(pauseFailure(new Error('offline'), 'pause')).toEqual({
      kind: 'alert',
      message: copy.errNetwork,
      refresh: false,
    });
  });

  it('says the market’s state as the pause and the next path each meet it, and reads again', () => {
    const { status, closeAt, pause } = MARKET_PAUSE_REFUSALS;
    expect(pauseFailure(refused('status', status.notOpen), 'pause')).toEqual({
      kind: 'alert',
      message: copy.errMarketPauseStatus,
      refresh: true,
    });
    expect(pauseFailure(refused('closeAt', closeAt.closed), 'pause')).toMatchObject({
      message: copy.errMarketPauseClosed,
      refresh: true,
    });
    expect(pauseFailure(refused('status', status.notPaused), 'decision')).toEqual({
      kind: 'alert',
      message: copy.errMarketPauseDecisionStatus,
      refresh: true,
    });
    expect(pauseFailure(refused('closeAt', closeAt.closed), 'decision')).toMatchObject({
      message: copy.errMarketPauseDecisionClosed,
      refresh: true,
    });
    // The dialog opened before a resume and another pause: decide again on the pause now.
    expect(pauseFailure(refused('pause', pause.stale), 'decision')).toEqual({
      kind: 'alert',
      message: copy.errMarketPauseDecisionStale,
      refresh: true,
    });
  });

  it('puts a field’s refusal under its input', () => {
    const { resultPublishedAt, path, reviewResult } = MARKET_PAUSE_REFUSALS;
    expect(pauseFailure(refused('reason', 'Invalid option'), 'pause')).toEqual({
      kind: 'field',
      field: 'pauseReason',
      message: copy.errMarketPauseReason,
    });
    expect(pauseFailure(refused('reason', 'Too small'), 'decision')).toEqual({
      kind: 'field',
      field: 'reason',
      message: copy.errMarketReviewReason,
    });
    expect(pauseFailure(refused('note', 'Too small'), 'pause')).toEqual({
      kind: 'field',
      field: 'note',
      message: copy.errMarketPauseNote,
    });
    expect(pauseFailure(refused('publicNoticeConfirmed', 'Invalid input'), 'pause')).toEqual({
      kind: 'field',
      field: 'publicNoticeConfirmed',
      message: copy.errMarketPausePublicNoteConfirm,
    });
    for (const [message, said] of [
      [resultPublishedAt.required, copy.errMarketPausePublishedAtRequired],
      [resultPublishedAt.earlyResultOnly, copy.errMarketPausePublishedAtOnly],
      [resultPublishedAt.afterPause, copy.errMarketPausePublishedAtAfter],
      ['Invalid ISO datetime', copy.errMarketPausePublishedAtTime],
    ] as const) {
      expect(pauseFailure(refused('resultPublishedAt', message), 'pause'), message).toEqual({
        kind: 'field',
        field: 'resultPublishedAt',
        message: said,
      });
    }
    expect(pauseFailure(refused('path', path.earlyCloseOnly), 'decision')).toEqual({
      kind: 'field',
      field: 'path',
      message: copy.errMarketPauseEarlyCloseOnly,
    });
    // The field's words cover both cases: 판정 불가, and an early result's pause (ADR-0223).
    expect(copy.errMarketPauseEarlyCloseOnly).toContain('판정 불가');
    expect(copy.errMarketPauseEarlyCloseOnly).toContain('사건 선공개');
    expect(pauseFailure(refused('path', 'Invalid option'), 'decision')).toEqual({
      kind: 'field',
      field: 'path',
      message: copy.errMarketPausePath,
    });
    // The dialog asks for a review result exactly on a 실질 기준 변경 pause and names it: either
    // refusal says the screen and the server disagree on the pause, so no field takes it.
    expect(pauseFailure(refused('reviewResult', reviewResult.required), 'decision')).toEqual({
      kind: 'alert',
      message: copy.errMarketPauseReviewRequired,
      refresh: true,
    });
    expect(pauseFailure(refused('reviewResult', reviewResult.basisChangeOnly), 'decision')).toEqual(
      {
        kind: 'alert',
        message: copy.errMarketPauseReviewOnly,
        refresh: true,
      },
    );
    expect(pauseFailure(refused('somethingElse', 'x'), 'decision')).toEqual({
      kind: 'alert',
      message: copy.errMarketInvalid,
      refresh: false,
    });
  });

  it('explains failed reconciliation and stale recovery evidence and refreshes the market', () => {
    for (const [reason, message] of [
      ['not_passed', copy.reconciliationNotPassed],
      ['stale', copy.reconciliationStale],
    ] as const) {
      expect(pauseFailure(refused('reconciliation', reason), 'decision')).toEqual({
        kind: 'alert',
        message,
        refresh: true,
      });
    }
  });
});
