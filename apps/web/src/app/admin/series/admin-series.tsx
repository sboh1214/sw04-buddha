'use client';

import { Badge, Card, Heading, HStack, Link, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { ADMIN_SOURCES_KEY, useAdminSources } from '@/hooks/use-admin-collection';
import { seriesListKey, useAdminSeries, useSeriesWrite } from '@/hooks/use-admin-series';
import { ADMIN_THEMES_KEY, useAdminThemes } from '@/hooks/use-admin-themes';
import { useCategories } from '@/hooks/use-categories';
import { calendarAccessError } from '@/lib/admin-calendar';
import { formatKst } from '@/lib/datetime';
import { CATEGORIES_QUERY_KEY } from '@/lib/market-keys';
import { SeriesAccess, SeriesAlert, SeriesReads, writeError } from './access';
import { planText } from './plans/plan-copy';
import { RuleForm } from './rule';
import { labels } from './series-copy';

export function AdminSeries() {
  return <SeriesAccess>{(account) => <List account={account} />}</SeriesAccess>;
}

function List({ account }: { account: string }) {
  const list = useAdminSeries(account);
  const categories = useCategories();
  const themes = useAdminThemes();
  const sources = useAdminSources();
  const save = useSeriesWrite();
  if (calendarAccessError(save.error))
    return <SeriesAlert message={writeError(save.error)} retry={() => window.location.reload()} />;
  return (
    <SeriesReads
      account={account}
      queries={[
        [seriesListKey(account), list],
        [CATEGORIES_QUERY_KEY, categories],
        [ADMIN_SOURCES_KEY, sources],
      ]}
      otherReads={[[ADMIN_THEMES_KEY, themes]]}
    >
      {list.data && categories.data && sources.data && (
        <Stack gap="4" minW="0">
          <Heading size="lg" as="h3">
            {copy.adminNavSeries}
          </Heading>
          <Link asChild colorPalette="brand" alignSelf="flex-start">
            <NextLink data-testid="series-plans" href="/admin/series/plans">
              {planText.title} · {planText.request}
            </NextLink>
          </Link>
          <Text color="fg.muted" fontSize="sm">
            {labels.hint}
          </Text>
          <Card.Root>
            <Card.Header>
              <Card.Title as="h4">{labels.create}</Card.Title>
            </Card.Header>
            <Card.Body>
              <RuleForm
                account={account}
                sources={sources.data}
                save={save}
                options={{
                  kind: 'create',
                  categories: categories.data,
                  themes,
                }}
              />
            </Card.Body>
          </Card.Root>
          <Heading size="md" as="h4">
            {labels.list}
          </Heading>
          {!list.data.series.length && <Text color="fg.muted">{labels.empty}</Text>}
          {list.data.series.map((series) => (
            <Card.Root key={series.id}>
              <Card.Body>
                <HStack flexWrap="wrap">
                  <Link asChild colorPalette="brand" overflowWrap="anywhere" fontWeight="semibold">
                    <NextLink
                      data-testid={`series-link-${series.id}`}
                      href={`/admin/series/${series.id}`}
                    >
                      {series.name}
                    </NextLink>
                  </Link>
                  <Badge>{labels.state[series.state]}</Badge>
                  <Text fontSize="sm">
                    {labels.version(series.ruleVersion)} · {formatKst(series.updatedAt)}
                  </Text>
                </HStack>
              </Card.Body>
            </Card.Root>
          ))}
        </Stack>
      )}
    </SeriesReads>
  );
}
