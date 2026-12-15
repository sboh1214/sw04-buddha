'use client';

import { Button, Heading, HStack, Link, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { useState } from 'react';
import { copy } from '@/copy';
import { ADMIN_CATEGORIES_KEY, useAdminCategories } from '@/hooks/use-admin-categories';
import { ADMIN_SOURCES_KEY, useAdminSources } from '@/hooks/use-admin-collection';
import { useSeriesWrite } from '@/hooks/use-admin-series';
import { seriesPlansKey, usePlanWrite, useSeriesPlans } from '@/hooks/use-admin-series-plans';
import { ADMIN_THEMES_KEY, useAdminThemes } from '@/hooks/use-admin-themes';
import { calendarAccessError } from '@/lib/admin-calendar';
import { isForAnotherAccount } from '@/lib/api';
import { SeriesAccess, SeriesAlert, SeriesReads, writeError } from '../access';
import { Plan, type Decision } from './plan';
import { planText } from './plan-copy';
import { RequestCard } from './request';

export function AdminSeriesPlans({ themeId }: { themeId?: string }) {
  return (
    <SeriesAccess>{(account) => <Planner account={account} themeId={themeId} />}</SeriesAccess>
  );
}

function Planner({ account, themeId }: { account: string; themeId?: string }) {
  const plans = useSeriesPlans(account);
  const categories = useAdminCategories();
  const themes = useAdminThemes();
  const sources = useAdminSources();
  const write = usePlanWrite(account);
  const save = useSeriesWrite();
  const [selected, setSelected] = useState<Decision | null>(null);
  const { weekly, previous = [], manual = [] } = plans.data ?? {};
  const rows = [weekly, ...previous, ...manual];
  // Another operator may have decided this idea while the form was open.
  if (
    selected &&
    !rows.some((plan) =>
      plan?.ideas.some((idea) => idea.id === selected.id && !idea.dismissed && !idea.seriesId),
    )
  )
    setSelected(null);
  const denial = [write.error, save.error].find((error) => calendarAccessError(error));
  if (denial)
    return <SeriesAlert message={writeError(denial)} retry={() => window.location.reload()} />;
  if (isForAnotherAccount(plans.error) || (plans.data && plans.data.accountId !== account))
    return <SeriesAlert message={copy.sessionChanged} retry={() => window.location.reload()} />;

  const busy = !!selected || write.isPending || save.isPending;
  const select = (decision: Decision | null) => {
    if (decision || save.isError || write.isError) {
      save.reset();
      write.reset();
    }
    setSelected(decision);
  };
  const actions = {
    account,
    themes,
    selected,
    select,
    busy,
    write,
    save,
    inputs: plans.data?.inputs ?? [],
    categories: categories.data ?? [],
    sources: sources.data ?? [],
  };
  return (
    <SeriesReads
      account={account}
      queries={[
        [seriesPlansKey(account), plans],
        [ADMIN_CATEGORIES_KEY, categories],
        [ADMIN_SOURCES_KEY, sources],
      ]}
      otherReads={[[ADMIN_THEMES_KEY, themes]]}
    >
      {plans.data && categories.data && sources.data && (
        <Stack gap="5" minW="0" overflowWrap="anywhere">
          <HStack justify="space-between" flexWrap="wrap">
            <Link asChild colorPalette="brand">
              <NextLink href="/admin/series">{planText.back}</NextLink>
            </Link>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void plans.refetch();
                void categories.refetch();
                void sources.refetch();
                if (!themes.isFetching) void themes.refetch();
              }}
              loading={plans.isFetching}
            >
              {planText.refresh}
            </Button>
          </HStack>
          <Stack gap="2">
            <Heading size="lg" as="h3">
              {planText.title}
            </Heading>
            <Text color="fg.muted" fontSize="sm">
              {planText.intro}
            </Text>
            <Text color="fg.muted" fontSize="sm">
              {planText.inactive}
            </Text>
          </Stack>
          {save.isSuccess && (
            <Link asChild colorPalette="brand">
              <NextLink href={`/admin/series/${save.data.series.id}`}>
                {planText.linked} · {save.data.series.name}
              </NextLink>
            </Link>
          )}
          {!selected && write.isError && write.variables.kind === 'dismiss' && (
            <SeriesAlert message={writeError(write.error)} />
          )}
          {!selected && save.isError && <SeriesAlert message={writeError(save.error)} />}
          <RequestCard
            categories={categories.data}
            inputs={plans.data.inputs}
            write={write}
            initialThemeId={themeId}
            busy={busy}
          />
          <Stack data-testid="plan-weekly">
            {weekly ? (
              <Plan key={weekly.id} plan={weekly} actions={actions} />
            ) : (
              <Text color="fg.muted">{planText.empty}</Text>
            )}
          </Stack>
          <Heading size="md" as="h3">
            {planText.recent}
          </Heading>
          {!manual.length && <Text color="fg.muted">{planText.noRequests}</Text>}
          {manual.map((row) => (
            <Plan key={row.id} plan={row} actions={actions} />
          ))}
          {!!previous.length && (
            <Heading size="md" as="h3">
              {planText.earlier}
            </Heading>
          )}
          {previous.map((row) => (
            <Plan key={row.id} plan={row} actions={actions} />
          ))}
        </Stack>
      )}
    </SeriesReads>
  );
}
