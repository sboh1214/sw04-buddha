'use client';

import {
  Button,
  Field,
  HStack,
  Input,
  Link,
  NativeSelect,
  SimpleGrid,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  addSeriesOccurrenceBodySchema,
  THEME_DATE_MAX,
  THEME_DATE_MIN,
  type SeriesOccurrence,
  type SeriesSummary,
} from '@buddha/shared';
import NextLink from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { copy } from '@/copy';
import type { SeriesWrite } from '@/hooks/use-admin-series';
import { calendarLocalTime, calendarSourceLabel, calendarUtc } from '@/lib/admin-calendar';
import type { AdminCalendarEvent } from '@/lib/api';
import { SeriesAlert, writeError } from '../access';
import { labels } from '../series-copy';

export function calendarMatches(series: SeriesSummary, event: AdminCalendarEvent) {
  return (
    event.category.id === series.categoryId &&
    (!event.sources.length || event.sources.some(({ id }) => id === series.sourceId))
  );
}

const times = [
  'scheduledOpenAt',
  'closeAt',
  'eventDeadline',
  'scheduledAnnouncementAt',
  'scheduledJudgementAt',
] as const;
const fields = ['targetStart', 'targetEnd', ...times] as const;
type Fields = Record<(typeof fields)[number], string>;
const local = (iso: string | null | undefined) => (iso ? calendarLocalTime(iso) : '');
const kst = (iso: string) => local(iso).replace('T', ' ');
export const eventWindow = (event: Pick<AdminCalendarEvent, 'title' | 'startsAt' | 'endsAt'>) =>
  `${event.title} · ${kst(event.startsAt)} – ${kst(event.endsAt)} (KST)`;

export function ScheduleSummary({
  period,
  event,
}: {
  period: SeriesOccurrence;
  event: AdminCalendarEvent | undefined;
}) {
  return (
    <Stack gap="1" fontSize="sm">
      {period.calendarChange && <Text fontWeight="semibold">{labels.occurrenceTimes}</Text>}
      {!period.calendarChange && event?.updatedAt === period.calendarUpdatedAt && (
        <Text>{eventWindow(event)}</Text>
      )}
      {!period.marketId &&
        !period.calendarChange &&
        event?.updatedAt !== period.calendarUpdatedAt && (
          <Text color="fg.error" role="status">
            {labels.staleEvent} {labels.calendarBlocked}
          </Text>
        )}
      <SimpleGrid columns={{ base: 1, md: 2 }} gap="1">
        {times.map(
          (key) =>
            period[key] && (
              <Text key={key}>
                {labels[key]} · {kst(period[key])} KST
              </Text>
            ),
        )}
      </SimpleGrid>
    </Stack>
  );
}

export function scheduleBody(
  values: Fields,
  event: AdminCalendarEvent | undefined,
  series: SeriesSummary,
  account: string,
  change?: SeriesOccurrence['calendarChange'],
) {
  return addSeriesOccurrenceBodySchema.safeParse({
    expectedAccountId: account,
    expectedRevision: series.revision,
    calendarEventId: event?.id,
    expectedCalendarUpdatedAt: event?.updatedAt,
    ...(change &&
      change.eventId !== event?.id && { expectedReplacedEventUpdatedAt: change.eventUpdatedAt }),
    targetStart: values.targetStart,
    targetEnd: values.targetEnd,
    scheduledOpenAt: calendarUtc(values.scheduledOpenAt),
    closeAt: calendarUtc(values.closeAt),
    eventDeadline: calendarUtc(values.eventDeadline),
    scheduledAnnouncementAt: values.scheduledAnnouncementAt
      ? (calendarUtc(values.scheduledAnnouncementAt) ?? '')
      : null,
    scheduledJudgementAt: calendarUtc(values.scheduledJudgementAt),
  });
}

export function ScheduleForm({
  series,
  events,
  period,
  account,
  save,
  cancel,
}: {
  series: SeriesSummary;
  events: AdminCalendarEvent[];
  period: SeriesOccurrence | undefined;
  account: string;
  save: SeriesWrite;
  cancel: () => void;
}) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<Fields>({
    defaultValues: {
      targetStart: period?.targetStart ?? '',
      targetEnd: period?.targetEnd ?? '',
      scheduledOpenAt: local(period?.scheduledOpenAt),
      closeAt: local(period?.closeAt),
      eventDeadline: local(period?.eventDeadline),
      scheduledAnnouncementAt: local(period?.scheduledAnnouncementAt),
      scheduledJudgementAt: local(period?.scheduledJudgementAt),
    },
  });
  // Keep the event version the operator selected even across a focus refetch.
  const [original] = useState(() => period?.calendarChange);
  const revised =
    original?.eventId !== period?.calendarChange?.eventId ||
    original?.eventUpdatedAt !== period?.calendarChange?.eventUpdatedAt;
  const [picked, setPicked] = useState(() =>
    events.find((event) => event.id === period?.calendarEventId),
  );
  const selected = events.find(
    (event) => event.id === picked?.id && event.updatedAt === picked.updatedAt,
  );
  const submit = handleSubmit((values) => {
    if (revised) return;
    const result = scheduleBody(values, selected, series, account, original);
    if (!result.success) {
      for (const key of fields)
        if (result.error.issues.some(({ path }) => path[0] === key))
          setError(key, { type: 'invalid' });
      setError('root', { message: labels.invalidSchedule });
      return;
    }
    save.mutate({
      kind: 'schedule',
      id: series.id,
      ...(period ? { occurrenceId: period.id } : {}),
      body: result.data,
    });
  });

  return (
    <form noValidate onSubmit={(e) => void submit(e)}>
      <OperatorFieldset disabled={save.isPending}>
        <Stack gap="3">
          <Text fontSize="sm">{labels.timing}</Text>
          <Field.Root required invalid={!!picked && !selected}>
            <Field.Label>{labels.event}</Field.Label>
            <NativeSelect.Root>
              <NativeSelect.Field
                data-testid="series-calendarEventId"
                value={selected?.id ?? ''}
                onChange={(e) => setPicked(events.find(({ id }) => id === e.target.value))}
              >
                <option value="">{labels.select}</option>
                {events.map((event) => (
                  <option key={event.id} value={event.id}>
                    {eventWindow(event)}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
            <Field.ErrorText>{labels.staleEvent}</Field.ErrorText>
            {selected && (
              <Field.HelperText data-testid="series-selected-event">
                {eventWindow(selected)} · {copy.adminCalendarSources} ·{' '}
                {selected.sources.length
                  ? selected.sources.map(calendarSourceLabel).join(', ')
                  : labels.unrestrictedSources}
              </Field.HelperText>
            )}
            {!events.length && (
              <Field.HelperText>
                {labels.missingEvent}{' '}
                <Link asChild>
                  <NextLink href="/admin/calendar">{copy.adminNavSchedules}</NextLink>
                </Link>
              </Field.HelperText>
            )}
          </Field.Root>
          <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
            {fields.map((key) => (
              <Field.Root
                key={key}
                minW="0"
                invalid={!!errors[key]}
                required={key !== 'scheduledAnnouncementAt'}
              >
                <Field.Label>{labels[key]}</Field.Label>
                <Input
                  {...register(key)}
                  data-testid={`series-${key}`}
                  minW="0"
                  {...(key === 'targetStart' || key === 'targetEnd'
                    ? { type: 'date', min: THEME_DATE_MIN, max: THEME_DATE_MAX }
                    : {
                        type: 'datetime-local',
                        step: local(period?.[key]).length > 16 ? '0.001' : '60',
                      })}
                />
              </Field.Root>
            ))}
          </SimpleGrid>
          {revised ? (
            <SeriesAlert message={labels.conflict} />
          ) : errors.root?.message ? (
            <SeriesAlert message={errors.root.message} />
          ) : (
            save.isError && <SeriesAlert message={writeError(save.error)} />
          )}
          <HStack>
            <Button
              type="submit"
              size="sm"
              disabled={revised || !selected}
              loading={save.isPending}
              data-testid="series-save"
            >
              {labels.save}
            </Button>
            <Button size="sm" type="button" variant="ghost" onClick={cancel}>
              {copy.cancel}
            </Button>
          </HStack>
        </Stack>
      </OperatorFieldset>
    </form>
  );
}
