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
  MARKET_LONG_DELAY_DAYS_MAX,
  MARKET_LONG_DELAY_DAYS_MIN,
  type MarketRuleItems,
  type MarketSource,
  type SeriesIdea,
  type SeriesRule,
  type SeriesSummary,
  THEME_NAME_MAX,
} from '@buddha/shared';
import { useForm, type UseFormReturn, useWatch } from 'react-hook-form';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import type { useAdminThemes } from '@/hooks/use-admin-themes';
import type { SeriesWrite } from '@/hooks/use-admin-series';
import { calendarSourceLabel } from '@/lib/admin-calendar';
import type { AdminAllowedSource, Category } from '@/lib/api';
import { groupCategories } from '@/lib/category-tree';
import { backgroundLinksOf, backgroundLinksText, type MarketFormValues } from '@/lib/market-form';
import { refreshFailed } from '@/lib/query-client';
import { MarketSourcesField } from '../markets/market-sources-field';
import { SeriesAlert, SeriesRefreshWarning, writeError } from './access';
import { labels } from './series-copy';

/** The rule's inputs in the market form's order, around the fallback sources. */
const RULE_FIELDS = {
  title: { label: labels.title },
  description: { label: copy.adminMarketDescription, rows: 3 },
  backgroundLinks: {
    label: copy.adminMarketBackgroundLinks,
    rows: 3,
    hint: labels.linksHint,
  },
  yesExplanation: { label: copy.adminMarketYesExplanation, rows: 2 },
  noExplanation: { label: copy.adminMarketNoExplanation, rows: 2 },
  yesCondition: { label: copy.adminMarketYesCondition, rows: 3 },
  noCondition: { label: copy.adminMarketNoCondition, rows: 3 },
  sourceName: { label: labels.sourceName },
  sourceUrl: { label: labels.sourceUrl, hint: labels.sourceHint },
  fallbackCondition: { label: copy.adminMarketFallbackCondition, rows: 2 },
  judgementAsOf: {
    label: copy.adminMarketJudgementAsOf,
    rows: 2,
    hint: copy.adminMarketJudgementAsOfHint,
  },
  longDelayDays: {
    label: `${copy.adminMarketLongDelayDays} · ${copy.adminMarketLongDelayDaysSuffix}`,
  },
  delayHandling: {
    label: copy.adminMarketDelayHandling,
    rows: 3,
    hint: copy.adminMarketDelayHandlingHint,
  },
  tags: { label: copy.adminMarketTags, hint: labels.tagHint },
} as const;
type RuleField = keyof typeof RULE_FIELDS;

type Fields = Record<RuleField | 'name' | 'categoryId' | 'themeId' | 'sourceId', string> & {
  fallbackSources: MarketSource[];
};
const FIELD_LABELS: Readonly<Record<Exclude<keyof Fields, RuleField>, string>> = {
  name: labels.name,
  categoryId: copy.adminCollectionCategory,
  themeId: labels.theme,
  sourceId: labels.source,
  fallbackSources: copy.openItemFallbackSources,
};
const labelOf = (field: keyof Fields) =>
  field in RULE_FIELDS
    ? RULE_FIELDS[field as RuleField].label
    : FIELD_LABELS[field as Exclude<keyof Fields, RuleField>];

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
    description: rule?.description ?? '',
    backgroundLinks: backgroundLinksText(rule?.backgroundLinks ?? []),
    yesExplanation: rule?.yesExplanation ?? '',
    noExplanation: rule?.noExplanation ?? '',
    yesCondition: rule?.yesCondition ?? '',
    noCondition: rule?.noCondition ?? '',
    sourceName: rule?.primarySource.name ?? '',
    sourceUrl: rule?.primarySource.url ?? '',
    fallbackSources: rule?.fallbackSources ?? [],
    fallbackCondition: rule?.fallbackCondition ?? '',
    judgementAsOf: rule?.judgementAsOf ?? '',
    longDelayDays: rule ? String(rule.longDelayDays) : '',
    delayHandling: rule?.delayHandling ?? '',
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
      description: values.description,
      backgroundLinks: backgroundLinksOf(values.backgroundLinks),
      yesExplanation: values.yesExplanation,
      noExplanation: values.noExplanation,
      yesCondition: values.yesCondition,
      noCondition: values.noCondition,
      primarySource: { name: values.sourceName, url: values.sourceUrl },
      fallbackSources: values.fallbackSources,
      fallbackCondition: values.fallbackCondition,
      judgementAsOf: values.judgementAsOf,
      // A blank input reads as 0 days, which the schema refuses.
      longDelayDays: Number(values.longDelayDays),
      delayHandling: values.delayHandling,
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
  const form = useForm<Fields>({ defaultValues: defaults(options) });
  const {
    register,
    control,
    reset,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = form;
  const idea = options.kind === 'create' ? options.idea : undefined;
  const themes = options.kind === 'create' ? options.themes : null;
  const category = useWatch({ control, name: 'categoryId' });
  const hasFallback = useWatch({ control, name: 'fallbackSources' }).length > 0;
  const categoryId = idea?.suggestion.categoryId ?? Number(category);
  const available = sources.filter(
    (source) => !source.category || source.category.id === categoryId,
  );
  const submit = handleSubmit((values) => {
    if (idea?.unavailable) return;
    const source = available.find((source) => source.id === Number(values.sourceId));
    const parsed = seriesRuleBody(account, values, idea);
    if (!parsed.success || !source) {
      const invalid = new Set<keyof Fields>();
      for (const { path } of parsed.error?.issues ?? []) {
        const [key, index, part] = path[0] === 'rule' ? path.slice(1) : path;
        if (key === 'fallbackSources' && typeof index === 'number') {
          invalid.add(key);
          if (part === 'url') setError(`${key}.${index}.url`, { message: labels.invalidSourceUrl });
          else setError(`${key}.${index}.name`, { message: labels.invalidSourceName });
          continue;
        }
        const field =
          key === 'primarySource' ? (index === 'url' ? 'sourceUrl' : 'sourceName') : key;
        if (typeof field !== 'string' || !Object.hasOwn(values, field)) continue;
        invalid.add(field as keyof Fields);
        setError(field as keyof Fields, { type: 'invalid' });
      }
      if (!source) {
        invalid.add('sourceId');
        setError('sourceId', { type: 'invalid' });
      }
      setError('root', { message: labels.invalidRule([...invalid].map(labelOf).join(', ')) });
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

  const field = (key: RuleField) => {
    const { label, rows, hint }: { label: string; rows?: number; hint?: string } = RULE_FIELDS[key];
    return (
      <Field.Root key={key} required invalid={!!errors[key]}>
        <Field.Label>{label}</Field.Label>
        {rows ? (
          <Textarea rows={rows} data-testid={`series-${key}`} {...register(key)} />
        ) : key === 'longDelayDays' ? (
          <Input
            type="number"
            inputMode="numeric"
            min={MARKET_LONG_DELAY_DAYS_MIN}
            max={MARKET_LONG_DELAY_DAYS_MAX}
            step={1}
            data-testid={`series-${key}`}
            {...register(key)}
          />
        ) : (
          <Input data-testid={`series-${key}`} {...register(key)} />
        )}
        {hint && <Field.HelperText>{hint}</Field.HelperText>}
      </Field.Root>
    );
  };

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
          {field('title')}
          <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
            {(
              [
                'description',
                'backgroundLinks',
                'yesExplanation',
                'noExplanation',
                'yesCondition',
                'noCondition',
                'sourceName',
                'sourceUrl',
              ] as const
            ).map(field)}
          </SimpleGrid>
          <MarketSourcesField
            // It reads and writes only `fallbackSources` and `fallbackCondition`, which both
            // forms hold.
            form={form as unknown as UseFormReturn<MarketFormValues>}
            disabled={save.isPending}
          />
          {hasFallback && field('fallbackCondition')}
          <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
            {(['judgementAsOf', 'delayHandling', 'longDelayDays', 'tags'] as const).map(field)}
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

/** What a rule says, of a template, a rendered draft or a market. */
export type RuleView = Pick<SeriesRule, 'title' | 'tags'> & Omit<MarketRuleItems, 'eventDeadline'>;

export function RuleSummary({ rule }: { rule: RuleView }) {
  const source = (value: MarketSource | null) => (value ? `${value.name} · ${value.url}` : '');
  const rows: [label: string, value: string | null | undefined][] = [
    [copy.adminMarketDescription, rule.description],
    [copy.adminMarketBackgroundLinks, backgroundLinksText(rule.backgroundLinks)],
    [copy.adminMarketYesExplanation, rule.yesExplanation],
    [copy.adminMarketNoExplanation, rule.noExplanation],
    [copy.adminMarketYesCondition, rule.yesCondition],
    [copy.adminMarketNoCondition, rule.noCondition],
    [copy.adminMarketPrimarySource, source(rule.primarySource)],
    [copy.openItemFallbackSources, rule.fallbackSources.map(source).join('\n')],
    ...(rule.fallbackSources.length
      ? [[copy.adminMarketFallbackCondition, rule.fallbackCondition] satisfies [string, string]]
      : []),
    [copy.adminMarketJudgementAsOf, rule.judgementAsOf],
    [
      copy.adminMarketLongDelayDays,
      rule.longDelayDays === null
        ? null
        : `${rule.longDelayDays}${copy.adminMarketLongDelayDaysSuffix}`,
    ],
    [copy.adminMarketDelayHandling, rule.delayHandling],
    [copy.adminMarketTags, rule.tags.join(', ')],
  ];
  return (
    <Stack gap="1" fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere">
      <Text fontWeight="semibold">{rule.title}</Text>
      {rows.map(([label, value]) => (
        <Text key={label}>
          {label} · {value || '—'}
        </Text>
      ))}
    </Stack>
  );
}
