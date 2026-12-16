import { readFileSync } from 'node:fs';
import {
  MARKET_LIQUIDITY_DEFAULT_SETTINGS,
  type LiquidityPreset,
  ORDER_ACCEPTING_SETTING,
  START_COIN_SETTING,
} from '@buddha/shared';
import { QueryClient, QueryObserver, type QueryKey } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import {
  invalidateAfterSeedOpening,
  seedOpeningCandidatesKey,
  seedOpeningReviewsKey,
  seedOpeningSummaryKey,
} from '@/hooks/use-admin-seed-opening';
import { liquidityPresetsKey } from '@/hooks/use-liquidity-presets';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { treasuryBalanceKey } from '@/hooks/use-treasury';
import {
  ApiError,
  type AdminSeedOpening as Summary,
  type AdminSeedOpeningBatch,
  type AdminSeedOpeningCandidate,
  type AdminSeedOpeningReview,
  type AdminTreasury,
  type Category,
  type Me,
  type ReleaseSetting,
  type SeedOpeningApproveResult,
  type SeedOpeningPrepareResult,
} from '@/lib/api';
import { CATEGORIES_QUERY_KEY } from '@/lib/market-keys';
import { LIQUIDITY_LABEL } from '@/lib/market-liquidity';
import { fillText } from '@/lib/seed-opening';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { AdminSeedOpening, CategoryFilter } from './admin-seed-opening';
import { BatchSelect, SeedOpeningApproveReason } from './seed-opening-approve';
import { SeedOpeningPrepareReason } from './seed-opening-prepare';
import { SeedOpeningRunProgress, type SeedOpeningRunView } from './seed-opening-run';

// The category select moves the address (`router.replace`); no app router is mounted under node.
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

const PREPARER = { id: 'preparer', nickname: '준비한이' };
const OTHER = { id: 'other', nickname: '다른이' };
const BATCH = '0b0b0b0b-0000-4000-8000-000000000001';
const OLD_BATCH = '0b0b0b0b-0000-4000-8000-000000000002';
const MARKET_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const MARKET_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const SOON = 'cccccccc-0000-4000-8000-000000000003';

const batch = (over: Partial<AdminSeedOpeningBatch> = {}): AdminSeedOpeningBatch => ({
  batchId: BATCH,
  preparedBy: PREPARER,
  firstPreparedAt: '2026-12-08T00:00:00.000Z',
  lastPreparedAt: '2026-12-08T00:01:00.000Z',
  pending: 2,
  approved: 0,
  rejected: 0,
  retracted: 0,
  opened: 0,
  waiting: [],
  ...over,
});

const summary = (over: Partial<Summary> = {}): Summary => ({
  minCloseLeadHours: 48,
  chunkMax: 25,
  counts: {
    eligible: 3,
    touched: 0,
    noApprover: 0,
    closeSoon: 1,
    openItemsMissing: 0,
    knownResult: 0,
    validationWarnings: 0,
  },
  missingItems: [],
  creators: [{ actor: OTHER, count: 3 }],
  batches: [batch()],
  ...over,
});

const LIQUIDITY_REASON = '시드 시장 일괄 개장 (ADR-0213)';

const review = (
  marketId: string,
  createdBy = OTHER,
  liquidity: Partial<NonNullable<AdminSeedOpeningReview['liquidity']>> = {},
): AdminSeedOpeningReview => ({
  marketId,
  requestId: marketId.replace(/^./, 'f'),
  slug: `seed-${marketId.slice(0, 4)}`,
  title: `시드 ${marketId.slice(0, 4)}`,
  categoryName: '경제 · 금리',
  closeAt: '2027-01-31T00:00:00.000Z',
  scheduledOpenAt: '2026-12-08T00:00:00.000Z',
  scheduledAnnouncementAt: null,
  createdBy,
  requestedBy: PREPARER,
  requestedAt: '2026-12-08T00:01:00.000Z',
  liquidity: {
    version: 1,
    budgetCoin: '10000',
    maxLossCoin: '5000',
    b: 100,
    levels: 3,
    quantity: 10,
    safetyTicks: 1,
    m15Rules: false,
    supplyCaps: null,
    trialCap: null,
    reason: LIQUIDITY_REASON,
    ...liquidity,
  },
  sameConditionCount: 0,
});

const soon: AdminSeedOpeningCandidate = {
  id: SOON,
  slug: 'seed-soon',
  title: '곧 마감하는 시드',
  categoryName: '경제 · 금리',
  closeAt: '2026-12-09T00:00:00.000Z',
  scheduledAnnouncementAt: null,
  createdBy: OTHER,
  state: 'close_soon',
  missingItems: [],
};

const setting = (key: string, status: ReleaseSetting['status'], value: unknown): ReleaseSetting =>
  ({
    key,
    label: key,
    unit: null,
    description: '',
    valueSchema: {},
    status,
    value,
    updatedAt: null,
    updatedBy: null,
    approval: { kind: 'one_admin' },
    pendingRequest: null,
  }) as unknown as ReleaseSetting;

const settings: ReleaseSetting[] = [
  setting(ORDER_ACCEPTING_SETTING.key, 'test', true),
  setting(START_COIN_SETTING.key, 'undecided', null),
  setting(MARKET_LIQUIDITY_DEFAULT_SETTINGS.budgetCoin.key, 'test', '10000'),
];

const standard: LiquidityPreset = {
  id: 'standard',
  version: 3,
  name: '표준',
  standard: true,
  archived: false,
  createdAt: null,
  createdBy: null,
  reason: '출시 설정 표준값',
  settings: {
    budgetCoin: '10000',
    maxLossCoin: null,
    b: null,
    quantity: null,
    levels: null,
    safetyTicks: null,
    supplyCaps: null,
    trialCap: null,
  },
};

const treasury: AdminTreasury = {
  accountId: '1',
  status: 'ready',
  availableCoin: '20000',
  lockedCoin: '0',
  ledgerCoin: '20000',
  issuedCoin: '20000',
};

const categories: Category[] = [
  { id: 1, slug: 'economy', nameKo: '경제', sortOrder: 1, parentId: null },
  { id: 2, slug: 'economy-rates', nameKo: '금리', sortOrder: 1, parentId: 1 },
];

/**
 * The screen for `operator` on screen, with the summary, one batch's reviews and the lists; the
 * treasury as given (`null`: not read yet), and `prepare` for a state no seed reaches.
 */
const drawn = (
  operator: string | null,
  data: Summary | null = summary(),
  reviews: AdminSeedOpeningReview[] = [review(MARKET_A), review(MARKET_B, PREPARER)],
  options: { treasury?: AdminTreasury | null; prepare?: (queryClient: QueryClient) => void } = {},
) =>
  renderWithQueries(
    <AdminSeedOpening categoryId={undefined} />,
    [
      ...(operator === null
        ? []
        : [[ME_QUERY_KEY, { id: operator, profile: { role: 'admin' } } as Me] as const]),
      ...(data === null ? [] : [[seedOpeningSummaryKey(undefined), data] as const]),
      [seedOpeningCandidatesKey('close_soon', undefined), [soon]],
      [seedOpeningReviewsKey(BATCH), reviews],
      [['admin', 'release-settings', 'list'], settings],
      ...(operator === null ? [] : [[liquidityPresetsKey(operator), [standard]] as const]),
      ...(options.treasury === null
        ? []
        : [[treasuryBalanceKey, options.treasury ?? treasury] as const]),
      [CATEGORIES_QUERY_KEY, categories],
    ],
    options.prepare,
  );

/** A first read that failed, nothing held (no retry on mount, so it stays failed). */
const failedFirstRead = (queryKey: QueryKey) => (queryClient: QueryClient) => {
  queryClient.setQueryDefaults(queryKey, { retryOnMount: false });
  queryClient
    .getQueryCache()
    .build(queryClient, { queryKey })
    .setState({ status: 'error', error: new Error('503'), fetchStatus: 'idle' });
};

/** A read again that failed over the data held. */
const failedRefresh = (queryKey: QueryKey) => (queryClient: QueryClient) => {
  queryClient
    .getQueryCache()
    .find({ queryKey, exact: true })
    ?.setState({ status: 'error', error: new Error('503') });
};

const isOff = (html: string, testId: string) => {
  const element = byTestId(html, testId);
  expect(element, testId).toBeDefined();
  return Object.hasOwn(element?.attributes ?? {}, 'disabled');
};

/**
 * 시드 시장 일괄 개장 as drawn (ADR-0213, ADR-0227): the rules, the counts by state with the
 * excluded markets listed by why (never `no_approver`), what to check before opening, 1단계 일괄
 * 준비 and 2단계 일괄 승인 — the same for the batch's preparer as for any admin (ADR-0227: the
 * tool is one admin's), a market the admin on screen created marked as its own, a record the
 * single approval does not refuse (ADR-0219).
 */
describe('AdminSeedOpening', () => {
  it('draws the rules, the counts by state and the excluded markets by why', () => {
    const html = drawn(OTHER.id);
    const screen = byTestId(html, 'admin-seed-opening')?.text ?? '';
    expect(screen).toContain(copy.adminSeedOpening);
    expect(screen).toContain(copy.adminSeedOpeningRuleOneAdmin);
    expect(byTestId(html, 'seed-opening-count-eligible-value')?.text).toBe('3개');
    // `no_approver` is counted by no server since ADR-0227 and drawn nowhere.
    expect(byTestId(html, 'seed-opening-count-no_approver')).toBeUndefined();
    expect(screen).not.toContain(copy.adminSeedOpeningCountNoApprover);
    expect(byTestId(html, 'seed-opening-count-close_soon-value')?.text).toBe('1개');
    expect(byTestId(html, 'seed-opening-count-touched-value')?.text).toBe('0개');
    // Only the states with markets are listed, each market linked to its detail.
    expect(testIdsStartingWith(html, 'seed-opening-excluded-')).toEqual([
      'seed-opening-excluded-close_soon',
      `seed-opening-excluded-close_soon-${SOON}`,
    ]);
    expect(byTestId(html, 'seed-opening-excluded-close_soon')?.text).toContain(soon.title);
    expect(byTestId(html, `seed-opening-excluded-close_soon-${SOON}`)).toBeDefined();
    expect(byTestId(html, 'seed-opening-excluded-touched')).toBeUndefined();
    expect(byTestId(html, 'seed-opening-creators')?.text).toContain(`${OTHER.nickname} 3`);
  });

  it('shows the failed checks under the excluded market even before preparation', () => {
    const excluded: AdminSeedOpeningCandidate = {
      ...soon,
      id: MARKET_A,
      title: '확인이 필요한 시드',
      state: 'validation_warnings',
      warnings: [
        {
          check: 'sourceUnreachable',
          severity: 'warning',
          passed: false,
          details: ['primarySource', 'fallbackSources.0'],
        },
        { check: 'evidenceTimeMissing', severity: 'warning', passed: false, details: ['1'] },
        { check: 'similarMarkets', severity: 'warning', passed: false, details: [MARKET_B] },
        { check: 'claudeTitleMismatch', severity: 'warning', passed: false, details: [MARKET_A] },
      ],
    };
    const data = summary();
    data.counts.validationWarnings = 1;
    const html = drawn(OTHER.id, data, [], {
      prepare: (client) =>
        client.setQueryData(seedOpeningCandidatesKey('validation_warnings', undefined), [excluded]),
    });
    const text = byTestId(html, `seed-opening-excluded-validation_warnings-${MARKET_A}`)?.text;
    expect(text).toContain(excluded.title);
    expect(text).toContain(copy.validationCheckClaudeTitleMismatch);
    expect(text).toContain(`${copy.validationClaudeRun} ${MARKET_A}`);
    expect(text).toContain(copy.validationCheckSourceUnreachable);
    expect(text).toContain(copy.openItemPrimarySource);
    expect(text).toContain(`${copy.openItemFallbackSources} 1`);
    expect(text).toContain(`${copy.openItemBackgroundLinks} 2`);
    expect(text).not.toContain(copy.validationSourcePreviouslyChecked);
    expect(
      byTestId(html, `seed-opening-preview-${MARKET_A}-similar-${MARKET_B}`)?.attributes,
    ).toMatchObject({
      href: `/admin/markets/${MARKET_B}`,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    expect(byTestId(html, `seed-opening-excluded-close_soon-${SOON}`)?.text).not.toContain(
      copy.validationCheckSourceUnreachable,
    );
  });

  it('shows the release settings the open reads and the treasury, as they stand', () => {
    const html = drawn(OTHER.id);
    const order = byTestId(html, `seed-opening-readiness-${ORDER_ACCEPTING_SETTING.key}`);
    expect(order?.attributes['data-status']).toBe('test');
    expect(
      byTestId(html, `seed-opening-readiness-${START_COIN_SETTING.key}`)?.attributes['data-status'],
    ).toBe('undecided');
    expect(byTestId(html, 'seed-opening-readiness-treasury')?.text).toContain('20,000');
  });

  it('reads a treasury before its first issuance as empty: 금고 준비 전, and short of the need', () => {
    const html = drawn(OTHER.id, summary(), undefined, {
      treasury: {
        accountId: null,
        status: 'uninitialized',
        availableCoin: null,
        lockedCoin: null,
        ledgerCoin: null,
        issuedCoin: '0',
      },
    });
    expect(byTestId(html, 'seed-opening-readiness-treasury')?.text).toContain(
      copy.treasuryUninitialized,
    );
    expect(byTestId(html, 'seed-opening-treasury-need')?.text).toContain(
      copy.treasuryUninitialized,
    );
    expect(html).not.toContain(copy.adminSeedOpeningTreasuryUnknown);
    // 3 × 10,000 + 4,000 against nothing: the one state the warning matters most in.
    expect(byTestId(html, 'seed-opening-treasury-short')).toBeDefined();
  });

  it('holds a place for the treasury while it is read, and says it failed only when it did', () => {
    const reading = drawn(OTHER.id, summary(), undefined, { treasury: null });
    expect(testIdsStartingWith(reading, 'seed-opening-treasury-pending')).toHaveLength(2);
    expect(reading).not.toContain(copy.adminSeedOpeningTreasuryUnknown);
    expect(byTestId(reading, 'seed-opening-treasury-short')).toBeUndefined();
    const failed = drawn(OTHER.id, summary(), undefined, {
      treasury: null,
      prepare: failedFirstRead(treasuryBalanceKey),
    });
    expect(byTestId(failed, 'seed-opening-readiness-treasury')?.text).toContain(
      copy.adminSeedOpeningTreasuryUnknown,
    );
    expect(testIdsStartingWith(failed, 'seed-opening-treasury-pending')).toEqual([]);
  });

  it('keeps both steps drawn when the summary’s read again fails, under a notice', () => {
    const html = drawn(OTHER.id, summary(), undefined, {
      prepare: failedRefresh(seedOpeningSummaryKey(undefined)),
    });
    expect(byTestId(html, 'admin-seed-opening-stale')?.text).toBe(copy.adminMarketRefreshFailed);
    expect(byTestId(html, 'admin-seed-opening-error')).toBeUndefined();
    expect(byTestId(html, 'seed-opening-count-eligible-value')?.text).toBe('3개');
    expect(byTestId(html, 'seed-opening-prepare')).toBeDefined();
    expect(byTestId(html, 'seed-opening-approve')).toBeDefined();
    // Its first read failing, nothing to show: the error and 다시 시도 alone.
    const none = drawn(OTHER.id, null, undefined, {
      prepare: failedFirstRead(seedOpeningSummaryKey(undefined)),
    });
    expect(byTestId(none, 'admin-seed-opening-error')).toBeDefined();
    expect(byTestId(none, 'seed-opening-prepare')).toBeUndefined();
    expect(byTestId(none, 'admin-seed-opening-stale')).toBeUndefined();
  });

  it('prepares the eligible markets, the treasury the approval needs beside what it holds', () => {
    const html = drawn(OTHER.id);
    expect(byTestId(html, 'seed-opening-prepare-submit')?.text).toBe('3개 일괄 준비');
    // The liquidity budget pre-filled from its 표준값: 3 × 10,000 + 4,000.
    expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('10000');
    expect(byTestId(html, 'seed-opening-treasury-need')?.text).toContain('34,000');
    // 20,000 held: short of it.
    expect(byTestId(html, 'seed-opening-treasury-short')).toBeDefined();
    // Off until the reason is typed and the other fields are whole.
    expect(isOff(html, 'seed-opening-prepare-submit')).toBe(true);
    // #410 (ADR-0232; ADR-0215 I-13 2): the 'M15 운영 규칙' 표시 waits for the admin to check it.
    expect(byTestId(html, 'seed-opening-prepare-m15-rules')?.attributes['data-state']).toBe(
      'unchecked',
    );
    // Its own hint: once prepared, a batch market takes no new liquidity version (ADR-0232 I-1).
    expect(byTestId(html, 'seed-opening-prepare-m15-rules-hint')?.text).toBe(
      copy.adminSeedOpeningM15RulesHint,
    );
    expect(html).not.toContain(copy.marketLiquidityM15RulesHint);
    // #411 (ADR-0235): the 공급 상한 hint only once the 표시 is checked (e2e seed-opening checks it).
    expect(byTestId(html, 'seed-opening-prepare-supply-caps-hint')).toBeUndefined();
  });

  it('never fills the bulk form from unlabelled standard values after a failed read', () => {
    const html = drawn(OTHER.id, summary(), undefined, {
      prepare: failedRefresh(['admin', 'release-settings', 'list']),
    });
    expect(html).toContain(copy.marketLiquidityDefaultsFailed);
    expect(byTestId(html, 'market-liquidity-defaults-retry')?.text).toBe(copy.retry);
    expect(byTestId(html, 'seed-opening-preset-refresh')?.text).toBe(copy.liquidityPresetRefresh);
    expect(html).toContain(copy.marketLiquidityDefaultsManual);
    expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('');
    expect(isOff(html, 'seed-opening-prepare-submit')).toBe(true);
  });

  it('discards preparation on a same-account role change with a successful preset read', () => {
    const html = drawn(OTHER.id, summary(), undefined, {
      prepare: (client) =>
        client.setQueryData(ME_QUERY_KEY, { id: OTHER.id, profile: { role: 'user' } }),
    });
    expect(html).toContain(copy.adminOnly);
    expect(byTestId(html, 'seed-opening-preset')).toBeUndefined();
    expect(byTestId(html, 'market-liquidity-input-budgetCoin')).toBeUndefined();
  });

  it('refreshes the active preset once through the common admin invalidation, even for stale rows', async () => {
    const client = new QueryClient();
    const key = liquidityPresetsKey(OTHER.id);
    const read = vi.fn(() => Promise.resolve([standard]));
    client.setQueryData(key, [standard]);
    const observer = new QueryObserver(client, {
      queryKey: key,
      staleTime: Infinity,
      queryFn: read,
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      expect(read).not.toHaveBeenCalled();
      await invalidateAfterSeedOpening(client);
      expect(read).toHaveBeenCalledOnce();
      const prepare = readFileSync(new URL('./seed-opening-prepare.tsx', import.meta.url), 'utf8');
      expect(prepare.match(/invalidateAfterSeedOpening\(queryClient\)/g)).toHaveLength(1);
      expect(prepare).not.toContain('liquidityPresetsKey');
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it('discards preparation on a denied list refresh under the same account', () => {
    const html = drawn(OTHER.id, summary(), undefined, {
      prepare: (client) =>
        client
          .getQueryCache()
          .find({
            queryKey: liquidityPresetsKey(OTHER.id),
            exact: true,
          })
          ?.setState({
            status: 'error',
            error: new ApiError(403, { code: 'FORBIDDEN', message: 'no longer an admin' }),
          }),
    });
    expect(html).toContain(copy.adminOnly);
    expect(byTestId(html, 'seed-opening-preset')).toBeUndefined();
    expect(byTestId(html, 'seed-opening-prepare-submit')).toBeUndefined();
  });

  it('uses the pinned standard for the first batch even when the release list has older suggestions', () => {
    const html = drawn(OTHER.id, summary(), undefined, {
      prepare: (client) =>
        client.setQueryData(liquidityPresetsKey(OTHER.id), [
          {
            ...standard,
            version: 4,
            settings: { ...standard.settings, budgetCoin: null, quantity: 8 },
          },
        ]),
    });
    expect(byTestId(html, 'market-liquidity-input-budgetCoin')?.attributes.value).toBe('');
    expect(byTestId(html, 'market-liquidity-default-budgetCoin')).toBeUndefined();
    expect(byTestId(html, 'market-liquidity-input-quantity')?.attributes.value).toBe('8');
    expect(byTestId(html, 'seed-opening-treasury-short')).toBeUndefined();
    expect(isOff(html, 'seed-opening-prepare-submit')).toBe(true);
  });

  it('waits for `GET /me` before anything can be pressed', () => {
    const html = drawn(null);
    expect(isOff(html, 'seed-opening-prepare-submit')).toBe(true);
    expect(isOff(html, 'seed-opening-approve-submit')).toBe(true);
  });

  it('lists the batch’s pending reviews and marks a market the admin on screen created', () => {
    const html = drawn(OTHER.id);
    expect(byTestId(html, 'seed-opening-batch')?.text).toContain('검수 대기 2개');
    expect(byTestId(html, 'seed-opening-batch-counts')?.text).toContain('검수 대기 2');
    expect(byTestId(html, `seed-opening-review-${MARKET_A}`)?.attributes['data-own']).toBe('true');
    expect(byTestId(html, `seed-opening-review-${MARKET_B}`)?.attributes['data-own']).toBe(
      undefined,
    );
    expect(byTestId(html, `seed-opening-review-${MARKET_A}`)?.text).toContain(
      copy.adminSeedOpeningOwnMarket,
    );
    // The button waits only for the checklist and the reason.
    expect(byTestId(html, 'seed-opening-approve-submit')?.text).toBe('2개 일괄 승인');
  });

  it('draws the batch for its preparer as for any admin: the approval its own to make (ADR-0227)', () => {
    const preparer = drawn(PREPARER.id);
    const other = drawn(OTHER.id);
    // No notice sends the preparer to another admin; the button is the same one, waiting for the
    // checklist and the reason alone, and drawn alike for both.
    expect(byTestId(preparer, 'seed-opening-approve-submit')?.text).toBe('2개 일괄 승인');
    expect(isOff(preparer, 'seed-opening-approve-submit')).toBe(
      isOff(other, 'seed-opening-approve-submit'),
    );
    expect(byTestId(preparer, 'admin-seed-opening')?.text).not.toContain('다른 관리자가 승인');
    const html = preparer;
    // Each row marks the markets the preparer created alone, never every one it submitted: the
    // batch's '준비한 관리자' says who submitted them.
    expect(byTestId(html, `seed-opening-review-${MARKET_A}`)?.attributes['data-own']).toBe(
      undefined,
    );
    expect(byTestId(html, `seed-opening-review-${MARKET_A}`)?.text).not.toContain(
      copy.adminSeedOpeningOwnMarket,
    );
    expect(byTestId(html, `seed-opening-review-${MARKET_B}`)?.attributes['data-own']).toBe('true');
  });

  it('compares a pinned version to its preset, even if the release standards later changed', () => {
    const preset = { id: MARKET_B, version: 7, name: '소규모 시장', deviated: false };
    const html = drawn(OTHER.id, summary(), [
      review(MARKET_A, PREPARER, { preset, budgetCoin: '18000' }),
      review(MARKET_B, PREPARER, { preset: { ...preset, deviated: true } }),
    ]);
    expect(byTestId(html, `seed-opening-review-${MARKET_A}-preset`)?.text).toContain('소규모 시장');
    expect(byTestId(html, `seed-opening-review-${MARKET_A}-off-default`)).toBeUndefined();
    expect(byTestId(html, `seed-opening-review-${MARKET_A}-preset-warning`)).toBeUndefined();
    expect(byTestId(html, `seed-opening-review-${MARKET_B}-preset-warning`)?.text).toBe(
      copy.liquidityPresetWarning,
    );
    expect(byTestId(html, `seed-opening-review-${MARKET_B}-liquidity`)?.text).toContain(
      LIQUIDITY_REASON,
    );
  });

  it('shows the whole liquidity version each review pins, and a value off its 표준값', () => {
    const html = drawn(OTHER.id, summary(), [
      review(MARKET_A),
      review(MARKET_B, PREPARER, { version: 2, budgetCoin: '12000', b: 0.5 }),
    ]);
    const same = byTestId(html, `seed-opening-review-${MARKET_A}-liquidity`)?.text ?? '';
    expect(same).toContain(fillText(copy.adminSeedOpeningLiquidityVersion, { n: 1 }));
    expect(same).toContain('A 10,000 Coin · L 5,000 Coin');
    expect(same).toContain('b 100 · 호가 단계 3 · 기본 물량 10 · 안전 간격 1');
    expect(same).toContain(
      fillText(copy.adminSeedOpeningLiquidityReason, { reason: LIQUIDITY_REASON }),
    );
    // The budget's 표준값 is 10,000 (the settings drawn): this one is on it.
    expect(byTestId(html, `seed-opening-review-${MARKET_A}-off-default`)).toBeUndefined();
    const off = byTestId(html, `seed-opening-review-${MARKET_B}-liquidity`)?.text ?? '';
    expect(off).toContain(fillText(copy.adminSeedOpeningLiquidityVersion, { n: 2 }));
    expect(off).toContain('A 12,000 Coin · L 5,000 Coin');
    expect(off).toContain('b 0.5 ·');
    // Each version's 'M15 운영 규칙' 표시 (#410, ADR-0232).
    expect(byTestId(html, `seed-opening-review-${MARKET_A}-m15-rules`)?.text).toBe(
      `${copy.marketLiquidityM15Rules}: ${copy.marketLiquidityM15RulesOff}`,
    );
    expect(
      byTestId(
        drawn(OTHER.id, summary(), [review(MARKET_A, OTHER, { m15Rules: true })]),
        `seed-opening-review-${MARKET_A}-m15-rules`,
      )?.text,
    ).toBe(`${copy.marketLiquidityM15Rules}: ${copy.marketLiquidityM15RulesOn}`);
    // b has no 표준값 among the settings drawn, so only the budget is pointed out.
    expect(byTestId(html, `seed-opening-review-${MARKET_B}-off-default`)?.text).toBe(
      fillText(copy.adminSeedOpeningLiquidityOffDefault, { fields: LIQUIDITY_LABEL.budgetCoin }),
    );
  });

  it('shows each marked review’s 공급 상한 as the bot uses it, and no row on an unmarked one (#411)', () => {
    const UNMARKED = 'dddddddd-0000-4000-8000-000000000004';
    const caps = { increaseQty: 20, decreaseQty: 100 };
    const html = drawn(OTHER.id, summary(), [
      review(MARKET_A, OTHER, { m15Rules: true, quantity: 20, supplyCaps: caps, trialCap: 5 }),
      review(MARKET_B, PREPARER, { m15Rules: true, quantity: 10, supplyCaps: caps }),
      review(SOON, OTHER, { m15Rules: true }),
      review(UNMARKED),
    ]);
    const row = (id: string) => byTestId(html, `seed-opening-review-${id}-supply-caps`)?.text;
    expect(row(MARKET_A)).toBe(
      `${copy.marketLiquiditySupplyCaps}: YES·NO 쪽마다 위험 증가 20계약 · 위험 감소 100계약, 호가 단계 제한 없음`,
    );
    // 기본 물량 10 below the recorded 20: the bot posts at most 10 (ADR-0215 I-4 4).
    expect(row(MARKET_B)).toBe(
      `${copy.marketLiquiditySupplyCaps}: YES·NO 쪽마다 위험 증가 10계약 · 위험 감소 100계약, 호가 단계 제한 없음 (위험 증가는 기본 물량까지 — 적힌 상한 20계약)`,
    );
    // Marked while either standard value was 미정: none, today's plan.
    expect(row(SOON)).toBe(
      `${copy.marketLiquiditySupplyCaps}: ${copy.marketLiquiditySupplyCapsNone}`,
    );
    expect(byTestId(html, `seed-opening-review-${UNMARKED}-m15-rules`)).toBeDefined();
    expect(row(UNMARKED)).toBeUndefined();
    const trial = (id: string) => byTestId(html, `seed-opening-review-${id}-trial-cap`)?.text;
    expect(trial(MARKET_A)).toContain('승인 1회당 5계약');
    expect(trial(MARKET_B)).toContain(copy.marketLiquidityTrialCapNone);
    expect(trial(UNMARKED)).toBeUndefined();
  });

  it('keeps the reviews drawn under a notice when their read again fails', () => {
    const html = drawn(OTHER.id, summary(), undefined, {
      prepare: failedRefresh(seedOpeningReviewsKey(BATCH)),
    });
    expect(byTestId(html, 'seed-opening-reviews-stale')?.text).toBe(copy.adminMarketRefreshFailed);
    expect(byTestId(html, 'seed-opening-reviews-failed')).toBeUndefined();
    // What the button counts is what the table shows.
    expect(byTestId(html, `seed-opening-review-${MARKET_A}`)).toBeDefined();
    expect(byTestId(html, `seed-opening-review-${MARKET_B}`)).toBeDefined();
    expect(byTestId(html, 'seed-opening-approve-submit')?.text).toBe('2개 일괄 승인');
    // Its first read failing, nothing to show or send: the failure alone, the button off.
    const none = drawn(OTHER.id, summary(), undefined, {
      prepare: (queryClient) => {
        queryClient.removeQueries({ queryKey: seedOpeningReviewsKey(BATCH), exact: true });
        failedFirstRead(seedOpeningReviewsKey(BATCH))(queryClient);
      },
    });
    expect(byTestId(none, 'seed-opening-reviews-failed')?.text).toBe(
      copy.adminSeedOpeningReviewsFailed,
    );
    expect(byTestId(none, 'seed-opening-reviews-stale')).toBeUndefined();
    expect(testIdsStartingWith(none, `seed-opening-review-${MARKET_A}`)).toEqual([]);
    expect(byTestId(none, 'seed-opening-approve-submit')?.text).toBe('0개 일괄 승인');
    expect(isOff(none, 'seed-opening-approve-submit')).toBe(true);
  });

  it('names approved markets waiting for the loss budget in the batch and its results (#415)', () => {
    const waiting = [{ reason: 'loss_budget', count: 3 }];
    const html = drawn(OTHER.id, summary({ batches: [batch({ approved: 3, waiting })] }));
    expect(byTestId(html, 'seed-opening-batch-waiting')?.text).toContain(
      `${copy.openHoldLossBudget} 3`,
    );
    expect(html).toContain('관리자가 검토하고 예산을 늘려야');
    expect(
      renderWithQueries(
        <SeedOpeningApproveReason
          result={{
            marketId: MARKET_A,
            outcome: 'scheduled',
            waitReason: 'loss_budget',
            error: null,
          }}
        />,
      ),
    ).toContain(copy.openHoldLossBudget);
  });

  it('shows the latest batch with a review waiting first, and says when there is none', () => {
    const html = drawn(
      OTHER.id,
      summary({
        batches: [batch({ batchId: OLD_BATCH, pending: 0, approved: 3, opened: 3 }), batch()],
      }),
    );
    expect(html).toMatch(new RegExp(`<option value="${BATCH}" selected=""`));
    expect(html).not.toMatch(new RegExp(`<option value="${OLD_BATCH}" selected=""`));
    const none = drawn(OTHER.id, summary({ batches: [] }));
    expect(byTestId(none, 'seed-opening-batch-none')?.text).toBe(copy.adminSeedOpeningBatchNone);
    expect(byTestId(none, 'seed-opening-approve-submit')).toBeUndefined();
  });
});

/**
 * The two selects a run holds still: Chakra's select takes its disabled state from the Field
 * around it before its own `disabled`, so the flag must be on the Field for the `<select>` to be
 * off — a category or a batch changed mid-run would take the run's progress and 멈추기 off screen.
 */
describe('the selects while a step runs', () => {
  it('turns the category select off while either step runs', () => {
    const drawnFilter = (disabled: boolean) =>
      renderWithQueries(<CategoryFilter categoryId={undefined} disabled={disabled} />, [
        [CATEGORIES_QUERY_KEY, categories],
      ]);
    expect(isOff(drawnFilter(true), 'seed-opening-category')).toBe(true);
    expect(isOff(drawnFilter(false), 'seed-opening-category')).toBe(false);
  });

  it('turns the batch select off while an approval runs', () => {
    const drawnSelect = (disabled: boolean) =>
      renderWithQueries(
        <BatchSelect batches={[batch()]} batchId={BATCH} disabled={disabled} onPick={() => {}} />,
      );
    expect(isOff(drawnSelect(true), 'seed-opening-batch')).toBe(true);
    expect(isOff(drawnSelect(false), 'seed-opening-batch')).toBe(false);
  });
});

describe('SeedOpeningPrepareReason', () => {
  const result: SeedOpeningPrepareResult = {
    marketId: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
    outcome: 'skipped',
    requestId: null,
    reason: 'validation_warnings',
    missingItems: [],
    error: null,
  };
  it('shows the live warning details and preserves the results when inspecting another market', () => {
    const candidate = 'a1b2c3d4-0000-4000-8000-000000000001';
    const html = renderWithQueries(
      <SeedOpeningPrepareReason
        result={{
          ...result,
          warnings: [
            {
              check: 'sourceUnreachable',
              severity: 'warning',
              passed: false,
              details: [
                'primarySource',
                'fallbackSources.1',
                'backgroundLinks.0',
                'https://hidden.invalid',
              ],
            },
            { check: 'similarMarkets', severity: 'warning', passed: false, details: [candidate] },
            {
              check: 'claudeAllegationAsFact',
              severity: 'warning',
              passed: false,
              details: [MARKET_B],
            },
            { check: 'evidenceTimeMissing', severity: 'warning', passed: false, details: ['1'] },
            {
              check: 'scheduleConflict',
              severity: 'warning',
              passed: false,
              details: ['closeAfterDeadline'],
            },
            { check: 'titleComparison', severity: 'warning', passed: true, details: [] },
          ],
        }}
      />,
    );
    for (const text of [
      copy.adminSeedOpeningSkipValidationWarnings,
      copy.validationCheckClaudeAllegationAsFact,
      copy.validationCheckSourceUnreachable,
      copy.openItemPrimarySource,
      `${copy.openItemFallbackSources} 2`,
      `${copy.openItemBackgroundLinks} 1`,
      `${copy.openItemBackgroundLinks} 2`,
      copy.validationCloseAfterDeadline,
    ])
      expect(html).toContain(text);
    expect(html).not.toContain(copy.validationSourcePreviouslyChecked);
    expect(html).not.toContain(copy.validationCheckTitleComparison);
    expect(html).not.toContain('hidden.invalid');
    expect(
      byTestId(html, `seed-opening-prepare-${result.marketId}-similar-${candidate}`)?.attributes,
    ).toMatchObject({
      href: `/admin/markets/${candidate}`,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
  });

  it('retains the explanation for older answers with no warning details', () => {
    expect(renderWithQueries(<SeedOpeningPrepareReason result={result} />)).toContain(
      copy.adminSeedOpeningSkipValidationWarnings,
    );
  });
});

describe('SeedOpeningApproveReason', () => {
  const result: SeedOpeningApproveResult = {
    marketId: MARKET_A,
    outcome: 'refused',
    waitReason: null,
    error: {
      code: 'VALIDATION_ERROR',
      field: 'warningReason',
      reason: 'required while the version has warnings',
      missingItems: [],
    },
  };

  it('names the findings that blocked approval even when submission passed', () => {
    const html = renderWithQueries(
      <SeedOpeningApproveReason
        result={{
          ...result,
          warnings: [
            {
              check: 'sourceUnreachable',
              severity: 'warning',
              passed: false,
              details: ['fallbackSources.1', 'backgroundLinks.0', 'https://hidden.invalid'],
            },
            { check: 'similarMarkets', severity: 'warning', passed: false, details: [MARKET_B] },
            { check: 'claudeResultKnown', severity: 'warning', passed: false, details: [MARKET_A] },
            { check: 'titleComparison', severity: 'warning', passed: true, details: [] },
          ],
        }}
      />,
    );
    expect(html).toContain(copy.adminSeedOpeningValidationWarnings);
    expect(html).toContain(copy.validationCheckClaudeResultKnown);
    expect(html).toContain(`${copy.validationClaudeRun} ${MARKET_A}`);
    const prefix = `seed-opening-approve-${MARKET_A}`;
    const source = byTestId(html, `${prefix}-check-sourceUnreachable`)?.text;
    expect(source).toContain(copy.validationCheckSourceUnreachable);
    expect(source).toContain(`${copy.openItemFallbackSources} 2`);
    expect(source).toContain(`${copy.openItemBackgroundLinks} 1`);
    expect(html).not.toContain('hidden.invalid');
    expect(html).not.toContain(copy.validationSourcePreviouslyChecked);
    expect(html).not.toContain(copy.validationCheckTitleComparison);
    expect(byTestId(html, `${prefix}-similar-${MARKET_B}`)?.attributes).toMatchObject({
      href: `/admin/markets/${MARKET_B}`,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
  });

  it('keeps the original refusal or waiting text without live warnings', () => {
    expect(renderWithQueries(<SeedOpeningApproveReason result={result} />)).toContain(
      copy.adminSeedOpeningValidationWarnings,
    );
    expect(
      renderWithQueries(
        <SeedOpeningApproveReason
          result={{ ...result, outcome: 'scheduled', waitReason: 'not_due', error: null }}
        />,
      ),
    ).toContain(copy.adminSeedOpeningWaitNotDue);
  });
});

describe('SeedOpeningRunProgress', () => {
  const view = (over: Partial<SeedOpeningRunView>): SeedOpeningRunView => ({
    done: 25,
    total: 60,
    phase: 'sending',
    waitMs: null,
    failure: null,
    ...over,
  });
  const drawnRun = (run: SeedOpeningRunView, resume = true) =>
    renderWithQueries(
      <SeedOpeningRunProgress
        testId="run"
        run={run}
        stopping={false}
        onStop={() => {}}
        onResume={resume ? () => {} : null}
      >
        {null}
      </SeedOpeningRunProgress>,
    );

  it('counts what was answered and offers 멈추기 while it goes', () => {
    const html = drawnRun(view({}));
    expect(byTestId(html, 'run-progress')?.text).toBe('25/60개 처리');
    expect(byTestId(html, 'run-stop')?.text).toBe(copy.adminSeedOpeningStop);
    expect(byTestId(html, 'run-resume')).toBeUndefined();
  });

  it('says a 429’s wait, which the run goes on after', () => {
    const html = drawnRun(view({ phase: 'waiting', waitMs: 12_000 }));
    expect(byTestId(html, 'run-waiting')?.text).toBe('요청이 많아 12초 뒤에 이어서 보냅니다.');
    expect(byTestId(html, 'run-stop')).toBeDefined();
  });

  it('says why a run ended, with 이어서 보내기 when markets are left', () => {
    const failed = drawnRun(view({ phase: 'failed', failure: copy.adminOnly }));
    expect(byTestId(failed, 'run-failed')?.text).toContain(copy.adminOnly);
    expect(byTestId(failed, 'run-failed')?.attributes.role).toBe('alert');
    expect(byTestId(failed, 'run-resume')?.text).toBe(copy.adminSeedOpeningResume);
    expect(byTestId(failed, 'run-stop')).toBeUndefined();
    const stopped = drawnRun(view({ phase: 'stopped' }));
    expect(byTestId(stopped, 'run-stopped')?.text).toBe(copy.adminSeedOpeningStopped);
    const done = drawnRun(view({ phase: 'done', done: 60 }), false);
    expect(byTestId(done, 'run-done')?.text).toBe(copy.adminSeedOpeningRunDone);
    expect(byTestId(done, 'run-resume')).toBeUndefined();
    const nothing = drawnRun(view({ phase: 'done', done: 0, total: 0 }), false);
    expect(byTestId(nothing, 'run-done')?.text).toBe(copy.adminSeedOpeningNothing);
  });

  it('promises 이어서 보내기 on a stop only when markets are left to send', () => {
    const left = drawnRun(view({ phase: 'stopped' }));
    expect(byTestId(left, 'run-stopped')?.text).toBe(copy.adminSeedOpeningStopped);
    expect(byTestId(left, 'run-resume')?.text).toBe(copy.adminSeedOpeningResume);
    const none = drawnRun(view({ phase: 'stopped', done: 0, total: 0 }), false);
    expect(byTestId(none, 'run-stopped')?.text).toBe(copy.adminSeedOpeningStoppedEnd);
    expect(byTestId(none, 'run-resume')).toBeUndefined();
  });

  it('keeps the bar busy only while a run goes without its whole', () => {
    const busy = (html: string) => html.includes('data-state="indeterminate"');
    expect(busy(drawnRun(view({ phase: 'listing', done: 0, total: 0 })))).toBe(true);
    expect(busy(drawnRun(view({ phase: 'sending' })))).toBe(false);
    expect(busy(drawnRun(view({ phase: 'stopped', done: 0, total: 0 }), false))).toBe(false);
    expect(busy(drawnRun(view({ phase: 'failed', done: 0, total: 0 }), false))).toBe(false);
    expect(busy(drawnRun(view({ phase: 'done', done: 0, total: 0 }), false))).toBe(false);
  });
});
