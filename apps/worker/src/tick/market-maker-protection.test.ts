import { checkMarketMakerProtection, marketMakerProtectionCandidates, type Db } from '@buddha/db';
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
  marketMakerProtectionCandidates: vi.fn<typeof marketMakerProtectionCandidates>(),
  checkMarketMakerProtection: vi.fn<typeof checkMarketMakerProtection>(),
}));

const candidates = vi.mocked(marketMakerProtectionCandidates);
const check = vi.mocked(checkMarketMakerProtection);
const db = {} as Db;
const now = new Date('2026-12-10T00:00:00Z');
const entry = { generation: 7n, enteredAt: new Date(now.getTime() + 35), bookChanged: true };

function market(id: string): TickMarket {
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
    botOrders: [],
  };
}

function harness(...markets: TickMarket[]) {
  const publish = vi.fn<Publish>().mockResolvedValue(undefined);
  const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
  const checks = createCheckTickChecks({ publish, enqueueMarketMaker }).filter(
    ({ name }) => name === 'bot-order-expiry' || name === 'market-maker-protection',
  );
  const tick = createCheckTick({
    db,
    checks,
    logger: pino({ level: 'silent' }),
    lease: { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    loadMarketSet: () => Promise.resolve({ now, markets, botOrderCount: 0 }),
  });
  return { tick, publish, enqueueMarketMaker };
}

describe('market maker protection on the shared tick (#419)', () => {
  beforeEach(() => {
    candidates.mockReset().mockResolvedValue([]);
    check.mockReset().mockResolvedValue(entry);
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
    ]);
    expect(candidates).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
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
    expect(check).not.toHaveBeenCalled();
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
    expect(report.checks.at(-1)).toMatchObject({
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
});
