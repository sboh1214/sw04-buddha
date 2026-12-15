'use client';

import {
  Alert,
  Button,
  Field,
  HStack,
  Input,
  NativeSelect,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react';
import {
  createSeriesBodySchema,
  feedUrlOnDomain,
  type SeriesIdea,
  type SeriesRule,
  type SeriesSummary,
  THEME_NAME_MAX,
} from '@buddha/shared';
import { useForm, useWatch } from 'react-hook-form';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import type { useAdminThemes } from '@/hooks/use-admin-themes';
import type { SeriesWrite } from '@/hooks/use-admin-series';
import { calendarSourceLabel } from '@/lib/admin-calendar';
import type { AdminAllowedSource, Category } from '@/lib/api';
import { groupCategories } from '@/lib/category-tree';
import { refreshFailed } from '@/lib/query-client';
import { SeriesAlert, SeriesRefreshWarning, writeError } from './access';
import { labels } from './series-copy';

const textFields = [
  'title',
  'yesCondition',
  'noCondition',
  'sourceName',
  'sourceUrl',
  'tags',
] as const;

type Fields = Record<
  (typeof textFields)[number] | 'name' | 'categoryId' | 'themeId' | 'sourceId',
  string
>;
type Options =
  | {
      kind: 'create';
      themes: ReturnType<typeof useAdminThemes>;
      categories: Category[];
      idea?: {
        id: string;
        suggestion: SeriesIdea;
        themeId: string | null;
        themeName: string | null;
        unavailable: boolean;
        categoryName: string;
        cancel: () => void;
      };
    }
  | { kind: 'edit'; series: SeriesSummary; rule: SeriesRule; cancel: () => void };

function defaults(options: Options): Fields {
  const series = options.kind === 'edit' ? options.series : null;
  const idea = options.kind === 'create' ? options.idea : undefined;
  const rule = options.kind === 'edit' ? options.rule : null;
  return {
    name: series?.name ?? idea?.suggestion.name ?? '',
    categoryId: String(series?.categoryId ?? idea?.suggestion.categoryId ?? ''),
    sourceId: series ? String(series.sourceId) : '',
    themeId: series?.themeId ?? idea?.themeId ?? '',
    title: rule?.title ?? idea?.suggestion.question ?? '',
    yesCondition: rule?.yesCondition ?? '',
    noCondition: rule?.noCondition ?? '',
    sourceName: rule?.primarySource.name ?? '',
    sourceUrl: rule?.primarySource.url ?? '',
    tags: rule?.tags.join(', ') ?? '',
  };
}

export function seriesRuleBody(
  account: string,
  values: Fields,
  idea?: { id: string; suggestion: SeriesIdea; themeId: string | null },
) {
  return createSeriesBodySchema.safeParse({
    expectedAccountId: account,
    ...(idea && { ideaId: idea.id }),
    categoryId: idea?.suggestion.categoryId ?? Number(values.categoryId),
    themeId: idea?.themeId ?? values.themeId,
    sourceId: Number(values.sourceId),
    name: values.name,
    rule: {
      title: values.title,
      yesCondition: values.yesCondition,
      noCondition: values.noCondition,
      primarySource: { name: values.sourceName, url: values.sourceUrl },
      tags: values.tags.split(',').filter((tag) => tag.trim()),
    },
  });
}

export function RuleForm({
  options,
  sources,
  account,
  save,
}: {
  options: Options;
  sources: AdminAllowedSource[];
  account: string;
  save: SeriesWrite;
}) {
  const {
    register,
    control,
    reset,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = useForm<Fields>({ defaultValues: defaults(options) });
  const idea = options.kind === 'create' ? options.idea : undefined;
  const themes = options.kind === 'create' ? options.themes : null;
  const category = useWatch({ control, name: 'categoryId' });
  const categoryId = idea?.suggestion.categoryId ?? Number(category);
  const available = sources.filter(
    (source) => !source.category || source.category.id === categoryId,
  );
  const submit = handleSubmit((values) => {
    if (idea?.unavailable) return;
    const source = available.find((source) => source.id === Number(values.sourceId));
    const parsed = seriesRuleBody(account, values, idea);
    if (!parsed.success || !source) {
      for (const { path } of parsed.error?.issues ?? []) {
        const key = path[0] === 'rule' ? path[1] : path[0];
        const field =
          key === 'primarySource' ? (path[2] === 'url' ? 'sourceUrl' : 'sourceName') : key;
        if (typeof field === 'string' && Object.hasOwn(values, field))
          setError(field as keyof Fields, { type: 'invalid' });
      }
      setError('root', { message: labels.invalidRule });
      return;
    }
    if (!feedUrlOnDomain(parsed.data.rule.primarySource.url, source.domain)) {
      setError('sourceUrl', { type: 'domain' });
      setError('root', { message: labels.sourceHint });
      return;
    }
    if (options.kind === 'create') {
      save.mutate(
        { kind: 'create', body: parsed.data },
        {
          onSuccess: () => {
            if (idea) idea.cancel();
            else reset(defaults(options));
            toaster.create({ type: 'success', title: labels.created });
          },
        },
      );
    } else {
      save.mutate({
        kind: 'rule',
        id: options.series.id,
        body: {
          expectedAccountId: account,
          expectedRevision: options.series.revision,
          rule: parsed.data.rule,
        },
      });
    }
  });

  return (
    <form noValidate onSubmit={(e) => void submit(e)}>
      <OperatorFieldset disabled={save.isPending}>
        <Stack gap="4">
          {options.kind === 'create' && themes && (
            <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
              <Field.Root required invalid={!!errors.name}>
                <Field.Label>{labels.name}</Field.Label>
                <Input {...register('name')} data-testid="series-name" maxLength={THEME_NAME_MAX} />
              </Field.Root>
              <Field.Root required invalid={!!errors.categoryId} disabled={!!idea}>
                <Field.Label>{copy.adminCollectionCategory}</Field.Label>
                {idea ? (
                  <Text data-testid="series-categoryId" overflowWrap="anywhere">
                    {idea.categoryName}
                  </Text>
                ) : (
                  <NativeSelect.Root>
                    <NativeSelect.Field
                      data-testid="series-categoryId"
                      {...register('categoryId', { onChange: () => setValue('sourceId', '') })}
                    >
                      <option value="">{labels.select}</option>
                      {groupCategories(options.categories).map(({ category, children }) =>
                        children.length ? (
                          <optgroup key={category.id} label={category.nameKo}>
                            {children.map((child) => (
                              <option key={child.id} value={child.id}>
                                {child.nameKo}
                              </option>
                            ))}
                          </optgroup>
                        ) : (
                          <option key={category.id} value={category.id}>
                            {category.nameKo}
                          </option>
                        ),
                      )}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                )}
              </Field.Root>
              {idea?.themeId ? (
                <Field.Root>
                  <Field.Label>{labels.theme}</Field.Label>
                  <Text overflowWrap="anywhere">{idea.themeName}</Text>
                </Field.Root>
              ) : (
                <Field.Root required invalid={!!errors.themeId} disabled={!themes.data}>
                  <Field.Label>{labels.theme}</Field.Label>
                  {themes.isLoadingError && (
                    <Alert.Root status="error" role="alert">
                      <Alert.Indicator />
                      <Alert.Description>{copy.errUnknown}</Alert.Description>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void themes.refetch()}
                      >
                        {copy.retry}
                      </Button>
                    </Alert.Root>
                  )}
                  {refreshFailed(themes) && (
                    <SeriesRefreshWarning retry={() => void themes.refetch()} />
                  )}
                  <NativeSelect.Root>
                    <NativeSelect.Field {...register('themeId')} data-testid="series-themeId">
                      <option value="">{labels.select}</option>
                      {themes.data?.pages
                        .flatMap((page) => page.items)
                        .map((theme) => (
                          <option key={theme.id} value={theme.id}>
                            {theme.name} · {theme.slug}
                          </option>
                        ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                  {themes.hasNextPage && (
                    <>
                      <LoadMoreFailed
                        list={themes}
                        message={copy.errUnknown}
                        data-testid="series-themes-more-failed"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid="series-themes-more"
                        onClick={() => void themes.fetchNextPage()}
                        loading={themes.isFetchingNextPage}
                      >
                        {copy.loadMore}
                      </Button>
                    </>
                  )}
                </Field.Root>
              )}
              <Field.Root required invalid={!!errors.sourceId}>
                <Field.Label>{labels.source}</Field.Label>
                <NativeSelect.Root>
                  <NativeSelect.Field {...register('sourceId')} data-testid="series-sourceId">
                    <option value="">{labels.select}</option>
                    {available.map((source) => (
                      <option key={source.id} value={source.id}>
                        {calendarSourceLabel(source)}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              </Field.Root>
            </SimpleGrid>
          )}
          <Text fontSize="sm" color="fg.muted">
            {labels.template}
          </Text>
          <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
            {textFields.map((key) => (
              <Field.Root key={key} required={key !== 'tags'} invalid={!!errors[key]}>
                <Field.Label>{labels[key]}</Field.Label>
                {key === 'yesCondition' || key === 'noCondition' ? (
                  <Textarea rows={3} data-testid={`series-${key}`} {...register(key)} />
                ) : (
                  <Input data-testid={`series-${key}`} {...register(key)} />
                )}
                {key === 'tags' && <Field.HelperText>{labels.tagHint}</Field.HelperText>}
                {key === 'sourceUrl' && <Field.HelperText>{labels.sourceHint}</Field.HelperText>}
              </Field.Root>
            ))}
          </SimpleGrid>
          {errors.root?.message ? (
            <SeriesAlert message={errors.root.message} />
          ) : (
            save.isError && <SeriesAlert message={writeError(save.error)} />
          )}
          <HStack>
            <Button
              size="sm"
              type="submit"
              loading={save.isPending}
              disabled={idea?.unavailable || (themes !== null && !idea?.themeId && !themes.data)}
              data-testid={options.kind === 'create' ? 'series-create' : 'series-save-rule'}
            >
              {options.kind === 'create' ? labels.create : labels.saveRule}
            </Button>
            {(options.kind === 'edit' || idea) && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={options.kind === 'edit' ? options.cancel : idea?.cancel}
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

export function RuleSummary({
  rule,
}: {
  rule: Omit<SeriesRule, 'primarySource'> & { primarySource: SeriesRule['primarySource'] | null };
}) {
  return (
    <Stack gap="1" fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere">
      <Text fontWeight="semibold">{rule.title}</Text>
      <Text>
        {labels.yesCondition} · {rule.yesCondition}
      </Text>
      <Text>
        {labels.noCondition} · {rule.noCondition}
      </Text>
      <Text>
        {copy.adminMarketPrimarySource} ·{' '}
        {rule.primarySource ? `${rule.primarySource.name} · ${rule.primarySource.url}` : '—'}
      </Text>
      <Text>
        {labels.tags} · {rule.tags.join(', ') || '—'}
      </Text>
    </Stack>
  );
}
