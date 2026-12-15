import { describe, expect, it } from 'vitest';
import { MARKET_REVIEW_CHECKLIST, REVIEW_CHECKLIST_INCOMPLETE } from './market-review.js';
import { WARNING_REASON_REQUIRED } from './market-validation.js';
import {
  adminSeedOpeningCandidateSchema,
  adminSeedOpeningReviewSchema,
  approveSeedOpeningBodySchema,
  prepareSeedOpeningBodySchema,
  SEED_OPENING_CHUNK_MAX,
  SEED_OPENING_MIN_CLOSE_LEAD_MS,
  seedOpeningApproveResultSchema,
  seedOpeningCandidatesQuerySchema,
  seedOpeningCloseLeadOk,
  seedOpeningErrorSchema,
  seedOpeningQuerySchema,
} from './seed-opening.js';

/** The n-th well-formed uuid, distinct per n. */
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

const settings = {
  budgetCoin: '10000',
  maxLossCoin: '4000',
  b: 100,
  levels: 5,
  quantity: 20,
  safetyTicks: 1,
};
const prepare = (overrides: Record<string, unknown> = {}) => ({
  batchId: uuid(999),
  marketIds: [uuid(1), uuid(2)],
  scheduledOpenAt: '2026-12-10T00:00:00.000Z',
  settings,
  reason: '시드 시장 일괄 개장 (ADR-0213)',
  expectedAccountId: 'admin-1',
  ...overrides,
});
const approve = (overrides: Record<string, unknown> = {}) => ({
  items: [{ marketId: uuid(1), requestId: uuid(101) }],
  checklist: [...MARKET_REVIEW_CHECKLIST],
  reason: '일괄 검수 통과',
  expectedAccountId: 'admin-2',
  ...overrides,
});
const ids = (n: number) => Array.from({ length: n }, (_, index) => uuid(index + 1));
const issuesOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe('the seed opening bodies (ADR-0213)', () => {
  it('takes a chunk of up to 25 distinct markets, one batch, the liquidity bigints exact', () => {
    expect(SEED_OPENING_CHUNK_MAX).toBe(25);
    const parsed = prepareSeedOpeningBodySchema.parse(prepare({ marketIds: ids(25) }));
    expect(parsed.marketIds).toHaveLength(25);
    expect(parsed.settings).toMatchObject({ budgetCoin: 10_000n, maxLossCoin: 4_000n });
    // Lower-cased at the boundary, as every uuid the API keeps as a string.
    expect(
      prepareSeedOpeningBodySchema.parse(prepare({ batchId: uuid(0xabc).toUpperCase() })).batchId,
    ).toBe(uuid(0xabc));
  });

  it.each([
    ['26 markets', { marketIds: ids(26) }, 'marketIds'],
    ['no market', { marketIds: [] }, 'marketIds'],
    ['a market twice', { marketIds: [uuid(1), uuid(1)] }, 'marketIds'],
    ['a batch that is no uuid', { batchId: 'batch-1' }, 'batchId'],
    ['a blank reason', { reason: '   ' }, 'reason'],
    [
      'a loss above the budget',
      { settings: { ...settings, maxLossCoin: '10001' } },
      'settings.maxLossCoin',
    ],
    ['a scheduled open that is no instant', { scheduledOpenAt: '2026-12-10' }, 'scheduledOpenAt'],
    ['no admin on screen', { expectedAccountId: undefined }, 'expectedAccountId'],
    ['an unknown key', { categoryId: 3 }, ''],
    ['a client-supplied trial cap', { m15Rules: true, trialCap: 5 }, ''],
  ])('refuses a prepare with %s', (_name, overrides, path) => {
    const result = prepareSeedOpeningBodySchema.safeParse(prepare(overrides));
    expect(result.success).toBe(false);
    expect(issuesOf(result)).toContain(path);
  });

  it('takes an approve chunk with the whole checklist, in any order', () => {
    const checklist = [...MARKET_REVIEW_CHECKLIST].reverse();
    expect(approveSeedOpeningBodySchema.parse(approve({ checklist })).checklist).toEqual(checklist);
    expect(
      approveSeedOpeningBodySchema.parse(
        approve({
          items: ids(25).map((id, index) => ({ marketId: id, requestId: uuid(500 + index) })),
        }),
      ).items,
    ).toHaveLength(25);
  });

  it.each([
    [
      'an item missing from the checklist',
      { checklist: MARKET_REVIEW_CHECKLIST.slice(1) },
      'checklist',
    ],
    [
      'a market twice',
      {
        items: [
          { marketId: uuid(1), requestId: uuid(101) },
          { marketId: uuid(1), requestId: uuid(102) },
        ],
      },
      'items',
    ],
    [
      '26 markets',
      { items: ids(26).map((id, index) => ({ marketId: id, requestId: uuid(500 + index) })) },
      'items',
    ],
    ['no item', { items: [] }, 'items'],
    ['an item with no request', { items: [{ marketId: uuid(1) }] }, 'items.0.requestId'],
    ['a blank reason', { reason: '' }, 'reason'],
  ])('refuses an approve with %s', (_name, overrides, path) => {
    const result = approveSeedOpeningBodySchema.safeParse(approve(overrides));
    expect(result.success).toBe(false);
    expect(issuesOf(result)).toContain(path);
  });

  it('names the incomplete checklist as the single approval does', () => {
    const result = approveSeedOpeningBodySchema.safeParse(approve({ checklist: [] }));
    expect(result.error?.issues[0]?.message).toBe(REVIEW_CHECKLIST_INCOMPLETE);
  });
});

describe('the seed opening queries', () => {
  it('coerces the category and asks a state of the candidates', () => {
    expect(seedOpeningQuerySchema.parse({ categoryId: '7' })).toEqual({ categoryId: 7 });
    expect(seedOpeningQuerySchema.parse({})).toEqual({});
    expect(seedOpeningQuerySchema.safeParse({ categoryId: '0' }).success).toBe(false);
    expect(seedOpeningCandidatesQuerySchema.parse({ state: 'eligible' })).toMatchObject({
      state: 'eligible',
      limit: 20,
    });
    expect(seedOpeningCandidatesQuerySchema.safeParse({ state: 'open' }).success).toBe(false);
    expect(seedOpeningCandidatesQuerySchema.safeParse({}).success).toBe(false);
  });
});

describe('a batch’s review as the approving admin reads it', () => {
  it('carries the whole liquidity version the request pins, its reason too', () => {
    const review = {
      marketId: uuid(1),
      requestId: uuid(101),
      slug: 'seed-1',
      title: '시드 1',
      categoryName: '경제 · 금리',
      closeAt: '2027-01-31T00:00:00.000Z',
      scheduledOpenAt: '2026-12-10T00:00:00.000Z',
      scheduledAnnouncementAt: null,
      createdBy: { id: 'admin-1', nickname: '만든이' },
      requestedBy: { id: 'admin-1', nickname: '만든이' },
      requestedAt: '2026-12-08T00:00:00.000Z',
      liquidity: {
        version: 1,
        ...settings,
        m15Rules: false,
        supplyCaps: null,
        trialCap: null,
        reason: '시드 시장 일괄 개장 (ADR-0213)',
      },
      sameConditionCount: 0,
    };
    expect(adminSeedOpeningReviewSchema.parse(review).liquidity?.reason).toBe(
      '시드 시장 일괄 개장 (ADR-0213)',
    );
    const { reason: _reason, ...withoutReason } = review.liquidity;
    expect(
      issuesOf(adminSeedOpeningReviewSchema.safeParse({ ...review, liquidity: withoutReason })),
    ).toContain('liquidity.reason');
    // Its 'M15 운영 규칙' 표시 (#410, ADR-0232) is always there.
    const { m15Rules: _m15Rules, ...unmarked } = review.liquidity;
    expect(
      issuesOf(adminSeedOpeningReviewSchema.safeParse({ ...review, liquidity: unmarked })),
    ).toContain('liquidity.m15Rules');
    // So are its 공급 상한 (#411, ADR-0235): null, or both on a marked version.
    const { supplyCaps: _supplyCaps, ...uncapped } = review.liquidity;
    expect(
      issuesOf(adminSeedOpeningReviewSchema.safeParse({ ...review, liquidity: uncapped })),
    ).toContain('liquidity.supplyCaps');
    const { trialCap: _trialCap, ...withoutTrialCap } = review.liquidity;
    expect(
      issuesOf(adminSeedOpeningReviewSchema.safeParse({ ...review, liquidity: withoutTrialCap })),
    ).toContain('liquidity.trialCap');
    const trial = { ...review, liquidity: { ...review.liquidity, m15Rules: true, trialCap: 5 } };
    expect(adminSeedOpeningReviewSchema.parse(trial).liquidity?.trialCap).toBe(5);
    const capped = {
      ...review,
      liquidity: {
        ...review.liquidity,
        m15Rules: true,
        supplyCaps: { increaseQty: 20, decreaseQty: 100 },
      },
    };
    expect(adminSeedOpeningReviewSchema.parse(capped).liquidity?.supplyCaps).toEqual({
      increaseQty: 20,
      decreaseQty: 100,
    });
    expect(
      issuesOf(
        adminSeedOpeningReviewSchema.safeParse({
          ...capped,
          liquidity: { ...capped.liquidity, supplyCaps: { increaseQty: 20 } },
        }),
      ),
    ).toContain('liquidity.supplyCaps.decreaseQty');
  });
});

describe('the per-market refusal', () => {
  it('keeps failed checks on preview exclusions and approval refusals', () => {
    const warnings = [
      {
        check: 'sourceUnreachable',
        severity: 'warning',
        passed: false,
        details: ['primarySource', 'fallbackSources.0'],
      },
    ];
    const candidate = {
      id: uuid(1),
      slug: 'seed-1',
      title: '시드 1',
      categoryName: '경제',
      closeAt: '2027-01-31T00:00:00.000Z',
      scheduledAnnouncementAt: null,
      createdBy: { id: 'admin-1', nickname: null },
      state: 'validation_warnings',
      missingItems: [],
      warnings,
    };
    const result = {
      marketId: candidate.id,
      outcome: 'refused',
      waitReason: null,
      error: {
        code: 'VALIDATION_ERROR',
        field: 'warningReason',
        reason: WARNING_REASON_REQUIRED,
        missingItems: [],
      },
      warnings,
    };
    expect(adminSeedOpeningCandidateSchema.parse(candidate)).toEqual(candidate);
    expect(seedOpeningApproveResultSchema.parse(result)).toEqual(result);
  });

  it.each(['market_count_limit', 'allocation_limit', 'loss_budget'])(
    'keeps %s as a wait after successful seed approval (#413, #415)',
    (waitReason) => {
      const result = { marketId: uuid(1), outcome: 'scheduled', waitReason, error: null };
      expect(seedOpeningApproveResultSchema.parse(result)).toEqual(result);
    },
  );

  it('carries every missing open item of an OPEN_ITEMS_MISSING, and none for another code', () => {
    const missing = {
      code: 'OPEN_ITEMS_MISSING',
      field: 'description',
      reason: 'required',
      missingItems: ['description', 'tags', 'priceProtection'],
    };
    expect(seedOpeningErrorSchema.parse(missing)).toEqual(missing);
    expect(
      seedOpeningErrorSchema.parse({
        code: 'VALIDATION_ERROR',
        field: 'status',
        reason: 'market is open',
        missingItems: [],
      }).missingItems,
    ).toEqual([]);
    // An item the open-items check does not know, or no list at all, is no refusal of this API.
    expect(seedOpeningErrorSchema.safeParse({ ...missing, missingItems: ['colour'] }).success).toBe(
      false,
    );
    expect(
      seedOpeningErrorSchema.safeParse({ code: 'NOT_FOUND', field: null, reason: null }).success,
    ).toBe(false);
  });
});

describe('seedOpeningCloseLeadOk (ADR-0213 I-2)', () => {
  const now = new Date('2026-12-08T00:00:00.000Z');
  const at = (ms: number) => new Date(now.getTime() + ms);
  const HOUR_MS = 60 * 60 * 1000;

  it('keeps a close exactly 48 hours after now, and refuses one a millisecond sooner', () => {
    expect(SEED_OPENING_MIN_CLOSE_LEAD_MS).toBe(48 * HOUR_MS);
    expect(seedOpeningCloseLeadOk(at(48 * HOUR_MS), now, null)).toBe(true);
    expect(seedOpeningCloseLeadOk(at(48 * HOUR_MS - 1), now, null)).toBe(false);
  });

  it('counts from a scheduled open still ahead, and from now once it has passed', () => {
    expect(seedOpeningCloseLeadOk(at(72 * HOUR_MS), now, at(24 * HOUR_MS))).toBe(true);
    expect(seedOpeningCloseLeadOk(at(72 * HOUR_MS - 1), now, at(24 * HOUR_MS))).toBe(false);
    expect(seedOpeningCloseLeadOk(at(48 * HOUR_MS), now, at(-HOUR_MS))).toBe(true);
  });
});
