import { describe, expect, it } from 'vitest';
import {
  APPROVAL_KIND_MAX_LENGTH,
  APPROVAL_KIND_PATTERN,
  APPROVAL_REASON_MAX_LENGTH,
  APPROVAL_REFUSALS,
  ONE_ADMIN_APPROVAL_KINDS,
  approvalReasonSchema,
  requesterMayDecide,
} from './approvals.js';
import { MARKET_EVENT_TYPES, MARKET_STATUSES } from './enums.js';
import { STORABLE_INSTANT_TOO_EARLY } from './market-rules.js';
import {
  MARKET_REJECT_REASONS,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_CHECKLIST,
  MARKET_REVIEW_EVENT_TYPES,
  MARKET_REVIEW_RECORDED_CHECKLIST,
  MARKET_REVIEW_RELEASE_REASON,
  MARKET_REVIEW_REQUEST_REASON,
  MARKET_REVIEW_UNFINISHED_STATUSES,
  OPEN_TIMINGS,
  CONTENT_VERSION_ITEMS,
  LEGACY_CONTENT_VERSION,
  REVIEW_CHECKLIST_INCOMPLETE,
  REVIEW_VERSION_NOT_LATEST,
  adminMarketReviewItemSchema,
  adminMarketReviewSchema,
  approveMarketReviewBodySchema,
  changedContentItems,
  contentItemsInOrder,
  isCompleteReviewChecklist,
  marketReviewLogEntrySchema,
  rejectMarketReviewBodySchema,
  recordedContentVersion,
  rescheduleMarketOpenBodySchema,
  revertMarketBodySchema,
} from './market-review.js';
import { RULE_VERSION_ITEMS, type MarketRuleContent } from './market-supplement.js';

const at = '2026-11-01T00:00:00.000Z';
const account = 'admin-1';
const requestId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const marketId = '9b2e1f4c-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

const issues = (result: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.error?.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`) ?? [];
const paths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe('market review constants (#78, ADR-0093 decision 2 #172 items 4·5)', () => {
  it('names its approval kind like every consumer, with a non-blank request reason', () => {
    expect(MARKET_REVIEW_APPROVAL_KIND).toBe('market_review');
    expect(APPROVAL_KIND_PATTERN.test(MARKET_REVIEW_APPROVAL_KIND)).toBe(true);
    expect(MARKET_REVIEW_APPROVAL_KIND.length).toBeLessThanOrEqual(APPROVAL_KIND_MAX_LENGTH);
    expect(approvalReasonSchema.parse(MARKET_REVIEW_REQUEST_REASON)).toBe(
      MARKET_REVIEW_REQUEST_REASON,
    );
    // #404: the request a release opens says why, in the approvals' own limit.
    expect(approvalReasonSchema.parse(MARKET_REVIEW_RELEASE_REASON)).toBe(
      MARKET_REVIEW_RELEASE_REASON,
    );
    expect(MARKET_REVIEW_RELEASE_REASON).not.toBe(MARKET_REVIEW_REQUEST_REASON);
  });

  it('lists the three items of meaning the admin judges (#402, M15-D9)', () => {
    expect(MARKET_REVIEW_CHECKLIST).toEqual(['knownResult', 'ambiguity', 'independence']);
    // The server's checks took the mechanical ones (market-validation.ts); #72's are not here.
    for (const gone of [
      'duplicate',
      'requiredItems',
      'timeOrder',
      'leadClose',
      'liquidity',
      'botBudget',
      'configVersion',
    ]) {
      expect(MARKET_REVIEW_CHECKLIST as readonly string[]).not.toContain(gone);
    }
  });

  it('reads the eight items an approval recorded before #402, the three among them', () => {
    expect(MARKET_REVIEW_RECORDED_CHECKLIST).toEqual([
      'knownResult',
      'ambiguity',
      'duplicate',
      'requiredItems',
      'timeOrder',
      'leadClose',
      'independence',
      'liquidity',
    ]);
    for (const item of MARKET_REVIEW_CHECKLIST) {
      expect(MARKET_REVIEW_RECORDED_CHECKLIST).toContain(item);
    }
  });

  it('rejects for one of the eight items or another reason, as before #402', () => {
    expect(MARKET_REJECT_REASONS).toEqual([...MARKET_REVIEW_RECORDED_CHECKLIST, 'other']);
    expect(new Set(MARKET_REJECT_REASONS).size).toBe(MARKET_REJECT_REASONS.length);
  });

  it('counts a market unfinished from REVIEW until its result is confirmed (중복)', () => {
    expect(MARKET_REVIEW_UNFINISHED_STATUSES).toEqual([
      'review',
      'scheduled',
      'open',
      'paused',
      'closed',
      'provisional',
    ]);
    for (const status of MARKET_REVIEW_UNFINISHED_STATUSES) {
      expect(MARKET_STATUSES).toContain(status);
    }
  });

  it('permits a requester to decide a review or immediate bot switch (ADR-0219, #422)', () => {
    expect(ONE_ADMIN_APPROVAL_KINDS).toEqual([
      MARKET_REVIEW_APPROVAL_KIND,
      'market_maker_operation',
    ]);
    expect(requesterMayDecide('market_maker_operation')).toBe(true);
    expect(requesterMayDecide('market_maker_control')).toBe(false);
    expect(requesterMayDecide(MARKET_REVIEW_APPROVAL_KIND)).toBe(true);
    // A kind not listed — the rule supplement's, a judgement's, a new one — is two-person.
    for (const kind of ['market_supplement', 'market_judgement', 'treasury_issue', 'test_kind'])
      expect(requesterMayDecide(kind)).toBe(false);
    // The refusals the review sent before keep their place in the shared list.
    expect(APPROVAL_REFUSALS).toEqual(expect.arrayContaining(['creator', 'editor', 'requester']));
  });

  it('records eight market event types, each a market event type', () => {
    // #404 (ADR-0226): the release of an approval by an edit joins the 검수 기록, and #406
    // (ADR-0228) the '결과 선공개 의심' hold and its release.
    expect(MARKET_REVIEW_EVENT_TYPES).toEqual([
      'submitted',
      'approved',
      'rejected',
      'reverted',
      'open_rescheduled',
      'approval_released',
      'known_result_hold_set',
      'known_result_hold_released',
    ]);
    for (const type of MARKET_REVIEW_EVENT_TYPES) expect(MARKET_EVENT_TYPES).toContain(type);
  });
});

describe('isCompleteReviewChecklist', () => {
  it('takes every item exactly once, in any order', () => {
    expect(isCompleteReviewChecklist(MARKET_REVIEW_CHECKLIST)).toBe(true);
    expect(isCompleteReviewChecklist([...MARKET_REVIEW_CHECKLIST].reverse())).toBe(true);
  });

  it('refuses a missing, repeated or unknown item', () => {
    expect(isCompleteReviewChecklist([])).toBe(false);
    expect(isCompleteReviewChecklist(MARKET_REVIEW_CHECKLIST.slice(1))).toBe(false);
    expect(isCompleteReviewChecklist([...MARKET_REVIEW_CHECKLIST.slice(1), 'ambiguity'])).toBe(
      false,
    );
    expect(isCompleteReviewChecklist([...MARKET_REVIEW_CHECKLIST, 'ambiguity'])).toBe(false);
    expect(isCompleteReviewChecklist([...MARKET_REVIEW_CHECKLIST.slice(1), 'botBudget'])).toBe(
      false,
    );
  });
});

describe('approveMarketReviewBodySchema', () => {
  const body = {
    requestId,
    version: 3,
    checklist: [...MARKET_REVIEW_CHECKLIST],
    reason: ' 기준과 출처가 분명함 ',
    expectedAccountId: account,
  };

  it('takes every item confirmed and a trimmed reason', () => {
    expect(approveMarketReviewBodySchema.parse(body)).toEqual({
      ...body,
      reason: '기준과 출처가 분명함',
    });
    expect(
      approveMarketReviewBodySchema.parse({ ...body, checklist: [...body.checklist].reverse() })
        .checklist,
    ).toEqual([...MARKET_REVIEW_CHECKLIST].reverse());
  });

  it('refuses an incomplete checklist on the field, every item to be confirmed', () => {
    for (const checklist of [
      [],
      MARKET_REVIEW_CHECKLIST.slice(0, -1),
      [...MARKET_REVIEW_CHECKLIST.slice(1), 'knownResult', 'knownResult'],
      [...MARKET_REVIEW_CHECKLIST, 'ambiguity'],
    ]) {
      expect(issues(approveMarketReviewBodySchema.safeParse({ ...body, checklist }))).toEqual([
        `checklist: ${REVIEW_CHECKLIST_INCOMPLETE}`,
      ]);
    }
    // An unknown item is the enum's issue on that item.
    expect(
      paths(
        approveMarketReviewBodySchema.safeParse({
          ...body,
          checklist: [...MARKET_REVIEW_CHECKLIST.slice(1), 'botBudget'],
        }),
      ),
    ).toEqual([`checklist.${String(MARKET_REVIEW_CHECKLIST.length - 1)}`]);
    expect(
      paths(approveMarketReviewBodySchema.safeParse({ ...body, checklist: undefined })),
    ).toEqual(['checklist']);
  });

  it('requires a reason within the approval limit and the account on screen', () => {
    for (const reason of ['', '   ', 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), undefined]) {
      expect(paths(approveMarketReviewBodySchema.safeParse({ ...body, reason }))).toEqual([
        'reason',
      ]);
    }
    expect(
      approveMarketReviewBodySchema.parse({
        ...body,
        reason: 'x'.repeat(APPROVAL_REASON_MAX_LENGTH),
      }).reason,
    ).toHaveLength(APPROVAL_REASON_MAX_LENGTH);
    expect(
      paths(approveMarketReviewBodySchema.safeParse({ ...body, expectedAccountId: undefined })),
    ).toEqual(['expectedAccountId']);
    expect(
      paths(approveMarketReviewBodySchema.safeParse({ ...body, expectedAccountId: '' })),
    ).toEqual(['expectedAccountId']);
  });

  it('takes an open timing, 예약 with its instant alone (#404, M15-D11)', () => {
    expect(OPEN_TIMINGS).toEqual(['immediate', 'scheduled']);
    expect(approveMarketReviewBodySchema.parse({ ...body, openTiming: 'immediate' })).toEqual({
      ...body,
      reason: '기준과 출처가 분명함',
      openTiming: 'immediate',
    });
    const reserved = { ...body, openTiming: 'scheduled', scheduledOpenAt: at };
    expect(approveMarketReviewBodySchema.parse(reserved)).toEqual({
      ...reserved,
      reason: '기준과 출처가 분명함',
    });
    // 예약 without its instant, an instant with anything else, an unknown timing.
    expect(
      issues(approveMarketReviewBodySchema.safeParse({ ...body, openTiming: 'scheduled' })),
    ).toEqual(['scheduledOpenAt: required']);
    for (const openTiming of ['immediate', undefined]) {
      expect(
        issues(
          approveMarketReviewBodySchema.safeParse({ ...body, openTiming, scheduledOpenAt: at }),
        ),
      ).toEqual(['scheduledOpenAt: only with a scheduled open timing']);
    }
    expect(
      paths(approveMarketReviewBodySchema.safeParse({ ...body, openTiming: 'later' })),
    ).toEqual(['openTiming']);
    expect(
      paths(
        approveMarketReviewBodySchema.safeParse({
          ...reserved,
          scheduledOpenAt: 'tomorrow',
        }),
      ),
    ).toEqual(['scheduledOpenAt']);
  });

  it('takes the stored scheduled open its screen read, none included (#404, ADR-0226 I-6)', () => {
    for (const expectedScheduledOpenAt of [at, null]) {
      expect(
        approveMarketReviewBodySchema.parse({ ...body, expectedScheduledOpenAt })
          .expectedScheduledOpenAt,
      ).toBe(expectedScheduledOpenAt);
    }
    expect(approveMarketReviewBodySchema.parse(body)).not.toHaveProperty('expectedScheduledOpenAt');
    expect(
      paths(approveMarketReviewBodySchema.safeParse({ ...body, expectedScheduledOpenAt: 'now' })),
    ).toEqual(['expectedScheduledOpenAt']);
  });

  it('names the request its admin reviewed (Codex review of #78)', () => {
    // Any casing reads as the stored, lower-case id.
    expect(
      approveMarketReviewBodySchema.parse({ ...body, requestId: requestId.toUpperCase() })
        .requestId,
    ).toBe(requestId);
    expect(
      rejectMarketReviewBodySchema.parse({
        requestId: requestId.toUpperCase(),
        rejectReason: 'other',
        reason: '다시 봅니다',
        expectedAccountId: account,
      }).requestId,
    ).toBe(requestId);
    for (const requestId of [undefined, '', 'nope']) {
      expect(paths(approveMarketReviewBodySchema.safeParse({ ...body, requestId }))).toEqual([
        'requestId',
      ]);
      expect(paths(rejectMarketReviewBodySchema.safeParse({ ...body, requestId }))).toContain(
        'requestId',
      );
    }
  });

  it('takes a trimmed 경고 무시 사유 within the approval limit, or none (#402)', () => {
    expect(approveMarketReviewBodySchema.parse(body).warningReason).toBeUndefined();
    expect(
      approveMarketReviewBodySchema.parse({ ...body, warningReason: ' 연기 처리는 공지로 갈음 ' })
        .warningReason,
    ).toBe('연기 처리는 공지로 갈음');
    for (const warningReason of ['', '   ', 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), 3]) {
      expect(paths(approveMarketReviewBodySchema.safeParse({ ...body, warningReason }))).toEqual([
        'warningReason',
      ]);
    }
  });

  it('names the 내용 버전 its admin saw, a whole number from 1 (#399, ADR-0220)', () => {
    expect(approveMarketReviewBodySchema.parse({ ...body, version: 1 }).version).toBe(1);
    for (const version of [undefined, null, 0, -1, 1.5, '3', 2_147_483_648]) {
      expect(paths(approveMarketReviewBodySchema.safeParse({ ...body, version }))).toEqual([
        'version',
      ]);
    }
  });
});

describe('내용 버전 (#399, ADR-0220, M15-D10)', () => {
  const content: MarketRuleContent = {
    title: '코스피 3000?',
    description: '설명',
    yesCondition: '넘으면 YES',
    noCondition: '아니면 NO',
    eventDeadline: null,
    primarySource: { name: '거래소', url: '' },
    fallbackSources: [],
    fallbackCondition: '',
    longDelayDays: null,
    delayHandling: '',
    scheduledOpenAt: '2026-11-02T00:00:00.000Z',
    closeAt: '2026-11-03T00:00:00.000Z',
    scheduledAnnouncementAt: null,
    scheduledJudgementAt: null,
    judgementTimeZone: 'Asia/Seoul',
  };

  it('counts every rule-version item but the scheduled open, and the liquidity version', () => {
    expect(CONTENT_VERSION_ITEMS).toEqual([
      ...RULE_VERSION_ITEMS.filter((item) => item !== 'scheduledOpenAt'),
      'liquidity',
    ]);
    // The category, tags, image and slug are no version item (#399).
    for (const item of ['categorySlug', 'tags', 'imageUrl', 'slug', 'scheduledOpenAt']) {
      expect(CONTENT_VERSION_ITEMS as readonly string[]).not.toContain(item);
    }
  });

  it('names the changed content items, never the scheduled open', () => {
    expect(changedContentItems(content, content)).toEqual([]);
    expect(
      changedContentItems(content, { ...content, scheduledOpenAt: '2026-11-02T01:00:00.000Z' }),
    ).toEqual([]);
    expect(
      changedContentItems(content, {
        ...content,
        title: ' 코스피 3000? ',
        noCondition: '바뀜',
        closeAt: '2026-11-04T00:00:00.000Z',
        scheduledOpenAt: null,
      }),
    ).toEqual(['noCondition', 'closeAt']);
    expect(changedContentItems(content, { ...content, title: '코스피 3100?' })).toEqual(['title']);
  });

  it('orders a union of changes once each', () => {
    expect(contentItemsInOrder(['liquidity', 'closeAt', 'title', 'closeAt'])).toEqual([
      'title',
      'closeAt',
      'liquidity',
    ]);
    expect(contentItemsInOrder([])).toEqual([]);
  });

  it('reads a submission or approval from before #399 as version 1', () => {
    expect(LEGACY_CONTENT_VERSION).toBe(1);
    expect(recordedContentVersion({ version: 4 })).toBe(4);
    for (const payload of [null, undefined, {}, { version: 0 }, { version: '2' }, { version: 1.5 }])
      expect(recordedContentVersion(payload)).toBe(LEGACY_CONTENT_VERSION);
    expect(REVIEW_VERSION_NOT_LATEST).toBe('not the latest version');
  });
});

describe('rejectMarketReviewBodySchema', () => {
  const body = {
    requestId,
    rejectReason: 'ambiguity',
    reason: ' YES 조건이 모호함 ',
    expectedAccountId: account,
  };

  it('takes one of the reject reasons and a trimmed description', () => {
    for (const rejectReason of MARKET_REJECT_REASONS) {
      expect(rejectMarketReviewBodySchema.parse({ ...body, rejectReason })).toEqual({
        ...body,
        rejectReason,
        reason: 'YES 조건이 모호함',
      });
    }
  });

  it('refuses another reason, a blank or missing description and a missing account', () => {
    for (const rejectReason of ['botBudget', 'spam', '', undefined]) {
      expect(paths(rejectMarketReviewBodySchema.safeParse({ ...body, rejectReason }))).toEqual([
        'rejectReason',
      ]);
    }
    for (const reason of ['', '  ', 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), undefined]) {
      expect(paths(rejectMarketReviewBodySchema.safeParse({ ...body, reason }))).toEqual([
        'reason',
      ]);
    }
    expect(
      paths(rejectMarketReviewBodySchema.safeParse({ ...body, expectedAccountId: undefined })),
    ).toEqual(['expectedAccountId']);
  });
});

describe('revertMarketBodySchema', () => {
  it('requires a trimmed reason and the account on screen', () => {
    expect(
      revertMarketBodySchema.parse({ reason: ' 시각 수정 ', expectedAccountId: account }),
    ).toEqual({ reason: '시각 수정', expectedAccountId: account });
    for (const reason of ['', ' ', 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), undefined]) {
      expect(
        paths(revertMarketBodySchema.safeParse({ reason, expectedAccountId: account })),
      ).toEqual(['reason']);
    }
    expect(paths(revertMarketBodySchema.safeParse({ reason: '시각 수정' }))).toEqual([
      'expectedAccountId',
    ]);
  });
});

describe('rescheduleMarketOpenBodySchema', () => {
  const body = { scheduledOpenAt: at, reason: ' 일찍 연다 ', expectedAccountId: account };

  it('takes an instant, a past one included, and a trimmed reason', () => {
    expect(rescheduleMarketOpenBodySchema.parse(body)).toEqual({ ...body, reason: '일찍 연다' });
    // The service checks the order against the close; a past instant opens the market at once.
    expect(
      rescheduleMarketOpenBodySchema.parse({ ...body, scheduledOpenAt: '2020-01-01T00:00:00Z' })
        .scheduledOpenAt,
    ).toBe('2020-01-01T00:00:00Z');
  });

  it('requires the instant, never null, an ISO instant the database stores', () => {
    for (const scheduledOpenAt of [
      undefined,
      null,
      '',
      '2026-11-01',
      '2026-11-01T09:00:00+09:00',
    ]) {
      expect(paths(rescheduleMarketOpenBodySchema.safeParse({ ...body, scheduledOpenAt }))).toEqual(
        ['scheduledOpenAt'],
      );
    }
    expect(
      issues(
        rescheduleMarketOpenBodySchema.safeParse({
          ...body,
          scheduledOpenAt: '0099-12-31T23:59:59.999Z',
        }),
      ),
    ).toEqual([`scheduledOpenAt: ${STORABLE_INSTANT_TOO_EARLY}`]);
  });

  it('requires a reason and the account on screen', () => {
    for (const reason of ['', ' ', 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), undefined]) {
      expect(paths(rescheduleMarketOpenBodySchema.safeParse({ ...body, reason }))).toEqual([
        'reason',
      ]);
    }
    expect(
      paths(rescheduleMarketOpenBodySchema.safeParse({ ...body, expectedAccountId: undefined })),
    ).toEqual(['expectedAccountId']);
  });
});

describe('the review read models', () => {
  const actor = { id: 'admin-1', nickname: '운영자1' };
  const closed = { id: 'admin-2', nickname: null };
  const submitted = {
    type: 'submitted',
    actor,
    at,
    fromStatus: 'draft',
    toStatus: 'review',
    reason: null,
    rejectReason: null,
    checklist: null,
    scheduledOpenBefore: null,
    scheduledOpenAfter: null,
    version: 2,
    author: null,
    sinceVersion: null,
    changedItems: null,
    editors: null,
    warnings: null,
    warningReason: null,
    openTiming: null,
  };
  const rescheduled = {
    ...submitted,
    type: 'open_rescheduled',
    actor: null,
    fromStatus: null,
    toStatus: null,
    reason: '일찍 연다',
    scheduledOpenBefore: at,
    scheduledOpenAfter: '2026-10-31T00:00:00.000Z',
    version: null,
  };

  it('parses a log entry of each type, the fields its type carries none of null', () => {
    expect(marketReviewLogEntrySchema.parse(submitted)).toEqual(submitted);
    expect(marketReviewLogEntrySchema.parse(rescheduled)).toEqual(rescheduled);
    const approved = {
      ...submitted,
      type: 'approved',
      fromStatus: 'review',
      toStatus: 'scheduled',
      reason: '확인함',
      checklist: [...MARKET_REVIEW_CHECKLIST],
      author: closed,
      sinceVersion: 1,
      changedItems: ['closeAt', 'liquidity'],
      editors: [actor, closed],
      warnings: ['exceptionCases'],
      warningReason: '연기 시 처리는 판정 기준에 따름',
    };
    expect(marketReviewLogEntrySchema.parse(approved)).toEqual(approved);
    // One that passed every check (#402): no warning, no reason.
    const clean = { ...approved, warnings: [], warningReason: null };
    expect(marketReviewLogEntrySchema.parse(clean)).toEqual(clean);
    // Recorded before #402: the eight items of the checklist then, and no run.
    const eight = {
      ...approved,
      checklist: [...MARKET_REVIEW_RECORDED_CHECKLIST],
      warnings: null,
      warningReason: null,
    };
    expect(marketReviewLogEntrySchema.parse(eight)).toEqual(eight);
    // #404 (M15-D11): the open timing the approval chose and the open it left.
    const reserved = {
      ...approved,
      openTiming: 'scheduled',
      scheduledOpenAfter: '2026-11-02T00:00:00.000Z',
    };
    expect(marketReviewLogEntrySchema.parse(reserved)).toEqual(reserved);
    expect(marketReviewLogEntrySchema.safeParse({ ...approved, openTiming: 'later' }).success).toBe(
      false,
    );
    expect(
      marketReviewLogEntrySchema.safeParse({ ...approved, warnings: ['sourceUrlTypo'] }).success,
    ).toBe(false);
    // Its changes partly unrecorded (an edit from before #399): the version and the author.
    const unrecorded = { ...approved, changedItems: null, editors: null };
    expect(marketReviewLogEntrySchema.parse(unrecorded)).toEqual(unrecorded);
    // An approval from before #399: version 1, its author and changes unrecorded.
    const legacy = {
      ...approved,
      version: 1,
      author: null,
      sinceVersion: null,
      changedItems: null,
      editors: null,
    };
    expect(marketReviewLogEntrySchema.parse(legacy)).toEqual(legacy);
    expect(
      marketReviewLogEntrySchema.safeParse({ ...approved, changedItems: ['tags'] }).success,
    ).toBe(false);
    expect(marketReviewLogEntrySchema.safeParse({ ...approved, version: 0 }).success).toBe(false);
    const rejected = {
      ...submitted,
      type: 'rejected',
      fromStatus: 'review',
      toStatus: 'draft',
      reason: '모호함',
      rejectReason: 'other',
      version: null,
    };
    expect(marketReviewLogEntrySchema.parse(rejected)).toEqual(rejected);
    // #404 (ADR-0226): a release — the version its edit made, the one released, the items.
    const released = {
      ...submitted,
      type: 'approval_released',
      fromStatus: 'scheduled',
      toStatus: 'review',
      version: 4,
      sinceVersion: 3,
      changedItems: ['yesCondition'],
    };
    expect(marketReviewLogEntrySchema.parse(released)).toEqual(released);
    // Only the review's types, and every field present.
    expect(marketReviewLogEntrySchema.safeParse({ ...submitted, type: 'opened' }).success).toBe(
      false,
    );
    const { checklist: _checklist, ...withoutChecklist } = submitted;
    expect(marketReviewLogEntrySchema.safeParse(withoutChecklist).success).toBe(false);
  });

  it('parses the review of a market in REVIEW and of one with no review yet', () => {
    const review = {
      pending: { requestId, requestedBy: actor, requestedAt: at },
      contentVersion: { version: 2, changedItems: ['liquidity'], by: actor, at },
      createdBy: actor,
      editors: [actor, closed],
      sameCondition: [{ id: marketId, slug: 'kospi-3000', title: '코스피 3000?', status: 'open' }],
      log: [submitted],
      validation: {
        version: 2,
        ranAt: at,
        result: 'warnings',
        checks: [
          { check: 'requiredItems', severity: 'error', passed: true, details: [] },
          {
            check: 'exceptionCases',
            severity: 'warning',
            passed: false,
            details: ['postpone', 'unpublished'],
          },
        ],
      },
    };
    expect(adminMarketReviewSchema.parse(review)).toEqual(review);
    const draft = {
      pending: null,
      // Version 1 of a market from before #399: no record names its writer.
      contentVersion: { version: 1, changedItems: [], by: null, at: null },
      createdBy: actor,
      editors: [],
      sameCondition: [],
      log: [],
      // Past REVIEW, or a read without a run: none.
      validation: null,
    };
    expect(adminMarketReviewSchema.parse(draft)).toEqual(draft);
    expect(adminMarketReviewSchema.safeParse({ ...draft, validation: undefined }).success).toBe(
      false,
    );
    expect(
      adminMarketReviewSchema.safeParse({
        ...review,
        validation: { ...review.validation, result: 'failed' },
      }).success,
    ).toBe(false);
    expect(adminMarketReviewSchema.safeParse({ ...draft, contentVersion: undefined }).success).toBe(
      false,
    );
    expect(
      adminMarketReviewSchema.safeParse({
        ...review,
        pending: { ...review.pending, requestId: 'x' },
      }).success,
    ).toBe(false);
    expect(adminMarketReviewSchema.safeParse({ ...draft, createdBy: null }).success).toBe(false);
  });

  it('parses a queue row', () => {
    const item = {
      marketId,
      slug: 'kospi-3000',
      title: '코스피 3000?',
      categoryName: '주택',
      scheduledOpenAt: null,
      closeAt: at,
      requestedBy: actor,
      requestedAt: at,
      createdBy: closed,
    };
    expect(adminMarketReviewItemSchema.parse(item)).toEqual(item);
    expect(adminMarketReviewItemSchema.safeParse({ ...item, closeAt: null }).success).toBe(false);
  });
});
