import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GENERATION_DRAIN_MS, SHUTDOWN_TIMEOUT_MS, stopGenerationAfterDrain } from './shutdown.js';

describe('the generation call of a stopping worker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('may answer for its share of the shutdown and is then aborted', () => {
    const stop = new AbortController();
    stopGenerationAfterDrain(stop);
    vi.advanceTimersByTime(GENERATION_DRAIN_MS - 1);
    expect(stop.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stop.signal.aborted).toBe(true);
  });

  it('leaves time to settle the aborted call before the process is forced to exit', () => {
    expect(SHUTDOWN_TIMEOUT_MS - GENERATION_DRAIN_MS).toBeGreaterThanOrEqual(10_000);
  });

  it('does not keep a drained process alive', () => {
    vi.useRealTimers();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    try {
      stopGenerationAfterDrain(new AbortController());
      const handle = timer.mock.results[0]!.value as NodeJS.Timeout;
      expect(handle.hasRef()).toBe(false);
      clearTimeout(handle);
    } finally {
      timer.mockRestore();
    }
  });
});
