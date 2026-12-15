'use client';

import { Alert, Button, Skeleton } from '@chakra-ui/react';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { copy } from '@/copy';
import { refreshOwnMe, useMe } from '@/hooks/use-me';
import { calendarAccessError } from '@/lib/admin-calendar';
import { isApiError, isForAnotherAccount } from '@/lib/api';
import { refreshFailed } from '@/lib/query-client';
import { labels } from './series-copy';

export function SeriesAlert({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <Alert.Root status="error" role="alert">
      <Alert.Indicator />
      <Alert.Description>{message}</Alert.Description>
      {retry && (
        <Button size="sm" variant="outline" onClick={retry}>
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

type Read = {
  error: unknown;
  isLoadingError: boolean;
  isRefetchError: boolean;
  refetch: () => Promise<{ isSuccess: boolean }>;
};

// Refetching clears a first-read error before the next response arrives. A transport
// failure may then replace a refusal. Only a successful retry can restore access.
export function useSeriesDenial(account: string, queries: Read[]) {
  const [held, setHeld] = useState<{ account: string; message: string } | null>(null);
  const client = useQueryClient();
  const refusal = queries.map(({ error }) => calendarAccessError(error)).find(Boolean);
  const message = refusal ?? (held?.account === account ? held.message : null);
  if (held && held.account !== account) setHeld(null);
  if (refusal && (held?.account !== account || held.message !== refusal))
    setHeld({ account, message: refusal });
  useEffect(() => {
    if (message === copy.errPostOnboarding && account) void refreshOwnMe(client, account);
  }, [message, account, client]);
  if (!message) return null;
  const retry = () => {
    void Promise.all(queries.map((query) => query.refetch())).then((results) => {
      if (results.length && results.every((result) => result.isSuccess))
        setHeld((current) => (current?.account === account ? null : current));
    });
  };
  return <SeriesAlert message={message} retry={retry} />;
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
  const denied = useSeriesDenial(me.data?.id ?? '', [me]);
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
    for (const query of queries)
      if (query.isLoadingError || refreshFailed(query)) void query.refetch();
  };
  if (queries.some((query) => query.isLoadingError))
    return <SeriesAlert message={copy.errUnknown} retry={retry} />;
  return (
    <>
      {queries.some(refreshFailed) && <SeriesRefreshWarning retry={retry} />}
      {children ?? <Skeleton height="24" />}
    </>
  );
}
