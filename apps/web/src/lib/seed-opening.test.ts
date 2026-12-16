import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import {
  MARKET_LIQUIDITY_DEFAULT_SETTINGS,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING,
  MARKET_MAKER_STAGE_SETTINGS,
  ORDER_ACCEPTING_SETTING,
  SEED_OPENING_NOT_IN_BATCH,
  SEED_OPENING_OTHER_ADMIN_BATCH,
  SEED_OPENING_STATES,
  SEMANTIC_REVIEW_PENDING,
  START_COIN_SETTING,
} from '@buddha/shared';
import {
  ApiError,
  type AdminSeedOpeningBatch,
  type AdminTreasury,
  type ReleaseSetting,
  type SeedOpeningApproveResult,
  type SeedOpeningPrepareResult,
} from './api';
import { reviewFailure } from './market-review';
import {
  SEED_OPENING_PREPARE_CONFIRMATION,
  SEED_OPENING_RATE_LIMIT_DEFAULT_WAIT_MS,
  SEED_OPENING_READINESS_KEYS,
  SEED_OPENING_SHOWN_STATES,
  SEED_OPENING_STATE_LABEL,
  seedOpeningReserve,
  approveEndToast,
  approveResultsLeft,
  chunk,
  defaultBatchId,
  defaultOpenAtLocal,
  fillText,
  liquidityOffDefaults,
  prepareEndToast,
  rateLimitWaitMs,
  requiredTreasury,
  retryOnRateLimit,
  runChunks,
  seedOpeningCategoryOf,
  seedOpeningPrepareDraft,
  seedOpeningRefusalText,
  seedOpeningRunFailure,
  seedOpeningSkipText,
  seedOpeningTreasuryAvailable,
  seedOpeningWaitText,
  summarizeApprove,
  summarizePrepare,
  waitOrStop,
} from './seed-opening';

const limited = (retryAfterSeconds?: unknown) =>
  new ApiError(429, {
    code: 'RATE_LIMITED',
    message: 'Too many requests',
    ...(retryAfterSeconds === undefined ? {} : { details: { retryAfterSeconds } }),
  });
const refused = (status: number, code: string, details?: unknown) =>
  new ApiError(status, { code, message: 'refused', details } as ConstructorParameters<
    typeof ApiError
  >[1]);
const noSleep = vi.fn(async () => {});
const liquidity = {
  budgetCoin: '10000',
  maxLossCoin: '5000',
  b: '100',
  levels: '3',
  quantity: '10',
  safetyTicks: '1',
};
const batch = (over: Partial<AdminSeedOpeningBatch>): AdminSeedOpeningBatch => ({
  batchId: '00000000-0000-4000-8000-000000000001',
  preparedBy: { id: '7', nickname: '관리자A' },
  firstPreparedAt: '2026-12-08T00:00:00.000Z',
  lastPreparedAt: '2026-12-08T00:01:00.000Z',
  pending: 0,
  approved: 0,
  rejected: 0,
  retracted: 0,
  opened: 0,
  waiting: [],
  ...over,
});

describe('시드 시장 일괄 개장 (ADR-0213)', () => {
  it('narrows to a positive whole category id, or to none', () => {
    expect(seedOpeningCategoryOf('12')).toBe(12);
    expect(seedOpeningCategoryOf(['3', '4'])).toBe(3);
    for (const value of [undefined, '', '0', '-1', '1.5', 'abc', '1234567890']) {
      expect(seedOpeningCategoryOf(value), String(value)).toBeUndefined();
    }
  });

  it('fills a copy template, numbers in Korean grouping', () => {
    expect(fillText(copy.adminSeedOpeningPrepare, { n: 1234 })).toBe('1,234개 일괄 준비');
    expect(fillText(copy.adminSeedOpeningProgress, { done: 25, total: 499 })).toBe('25/499개 처리');
  });

  it('cuts a list into runs of the chunk size, in order', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 25)).toEqual([]);
  });

  it('lists the release settings the open and the trading after it read', () => {
    expect(SEED_OPENING_READINESS_KEYS).toContain(ORDER_ACCEPTING_SETTING.key);
    expect(SEED_OPENING_READINESS_KEYS).toContain(START_COIN_SETTING.key);
    expect(new Set(SEED_OPENING_READINESS_KEYS).size).toBe(SEED_OPENING_READINESS_KEYS.length);
    // Of the market maker keys, only the three risk stages whose 미정 holds the bot (ADR-0124
    // 결정 4): a 미정 M15 key is never shown as missing (#410, ADR-0232 결정 6).
    expect(
      SEED_OPENING_READINESS_KEYS.filter((key) => /^(market_maker|realtime)\./.test(key)),
    ).toEqual(MARKET_MAKER_STAGE_SETTINGS.map((definition) => definition.key));
  });

  it('sums the treasury the approval needs: the budgets and the 예비분 after them', () => {
    const demo = seedOpeningReserve(false, []);
    expect(demo).toBe(4_000n);
    expect(requiredTreasury(472, 10_000n, demo)).toBe(4_724_000n);
    expect(requiredTreasury(0, 10_000n, demo)).toBe(0n);
    expect(seedOpeningReserve(false, undefined)).toBe(10_000n);
    expect(requiredTreasury(1, 40_000n, seedOpeningReserve(true, []))).toBe(50_000n);
    for (const { key } of [
      MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING,
      MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING,
    ]) {
      expect(seedOpeningReserve(false, [{ key, status: 'undecided' }])).toBe(demo);
      for (const status of ['test', 'proposal', 'approved'] as const) {
        expect(seedOpeningReserve(false, [{ key, status }])).toBe(10_000n);
      }
    }
  });

  describe('the prepare form', () => {
    it('starts on now, floored to the minute, in KST', () => {
      expect(defaultOpenAtLocal(Date.parse('2026-12-08T03:04:59.999Z'))).toBe('2026-12-08T12:04');
    });

    it('is ready once the open time, the liquidity and the reason are whole', () => {
      const ready = seedOpeningPrepareDraft('2026-12-10T09:00', liquidity, '  시드 일괄 개장 ');
      expect(ready.ready).toBe(true);
      expect(ready.scheduledOpenAt).toBe('2026-12-10T00:00:00.000Z');
      expect(ready.reason).toBe('시드 일괄 개장');
      expect(ready.liquidity.settings).toEqual({
        budgetCoin: '10000',
        maxLossCoin: '5000',
        b: 100,
        levels: 3,
        quantity: 10,
        safetyTicks: 1,
      });
      const blank = seedOpeningPrepareDraft('', liquidity, '사유');
      expect(blank.ready).toBe(false);
      expect(blank.openAtError).toBe(copy.errMarketReviewRescheduleTime);
      expect(seedOpeningPrepareDraft('2026-12-10T09:00', liquidity, '   ').reasonError).toBe(
        copy.errMarketReviewReason,
      );
      const short = seedOpeningPrepareDraft('2026-12-10T09:00', { ...liquidity, b: '' }, '사유');
      expect(short.ready).toBe(false);
      expect(short.liquidity.settings).toBeNull();
    });

    it('asks for its phrase as it is', () => {
      expect(SEED_OPENING_PREPARE_CONFIRMATION).toBe('일괄 준비');
      expect(copy.adminSeedOpeningConfirmationHint).toContain(SEED_OPENING_PREPARE_CONFIRMATION);
    });
  });

  describe('the chunked run', () => {
    it('waits a 429 out at its retryAfterSeconds, or a few seconds when it names none', () => {
      expect(rateLimitWaitMs(limited(12))).toBe(12_000);
      expect(rateLimitWaitMs(limited(0.2))).toBe(200);
      expect(rateLimitWaitMs(limited())).toBe(SEED_OPENING_RATE_LIMIT_DEFAULT_WAIT_MS);
      expect(rateLimitWaitMs(limited('soon'))).toBe(SEED_OPENING_RATE_LIMIT_DEFAULT_WAIT_MS);
      // Any other refusal ends the run.
      expect(rateLimitWaitMs(refused(400, 'VALIDATION_ERROR'))).toBeUndefined();
      expect(rateLimitWaitMs(refused(429, 'WRITE_LIMITED'))).toBeUndefined();
      expect(rateLimitWaitMs(new Error('offline'))).toBeUndefined();
    });

    it('sends every chunk in order, one after another, and says where the next starts', async () => {
      const sent: number[][] = [];
      const seen: [number[], number][] = [];
      const end = await runChunks({
        items: [1, 2, 3, 4, 5],
        size: 2,
        send: (run) => {
          sent.push(run);
          return Promise.resolve(run.map((item) => item * 10));
        },
        onResults: (results, next) => seen.push([results, next]),
        stopped: () => false,
      });
      expect(end).toEqual({ kind: 'done', next: 5 });
      expect(sent).toEqual([[1, 2], [3, 4], [5]]);
      expect(seen).toEqual([
        [[10, 20], 2],
        [[30, 40], 4],
        [[50], 5],
      ]);
    });

    it('waits a 429 out and sends the same chunk again: the run goes on', async () => {
      const waits: (number | null)[] = [];
      const sleep = vi.fn((_ms: number, _stopped: () => boolean) => Promise.resolve());
      let calls = 0;
      const send = vi.fn((run: number[]) => {
        calls += 1;
        return calls === 2 ? Promise.reject(limited(7)) : Promise.resolve(run);
      });
      const end = await runChunks({
        items: [1, 2, 3],
        size: 1,
        send,
        onResults: () => {},
        onWait: (ms) => waits.push(ms),
        stopped: () => false,
        sleep,
      });
      expect(end).toEqual({ kind: 'done', next: 3 });
      expect(send.mock.calls.map(([run]) => run)).toEqual([[1], [2], [2], [3]]);
      expect(sleep).toHaveBeenCalledTimes(1);
      expect(sleep.mock.calls[0]?.[0]).toBe(7_000);
      expect(waits).toEqual([7_000, null]);
    });

    it('ends at any other refusal of a whole request, the chunks before it done', async () => {
      const error = refused(403, 'FORBIDDEN');
      const results: number[] = [];
      const end = await runChunks({
        items: [1, 2, 3, 4],
        size: 2,
        send: (run) => (run[0] === 3 ? Promise.reject(error) : Promise.resolve(run)),
        onResults: (answered) => results.push(...answered),
        stopped: () => false,
        sleep: noSleep,
      });
      expect(end).toEqual({ kind: 'failed', next: 2, error });
      expect(results).toEqual([1, 2]);
      // A later run goes on from there.
      const rest = await runChunks({
        items: [1, 2, 3, 4],
        from: end.next,
        size: 2,
        send: (run) => Promise.resolve(run),
        onResults: (answered) => results.push(...answered),
        stopped: () => false,
      });
      expect(rest).toEqual({ kind: 'done', next: 4 });
      expect(results).toEqual([1, 2, 3, 4]);
    });

    it('stops before the next chunk once 멈추기 is pressed: the chunk on its way still lands', async () => {
      let stop = false;
      const sent: number[][] = [];
      const end = await runChunks({
        items: [1, 2, 3, 4, 5],
        size: 2,
        send: (run) => {
          sent.push(run);
          stop = true;
          return Promise.resolve(run);
        },
        onResults: () => {},
        stopped: () => stop,
      });
      expect(end).toEqual({ kind: 'stopped', next: 2 });
      expect(sent).toEqual([[1, 2]]);
    });

    it('stops through a 429’s wait too', async () => {
      let stop = false;
      const end = await runChunks({
        items: [1, 2],
        size: 1,
        send: () => Promise.reject(limited(60)),
        onResults: () => {},
        stopped: () => stop,
        sleep: () => {
          stop = true;
          return Promise.resolve();
        },
      });
      expect(end).toEqual({ kind: 'stopped', next: 0 });
    });

    it('reads again after a 429, and throws any other failure or one once stopped', async () => {
      let calls = 0;
      const read = () => {
        calls += 1;
        return calls === 1 ? Promise.reject(limited(1)) : Promise.resolve('eligible');
      };
      await expect(retryOnRateLimit(read, () => false, undefined, noSleep)).resolves.toBe(
        'eligible',
      );
      const error = refused(401, 'UNAUTHENTICATED');
      await expect(
        retryOnRateLimit(
          () => Promise.reject(error),
          () => false,
          undefined,
          noSleep,
        ),
      ).rejects.toBe(error);
      const busy = limited(1);
      await expect(
        retryOnRateLimit(
          () => Promise.reject(busy),
          () => true,
          undefined,
          noSleep,
        ),
      ).rejects.toBe(busy);
    });

    it('waits the time asked, or less once stopped', async () => {
      vi.useFakeTimers();
      try {
        let done = false;
        void waitOrStop(1_000, () => false).then(() => {
          done = true;
        });
        await vi.advanceTimersByTimeAsync(999);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toBe(true);
        let stop = false;
        let early = false;
        void waitOrStop(60_000, () => stop).then(() => {
          early = true;
        });
        stop = true;
        await vi.advanceTimersByTimeAsync(250);
        expect(early).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('explains a preset revision or archive without re-targeting remaining chunks', () => {
      const error = refused(400, 'VALIDATION_ERROR', [{ path: ['preset'], message: 'stale' }]);
      expect(seedOpeningRunFailure(error)).toBe(copy.liquidityPresetStale);
      expect(
        seedOpeningRefusalText({
          code: 'VALIDATION_ERROR',
          field: 'preset',
          reason: 'stale',
          missingItems: [],
        }),
      ).toBe(copy.liquidityPresetStale);
    });

    it('says a whole request’s refusal: another admin’s batch, else in the review’s words', () => {
      const batchRefusal = refused(400, 'VALIDATION_ERROR', [
        { path: ['batchId'], message: SEED_OPENING_OTHER_ADMIN_BATCH },
      ]);
      expect(seedOpeningRunFailure(batchRefusal)).toBe(copy.adminSeedOpeningOtherAdminBatch);
      const forbidden = refused(403, 'FORBIDDEN');
      expect(seedOpeningRunFailure(forbidden)).toBe(reviewFailure(forbidden).message);
      expect(seedOpeningRunFailure(forbidden)).toBe(copy.adminOnly);
    });
  });

  describe('what came back', () => {
    it('tallies the prepare', () => {
      const result = (outcome: 'prepared' | 'already_prepared' | 'skipped' | 'failed') => ({
        marketId: '00000000-0000-4000-8000-000000000002',
        outcome,
        requestId: null,
        reason: null,
        missingItems: [],
        error: null,
      });
      expect(
        summarizePrepare([
          result('prepared'),
          result('prepared'),
          result('already_prepared'),
          result('skipped'),
          result('failed'),
        ]),
      ).toEqual({ prepared: 2, alreadyPrepared: 1, skipped: 1, failed: 1 });
    });

    it('tallies the approval, the waiting ones by why', () => {
      const result = (
        outcome: SeedOpeningApproveResult['outcome'],
        waitReason: string | null = null,
      ): SeedOpeningApproveResult => ({
        marketId: '00000000-0000-4000-8000-000000000003',
        outcome,
        waitReason,
        error: null,
      });
      expect(
        summarizeApprove([
          result('opened'),
          result('scheduled', 'not_due'),
          result('scheduled', 'treasury_insufficient'),
          result('scheduled', 'not_due'),
          result('scheduled'),
          result('already_approved'),
          result('refused'),
        ]),
      ).toEqual({
        opened: 1,
        scheduled: 4,
        alreadyApproved: 1,
        refused: 1,
        waiting: [
          { reason: 'not_due', count: 2 },
          { reason: 'pending', count: 1 },
          { reason: 'treasury_insufficient', count: 1 },
        ],
      });
    });

    it('ends a prepare run with a success only when every market was submitted', () => {
      const result = (outcome: SeedOpeningPrepareResult['outcome']): SeedOpeningPrepareResult => ({
        marketId: '00000000-0000-4000-8000-000000000002',
        outcome,
        requestId: null,
        reason: outcome === 'skipped' ? 'close_soon' : null,
        missingItems: [],
        error: null,
      });
      expect(prepareEndToast([result('prepared'), result('already_prepared')])).toEqual({
        type: 'success',
        title: '2개를 검수 제출했습니다.',
      });
      expect(prepareEndToast([result('prepared'), result('skipped'), result('failed')])).toEqual({
        type: 'info',
        title: '1개를 검수 제출했습니다.',
        description: fillText(copy.adminSeedOpeningPreparedLeft, { n: 2 }),
      });
      // Every market left as it was: never '0개를 검수 제출했습니다' as a success.
      expect(prepareEndToast([result('skipped'), result('skipped')])).toEqual({
        type: 'warning',
        title: copy.adminSeedOpeningPreparedNone,
        description: fillText(copy.adminSeedOpeningPreparedLeft, { n: 2 }),
      });
    });

    it('ends an approve run with a success only when it approved, refused none and waits only for open times', () => {
      const result = (
        outcome: SeedOpeningApproveResult['outcome'],
        waitReason: string | null = outcome === 'scheduled' ? 'not_due' : null,
      ): SeedOpeningApproveResult => ({
        marketId: '00000000-0000-4000-8000-000000000003',
        outcome,
        waitReason,
        error: null,
      });
      expect(approveEndToast([result('opened'), result('opened')])).toEqual({
        type: 'success',
        title: '2개가 열렸습니다.',
      });
      // The counts as the card's tally gives them, the already approved ones too.
      expect(
        approveEndToast([
          result('opened'),
          result('scheduled', 'not_due'),
          result('already_approved'),
          result('already_approved'),
        ]),
      ).toEqual({
        type: 'success',
        title: '1개가 열렸습니다.',
        description: [
          fillText(copy.adminSeedOpeningWaiting, { n: 1 }),
          fillText(copy.adminSeedOpeningAlreadyApproved, { n: 2 }),
        ].join(' '),
      });
      expect(approveEndToast([result('opened'), result('refused')])).toEqual({
        type: 'info',
        title: '1개가 열렸습니다.',
        description: fillText(copy.adminSeedOpeningRefused, { n: 1 }),
      });
      // Every market approved before (a resend after a lost answer): never a green '0개'.
      expect(approveEndToast([result('already_approved'), result('already_approved')])).toEqual({
        type: 'info',
        title: '0개가 열렸습니다.',
        description: fillText(copy.adminSeedOpeningAlreadyApproved, { n: 2 }),
      });
      // Every one waiting only for its scheduled open: approved, none open yet — a finished run.
      expect(approveEndToast([result('scheduled', 'not_due')])).toEqual({
        type: 'success',
        title: '1개를 승인했습니다.',
        description: fillText(copy.adminSeedOpeningWaiting, { n: 1 }),
      });
      // Waiting for something else (here the treasury, or a job not run yet): told, not green.
      expect(approveEndToast([result('scheduled', 'treasury_insufficient')])).toMatchObject({
        type: 'info',
        title: '1개를 승인했습니다.',
      });
      expect(approveEndToast([result('opened'), result('scheduled', 'pending')])).toMatchObject({
        type: 'info',
        title: '1개가 열렸습니다.',
      });
    });

    it('points out the liquidity values off the release settings’ 표준값, not the undecided', () => {
      const setting = (key: string, status: ReleaseSetting['status'], value: unknown) =>
        ({ key, status, value }) as unknown as ReleaseSetting;
      const defaults = [
        setting(MARKET_LIQUIDITY_DEFAULT_SETTINGS.budgetCoin.key, 'approved', '10000'),
        setting(MARKET_LIQUIDITY_DEFAULT_SETTINGS.maxLossCoin.key, 'approved', '4000'),
        setting(MARKET_LIQUIDITY_DEFAULT_SETTINGS.b.key, 'test', 100),
        setting(MARKET_LIQUIDITY_DEFAULT_SETTINGS.levels.key, 'approved', 5),
        setting(MARKET_LIQUIDITY_DEFAULT_SETTINGS.quantity.key, 'approved', 20),
        setting(MARKET_LIQUIDITY_DEFAULT_SETTINGS.safetyTicks.key, 'undecided', null),
      ];
      const standard = {
        budgetCoin: '10000',
        maxLossCoin: '4000',
        b: 100,
        levels: 5,
        quantity: 20,
        safetyTicks: 1,
      };
      expect(liquidityOffDefaults(standard, defaults)).toEqual([]);
      // 100 times the quantity and another curve; the safety ticks have no 표준값 to weigh.
      expect(
        liquidityOffDefaults({ ...standard, quantity: 2000, b: 50, safetyTicks: 9 }, defaults),
      ).toEqual(['b', 'quantity']);
      // The settings not read: nothing claimed.
      expect(liquidityOffDefaults({ ...standard, quantity: 2000 }, undefined)).toEqual([]);
    });

    it('lists the approval’s scheduled and refused markets as unopened, never an already approved one', () => {
      const result = (
        marketId: string,
        outcome: SeedOpeningApproveResult['outcome'],
      ): SeedOpeningApproveResult => ({ marketId, outcome, waitReason: null, error: null });
      expect(
        approveResultsLeft([
          result('a', 'opened'),
          result('b', 'scheduled'),
          result('c', 'already_approved'),
          result('d', 'refused'),
        ]).map((left) => left.marketId),
      ).toEqual(['b', 'd']);
    });

    it('weighs the treasury before its first issuance as empty, and an unread one as nothing', () => {
      const treasury = (over: Partial<AdminTreasury>): AdminTreasury => ({
        accountId: '1',
        status: 'ready',
        availableCoin: '20000',
        lockedCoin: '0',
        ledgerCoin: '20000',
        issuedCoin: '20000',
        ...over,
      });
      expect(seedOpeningTreasuryAvailable(treasury({}))).toBe(20_000n);
      expect(
        seedOpeningTreasuryAvailable(
          treasury({
            accountId: null,
            status: 'uninitialized',
            availableCoin: null,
            lockedCoin: null,
            ledgerCoin: null,
            issuedCoin: '0',
          }),
        ),
      ).toBe(0n);
      expect(
        seedOpeningTreasuryAvailable(treasury({ status: 'inconsistent', availableCoin: null })),
      ).toBeNull();
      expect(seedOpeningTreasuryAvailable(undefined)).toBeNull();
    });

    it('shows the latest batch with a review waiting first, else the latest', () => {
      const done = batch({ batchId: 'a', pending: 0, approved: 3 });
      const waiting = batch({ batchId: 'b', pending: 2 });
      expect(defaultBatchId([done, waiting])).toBe('b');
      expect(defaultBatchId([done])).toBe('a');
      expect(defaultBatchId([])).toBeNull();
    });
  });

  describe('words', () => {
    it('says why the prepare left a market, the missing items after their sentence', () => {
      expect(seedOpeningSkipText('close_soon')).toBe(`${copy.adminSeedOpeningSkipCloseSoon}.`);
      expect(seedOpeningSkipText('open_items_missing', ['title'])).toMatch(
        new RegExp(`^${copy.adminSeedOpeningSkipOpenItems}: .+`),
      );
      expect(seedOpeningSkipText('open_items_missing', [])).toBe(
        `${copy.adminSeedOpeningSkipOpenItems}.`,
      );
    });

    it('says the 자동 검증 skips: a date that shows the result known, and warnings (#402)', () => {
      // ADR-0224 결정 6(a): what the bulk approval could not take is left public as it was.
      expect(seedOpeningSkipText('known_result')).toBe(`${copy.adminSeedOpeningSkipKnownResult}.`);
      expect(seedOpeningSkipText('known_result')).toContain('날짜로 확인되는 결과 선공개');
      expect(seedOpeningSkipText('validation_warnings')).toBe(
        `${copy.adminSeedOpeningSkipValidationWarnings}.`,
      );
      expect(seedOpeningSkipText('validation_warnings')).toContain('경고 무시 사유');
      expect(SEED_OPENING_STATE_LABEL.known_result).toBe(copy.adminSeedOpeningCountKnownResult);
      expect(SEED_OPENING_STATE_LABEL.validation_warnings).toBe(
        copy.adminSeedOpeningCountValidationWarnings,
      );
    });

    it('shows every state but no_approver, which no server counts since ADR-0227', () => {
      expect(SEED_OPENING_SHOWN_STATES).toEqual(
        SEED_OPENING_STATES.filter((state) => state !== 'no_approver'),
      );
      // Kept in the contract (as ADR-0219 I-2 kept its refusals), its words say the screen's old
      // turn, never a server refusal: the single review takes the preparer's approval (ADR-0219).
      expect(seedOpeningSkipText('no_approver')).toMatch(
        /^이 화면에서 승인할, .+ 다른 관리자가 없습니다\.$/,
      );
      expect(SEED_OPENING_STATE_LABEL.no_approver).toMatch(/^이 화면에서 /);
    });

    it('says a skipped market is neither a seed draft as the seed left it nor the seed’s 개장 예정', () => {
      expect(seedOpeningSkipText('not_seed_scheduled')).toContain('시드가 넣은 그대로의 초안');
      expect(seedOpeningSkipText('not_seed_scheduled')).toContain('시드의 개장 예정');
    });

    it('says one market’s refusal in the single review’s words, the bulk route’s own apart', () => {
      expect(
        seedOpeningRefusalText({
          code: 'VALIDATION_ERROR',
          field: 'requestId',
          reason: SEED_OPENING_NOT_IN_BATCH,
          missingItems: [],
        }),
      ).toBe(copy.adminSeedOpeningNotInBatch);
      expect(
        seedOpeningRefusalText({
          code: 'VALIDATION_ERROR',
          field: 'batchId',
          reason: SEED_OPENING_OTHER_ADMIN_BATCH,
          missingItems: [],
        }),
      ).toBe(copy.adminSeedOpeningOtherAdminBatch);
      // An approval refusal reads as the single review says it (`creator`: an API from before
      // ADR-0219, which made the review one admin's).
      const creator = seedOpeningRefusalText({
        code: 'APPROVAL_NOT_ALLOWED',
        field: null,
        reason: 'creator',
        missingItems: [],
      });
      expect(creator).toBe(
        reviewFailure(refused(409, 'APPROVAL_NOT_ALLOWED', [{ path: [], message: 'creator' }]))
          .message,
      );
      expect(creator).not.toBe(copy.errUnknown);
      expect(
        seedOpeningRefusalText({
          code: 'VALIDATION_ERROR',
          field: 'closeAt',
          reason: 'passed',
          missingItems: [],
        }),
      ).toBe(copy.errMarketReviewCloseAtPassed);
      // A market edited and submitted again since its prepare (#399, ADR-0220 결정 5).
      expect(
        seedOpeningRefusalText({
          code: 'VALIDATION_ERROR',
          field: 'version',
          reason: 'not the latest version',
          missingItems: [],
        }),
      ).toBe(copy.errMarketReviewVersionNotLatest);
      expect(
        seedOpeningRefusalText({
          code: 'VALIDATION_ERROR',
          field: 'version',
          reason: SEMANTIC_REVIEW_PENDING,
          missingItems: [],
        }),
      ).toBe(copy.adminSemanticWaitForApproval);
      expect(
        seedOpeningRefusalText({ code: 'NOT_FOUND', field: null, reason: null, missingItems: [] }),
      ).toBe(copy.adminMarketNotFound);
      // #402: the 자동 검증's error, as the single approval names it; a warning the bulk approval
      // takes no reason for, in its own words.
      expect(
        seedOpeningRefusalText({
          code: 'MARKET_VALIDATION_FAILED',
          field: 'knownResultByDate',
          reason: 'eventDeadline',
          missingItems: [],
        }),
      ).toBe(`${copy.errMarketReviewValidation}: ${copy.validationCheckKnownResultByDate}`);
      expect(
        seedOpeningRefusalText({
          code: 'VALIDATION_ERROR',
          field: 'warningReason',
          reason: 'required while the version has warnings',
          missingItems: [],
        }),
      ).toBe(copy.adminSeedOpeningValidationWarnings);
    });

    it('names every open item a refusal misses, as the single review does', () => {
      const missing = ['category', 'tags', 'priceProtection'] as const;
      const text = seedOpeningRefusalText({
        code: 'OPEN_ITEMS_MISSING',
        field: 'category',
        reason: 'inactive',
        missingItems: [...missing],
      });
      // The single approval's refusal, which names each missing item as a detail of its own.
      expect(text).toBe(
        reviewFailure(
          refused(
            409,
            'OPEN_ITEMS_MISSING',
            missing.map((item) => ({ path: [item], message: 'required' })),
          ),
        ).message,
      );
      expect(text.startsWith(`${copy.errMarketReviewOpenItems}: `)).toBe(true);
      expect(text.split(' · ')).toHaveLength(3);
      // None named (an older answer): the field alone, as before.
      expect(
        seedOpeningRefusalText({
          code: 'OPEN_ITEMS_MISSING',
          field: 'tags',
          reason: 'required',
          missingItems: [],
        }),
      ).toBe(
        reviewFailure(refused(409, 'OPEN_ITEMS_MISSING', [{ path: ['tags'], message: 'required' }]))
          .message,
      );
    });

    it('says why an approved market waits: before its open, its job not run, or the last attempt', () => {
      expect(seedOpeningWaitText('not_due')).toBe(copy.adminSeedOpeningWaitNotDue);
      expect(seedOpeningWaitText('pending')).toBe(copy.adminSeedOpeningWaitPending);
      expect(seedOpeningWaitText('market_count_limit')).toBe('시장 수 한도');
      expect(seedOpeningWaitText('allocation_limit')).toBe('배정 총액 한도');
      expect(seedOpeningWaitText('loss_budget')).toBe('누적 손실 예산에 따른 신규 배정 중단');
      expect(seedOpeningWaitText('treasury_insufficient')).toBe(
        copy.marketMakerTreasuryInsufficient,
      );
    });
  });
});
