import { Tag } from '@chakra-ui/react';
import type { Route } from 'next';
import NextLink from 'next/link';
import { copy } from '@/copy';
import type { MarketSummary } from '@/lib/api';
import { themePath } from '@/lib/themes';

/** The public representative only. A market's full membership list stays in its summary. */
export function RepresentativeTheme({
  theme,
  card = false,
  interactive = true,
}: {
  theme: MarketSummary['representativeTheme'];
  card?: boolean;
  interactive?: boolean;
}) {
  if (!theme) return null;
  const label = <Tag.Label truncate>{theme.name}</Tag.Label>;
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
          href={themePath(theme.slug) as Route}
          prefetch={false}
          title={theme.name}
          aria-label={`${copy.marketRepresentativeTheme} ${theme.name}`}
          data-testid={
            card ? 'market-card-representative-theme' : 'market-detail-representative-theme'
          }
        >
          {label}
        </NextLink>
      ) : (
        <span title={theme.name}>{label}</span>
      )}
    </Tag.Root>
  );
}
