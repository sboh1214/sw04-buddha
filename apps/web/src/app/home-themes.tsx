'use client';

import { Heading, HStack, Link as ChakraLink } from '@chakra-ui/react';
import type { Route } from 'next';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { useHomeThemes } from '@/hooks/use-themes';
import { themePath } from '@/lib/themes';

/**
 * The public order already includes only published themes with public markets (#409, #445).
 * Keep every chip in that order, even when the theme has ended. The list is also the way in
 * when there are no recommendations or their read failed (M15-D3).
 */
export function HomeThemes() {
  const { data: themes = [] } = useHomeThemes();
  return (
    <HStack as="section" gap="2" flexWrap="wrap" data-testid="home-themes">
      {themes.length > 0 && (
        <Heading as="h2" size="sm" mr="1">
          {copy.homeThemesFeatured}
        </Heading>
      )}
      {themes.map((theme) => (
        <ChakraLink
          key={theme.id}
          asChild
          colorPalette="brand"
          color="colorPalette.fg"
          bg="colorPalette.subtle"
          borderRadius="full"
          px="3"
          py="2"
          fontSize="sm"
          fontWeight="medium"
          maxW="full"
          overflowWrap="anywhere"
        >
          <NextLink
            href={themePath(theme.slug) as Route}
            prefetch={false}
            data-testid={`home-theme-chip-${theme.id}`}
          >
            {theme.name}
          </NextLink>
        </ChakraLink>
      ))}
      <ChakraLink asChild fontSize="sm" colorPalette="brand" color="colorPalette.fg" py="2">
        <NextLink href="/themes" data-testid="home-themes-all">
          {copy.homeThemesAll}
        </NextLink>
      </ChakraLink>
    </HStack>
  );
}
