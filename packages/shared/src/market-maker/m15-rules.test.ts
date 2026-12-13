import { describe, expect, it } from 'vitest';
import { CONTRACT_TERMS } from '../contract.js';
import { quoteLadder } from './ladder.js';
import { planMarketMakerQuotes, runsM15Rules } from './m15-rules.js';
import { planBotQuotes } from './risk.js';

describe("runsM15Rules (#410, ADR-0232: the 'M15 운영 규칙' 표시)", () => {
  it('is true only for a liquidity version an admin marked', () => {
    expect(runsM15Rules({ m15Rules: true })).toBe(true);
    // Every version before migration 0097 — production's 547 among them — and a market with none.
    expect(runsM15Rules({ m15Rules: false })).toBe(false);
    expect(runsM15Rules(null)).toBe(false);
    expect(runsM15Rules(undefined)).toBe(false);
  });
});

describe('planMarketMakerQuotes', () => {
  it('is the ladder for d = held NO − held YES trimmed by planBotQuotes, marker or not', () => {
    const settings = { b: 100, levels: 5, quantity: 20, safetyTicks: 1 };
    const book = { coin: 9_000n, yesQty: 0, noQty: 20, invested: 10_000n, recovered: 0n };
    const limits = { maxLoss: 4_000n, reduceAtBp: 7_000, haltAtBp: 9_000, reduceRatioBp: 5_000 };
    const ladder = quoteLadder(20, settings, CONTRACT_TERMS);
    const expected = { ladder, plan: planBotQuotes(ladder, book, [], 20, limits, CONTRACT_TERMS) };
    for (const m15Rules of [false, true]) {
      expect(
        planMarketMakerQuotes({
          settings,
          book,
          liveOrders: [],
          limits,
          terms: CONTRACT_TERMS,
          m15Rules,
        }),
      ).toEqual(expected);
    }
  });
});
