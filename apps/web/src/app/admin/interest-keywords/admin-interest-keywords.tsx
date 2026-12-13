'use client';

import { Badge, Button, Card, Field, HStack, Input, Skeleton, Stack, Text } from '@chakra-ui/react';
import { INTEREST_KEYWORD_MAX } from '@buddha/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { toaster } from '@/components/ui/toaster';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { copy } from '@/copy';
import { useAdminCategories } from '@/hooks/use-admin-categories';
import {
  applyAdminInterestKeyword,
  refreshAdminInterestKeywords,
  useAdminInterestKeywords,
} from '@/hooks/use-admin-collection';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { nicknameShown } from '@/lib/account-closure';
import {
  COLLECTION_STATE_LABEL,
  EMPTY_KEYWORD_FORM,
  type KeywordFormValues,
  collectionCategoryOptions,
  collectionFormError,
  collectionWriteErrorMessage,
  keywordFormSchema,
} from '@/lib/admin-collection';
import { type AdminInterestKeyword, api, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { RefreshFailedNotice } from '../markets/[id]/admin-market-detail';
import { CategoryField, type CategoryOptions, LoadFailed } from '../sources/admin-sources';

/**
 * 관심 키워드 (#434, ADR-0233; N07 §9), in the 주제·시리즈 area: every keyword, turned-off ones too,
 * in the order added — the text with its collection state, its category (a picker with 카테고리
 * 저장) and the last change's admin and time — with 끄기 and 켜기 at once, as a keyword reads no
 * site. 키워드 추가 above the list adds one turned on. The text never changes: a wrong one is
 * turned off and added again. One admin, no reason; the API records each change (AC1).
 *
 * The form and the rows wait for the category list: a row's picker is a native select, and one
 * mounted before its option is there would show '없음' while the form holds the keyword's
 * category. Every write names the admin on screen (`useOperatorId`, ADR-0092); the add form is
 * drawn for that admin (keyed by it).
 */
export function AdminInterestKeywords() {
  const keywords = useAdminInterestKeywords();
  const categories = useAdminCategories();
  const operatorId = useOperatorId();
  const options =
    categories.data === undefined ? undefined : collectionCategoryOptions(categories.data);
  return (
    <Stack gap="4">
      <Text fontSize="sm" color="fg.muted" data-testid="admin-keywords-hint">
        {copy.adminKeywordsHint}
      </Text>
      {categories.isLoadingError ? (
        <LoadFailed testId="admin-keywords-categories-failed" />
      ) : options === undefined ? (
        <Skeleton height="24" />
      ) : (
        <>
          <Card.Root>
            <Card.Header>
              <Text fontWeight="semibold">{copy.adminKeywordCreate}</Text>
            </Card.Header>
            <Card.Body>
              <CreateKeywordForm key={operatorId ?? ''} options={options} />
            </Card.Body>
          </Card.Root>
          {keywords.isRefetchError && (
            <RefreshFailedNotice
              testId="admin-keywords-stale"
              onRetry={() => void keywords.refetch()}
            />
          )}
          {keywords.isPending ? (
            <Skeleton height="24" />
          ) : keywords.isLoadingError ? (
            <LoadFailed testId="admin-keywords-failed" />
          ) : keywords.data.length === 0 ? (
            <Text color="fg.muted" data-testid="admin-keywords-empty">
              {copy.adminKeywordsEmpty}
            </Text>
          ) : (
            <Stack gap="3" data-testid="admin-keywords-list">
              {keywords.data.map((keyword) => (
                <KeywordRow
                  key={`${keyword.id}-${operatorId ?? ''}`}
                  keyword={keyword}
                  options={options}
                />
              ))}
            </Stack>
          )}
        </>
      )}
    </Stack>
  );
}

/** One keyword: its text, state, category (as text and a picker), last change, 끄기 or 켜기. */
function KeywordRow({
  keyword,
  options,
}: {
  keyword: AdminInterestKeyword;
  options: CategoryOptions;
}) {
  const queryClient = useQueryClient();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const current = keyword.category === null ? '' : String(keyword.category.id);
  const { register, control } = useForm<{ categoryId: string }>({
    values: { categoryId: current },
  });
  const chosen = useWatch({ control, name: 'categoryId' });

  const onRefused = (error: unknown) => {
    if (!sessionChanged(error)) void refreshAdminInterestKeywords(queryClient);
    toaster.create({ type: 'error', title: collectionWriteErrorMessage(error) });
  };

  const category = useMutation({
    mutationFn: async ({ categoryId, by }: { categoryId: number | null; by: string }) =>
      unwrap(
        await api.PUT('/api/v1/admin/interest-keywords/{id}/category', {
          params: { path: { id: String(keyword.id) } },
          body: { categoryId, expectedAccountId: by },
        }),
      ).data,
    onSuccess: async (fresh) => {
      toaster.create({ type: 'success', title: copy.adminKeywordCategorySaved });
      await applyAdminInterestKeyword(queryClient, fresh);
    },
    onError: onRefused,
  });

  /** 켜기 and 끄기: the value sent, not a flip. */
  const toggle = useMutation({
    mutationFn: async ({ enabled, by }: { enabled: boolean; by: string }) =>
      unwrap(
        await api.PUT('/api/v1/admin/interest-keywords/{id}/enabled', {
          params: { path: { id: String(keyword.id) } },
          body: { enabled, expectedAccountId: by },
        }),
      ).data,
    onSuccess: async (fresh, { enabled }) => {
      toaster.create({
        type: 'success',
        title: enabled ? copy.adminKeywordEnabled : copy.adminKeywordDisabled,
      });
      await applyAdminInterestKeyword(queryClient, fresh);
    },
    onError: onRefused,
  });

  const testId = (part: string) => `admin-keyword-${part}-${keyword.id}`;
  return (
    <Stack
      gap="2"
      borderWidth="1px"
      borderRadius="l2"
      p="3"
      minW="0"
      data-testid={`admin-keyword-${keyword.id}`}
    >
      <HStack gap="2" flexWrap="wrap">
        <Text fontWeight="semibold" wordBreak="break-word" data-testid={testId('text')}>
          {keyword.keyword}
        </Text>
        <Badge
          variant="subtle"
          colorPalette={keyword.collection === 'collected' ? 'brand' : 'gray'}
          data-state={keyword.collection}
          data-testid={testId('state')}
        >
          {COLLECTION_STATE_LABEL[keyword.collection]}
        </Badge>
      </HStack>
      <Text fontSize="sm" data-testid={testId('category-name')}>
        {copy.adminCollectionCategory}: {keyword.category?.nameKo ?? copy.adminCollectionNoCategory}
      </Text>
      <Text fontSize="xs" color="fg.muted" data-testid={testId('changed')}>
        {copy.adminCollectionChanged}:{' '}
        {keyword.updatedBy === null
          ? formatKst(keyword.updatedAt)
          : `${nicknameShown(keyword.updatedBy.nickname)} · ${formatKst(keyword.updatedAt)}`}
      </Text>
      <OperatorFieldset disabled={operatorId === undefined}>
        <Stack direction={{ base: 'column', md: 'row' }} gap="2" align={{ md: 'end' }}>
          <CategoryField register={register('categoryId')} options={options} testId={testId} />
          <HStack gap="2" flexWrap="wrap" role="group" aria-label={keyword.keyword}>
            <Button
              size="xs"
              variant="outline"
              loading={category.isPending}
              disabled={operatorId === undefined || chosen === current}
              onClick={() => {
                if (operatorId !== undefined)
                  category.mutate({
                    categoryId: chosen === '' ? null : Number(chosen),
                    by: operatorId,
                  });
              }}
              data-testid={testId('category-save')}
            >
              {copy.adminKeywordCategorySave}
            </Button>
            <Button
              size="xs"
              variant="outline"
              loading={toggle.isPending}
              disabled={operatorId === undefined}
              onClick={() => {
                if (operatorId !== undefined)
                  toggle.mutate({ enabled: !keyword.enabled, by: operatorId });
              }}
              data-testid={testId(keyword.enabled ? 'disable' : 'enable')}
            >
              {keyword.enabled ? copy.adminCollectionDisable : copy.adminCollectionEnable}
            </Button>
          </HStack>
        </Stack>
      </OperatorFieldset>
    </Stack>
  );
}

/** 키워드 추가: the text and its category; a made keyword empties the form for the next. */
function CreateKeywordForm({ options }: { options: CategoryOptions }) {
  const queryClient = useQueryClient();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<KeywordFormValues>({
    resolver: zodResolver(keywordFormSchema),
    defaultValues: EMPTY_KEYWORD_FORM,
  });

  const create = useMutation({
    mutationFn: async ({ values, by }: { values: KeywordFormValues; by: string }) =>
      unwrap(
        await api.POST('/api/v1/admin/interest-keywords', {
          body: {
            keyword: values.keyword,
            categoryId: values.categoryId === '' ? null : Number(values.categoryId),
            expectedAccountId: by,
          },
        }),
      ).data,
    onSuccess: async (fresh) => {
      toaster.create({
        type: 'success',
        title: copy.adminKeywordCreated,
        description: fresh.keyword,
      });
      reset(EMPTY_KEYWORD_FORM);
      await applyAdminInterestKeyword(queryClient, fresh);
    },
    onError: (error) => {
      if (!sessionChanged(error)) void refreshAdminInterestKeywords(queryClient);
      const onField = collectionFormError(error);
      if (onField?.field === 'keyword') {
        setError('keyword', { message: onField.message });
        return;
      }
      toaster.create({ type: 'error', title: collectionWriteErrorMessage(error) });
    },
  });

  const submit = handleSubmit(async (values) => {
    if (operatorId === undefined) return;
    // A refusal is reported by onError.
    await create.mutateAsync({ values, by: operatorId }).catch(() => undefined);
  });

  const testId = (part: string) => `keyword-form-${part}`;
  return (
    <form onSubmit={(event) => void submit(event)} noValidate data-testid={testId('form')}>
      <OperatorFieldset disabled={operatorId === undefined}>
        <Stack gap="3">
          <Field.Root invalid={!!errors.keyword} required>
            <Field.Label>{copy.adminKeyword}</Field.Label>
            <Input
              autoComplete="off"
              maxLength={INTEREST_KEYWORD_MAX * 2}
              data-testid={testId('keyword')}
              {...register('keyword')}
            />
            <Field.ErrorText>{errors.keyword?.message}</Field.ErrorText>
          </Field.Root>
          <CategoryField register={register('categoryId')} options={options} testId={testId} />
          <Button
            type="submit"
            size="sm"
            alignSelf="flex-start"
            loading={isSubmitting}
            disabled={operatorId === undefined}
            data-testid={testId('submit')}
          >
            {copy.adminCollectionAdd}
          </Button>
        </Stack>
      </OperatorFieldset>
    </form>
  );
}
