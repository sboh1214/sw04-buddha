import { describe, expect, it, vi } from 'vitest';
import { blockedSources, offlineProbe, probeUrls } from './review-evidence.js';

describe('source checks for a bulk chunk', () => {
  it('treats both spellings of a reserved .invalid hostname as unavailable', async () => {
    const backgroundLinks = ['https://news.invalid./release', 'https://news.invalid/release'];
    expect(await Promise.all(backgroundLinks.map(offlineProbe))).toEqual([false, false]);
    expect(blockedSources({ primarySource: null, fallbackSources: [], backgroundLinks })).toEqual([
      'backgroundLinks.0',
      'backgroundLinks.1',
    ]);
  });

  it('shares one request across normalized spellings and fragments but preserves each result', async () => {
    const aliases = ['https://EXAMPLE.com', 'https://example.com/', 'https://example.com/#report'];
    const blocked = 'https://example.com/#token=secret';
    const queried = 'https://example.com/?report=2';
    const probe = vi.fn((url: string) => Promise.resolve(url !== queried));
    const checked = await probeUrls(probe, new Set([...aliases, blocked, queried]));
    expect(probe).toHaveBeenCalledTimes(2);
    for (const alias of aliases) expect(checked.get(alias)).toBe(true);
    expect(checked.get(blocked)).toBe(false);
    expect(checked.get(queried)).toBe(false);
  });

  it('limits concurrent starts and treats a probe failure as a warning', async () => {
    const urls = new Set(Array.from({ length: 30 }, (_, i) => 'https://example.com/' + String(i)));
    let active = 0;
    let high = 0;
    const results = await probeUrls(async (url) => {
      high = Math.max(high, ++active);
      await Promise.resolve();
      active--;
      if (url === 'https://example.com/1') throw new Error('failed');
      return true;
    }, urls);
    expect(high).toBe(12);
    expect(results.size).toBe(urls.size);
    expect(results.get('https://example.com/1')).toBe(false);
  });

  it('leaves queued links unverified past the admission deadline', async () => {
    vi.useFakeTimers();
    try {
      const urls = new Set(
        Array.from({ length: 13 }, (_, i) => 'https://example.com/' + String(i)),
      );
      const checking = probeUrls(
        () => new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000)),
        urls,
      );
      await vi.advanceTimersByTimeAsync(10_000);
      const results = await checking;
      expect(results.size).toBe(12);
      expect(results.has('https://example.com/12')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
