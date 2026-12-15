'use client';

import { Badge, Button, Field, HStack, Link, Stack, Text, Textarea } from '@chakra-ui/react';
import {
  APPROVAL_REASON_MAX_LENGTH,
  reviewSeriesCalendarBodySchema,
  type SeriesCalendarChange,
  type SeriesOccurrence,
  type SeriesSummary,
} from '@buddha/shared';
import NextLink from 'next/link';
import { useState } from 'react';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { copy } from '@/copy';
import type { SeriesWrite } from '@/hooks/use-admin-series';
import { SeriesAlert, writeError } from '../access';
import { labels } from '../series-copy';
import { eventWindow } from './schedule';

export function CalendarChange({
  change,
  period,
}: {
  change: SeriesCalendarChange;
  period: SeriesOccurrence;
}) {
  return (
    <Stack gap="2" fontSize="sm" data-testid={`series-calendar-change-${period.id}`}>
      <HStack flexWrap="wrap">
        <Badge colorPalette="orange">{labels.calendarChange}</Badge>
        {change.cancelled && <Badge colorPalette="red">{labels.calendarCancelled}</Badge>}
        <Link asChild>
          <NextLink href="/admin/calendar">{copy.adminNavSchedules}</NextLink>
        </Link>
      </HStack>
      <Text fontWeight="semibold">{eventWindow(change)}</Text>
      {!change.cancelled && !change.compatible && (
        <Text color="fg.error">{labels.calendarIncompatible}</Text>
      )}
      <Text>{period.marketId ? labels.calendarMarket : labels.calendarEdit}</Text>
      {!period.marketId && <Text color="fg.error">{labels.calendarBlocked}</Text>}
    </Stack>
  );
}

// The expected version belongs to the item the operator opened. A refetch cannot
// carry the reason over to a newer calendar edit, even at the same series revision.
export function calendarReviewBody(
  account: string,
  series: SeriesSummary,
  period: SeriesOccurrence,
  eventUpdatedAt: string,
  reason: string,
) {
  if (
    period.calendarChange?.eventUpdatedAt !== eventUpdatedAt ||
    period.calendarChange.eventId !== period.calendarEventId
  )
    return null;
  return reviewSeriesCalendarBodySchema.safeParse({
    expectedAccountId: account,
    expectedRevision: series.revision,
    expectedCalendarUpdatedAt: eventUpdatedAt,
    reason,
  }).data;
}

export function CalendarReview({
  account,
  series,
  period,
  eventUpdatedAt,
  save,
  cancel,
}: {
  account: string;
  series: SeriesSummary;
  period: SeriesOccurrence;
  eventUpdatedAt: string;
  save: SeriesWrite;
  cancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const body = calendarReviewBody(account, series, period, eventUpdatedAt, reason);
  return (
    <OperatorFieldset disabled={save.isPending}>
      <Stack gap="3">
        {body === null ? (
          <SeriesAlert message={labels.staleEvent} />
        ) : (
          <>
            <Text fontSize="sm">{labels.calendarUnchanged}</Text>
            <Field.Root required invalid={!!reason && !body}>
              <Field.Label>{labels.calendarReason}</Field.Label>
              <Textarea
                data-testid="series-calendar-reason"
                value={reason}
                maxLength={APPROVAL_REASON_MAX_LENGTH}
                onChange={(e) => setReason(e.target.value)}
              />
              <Field.ErrorText>{labels.invalidReason}</Field.ErrorText>
            </Field.Root>
            {save.isError && <SeriesAlert message={writeError(save.error)} />}
          </>
        )}
        <HStack flexWrap="wrap">
          <Button
            size="sm"
            data-testid="series-calendar-acknowledge"
            disabled={!body}
            loading={save.isPending}
            onClick={() => {
              if (body)
                save.mutate({ kind: 'calendar', id: series.id, occurrenceId: period.id, body });
            }}
          >
            {labels.calendarAcknowledge}
          </Button>
          <Button size="sm" variant="ghost" onClick={cancel}>
            {copy.cancel}
          </Button>
        </HStack>
      </Stack>
    </OperatorFieldset>
  );
}
