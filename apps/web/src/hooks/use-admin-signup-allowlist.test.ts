import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { signupAllowlistWrites } from './use-admin-signup-allowlist';
import { MakerControlOffline } from './use-market-maker-controls';

const body = {
  expectedAccountId: 'admin-a',
  reason: '공개 출시',
  phones: ['01012345678'],
  phone: '01012345678',
  expectedRevision: 'a'.repeat(64),
  confirmation: '목록 비우기',
};

describe('signup allowlist writes', () => {
  it.each([
    ['add', '/api/v1/admin/signup-allowlist'],
    ['remove', '/api/v1/admin/signup-allowlist/remove'],
    ['clear', '/api/v1/admin/signup-allowlist/clear'],
  ] as const)(
    'refuses to %s while offline, and sends nothing on the reconnect',
    async (write, path) => {
      const client = new QueryClient();
      const post = vi.spyOn(api, 'POST').mockRejectedValue(new Error('response lost'));
      const connected = onlineManager.isOnline();
      const mutate = () => {
        const observer = new MutationObserver<unknown, Error, typeof body>(
          client,
          signupAllowlistWrites[write],
        );
        return observer.mutate(body);
      };
      try {
        client.mount();
        onlineManager.setOnline(false);
        await expect(mutate()).rejects.toBeInstanceOf(MakerControlOffline);
        onlineManager.setOnline(true);
        await client.resumePausedMutations();
        expect(post).not.toHaveBeenCalled();
        // A new confirmation is sent once, never again by itself.
        await expect(mutate()).rejects.toThrow('response lost');
        expect(post).toHaveBeenCalledExactlyOnceWith(path, { body });
      } finally {
        client.unmount();
        client.clear();
        onlineManager.setOnline(connected);
        post.mockRestore();
      }
    },
  );
});
