import { describe, it, expect } from 'vitest';
import { latestScreenSummary } from './screen-summary.js';

const start = new Date('2026-12-15T15:00:00.000Z');
const end = new Date('2026-12-16T15:00:00.000Z');
const summary = { count: 20, p95Ms: 156, maxMs: 227 };
const first = {
  commit: 'a'.repeat(40),
  createdAt: start.toISOString(),
  passed: true,
  mobile: summary,
  desktop: summary,
};

describe('synthetic latency (#467)', () => {
  it('selects the latest CI report published inside [from, to), even when it failed', () => {
    const slow = {
      ...first,
      commit: 'b'.repeat(40),
      createdAt: '2026-12-16T14:59:59.999Z',
      passed: false,
      mobile: null,
    };
    const later = { ...first, createdAt: end.toISOString() };
    expect(latestScreenSummary(start, end, [later, first])).toEqual(first);
    expect(latestScreenSummary(start, end, [slow, later, first])).toEqual(slow);
    expect(latestScreenSummary(end, new Date(end.getTime() + 1), [first, slow])).toBeNull();
  });
  it('never substitutes test samples, an impossible aggregate or server timings for the screen', () => {
    for (const bad of [
      { ...first, commit: 'invalid' },
      { ...first, raw: [42] },
      { ...first, desktop: { ...summary, count: 19 } },
      { ...first, mobile: { ...summary, maxMs: 3 } },
      { ...first, desktop: { ...summary, p95Ms: 1200, maxMs: 1200 } },
      { ...first, mobile: null },
    ])
      expect(latestScreenSummary(start, end, [bad])).toBeNull();
    expect(latestScreenSummary(start, end, [])).toBeNull();
  });
});
