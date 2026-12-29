'use client';

import { Button, Field, HStack, SimpleGrid, Stack, Text, Textarea } from '@chakra-ui/react';
import {
  APPROVAL_REASON_MAX_LENGTH,
  changedRuleItems,
  renderSeriesDraft,
  reviewSeriesChangeBodySchema,
  type MarketRuleItems,
  type SeriesDetail,
  type SeriesDraft,
  type SeriesOccurrence,
  type SeriesRule,
} from '@buddha/shared';
import { useState } from 'react';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { copy } from '@/copy';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import type { SeriesWrite, useSeriesMarket } from '@/hooks/use-admin-series';
import { sameTags } from '@/lib/market-form';
import { SeriesAlert, SeriesReads, writeError } from '../access';
import { RuleSummary } from '../rule';
import { labels } from '../series-copy';

export function renderVersion(
  detail: SeriesDetail,
  period: SeriesOccurrence,
  version = period.ruleVersion,
) {
  const rule = detail.versions.find((entry) => entry.version === version)?.rule;
  if (!rule) return null;
  try {
    return renderSeriesDraft(rule, detail.series.categoryId, period);
  } catch {
    return null;
  }
}

type Current = MarketRuleItems & Pick<SeriesRule, 'title' | 'tags'>;

// Match applySeriesRuleIn. Unchanged template fields keep the live draft's edits,
// while an earlier edit to a changed field prevents applying the proposal.
export function previewChanges(original: SeriesDraft, proposed: SeriesDraft, current: Current) {
  const edited = changedRuleItems(original, current);
  const changed = changedRuleItems(original, proposed);
  let conflict = changed.some((item) => edited.includes(item));
  const next = { ...current };
  for (const item of changed) Object.assign(next, { [item]: proposed[item] });
  if (original.title !== proposed.title) {
    if (current.title !== original.title) conflict = true;
    next.title = proposed.title;
  }
  if (!sameTags(original.tags, proposed.tags)) {
    if (!sameTags(current.tags, original.tags)) conflict = true;
    next.tags = proposed.tags;
  }
  return { conflict, next };
}

export function Review({
  account,
  period,
  market,
  detail,
  save,
  cancel,
}: {
  account: string;
  period: SeriesOccurrence;
  market: ReturnType<typeof useSeriesMarket>;
  detail: SeriesDetail;
  save: SeriesWrite;
  cancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const { marketId, pendingRuleVersion, pendingContentVersion } = period;
  if (!marketId || !pendingRuleVersion || !pendingContentVersion) return null;
  const before = renderVersion(detail, period);
  const proposed = renderVersion(detail, period, pendingRuleVersion);
  const current = market.data;
  const preview = before && proposed && current && previewChanges(before, proposed, current);
  const blocked =
    !preview ||
    preview.conflict ||
    current?.status !== 'draft' ||
    current.review.contentVersion.version !== pendingContentVersion;
  const body = reviewSeriesChangeBodySchema.safeParse({
    expectedAccountId: account,
    expectedRevision: detail.series.revision,
    expectedContentVersion: pendingContentVersion,
    reason,
    action: 'apply',
  });
  const submit = (action: 'apply' | 'reject') => {
    if (body.success && (action === 'reject' || !blocked))
      save.mutate({
        kind: 'review',
        id: detail.series.id,
        occurrenceId: period.id,
        marketId,
        body: { ...body.data, action },
      });
  };
  return (
    <OperatorFieldset disabled={save.isPending}>
      <Stack gap="3">
        <SeriesReads account={account} queries={[[adminMarketKey(marketId), market]]}>
          {current && (
            <Stack gap="3">
              <SimpleGrid columns={{ base: 1, lg: 2 }} gap="4">
                <Stack>
                  <Text fontWeight="semibold">{labels.current}</Text>
                  <RuleSummary rule={current} />
                </Stack>
                {preview && (
                  <Stack>
                    <Text fontWeight="semibold">
                      {labels.proposed} · {labels.version(pendingRuleVersion)}
                    </Text>
                    <RuleSummary rule={preview.next} />
                  </Stack>
                )}
              </SimpleGrid>
              {blocked && (
                <Text role="status" color="fg.error">
                  {labels.changed}
                </Text>
              )}
              <Field.Root required invalid={!!reason && !body.success}>
                <Field.Label>{labels.reason}</Field.Label>
                <Textarea
                  data-testid="series-reason"
                  value={reason}
                  maxLength={APPROVAL_REASON_MAX_LENGTH}
                  onChange={(e) => setReason(e.target.value)}
                />
                <Field.ErrorText>{labels.invalidReason}</Field.ErrorText>
              </Field.Root>
              {save.isError && <SeriesAlert message={writeError(save.error)} />}
              <HStack flexWrap="wrap">
                <Button
                  size="sm"
                  data-testid="series-apply"
                  disabled={blocked || !body.success || market.isFetching}
                  onClick={() => submit('apply')}
                >
                  {labels.apply}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="series-reject"
                  disabled={!body.success || market.isFetching}
                  onClick={() => submit('reject')}
                >
                  {labels.reject}
                </Button>
              </HStack>
            </Stack>
          )}
        </SeriesReads>
        <Button size="sm" alignSelf="start" variant="ghost" onClick={cancel}>
          {copy.cancel}
        </Button>
      </Stack>
    </OperatorFieldset>
  );
}
