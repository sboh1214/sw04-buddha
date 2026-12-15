'use client';

import { Checkbox, Stack, Text } from '@chakra-ui/react';
import type { SeriesOccurrence, SeriesSummary } from '@buddha/shared';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { SeriesWrite } from '@/hooks/use-admin-series';
import { labels } from '../series-copy';

const checks = ['repeatable', 'sourceConfirmed', 'scheduleConfirmed'] as const;
export type Transition =
  { kind: 'activate' | 'pause' | 'end' } | { kind: 'draft'; period: SeriesOccurrence };

export function SeriesConfirm({
  series,
  account,
  action,
  save,
  cancel,
}: {
  series: SeriesSummary;
  account: string;
  action: Transition;
  save: SeriesWrite;
  cancel: () => void;
}) {
  const [checked, setChecked] = useState({
    repeatable: false,
    sourceConfirmed: false,
    scheduleConfirmed: false,
  });
  const activating = action.kind === 'activate';
  const ready = !activating || checks.every((name) => checked[name]);
  const label = activating && series.state === 'paused' ? labels.resume : labels[action.kind];
  const hints = {
    activate: labels.activeHint,
    pause: labels.pauseHint,
    end: labels.endHint,
    draft: labels.draftHint,
  };
  const submit = () => {
    if (!ready) return;
    const expected = { expectedAccountId: account, expectedRevision: series.revision };
    if (action.kind === 'draft') {
      save.mutate(
        { kind: 'draft', id: series.id, occurrenceId: action.period.id, body: expected },
        { onError: cancel },
      );
    } else {
      save.mutate(
        {
          kind: 'state',
          id: series.id,
          body:
            action.kind === 'activate'
              ? {
                  ...expected,
                  action: 'activate',
                  repeatable: true,
                  sourceConfirmed: true,
                  scheduleConfirmed: true,
                }
              : { ...expected, action: action.kind },
        },
        { onError: cancel },
      );
    }
  };
  return (
    <ConfirmDialog
      open
      title={label}
      testId="series-confirm"
      confirmLabel={label}
      onConfirm={submit}
      onClose={cancel}
      loading={save.isPending}
      confirmDisabled={!ready}
      initialFocus={action.kind === 'end' ? 'dismiss' : 'default'}
    >
      <Stack gap="3" overflowWrap="anywhere">
        <Text fontWeight="semibold">{series.name}</Text>
        {action.kind === 'draft' && (
          <Text>
            {action.period.targetStart} – {action.period.targetEnd} ·{' '}
            {labels.version(action.period.ruleVersion)}
          </Text>
        )}
        <Text>{hints[action.kind]}</Text>
        {activating &&
          checks.map((key) => (
            <Checkbox.Root
              key={key}
              checked={checked[key]}
              disabled={save.isPending}
              data-testid={`series-${key}`}
              onCheckedChange={({ checked }) =>
                setChecked((state) => ({ ...state, [key]: checked === true }))
              }
            >
              <Checkbox.HiddenInput />
              <Checkbox.Control />
              <Checkbox.Label>{labels[key]}</Checkbox.Label>
            </Checkbox.Root>
          ))}
      </Stack>
    </ConfirmDialog>
  );
}
