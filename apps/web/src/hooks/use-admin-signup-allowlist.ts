'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError, isForAnotherAccount, type SignupAllowlist, unwrap } from '@/lib/api';
import { useSession } from '@/lib/use-session';
import { immediateMakerWrite } from './use-market-maker-controls';

/**
 * 가입 허용 목록 (#330, ADR-0174). Under the `admin` root (`PRIVATE_QUERY_ROOTS`): the list and its
 * summary are one answer, and every write answers the list as it left it.
 */
export const SIGNUP_ALLOWLIST_KEY = ['admin', 'signup-allowlist'] as const;

/** `GET /admin/signup-allowlist`: the entries and the summary #149 reads. */
export function useSignupAllowlist() {
  return useQuery({
    queryKey: SIGNUP_ALLOWLIST_KEY,
    queryFn: async ({ signal }): Promise<SignupAllowlist> =>
      unwrap(await api.GET('/api/v1/admin/signup-allowlist', { signal })).data,
  });
}

/**
 * What every write does with its answer: the list it left goes into the cache. A refusal reads the
 * list again — another admin may have changed it first — and the refusal that the cookie is another
 * account's (another tab signed in) refetches the session instead, so SessionCacheGuard empties
 * the cache. Toasts and field errors are the caller's.
 */
function useAllowlistWrite() {
  const queryClient = useQueryClient();
  const { refetch: refetchSession } = useSession();
  return {
    settle: (allowlist: SignupAllowlist) => {
      queryClient.setQueryData(SIGNUP_ALLOWLIST_KEY, allowlist);
    },
    onError: async (error: unknown) => {
      if (isForAnotherAccount(error)) {
        void refetchSession();
        return;
      }
      if (isApiError(error))
        await queryClient.invalidateQueries({ queryKey: SIGNUP_ALLOWLIST_KEY });
    },
  };
}

/** Every write names the admin on screen (`useOperatorId`, ADR-0091); the server checks it. */
interface Operator {
  expectedAccountId: string;
}

/**
 * The writes. Each is confirmed for the list on screen, so none is sent later than it was
 * confirmed: with the connection lost it is refused at once (`immediateMakerWrite`).
 */
export const signupAllowlistWrites = {
  /** `POST /admin/signup-allowlist`: numbers (digits or as typed), one reason. */
  add: immediateMakerWrite(
    async (body: Operator & { phones: string[]; reason: string }) =>
      unwrap(await api.POST('/api/v1/admin/signup-allowlist', { body })).data,
  ),
  /** `POST /admin/signup-allowlist/remove`: one number, with a reason — never the last. */
  remove: immediateMakerWrite(
    async (body: Operator & { phone: string; reason: string }) =>
      unwrap(await api.POST('/api/v1/admin/signup-allowlist/remove', { body })).data,
  ),
  /**
   * `POST /admin/signup-allowlist/clear`: every entry of the list on screen (`expectedRevision`)
   * goes, with a reason and the typed phrase.
   */
  clear: immediateMakerWrite(
    async (body: Operator & { expectedRevision: string; reason: string; confirmation: string }) =>
      unwrap(await api.POST('/api/v1/admin/signup-allowlist/clear', { body })).data,
  ),
};

export function useAddSignupAllowlist() {
  const { settle, onError } = useAllowlistWrite();
  return useMutation({
    ...signupAllowlistWrites.add,
    onSuccess: (result) => settle(result.allowlist),
    onError,
  });
}

export function useRemoveSignupAllowlist() {
  const { settle, onError } = useAllowlistWrite();
  return useMutation({ ...signupAllowlistWrites.remove, onSuccess: settle, onError });
}

export function useClearSignupAllowlist() {
  const { settle, onError } = useAllowlistWrite();
  return useMutation({ ...signupAllowlistWrites.clear, onSuccess: settle, onError });
}
