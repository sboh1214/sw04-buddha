'use client';

import { Button, Card, Field, Heading, HStack, Input, Link, Stack, Text } from '@chakra-ui/react';
import type { LiquidityPreset } from '@buddha/shared';
import NextLink from 'next/link';
import { useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useLiquidityPresets, usePresetChange } from '@/hooks/use-liquidity-presets';
import { MakerControlOffline } from '@/hooks/use-market-maker-controls';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { isApiError, validationField } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { presetCapsText, presetChangeDraft, presetTexts } from '@/lib/liquidity-presets';
import { LIQUIDITY_FIELDS, LIQUIDITY_LABEL, trialCapText } from '@/lib/market-liquidity';
import { LiquidityFields } from '../markets/[id]/market-liquidity-panel';
import { ReasonField, ReviewDialogShell } from '../markets/[id]/market-review-dialogs';
import { presetLabel } from '../markets/liquidity-preset';

const CAP_FIELDS = {
  increaseQty: copy.makerSettingsIncreaseCap,
  decreaseQty: copy.makerSettingsDecreaseCap,
  trialCap: copy.marketLiquidityTrialCap,
} as const;

function VersionFacts({ preset, preview = false }: { preset: LiquidityPreset; preview?: boolean }) {
  const { settings } = preset;
  return (
    <Stack
      gap="1"
      fontSize="sm"
      overflowWrap="anywhere"
      data-testid={
        preview ? 'liquidity-preset-preview' : `liquidity-preset-${preset.id}-v${preset.version}`
      }
    >
      <Text fontWeight="medium">
        {presetLabel(preset)}
        {preset.createdAt && ` · ${formatKst(preset.createdAt)}`}
      </Text>
      <Text>
        {LIQUIDITY_FIELDS.map(
          (field) => `${LIQUIDITY_LABEL[field]} ${settings[field] ?? copy.liquidityPresetUnset}`,
        ).join(' · ')}
      </Text>
      <Text>
        {CAP_FIELDS.increaseQty} {settings.supplyCaps?.increaseQty ?? copy.liquidityPresetUnset} ·{' '}
        {CAP_FIELDS.decreaseQty} {settings.supplyCaps?.decreaseQty ?? copy.liquidityPresetUnset} ·{' '}
        {CAP_FIELDS.trialCap} {trialCapText(settings.trialCap)}
      </Text>
      {!preset.standard && preset.createdBy && (
        <Text>
          {copy.adminReleaseSettingChangeActor} · {preset.createdBy}
        </Text>
      )}
      <Text whiteSpace="pre-wrap">
        {copy.liquidityPresetReason} · {preset.reason}
      </Text>
    </Stack>
  );
}

const TITLE = {
  create: copy.liquidityPresetCreate,
  revise: copy.liquidityPresetRevise,
  archive: copy.liquidityPresetArchive,
};

function writeFailure(error: unknown) {
  if (!error) return null;
  if (error instanceof MakerControlOffline) return copy.makerControlOffline;
  if (isApiError(error, 'FORBIDDEN')) return copy.adminOnly;
  if (isApiError(error, 'UNAUTHENTICATED')) return copy.errUnauthenticated;
  if (isApiError(error, 'VALIDATION_ERROR')) {
    if (validationField(error) === 'name') return copy.liquidityPresetNameHint;
    if (validationField(error) === 'preset') return copy.liquidityPresetStale;
  }
  return copy.liquidityPresetWriteFailed;
}

interface Action {
  action: keyof typeof TITLE;
  base: LiquidityPreset;
}

function PresetDialog({
  operator,
  request,
  list,
  close,
}: {
  operator: string;
  request: Action;
  list: ReturnType<typeof useLiquidityPresets>;
  close: () => void;
}) {
  const { action, base } = request;
  const { heads, retry, refreshing } = list;
  const unavailable = !heads.some((row) => row.standard);
  const [name, setName] = useState('');
  const [text, setText] = useState(() => presetTexts(base.settings));
  const [capText, setCapText] = useState(() => presetCapsText(base.settings));
  const [reason, setReason] = useState('');
  const { draft, stale, nameError, capsInvalid, body, refusal } = presetChangeDraft({
    action,
    base,
    operator,
    heads,
    name,
    text,
    capText,
    reason,
  });
  const mutation = usePresetChange(
    () => {
      close();
      toaster.create({ type: 'success', title: copy.liquidityPresetSaved });
    },
    () => {
      close();
      toaster.create({ type: 'error', title: copy.sessionChanged });
    },
    (error) => {
      close();
      toaster.create({ type: 'error', title: writeFailure(error) ?? copy.adminOnly });
    },
  );
  const pending = mutation.isPending;
  return (
    <ReviewDialogShell
      testId="liquidity-preset-dialog"
      title={TITLE[action]}
      body={
        action === 'archive'
          ? copy.liquidityPresetArchiveHint
          : action === 'create'
            ? copy.liquidityPresetIntro
            : copy.liquidityPresetRevisionHint
      }
      confirmLabel={TITLE[action]}
      pending={pending}
      confirmDisabled={pending || unavailable || !body}
      refusal={unavailable ? copy.liquidityPresetFailed : (refusal ?? writeFailure(mutation.error))}
      onClose={close}
      onConfirm={() => {
        if (!pending && !unavailable && body) mutation.mutate(body);
      }}
    >
      {unavailable && (
        <Button
          type="button"
          size="sm"
          alignSelf="start"
          disabled={refreshing || pending}
          data-testid="liquidity-preset-dialog-retry"
          onClick={() => void retry()}
        >
          {copy.retry}
        </Button>
      )}
      {action === 'create' ? (
        <Field.Root required invalid={!!nameError && name !== ''}>
          <Field.Label>{copy.liquidityPresetName}</Field.Label>
          <Input
            data-testid="liquidity-preset-name"
            maxLength={64}
            disabled={pending}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Field.HelperText>{copy.liquidityPresetNameHint}</Field.HelperText>
          <Field.ErrorText>{nameError}</Field.ErrorText>
        </Field.Root>
      ) : (
        <VersionFacts preset={base} preview />
      )}
      {action !== 'archive' && (
        <>
          <Text fontSize="sm">{copy.marketLiquidityReference}</Text>
          <LiquidityFields
            text={text}
            disabled={pending || stale}
            onChange={(field, value) => setText({ ...text, [field]: value })}
            errorOf={(field) => draft.errors[field] ?? null}
          />
          <Text fontSize="sm">{copy.liquidityPresetCapsHint}</Text>
          {Object.entries(CAP_FIELDS).map(([field, label]) => (
            <Field.Root key={field} required>
              <Field.Label>{label}</Field.Label>
              <Input
                inputMode="numeric"
                data-testid={`liquidity-preset-${field}`}
                value={capText[field as keyof typeof capText]}
                disabled={pending || stale}
                onChange={(event) => setCapText({ ...capText, [field]: event.target.value })}
              />
            </Field.Root>
          ))}
          {capsInvalid && (
            <Text role="alert" color="fg.error">
              {copy.liquidityPresetCapsError}
            </Text>
          )}
        </>
      )}
      <ReasonField
        testId="liquidity-preset-reason"
        label={copy.liquidityPresetReason}
        hint={copy.liquidityPresetReasonHint}
        value={reason}
        onChange={setReason}
        error={reason ? draft.reasonError : null}
        disabled={pending || stale}
      />
    </ReviewDialogShell>
  );
}

export function LiquidityPresets() {
  const operator = useOperatorId();
  const [request, hold] = useHeldForOperator<Action>();
  const list = useLiquidityPresets();
  const { items, heads, pending, refreshing, retry, denied } = list;
  // Preserve the mounted editor while transport recovers. A refusal,
  // like a change of operator, permanently discards this request.
  if (denied && request) hold(null);
  if (list.accountDenied) return <Text role="alert">{copy.adminOnly}</Text>;
  const standard = heads.find((row) => row.standard);
  return (
    <Card.Root id="liquidity-presets" data-testid="liquidity-presets">
      <Card.Body gap="3">
        <HStack justify="space-between" flexWrap="wrap">
          <Heading as="h4" size="md">
            {copy.liquidityPresets}
          </Heading>
          <Button
            size="sm"
            data-testid="liquidity-preset-create"
            disabled={!standard || !operator}
            onClick={() => standard && hold({ action: 'create', base: standard })}
          >
            {copy.liquidityPresetCreate}
          </Button>
        </HStack>
        <Text fontSize="sm">{copy.liquidityPresetIntro}</Text>
        <HStack flexWrap="wrap">
          <Text fontSize="sm">{copy.liquidityPresetStandard}</Text>
          <Link asChild>
            <NextLink href="/admin/settings">{copy.adminReleaseSettings}</NextLink>
          </Link>
        </HStack>
        {pending ? (
          <Text>{copy.liquidityPresetLoading}</Text>
        ) : !standard ? (
          <>
            <Text role="alert">{copy.liquidityPresetFailed}</Text>
            <Button variant="outline" disabled={refreshing} onClick={() => void retry()}>
              {copy.retry}
            </Button>
          </>
        ) : (
          heads.map((head) => (
            <Stack
              key={head.id}
              gap="2"
              borderTopWidth="1px"
              pt="3"
              data-testid={`liquidity-preset-${head.id}`}
            >
              <HStack flexWrap="wrap" justify="space-between">
                <Heading as="h5" size="sm" overflowWrap="anywhere">
                  {presetLabel(head)}
                </Heading>
                {head.archived ? (
                  <Text>{copy.liquidityPresetArchived}</Text>
                ) : (
                  !head.standard && (
                    <HStack flexWrap="wrap">
                      {(['revise', 'archive'] as const).map((action) => (
                        <Button
                          key={action}
                          size="sm"
                          variant="outline"
                          disabled={!operator}
                          data-testid={`liquidity-preset-${action}-${head.id}`}
                          onClick={() => hold({ action, base: head })}
                        >
                          {TITLE[action]}
                        </Button>
                      ))}
                    </HStack>
                  )
                )}
              </HStack>
              <details>
                <summary>{copy.liquidityPresetHistory}</summary>
                <Stack gap="3" mt="3">
                  {items
                    .filter((row) => row.id === head.id)
                    .map((row) => (
                      <VersionFacts key={row.version} preset={row} />
                    ))}
                </Stack>
              </details>
            </Stack>
          ))
        )}
        {operator && request && !denied && (
          <PresetDialog
            operator={operator}
            request={request}
            list={list}
            close={() => hold(null)}
          />
        )}
      </Card.Body>
    </Card.Root>
  );
}
