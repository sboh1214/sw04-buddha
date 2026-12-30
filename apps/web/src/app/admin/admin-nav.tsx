'use client';

import { Flex, HStack, Link as ChakraLink, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import { copy } from '@/copy';
import { ADMIN_NAV, type AdminNavArea, type AdminNavItem } from '@/lib/admin-nav';
import { UrgentDraftsBadge } from './urgent-drafts-badge';

/**
 * 관리자 메뉴 (#395, ADR-0216, M15-D32): one row per area — its name, then its screens — the five of
 * N07 §9 first and 기타 관리 under a rule below them, smaller. The links are drawn in the design
 * every screen takes (clean by default, ADR-0217). Each area is a group named by its label, so a
 * reader hears which area a link is in; `admin-nav` still holds every link, as the specs that click
 * it expect. Each row wraps rather than scrolling sideways at phone width. 검수 대기 carries the number
 * of urgent drafts beside its link, not inside it: the link's name stays the screen's. The link of
 * the screen on show is marked (`aria-current`, bold and underlined) — by the hook, not the layout,
 * which is not drawn again when a link is followed.
 */
export function AdminNav() {
  return (
    <Stack as="nav" aria-label={copy.adminNav} gap="2" data-testid="admin-nav">
      {ADMIN_NAV.map((area) => (
        <Area key={area.key} area={area} />
      ))}
    </Stack>
  );
}

function Area({ area }: { area: AdminNavArea }) {
  const labelId = `admin-nav-area-${area.key}-label`;
  return (
    <Flex
      role="group"
      aria-labelledby={labelId}
      data-testid={`admin-nav-area-${area.key}`}
      direction={{ base: 'column', md: 'row' }}
      align={{ base: 'start', md: 'baseline' }}
      columnGap="4"
      rowGap="1"
      {...(area.secondary && { borderTopWidth: '1px', pt: '3', mt: '1' })}
    >
      <Text
        id={labelId}
        flexShrink={0}
        w={{ md: '8.5rem' }}
        fontSize="sm"
        fontWeight="semibold"
        color="fg.muted"
      >
        {area.label}
      </Text>
      <HStack gap="4" rowGap="1" flexWrap="wrap">
        {area.items.map((item) => (
          <Item key={item.href} item={item} area={area} />
        ))}
      </HStack>
    </Flex>
  );
}

function Item({ item, area }: { item: AdminNavItem; area: AdminNavArea }) {
  const current = usePathname() === item.href;
  const link = (
    <ChakraLink
      asChild
      colorPalette="brand"
      color="colorPalette.fg"
      fontWeight={current ? 'bold' : area.secondary ? 'normal' : 'medium'}
      textDecoration={current ? 'underline' : undefined}
      fontSize={area.secondary ? 'sm' : undefined}
    >
      <NextLink href={item.href} aria-current={current ? 'page' : undefined}>
        {item.label}
      </NextLink>
    </ChakraLink>
  );
  if (item.href !== '/admin/markets/reviews') return link;
  return (
    <HStack gap="1.5">
      {link}
      <UrgentDraftsBadge />
    </HStack>
  );
}
