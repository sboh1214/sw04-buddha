'use client';

import {
  Button,
  Card,
  DataList,
  Field,
  HStack,
  Heading,
  Input,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  type LiquidityPresetRef,
  type MarketLiquiditySettings,
  type MarketSupplyCaps,
  RELEASE_SETTING_STATUS_LABELS,
  formatCoin,
} from '@buddha/shared';
import {
  type MutationOptions,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { generatedDraftLocked } from '@/lib/generated-draft';
import { adminMarketKey, useApplyMarket } from '@/hooks/use-admin-markets';
import { ADMIN_RELEASE_SETTINGS_KEY } from '@/hooks/use-admin-release-settings';
import { refreshOwnMe } from '@/hooks/use-me';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { liquidityPresetsKey, usePresetSelection } from '@/hooks/use-liquidity-presets';
import { presetForm, presetRef } from '@/lib/liquidity-presets';
import { PresetDefaultsRecovery, PresetRecord, PresetSelector } from '../liquidity-preset';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { nicknameShown } from '@/lib/account-closure';
import { type AdminMarket, api, unwrap, isApiError, validationField } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import {
  LIQUIDITY_FIELDS,
  LIQUIDITY_HINT,
  LIQUIDITY_LABEL,
  type LiquidityField,
  type LiquidityText,
  type LiquidityInitialForm,
  canEditLiquidity,
  liquidityDraft,
  liquidityFailure,
  liquidityTexts,
  liquidityInitialForm,
  liquidityReleasesApproval,
  liquidityVersionChanged,
  supplyCapsText,
  trialCapText,
} from '@/lib/market-liquidity';
import { isAccessRefusal } from '@/lib/query-client';
import { ReasonField, ReviewDialogShell } from './market-review-dialogs';

type LiquidityMarket = Pick<AdminMarket, 'status' | 'liquidity' | 'generatedDraft'>;

/** Admin-only settings; the chosen form is discarded when the operator changes. */
export function MarketLiquidityPanel({ market }: { market: AdminMarket }) {
  const operatorId = useOperatorId();
  const [editing, setEditing] = useHeldForOperator<true>();
  return (
    <>
      <LiquidityPanelBody market={market} operatorId={operatorId} onEdit={() => setEditing(true)} />
      {editing !== null && <LiquidityDialog market={market} onClose={() => setEditing(null)} />}
    </>
  );
}

function LiquidityValues({
  settings,
  prefix,
  supplyCaps,
  trialCap,
}: {
  settings: MarketLiquiditySettings;
  prefix: string;
  supplyCaps: MarketSupplyCaps;
  trialCap: number;
}) {
  return (
    <DataList.Root orientation={{ base: 'vertical', md: 'horizontal' }} size="sm">
      {LIQUIDITY_FIELDS.map((field) => (
        <DataList.Item
          key={field}
          flexDirection={{ base: 'column', md: 'row' }}
          data-testid={`${prefix}-${field}`}
        >
          <DataList.ItemLabel minW={{ md: '8.5rem' }}>{LIQUIDITY_LABEL[field]}</DataList.ItemLabel>
          <DataList.ItemValue overflowWrap="anywhere">
            {field === 'budgetCoin' || field === 'maxLossCoin'
              ? formatCoin(BigInt(settings[field]))
              : settings[field]}
          </DataList.ItemValue>
        </DataList.Item>
      ))}
      <DataList.Item
        flexDirection={{ base: 'column', md: 'row' }}
        data-testid={`${prefix}-supplyCaps`}
      >
        <DataList.ItemLabel minW={{ md: '8.5rem' }}>
          {copy.marketLiquiditySupplyCaps}
        </DataList.ItemLabel>
        <DataList.ItemValue overflowWrap="anywhere">
          {supplyCapsText(supplyCaps, settings.quantity)}
        </DataList.ItemValue>
      </DataList.Item>
      <DataList.Item
        flexDirection={{ base: 'column', md: 'row' }}
        data-testid={`${prefix}-trialCap`}
      >
        <DataList.ItemLabel minW={{ md: '8.5rem' }}>
          {copy.marketLiquidityTrialCap}
        </DataList.ItemLabel>
        <DataList.ItemValue overflowWrap="anywhere">{trialCapText(trialCap)}</DataList.ItemValue>
      </DataList.Item>
    </DataList.Root>
  );
}

export function LiquidityPanelBody({
  market,
  operatorId,
  onEdit,
}: {
  market: LiquidityMarket;
  operatorId: string | undefined;
  onEdit: () => void;
}) {
  const { current, openedVersion, history } = market.liquidity;
  const locked = generatedDraftLocked(market);
  const editable = !locked && canEditLiquidity(market.status);
  return (
    <Card.Root data-testid="market-liquidity">
      <Card.Body gap="4">
        <HStack justify="space-between" align="start" flexWrap="wrap">
          <Heading as="h3" size="md">
            {copy.marketLiquidityTitle}
          </Heading>
          {editable && (
            <Button
              size="sm"
              variant="outline"
              onClick={onEdit}
              disabled={operatorId === undefined}
              data-testid="market-liquidity-edit"
            >
              {copy.marketLiquidityEdit}
            </Button>
          )}
        </HStack>
        <Text fontSize="sm" color="fg.muted">
          {copy.marketLiquidityIntro}
        </Text>
        <Stack gap="1">
          <Text fontWeight="medium" data-testid="market-liquidity-reference">
            {copy.marketLiquidityReference}
          </Text>
          <Text fontSize="sm" color="fg.muted">
            {copy.marketLiquidityReferenceHint}
          </Text>
        </Stack>
        {current === null ? (
          <Text data-testid="market-liquidity-empty">
            {editable ? copy.marketLiquidityEmpty : copy.marketLiquidityMissing}
          </Text>
        ) : (
          <Stack gap="3">
            <Text fontWeight="medium" data-testid="market-liquidity-current-version">
              {copy.marketLiquidityCurrentVersion} {current.version}
            </Text>
            <PresetRecord
              preset={current.preset}
              testId="liquidity-current-preset"
              reason={current.reason}
            />
            <LiquidityValues
              settings={current}
              prefix="liquidity-current"
              supplyCaps={current.supplyCaps}
              trialCap={current.trialCap}
            />
          </Stack>
        )}
        {openedVersion !== null && (
          <Text fontSize="sm" data-testid="market-liquidity-opened-version">
            {copy.marketLiquidityOpenedVersion} {openedVersion}
          </Text>
        )}
        {!editable && (
          <Text fontSize="sm" color="fg.muted" data-testid="market-liquidity-locked">
            {locked ? copy.adminGeneratedLocked : copy.marketLiquidityOpenedLocked}
          </Text>
        )}
        {/* #404 (M15-D10): a save on an approved market releases the approval. */}
        {editable && market.status === 'scheduled' && (
          <Text fontSize="sm" color="fg.warning" data-testid="market-liquidity-scheduled-note">
            {copy.marketLiquidityScheduledNote}
          </Text>
        )}
        {history.length > 0 && (
          <Stack gap="3" data-testid="market-liquidity-history">
            <Heading as="h4" size="sm">
              {copy.marketLiquidityHistory}
            </Heading>
            {history.map((version) => (
              <Stack
                key={version.version}
                borderTopWidth="1px"
                pt="3"
                gap="2"
                data-testid={`market-liquidity-version-${version.version}`}
              >
                <Text fontWeight="medium">
                  {copy.marketLiquidityVersion} {version.version}
                </Text>
                <Text fontSize="sm" color="fg.muted">
                  {formatKst(version.createdAt)} · {nicknameShown(version.createdBy.nickname)}
                </Text>
                <Text whiteSpace="pre-wrap" overflowWrap="anywhere">
                  {version.reason}
                </Text>
                <PresetRecord
                  preset={version.preset}
                  testId={`liquidity-history-${version.version}-preset`}
                />
                <LiquidityValues
                  settings={version}
                  prefix={`liquidity-history-${version.version}`}
                  supplyCaps={version.supplyCaps}
                  trialCap={version.trialCap}
                />
              </Stack>
            ))}
          </Stack>
        )}
      </Card.Body>
    </Card.Root>
  );
}

export interface LiquidityWrite {
  preset: LiquidityPresetRef;
  settings: MarketLiquiditySettings;
  baseVersion: number | null;
  reason: string;
  by: string;
}

export const liquidityDefaultsKey = (operatorId: string | undefined) =>
  [...ADMIN_RELEASE_SETTINGS_KEY, 'liquidity-defaults', operatorId] as const;

export function LiquidityDefaultNotice({ sources }: Pick<LiquidityInitialForm, 'sources'>) {
  return (
    <Stack gap="1" data-testid="market-liquidity-defaults">
      <Text fontSize="sm">{copy.marketLiquidityDefaultsHint}</Text>
      {LIQUIDITY_FIELDS.map((field) => {
        const status = sources[field];
        return status === undefined ? null : (
          <Text key={field} fontSize="sm" data-testid={`market-liquidity-default-${field}`}>
            {LIQUIDITY_LABEL[field]} · {RELEASE_SETTING_STATUS_LABELS[status]}
          </Text>
        );
      })}
    </Stack>
  );
}

type LiquidityFieldError = { field: LiquidityField | 'reason'; message: string };

/** The dialog's actual callbacks, also exercised through a real MutationObserver. */
export function liquidityWriteOptions({
  client,
  marketId,
  send,
  apply,
  close,
  sessionChanged,
  setFieldError,
  setRefusal,
}: {
  client: QueryClient;
  marketId: string;
  send: (input: LiquidityWrite) => Promise<AdminMarket>;
  apply: (fresh: AdminMarket) => Promise<unknown>;
  close: () => void;
  sessionChanged: (error: unknown) => boolean;
  setFieldError: (error: LiquidityFieldError | null) => void;
  setRefusal: (message: string | null) => void;
}): MutationOptions<AdminMarket, unknown, LiquidityWrite> {
  return {
    mutationFn: send,
    onMutate: () => {
      setFieldError(null);
      setRefusal(null);
    },
    onSuccess: async (fresh, { by }) => {
      if (client.getQueryData<{ id: string }>(['me'])?.id !== by) return;
      await apply(fresh);
      // Refetches can outlive this operator's dialog; they must not close a newer one.
      if (client.getQueryData<{ id: string }>(['me'])?.id !== by) return;
      toaster.create({ type: 'success', title: copy.marketLiquiditySaved });
      close();
    },
    onError: (error, { by }) => {
      if (client.getQueryData<{ id: string }>(['me'])?.id !== by) return;
      const mismatch = sessionChanged(error);
      if (isAccessRefusal(error)) {
        // Drop the draft and abort any pre-denial reads. Reopening must start with a new
        // preset response, even if the account id and cached role have not changed.
        close();
        client.removeQueries({ queryKey: liquidityPresetsKey(by), exact: true });
        client.removeQueries({ queryKey: liquidityDefaultsKey(by), exact: true });
        if (!mismatch) {
          void refreshOwnMe(client, by);
          void client.resetQueries({ queryKey: adminMarketKey(marketId), exact: true });
        }
        toaster.create({
          type: 'error',
          title: mismatch
            ? copy.sessionChanged
            : isApiError(error, 'UNAUTHENTICATED')
              ? copy.errUnauthenticated
              : copy.adminOnly,
        });
        return;
      }
      const failure = liquidityFailure(error);
      if (failure.kind === 'toast') {
        toaster.create({ type: 'error', title: failure.message });
        close();
        return;
      }
      if (failure.kind === 'field') setFieldError(failure);
      else setRefusal(failure.message);
      if (isApiError(error, 'VALIDATION_ERROR') && validationField(error) === 'preset')
        void client.invalidateQueries({ queryKey: liquidityPresetsKey(by) });
      if (failure.refresh) void client.invalidateQueries({ queryKey: adminMarketKey(marketId) });
    },
  };
}

/** The request names the original version; a later refetch never retargets the draft. */
export function LiquidityDialog({
  market,
  onClose,
}: {
  market: LiquidityMarket & { id: string };
  onClose: () => void;
}) {
  const operatorId = useOperatorId();
  // Approval can change status without changing the liquidity version (#404).
  // Both opening values must survive the editor unmounting during an access retry.
  const [{ base, openedStatus }] = useState(() => ({
    base: market.liquidity.current,
    openedStatus: market.status,
  }));
  const selection = usePresetSelection(base?.preset);
  // Keep the observer alive during revalidation. Closing it would abort the only
  // request that can clear a cached denial. The actual form unmounts immediately.
  if (selection.denied) {
    return (
      <ReviewDialogShell
        testId="market-liquidity-access"
        title={copy.marketLiquidityTitle}
        body={copy.adminOnly}
        confirmLabel={copy.retry}
        pending={false}
        confirmDisabled={selection.refreshing}
        refusal={null}
        onClose={onClose}
        onConfirm={() => void selection.retry()}
      >
        <Text role="alert">{copy.liquidityPresetFailed}</Text>
      </ReviewDialogShell>
    );
  }
  return <LiquidityEditor {...{ market, onClose, operatorId, base, openedStatus, selection }} />;
}

function LiquidityEditor({
  market,
  onClose,
  operatorId,
  base,
  openedStatus,
  selection,
}: {
  market: LiquidityMarket & { id: string };
  onClose: () => void;
  operatorId: ReturnType<typeof useOperatorId>;
  base: LiquidityMarket['liquidity']['current'];
  openedStatus: LiquidityMarket['status'];
  selection: ReturnType<typeof usePresetSelection>;
}) {
  const { selected } = selection;
  const releases = liquidityReleasesApproval(openedStatus);
  // The selected preset supplies the values. This read provides matching status labels.
  const defaults = useQuery({
    queryKey: liquidityDefaultsKey(operatorId),
    enabled: base === null && operatorId !== undefined,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/admin/release-settings', { signal })).data,
  });
  const [form, setForm] = useState<LiquidityInitialForm | null>(() =>
    base === null ? null : liquidityInitialForm(base, []),
  );
  // Pin the first successful snapshot before drawing inputs. Later GETs never replace edits.
  // Keep this Shell mounted throughout loading, manual entry and save (focus restoration).
  const labels = defaults.isSuccess ? defaults.data : undefined;
  if (form === null && selected && defaults.isSuccess) setForm(presetForm(selected, labels));
  const text = form?.text ?? liquidityTexts(null);
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState<LiquidityText | null>(null);
  const [fieldError, setFieldError] = useState<{
    field: LiquidityField | 'reason';
    message: string;
  } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const apply = useApplyMarket(market.id);
  const queryClient = useQueryClient();
  const sessionChanged = useSessionChanged();
  const baseVersion = base?.version ?? null;
  const changed =
    generatedDraftLocked(market) ||
    liquidityVersionChanged(
      openedStatus,
      market.status,
      market.liquidity.current?.version ?? null,
      baseVersion,
    );
  const draft = liquidityDraft(text, reason, base, selected);
  const mutation = useMutation(
    liquidityWriteOptions({
      client: queryClient,
      marketId: market.id,
      send: async ({ settings, preset, baseVersion, reason, by }) =>
        unwrap(
          await api.POST('/api/v1/admin/markets/{id}/liquidity-settings', {
            params: { path: { id: market.id } },
            body: {
              settings,
              preset,
              baseVersion,
              reason,
              ...(releases ? { releaseApproval: true } : {}),
              expectedAccountId: by,
            },
          }),
        ).data,
      apply,
      close: onClose,
      sessionChanged,
      setFieldError,
      setRefusal,
    }),
  );
  return (
    <ReviewDialogShell
      testId="market-liquidity-dialog"
      title={copy.marketLiquidityDialogTitle}
      body={
        releases
          ? `${copy.marketLiquidityDialogBody} ${copy.marketLiquidityScheduledNote}`
          : copy.marketLiquidityDialogBody
      }
      confirmLabel={copy.save}
      pending={mutation.isPending}
      confirmDisabled={
        !selected || form === null || !draft.ready || changed || operatorId === undefined
      }
      refusal={
        changed
          ? copy.marketLiquidityStale
          : draft.capsUndecided
            ? copy.marketLiquidityCapsUndecided
            : draft.unchanged
              ? copy.marketLiquidityUnchanged
              : refusal
      }
      onClose={onClose}
      onConfirm={() => {
        if (
          !selected ||
          form === null ||
          !draft.ready ||
          draft.settings === null ||
          changed ||
          operatorId === undefined
        )
          return;
        setSent({ ...text });
        mutation.mutate({
          settings: draft.settings,
          preset: presetRef(selected),
          baseVersion,
          reason: draft.reason,
          by: operatorId,
        });
      }}
    >
      <Stack gap="4">
        <Text fontSize="sm">{copy.marketLiquidityReference}</Text>
        <PresetSelector
          selection={selection}
          settings={draft.settings}
          disabled={mutation.isPending || changed || operatorId === undefined}
          testId="market-liquidity-preset"
          standardDisabled={base === null && !defaults.isSuccess}
          apply={(row) => {
            setRefusal(null);
            setForm(presetForm(row, labels));
          }}
        />
        {base === null && form !== null && selected?.standard && (
          <LiquidityDefaultNotice sources={form.sources} />
        )}
        {base === null && (defaults.isError || (form === null && !defaults.isSuccess)) && (
          <PresetDefaultsRecovery
            defaults={defaults}
            selection={selection}
            hasForm={form !== null}
            setForm={setForm}
            disabled={mutation.isPending || changed || operatorId === undefined}
          />
        )}
        <LiquidityFields
          text={text}
          onChange={(field, value) =>
            setForm((old) =>
              old === null ? old : { ...old, text: { ...old.text, [field]: value } },
            )
          }
          disabled={form === null || mutation.isPending || changed || operatorId === undefined}
          errorOf={(field) =>
            draft.errors[field] ??
            (sent?.[field] === text[field] && fieldError?.field === field
              ? fieldError.message
              : null)
          }
        />
        <LiquidityCapsHint prefix="market-liquidity" />
        <ReasonField
          testId="market-liquidity-reason"
          label={copy.marketLiquidityReason}
          value={reason}
          onChange={setReason}
          disabled={mutation.isPending || changed}
          error={fieldError?.field === 'reason' ? fieldError.message : draft.reasonError}
        />
      </Stack>
    </ReviewDialogShell>
  );
}

export function LiquidityFields({
  text,
  onChange,
  disabled,
  errorOf,
}: {
  text: LiquidityText;
  onChange: (field: LiquidityField, value: string) => void;
  disabled: boolean;
  errorOf: (field: LiquidityField) => string | null;
}) {
  return LIQUIDITY_FIELDS.map((field) => (
    <Field.Root key={field} required invalid={errorOf(field) !== null}>
      <Field.Label>{LIQUIDITY_LABEL[field]}</Field.Label>
      <Input
        inputMode={field === 'b' ? 'decimal' : 'numeric'}
        value={text[field]}
        onChange={(event) => onChange(field, event.target.value)}
        disabled={disabled}
        data-testid={`market-liquidity-input-${field}`}
      />
      <Field.HelperText>{LIQUIDITY_HINT[field]}</Field.HelperText>
      <Field.ErrorText data-testid={`market-liquidity-error-${field}`}>
        {errorOf(field)}
      </Field.ErrorText>
    </Field.Root>
  ));
}

/** Where a new version's caps come from: the chosen preset, never this form. */
export function LiquidityCapsHint({ prefix }: { prefix: string }) {
  return (
    <>
      <Text fontSize="sm" color="fg.muted" data-testid={`${prefix}-supply-caps-hint`}>
        {copy.marketLiquiditySupplyCapsHint}
      </Text>
      <Text fontSize="sm" color="fg.muted" data-testid={`${prefix}-trial-cap-hint`}>
        {copy.marketLiquidityTrialCapHint}
      </Text>
    </>
  );
}
