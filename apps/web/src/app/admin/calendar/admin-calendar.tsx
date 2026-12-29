'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  Fieldset,
  Heading,
  HStack,
  Input,
  NativeSelect,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react';
import { CALENDAR_MEMO_MAX, CALENDAR_TITLE_MAX } from '@buddha/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useAdmins } from '@/hooks/use-admin-accounts';
import {
  applyCalendarChange,
  resetCalendarOnDenial,
  useAdminCalendar,
} from '@/hooks/use-admin-calendar';
import { useAdminCategories } from '@/hooks/use-admin-categories';
import { useAdminSources } from '@/hooks/use-admin-collection';
import { refreshOwnMe, useMe } from '@/hooks/use-me';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { nicknameShown } from '@/lib/account-closure';
import {
  CALENDAR_ERRORS,
  calendarAccessError,
  calendarAdminOptions,
  calendarEditorOptions,
  calendarFormValues,
  calendarLocalTime,
  calendarSourceLabel,
  calendarSubmission,
  suggestedRespondFrom,
  type CalendarFormValues,
  type CalendarOptions,
} from '@/lib/admin-calendar';
import { collectionCategoryOptions } from '@/lib/admin-collection';
import {
  api,
  isApiError,
  unwrap,
  validationField,
  type AdminCalendarEvent,
  type SaveCalendarEventBody,
} from '@/lib/api';
import { formatKst } from '@/lib/datetime';

// Use the same 24-hour clock as the inputs, including both dates across midnight.
const time = (value: string) => calendarLocalTime(value).replace('T', ' ');
function eventWindow(event: AdminCalendarEvent) {
  return `${time(event.startsAt)} – ${time(event.endsAt)} (KST)`;
}

function EventSummary({ event }: { event: AdminCalendarEvent }) {
  const { admins, category, sources, keywords } = event;
  return (
    <Stack gap="2" fontSize="sm" overflowWrap="anywhere">
      <HStack flexWrap="wrap">
        <Badge maxW="full" whiteSpace="normal" overflowWrap="anywhere">
          {category.nameKo}
        </Badge>
        <Heading size="md" as="h5">
          {event.title}
        </Heading>
      </HStack>
      <Text fontWeight="medium" data-testid={`admin-calendar-time-${event.id}`}>
        {eventWindow(event)}
      </Text>
      <Text data-testid={`admin-calendar-respond-${event.id}`}>
        {copy.adminCalendarRespond} · {time(event.respondFrom)} (KST)
      </Text>
      <HStack flexWrap="wrap" data-testid={`admin-calendar-duty-${event.id}`}>
        <Text>{copy.adminCalendarDuty}</Text>
        {admins.map((admin) => (
          <Badge
            key={admin.id}
            colorPalette={admin.active ? 'brand' : 'orange'}
            maxW="full"
            whiteSpace="normal"
            overflowWrap="anywhere"
          >
            {nicknameShown(admin.nickname)}
            {!admin.active && ` · ${copy.adminCalendarUnavailable}`}
          </Badge>
        ))}
      </HStack>
      {!admins.some((admin) => admin.active) && (
        <Text role="status" color="fg.error">
          {copy.adminCalendarNoDuty}
        </Text>
      )}
      {keywords.length > 0 && (
        <Text>
          {copy.adminKeyword} · {keywords.join(', ')}
        </Text>
      )}
      {sources.length > 0 && (
        <Text>
          {copy.adminCalendarSources} · {sources.map(calendarSourceLabel).join(', ')}
        </Text>
      )}
      {event.memo && <Text whiteSpace="pre-wrap">{event.memo}</Text>}
      <Text fontSize="xs" color="fg.muted">
        {copy.adminCollectionChanged} · {nicknameShown(event.updatedBy.nickname)} ·{' '}
        {formatKst(event.updatedAt)}
      </Text>
    </Stack>
  );
}

/** Each stored assignee is also on night duty. There is no separate duty switch (M15-D7). */
export function AdminCalendar() {
  const calendar = useAdminCalendar();
  const categories = useAdminCategories();
  const sources = useAdminSources();
  const admins = useAdmins();
  const me = useMe();
  const queryClient = useQueryClient();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  // A background refresh must not advance the revision attached to an open form or dialog.
  const [editing, setEditing] = useHeldForOperator<AdminCalendarEvent>();
  const [cancelling, setCancelling] = useHeldForOperator<AdminCalendarEvent>();
  const queries = [calendar, categories, sources, admins, me];
  // A refusal belongs to the operator that received it, including an account mismatch.
  const [accessFailure, setAccessFailure] = useHeldForOperator<string>();
  const needsOnboarding = queries.some((query) => isApiError(query.error, 'ONBOARDING_REQUIRED'));
  useEffect(() => {
    if (needsOnboarding && operatorId) void refreshOwnMe(queryClient, operatorId);
  }, [needsOnboarding, operatorId, queryClient]);
  const denied =
    queries.map((query) => calendarAccessError(query.error)).find(Boolean) ??
    (me.data && me.data.profile.role !== 'admin' ? copy.adminOnly : null);
  // A failed refetch keeps its old data. Keep it hidden even if the next attempt fails
  // for another reason, and drop any drafts or confirmations opened before access was lost.
  if (operatorId && denied && denied !== accessFailure) setAccessFailure(denied);
  if (denied || accessFailure) {
    if (editing) setEditing(null);
    if (cancelling) setCancelling(null);
  }
  const reload = () => {
    void Promise.all(queries.map((query) => query.refetch())).then((results) => {
      if (results.every((result) => result.isSuccess)) setAccessFailure(null);
    });
  };
  const onError = (error: unknown) => {
    const refusal = resetCalendarOnDenial(queryClient, error);
    if (refusal) setAccessFailure(refusal);
    if (sessionChanged(error)) {
      toaster.create({ type: 'error', title: copy.sessionChanged });
      return;
    }
    if (refusal) return;
    reload();
    toaster.create({
      type: 'error',
      title: isApiError(error, 'CALENDAR_EDIT_CONFLICT')
        ? copy.adminCalendarConflict
        : isApiError(error, 'NOT_FOUND')
          ? copy.adminCalendarMissing
          : copy.errUnknown,
    });
  };
  const cancel = useMutation({
    mutationFn: async ({ event, by }: { event: AdminCalendarEvent; by: string }) =>
      unwrap(
        await api.DELETE('/api/v1/admin/calendar/{id}', {
          params: {
            path: { id: event.id },
            query: { expectedAccountId: by, expectedUpdatedAt: event.updatedAt },
          },
        }),
      ).data,
    onSuccess: async (removed) => {
      setCancelling(null);
      toaster.create({ type: 'success', title: copy.adminCalendarCancelled });
      await applyCalendarChange(queryClient, { kind: 'cancel', id: removed.id });
    },
    onError(error) {
      setCancelling(null);
      onError(error);
    },
  });

  if (denied || accessFailure || queries.some((query) => query.isLoadingError)) {
    return (
      <Alert.Root status="error" role="alert">
        <Alert.Indicator />
        <Alert.Description>{denied ?? accessFailure ?? copy.errUnknown}</Alert.Description>
        <Button size="sm" variant="outline" onClick={reload}>
          {copy.retry}
        </Button>
      </Alert.Root>
    );
  }
  if (!operatorId || !calendar.data || !categories.data || !sources.data || !admins.data)
    return <Skeleton height="24" />;

  const editorOpen = calendar.data.some((event) => event.id === editing?.id);
  const options: CalendarOptions = {
    categories: collectionCategoryOptions(categories.data),
    admins: admins.data.map(({ id, nickname }) => ({ value: id, label: nickname })),
    sources: sources.data.map((source) => ({
      value: source.id,
      label: calendarSourceLabel(source),
    })),
  };
  return (
    <Stack gap="4" minW="0">
      <Stack gap="1">
        <Heading as="h3" size="lg">
          {copy.adminNavSchedules}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminCalendarHint}
        </Text>
      </Stack>
      {queries.some((query) => query.isRefetchError) && (
        <Alert.Root status="warning" role="status">
          <Alert.Indicator />
          <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
          <Button size="sm" variant="outline" onClick={reload}>
            {copy.retry}
          </Button>
        </Alert.Root>
      )}
      <Card.Root>
        <Card.Header>
          <Card.Title as="h4">{copy.adminCalendarCreate}</Card.Title>
        </Card.Header>
        <Card.Body>
          <CalendarForm
            key={operatorId ?? ''}
            options={options}
            onError={onError}
            reload={reload}
          />
        </Card.Body>
      </Card.Root>
      <Heading size="md" as="h4">
        {copy.adminCalendarList}
      </Heading>
      {calendar.data.length === 0 && (
        <Text color="fg.muted" data-testid="admin-calendar-empty">
          {copy.adminCalendarEmpty}
        </Text>
      )}
      {calendar.data.map((event) => (
        <Card.Root key={event.id} minW="0" data-testid={`admin-calendar-${event.id}`}>
          <Card.Body gap="3">
            {editing?.id === event.id ? (
              <CalendarForm
                key={operatorId ?? ''}
                event={editing}
                assignees={event.admins}
                options={calendarEditorOptions(options, editing)}
                onDone={() => setEditing(null)}
                onError={onError}
                reload={reload}
              />
            ) : (
              <>
                <EventSummary event={event} />
                <HStack flexWrap="wrap" role="group" aria-label={event.title}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={operatorId === undefined || editorOpen}
                    data-testid={`admin-calendar-edit-${event.id}`}
                    onClick={() => setEditing(event)}
                  >
                    {copy.adminCalendarEdit}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={operatorId === undefined || cancel.isPending}
                    data-testid={`admin-calendar-cancel-${event.id}`}
                    onClick={() => setCancelling(event)}
                  >
                    {copy.adminCalendarCancel}
                  </Button>
                </HStack>
              </>
            )}
          </Card.Body>
        </Card.Root>
      ))}
      {cancelling && (
        <ConfirmDialog
          testId="admin-calendar-cancel"
          open
          title={copy.adminCalendarConfirm}
          confirmLabel={copy.adminCalendarCancel}
          dismissLabel={copy.close}
          initialFocus="dismiss"
          loading={cancel.isPending}
          confirmDisabled={operatorId === undefined}
          onClose={() => setCancelling(null)}
          onConfirm={() => {
            if (operatorId !== undefined) cancel.mutate({ event: cancelling, by: operatorId });
          }}
        >
          <Text fontWeight="semibold" overflowWrap="anywhere">
            {cancelling.title}
          </Text>
          <Text fontSize="sm">{eventWindow(cancelling)}</Text>
          <Text mt="2">{copy.adminCalendarCancelHint}</Text>
        </ConfirmDialog>
      )}
    </Stack>
  );
}

function Choices<T extends number | string>({
  items,
  selected,
  onChange,
  testId,
}: {
  items: { value: T; label: string }[];
  selected: T[];
  onChange: (ids: T[]) => void;
  testId: (value: T) => string;
}) {
  return (
    <SimpleGrid columns={{ base: 1, md: 2 }} gap="2" maxH="44" overflowY="auto" p="1">
      {items.map(({ value, label }) => (
        <Checkbox.Root
          key={value}
          checked={selected.includes(value)}
          data-testid={testId(value)}
          alignItems="start"
          onCheckedChange={({ checked }) =>
            onChange(
              checked === true ? [...selected, value] : selected.filter((id) => id !== value),
            )
          }
        >
          <Checkbox.HiddenInput />
          <Checkbox.Control flexShrink="0" />
          <Checkbox.Label overflowWrap="anywhere">{label}</Checkbox.Label>
        </Checkbox.Root>
      ))}
    </SimpleGrid>
  );
}

function CalendarForm({
  event,
  assignees = [],
  options,
  onDone,
  onError,
  reload,
}: {
  event?: AdminCalendarEvent;
  /** Current eligibility can change without a change to the event revision. */
  assignees?: AdminCalendarEvent['admins'];
  options: CalendarOptions;
  onDone?: () => void;
  onError: (error: unknown) => void;
  reload: () => void;
}) {
  const operatorId = useOperatorId();
  const queryClient = useQueryClient();
  const {
    register,
    handleSubmit,
    control,
    setError,
    reset,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<CalendarFormValues>({ defaultValues: calendarFormValues(event) });
  // The suggested 대응 시작 시각 follows the start until the admin enters another one.
  const [suggested, setSuggested] = useState(
    !event ||
      calendarLocalTime(event.respondFrom) ===
        suggestedRespondFrom(calendarLocalTime(event.startsAt)),
  );
  const save = useMutation({
    mutationFn: async (body: SaveCalendarEventBody) =>
      event
        ? unwrap(
            await api.PUT('/api/v1/admin/calendar/{id}', {
              params: { path: { id: event.id } },
              body: { ...body, expectedUpdatedAt: event.updatedAt },
            }),
          ).data
        : unwrap(await api.POST('/api/v1/admin/calendar', { body })).data,
    onSuccess: async (fresh) => {
      toaster.create({
        type: 'success',
        title: event ? copy.adminCalendarSaved : copy.adminCalendarCreated,
      });
      if (!event) {
        setSuggested(true);
        reset(calendarFormValues());
      }
      await applyCalendarChange(queryClient, { kind: event ? 'edit' : 'create', event: fresh });
    },
    onError: (error) => {
      if (isApiError(error, 'VALIDATION_ERROR') && validationField(error) === 'adminIds') {
        reload();
        setError('adminIds', { message: copy.adminCalendarErrAdmins });
      } else onError(error);
    },
  });

  const former = assignees.filter((admin) => !admin.active);
  const submit = handleSubmit(async (values) => {
    if (operatorId === undefined) return;
    const result = calendarSubmission(values, operatorId, assignees);
    if ('errors' in result) {
      for (const field of result.errors) setError(field, { message: CALENDAR_ERRORS[field] });
      return;
    }
    // Only this mounted form can close its editor. A mutation can outlive the form if
    // the operator changes or another admin cancels the event during the request.
    await save
      .mutateAsync(result.body, {
        onSettled: (_, error) => {
          if (error === null || isApiError(error, 'CALENDAR_EDIT_CONFLICT')) onDone?.();
        },
      })
      .catch(() => undefined);
  });
  const testId = (part: string) => `calendar-form-${part}-${event?.id ?? 'new'}`;
  return (
    <form
      noValidate
      onSubmit={(e) => void submit(e)}
      inert={isSubmitting}
      data-testid={testId('form')}
    >
      <OperatorFieldset disabled={operatorId === undefined}>
        <Stack gap="4">
          <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
            <Field.Root invalid={!!errors.title} required>
              <Field.Label>{copy.adminCalendarTitle}</Field.Label>
              <Input
                {...register('title')}
                data-testid={testId('title')}
                maxLength={CALENDAR_TITLE_MAX}
              />
              <Field.ErrorText>{errors.title?.message}</Field.ErrorText>
            </Field.Root>
            <Field.Root invalid={!!errors.categoryId} required>
              <Field.Label>{copy.adminCollectionCategory}</Field.Label>
              <NativeSelect.Root>
                <NativeSelect.Field {...register('categoryId')} data-testid={testId('categoryId')}>
                  <option value="">{copy.adminCalendarCategory}</option>
                  {options.categories.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
              <Field.ErrorText>{errors.categoryId?.message}</Field.ErrorText>
            </Field.Root>
            {(['startsAt', 'endsAt'] as const).map((field) => (
              <Field.Root key={field} required invalid={!!errors[field]} minW="0">
                <Field.Label>
                  {field === 'startsAt' ? copy.adminCalendarStart : copy.adminCalendarEnd}
                </Field.Label>
                <Input
                  type="datetime-local"
                  step={event && calendarLocalTime(event[field]).length > 16 ? '0.001' : undefined}
                  minW="0"
                  {...register(field, {
                    onChange: (e: ChangeEvent<HTMLInputElement>) => {
                      if (field === 'startsAt' && suggested)
                        setValue('respondFrom', suggestedRespondFrom(e.target.value));
                    },
                  })}
                  data-testid={testId(field)}
                />
                <Field.ErrorText>{errors[field]?.message}</Field.ErrorText>
              </Field.Root>
            ))}
            <Field.Root required invalid={!!errors.respondFrom} minW="0">
              <Field.Label>{copy.adminCalendarRespond} (KST)</Field.Label>
              <Input
                type="datetime-local"
                step={
                  event && calendarLocalTime(event.respondFrom).length > 16 ? '0.001' : undefined
                }
                minW="0"
                {...register('respondFrom', {
                  onChange: (e: ChangeEvent<HTMLInputElement>) => {
                    setSuggested(e.target.value === '');
                  },
                })}
                data-testid={testId('respondFrom')}
              />
              <Field.HelperText>{copy.adminCalendarRespondHint}</Field.HelperText>
              <Field.ErrorText>{errors.respondFrom?.message}</Field.ErrorText>
            </Field.Root>
          </SimpleGrid>
          <Fieldset.Root invalid={!!errors.adminIds}>
            <Fieldset.Legend>{copy.adminCalendarDuty}</Fieldset.Legend>
            <Fieldset.HelperText>{copy.adminCalendarDutyHint}</Fieldset.HelperText>
            {former.length > 0 && (
              <Text role="status" color="fg.error" fontSize="sm">
                {former.map((admin) => nicknameShown(admin.nickname)).join(', ')} ·{' '}
                {copy.adminCalendarReplace}
              </Text>
            )}
            <Controller
              name="adminIds"
              control={control}
              render={({ field }) => (
                <Choices
                  items={calendarAdminOptions(options.admins, assignees, field.value)}
                  selected={field.value}
                  onChange={field.onChange}
                  testId={(id) => testId(`admin-${id}`)}
                />
              )}
            />
            <Fieldset.ErrorText role="alert">{errors.adminIds?.message}</Fieldset.ErrorText>
          </Fieldset.Root>
          <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
            <Field.Root invalid={!!errors.keywords}>
              <Field.Label>{copy.adminKeyword}</Field.Label>
              <Textarea rows={3} {...register('keywords')} data-testid={testId('keywords')} />
              <Field.HelperText>{copy.adminCalendarKeywordsHint}</Field.HelperText>
              <Field.ErrorText>{errors.keywords?.message}</Field.ErrorText>
            </Field.Root>
            <Field.Root invalid={!!errors.memo}>
              <Field.Label>{copy.adminCalendarMemo}</Field.Label>
              <Textarea
                rows={3}
                {...register('memo')}
                data-testid={testId('memo')}
                maxLength={CALENDAR_MEMO_MAX}
              />
              <Field.ErrorText>{errors.memo?.message}</Field.ErrorText>
            </Field.Root>
          </SimpleGrid>
          <Fieldset.Root invalid={!!errors.sourceIds}>
            <Fieldset.Legend>{copy.adminCalendarSources}</Fieldset.Legend>
            <Fieldset.HelperText>{copy.adminCalendarSourcesHint}</Fieldset.HelperText>
            {options.sources.length === 0 ? (
              <Text fontSize="sm">{copy.adminCalendarNoSources}</Text>
            ) : (
              <Controller
                name="sourceIds"
                control={control}
                render={({ field }) => (
                  <Choices
                    items={options.sources}
                    selected={field.value}
                    onChange={field.onChange}
                    testId={(id) => testId(`source-${id}`)}
                  />
                )}
              />
            )}
            <Fieldset.ErrorText role="alert">{errors.sourceIds?.message}</Fieldset.ErrorText>
          </Fieldset.Root>
          <HStack>
            <Button
              type="submit"
              size="sm"
              loading={isSubmitting}
              disabled={operatorId === undefined}
              data-testid={testId('submit')}
            >
              {event ? copy.save : copy.adminCalendarCreate}
            </Button>
            {onDone && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onDone}
                data-testid={testId('cancel')}
              >
                {copy.cancel}
              </Button>
            )}
          </HStack>
        </Stack>
      </OperatorFieldset>
    </form>
  );
}
