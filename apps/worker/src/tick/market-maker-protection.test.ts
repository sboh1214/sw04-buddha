import {
  checkMarketMakerProtection,
  checkMarketMakerTrial,
  expireBotOrders,
  marketMakerProtectionCandidates,
  marketMakerRenewalCandidates,
  marketMakerTrialCandidates,
  renewMarketMakerOrders,
  type Db,
} from '@buddha/db';
import { marketBookEvent, marketChannel } from '@buddha/shared';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import { createCheckTick } from './check-tick.js';
import { createCheckTickChecks } from './checks.js';
import type { TickMarket } from './market-set.js';

vi.mock(import('@buddha/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  expireBotOrders: vi.fn<typeof expireBotOrders>().mockResolvedValue(null),
  marketMakerRenewalCandidates: vi.fn<typeof marketMakerRenewalCandidates>().mockResolvedValue([]),
  renewMarketMakerOrders: vi.fn<typeof renewMarketMakerOrders>(),
  marketMakerProtectionCandidates: vi.fn<typeof marketMakerProtectionCandidates>(),
  checkMarketMakerProtection: vi.fn<typeof checkMarketMakerProtection>(),
  marketMakerTrialCandidates: vi.fn<typeof marketMakerTrialCandidates>(),
  checkMarketMakerTrial: vi.fn<typeof checkMarketMakerTrial>(),
}));

const candidates = vi.mocked(marketMakerProtectionCandidates);
const check = vi.mocked(checkMarketMakerProtection);
const trials = vi.mocked(marketMakerTrialCandidates);
const trialCheck = vi.mocked(checkMarketMakerTrial);
const db = {} as Db;
const now = new Date('2026-12-10T00:00:00Z');
const entry = { generation: 7n, enteredAt: new Date(now.getTime() + 35), bookChanged: true };

function market(id: string, ...deadlines: (Date | null)[]): TickMarket {
  return {
    id,
    m15Rules: true,
    status: 'open',
    closeAt: new Date(now.getTime() + 1_000),
    runtime: {
      desiredEnabled: true,
      state: 'ready',
      generation: 6n,
      completedGeneration: 6n,
      lastAttemptAt: null,
      lastConfigVersion: 1,
    },
    botOrders: deadlines.map((expiresAt, index) => ({
      id: `${id}-${index}`,
      marketId: id,
      outcome: 'YES',
      side: 'buy',
      status: index === 0 ? 'open' : 'partially_filled',
      limitPrice: 41,
      qty: 10,
      filledQty: index === 0 ? 0 : 2,
      arrivalSeq: index + 1,
      createdAt: new Date(now.getTime() - 6_000),
      expiresAt,
    })),
  };
}

function harness(...markets: TickMarket[]) {
  const publish = vi.fn<Publish>().mockResolvedValue(undefined);
  const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
  const checks = createCheckTickChecks({ publish, enqueueMarketMaker });
  const tick = createCheckTick({
    db,
    checks,
    logger: pino({ level: 'silent' }),
    lease: { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    loadMarketSet: () =>
      Promise.resolve({
        now,
        markets,
        botOrderCount: markets.reduce((n, m) => n + (m.botOrders?.length ?? 0), 0),
      }),
  });
  return { tick, publish, enqueueMarketMaker };
}

describe('market maker protection and trial observation on the shared tick (#419, #421)', () => {
  beforeEach(() => {
    candidates.mockReset().mockResolvedValue([]);
    check.mockReset().mockResolvedValue(entry);
    trials.mockReset().mockResolvedValue([]);
    trialCheck.mockReset().mockResolvedValue(null);
  });

  it('skips the batch read when no marked market is still trading', async () => {
    const { tick } = harness(
      { ...market('legacy'), m15Rules: false },
      { ...market('paused'), status: 'paused' },
      { ...market('closing'), closeAt: now },
    );
    const report = await tick.runOnce();
    expect(report.checks).toMatchObject([
      { name: 'bot-order-expiry', outcome: 'ok' },
      { name: 'market-maker-protection', outcome: 'ok' },
      { name: 'market-maker-trial', outcome: 'ok' },
      { name: 'bot-order-renewal', outcome: 'ok' },
    ]);
    expect(candidates).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    expect(trials).not.toHaveBeenCalled();
    expect(trialCheck).not.toHaveBeenCalled();
  });

  it('batches active markets once at DB time, without checking every market separately', async () => {
    const active = Array.from({ length: 547 }, (_, i) => market(String(i)));
    const { tick } = harness(...active, { ...market('legacy'), m15Rules: false });
    await tick.runOnce(now.getTime() + 5_000);
    expect(candidates).toHaveBeenCalledExactlyOnceWith(
      db,
      active.map((m) => m.id),
      now,
    );
    expect(trials).toHaveBeenCalledExactlyOnceWith(
      db,
      active.map((m) => m.id),
      now,
    );
    expect(check).not.toHaveBeenCalled();
    expect(trialCheck).not.toHaveBeenCalled();
  });

  it('rechecks only candidates and signals the locked timestamp and generation after commit', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(market('active'), market('due'));
    candidates.mockResolvedValueOnce(['due']);
    const transaction = Promise.withResolvers<typeof entry>();
    check.mockReturnValueOnce(transaction.promise);
    const pass = tick.runOnce();
    await new Promise((resolve) => setImmediate(resolve));
    expect(check).toHaveBeenCalledExactlyOnceWith(db, 'due');
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
    transaction.resolve(entry);
    await pass;
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      marketChannel('due'),
      marketBookEvent('due', entry.enteredAt),
    );
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith('due', entry.generation);
  });

  it('skips lost races and refreshes a protected but unchanged book without publishing', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(market('race'), market('safe'));
    candidates.mockResolvedValueOnce(['race', 'safe']);
    check.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...entry, bookChanged: false });
    await tick.runOnce();
    expect(check.mock.calls).toEqual([
      [db, 'race'],
      [db, 'safe'],
    ]);
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith('safe', entry.generation);
  });

  it('reports a lock failure to the tick and still handles the next candidate', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(market('lost'), market('ok'));
    candidates.mockResolvedValueOnce(['lost', 'ok']);
    check.mockRejectedValueOnce(new Error('lock timeout'));
    const report = await tick.runOnce();
    expect(report.checks.find((item) => item.name === 'market-maker-protection')).toMatchObject({
      name: 'market-maker-protection',
      outcome: 'failed',
    });
    expect(tick.status().failures).toBe(1);
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      marketChannel('ok'),
      marketBookEvent('ok', entry.enteredAt),
    );
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith('ok', entry.generation);
  });

  it('waits for protection, then announces trial cancellations only after commit', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(market('protected'), market('expired'));
    candidates.mockResolvedValueOnce(['protected']);
    const pendingProtection = Promise.withResolvers<null>();
    check.mockReturnValueOnce(pendingProtection.promise);
    trials.mockResolvedValueOnce(['expired']);
    const pendingTimeout = Promise.withResolvers<typeof entry>();
    trialCheck.mockReturnValueOnce(pendingTimeout.promise);
    const pass = tick.runOnce();
    await new Promise((resolve) => setImmediate(resolve));
    expect(check).toHaveBeenCalledExactlyOnceWith(db, 'protected');
    expect(trials).not.toHaveBeenCalled();
    pendingProtection.resolve(null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(trialCheck).toHaveBeenCalledExactlyOnceWith(db, 'expired');
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
    pendingTimeout.resolve(entry);
    await pass;
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      marketChannel('expired'),
      marketBookEvent('expired', entry.enteredAt),
    );
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith('expired', entry.generation);
  });

  it('isolates failed trial checks and skips expired candidates that passed before the lock', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(
      market('lost'),
      market('pass'),
      market('safe'),
    );
    trials.mockResolvedValueOnce(['lost', 'pass', 'safe']);
    trialCheck
      .mockRejectedValueOnce(new Error('lock timeout'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...entry, bookChanged: false });
    const report = await tick.runOnce();
    expect(report.checks.find((c) => c.name === 'market-maker-trial')?.outcome).toBe('failed');
    expect(tick.status().failures).toBe(1);
    expect(trialCheck.mock.calls).toEqual([
      [db, 'lost'],
      [db, 'pass'],
      [db, 'safe'],
    ]);
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith('safe', entry.generation);
  });
});

describe('in-place renewal after safety checks (#425)', () => {
  const find = vi.mocked(marketMakerRenewalCandidates);
  const renew = vi.mocked(renewMarketMakerOrders);
  const later = new Date(now.getTime() + 4_000);
  beforeEach(() => {
    vi.mocked(expireBotOrders).mockReset().mockResolvedValue(null);
    candidates.mockReset().mockResolvedValue([]);
    trials.mockReset().mockResolvedValue([]);
    check.mockReset().mockResolvedValue(null);
    trialCheck.mockReset().mockResolvedValue(null);
    find.mockReset().mockResolvedValue([]);
    renew.mockReset().mockResolvedValue(1);
  });

  it('does no renewal reads for legacy, untimed, expired, inactive or unfinished markets', async () => {
    const sample = market('timed', later);
    const { tick } = harness(
      { ...sample, m15Rules: false },
      market('no-orders'),
      market('no-ttl', null),
      market('expired', now),
      { ...sample, id: 'paused', status: 'paused' },
      { ...sample, id: 'closed', closeAt: now },
      { ...sample, id: 'disabled', runtime: { ...sample.runtime, desiredEnabled: false } },
      { ...sample, id: 'waiting', runtime: { ...sample.runtime, state: 'waiting' } },
      { ...sample, id: 'pending', runtime: { ...sample.runtime, generation: 7n } },
    );
    const report = await tick.runOnce();
    expect(report.checks.at(-1)).toMatchObject({ name: 'bot-order-renewal', outcome: 'ok' });
    expect(find).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();
  });

  it('batches at DB time after expiry, protection and trial, and silently accepts lost races', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(
      market('mixed', now, later),
      market('not-due', later),
      market('due', later, later),
    );
    candidates.mockResolvedValueOnce(['mixed']);
    trials.mockResolvedValueOnce(['not-due']);
    const pending = Promise.withResolvers<null>();
    trialCheck.mockReturnValueOnce(pending.promise);
    find.mockResolvedValueOnce(['mixed', 'due']);
    renew.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
    const pass = tick.runOnce(now.getTime() + 20_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(expireBotOrders).toHaveBeenCalledBefore(check);
    expect(check).toHaveBeenCalledBefore(trialCheck);
    expect(find).not.toHaveBeenCalled();
    pending.resolve(null);
    const report = await pass;
    expect(report.checks.at(-1)).toMatchObject({ name: 'bot-order-renewal', outcome: 'ok' });
    expect(find).toHaveBeenCalledExactlyOnceWith(db, ['mixed', 'not-due', 'due'], now);
    expect(renew.mock.calls).toEqual([
      [db, 'mixed'],
      [db, 'due'],
    ]);
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
  });

  it('renews other candidates after failure and rechecks the failed one next tick', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(
      market('held', later),
      market('ok', later),
    );
    find.mockResolvedValueOnce(['held', 'ok']).mockResolvedValueOnce(['held']);
    renew.mockRejectedValueOnce(new Error('lock timeout'));
    expect((await tick.runOnce()).checks.at(-1)).toMatchObject({
      name: 'bot-order-renewal',
      outcome: 'failed',
    });
    expect((await tick.runOnce()).checks.at(-1)?.outcome).toBe('ok');
    expect(tick.status().failures).toBe(1);
    expect(renew.mock.calls).toEqual([
      [db, 'held'],
      [db, 'ok'],
      [db, 'held'],
    ]);
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
  });
});
