'use client';
import { isAccessRefusal } from '@/lib/query-client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MARKET_MAKER_TIMING_SETTINGS, ORDER_ACCEPTING_SETTING } from '@buddha/shared';
import {
  api,
  isApiError,
  isForAnotherAccount,
  type ReleaseSetting,
  type ReleaseSettingChange,
  type ApplyLaunchValuesBody,
  type ReleaseSettingChangeBody,
  unwrap,
} from '@/lib/api';
import { replaceReleaseSetting } from '@/lib/release-settings';
import { useSession } from '@/lib/use-session';
import { immediateMakerWrite, MakerControlOffline } from './use-market-maker-controls';

/**
 * 출시 설정 (#170). Under the `admin` root (`PRIVATE_QUERY_ROOTS`); the list and the change log share
 * this prefix, so one invalidation refreshes both.
 */
export const ADMIN_RELEASE_SETTINGS_KEY = ['admin', 'release-settings'] as const;
const LIST_KEY = [...ADMIN_RELEASE_SETTINGS_KEY, 'list'] as const;
const CHANGES_KEY = [...ADMIN_RELEASE_SETTINGS_KEY, 'changes'] as const;

/**
 * Every registered item in registry order (`GET /admin/release-settings`, unpaginated). The
 * undecided-only view filters this list rather than asking `?status=undecided`, so the screen
 * still knows whether the registry is empty and how many items it holds.
 */
export function useReleaseSettings(enabled = true) {
  return useQuery({
    queryKey: LIST_KEY,
    enabled,
    queryFn: async (): Promise<readonly ReleaseSetting[]> =>
      unwrap(await api.GET('/api/v1/admin/release-settings')).data,
  });
}

interface ReleaseSettingChangePage {
  items: ReleaseSettingChange[];
  nextCursor: string | null;
}

/** The change records of every item, newest first, 20 per page with 더 보기 (A-M2-5). */
export function useReleaseSettingChanges() {
  return useInfiniteQuery({
    queryKey: CHANGES_KEY,
    queryFn: async ({
      pageParam,
    }: {
      pageParam: string | undefined;
    }): Promise<ReleaseSettingChangePage> => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/release-settings/changes', {
          params: { query: pageParam ? { cursor: pageParam } : {} },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: ReleaseSettingChangePage) => last.nextCursor ?? undefined,
  });
}

export interface ChangeReleaseSettingVariables {
  key: string;
  body: ReleaseSettingChangeBody;
}

export function releaseSettingChangeOptions(settingKey?: string) {
  const send = async ({ key, body }: ChangeReleaseSettingVariables) => {
    if (settingKey !== undefined && key !== settingKey) throw new Error('Setting changed');
    return unwrap(
      await api.PATCH('/api/v1/admin/release-settings/{key}', {
        params: { path: { key } },
        body,
      }),
    ).data;
  };
  // #426. A timing decided or withdrawn can cancel all current maker
  // quotes. Never defer the confirmation to a later set of orders.
  return settingKey === undefined ||
    settingKey === ORDER_ACCEPTING_SETTING.key ||
    MARKET_MAKER_TIMING_SETTINGS.some((setting) => setting.key === settingKey)
    ? immediateMakerWrite(send)
    : { mutationFn: send };
}

/**
 * How a write of the settings ends. The list and the change log are re-read in one go (the new
 * record is the log's first row); a refusal from the API refreshes too — another admin may have
 * changed the item, or a release dropped it — and so does a request that never came back, which may
 * have been carried out: not awaited, so the admin is told at once and not after reads that fail
 * too. One not sent because the browser is offline (`MakerControlOffline`) refreshes nothing. The
 * cookie of another account (`isForAnotherAccount` — the body names the admin on
 * screen, ADR-0092) asks for the session again instead, so SessionCacheGuard empties the cache and
 * the screen shows who is really signed in.
 */
function useSettingWriteSettled() {
  const queryClient = useQueryClient();
  const { refetch: refetchSession } = useSession();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ADMIN_RELEASE_SETTINGS_KEY });
  return {
    refresh,
    onError: async (error: unknown) => {
      if (isForAnotherAccount(error)) {
        void refetchSession();
        return;
      }
      if (isApiError(error)) await refresh();
      else if (!(error instanceof MakerControlOffline)) void refresh();
    },
  };
}

/**
 * `PATCH /admin/release-settings/:key`: a new status and value with a reason. The answer is the
 * item as it now is: it is written over its copy first, then the list and the change log are
 * re-read. The toast and the dialog are the caller's, per `mutate`.
 */
export function useChangeReleaseSetting(key?: string, onAccessDenied?: () => void) {
  const queryClient = useQueryClient();
  const settle = useSettingWriteSettled();
  return useMutation({
    ...releaseSettingChangeOptions(key),
    onSuccess: (setting: ReleaseSetting) => {
      queryClient.setQueryData<readonly ReleaseSetting[]>(LIST_KEY, (list) =>
        replaceReleaseSetting(list, setting),
      );
      return settle.refresh();
    },
    onError: async (error: unknown) => {
      // Mutation callbacks run even when navigation unmounts the dialog.
      if (isAccessRefusal(error)) onAccessDenied?.();
      await settle.onError(error);
    },
  });
}

/**
 * `POST /admin/release-settings/launch-values`: every 미정 item the dialog listed takes its launch
 * value, all or none. The answer is the whole list, written over the cached one; the rest is as a
 * change of one item. Some of the values stop and restart the bots' quotes, so it is never sent
 * later than it was confirmed (`immediateMakerWrite`).
 */
export function useApplyLaunchValues() {
  const queryClient = useQueryClient();
  const settle = useSettingWriteSettled();
  return useMutation({
    ...immediateMakerWrite(
      async (body: ApplyLaunchValuesBody) =>
        unwrap(await api.POST('/api/v1/admin/release-settings/launch-values', { body })).data,
    ),
    onSuccess: (items: readonly ReleaseSetting[]) => {
      queryClient.setQueryData<readonly ReleaseSetting[]>(LIST_KEY, items);
      return settle.refresh();
    },
    onError: settle.onError,
  });
}
