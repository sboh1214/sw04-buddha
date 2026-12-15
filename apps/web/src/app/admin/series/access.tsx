'use client';

import { Alert, Button, Skeleton } from '@chakra-ui/react';
import { type QueryKey, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { copy } from '@/copy';
import { ME_QUERY_KEY, refreshOwnMe, useMe } from '@/hooks/use-me';
import { calendarAccessError } from '@/lib/admin-calendar';
import { isApiError, isForAnotherAccount } from '@/lib/api';
import { readRefusal, refreshFailed } from '@/lib/query-client';
import { labels } from './series-copy';

export function SeriesAlert({
  message,
  retry,
  loading,
}: {
  message: string;
  retry?: () => void;
  loading?: boolean;
}) {
  return (
    <Alert.Root status="error" role="alert">
      <Alert.Indicator />
      <Alert.Description>{message}</Alert.Description>
      {retry && (
        <Button size="sm" variant="outline" onClick={retry} loading={loading}>
          {copy.retry}
        </Button>
      )}
    </Alert.Root>
  );
}

export function writeError(error: unknown) {
  if (isForAnotherAccount(error)) return copy.sessionChanged;
  if (isApiError(error, 'SERIES_CONFLICT')) return labels.conflict;
  if (isApiError(error, 'VALIDATION_ERROR') || isApiError(error, 'NOT_FOUND'))
    return labels.invalid;
  return calendarAccessError(error) ?? copy.errUnknown;
}

type Read = readonly [
  QueryKey,
  {
    error: unknown;
    isFetching: boolean;
    isLoadingError: boolean;
    isRefetchError: boolean;
    refetch: () => Promise<unknown>;
  },
];

// Keep the refusal visible until the read itself reports success. A retry
// promise can resolve before React receives the new query props.
export function useSeriesDenial(account: string, queries: Read[]) {
  const client = useQueryClient();
  const reads = queries.map(([key, query]) => ({
    current: calendarAccessError(query.error),
    remembered: calendarAccessError(readRefusal(client, key)),
    query,
  }));
  const refused = reads.find((read) => read.current) ?? reads.find((read) => read.remembered);
  const message = refused?.current ?? refused?.remembered;
  const needsOnboarding =
    message === copy.errPostOnboarding ||
    reads.some((read) => read.current === copy.errPostOnboarding);
  useEffect(() => {
    if (needsOnboarding && account) void refreshOwnMe(client, account);
  }, [needsOnboarding, account, client]);
  if (!message) return null;
  const retry = () => {
    for (const [, query] of queries) void query.refetch();
  };
  return <SeriesAlert message={message} retry={retry} loading={refused?.query.isFetching} />;
}

export function SeriesRefreshWarning({ retry }: { retry: () => void }) {
  return (
    <Alert.Root status="warning" role="status">
      <Alert.Indicator />
      <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
      <Button type="button" size="sm" variant="outline" onClick={retry}>
        {copy.retry}
      </Button>
    </Alert.Root>
  );
}

// Key the entire form and all its dialogs by the account on screen. Switching operators
// in place must also discard unchecked drafts and any in-flight mutation callbacks.
export function SeriesAccess({ children }: { children: (account: string) => ReactNode }) {
  const me = useMe();
  const denied = useSeriesDenial(me.data?.id ?? '', [[ME_QUERY_KEY, me]]);
  if (!me.isPending && !me.isLoggedIn) return <SeriesAlert message={copy.errUnauthenticated} />;
  if (denied) return denied;
  if (me.isLoadingError)
    return <SeriesAlert message={copy.errUnknown} retry={() => void me.refetch()} />;
  if (!me.data)
    return me.isPending ? (
      <Skeleton height="24" />
    ) : (
      <SeriesAlert message={copy.errUnauthenticated} />
    );
  if (me.data.profile.role !== 'admin') return <SeriesAlert message={copy.adminOnly} />;
  return (
    <div key={me.data.id}>
      {me.isRefetchError && <SeriesRefreshWarning retry={() => void me.refetch()} />}
      {children(me.data.id)}
    </div>
  );
}

export function SeriesReads({
  account,
  queries,
  otherReads = [],
  children,
}: {
  account: string;
  queries: Read[];
  /** Reads with their own inline loading and retry states, e.g. the theme picker. */
  otherReads?: Read[];
  children: ReactNode;
}) {
  const denied = useSeriesDenial(account, [...queries, ...otherReads]);
  if (denied) return denied;
  const retry = () => {
    for (const [, query] of queries)
      if (query.isLoadingError || refreshFailed(query)) void query.refetch();
  };
  if (queries.some(([, query]) => query.isLoadingError))
    return <SeriesAlert message={copy.errUnknown} retry={retry} />;
  return (
    <>
      {queries.some(([, query]) => refreshFailed(query)) && <SeriesRefreshWarning retry={retry} />}
      {children ?? <Skeleton height="24" />}
    </>
  );
}
