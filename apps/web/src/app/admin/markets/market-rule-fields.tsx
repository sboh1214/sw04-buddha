'use client';

import { Field, Fieldset, HStack, Input, Text, Textarea } from '@chakra-ui/react';
import { MARKET_LONG_DELAY_DAYS_MAX, MARKET_LONG_DELAY_DAYS_MIN } from '@buddha/shared';
import { type UseFormReturn } from 'react-hook-form';
import { copy } from '@/copy';
import { voidPayoutText } from '@/lib/market-detail';
import { type MarketFormValues, timeRuleDeps } from '@/lib/market-form';
import { MarketSourcesField } from './market-sources-field';

interface MarketRuleFieldsProps {
  form: UseFormReturn<MarketFormValues>;
  /** Every input; true unless a draft's edit or a supplement's form (design 3.4, #80). */
  disabled: boolean;
  /**
   * The group's hint: by default the draft's (blank items save, 검수 제출 needs them all); the 규칙
   * 보충 form passes its own, and an open market's edit, whose items are off, none (`null`).
   */
  hint?: string | null;
}

/** The same for every market: computed once, not per keystroke. */
const VOID_PAYOUT = voidPayoutText();

/**
 * 규칙 항목 (#23, ADR-0097; ADR-0093 decision 2 #172 items 7–10): the market form's group after the
 * question, one input per rule item in OPEN_ITEMS order — 배경 (the market's `description`) and its
 * 근거 링크 (#401, ADR-0222: one address a line), the YES and NO 쉬운 설명 (#400, ADR-0221), the YES and NO
 * conditions, the event deadline (KST, whole minutes, as 마감), the primary source's name and
 * address, the fallbacks (`MarketSourcesField`), the switch condition, 판정 기준 시점 (#400), the
 * long-delay deadline in days and 취소·연기·자료 미발표 처리 (M15-D13). A draft saves with any of them blank;
 * the draft's notice names what 검수 제출 still needs (#400's three and #401's links only on a draft
 * the form made, M15-D40). After the open they change by a supplement alone (#80, ADR-0101): the
 * edit form draws them off, and the 규칙 보충 form draws them again, where an item the market had may
 * not be emptied (`supplementFormSchema`, the API's RULES_REQUIRED).
 *
 * The switch condition shows only while there is a fallback to switch to (#172 item 9) — and while
 * it still holds text another writer left with no fallback, so the refusal of that has an input to
 * be fixed in. Under 취소·연기·자료 미발표 처리 stand 조기 결과 공개 and the VOID payout, read-only:
 * each one rule for every market, never written per market (M15-D13; #173 item 9, ADR-0093 result
 * 1).
 */
export function MarketRuleFields({
  form,
  disabled,
  hint = copy.adminMarketRuleItemsHint,
}: MarketRuleFieldsProps) {
  const {
    register,
    watch,
    formState: { errors },
  } = form;
  const showCondition =
    watch('fallbackSources').length > 0 || watch('fallbackCondition').trim() !== '';

  return (
    <Fieldset.Root disabled={disabled} data-testid="market-rule-items">
      <Fieldset.Legend fontWeight="semibold">{copy.adminMarketRuleItems}</Fieldset.Legend>
      {hint !== null && (
        <Fieldset.HelperText data-testid="market-rule-items-hint">{hint}</Fieldset.HelperText>
      )}
      <Fieldset.Content gap="3" mt="2">
        <Field.Root invalid={!!errors.description}>
          <Field.Label>{copy.adminMarketDescription}</Field.Label>
          <Textarea rows={3} data-testid="market-description" {...register('description')} />
          <Field.ErrorText>{errors.description?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.backgroundLinks}>
          <Field.Label>{copy.adminMarketBackgroundLinks}</Field.Label>
          <Textarea
            rows={2}
            data-testid="market-background-links"
            placeholder={copy.adminMarketBackgroundLinksPlaceholder}
            {...register('backgroundLinks')}
          />
          <Field.HelperText>{copy.adminMarketBackgroundLinksHint}</Field.HelperText>
          <Field.ErrorText>{errors.backgroundLinks?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.yesExplanation}>
          <Field.Label>{copy.adminMarketYesExplanation}</Field.Label>
          <Textarea rows={2} data-testid="market-yes-explanation" {...register('yesExplanation')} />
          <Field.HelperText>{copy.adminMarketExplanationHint}</Field.HelperText>
          <Field.ErrorText>{errors.yesExplanation?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.noExplanation}>
          <Field.Label>{copy.adminMarketNoExplanation}</Field.Label>
          <Textarea rows={2} data-testid="market-no-explanation" {...register('noExplanation')} />
          <Field.ErrorText>{errors.noExplanation?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.yesCondition}>
          <Field.Label>{copy.adminMarketYesCondition}</Field.Label>
          <Textarea rows={3} data-testid="market-yes-condition" {...register('yesCondition')} />
          <Field.ErrorText>{errors.yesCondition?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.noCondition}>
          <Field.Label>{copy.adminMarketNoCondition}</Field.Label>
          <Textarea rows={3} data-testid="market-no-condition" {...register('noCondition')} />
          <Field.HelperText>{copy.adminMarketNoConditionHint}</Field.HelperText>
          <Field.ErrorText>{errors.noCondition?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.eventDeadline} maxW="56">
          <Field.Label>{copy.adminMarketEventDeadline}</Field.Label>
          <Input
            type="datetime-local"
            data-testid="market-event-deadline"
            // 사건 기한 ≤ 예정 판정 (#22): a change re-checks the judgement's input after a submit.
            {...register('eventDeadline', { deps: timeRuleDeps('eventDeadline') })}
          />
          <Field.ErrorText>{errors.eventDeadline?.message}</Field.ErrorText>
        </Field.Root>

        {/* A nested Fieldset.Root resets Chakra's disabled context: pass it on, or the inputs
            stay natively disabled by the outer fieldset but are drawn as if editable. */}
        <Fieldset.Root disabled={disabled}>
          <Fieldset.Legend fontSize="sm" fontWeight="medium">
            {copy.adminMarketPrimarySource}
          </Fieldset.Legend>
          <HStack gap="2" align="start" flexWrap="wrap" mt="1.5">
            <Field.Root invalid={!!errors.primarySourceName} flex="1" minW="40">
              <Field.Label>{copy.adminMarketSourceName}</Field.Label>
              <Input
                autoComplete="off"
                data-testid="market-primary-source-name"
                {...register('primarySourceName')}
              />
              <Field.ErrorText>{errors.primarySourceName?.message}</Field.ErrorText>
            </Field.Root>
            <Field.Root invalid={!!errors.primarySourceUrl} flex="2" minW="56">
              <Field.Label>{copy.adminMarketSourceUrl}</Field.Label>
              <Input
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder={copy.adminMarketSourceUrlPlaceholder}
                data-testid="market-primary-source-url"
                {...register('primarySourceUrl')}
              />
              <Field.ErrorText>{errors.primarySourceUrl?.message}</Field.ErrorText>
            </Field.Root>
          </HStack>
        </Fieldset.Root>

        <MarketSourcesField form={form} disabled={disabled} />

        {showCondition && (
          <Field.Root invalid={!!errors.fallbackCondition}>
            <Field.Label>{copy.adminMarketFallbackCondition}</Field.Label>
            <Textarea
              rows={2}
              data-testid="market-fallback-condition"
              {...register('fallbackCondition')}
            />
            <Field.ErrorText>{errors.fallbackCondition?.message}</Field.ErrorText>
          </Field.Root>
        )}

        <Field.Root invalid={!!errors.judgementAsOf}>
          <Field.Label>{copy.adminMarketJudgementAsOf}</Field.Label>
          <Textarea rows={2} data-testid="market-judgement-as-of" {...register('judgementAsOf')} />
          <Field.HelperText>{copy.adminMarketJudgementAsOfHint}</Field.HelperText>
          <Field.ErrorText>{errors.judgementAsOf?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.longDelayDays}>
          <Field.Label>{copy.adminMarketLongDelayDays}</Field.Label>
          <HStack gap="2">
            <Input
              type="number"
              inputMode="numeric"
              min={MARKET_LONG_DELAY_DAYS_MIN}
              max={MARKET_LONG_DELAY_DAYS_MAX}
              step={1}
              w="24"
              data-testid="market-long-delay-days"
              {...register('longDelayDays')}
            />
            <Text fontSize="sm" color="fg.muted">
              {copy.adminMarketLongDelayDaysSuffix}
            </Text>
          </HStack>
          <Field.ErrorText>{errors.longDelayDays?.message}</Field.ErrorText>
        </Field.Root>

        <Field.Root invalid={!!errors.delayHandling}>
          <Field.Label>{copy.adminMarketDelayHandling}</Field.Label>
          <Textarea rows={4} data-testid="market-delay-handling" {...register('delayHandling')} />
          <Field.HelperText>{copy.adminMarketDelayHandlingHint}</Field.HelperText>
          <Field.ErrorText>{errors.delayHandling?.message}</Field.ErrorText>
          <Text fontSize="sm" color="fg.muted" data-testid="market-early-result">
            <Text as="span" fontWeight="medium">
              {copy.rulesEarlyResult}
            </Text>{' '}
            {copy.rulesEarlyResultText}
          </Text>
          <Text fontSize="sm" color="fg.muted" data-testid="market-void-payout">
            <Text as="span" fontWeight="medium">
              {copy.rulesVoidPayout}
            </Text>{' '}
            {VOID_PAYOUT}
          </Text>
        </Field.Root>
      </Fieldset.Content>
    </Fieldset.Root>
  );
}
