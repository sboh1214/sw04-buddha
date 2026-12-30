'use client';

import { Card, DataList, Link as ChakraLink, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { useMe } from '@/hooks/use-me';
import { MY_POSITIONS_PATH } from '@/lib/my';
import { profileView } from '@/lib/query-client';
import { HoldingsStaleNotices, HoldingsValue, useHoldings } from '../portfolio';

/**
 * 보유 계약's 참고 평가 on the wallet (plan 02 §8.2, UX09): the figure MY's 잔고 요약 shows, apart
 * from the balance above, with the line that it is no part of the Coin and the way to the contracts
 * it values. No sum of the two is drawn (F5).
 *
 * The figure alone: no group is drawn, so neither 매도 가능 nor the settled list is read
 * (`useHoldings`' `groupLimit` 0).
 * With the profile failed or the session gone there is nothing here — the balance card says which,
 * with its way on.
 */
export function HoldingsValueCard() {
  const me = useMe();
  const holdings = useHoldings(me.data?.id, 0);
  const view = profileView({
    isLoggedIn: me.isLoggedIn,
    isPending: me.isPending,
    isFetching: me.isFetching,
    hasProfile: me.data !== undefined,
  });
  if (view !== 'pending' && me.data === undefined) return null;
  return (
    <Card.Root data-testid="wallet-holdings">
      <Card.Body>
        <Stack gap="2" align="flex-start">
          <HoldingsStaleNotices holdings={holdings} />
          <DataList.Root orientation="horizontal" size="sm">
            <HoldingsValue
              holdings={holdings}
              testId="wallet-holdings-value"
              onRetry={() => void holdings.open.refetch()}
            />
          </DataList.Root>
          <Text fontSize="sm" color="fg.muted">
            {copy.walletHoldingsNotice}
          </Text>
          <ChakraLink
            asChild
            fontSize="sm"
            minH={{ base: '44px', md: 'auto' }}
            colorPalette="brand"
            color="colorPalette.fg"
          >
            <NextLink href={MY_POSITIONS_PATH} data-testid="wallet-holdings-link">
              {copy.walletHoldingsOpen}
            </NextLink>
          </ChakraLink>
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}
