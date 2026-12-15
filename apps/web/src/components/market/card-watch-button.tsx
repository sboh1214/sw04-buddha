'use client';

import { IconButton, Skeleton } from '@chakra-ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { fetchMe, ME_QUERY_KEY } from '@/hooks/use-me';
import { updateWatchOptions, useWatchPressPending } from '@/hooks/use-watchlist';
import { cardWatchQueryOptions } from '@/lib/card-watch';
import { cardWatchLoginPath } from '@/lib/nav';
import { readRefusal } from '@/lib/query-client';
import { useSession } from '@/lib/use-session';
import { watchButtonView, watchFailureMessage, watchPressAction } from '@/lib/watchlist';
import { StarIcon } from './watch-button';

/** #454. Stay above LinkOverlay's stretched link, including while waiting for a
 * private read. A click on the star never activates a market or order link. */
export const CardWatchButton = memo(function CardWatchButton({
  marketId,
  title,
}: {
  marketId: string;
  title: string;
}) {
  const client = useQueryClient();
  const { data: session, isPending, refetch } = useSession();
  // Subscribe to the header's account only. Even a newly mounted page of cards
  // should not ask for the profile again or re-render on every balance patch.
  const me = useQuery({
    queryKey: ME_QUERY_KEY,
    queryFn: fetchMe,
    enabled: false,
    select: (profile) => profile.id,
  });
  const accountId =
    !isPending && session?.user.id === me.data && !readRefusal(client, ME_QUERY_KEY)
      ? me.data
      : undefined;
  const sessionChanged = () => void refetch();
  const options = cardWatchQueryOptions(marketId, accountId, sessionChanged);
  const state = useQuery(options);
  const toggle = useMutation(updateWatchOptions(client, sessionChanged));
  const view = watchButtonView({
    sessionPending: isPending,
    signedIn: session != null,
    profileFailed:
      (me.isError && accountId === undefined) || Boolean(readRefusal(client, options.queryKey)),
    state,
    saving: useWatchPressPending(marketId, accountId),
  });
  if (view.kind === 'hidden') return null;
  if (view.kind === 'placeholder') {
    return (
      <Skeleton
        boxSize="11"
        my="-2"
        flexShrink="0"
        rounded="full"
        position="relative"
        zIndex="1"
        pointerEvents="auto"
        data-testid="market-card-watch-pending"
      />
    );
  }

  const press = () => {
    const action = watchPressAction(view.press);
    if (!action) return;
    if (action.kind === 'login') {
      const login = cardWatchLoginPath(
        window.location.pathname,
        new URLSearchParams(window.location.search),
      );
      toaster.create({
        type: 'info',
        title: copy.cardWatchLogin,
        action: {
          label: copy.login,
          onClick: () => window.location.assign(login),
        },
      });
      return;
    }
    if (accountId === undefined) return;
    const { watched } = action;
    toggle.mutate(
      { marketId, watched, expectedAccountId: accountId },
      {
        onError: (error) => {
          toaster.create({ type: 'error', title: watchFailureMessage(error, watched) });
        },
      },
    );
  };

  return (
    <IconButton
      type="button"
      boxSize="11"
      my="-2"
      flexShrink="0"
      rounded="full"
      position="relative"
      zIndex="1"
      variant={view.pressed ? 'subtle' : 'ghost'}
      colorPalette={view.pressed ? 'brand' : 'gray'}
      title={copy.watchToggle}
      aria-label={`${title} ${copy.watchToggle}`}
      aria-pressed={view.pressed}
      aria-busy={view.press === 'wait' ? true : undefined}
      onClick={press}
      data-testid="market-card-watch"
    >
      <StarIcon filled={view.pressed} size={20} />
    </IconButton>
  );
});
