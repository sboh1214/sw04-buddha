'use client';

import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { useRelatedMarkets } from '@/hooks/use-markets';
import { MarketGrid } from '../../market-list';

/**
 * The detail's last section uses the server's ranked suggestions (ADR-0215 D4).
 * An empty success removes the whole section, including its heading and gap.
 * The grid retains its loading, retry and stale-data states on failures.
 */
export function RelatedMarkets({ marketId, now }: { marketId: string; now?: number }) {
  const related = useRelatedMarkets(marketId);
  if (related.isSuccess && related.data.pages.every(({ items }) => !items.length)) return null;
  return (
    <Stack gap="4" minW="0" data-testid="market-related">
      <Heading as="h2" size="md">
        {copy.marketRelated}
      </Heading>
      <MarketGrid list={related} now={now} cardTitleAs="h3" testId="market-related-list" />
    </Stack>
  );
}
