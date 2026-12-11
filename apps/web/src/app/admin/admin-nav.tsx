import { Badge, Flex, HStack, Link as ChakraLink, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { ADMIN_NAV, type AdminNavArea, type AdminNavItem } from '@/lib/admin-nav';

/**
 * 관리자 메뉴 (#395, ADR-0216, M15-D32): one row per area — its name, then its screens — the five of
 * N07 §9 first and 기타 관리 under a rule below them, smaller. The links are drawn in the design
 * every screen takes (clean since #396, ADR-0217); a place for a screen not built yet is its name
 * and '준비 중', with no link. Each area is a group named by its label, so a reader hears which
 * area a link is in; `admin-nav` still holds every link, as the specs that click it expect. Each
 * row wraps rather than scrolling sideways at phone width.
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
          <Item key={item.kind === 'link' ? item.href : item.key} item={item} area={area} />
        ))}
      </HStack>
    </Flex>
  );
}

function Item({ item, area }: { item: AdminNavItem; area: AdminNavArea }) {
  if (item.kind === 'pending') {
    return (
      <HStack gap="1.5" data-testid={`admin-nav-pending-${item.key}`}>
        <Text as="span" color="fg.muted">
          {item.label}
        </Text>
        <Badge size="sm" variant="subtle" colorPalette="gray">
          {copy.adminNavPending}
        </Badge>
      </HStack>
    );
  }
  return (
    <ChakraLink
      asChild
      colorPalette="brand"
      color="colorPalette.fg"
      fontWeight={area.secondary ? 'normal' : 'medium'}
      fontSize={area.secondary ? 'sm' : undefined}
    >
      <NextLink href={item.href}>{item.label}</NextLink>
    </ChakraLink>
  );
}
