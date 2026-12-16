'use client';

import {
  type AdminDailyCheck,
  type AdminDailyCheckBody,
  type AdminDailyOperations,
  kstDatePlusDays,
  kstStartOfDate,
} from '@buddha/shared';
import {
  type InfiniteData,
  type QueryClient,
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api, type Me, unwrap } from '@/lib/api';
import { isAccessRefusal, readRefusal, restartQueries } from '@/lib/query-client';
import {
  ADMIN_OPERATIONS_FAILURES_KEY,
  ADMIN_OPERATIONS_KEY,
  type AdminFailuresPage,
} from './use-admin-operations';
import { useInstantReached } from './use-instant-reached';
import { ME_QUERY_KEY, refreshOwnMe } from './use-me';
import { useSessionChanged } from './use-session-changed';

const path = '/api/v1/admin/operations/today';
export const dailyOperationsKey = (account: string) =>
  [...ADMIN_OPERATIONS_KEY, 'today', account] as const;

// Keep the server clock with its snapshot across renders, including a local
// patch of the check. Do not turn an operator's device date into a write target.
export function observedDay(data: AdminDailyOperations, observedAt: number) {
  const clock = { serverAt: Date.parse(data.asOf), observedAt };
  const midnight = kstStartOfDate(kstDatePlusDays(data.day, 1));
  return { ...data, clock, midnight: midnight.toISOString() };
}
type DailyRead = ReturnType<typeof observedDay>;

// The daily card has gcTime 0. On returning to it, a complete failures
// list can still supply the previous count. Never compare a partial page.
function cachedRetryCount(client: QueryClient) {
  const list = client.getQueryData<InfiniteData<AdminFailuresPage>>(ADMIN_OPERATIONS_FAILURES_KEY);
  if (list?.pages.at(-1)?.nextCursor !== null) return undefined;
  return list.pages.reduce((n, page) => n + page.items.filter((row) => row.retryable).length, 0);
}

export function dailyOperationsOptions(account: string) {
  const queryKey = dailyOperationsKey(account);
  return {
    queryKey,
    queryFn: async ({ signal, client }: { signal: AbortSignal; client: QueryClient }) => {
      const { data } = unwrap(await api.GET(path, { signal }));
      // The failures list can already be open under this card. Replace an
      // older in-flight page on count changes, or mark a cached list stale.
      const previous =
        client.getQueryData<DailyRead>(queryKey)?.settlementRetries ?? cachedRetryCount(client);
      if (!signal.aborted && previous !== undefined && previous !== data.settlementRetries)
        void restartQueries(client, ADMIN_OPERATIONS_FAILURES_KEY);
      return observedDay(data, performance.now());
    },
    // No timer for the existing queues. Re-read this card on focus and
    // remount, at midnight, and after writes or an explicit refresh.
    staleTime: 0,
    gcTime: 0,
    retry: false,
  };
}

function adminPresent(client: QueryClient, operator: string) {
  const me = client.getQueryState<Me>(ME_QUERY_KEY);
  return (
    me?.data?.id === operator &&
    me.data.profile?.role === 'admin' &&
    me.status === 'success' &&
    !readRefusal(client, ME_QUERY_KEY)
  );
}

export function dailyCheckOptions(
  client: QueryClient,
  sessionChanged: (error: unknown) => boolean,
) {
  return {
    // Never pause a completion for replay after reconnect.
    networkMode: 'always' as const,
    retry: false,
    mutationFn: async (body: AdminDailyCheckBody): Promise<AdminDailyCheck> => {
      const key = dailyOperationsKey(body.expectedAccountId);
      const query = client.getQueryState<DailyRead>(key);
      const day = query?.data;
      if (
        !onlineManager.isOnline() ||
        !adminPresent(client, body.expectedAccountId) ||
        !day ||
        day.day !== body.expectedDay ||
        day.check ||
        query?.status !== 'success' ||
        query.fetchStatus !== 'idle' ||
        readRefusal(client, key) ||
        day.clock.serverAt + performance.now() - day.clock.observedAt >= Date.parse(day.midnight)
      )
        throw new Error('Daily check needs a current snapshot');
      return unwrap(await api.POST(path, { body })).data;
    },
    onSuccess: (
      check: AdminDailyCheck,
      { expectedAccountId: account, expectedDay }: AdminDailyCheckBody,
    ) => {
      const key = dailyOperationsKey(account);
      if (!adminPresent(client, account) || readRefusal(client, key) || check.day !== expectedDay)
        return;
      // A concurrent completion returns the original actor. Do not replace
      // that actor with our operator or patch a different day's counts.
      client.setQueryData<DailyRead>(key, (held) =>
        held?.day === expectedDay && !held.check ? { ...held, check } : undefined,
      );
    },
    onSettled: (_: AdminDailyCheck | undefined, error: Error | null, body: AdminDailyCheckBody) => {
      const account = body.expectedAccountId;
      if (!adminPresent(client, account)) return;
      if (error && sessionChanged(error)) return;
      if (isAccessRefusal(error)) {
        void refreshOwnMe(client, account);
        return;
      }
      // expectedDay stale (midnight under the lock) and ambiguous failures
      // both need a read, never a new POST using a different day.
      const key = dailyOperationsKey(account);
      const held = client.getQueryData<DailyRead>(key);
      if (held?.day === body.expectedDay && !readRefusal(client, key))
        return client.invalidateQueries({ queryKey: key, exact: true });
    },
  };
}

export function useAdminDailyOperations(operator: string) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const read = useQuery(dailyOperationsOptions(operator));
  const write = useMutation(dailyCheckOptions(client, sessionChanged));
  const expired = useInstantReached(
    read.data?.midnight ?? null,
    read.data?.clock,
    () => void read.refetch(),
  );
  const denied =
    readRefusal(client, dailyOperationsKey(operator)) ??
    (isAccessRefusal(read.error) ? read.error : isAccessRefusal(write.error) ? write.error : null);
  return { read, write, expired, denied };
}
