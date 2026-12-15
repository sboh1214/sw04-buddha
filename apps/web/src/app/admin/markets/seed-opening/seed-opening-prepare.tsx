'use client';

import { Alert, Button, Card, Field, Heading, Input, Stack, Text } from '@chakra-ui/react';
import {
  type LiquidityPresetRef,
  type MarketLiquiditySettings,
  SEED_OPENING_CHUNK_MAX,
  formatCoin,
} from '@buddha/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useReleaseSettings } from '@/hooks/use-admin-release-settings';
import {
  invalidateAfterSeedOpening,
  readSeedOpeningCandidates,
} from '@/hooks/use-admin-seed-opening';
import { useLeaveGuard } from '@/hooks/use-leave-guard';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { liquidityPresetsKey, usePresetSelection } from '@/hooks/use-liquidity-presets';
import { presetRef, presetForm, presetDifferences } from '@/lib/liquidity-presets';
import { PresetRecord, PresetSelector } from '../liquidity-preset';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { useTreasury } from '@/hooks/use-treasury';
import { type SeedOpeningPrepareResult, api, unwrap } from '@/lib/api';
import {
  type LiquidityInitialForm,
  liquidityInitialForm,
  m15RulesText,
} from '@/lib/market-liquidity';
import {
  SEED_OPENING_PREPARE_CONFIRMATION,
  seedOpeningReserve,
  defaultOpenAtLocal,
  fillText,
  prepareEndToast,
  requiredTreasury,
  retryOnRateLimit,
  runChunks,
  seedOpeningPrepareDraft,
  seedOpeningRefusalText,
  seedOpeningRunFailure,
  seedOpeningSkipText,
  seedOpeningTreasuryAvailable,
  summarizePrepare,
} from '@/lib/seed-opening';
import {
  LiquidityDefaultNotice,
  LiquidityFields,
  LiquidityM15RulesField,
} from '../[id]/market-liquidity-panel';
import { ReasonField, ReviewDialogShell } from '../[id]/market-review-dialogs';
import {
  SeedOpeningRunProgress,
  SeedOpeningRunResults,
  type SeedOpeningRunPhase,
  SeedOpeningTreasuryAvailable,
  SeedOpeningWarnings,
  seedOpeningRunActive,
} from './seed-opening-run';

/** What a prepare run sends with every chunk: the form as it stood when it was confirmed. */
interface PrepareInput {
  batchId: string;
  scheduledOpenAt: string;
  settings: MarketLiquiditySettings;
  preset: LiquidityPresetRef;
  /** Every version 1's 'M15 운영 규칙' 표시 (#410, ADR-0232), sent as chosen. */
  m15Rules: boolean;
  reason: string;
  /** The admin on screen when it was confirmed (ADR-0092): every chunk names it. */
  by: string;
}

/** A prepare run: its markets in send order, where the next chunk starts, and what came back. */
interface PrepareRun {
  input: PrepareInput;
  ids: string[];
  titles: ReadonlyMap<string, string>;
  next: number;
  results: SeedOpeningPrepareResult[];
  phase: SeedOpeningRunPhase;
  waitMs: number | null;
  failure: string | null;
}

interface PrepareProps {
  categoryId: number | undefined;
  eligible: number;
  /** False while the summary shows another category's answer: the count is not this one's yet. */
  settled: boolean;
  /** Told whenever a run starts or ends, so the screen holds the category while one goes. */
  onActiveChange: (active: boolean) => void;
}

/**
 * 1단계 일괄 준비 (ADR-0213 결정 4): drawn again for each admin on screen (`key`, ADR-0092 answer 1),
 * so what one admin typed — and a run it started — never goes on as another's.
 */
export function SeedOpeningPrepare(props: PrepareProps) {
  const operatorId = useOperatorId();
  return <PrepareCard key={operatorId ?? ''} {...props} />;
}

/**
 * The form — one scheduled open (KST, now to the minute to start with), the liquidity version 1
 * every market records (pre-filled from the release settings' 표준값 when they hold one, I-6) and
 * the reason — the treasury the approval will need beside what it holds, then 일괄 준비 behind a
 * confirmation that asks for its phrase. Confirmed, the run makes one batch id, reads the eligible
 * markets under the category as the server counts them then, and sends them SEED_OPENING_CHUNK_MAX
 * at a time naming the admin on screen (`useOperatorId`); each market is the server's to take or
 * leave (`SeedOpeningPrepareResult`). A 429 waits and goes on; any other refusal of a whole request
 * ends the run, and 이어서 보내기 sends the rest in the same batch, as 멈추기 lets it. The cookie of
 * another account asks for the session again (`useSessionChanged`) under a toast that outlives the
 * card. Leaving the screen mid-run asks first (`useLeaveGuard`): the run would end after the chunk
 * in flight, its 이어서 보내기 gone with it. Ended, the admin lists and the public lists are read
 * again once.
 */
function PrepareCard(props: PrepareProps) {
  const selection = usePresetSelection();
  // Destroy the draft and stop the batch on a role revocation even when
  // the administrator's account id (the outer key) did not change.
  if (selection.denied) return <Text role="alert">{copy.adminOnly}</Text>;
  return <PrepareForm {...props} selection={selection} />;
}

function PrepareForm({
  categoryId,
  eligible,
  settled,
  onActiveChange,
  selection,
}: PrepareProps & {
  selection: ReturnType<typeof usePresetSelection>;
}) {
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const queryClient = useQueryClient();
  const defaults = useReleaseSettings();
  const { selected } = selection;
  const treasury = useTreasury();
  const [confirming, setConfirming] = useHeldForOperator<true>();
  const [local, setLocal] = useState(() => defaultOpenAtLocal(Date.now()));
  const [form, setForm] = useState<LiquidityInitialForm | null>(null);
  // Only the selected revision can supply a value. Later reads never replace edits.
  const labels = defaults.isSuccess ? defaults.data : undefined;
  if (form === null && selected && (!selected.standard || defaults.isSuccess))
    setForm(presetForm(selected, labels));
  // #410 (ADR-0232; ADR-0215 I-13 2): unchecked unless the admin checks it.
  const [m15Rules, setM15Rules] = useState(false);
  const [reasonText, setReasonText] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [run, setRun] = useState<PrepareRun | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const text = form?.text ?? liquidityInitialForm(null, []).text;
  const draft = seedOpeningPrepareDraft(local, text, reasonText);
  const running = seedOpeningRunActive(run?.phase);
  useLeaveGuard(running, copy.adminSeedOpeningLeaveConfirm);
  useEffect(() => {
    onActiveChange(running);
    return () => onActiveChange(false);
  }, [running, onActiveChange]);
  const stopped = () => stop.current || gone.current;
  // The budget alone says what the approval will need, before the other fields are whole.
  const budgetText = text.budgetCoin.trim();
  const budget =
    /^\d+$/.test(budgetText) && draft.liquidity.errors.budgetCoin === undefined
      ? BigInt(budgetText)
      : null;
  const reserve = seedOpeningReserve(m15Rules, defaults.isError ? undefined : defaults.data);
  const need = budget === null ? null : requiredTreasury(eligible, budget, reserve);
  const available = seedOpeningTreasuryAvailable(treasury.data);

  const send = async (from: PrepareRun) => {
    stop.current = false;
    setStopping(false);
    setRun({ ...from, phase: 'sending', failure: null, waitMs: null });
    const { batchId, scheduledOpenAt, settings, m15Rules, reason, by } = from.input;
    // The run's own tally: the state's updaters may run after this function reads them.
    const results = [...from.results];
    const end = await runChunks({
      items: from.ids,
      from: from.next,
      size: SEED_OPENING_CHUNK_MAX,
      send: async (marketIds) =>
        unwrap(
          await api.POST('/api/v1/admin/seed-opening/prepare', {
            body: {
              batchId,
              marketIds,
              preset: from.input.preset,
              scheduledOpenAt,
              settings,
              m15Rules,
              reason,
              expectedAccountId: by,
            },
          }),
        ).data.results,
      onResults: (answered, next) => {
        results.push(...answered);
        setRun((held) => held && { ...held, results: [...results], next });
      },
      onWait: (ms) =>
        setRun(
          (held) => held && { ...held, phase: ms === null ? 'sending' : 'waiting', waitMs: ms },
        ),
      stopped,
    });
    // Markets left 개장 예정 or a draft for 검수 중 whether or not the card is still drawn.
    const refreshed = invalidateAfterSeedOpening(queryClient);
    if (gone.current) return;
    if (results.some((row) => row.error?.field === 'preset')) {
      void queryClient.invalidateQueries({ queryKey: liquidityPresetsKey(by) });
    }
    if (end.kind === 'failed' && sessionChanged(end.error)) {
      // Another account's cookie: the reset drops this card, so the refusal is a toast that
      // outlives it, as the other admin writes do.
      toaster.create({ type: 'error', title: copy.sessionChanged });
    }
    setStopping(false);
    setRun(
      (held) =>
        held && {
          ...held,
          phase: end.kind,
          waitMs: null,
          failure: end.kind === 'failed' ? seedOpeningRunFailure(end.error) : null,
        },
    );
    if (end.kind === 'done' && from.ids.length > 0) toaster.create(prepareEndToast(results));
    await refreshed;
  };

  const start = async (input: PrepareInput) => {
    stop.current = false;
    setStopping(false);
    const listing: PrepareRun = {
      input,
      ids: [],
      titles: new Map(),
      next: 0,
      results: [],
      phase: 'listing',
      waitMs: null,
      failure: null,
    };
    setRun(listing);
    let candidates;
    try {
      candidates = await retryOnRateLimit(
        () => readSeedOpeningCandidates('eligible', categoryId),
        stopped,
      );
    } catch (error) {
      if (gone.current) return;
      setStopping(false);
      if (stop.current) {
        setRun({ ...listing, phase: 'stopped' });
        return;
      }
      if (sessionChanged(error)) toaster.create({ type: 'error', title: copy.sessionChanged });
      setRun({ ...listing, phase: 'failed', failure: seedOpeningRunFailure(error) });
      return;
    }
    if (gone.current) return;
    const fresh: PrepareRun = {
      ...listing,
      ids: candidates.map((market) => market.id),
      titles: new Map(candidates.map((market) => [market.id, market.title])),
    };
    if (stop.current) {
      setStopping(false);
      setRun({ ...fresh, phase: 'stopped' });
      return;
    }
    await send(fresh);
  };

  const tally = run === null ? null : summarizePrepare(run.results);
  const left =
    run?.results.flatMap((result) =>
      result.outcome === 'skipped' || result.outcome === 'failed'
        ? [
            {
              marketId: result.marketId,
              title: run.titles.get(result.marketId) ?? null,
              outcome: result.outcome,
              why: <SeedOpeningPrepareReason result={result} />,
            },
          ]
        : [],
    ) ?? [];

  return (
    <Card.Root data-testid="seed-opening-prepare">
      <Card.Body gap="4">
        <Heading as="h4" size="md">
          {copy.adminSeedOpeningPrepareTitle}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSeedOpeningPrepareIntro}
        </Text>
        <OperatorFieldset disabled={operatorId === undefined}>
          <Stack gap="4">
            <Field.Root required invalid={local !== '' && draft.openAtError !== null}>
              <Field.Label>{copy.adminSeedOpeningOpenAt}</Field.Label>
              <Input
                type="datetime-local"
                value={local}
                onChange={(event) => setLocal(event.target.value)}
                disabled={running}
                data-testid="seed-opening-open-at"
              />
              <Field.HelperText>{copy.adminSeedOpeningOpenAtHint}</Field.HelperText>
              <Field.ErrorText>{draft.openAtError}</Field.ErrorText>
            </Field.Root>
            <Stack gap="2">
              <Text fontWeight="medium">{copy.adminSeedOpeningLiquidity}</Text>
              <Text fontSize="sm" color="fg.muted">
                {copy.adminSeedOpeningLiquidityHint}
              </Text>
              <PresetSelector
                selection={selection}
                settings={draft.liquidity.settings}
                m15Rules={m15Rules}
                disabled={running || confirming !== null}
                standardDisabled={!defaults.isSuccess}
                testId="seed-opening-preset"
                apply={(row) => setForm(presetForm(row, labels))}
              />
              {selected?.standard && defaults.isError && (
                <Stack gap="1">
                  <Text role="alert">{copy.marketLiquidityDefaultsFailed}</Text>
                  <Button
                    variant="outline"
                    type="button"
                    disabled={defaults.isFetching}
                    onClick={() => void defaults.refetch()}
                  >
                    {copy.retry}
                  </Button>
                  {form === null && (
                    <Button
                      variant="outline"
                      type="button"
                      onClick={() => setForm(liquidityInitialForm(null, []))}
                    >
                      {copy.marketLiquidityDefaultsManual}
                    </Button>
                  )}
                </Stack>
              )}
              {form !== null && selected?.standard !== false && (
                <LiquidityDefaultNotice sources={form.sources} />
              )}
            </Stack>
            <LiquidityFields
              text={text}
              onChange={(field, value) =>
                setForm((old) =>
                  old === null ? old : { ...old, text: { ...old.text, [field]: value } },
                )
              }
              disabled={form === null || running}
              errorOf={(field) => draft.liquidity.errors[field] ?? null}
            />
            <LiquidityM15RulesField
              checked={m15Rules}
              onChange={setM15Rules}
              disabled={form === null || running}
              testId="seed-opening-prepare-m15-rules"
              hint={copy.adminSeedOpeningM15RulesHint}
            />
            {m15Rules && (
              <Text
                fontSize="sm"
                color="fg.muted"
                data-testid="seed-opening-prepare-supply-caps-hint"
              >
                {copy.marketLiquiditySupplyCapsHint}
              </Text>
            )}
            {m15Rules && (
              <Text
                fontSize="sm"
                color="fg.muted"
                data-testid="seed-opening-prepare-trial-cap-hint"
              >
                {copy.marketLiquidityTrialCapHint}
              </Text>
            )}
            <ReasonField
              testId="seed-opening-prepare-reason"
              label={copy.adminMarketReviewReason}
              value={reasonText}
              onChange={setReasonText}
              error={reasonText === '' ? null : draft.reasonError}
              disabled={running}
              hint={copy.adminSeedOpeningReasonHint}
            />
            <Stack gap="1" fontSize="sm" data-testid="seed-opening-treasury-need">
              {need !== null && (
                <Text>
                  {fillText(copy.adminSeedOpeningTreasuryNeed, {
                    need: formatCoin(need),
                    n: eligible,
                    reserve: formatCoin(reserve),
                  })}
                </Text>
              )}
              <SeedOpeningTreasuryAvailable treasury={treasury} />
              <Text>{copy.adminSeedOpeningOtherBudgets}</Text>
            </Stack>
            {need !== null && available !== null && available < need && (
              <Alert.Root status="warning" role="status" data-testid="seed-opening-treasury-short">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{copy.adminSeedOpeningTreasuryShort}</Alert.Description>
                </Alert.Content>
              </Alert.Root>
            )}
            <Button
              alignSelf="start"
              size="sm"
              disabled={
                operatorId === undefined ||
                !selected ||
                !draft.ready ||
                !settled ||
                eligible === 0 ||
                running
              }
              onClick={() => {
                setConfirmation('');
                setConfirming(true);
              }}
              data-testid="seed-opening-prepare-submit"
            >
              {fillText(copy.adminSeedOpeningPrepare, { n: eligible })}
            </Button>
          </Stack>
        </OperatorFieldset>
        {run !== null && tally !== null && (
          <SeedOpeningRunProgress
            testId="seed-opening-prepare-run"
            run={{
              done: run.results.length,
              total: run.ids.length,
              phase: run.phase,
              waitMs: run.waitMs,
              failure: run.failure,
            }}
            stopping={stopping}
            onStop={() => {
              stop.current = true;
              setStopping(true);
            }}
            onResume={
              run.phase !== 'listing' && run.next < run.ids.length ? () => void send(run) : null
            }
          >
            <Text fontSize="sm" data-testid="seed-opening-prepare-tally">
              {copy.adminSeedOpeningOutcomePrepared} {tally.prepared} ·{' '}
              {copy.adminSeedOpeningOutcomeAlreadyPrepared} {tally.alreadyPrepared} ·{' '}
              {copy.adminSeedOpeningOutcomeSkipped} {tally.skipped} ·{' '}
              {copy.adminSeedOpeningOutcomeFailed} {tally.failed}
            </Text>
            <SeedOpeningRunResults
              testId="seed-opening-prepare-results"
              title={copy.adminSeedOpeningPrepareResults}
              rows={left}
            />
          </SeedOpeningRunProgress>
        )}
      </Card.Body>
      {confirming !== null && (
        <ReviewDialogShell
          testId="seed-opening-prepare-dialog"
          title={copy.adminSeedOpeningPrepareConfirmTitle}
          body={copy.adminSeedOpeningPrepareConfirmBody}
          confirmLabel={copy.adminSeedOpeningPrepareRun}
          pending={false}
          confirmDisabled={
            operatorId === undefined ||
            !selected ||
            !draft.ready ||
            confirmation.trim() !== SEED_OPENING_PREPARE_CONFIRMATION
          }
          refusal={selected ? null : copy.liquidityPresetStale}
          onClose={() => setConfirming(null)}
          onConfirm={() => {
            const { scheduledOpenAt } = draft;
            const settings = draft.liquidity.settings;
            if (
              !selected ||
              operatorId === undefined ||
              scheduledOpenAt === null ||
              settings === null
            )
              return;
            setConfirming(null);
            void start({
              batchId: crypto.randomUUID(),
              preset: presetRef(selected),
              scheduledOpenAt,
              settings,
              m15Rules,
              reason: draft.reason,
              by: operatorId,
            });
          }}
        >
          {selected && (
            <PresetRecord
              testId="seed-opening-confirm-preset"
              preset={{
                ...presetRef(selected),
                name: selected.name,
                deviated: presetDifferences(selected, draft.liquidity.settings).length > 0,
              }}
              reason={draft.reason}
            />
          )}
          <Text fontSize="sm" data-testid="seed-opening-prepare-confirm-m15-rules">
            {copy.marketLiquidityM15Rules}: {m15RulesText(m15Rules)}
          </Text>
          <Field.Root required>
            <Field.Label>{copy.adminSeedOpeningConfirmation}</Field.Label>
            <Input
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="off"
              data-testid="seed-opening-prepare-confirmation"
            />
            <Field.HelperText>{copy.adminSeedOpeningConfirmationHint}</Field.HelperText>
          </Field.Root>
        </ReviewDialogShell>
      )}
    </Card.Root>
  );
}

/** A skipped preparation stores no run. Show the findings returned by the live check here. */
export function SeedOpeningPrepareReason({ result }: { result: SeedOpeningPrepareResult }) {
  if (result.error !== null) return seedOpeningRefusalText(result.error);
  if (result.reason === null) return copy.errUnknown;
  const text = seedOpeningSkipText(result.reason, result.missingItems);
  if (result.reason !== 'validation_warnings') return text;
  return (
    <SeedOpeningWarnings
      step="prepare"
      marketId={result.marketId}
      warnings={result.warnings}
      explanation={text}
    />
  );
}
