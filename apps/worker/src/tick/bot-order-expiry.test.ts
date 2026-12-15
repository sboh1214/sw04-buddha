import { expireBotOrders, type Db } from '@buddha/db';
import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnqueueMarketMaker } from '../market-maker-jobs.js';
import type { Publish } from '../realtime.js';
import { createCheckTick, type CheckTickOptions } from './check-tick.js';
import { createCheckTickChecks } from './checks.js';
import type { TickMarket } from './market-set.js';

vi.mock(import('@buddha/db'), async (importOriginal) => ({
  ...(await importOriginal()),
  expireBotOrders: vi.fn<typeof expireBotOrders>(),
}));

const expire = vi.mocked(expireBotOrders);
const now = new Date('2025-12-10T00:00:00.000Z');
const at = (offset: number) => new Date(now.getTime() + offset);
const db = {} as Db;
const committed = { expiredAt: at(25), generation: 7n };

function market(id: string, ...deadlines: (Date | null)[]): TickMarket {
  return {
    id,
    m15Rules: true,
    status: 'open',
    closeAt: at(60_000),
    runtime: {
      desiredEnabled: true,
      state: 'ready',
      generation: 5n,
      completedGeneration: 5n,
      lastAttemptAt: at(-10_000),
      lastConfigVersion: 1,
    },
    botOrders: deadlines.map((expiresAt, i) => ({
      id: `${id}-${i}`,
      marketId: id,
      outcome: 'YES',
      side: 'buy',
      status: i === 0 ? 'open' : 'partially_filled',
      limitPrice: 40,
      qty: 5,
      filledQty: i === 0 ? 0 : 2,
      arrivalSeq: i + 1,
      createdAt: at(-30_000),
      expiresAt,
    })),
  };
}

function harness(...markets: TickMarket[]) {
  const publish = vi.fn<Publish>().mockResolvedValue(undefined);
  const enqueueMarketMaker = vi.fn<EnqueueMarketMaker>().mockResolvedValue(undefined);
  const checks = createCheckTickChecks({ publish, enqueueMarketMaker }).filter(
    (check) => check.name === 'bot-order-expiry',
  );
  const loadMarketSet = vi.fn<NonNullable<CheckTickOptions['loadMarketSet']>>().mockResolvedValue({
    markets,
    now,
    botOrderCount: markets.reduce((sum, m) => sum + (m.botOrders?.length ?? 0), 0),
  });
  const tick = createCheckTick({
    checks,
    db,
    lease: { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    logger: pino({ level: 'silent' }),
    loadMarketSet,
  });
  return { tick, publish, enqueueMarketMaker, loadMarketSet };
}

describe('bot order expiry on the shared tick (#424)', () => {
  beforeEach(() => {
    expire.mockReset().mockResolvedValue(committed);
  });

  it('uses the DB clock, includes skipped seconds and selects each due marked market once', async () => {
    const { tick, loadMarketSet } = harness(
      ...Array.from({ length: 547 }, (_, i) => ({ ...market(String(i), at(-1)), m15Rules: false })),
      market('none'),
      market('no expiry', null),
      market('later', at(1)),
      market('on time', now, now),
      market('skipped', null, at(-5_000)),
    );
    const report = await tick.runOnce(at(5_000).getTime());
    expect(report.checks).toMatchObject([{ name: 'bot-order-expiry', outcome: 'ok' }]);
    expect(loadMarketSet).toHaveBeenCalledExactlyOnceWith(db, { botOrders: true });
    expect(expire.mock.calls).toEqual([
      [db, 'on time'],
      [db, 'skipped'],
    ]);
  });

  it('signals once after commit with the locked timestamp and durable generation', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(market('m', now, at(-1)));
    const transaction = Promise.withResolvers<typeof committed>();
    expire.mockReturnValueOnce(transaction.promise);
    const pass = tick.runOnce();
    await new Promise((resolve) => setImmediate(resolve));
    expect(expire).toHaveBeenCalledExactlyOnceWith(db, 'm');
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
    transaction.resolve(committed);
    await pass;
    expect(publish).toHaveBeenCalledExactlyOnceWith('market:m', {
      type: 'market:book',
      marketId: 'm',
      ts: committed.expiredAt.toISOString(),
    });
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith('m', 7n);
  });

  it('leaves a lost race or ledger hold alone and rechecks a still-due order next tick', async () => {
    const { tick, publish, enqueueMarketMaker } = harness({
      ...market('held', now),
      status: 'paused',
    });
    expire
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ expiredAt: at(1_000), generation: null });
    await tick.runOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
    await tick.runOnce();
    expect(expire).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(enqueueMarketMaker).not.toHaveBeenCalled();
  });

  it('reports a failed transaction to the tick without blocking later markets', async () => {
    const { tick, publish, enqueueMarketMaker } = harness(market('failed', now), market('ok', now));
    expire.mockRejectedValueOnce(new Error('lock timeout'));
    const report = await tick.runOnce();
    expect(report.checks).toMatchObject([{ outcome: 'failed' }]);
    expect(tick.status().failures).toBe(1);
    expect(publish).toHaveBeenCalledExactlyOnceWith('market:ok', expect.any(Object));
    expect(enqueueMarketMaker).toHaveBeenCalledExactlyOnceWith('ok', 7n);
  });
});
