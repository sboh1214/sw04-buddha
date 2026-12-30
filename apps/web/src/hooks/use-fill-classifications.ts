'use client';
import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { api, unwrap, type AdminClassifiableFill, type FillClassification } from '@/lib/api';

export const CLASSIFICATIONS_KEY = ['admin', 'fill-classifications'] as const;
export const classifiableFillKey = (operator: string | undefined, fillId: string) =>
  [...CLASSIFICATIONS_KEY, operator, fillId, 'fill'] as const;
/** One fill's classifications, or every fill's without a `fillId`; latest revision first. */
export const classificationListKey = (operator: string | undefined, fillId?: string) =>
  [...CLASSIFICATIONS_KEY, operator, fillId, 'list'] as const;
type Pages = InfiniteData<
  { items: FillClassification[]; nextCursor: string | null },
  string | undefined
>;
function latestClassifiableFill(
  old: AdminClassifiableFill | undefined,
  fresh: AdminClassifiableFill,
) {
  return old && BigInt(old.classificationRevision) > BigInt(fresh.classificationRevision)
    ? old
    : fresh;
}

/** Puts the write's fill, and its classification at the head of the loaded lists it belongs to. */
export async function applyClassificationWrite(
  client: QueryClient,
  operator: string,
  fresh: AdminClassifiableFill,
) {
  await client.cancelQueries({ queryKey: [...CLASSIFICATIONS_KEY, operator] });
  if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return false;
  client.setQueryData<AdminClassifiableFill>(classifiableFillKey(operator, fresh.id), (old) =>
    latestClassifiableFill(old, fresh),
  );
  const added = fresh.classification;
  if (added === null) return true;
  for (const key of [
    classificationListKey(operator),
    classificationListKey(operator, added.fillId),
  ])
    client.setQueryData<Pages>(key, (old) => {
      const [first, ...rest] = old?.pages ?? [];
      if (!old || !first) return old;
      const newest = first.items[0];
      if (newest && BigInt(newest.revision) >= BigInt(added.revision)) return old;
      return { ...old, pages: [{ ...first, items: [added, ...first.items] }, ...rest] };
    });
  return true;
}
export function useClassifiableFill(operator: string | undefined, fillId: string) {
  return useQuery({
    queryKey: classifiableFillKey(operator, fillId),
    enabled: !!operator && !!fillId,
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/admin/fills/{fillId}', { params: { path: { fillId } }, signal }),
      ).data,
    structuralSharing: (old, fresh) =>
      latestClassifiableFill(
        old as AdminClassifiableFill | undefined,
        fresh as AdminClassifiableFill,
      ),
  });
}
export function useClassifications(operator: string | undefined, fillId: string | undefined) {
  return useInfiniteQuery({
    queryKey: classificationListKey(operator, fillId),
    enabled: !!operator,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const query = pageParam ? { cursor: pageParam } : {};
      const { data, meta } = unwrap(
        fillId === undefined
          ? await api.GET('/api/v1/admin/fill-classifications', { params: { query }, signal })
          : await api.GET('/api/v1/admin/fills/{fillId}/classifications', {
              params: { path: { fillId }, query },
              signal,
            }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}
