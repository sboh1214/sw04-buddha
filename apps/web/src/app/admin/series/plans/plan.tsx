'use client';

import {
  Badge,
  Button,
  Card,
  Heading,
  HStack,
  Link,
  SimpleGrid,
  Stack,
  Text,
} from '@chakra-ui/react';
import type { SeriesPlan, SeriesSchedule, SeriesPlanInput } from '@buddha/shared';
import NextLink from 'next/link';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { copy } from '@/copy';
import type { SeriesWrite } from '@/hooks/use-admin-series';
import type { PlanWrite } from '@/hooks/use-admin-series-plans';
import type { useAdminThemes } from '@/hooks/use-admin-themes';
import type { AdminAllowedSource, AdminCategory } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { SeriesAlert, writeError } from '../access';
import { RuleForm } from '../rule';
import { labels } from '../series-copy';
import { planText } from './plan-copy';

export type Decision = { kind: 'create' | 'dismiss'; id: string };
type Actions = {
  account: string;
  write: PlanWrite;
  save: SeriesWrite;
  sources: AdminAllowedSource[];
  themes: ReturnType<typeof useAdminThemes>;
  categories: AdminCategory[];
  inputs: SeriesPlanInput[];
  selected: Decision | null;
  select: (decision: Decision | null) => void;
  busy: boolean;
};

function categoryLabel(categories: AdminCategory[], id: number) {
  return categories.find((row) => row.id === id)?.nameKo ?? `#${id}`;
}

function Schedule({
  schedule,
  categories,
}: {
  schedule: SeriesSchedule;
  categories: AdminCategory[];
}) {
  return (
    <Stack gap="3">
      <Heading size="sm" as="h5">
        {planText.schedule}
      </Heading>
      <SimpleGrid columns={{ base: 1, md: 2 }} gap="4" fontSize="sm">
        <Stack minW="0">
          <Link asChild colorPalette="brand" fontWeight="semibold">
            <NextLink href="/admin/calendar">{copy.adminNavSchedules}</NextLink>
          </Link>
          {!schedule.calendar.length && <Text color="fg.muted">{planText.noEvents}</Text>}
          {schedule.calendar.map((event) => (
            <Stack key={event.id} gap="0">
              <Text>
                {categoryLabel(categories, event.categoryId)} · {event.title}
              </Text>
              <Text color="fg.muted">
                {formatKst(event.start)} – {formatKst(event.end)}
              </Text>
            </Stack>
          ))}
        </Stack>
        <Stack minW="0">
          <Text fontWeight="semibold">{labels.scheduledOpenAt}</Text>
          {!schedule.occurrences.length && <Text color="fg.muted">{planText.noRounds}</Text>}
          {schedule.occurrences.map((round) => (
            <Stack key={round.id} gap="0">
              <Link asChild colorPalette="brand">
                <NextLink href={`/admin/series/${round.seriesId}`}>{round.name}</NextLink>
              </Link>
              <Text>{formatKst(round.open)}</Text>
              <Text color="fg.muted">
                {round.start} – {round.end}
              </Text>
            </Stack>
          ))}
        </Stack>
      </SimpleGrid>
    </Stack>
  );
}

function Idea({
  plan,
  idea,
  actions,
}: {
  plan: SeriesPlan;
  idea: SeriesPlan['ideas'][number];
  actions: Actions;
}) {
  const { selected, select, busy, save, write, account, categories, themes, sources } = actions;
  const { id, suggestion, seriesId, dismissed } = idea;
  const current = selected?.id === id ? selected.kind : null;
  const close = () => select(null);
  const active = categories.filter((row) => row.isActive);
  const category = active.find((row) => row.id === suggestion.categoryId);
  // Keep existing ideas reviewable after an automation toggle. A new series
  // still needs a visible leaf, which the API checks again on submit.
  const targetTheme = actions.inputs.find(
    (input) => input.kind === 'theme' && input.targetId === plan.themeId,
  );
  const eligible =
    (!plan.themeId || targetTheme) &&
    category &&
    !active.some((row) => row.parentId === category.id) &&
    (category.parentId === null || active.some((row) => row.id === category.parentId));
  return (
    <Stack gap="2" borderTopWidth="1px" pt="3" data-testid={`idea-${id}`}>
      <HStack flexWrap="wrap">
        <Badge>{categoryLabel(categories, suggestion.categoryId)}</Badge>
        <Text fontWeight="semibold">{suggestion.name}</Text>
        {!seriesId && !dismissed && <Badge colorPalette="orange">{planText.pending}</Badge>}
      </HStack>
      <Text>{suggestion.question}</Text>
      <Text fontSize="sm" color="fg.muted">
        {suggestion.cadence} · {suggestion.targetStart} – {suggestion.targetEnd}
      </Text>
      {seriesId ? (
        <Link asChild colorPalette="brand">
          <NextLink data-testid={`idea-series-${id}`} href={`/admin/series/${seriesId}`}>
            {planText.linked}
          </NextLink>
        </Link>
      ) : dismissed ? (
        <Badge alignSelf="start">{planText.dismissed}</Badge>
      ) : current === 'create' && !eligible ? (
        <>
          <Text fontSize="sm">{planText.unavailable}</Text>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={close}
            disabled={save.isPending}
          >
            {copy.cancel}
          </Button>
        </>
      ) : current === 'create' ? (
        <>
          <Text fontSize="sm">{planText.draftHint}</Text>
          <RuleForm
            account={account}
            sources={sources}
            save={save}
            options={{
              kind: 'create',
              themes,
              categories: active,
              idea: {
                id,
                suggestion,
                themeId: plan.themeId,
                themeName: targetTheme?.title ?? null,
                cancel: close,
              },
            }}
          />
        </>
      ) : (
        <>
          {!eligible && (
            <Text fontSize="sm" color="fg.muted">
              {planText.unavailable}
            </Text>
          )}
          <HStack flexWrap="wrap">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !eligible}
              data-testid={`idea-create-${id}`}
              onClick={() => select({ kind: 'create', id })}
            >
              {planText.review}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              data-testid={`idea-dismiss-${id}`}
              onClick={() => select({ kind: 'dismiss', id })}
            >
              {planText.dismiss}
            </Button>
          </HStack>
          {current === 'dismiss' && (
            <ConfirmDialog
              testId="idea-dismiss"
              open
              onClose={close}
              loading={write.isPending}
              title={planText.confirm}
              confirmLabel={planText.dismiss}
              initialFocus="dismiss"
              onConfirm={() => write.mutate({ kind: 'dismiss', id }, { onSuccess: close })}
            >
              <Text fontWeight="semibold" overflowWrap="anywhere">
                {suggestion.name}
              </Text>
              <Text>{planText.irreversible}</Text>
              {write.isError && <SeriesAlert message={writeError(write.error)} />}
            </ConfirmDialog>
          )}
        </>
      )}
    </Stack>
  );
}

export function Plan({ plan, actions }: { plan: SeriesPlan; actions: Actions }) {
  const { requestId, themeId, themeApprovalId, categoryId, status, scheduledAt, until } = plan;
  const { write, busy, categories } = actions;
  return (
    <Card.Root minW="0" data-testid={`plan-${plan.id}`}>
      <Card.Body>
        <Stack gap="3">
          <HStack flexWrap="wrap" justify="space-between">
            <Heading size="md" as="h4">
              {scheduledAt ? (
                <>
                  {formatKst(scheduledAt)} – {formatKst(until)}
                </>
              ) : (
                <>
                  {plan.themeName} · {categoryId && categoryLabel(categories, categoryId)}
                </>
              )}
            </Heading>
            <Badge role="status" colorPalette={status === 'succeeded' ? 'green' : 'gray'}>
              {planText.status[status]}
            </Badge>
          </HStack>
          {!scheduledAt && (
            <Text fontSize="sm" color="fg.muted">
              {formatKst(plan.createdAt)}
            </Text>
          )}
          {plan.schedule && <Schedule categories={categories} schedule={plan.schedule} />}
          {status === 'queued' &&
            requestId &&
            themeId &&
            categoryId &&
            themeApprovalId &&
            actions.inputs.some(
              (row) =>
                row.kind === 'theme' &&
                row.targetId === themeId &&
                row.approvalId === themeApprovalId,
            ) && (
              <Button
                size="sm"
                alignSelf="start"
                variant="outline"
                disabled={busy}
                data-testid={`plan-retry-${plan.id}`}
                onClick={() =>
                  write.mutate({ kind: 'request', requestId, themeId, themeApprovalId, categoryId })
                }
              >
                {planText.retry}
              </Button>
            )}
          {status === 'succeeded' && !plan.ideas.length && (
            <Text color="fg.muted">{planText.noIdeas}</Text>
          )}
          {plan.ideas.map((idea) => (
            <Idea key={idea.id} plan={plan} idea={idea} actions={actions} />
          ))}
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}
