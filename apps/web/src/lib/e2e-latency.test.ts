import { describe, expect, it } from 'vitest';
import { report } from '../../e2e/latency/reporter';
import { aggregate, elapsed, PAIRS, PROJECTS } from '../../e2e/latency/stats';

const sha = 'ab'.repeat(20);
const confirmed = '2026-12-14T23:59:59.911Z';
const fast = (length: number) => Array.from({ length }, (_, i) => 50 + i);
const result = (book = fast(PAIRS * 2), trade = fast(PAIRS)) => ({
  status: 'passed' as const,
  annotations: [
    { type: 'debug', description: 'https://private.invalid/member?token=private' },
    ...book.map((ms) => ({ type: 'book', description: String(ms) })),
    ...trade.map((ms) => ({ type: 'trade', description: String(ms) })),
  ],
});

describe('synthetic confirmation to visible screen latency', () => {
  it('starts at post-commit confirmation and rejects missing timestamps or backward clocks', () => {
    expect(elapsed(confirmed, Date.parse('2026-12-15T00:00:00.041Z'))).toBe(130);
    expect(() => elapsed(undefined, Date.now())).toThrow();
    expect(() => elapsed('invalid', Date.now())).toThrow();
    expect(() => elapsed(confirmed, Date.parse(confirmed) - 1)).toThrow();
  });

  it('takes the inclusive nearest-rank 95th percentile per topic without excluding slow readings', () => {
    expect(aggregate('trade', [2400, ...fast(18), 1000])).toEqual({
      topic: 'trade',
      count: 20,
      expected: 20,
      p95Ms: 1000,
      maxMs: 2400,
      passed: true,
    });
    expect(aggregate('book', [2100, 1010, 1001, ...fast(37)])).toMatchObject({
      count: 40,
      expected: 40,
      p95Ms: 1001,
      maxMs: 2100,
      passed: false,
    });
  });

  it('rejects short, excess, and invalid runs even if the valid samples are fast', () => {
    for (const samples of [[], fast(19), fast(21), [...fast(19), -1], [...fast(20), NaN]]) {
      expect(aggregate('trade', samples)).toMatchObject({ p95Ms: null, passed: false });
    }
  });

  it('retains only a tested commit and fixed per-viewport aggregates, including on failure', () => {
    const all = new Map(PROJECTS.map((project) => [project, result()]));
    const good = report(sha, all, true);
    expect(good.record).toMatchObject({ commit: sha, passed: true, targetMs: 1000 });
    expect(good.record.rows).toHaveLength(4);
    expect(good.record.rows.every((row) => row.passed)).toBe(true);
    expect(good.summary).toContain(sha);
    expect(report(sha, all, false).record.passed).toBe(false);
    all.set('mobile-375', result(fast(40), [...fast(18), 1001, 1001]));
    const slow = report(sha, all, true);
    expect(slow.record.passed).toBe(false);
    expect(slow.record.rows.filter((row) => !row.passed)).toEqual([
      {
        project: 'mobile-375',
        topic: 'trade',
        count: 20,
        expected: 20,
        p95Ms: 1001,
        maxMs: 1001,
        passed: false,
      },
    ]);
    all.delete('desktop-1280');
    const partial = report('https://private.invalid/', all, true);
    expect(partial.record.commit).toBe('unknown');
    expect(partial.record.rows.at(-1)).toMatchObject({ count: 0, p95Ms: null, passed: false });
    expect(JSON.stringify({ good, slow, partial })).not.toMatch(/https:|private|annotations/);
  });
});
