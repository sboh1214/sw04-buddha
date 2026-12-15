'use client';

import { Alert, Button, Skeleton } from '@chakra-ui/react';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { copy } from '@/copy';
import { refreshOwnMe, useMe } from '@/hooks/use-me';
import { calendarAccessError } from '@/lib/admin-calendar';
import { isApiError, isForAnotherAccount } from '@/lib/api';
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

// Key the entire form and all its dialogs by the account on screen. Switching operators
// in place must also discard unchecked drafts and any in-flight mutation callbacks.
export function SeriesAccess({ children }: { children: (account: string) => ReactNode }) {
  const me = useMe();
  if (me.error)
    return (
      <SeriesAlert
        message={calendarAccessError(me.error) ?? copy.errUnknown}
        retry={() => void me.refetch()}
      />
    );
  if (!me.data) return <Skeleton height="24" />;
  if (me.data.profile.role !== 'admin') return <SeriesAlert message={copy.adminOnly} />;
  return <div key={me.data.id}>{children(me.data.id)}</div>;
}

type Read = { error: unknown; isError: boolean; refetch: () => Promise<unknown> };
export function SeriesReads({
  account,
  queries,
  children,
}: {
  account: string;
  queries: Read[];
  children: ReactNode;
}) {
  const client = useQueryClient();
  const denial = queries.map(({ error }) => calendarAccessError(error)).find(Boolean);
  useEffect(() => {
    if (denial === copy.errPostOnboarding) void refreshOwnMe(client, account);
  }, [denial, account, client]);
  if (queries.some(({ isError }) => isError))
    return (
      <SeriesAlert
        message={denial ?? copy.errUnknown}
        retry={() => {
          for (const query of queries) void query.refetch();
        }}
      />
    );
  return children ?? <Skeleton height="24" />;
}
