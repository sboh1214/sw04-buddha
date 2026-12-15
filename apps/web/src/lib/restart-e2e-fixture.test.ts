import { once } from 'node:events';
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { requireFreePort, restartLifecycle } from '../../e2e/restart-guards';

vi.mock('../../e2e/global-setup', () => ({ default: vi.fn() }));

describe('restart E2E isolation (#472)', () => {
  it.each(['127.0.0.1', '::1'])('rejects localhost when only %s is occupied', async (host) => {
    const server = createServer((socket) => socket.destroy());
    server.listen(0, host);
    try {
      await once(server, 'listening');
    } catch (error) {
      if (
        host === '::1' &&
        error instanceof Error &&
        'code' in error &&
        (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL')
      )
        return;
      throw error;
    }
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected local TCP port');
      const url = new URL('http://localhost:' + String(address.port));
      await expect(requireFreePort(url)).rejects.toThrow('unused service ports');
      expect(server.listening).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it.each(['stopApiAndWorker', 'startApi', 'startWorker'] as const)(
    'waits for %s before a timed-out test restores the TTL',
    async (operation) => {
      const done = Promise.withResolvers<void>();
      const actions = {
        stopApiAndWorker: vi.fn(() => done.promise),
        startApi: vi.fn(() => done.promise),
        startWorker: vi.fn(() => done.promise),
        ensureApiForCleanup: vi.fn(() => Promise.resolve()),
      };
      const stack = restartLifecycle(actions);
      const running = stack[operation]();
      const restoring = stack.ensureApiForCleanup();
      await Promise.resolve();
      expect(actions[operation]).toHaveBeenCalledOnce();
      expect(actions.ensureApiForCleanup).not.toHaveBeenCalled();
      await expect(stack.startApi()).rejects.toThrow('cleanup already started');
      done.resolve();
      await Promise.all([running, restoring]);
      expect(actions.ensureApiForCleanup).toHaveBeenCalledOnce();
    },
  );

  it('retains the startup error and allows cleanup recovery after disposal', async () => {
    const ready = Promise.withResolvers<void>();
    const dispose = vi.fn();
    const recover = vi.fn(() => Promise.resolve());
    const stack = restartLifecycle({
      stopApiAndWorker: vi.fn(),
      startWorker: vi.fn(),
      startApi: () => ready.promise.finally(dispose),
      ensureApiForCleanup: recover,
    });
    const running = stack.startApi();
    const restoring = stack.ensureApiForCleanup();
    ready.reject(new Error('readiness timeout'));
    await expect(running).rejects.toThrow('readiness timeout');
    await restoring;
    expect(dispose).toHaveBeenCalledBefore(recover);
    await stack.ensureApiForCleanup();
    expect(recover).toHaveBeenCalledTimes(2);
  });
});
