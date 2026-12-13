'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  HStack,
  Link as ChakraLink,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import {
  ADMIN_FEATURED_THEMES_KEY,
  ADMIN_THEMES_KEY,
  applyAdminFeaturedThemes,
  useAdminFeaturedThemes,
} from '@/hooks/use-admin-themes';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import {
  FEATURED_VISIBILITY_LABEL,
  featuredThemeVisibility,
  featuredWriteErrorMessage,
  moveFeatured,
} from '@/lib/admin-themes';
import { type UpdateFeaturedThemesBody, api, unwrap } from '@/lib/api';

/**
 * `PUT /admin/themes/featured` (#409, ADR-0230): the whole order, with the order the screen read
 * it as (`expectedThemeIds`) and the admin on screen (ADR-0092). An order another admin changed in
 * between is refused and read again, not merged; a theme gone is the toast's.
 */
export function useFeaturedOrderWrite() {
  const queryClient = useQueryClient();
  const sessionChanged = useSessionChanged();
  return useMutation({
    mutationFn: async (body: UpdateFeaturedThemesBody) =>
      unwrap(await api.PUT('/api/v1/admin/themes/featured', { body })).data,
    onSuccess: async (fresh) => {
      toaster.create({ type: 'success', title: copy.adminThemeFeaturedSaved });
      await applyAdminFeaturedThemes(queryClient, fresh);
    },
    onError: (error) => {
      sessionChanged(error);
      toaster.create({ type: 'error', title: featuredWriteErrorMessage(error) });
      void queryClient.invalidateQueries({ queryKey: ADMIN_FEATURED_THEMES_KEY });
      void queryClient.invalidateQueries({ queryKey: ADMIN_THEMES_KEY });
    },
  });
}

/**
 * 추천 주제 순서 (#409, ADR-0230; M15-D3 '홈 추천 주제 순서는 관리자가 정함'): the themes in the order,
 * first to last, each with whether the public read (`GET /featured-themes`) shows it — published
 * with a public market — and why not (I-5); moved a place up or down, or taken out, each press
 * one write of the whole order, recorded with the admin and the order before and after, no reason
 * (M15-Q7). Themes go in from the list below (`추천에 넣기`). No member screen reads the order yet:
 * the home's 추천 주제 is #445's.
 */
export function FeaturedThemesCard() {
  const featured = useAdminFeaturedThemes();
  const operatorId = useOperatorId();
  const write = useFeaturedOrderWrite();
  const rows = featured.data ?? [];
  const ids = rows.map((row) => row.id);
  const busy = write.isPending || featured.isFetching || operatorId === undefined;
  const save = (themeIds: string[]) => {
    if (operatorId === undefined) return;
    write.mutate({ themeIds, expectedThemeIds: ids, expectedAccountId: operatorId });
  };
  return (
    <Card.Root data-testid="admin-featured-themes">
      <Card.Header>
        <Stack gap="1">
          <Text fontWeight="semibold">{copy.adminThemeFeatured}</Text>
          <Text fontSize="sm" color="fg.muted">
            {copy.adminThemeFeaturedHint}
          </Text>
        </Stack>
      </Card.Header>
      <Card.Body>
        {featured.isPending ? (
          <Skeleton height="12" />
        ) : featured.isLoadingError ? (
          <Alert.Root status="error" role="alert">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{copy.errUnknown}</Alert.Description>
            </Alert.Content>
          </Alert.Root>
        ) : rows.length === 0 ? (
          <Text color="fg.muted" data-testid="admin-featured-themes-empty">
            {copy.adminThemeFeaturedEmpty}
          </Text>
        ) : (
          <Stack gap="2" data-testid="admin-featured-themes-list">
            {rows.map((row, index) => {
              const visibility = featuredThemeVisibility(row);
              return (
                <HStack
                  key={row.id}
                  justify="space-between"
                  borderWidth="1px"
                  borderRadius="l2"
                  p="3"
                  gap="3"
                  flexWrap="wrap"
                  data-testid={`admin-featured-theme-${row.id}`}
                >
                  <HStack gap="2" flexWrap="wrap" minW="0">
                    <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums">
                      {index + 1}
                      {copy.adminThemeFeaturedPlace}
                    </Text>
                    <ChakraLink asChild fontWeight="semibold">
                      <NextLink href={`/admin/themes/${row.id}`}>{row.name}</NextLink>
                    </ChakraLink>
                    <Badge
                      colorPalette={visibility === 'shown' ? 'green' : 'gray'}
                      variant="subtle"
                      data-testid={`admin-featured-theme-visibility-${row.id}`}
                    >
                      {FEATURED_VISIBILITY_LABEL[visibility]}
                    </Badge>
                  </HStack>
                  <HStack gap="2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy || index === 0}
                      onClick={() => save(moveFeatured(ids, index, -1))}
                      data-testid={`admin-featured-theme-up-${row.id}`}
                    >
                      {copy.adminThemeFeaturedUp}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy || index === rows.length - 1}
                      onClick={() => save(moveFeatured(ids, index, 1))}
                      data-testid={`admin-featured-theme-down-${row.id}`}
                    >
                      {copy.adminThemeFeaturedDown}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => save(ids.filter((id) => id !== row.id))}
                      data-testid={`admin-featured-theme-remove-${row.id}`}
                    >
                      {copy.adminThemeFeaturedRemove}
                    </Button>
                  </HStack>
                </HStack>
              );
            })}
          </Stack>
        )}
      </Card.Body>
    </Card.Root>
  );
}
