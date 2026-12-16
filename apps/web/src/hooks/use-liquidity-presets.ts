'use client';

import type {
  ChangeLiquidityPresetBody,
  LiquidityPreset,
  LiquidityPresetRef,
} from '@buddha/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, unwrap } from '@/lib/api';
import { presetHeads, presetRef } from '@/lib/liquidity-presets';
import { isAccessRefusal, readRefusal } from '@/lib/query-client';
import { ADMIN_RELEASE_SETTINGS_KEY } from './use-admin-release-settings';
import { immediateMakerWrite } from './use-market-maker-controls';
import { ME_QUERY_KEY, useMe } from './use-me';
import { useSessionChanged } from './use-session-changed';

// A change to release standards can advance the built-in preset too.
export const liquidityPresetsKey = (operator: string | undefined) =>
  [...ADMIN_RELEASE_SETTINGS_KEY, 'liquidity-presets', operator] as const;

export function useLiquidityPresets() {
  const me = useMe();
  const client = useQueryClient();
  // The same account can lose its role while its cached list is still fresh.
  const accountDenied =
    (!me.isPending && !me.isLoggedIn) ||
    (me.data != null && me.data.profile?.role !== 'admin') ||
    isAccessRefusal(me.error) ||
    !!readRefusal(client, ME_QUERY_KEY);
  const operator = accountDenied ? undefined : me.data?.id;
  const queryKey = liquidityPresetsKey(operator);
  const query = useQuery({
    queryKey,
    enabled: !!operator,
    queryFn: async ({ signal }): Promise<LiquidityPreset[]> =>
      unwrap(await api.GET('/api/v1/admin/liquidity-presets', { signal })).data.items,
  });
  // Refetch errors keep old query data. Never show private rows after access was denied.
  const denied = accountDenied || isAccessRefusal(query.error) || !!readRefusal(client, queryKey);
  const items = operator && query.isSuccess && !denied ? query.data : [];
  return {
    accountDenied,
    denied,
    items,
    heads: presetHeads(items),
    pending: query.isPending,
    retry: accountDenied ? me.refetch : query.refetch,
    refreshing: accountDenied ? me.isFetching : query.isFetching,
  };
}

/** Keep the exact version the operator saw. No automatic switch if a newer
 * release, revision or archive arrives while the form is open. */
export function usePresetSelection(current?: LiquidityPresetRef) {
  const { heads, pending, retry, refreshing, denied } = useLiquidityPresets();
  const choices = heads.filter((row) => !row.archived);
  const [pin, setPin] = useState<LiquidityPresetRef | undefined>(
    () => current && presetRef(current),
  );
  const standard = choices.find((row) => row.standard);
  if (denied && pin) setPin(undefined);
  // After a denied read destroys an editor, restart from the market's saved pin.
  if (!pin && standard) setPin(presetRef(current ?? standard));
  const selected = choices.find((row) => row.id === pin?.id && row.version === pin.version);
  return {
    denied,
    choices,
    selected,
    pending,
    retry,
    refreshing,
    pick: (row: LiquidityPreset) => setPin(presetRef(row)),
  };
}

export function usePresetChange(
  done: () => void,
  mismatch: () => void,
  denied: (error: unknown) => void,
) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  return useMutation({
    ...immediateMakerWrite(
      async (body: ChangeLiquidityPresetBody) =>
        unwrap(await api.POST('/api/v1/admin/liquidity-presets', { body })).data,
    ),
    onSettled: async (_, error, { expectedAccountId }) => {
      const current = () =>
        client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id === expectedAccountId;
      if (!current()) return;
      if (error && sessionChanged(error)) return mismatch();
      const queryKey = liquidityPresetsKey(expectedAccountId);
      // An ambiguous failure may have committed. Reload before another revision.
      await client.cancelQueries({ queryKey });
      if (!current()) return;
      if (!error) done();
      else if (isAccessRefusal(error)) denied(error);
      void client.invalidateQueries({ queryKey });
    },
  });
}
