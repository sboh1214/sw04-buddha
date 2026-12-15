'use client';

import { Alert, Button, Skeleton, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { useMe } from '@/hooks/use-me';
import { useSession } from '@/lib/use-session';

// Another tab may change the cookie before better-auth observes the new
// account. A second GET /me alone would keep naming the same other person.
export function retryMissingProfile(
  profile: { data?: { id: string }; refetch: () => unknown },
  session: { data?: { user: { id: string } } | null; refetch: () => unknown },
) {
  if (profile.data && profile.data.id !== session.data?.user.id) void session.refetch();
  void profile.refetch();
}

/**
 * What a settings card shows while `GET /me` has not produced a profile: the skeleton until
 * the query settles, then a recoverable error. Both cards that need the profile observe the
 * same `['me']` query, so this lives in one place and they render identical states.
 *
 * The error is only for "signed in, but the profile did not arrive" — the one state a retry
 * can fix. Signing out removes the `['me']` cache while better-auth's session atom still
 * holds the old session, so without the `isFetching` and `isLoggedIn` guards both cards
 * would flash a failure on a perfectly good logout, and a client that has no session at all
 * would get a retry button that can never load anything (the query is disabled).
 *
 * Under `components/` since #124 (ADR-0143; ADR-0142 결과 3 '모듈 층'): MY's lists, the history's
 * and the detail's 내 포지션 draw it too, and a component never imports from `app/`.
 *
 * Deliberately no `role="alert"`: the cards that need the profile — the password card too, since
 * ADR-0091 — mount this at once, so an assertive live region would announce the same sentence
 * once for each.
 */
export function ProfileUnavailable({ height = '10' }: { height?: string }) {
  const profile = useMe();
  const session = useSession();
  if (profile.isPending || profile.isFetching || !profile.isLoggedIn)
    return <Skeleton height={height} />;
  return (
    <Stack gap="3" align="flex-start">
      <Alert.Root status="error">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Description>{copy.errProfileLoad}</Alert.Description>
        </Alert.Content>
      </Alert.Root>
      <Button size="sm" variant="outline" onClick={() => retryMissingProfile(profile, session)}>
        {copy.retry}
      </Button>
    </Stack>
  );
}
