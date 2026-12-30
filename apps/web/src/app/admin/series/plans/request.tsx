'use client';

import { Button, Card, Field, NativeSelect, SimpleGrid, Stack, Text } from '@chakra-ui/react';
import { isSportsCategory, isSportsText, type SeriesPlanInput } from '@buddha/shared';
import { useState } from 'react';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { copy } from '@/copy';
import type { PlanWrite } from '@/hooks/use-admin-series-plans';
import { groupAdminCategories } from '@/lib/admin-categories';
import { type AdminCategory, isApiError } from '@/lib/api';
import { SeriesAlert, writeError } from '../access';
import { InputPicker } from './inputs';
import { labels } from '../series-copy';
import { planText } from './plan-copy';

// Filter *after* finding visible leaves. A visible child outside the automated
// selection still makes its parent unavailable. Match readDraftCategories on
// both the public codes and current category names, including the parent.
export function planCategories(categories: AdminCategory[]) {
  return groupAdminCategories(categories).flatMap(({ category, children }) => {
    if (!category.isActive) return [];
    const active = children.filter((child) => child.isActive);
    return (active.length ? active : [category])
      .filter(
        (row) =>
          row.autoGenerationAllowed &&
          !isSportsCategory(row.slug, category.slug) &&
          ![row.slug, row.nameKo, category.slug, category.nameKo].some(isSportsText),
      )
      .map((row) => ({
        id: row.id,
        name: row === category ? row.nameKo : `${category.nameKo} · ${row.nameKo}`,
      }));
  });
}

export function RequestCard({
  categories,
  inputs,
  initialThemeId,
  write,
  busy,
}: {
  categories: AdminCategory[];
  inputs: SeriesPlanInput[];
  initialThemeId?: string;
  write: PlanWrite;
  busy: boolean;
}) {
  const [themeId, setThemeId] = useState(initialThemeId ?? '');
  const [eventId, setEventId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const choices = planCategories(categories);
  const category = choices.find((row) => String(row.id) === categoryId);
  const theme = inputs.find((row) => row.kind === 'theme' && row.targetId === themeId);
  const event = inputs.find((row) => row.kind === 'event' && row.targetId === eventId);
  const error = write.variables?.kind === 'request' && write.error;
  const request = () => {
    if (theme?.approvalId && category && !busy)
      write.mutate({
        kind: 'request',
        themeId: theme.targetId,
        themeApprovalId: theme.approvalId,
        categoryId: category.id,
      });
  };
  return (
    <Card.Root>
      <Card.Header>
        <Card.Title as="h4">{planText.inputs}</Card.Title>
      </Card.Header>
      <Card.Body>
        <OperatorFieldset disabled={busy}>
          <Stack gap="3">
            <Text fontSize="sm" color="fg.muted">
              {planText.permission}
            </Text>
            <Text fontSize="sm" color="fg.muted">
              {planText.limits}
            </Text>
            <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
              <InputPicker
                kind="theme"
                inputs={inputs}
                selected={theme}
                onChange={setThemeId}
                write={write}
                busy={busy}
              />
              <InputPicker
                kind="event"
                inputs={inputs}
                selected={event}
                onChange={setEventId}
                write={write}
                busy={busy}
              />
            </SimpleGrid>
            {themeId && !theme && <SeriesAlert message={copy.adminThemeNotFound} />}
            {write.isError && write.variables.kind === 'input' && (
              <SeriesAlert
                message={
                  isApiError(write.error, 'SERIES_CONFLICT') || isApiError(write.error, 'NOT_FOUND')
                    ? planText.changed
                    : writeError(write.error)
                }
              />
            )}
            <Stack gap="3" borderTopWidth="1px" pt="3">
              <Card.Title as="h4">{planText.request}</Card.Title>
              {theme && <Text data-testid="plan-pinned-theme">{theme.title}</Text>}
              <Field.Root required>
                <Field.Label>{copy.adminCollectionCategory}</Field.Label>
                <NativeSelect.Root>
                  <NativeSelect.Field
                    data-testid="plan-categoryId"
                    value={category ? categoryId : ''}
                    onChange={(event) => setCategoryId(event.target.value)}
                  >
                    <option value="">{labels.select}</option>
                    {choices.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
                {!choices.length && <Field.HelperText>{planText.noCategory}</Field.HelperText>}
              </Field.Root>
            </Stack>
            <Text color="fg.muted" fontSize="sm">
              {planText.scope}
            </Text>
            {error && (
              <SeriesAlert
                message={
                  isApiError(error, 'VALIDATION_ERROR') || isApiError(error, 'NOT_FOUND')
                    ? planText.invalid
                    : isApiError(error, 'SERIES_CONFLICT')
                      ? planText.changed
                      : planText.failed
                }
              />
            )}
            {write.isSuccess && write.variables.kind === 'request' && (
              <Text role="status" fontSize="sm">
                {planText.queued}
              </Text>
            )}
            <Button
              type="button"
              alignSelf="start"
              size="sm"
              data-testid="plan-request"
              disabled={!category || !theme?.approvalId || busy}
              loading={write.isPending && write.variables.kind === 'request'}
              onClick={request}
            >
              {planText.request}
            </Button>
          </Stack>
        </OperatorFieldset>
      </Card.Body>
    </Card.Root>
  );
}
