'use client';

import type {
  AddSeriesOccurrenceBody,
  ChangeSeriesStateBody,
  CreateSeriesBody,
  CreateSeriesDraftBody,
  ReviewSeriesCalendarBody,
  ReviewSeriesChangeBody,
  SeriesDetail,
  SeriesList,
  UpdateSeriesRuleBody,
} from '@buddha/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, isApiError, unwrap, type Me } from '@/lib/api';
import { calendarAccessError } from '@/lib/admin-calendar';
import { ADMIN_CALENDAR_KEY } from './use-admin-calendar';
import { adminMarketKey, adminMarketQueryOptions, invalidateMarket } from './use-admin-markets';
import { ME_QUERY_KEY, refreshOwnMe } from './use-me';
import { useSessionChanged } from './use-session-changed';

const root = ['admin', 'series'] as const;
export const seriesListKey = (account: string) => [...root, account, 'list'] as const;
export const seriesDetailKey = (account: string, id: string) =>
  [...root, account, id.toLowerCase()] as const;

export function useAdminSeries(account: string) {
  return useQuery({
    queryKey: seriesListKey(account),
    queryFn: async ({ signal }): Promise<SeriesList> =>
      unwrap(await api.GET('/api/v1/admin/series', { signal })).data,
  });
}

export function useAdminSeriesDetail(account: string, id: string) {
  return useQuery({
    queryKey: seriesDetailKey(account, id),
    // Publication and independent edits can change the market without changing the series.
    staleTime: 0,
    queryFn: async ({ signal }): Promise<SeriesDetail> =>
      unwrap(await api.GET('/api/v1/admin/series/{id}', { params: { path: { id } }, signal })).data,
  });
}

export function useSeriesMarket(id: string | null | undefined) {
  return useQuery({ ...adminMarketQueryOptions(id ?? ''), staleTime: 0 });
}

type Write =
  | { kind: 'create'; body: CreateSeriesBody }
  | { kind: 'state'; id: string; body: ChangeSeriesStateBody }
  | { kind: 'rule'; id: string; body: UpdateSeriesRuleBody }
  | { kind: 'schedule'; id: string; occurrenceId?: string; body: AddSeriesOccurrenceBody }
  | { kind: 'calendar'; id: string; occurrenceId: string; body: ReviewSeriesCalendarBody }
  | { kind: 'draft'; id: string; occurrenceId: string; body: CreateSeriesDraftBody }
  | {
      kind: 'review';
      id: string;
      occurrenceId: string;
      marketId: string;
      body: ReviewSeriesChangeBody;
    };

async function write(change: Write): Promise<SeriesDetail> {
  if (change.kind === 'create')
    return unwrap(await api.POST('/api/v1/admin/series', { body: change.body })).data;
  const { id } = change;
  const params = { path: { id } };
  switch (change.kind) {
    case 'state':
      return unwrap(
        await api.POST('/api/v1/admin/series/{id}/state', { params, body: change.body }),
      ).data;
    case 'rule':
      return unwrap(await api.PUT('/api/v1/admin/series/{id}/rule', { params, body: change.body }))
        .data;
    case 'schedule':
      return change.occurrenceId
        ? unwrap(
            await api.PUT('/api/v1/admin/series/{id}/occurrences/{occurrenceId}', {
              params: { path: { id, occurrenceId: change.occurrenceId } },
              body: change.body,
            }),
          ).data
        : unwrap(
            await api.POST('/api/v1/admin/series/{id}/occurrences', { params, body: change.body }),
          ).data;
    case 'calendar':
      return unwrap(
        await api.POST('/api/v1/admin/series/{id}/occurrences/{occurrenceId}/calendar-review', {
          params: { path: { id, occurrenceId: change.occurrenceId } },
          body: change.body,
        }),
      ).data;
    case 'draft':
      return unwrap(
        await api.POST('/api/v1/admin/series/{id}/occurrences/{occurrenceId}/draft', {
          params: { path: { id, occurrenceId: change.occurrenceId } },
          body: change.body,
        }),
      ).data;
    case 'review':
      return unwrap(
        await api.POST('/api/v1/admin/series/{id}/occurrences/{occurrenceId}/review', {
          params: { path: { id, occurrenceId: change.occurrenceId } },
          body: change.body,
        }),
      ).data;
  }
}

export function useSeriesWrite() {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  return useMutation({
    mutationFn: write,
    onSuccess: async (detail, change) => {
      const account = change.body.expectedAccountId;
      const key = seriesDetailKey(account, detail.series.id);
      // Acknowledging a change does not reconfirm the schedule. Reload the calendar
      // before the review disappears, so an old cached event cannot re-enable drafts.
      if (change.kind === 'calendar')
        await client.invalidateQueries({ queryKey: ADMIN_CALENDAR_KEY });
      await client.cancelQueries({ queryKey: key });
      // Do not recreate private data after a session reset or roll back a newer revision.
      const me = client.getQueryData<Me>(ME_QUERY_KEY);
      if (me?.id === account && me.profile.role === 'admin') {
        client.setQueryData<SeriesDetail>(key, (old) =>
          old && old.series.revision >= detail.series.revision ? old : detail,
        );
      }
      if (change.kind === 'draft' || change.kind === 'review') {
        const marketId = detail.occurrences.find(
          (item) => item.id === change.occurrenceId,
        )?.marketId;
        if (marketId) void invalidateMarket(client, marketId);
      }
      await client.invalidateQueries({ queryKey: root });
    },
    onError(error, change) {
      if (sessionChanged(error)) return;
      if (calendarAccessError(error)) {
        void refreshOwnMe(client, change.body.expectedAccountId);
        void client.resetQueries({ queryKey: root });
        return;
      }
      if (isApiError(error, 'SERIES_CONFLICT') || isApiError(error, 'NOT_FOUND')) {
        void client.invalidateQueries({ queryKey: root });
        void client.invalidateQueries({ queryKey: ADMIN_CALENDAR_KEY });
        if (change.kind === 'review')
          void client.invalidateQueries({ queryKey: adminMarketKey(change.marketId) });
      }
    },
  });
}

export type SeriesWrite = ReturnType<typeof useSeriesWrite>;
