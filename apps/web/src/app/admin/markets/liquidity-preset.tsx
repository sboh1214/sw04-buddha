'use client';

import { Button, Field, Link, NativeSelect, Stack, Text } from '@chakra-ui/react';
import type { LiquidityPreset, LiquidityPresetPin, MarketLiquiditySettings } from '@buddha/shared';
import NextLink from 'next/link';
import type { Dispatch, SetStateAction } from 'react';
import { copy } from '@/copy';
import type { usePresetSelection } from '@/hooks/use-liquidity-presets';
import { presetDifferences } from '@/lib/liquidity-presets';
import {
  type LiquidityInitialForm,
  liquidityInitialForm,
  LIQUIDITY_LABEL,
  supplyCapsText,
  trialCapText,
} from '@/lib/market-liquidity';

export function presetLabel({ name, version }: Pick<LiquidityPreset, 'name' | 'version'>) {
  return `${name} · ${copy.marketLiquidityVersion} ${version}`;
}

/** `labelled`: in a row already named 프리셋, so it says only the preset, in the row's own size. */
export function PresetRecord({
  preset,
  testId,
  reason,
  labelled = false,
}: {
  preset: LiquidityPresetPin;
  testId: string;
  reason?: string;
  labelled?: boolean;
}) {
  return (
    <Stack
      gap="1"
      fontSize={labelled ? 'inherit' : 'sm'}
      overflowWrap="anywhere"
      data-testid={testId}
    >
      <Text>
        {!labelled && `${copy.liquidityPreset} · `}
        {presetLabel(preset)}
      </Text>
      {preset.deviated && (
        <>
          <Text color="fg.warning" fontWeight="medium" data-testid={`${testId}-warning`}>
            {copy.liquidityPresetWarning}
          </Text>
          {reason && (
            <Text whiteSpace="pre-wrap">
              {copy.marketLiquidityReason} · {reason}
            </Text>
          )}
        </>
      )}
    </Stack>
  );
}

/** A failed status read must be recoverable even after choosing another
 * preset or losing a pinned revision. Changing the pin manually keeps edits
 * but never carries labels or values over from an unread standard. */
export function PresetDefaultsRecovery({
  defaults,
  selection,
  hasForm,
  setForm,
  disabled,
}: {
  defaults: { isError: boolean; isFetching: boolean; refetch: () => Promise<unknown> };
  selection: ReturnType<typeof usePresetSelection>;
  hasForm: boolean;
  setForm: Dispatch<SetStateAction<LiquidityInitialForm | null>>;
  disabled: boolean;
}) {
  const standard = selection.choices.find((row) => row.standard);
  return (
    <Stack gap="2" data-testid="market-liquidity-defaults-loading">
      <Text role={defaults.isError ? 'alert' : undefined}>
        {defaults.isError
          ? copy.marketLiquidityDefaultsFailed
          : copy.marketLiquidityDefaultsLoading}
      </Text>
      {defaults.isError && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled || defaults.isFetching}
          data-testid="market-liquidity-defaults-retry"
          onClick={() => void defaults.refetch()}
        >
          {copy.retry}
        </Button>
      )}
      {(!hasForm || (standard && !selection.selected?.standard)) && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          data-testid="market-liquidity-defaults-manual"
          onClick={() => {
            if (standard) selection.pick(standard);
            setForm((old) =>
              old ? { text: old.text, sources: {} } : liquidityInitialForm(null, []),
            );
          }}
        >
          {hasForm ? copy.liquidityPresetKeepValues : copy.marketLiquidityDefaultsManual}
        </Button>
      )}
    </Stack>
  );
}

export function PresetSelector({
  selection,
  settings,
  disabled,
  standardDisabled = false,
  testId,
  apply,
}: {
  selection: ReturnType<typeof usePresetSelection>;
  settings: MarketLiquiditySettings | null;
  disabled: boolean;
  standardDisabled?: boolean;
  testId: string;
  apply: (row: LiquidityPreset) => void;
}) {
  const { choices, selected, pending, retry, refreshing, pick } = selection;
  const differences = presetDifferences(selected, settings);
  return (
    <Stack gap="2" fontSize="sm">
      <Field.Root required disabled={disabled || !choices.length}>
        <Field.Label>{copy.liquidityPreset}</Field.Label>
        <NativeSelect.Root>
          <NativeSelect.Field
            data-testid={testId}
            value={selected?.id ?? ''}
            onChange={(event) => {
              const row = choices.find((item) => item.id === event.target.value);
              if (!disabled && row && !(row.standard && standardDisabled)) {
                pick(row);
                apply(row);
              }
            }}
          >
            {!selected && (
              <option value="" disabled>
                {copy.liquidityPresetSelect}
              </option>
            )}
            {choices.map((row) => (
              <option key={row.id} value={row.id} disabled={row.standard && standardDisabled}>
                {presetLabel(row)}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        <Field.HelperText>{copy.liquidityPresetHint}</Field.HelperText>
      </Field.Root>
      {pending ? (
        <Text>{copy.liquidityPresetLoading}</Text>
      ) : !choices.length ? (
        <>
          <Text role="alert">{copy.liquidityPresetFailed}</Text>
          <Button
            type="button"
            size="sm"
            alignSelf="start"
            disabled={refreshing}
            onClick={() => void retry()}
          >
            {copy.retry}
          </Button>
        </>
      ) : !selected ? (
        <Text role="alert">{copy.liquidityPresetStale}</Text>
      ) : (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            alignSelf="start"
            disabled={disabled || (selected.standard && standardDisabled)}
            onClick={() => apply(selected)}
          >
            {copy.liquidityPresetApply}
          </Button>
          <Stack gap="1" data-testid={`${testId}-caps`}>
            <Text>
              {copy.marketLiquiditySupplyCaps} ·{' '}
              {supplyCapsText(
                selected.settings.supplyCaps,
                settings?.quantity ??
                  selected.settings.quantity ??
                  selected.settings.supplyCaps?.increaseQty ??
                  0,
              )}
            </Text>
            <Text>
              {copy.marketLiquidityTrialCap} · {trialCapText(selected.settings.trialCap)}
            </Text>
          </Stack>
          {differences.length > 0 && (
            <Text color="fg.warning" role="status" data-testid={`${testId}-warning`}>
              {copy.liquidityPresetChanged}{' '}
              {differences.map((field) => LIQUIDITY_LABEL[field]).join(' · ')}
            </Text>
          )}
        </>
      )}
      {choices.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          alignSelf="start"
          disabled={disabled || refreshing}
          data-testid={`${testId}-refresh`}
          onClick={() => void retry()}
        >
          {copy.liquidityPresetRefresh}
        </Button>
      )}
      <Link asChild alignSelf="start">
        <NextLink
          href="/admin/market-makers#liquidity-presets"
          target="_blank"
          rel="noopener noreferrer"
          prefetch={false}
        >
          {copy.liquidityPresetManage}
        </NextLink>
      </Link>
    </Stack>
  );
}
