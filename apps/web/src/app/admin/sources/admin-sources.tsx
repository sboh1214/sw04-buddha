'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  HStack,
  Input,
  NativeSelect,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  ALLOWED_SOURCE_DOMAIN_MAX,
  ALLOWED_SOURCE_FEED_URL_MAX,
  ALLOWED_SOURCE_KINDS,
  ALLOWED_SOURCE_METHODS,
  ALLOWED_SOURCE_NAME_MAX,
  FEED_URL_KEY_SLOT,
  withinQ3,
} from '@buddha/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, type UseFormRegisterReturn, useForm } from 'react-hook-form';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useAdminCategories } from '@/hooks/use-admin-categories';
import {
  applyAdminSource,
  refreshAdminSources,
  useAdminSources,
} from '@/hooks/use-admin-collection';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { nicknameShown } from '@/lib/account-closure';
import {
  COLLECTION_STATE_LABEL,
  EMPTY_SOURCE_FORM,
  INTERVAL_UNITS,
  INTERVAL_UNIT_LABEL,
  SOURCE_KIND_LABEL,
  SOURCE_METHOD_LABEL,
  type SourceFormValues,
  changedSourceFields,
  collectionCategoryOptions,
  collectionFormError,
  collectionWriteErrorMessage,
  formatSourceInterval,
  sourceFormSchema,
  sourceFormValues,
  toCreateSourceFields,
} from '@/lib/admin-collection';
import { type AdminAllowedSource, api, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { RefreshFailedNotice } from '../markets/[id]/admin-market-detail';

/**
 * 허용 출처 (#434, ADR-0233; N07 §1, M15-Q3·D36·D7), in the 주제·시리즈 area: every source, turned-off
 * and suggested ones too, in the order added — its name with its kind, 제안 for the seed's
 * suggested list and its collection state (수집 대상, 꺼짐, outside M15-Q3, 수집 주소 없음, an address
 * the API would not store, or a category the generator does not use), then its domain (several
 * sources may share one, each with its own address: ADR-0233 I-4), how and where it is read, its
 * category,
 * its expected update interval (AC4) and night collection, and the last change's admin and time.
 * Per row: 고치기 (every field but the domain, in place), 끄기 at once, and 켜기 after a
 * confirmation — which, for a suggested source, says the owner confirms the list first (M15-Q3),
 * and for a press outlet or a wire service by API that it stays uncollected. 출처 추가 above the
 * list adds one turned on. One admin, no reason; the API records each change (AC1). The
 * worker visits the address on its schedule (#438). Saving a source never visits it.
 *
 * The forms and the list wait for the category list, whose options the pickers need: a native
 * select mounted before its option is there would show none while the form holds the id. Every
 * write names the admin on screen (`useOperatorId`, ADR-0092), as on the categories' screen; a
 * form or confirmation opened is held for that admin (`useHeldForOperator`).
 */
export function AdminSources() {
  const sources = useAdminSources();
  const categories = useAdminCategories();
  const operatorId = useOperatorId();
  const options =
    categories.data === undefined ? undefined : collectionCategoryOptions(categories.data);
  return (
    <Stack gap="4">
      <Stack gap="1" data-testid="admin-sources-hint">
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSourcesHint}
        </Text>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSourcesHintQ3}
        </Text>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSourcesSchedule}
        </Text>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSourcesHintSuggested}
        </Text>
      </Stack>
      {categories.isLoadingError ? (
        <LoadFailed testId="admin-sources-categories-failed" />
      ) : options === undefined ? (
        <Skeleton height="24" />
      ) : (
        <>
          <Card.Root>
            <Card.Header>
              <Text fontWeight="semibold">{copy.adminSourceCreate}</Text>
            </Card.Header>
            <Card.Body>
              <SourceForm key={operatorId ?? ''} source={null} options={options} />
            </Card.Body>
          </Card.Root>
          {sources.isRefetchError && (
            <RefreshFailedNotice
              testId="admin-sources-stale"
              onRetry={() => void sources.refetch()}
            />
          )}
          {sources.isPending ? (
            <Skeleton height="24" />
          ) : sources.isLoadingError ? (
            <LoadFailed testId="admin-sources-failed" />
          ) : sources.data.length === 0 ? (
            <Text color="fg.muted" data-testid="admin-sources-empty">
              {copy.adminSourcesEmpty}
            </Text>
          ) : (
            <SourceList rows={sources.data} options={options} />
          )}
        </>
      )}
    </Stack>
  );
}

/** A list (or the category list its pickers need) that could not be read. */
export function LoadFailed({ testId }: { testId: string }) {
  return (
    <Alert.Root status="error" role="alert" data-testid={testId}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{copy.errUnknown}</Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

export type CategoryOptions = ReturnType<typeof collectionCategoryOptions>;

function SourceList({ rows, options }: { rows: AdminAllowedSource[]; options: CategoryOptions }) {
  const queryClient = useQueryClient();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const [editing, setEditing] = useHeldForOperator<number>();
  const [enabling, setEnabling] = useHeldForOperator<AdminAllowedSource>();

  /** 켜기 (after its confirmation) and 끄기: the value sent, not a flip. */
  const toggle = useMutation({
    mutationFn: async ({ id, enabled, by }: { id: number; enabled: boolean; by: string }) =>
      unwrap(
        await api.PUT('/api/v1/admin/sources/{id}/enabled', {
          params: { path: { id: String(id) } },
          body: { enabled, expectedAccountId: by },
        }),
      ).data,
    onSuccess: async (fresh, { enabled }) => {
      toaster.create({
        type: 'success',
        title: enabled ? copy.adminSourceEnabled : copy.adminSourceDisabled,
      });
      setEnabling(null);
      await applyAdminSource(queryClient, fresh);
    },
    onError: (error) => {
      setEnabling(null);
      if (!sessionChanged(error)) void refreshAdminSources(queryClient);
      toaster.create({ type: 'error', title: collectionWriteErrorMessage(error) });
    },
  });

  return (
    <Stack gap="3" data-testid="admin-sources-list">
      {rows.map((source) => (
        <Stack
          key={source.id}
          gap="2"
          borderWidth="1px"
          borderRadius="l2"
          p="3"
          minW="0"
          data-testid={`admin-source-${String(source.id)}`}
          data-domain={source.domain}
        >
          <SourceSummary source={source} />
          {editing === source.id ? (
            <SourceForm source={source} options={options} onDone={() => setEditing(null)} />
          ) : (
            <HStack gap="2" flexWrap="wrap" role="group" aria-label={source.name}>
              <Button
                size="xs"
                variant="outline"
                disabled={operatorId === undefined}
                onClick={() => setEditing(source.id)}
                data-testid={`admin-source-edit-${String(source.id)}`}
              >
                {copy.adminSourceEdit}
              </Button>
              {source.enabled ? (
                <Button
                  size="xs"
                  variant="outline"
                  loading={toggle.isPending && toggle.variables.id === source.id}
                  disabled={operatorId === undefined}
                  onClick={() => {
                    if (operatorId !== undefined)
                      toggle.mutate({ id: source.id, enabled: false, by: operatorId });
                  }}
                  data-testid={`admin-source-disable-${String(source.id)}`}
                >
                  {copy.adminCollectionDisable}
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={operatorId === undefined}
                  onClick={() => setEnabling(source)}
                  data-testid={`admin-source-enable-${String(source.id)}`}
                >
                  {copy.adminCollectionEnable}
                </Button>
              )}
            </HStack>
          )}
        </Stack>
      ))}
      <ConfirmDialog
        testId="source-enable-dialog"
        open={enabling !== null}
        onClose={() => setEnabling(null)}
        title={copy.adminSourceEnableTitle}
        confirmLabel={copy.adminCollectionEnable}
        loading={toggle.isPending}
        confirmDisabled={operatorId === undefined}
        onConfirm={() => {
          if (enabling && operatorId !== undefined)
            toggle.mutate({ id: enabling.id, enabled: true, by: operatorId });
        }}
      >
        <Stack gap="2">
          <Text fontWeight="medium">
            {enabling?.name} ({enabling?.domain})
          </Text>
          <Text>{copy.adminSourceEnableBody}</Text>
          {enabling?.suggested && (
            <Text data-testid="source-enable-suggested">{copy.adminSourceEnableSuggested}</Text>
          )}
          {enabling && !withinQ3(enabling.kind, enabling.method) && (
            <Text data-testid="source-enable-outside-q3">{copy.adminSourceEnableOutsideQ3}</Text>
          )}
          {enabling?.feedUrl === null && <Text>{copy.adminSourceEnableNoFeedUrl}</Text>}
          {enabling?.feedUrl?.includes(FEED_URL_KEY_SLOT) && (
            <Text>{copy.adminSourceKeyBinding}</Text>
          )}
        </Stack>
      </ConfirmDialog>
    </Stack>
  );
}

/** One source's values, each on a line of its own so a narrow screen wraps, never scrolls. */
function SourceSummary({ source }: { source: AdminAllowedSource }) {
  const id = (part: string) => `admin-source-${part}-${String(source.id)}`;
  return (
    <Stack gap="0.5" minW="0">
      <HStack gap="2" flexWrap="wrap">
        <Text fontWeight="semibold" wordBreak="break-word" data-testid={id('name')}>
          {source.name}
        </Text>
        <Badge variant="subtle">{SOURCE_KIND_LABEL[source.kind]}</Badge>
        {source.suggested && (
          <Badge variant="subtle" data-testid={id('suggested')}>
            {copy.adminSourceSuggestedTag}
          </Badge>
        )}
        <Badge
          variant="subtle"
          colorPalette={source.collection === 'collected' ? 'brand' : 'gray'}
          data-state={source.collection}
          data-testid={id('state')}
        >
          {COLLECTION_STATE_LABEL[source.collection]}
        </Badge>
      </HStack>
      <Text fontSize="xs" color="fg.muted" fontFamily="mono" wordBreak="break-all">
        {source.domain}
      </Text>
      <Text fontSize="sm" wordBreak="break-all" data-testid={id('method')}>
        {SOURCE_METHOD_LABEL[source.method]} · {source.feedUrl ?? copy.adminSourceNoFeedUrl}
      </Text>
      <Text
        fontSize="xs"
        color="fg.muted"
        data-testid={id(source.feedUrl?.includes(FEED_URL_KEY_SLOT) ? 'key' : 'id')}
      >
        {copy.adminSourceId} {source.id}
        {source.feedUrl?.includes(FEED_URL_KEY_SLOT) && ' · ' + copy.adminSourceKeyBinding}
      </Text>
      <Text fontSize="sm" data-testid={id('category')}>
        {copy.adminCollectionCategory}: {source.category?.nameKo ?? copy.adminCollectionNoCategory}
      </Text>
      <Text fontSize="sm" data-testid={id('interval')}>
        {copy.adminSourceInterval}: {formatSourceInterval(source.expectedIntervalMinutes)} ·{' '}
        {source.kind === 'official' && source.nightCollection
          ? copy.adminSourceNightOn
          : copy.adminSourceNightOff}
      </Text>
      <Text fontSize="xs" color="fg.muted" data-testid={id('changed')}>
        {source.updatedBy === null
          ? copy.adminSourceSeeded
          : `${copy.adminCollectionChanged}: ${nicknameShown(source.updatedBy.nickname)} · ${formatKst(source.updatedAt)}`}
      </Text>
    </Stack>
  );
}

/**
 * 출처 추가 (`source` null: a new one, turned on, the form emptied for the next) or 고치기 in a
 * row's place (every field but the domain; the values it has already are no request). A second
 * source of a host with no address, a 수집 주소 the API refuses (off the host, with a key, another
 * source's, or emptied while another source of the host has none) and a second wire service on
 * land on their field.
 */
function SourceForm({
  source,
  options,
  onDone,
}: {
  source: AdminAllowedSource | null;
  options: CategoryOptions;
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<SourceFormValues>({
    resolver: zodResolver(sourceFormSchema(source?.domain ?? null)),
    defaultValues: source === null ? EMPTY_SOURCE_FORM : sourceFormValues(source),
  });

  const save = useMutation({
    mutationFn: async ({ values, by }: { values: SourceFormValues; by: string }) => {
      if (source === null) {
        return unwrap(
          await api.POST('/api/v1/admin/sources', {
            body: { ...toCreateSourceFields(values), expectedAccountId: by },
          }),
        ).data;
      }
      const fields = changedSourceFields(values, source);
      if (fields === undefined) return source;
      return unwrap(
        await api.PUT('/api/v1/admin/sources/{id}', {
          params: { path: { id: String(source.id) } },
          body: { ...fields, expectedAccountId: by },
        }),
      ).data;
    },
    onSuccess: async (fresh) => {
      toaster.create({
        type: 'success',
        title: source === null ? copy.adminSourceCreated : copy.adminSourceSaved,
        description: fresh.name,
      });
      if (source === null) reset(EMPTY_SOURCE_FORM);
      onDone?.();
      await applyAdminSource(queryClient, fresh);
    },
    onError: (error) => {
      if (!sessionChanged(error)) void refreshAdminSources(queryClient);
      const onField = collectionFormError(error);
      if (
        onField !== undefined &&
        (onField.field === 'feedUrl' ||
          onField.field === 'kind' ||
          (onField.field === 'domain' && source === null))
      ) {
        setError(onField.field, { message: onField.message });
        return;
      }
      toaster.create({ type: 'error', title: collectionWriteErrorMessage(error) });
    },
  });

  const submit = handleSubmit(async (values) => {
    if (operatorId === undefined) return;
    // A refusal is reported by onError.
    await save.mutateAsync({ values, by: operatorId }).catch(() => undefined);
  });

  const scope = source === null ? 'new' : String(source.id);
  const testId = (part: string) => `source-form-${part}-${scope}`;
  return (
    <form onSubmit={(event) => void submit(event)} noValidate data-testid={testId('form')}>
      <OperatorFieldset disabled={operatorId === undefined}>
        <Stack gap="3">
          {source === null && (
            <Field.Root invalid={!!errors.domain} required>
              <Field.Label>{copy.adminSourceDomain}</Field.Label>
              <Input
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={ALLOWED_SOURCE_DOMAIN_MAX * 2}
                data-testid={testId('domain')}
                {...register('domain')}
              />
              {errors.domain ? (
                <Field.ErrorText>{errors.domain.message}</Field.ErrorText>
              ) : (
                <Field.HelperText>{copy.adminSourceDomainHint}</Field.HelperText>
              )}
            </Field.Root>
          )}
          <Field.Root invalid={!!errors.name} required>
            <Field.Label>{copy.adminSourceName}</Field.Label>
            <Input
              autoComplete="off"
              maxLength={ALLOWED_SOURCE_NAME_MAX * 2}
              data-testid={testId('name')}
              {...register('name')}
            />
            <Field.ErrorText>{errors.name?.message}</Field.ErrorText>
          </Field.Root>
          <Stack direction={{ base: 'column', md: 'row' }} gap="3">
            <Field.Root invalid={!!errors.kind}>
              <Field.Label>{copy.adminSourceKind}</Field.Label>
              <NativeSelect.Root>
                <NativeSelect.Field data-testid={testId('kind')} {...register('kind')}>
                  {ALLOWED_SOURCE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {SOURCE_KIND_LABEL[kind]}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
              <Field.ErrorText>{errors.kind?.message}</Field.ErrorText>
            </Field.Root>
            <Field.Root>
              <Field.Label>{copy.adminSourceMethod}</Field.Label>
              <NativeSelect.Root>
                <NativeSelect.Field data-testid={testId('method')} {...register('method')}>
                  {ALLOWED_SOURCE_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {SOURCE_METHOD_LABEL[method]}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </Field.Root>
          </Stack>
          <Field.Root invalid={!!errors.feedUrl}>
            <Field.Label>{copy.adminSourceFeedUrl}</Field.Label>
            <Input
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={ALLOWED_SOURCE_FEED_URL_MAX}
              data-testid={testId('feed-url')}
              {...register('feedUrl')}
            />
            {errors.feedUrl ? (
              <Field.ErrorText>{errors.feedUrl.message}</Field.ErrorText>
            ) : (
              <Field.HelperText>
                <Stack as="span" gap="1">
                  <span>{copy.adminSourceFeedUrlHint}</span>
                  <span>
                    {copy.adminSourceFeedUrlKeyHint} {copy.adminSourceKeyBinding}
                  </span>
                </Stack>
              </Field.HelperText>
            )}
          </Field.Root>
          <CategoryField register={register('categoryId')} options={options} testId={testId} />
          <Field.Root invalid={!!errors.intervalAmount} required>
            <Field.Label>{copy.adminSourceInterval}</Field.Label>
            <HStack gap="2">
              <Input
                inputMode="numeric"
                autoComplete="off"
                maxW="28"
                aria-label={copy.adminSourceIntervalAmount}
                data-testid={testId('interval')}
                {...register('intervalAmount')}
              />
              <NativeSelect.Root maxW="28">
                <NativeSelect.Field
                  aria-label={copy.adminSourceIntervalUnit}
                  data-testid={testId('interval-unit')}
                  {...register('intervalUnit')}
                >
                  {INTERVAL_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {INTERVAL_UNIT_LABEL[unit]}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </HStack>
            {errors.intervalAmount ? (
              <Field.ErrorText>{errors.intervalAmount.message}</Field.ErrorText>
            ) : (
              <Field.HelperText>{copy.adminSourceIntervalHint}</Field.HelperText>
            )}
          </Field.Root>
          <Controller
            control={control}
            name="nightCollection"
            render={({ field }) => (
              <Checkbox.Root
                checked={field.value}
                onCheckedChange={(details) => field.onChange(details.checked === true)}
                data-testid={testId('night')}
              >
                <Checkbox.HiddenInput />
                <Checkbox.Control />
                <Checkbox.Label>{copy.adminSourceNight}</Checkbox.Label>
              </Checkbox.Root>
            )}
          />
          <HStack gap="2">
            <Button
              type="submit"
              size="sm"
              loading={isSubmitting}
              disabled={operatorId === undefined}
              data-testid={testId('submit')}
            >
              {source === null ? copy.adminCollectionAdd : copy.save}
            </Button>
            {onDone && (
              <Button
                size="sm"
                variant="ghost"
                disabled={isSubmitting}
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

/** 카테고리: none (every category's items) or any there is, hidden ones marked. */
export function CategoryField({
  register,
  options,
  testId,
}: {
  register: UseFormRegisterReturn<'categoryId'>;
  options: CategoryOptions;
  testId: (part: string) => string;
}) {
  return (
    <Field.Root>
      <Field.Label>{copy.adminCollectionCategory}</Field.Label>
      <NativeSelect.Root>
        <NativeSelect.Field data-testid={testId('category')} {...register}>
          <option value="">{copy.adminCollectionNoCategory}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      <Field.HelperText>{copy.adminCollectionCategoryHint}</Field.HelperText>
    </Field.Root>
  );
}
