import { once } from 'node:events';
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { requireFreePort } from '../../e2e/restart-guards';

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
});
