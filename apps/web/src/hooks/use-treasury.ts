'use client';

import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import {
  api,
  isApiError,
  unwrap,
  type AdminTreasury,
  type TreasuryIssuance,
  type TreasuryIssueWrite,
} from '@/lib/api';
import { IdempotencyKeys } from '@/lib/idempotency';
import { TREASURY_ISSUE_INTENT } from '@/lib/treasury';

export const ADMIN_TREASURY_KEY = ['admin', 'treasury'] as const;
export const treasuryBalanceKey = [...ADMIN_TREASURY_KEY, 'balance'] as const;
export const treasuryHistoryKey = [...ADMIN_TREASURY_KEY, 'history'] as const;
type Pages = InfiniteData<
  { items: TreasuryIssuance[]; nextCursor: string | null },
  string | undefined
>;

/**
 * `POST /admin/treasury/issuances` with the tab's kept key for `by`: a send whose answer never came
 * (or came as a 5xx) is repeated with the same key, and the server answers the issuance it made.
 * Only an answer about the key's own issuance spends it: the issuance, or the refusal of another
 * amount or reason under it. Any other refusal (session, role, rate, input) issued nothing and says
 * nothing about a send whose answer was lost. It spends the id it was sent under alone: two sends
 * may share one, and by the time the later answer comes the next issuance may hold a newer id.
 * `sent` holds the id the open dialog waits on: another send of it may have spent the kept key, and
 * this dialog's next press must still repeat its own.
 */
export async function issueTreasury(
  by: string,
  draft: { amountCoin: string; reason: string },
  keys = new IdempotencyKeys(by, undefined, 'treasury-issue-key'),
  sent: { key: string | null } = { key: null },
): Promise<TreasuryIssueWrite> {
  const key = (sent.key ??= keys.take(TREASURY_ISSUE_INTENT));
  const settle = (status: number) => {
    keys.settle(TREASURY_ISSUE_INTENT, status, key);
    sent.key = null;
  };
  const result = await api.POST('/api/v1/admin/treasury/issuances', {
    params: { header: { 'Idempotency-Key': key } },
    body: { expectedAccountId: by, amountCoin: draft.amountCoin, reason: draft.reason },
  });
  try {
    const { data } = unwrap(result);
    settle(result.response.status);
    return data;
  } catch (error) {
    if (isApiError(error, 'DUPLICATE_REQUEST')) settle(result.response.status);
    throw error;
  }
}

export async function applyTreasuryWrite(
  client: QueryClient,
  operator: string,
  fresh: TreasuryIssueWrite,
) {
  if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return false;
  await client.cancelQueries({ queryKey: ADMIN_TREASURY_KEY });
  if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return false;
  const oldBalance = client.getQueryData<AdminTreasury>(treasuryBalanceKey);
  // Only a larger cumulative issuance proves that this snapshot is newer. Allocation,
  // recall and actual-balance restoration can change balances without changing issuance;
  // an equal-issuance POST must preserve the cached balance until the follow-up GET.
  if (!oldBalance || BigInt(fresh.treasury.issuedCoin) > BigInt(oldBalance.issuedCoin))
    client.setQueryData(treasuryBalanceKey, fresh.treasury);
  client.setQueryData<Pages>(treasuryHistoryKey, (old) => {
    const [first, ...rest] = old?.pages ?? [];
    if (!old || !first) return old;
    const newest = first.items[0];
    // An older issuance (a repeated send's answer) sits on a page of its own or behind the cursor.
    if (
      old.pages.some((page) => page.items.some((row) => row.id === fresh.issuance.id)) ||
      (newest && fresh.issuance.issuedAt < newest.issuedAt)
    )
      return old;
    return { ...old, pages: [{ ...first, items: [fresh.issuance, ...first.items] }, ...rest] };
  });
  return true;
}

export function useTreasury() {
  return useQuery({
    queryKey: treasuryBalanceKey,
    queryFn: async ({ signal }) => unwrap(await api.GET('/api/v1/admin/treasury', { signal })).data,
  });
}

export function useTreasuryHistory() {
  return useInfiniteQuery({
    queryKey: treasuryHistoryKey,
    queryFn: async ({
      pageParam,
      signal,
    }: {
      pageParam: string | undefined;
      signal: AbortSignal;
    }) => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/treasury/history', {
          params: { query: pageParam ? { cursor: pageParam } : {} },
          signal,
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor ?? undefined,
  });
}
