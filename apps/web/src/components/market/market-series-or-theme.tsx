import { Tag } from '@chakra-ui/react';
import type { Route } from 'next';
import NextLink from 'next/link';
import { copy } from '@/copy';
import type { MarketSummary } from '@/lib/api';
import { seriesAnchor, themePath } from '@/lib/themes';

/** One public link beside the category. A series takes priority over the representative theme. */
export function MarketSeriesOrTheme({
  market,
  card = false,
  interactive = true,
}: {
  market: Pick<MarketSummary, 'series' | 'representativeTheme'>;
  card?: boolean;
  interactive?: boolean;
}) {
  const { series, representativeTheme } = market;
  const item = series ?? representativeTheme;
  if (!item) return null;
  const href =
    'themeSlug' in item
      ? `${themePath(item.themeSlug)}#${seriesAnchor(item.id)}`
      : themePath(item.slug);
  const label = (
    <Tag.Label truncate minW="0">
      {item.name}
    </Tag.Label>
  );
  return (
    <Tag.Root
      asChild
      size="sm"
      colorPalette="brand"
      minH="24px"
      minW="0"
      maxW={card ? '50%' : '100%'}
    >
      {interactive ? (
        <NextLink
          href={href as Route}
          prefetch={false}
          title={item.name}
          aria-label={`${series ? copy.marketSeries : copy.marketRepresentativeTheme} ${item.name}`}
          data-testid={`market-${card ? 'card' : 'detail'}-${series ? 'series' : 'representative-theme'}`}
        >
          {label}
        </NextLink>
      ) : (
        <span title={item.name}>{label}</span>
      )}
    </Tag.Root>
  );
}
