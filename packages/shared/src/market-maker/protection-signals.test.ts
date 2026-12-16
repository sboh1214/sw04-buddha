import { describe, expect, it } from 'vitest';
import { hasMakerFlowBias, observeMakerLoss, type MakerFlowGroup } from './protection-signals.js';

const yes = (qty: bigint): MakerFlowGroup => ({
  outcome: 'YES',
  side: 'buy',
  makerIncoming: true,
  qty,
});
const no = (qty: bigint): MakerFlowGroup => ({
  outcome: 'NO',
  side: 'buy',
  makerIncoming: true,
  qty,
});

describe('short-term maker flow (#419)', () => {
  const directions = [
    ['YES', 'buy', true, 'yes'],
    ['NO', 'sell', true, 'yes'],
    ['NO', 'buy', false, 'yes'],
    ['YES', 'sell', false, 'yes'],
    ['NO', 'buy', true, 'no'],
    ['YES', 'sell', true, 'no'],
    ['YES', 'buy', false, 'no'],
    ['NO', 'sell', false, 'no'],
  ] as const;
  it.each(directions)(
    'combines %s %s (maker incoming=%s) as %s with each other group',
    (outcome, side, makerIncoming, direction) => {
      const group = { outcome, side, makerIncoming, qty: 15n };
      for (const [other, action, incoming, expected] of directions) {
        if (other === outcome && action === side && incoming === makerIncoming) continue;
        const partner = { outcome: other, side: action, makerIncoming: incoming, qty: 15n };
        // Equal quantities either cancel completely or reinforce to 100%.
        expect(hasMakerFlowBias([group, partner], 30, 10_000)).toBe(direction === expected);
        expect(hasMakerFlowBias([partner, group], 30, 1)).toBe(direction === expected);
      }
    },
  );
  it.each([
    [27n, 3n, true],
    [26n, 4n, false],
    [3n, 27n, true],
    [4n, 26n, false],
    [29n, 0n, false],
    [0n, 30n, true],
    [15n, 15n, false],
  ] as const)('compares %s vs %s with inclusive 30-contract and 80%% bounds', (y, n, expected) => {
    expect(hasMakerFlowBias([yes(y), no(n)], 30, 8_000)).toBe(expected);
  });
  it('requires actual volume and compares one-contract differences beyond the safe integer range', () => {
    expect(hasMakerFlowBias([], 1, 1)).toBe(false);
    const unit = 1n << 60n;
    expect(hasMakerFlowBias([yes(9n * unit), no(unit)], 1, 8_000)).toBe(true);
    expect(hasMakerFlowBias([yes(9n * unit - 1n), no(unit + 1n)], 1, 8_000)).toBe(false);
  });
  it('rejects invalid enabled policy readings and negative counts', () => {
    expect(() => hasMakerFlowBias([], 0, 1)).toThrow(RangeError);
    for (const biasBp of [0, 1.5, 10_001])
      expect(() => hasMakerFlowBias([], 1, biasBp)).toThrow(RangeError);
    expect(() => hasMakerFlowBias([yes(-1n)], 1, 1)).toThrow(RangeError);
  });
});

describe('sustained holdings loss (#419, M15-D23)', () => {
  const start = new Date('2026-12-01T23:59:59.250Z');
  const at = (ms: number) => new Date(start.getTime() + ms);
  const sample = {
    before: 3_500n,
    after: 3_500n,
    priorSince: start,
    threshold: 3_500n,
    holdSeconds: 3,
    at: at(3_000),
  };
  const clear = { since: null, triggered: false };

  it('requires a crossing even when already above the threshold for many ticks', () => {
    expect(observeMakerLoss({ ...sample, priorSince: null })).toEqual(clear);
    expect(observeMakerLoss({ ...sample, priorSince: null, after: 4_000n })).toEqual(clear);
    expect(observeMakerLoss({ ...sample, priorSince: null, after: 3_499n })).toEqual(clear);
    const activated = observeMakerLoss({ ...sample, priorSince: null, before: 3_499n, at: start });
    expect(activated).toEqual({ since: start, triggered: false });
    expect(
      observeMakerLoss({ ...sample, priorSince: activated.since, after: 4_000n, at: at(1_000) }),
    ).toEqual(activated);
  });

  it.each([
    [2_000, false],
    [2_999, false],
    [3_000, true],
    [3_001, true],
  ] as const)('checks both a tick and a drop after %i ms', (ms, triggered) => {
    expect(observeMakerLoss({ ...sample, at: at(ms) })).toEqual({ since: start, triggered });
    expect(observeMakerLoss({ ...sample, at: at(ms), after: 3_499n })).toEqual({
      since: null,
      triggered,
    });
  });

  it('drops the old interval and measures a new rise from its own crossing', () => {
    const fresh = observeMakerLoss({ ...sample, before: 3_499n, after: 4_000n });
    expect(fresh).toEqual({ since: sample.at, triggered: false });
    expect(
      observeMakerLoss({ ...sample, priorSince: fresh.since, before: 4_000n, at: at(5_999) }),
    ).toEqual(fresh);
    expect(observeMakerLoss({ ...sample, priorSince: fresh.since, at: at(6_000) })).toEqual({
      since: fresh.since,
      triggered: true,
    });
    expect(observeMakerLoss({ ...sample, before: 3_499n, after: 3_499n })).toEqual(clear);
  });

  it('uses the configured duration and exact Coin threshold', () => {
    const threshold = 1n << 60n;
    const custom = { ...sample, threshold, holdSeconds: 5, before: threshold, after: threshold };
    expect(
      observeMakerLoss({ ...custom, before: threshold - 1n, priorSince: null, at: start }),
    ).toEqual({ since: start, triggered: false });
    expect(observeMakerLoss(custom).triggered).toBe(false);
    expect(observeMakerLoss({ ...custom, at: at(5000) }).triggered).toBe(true);
  });

  it('rejects invalid clocks, loss values and disabled policy readings', () => {
    for (const override of [
      { at: new Date(NaN) },
      { priorSince: new Date(NaN) },
      { threshold: 0n },
      { before: -1n },
      { after: -1n },
      { holdSeconds: 0 },
    ]) {
      expect(() => observeMakerLoss({ ...sample, ...override })).toThrow(RangeError);
    }
  });
});
