'use client';

import {
  Alert,
  Button,
  Card,
  Field,
  Heading,
  Link as ChakraLink,
  NativeSelect,
  Stack,
  Table,
  Text,
} from '@chakra-ui/react';
import { type MarketReviewChecklistItem, SEED_OPENING_CHUNK_MAX, formatCoin } from '@buddha/shared';
import { useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { PresetRecord } from '../liquidity-preset';
import { copy } from '@/copy';
import { useReleaseSettings } from '@/hooks/use-admin-release-settings';
import { invalidateAfterSeedOpening, useSeedOpeningReviews } from '@/hooks/use-admin-seed-opening';
import { useLeaveGuard } from '@/hooks/use-leave-guard';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { nicknameShown } from '@/lib/account-closure';
import {
  type AdminSeedOpeningBatch,
  type AdminSeedOpeningReview,
  type ReleaseSetting,
  type SeedOpeningApproveResult,
  api,
  unwrap,
} from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import {
  LIQUIDITY_LABEL,
  m15RulesText,
  supplyCapsText,
  trialCapText,
} from '@/lib/market-liquidity';
import { approveDraft, reviewReasonDraft } from '@/lib/market-review';
import {
  SEED_OPENING_WAIT_PENDING,
  approveEndToast,
  approveResultsLeft,
  defaultBatchId,
  fillText,
  liquidityOffDefaults,
  runChunks,
  seedOpeningRefusalText,
  seedOpeningRunFailure,
  seedOpeningWaitText,
  summarizeApprove,
} from '@/lib/seed-opening';
import { ApproveFields, ReviewDialogShell } from '../[id]/market-review-dialogs';
import {
  SeedOpeningRunProgress,
  SeedOpeningRunResults,
  type SeedOpeningRunPhase,
  SeedOpeningWarnings,
  seedOpeningRunActive,
} from './seed-opening-run';

/** What an approve run sends with every chunk: the form as it stood when it was confirmed. */
interface ApproveInput {
  batchId: string;
  checklist: MarketReviewChecklistItem[];
  reason: string;
  /** The admin on screen when it was confirmed (ADR-0092): every chunk names it. */
  by: string;
}

/** An approve run: the reviews it sends in order, where the next chunk starts, what came back. */
interface ApproveRun {
  input: ApproveInput;
  items: { marketId: string; requestId: string }[];
  titles: ReadonlyMap<string, string>;
  next: number;
  results: SeedOpeningApproveResult[];
  phase: SeedOpeningRunPhase;
  waitMs: number | null;
  failure: string | null;
}

interface ApproveProps {
  batches: readonly AdminSeedOpeningBatch[];
  /** Told whenever a run starts or ends, so the screen holds the category while one goes. */
  onActiveChange: (active: boolean) => void;
}

/**
 * 2단계 일괄 승인 (ADR-0213 결정 5): drawn again for each admin on screen (`key`, ADR-0092 answer 1),
 * so the checklist one admin confirmed — and a run it started — never goes on as another's.
 */
export function SeedOpeningApprove(props: ApproveProps) {
  const operatorId = useOperatorId();
  return <ApproveCard key={operatorId ?? ''} {...props} />;
}

/**
 * One batch (one prepare run) at a time, the latest with a review waiting to start with: who
 * prepared it and its requests by status, its pending reviews as the checklist needs them, then
 * the checklist confirmed once and one reason for them all — for this batch alone: another batch
 * shown, or a run ended, starts them empty again, as the single approval's dialog does each time.
 * Any admin approves it, the one who prepared it too (ADR-0227; the tool's two-admin turn of
 * ADR-0213 is gone, ADR-0219 I-5): the single approval each market goes through is one admin's
 * (ADR-0219, M15-D40) and refuses no creator, editor or submitter, and a market the admin on screen
 * created is only marked so in its row. Confirmed,
 * the pending reviews as loaded go SEED_OPENING_CHUNK_MAX at a time naming the admin on screen; a
 * 429 waits and goes on, any other refusal of a whole request ends the run, and 이어서 보내기 sends
 * the rest. A market whose scheduled open has passed opens with its approval; one still 개장 예정
 * says why (`waitReason`).
 *
 * The batch shown is the one picked. The default — the latest with reviews waiting — is pinned as
 * picked the first time it resolves to one, and so is the batch the confirmation opens over: the
 * summary is read again (on focus, after every run), and a newer batch with reviews waiting must
 * not take the table, or the confirmation, from the admin reading it. A default with nothing
 * waiting is not pinned (there is nothing to approve in it), so a batch prepared since — the
 * preparer's own, just sent — still comes up by itself.
 */
function ApproveCard({ batches, onActiveChange }: ApproveProps) {
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const batchId =
    picked !== null && batches.some((batch) => batch.batchId === picked)
      ? picked
      : defaultBatchId(batches);
  const batch = batches.find((held) => held.batchId === batchId);
  if (batch !== undefined && batch.batchId !== picked && batch.pending > 0) {
    setPicked(batch.batchId);
  }
  const reviews = useSeedOpeningReviews(batchId);
  const defaults = useReleaseSettings();
  const [checked, setChecked] = useState<MarketReviewChecklistItem[]>([]);
  const [reasonText, setReasonText] = useState('');
  // The checklist and the reason are confirmed for the batch on screen (ADR-0213 결정 5): another
  // batch — picked, or the one shown dropping out of the list — starts them empty.
  const [formFor, setFormFor] = useState(batchId);
  if (formFor !== batchId) {
    setFormFor(batchId);
    setChecked([]);
    setReasonText('');
  }
  const draft = approveDraft(checked, reasonText);
  const [confirming, setConfirming] = useHeldForOperator<string>();
  const [run, setRun] = useState<ApproveRun | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const running = seedOpeningRunActive(run?.phase);
  // Leaving mid-run ends it after the chunk in flight, and its tally and 이어서 보내기 go with the
  // screen: a link of the tables, the menu, back or a reload asks first.
  useLeaveGuard(running, copy.adminSeedOpeningLeaveConfirm);
  useEffect(() => {
    onActiveChange(running);
    return () => onActiveChange(false);
  }, [running, onActiveChange]);
  const rows = reviews.data ?? [];
  const stopped = () => stop.current || gone.current;

  const send = async (from: ApproveRun) => {
    stop.current = false;
    setStopping(false);
    setRun({ ...from, phase: 'sending', failure: null, waitMs: null });
    const { batchId: sent, checklist, reason, by } = from.input;
    // The run's own tally: the state's updaters may run after this function reads them.
    const results = [...from.results];
    const end = await runChunks({
      items: from.items,
      from: from.next,
      size: SEED_OPENING_CHUNK_MAX,
      send: async (items) =>
        unwrap(
          await api.POST('/api/v1/admin/seed-opening/batches/{batchId}/approve', {
            params: { path: { batchId: sent } },
            body: { items, checklist, reason, expectedAccountId: by },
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
    // The approved markets left 검수 중 whether or not the card is still drawn.
    const refreshed = invalidateAfterSeedOpening(queryClient);
    if (gone.current) return;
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
    // One confirmation per run: 이어서 보내기 sends what this one confirmed (`from.input`), and a
    // new run asks for the checklist and the reason again.
    setChecked([]);
    setReasonText('');
    if (end.kind === 'done' && from.items.length > 0) toaster.create(approveEndToast(results));
    await refreshed;
  };

  const tally = run === null ? null : summarizeApprove(run.results);
  // Scheduled and refused, each with why; an already approved market is in the tally alone.
  const left =
    run === null
      ? []
      : approveResultsLeft(run.results).map((result) => ({
          marketId: result.marketId,
          title: run.titles.get(result.marketId) ?? null,
          outcome: result.outcome,
          why: <SeedOpeningApproveReason result={result} />,
        }));

  return (
    <Card.Root data-testid="seed-opening-approve">
      <Card.Body gap="4">
        <Heading as="h4" size="md">
          {copy.adminSeedOpeningApproveTitle}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSeedOpeningApproveIntro}
        </Text>
        {batches.length === 0 ? (
          <Text color="fg.muted" data-testid="seed-opening-batch-none">
            {copy.adminSeedOpeningBatchNone}
          </Text>
        ) : (
          <>
            <BatchSelect
              batches={batches}
              batchId={batchId}
              disabled={running}
              onPick={(picking) => {
                setPicked(picking);
                setRun(null);
              }}
            />
            {batch !== undefined && <BatchFacts batch={batch} />}
            <ReviewsTable
              rows={rows}
              operatorId={operatorId}
              defaults={defaults.data}
              pending={reviews.isPending && batchId !== null}
              failed={reviews.isLoadingError}
              stale={reviews.isRefetchError}
            />
            <OperatorFieldset disabled={operatorId === undefined}>
              <Stack gap="4">
                <ApproveFields
                  checked={checked}
                  onToggle={(item, on) =>
                    setChecked((held) =>
                      on ? [...held, item] : held.filter((other) => other !== item),
                    )
                  }
                  reason={reasonText}
                  onReason={setReasonText}
                  reasonError={reasonText === '' ? null : reviewReasonDraft(reasonText).error}
                  checklistError={null}
                  disabled={running}
                />
                <Button
                  alignSelf="start"
                  size="sm"
                  disabled={
                    operatorId === undefined || !draft.ready || rows.length === 0 || running
                  }
                  onClick={() => {
                    if (batchId === null) return;
                    setPicked(batchId);
                    setConfirming(batchId);
                  }}
                  data-testid="seed-opening-approve-submit"
                >
                  {fillText(copy.adminSeedOpeningApprove, { n: rows.length })}
                </Button>
              </Stack>
            </OperatorFieldset>
          </>
        )}
        {run !== null && tally !== null && (
          <SeedOpeningRunProgress
            testId="seed-opening-approve-run"
            run={{
              done: run.results.length,
              total: run.items.length,
              phase: run.phase,
              waitMs: run.waitMs,
              failure: run.failure,
            }}
            stopping={stopping}
            onStop={() => {
              stop.current = true;
              setStopping(true);
            }}
            onResume={run.next < run.items.length ? () => void send(run) : null}
          >
            <Stack gap="1" fontSize="sm" data-testid="seed-opening-approve-tally">
              <Text data-testid="seed-opening-approve-opened">
                {fillText(copy.adminSeedOpeningOpened, { n: tally.opened })}
              </Text>
              {tally.scheduled > 0 && (
                <Text data-testid="seed-opening-approve-waiting">
                  {fillText(copy.adminSeedOpeningWaiting, { n: tally.scheduled })}{' '}
                  {tally.waiting
                    .map(({ reason, count }) => `${seedOpeningWaitText(reason)} ${count}`)
                    .join(' · ')}
                </Text>
              )}
              {tally.alreadyApproved > 0 && (
                <Text data-testid="seed-opening-approve-already">
                  {fillText(copy.adminSeedOpeningAlreadyApproved, { n: tally.alreadyApproved })}
                </Text>
              )}
              {tally.refused > 0 && (
                <Text data-testid="seed-opening-approve-refused">
                  {fillText(copy.adminSeedOpeningRefused, { n: tally.refused })}
                </Text>
              )}
            </Stack>
            <SeedOpeningRunResults
              testId="seed-opening-approve-results"
              title={copy.adminSeedOpeningApproveResults}
              rows={left}
            />
          </SeedOpeningRunProgress>
        )}
      </Card.Body>
      {confirming !== null && (
        <ReviewDialogShell
          testId="seed-opening-approve-dialog"
          title={copy.adminSeedOpeningApproveConfirmTitle}
          body={copy.adminSeedOpeningApproveConfirmBody}
          confirmLabel={copy.adminSeedOpeningApproveRun}
          pending={false}
          confirmDisabled={operatorId === undefined || !draft.ready || rows.length === 0}
          refusal={null}
          onClose={() => setConfirming(null)}
          onConfirm={() => {
            if (operatorId === undefined || confirming !== batchId) return;
            setConfirming(null);
            void send({
              input: {
                batchId: confirming,
                checklist: draft.checklist,
                reason: draft.reason,
                by: operatorId,
              },
              items: rows.map(({ marketId, requestId }) => ({ marketId, requestId })),
              titles: new Map(rows.map((row) => [row.marketId, row.title])),
              next: 0,
              results: [],
              phase: 'sending',
              waitMs: null,
              failure: null,
            });
          }}
        >
          <Text fontSize="sm">{fillText(copy.adminSeedOpeningApprove, { n: rows.length })}</Text>
        </ReviewDialogShell>
      )}
    </Card.Root>
  );
}

/** A refused market may have different findings from those saved at submission. */
export function SeedOpeningApproveReason({ result }: { result: SeedOpeningApproveResult }) {
  if (result.outcome !== 'refused') {
    return seedOpeningWaitText(result.waitReason ?? SEED_OPENING_WAIT_PENDING);
  }
  return (
    <SeedOpeningWarnings
      step="approve"
      marketId={result.marketId}
      warnings={result.warnings}
      explanation={result.error === null ? copy.errUnknown : seedOpeningRefusalText(result.error)}
    />
  );
}

/**
 * The batch the card shows. Off while a run goes (`disabled` on the Field: Chakra's select takes
 * the field's state before its own), so the run's progress and 멈추기 never leave the screen.
 */
export function BatchSelect({
  batches,
  batchId,
  disabled,
  onPick,
}: {
  batches: readonly AdminSeedOpeningBatch[];
  batchId: string | null;
  disabled: boolean;
  onPick: (batchId: string) => void;
}) {
  return (
    <Field.Root disabled={disabled}>
      <Field.Label>{copy.adminSeedOpeningBatch}</Field.Label>
      <NativeSelect.Root size="sm">
        <NativeSelect.Field
          value={batchId ?? ''}
          onChange={(event) => onPick(event.currentTarget.value)}
          data-testid="seed-opening-batch"
        >
          {batches.map((option) => (
            <option key={option.batchId} value={option.batchId}>
              {fillText(copy.adminSeedOpeningBatchOption, {
                at: formatKst(option.lastPreparedAt),
                by: nicknameShown(option.preparedBy.nickname),
                pending: option.pending,
              })}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    </Field.Root>
  );
}

/** Who prepared the batch, its requests by status, its approved markets still waiting by why. */
function BatchFacts({ batch }: { batch: AdminSeedOpeningBatch }) {
  return (
    <Stack gap="1" fontSize="sm" data-testid="seed-opening-batch-facts">
      <Text>
        {copy.adminSeedOpeningBatchPreparedBy} {nicknameShown(batch.preparedBy.nickname)} ·{' '}
        {formatKst(batch.firstPreparedAt)}
      </Text>
      <Text data-testid="seed-opening-batch-counts">
        {fillText(copy.adminSeedOpeningBatchCounts, {
          pending: batch.pending,
          approved: batch.approved,
          rejected: batch.rejected,
          retracted: batch.retracted,
          opened: batch.opened,
        })}
      </Text>
      {batch.waiting.length > 0 && (
        <Text data-testid="seed-opening-batch-waiting">
          {copy.adminSeedOpeningBatchWaiting}:{' '}
          {batch.waiting
            .map(({ reason, count }) => `${seedOpeningWaitText(reason)} ${count}`)
            .join(' · ')}
        </Text>
      )}
    </Stack>
  );
}

/**
 * The batch's pending reviews as the checklist needs them: the market (linked to its detail, where
 * its whole 검수 stands), its category, its times, the liquidity version the request pins — its six
 * values and its reason, any value off the release settings' 표준값 pointed out — how many other
 * markets share its condition and deadline, and who created it — a market the admin on screen
 * created is marked as its own, a record: the single approval takes it (ADR-0219), and one it only
 * prepared is the notice's above to say.
 *
 * The rows are what the approval sends, so they stay drawn while they are held: a read again that
 * failed is a notice above them (`stale`), as the summary's is; 읽지 못함 only when none was read.
 */
function ReviewsTable({
  rows,
  operatorId,
  defaults,
  pending,
  failed,
  stale,
}: {
  rows: readonly AdminSeedOpeningReview[];
  operatorId: string | undefined;
  defaults: readonly ReleaseSetting[] | undefined;
  pending: boolean;
  failed: boolean;
  stale: boolean;
}) {
  if (failed) {
    return (
      <Text color="fg.error" data-testid="seed-opening-reviews-failed">
        {copy.adminSeedOpeningReviewsFailed}
      </Text>
    );
  }
  if (pending) return null;
  return (
    <Stack gap="2">
      {stale && (
        <Alert.Root status="warning" role="status" data-testid="seed-opening-reviews-stale">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
      {rows.length === 0 ? (
        <Text color="fg.muted" data-testid="seed-opening-reviews-empty">
          {copy.adminSeedOpeningReviewsEmpty}
        </Text>
      ) : (
        <ReviewRows rows={rows} operatorId={operatorId} defaults={defaults} />
      )}
    </Stack>
  );
}

function ReviewRows({
  rows,
  operatorId,
  defaults,
}: {
  rows: readonly AdminSeedOpeningReview[];
  operatorId: string | undefined;
  defaults: readonly ReleaseSetting[] | undefined;
}) {
  return (
    <Table.ScrollArea borderWidth="1px" borderRadius="l2">
      <Table.Root size="sm" data-testid="seed-opening-reviews">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeader>{copy.adminSeedOpeningColMarket}</Table.ColumnHeader>
            <Table.ColumnHeader>{copy.adminSeedOpeningColCategory}</Table.ColumnHeader>
            <Table.ColumnHeader>{copy.adminSeedOpeningColCloseAt}</Table.ColumnHeader>
            <Table.ColumnHeader>{copy.adminSeedOpeningColOpenAt}</Table.ColumnHeader>
            <Table.ColumnHeader>{copy.adminSeedOpeningColAnnouncement}</Table.ColumnHeader>
            <Table.ColumnHeader>{copy.adminSeedOpeningColLiquidity}</Table.ColumnHeader>
            <Table.ColumnHeader>{copy.adminSeedOpeningColSameCondition}</Table.ColumnHeader>
            <Table.ColumnHeader>{copy.adminSeedOpeningColCreatedBy}</Table.ColumnHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row) => {
            // The creator alone, a record that stops no approval (ADR-0219): every row of a batch
            // names its preparer as `requestedBy`, who may approve it too (ADR-0227).
            const own = operatorId !== undefined && row.createdBy.id === operatorId;
            return (
              <Table.Row
                key={row.marketId}
                data-testid={`seed-opening-review-${row.marketId}`}
                data-own={own ? 'true' : undefined}
              >
                <Table.Cell minW="48" wordBreak="break-word">
                  <ChakraLink asChild>
                    <NextLink href={`/admin/markets/${row.marketId}`}>{row.title}</NextLink>
                  </ChakraLink>
                  {own && (
                    <Text fontSize="xs" color="fg.muted" data-testid="seed-opening-review-own">
                      {copy.adminSeedOpeningOwnMarket}
                    </Text>
                  )}
                </Table.Cell>
                <Table.Cell>{row.categoryName}</Table.Cell>
                <Table.Cell whiteSpace="nowrap">{formatKst(row.closeAt)}</Table.Cell>
                <Table.Cell whiteSpace="nowrap">
                  {row.scheduledOpenAt === null ? '—' : formatKst(row.scheduledOpenAt)}
                </Table.Cell>
                <Table.Cell whiteSpace="nowrap">
                  {row.scheduledAnnouncementAt === null
                    ? '—'
                    : formatKst(row.scheduledAnnouncementAt)}
                </Table.Cell>
                <Table.Cell minW="56">
                  {row.liquidity === null ? (
                    '—'
                  ) : (
                    <LiquidityCell
                      marketId={row.marketId}
                      liquidity={row.liquidity}
                      defaults={defaults}
                    />
                  )}
                </Table.Cell>
                <Table.Cell>{row.sameConditionCount}</Table.Cell>
                <Table.Cell>{nicknameShown(row.createdBy.nickname)}</Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table.Root>
    </Table.ScrollArea>
  );
}

/**
 * A review's liquidity version whole: its number, A and L, the four ladder values, its 'M15 운영
 * 규칙' 표시 (#410, ADR-0232) and the reason it was recorded with (what the checklist's '봇
 * 예산·유동성 설정' asked for until #402; a reading aid since its checklist is the three items of
 * meaning, ADR-0224), then the values off the release settings' 표준값, if any.
 */
function LiquidityCell({
  marketId,
  liquidity,
  defaults,
}: {
  marketId: string;
  liquidity: NonNullable<AdminSeedOpeningReview['liquidity']>;
  defaults: readonly ReleaseSetting[] | undefined;
}) {
  const off = liquidity.preset ? [] : liquidityOffDefaults(liquidity, defaults);
  return (
    <Stack gap="0.5" data-testid={`seed-opening-review-${marketId}-liquidity`}>
      <PresetRecord preset={liquidity.preset} testId={`seed-opening-review-${marketId}-preset`} />
      <Text whiteSpace="nowrap">
        {fillText(copy.adminSeedOpeningLiquidityVersion, { n: liquidity.version })}
      </Text>
      <Text whiteSpace="nowrap">
        {fillText(copy.adminSeedOpeningLiquidityCoins, {
          budget: formatCoin(BigInt(liquidity.budgetCoin)),
          maxLoss: formatCoin(BigInt(liquidity.maxLossCoin)),
        })}
      </Text>
      <Text>
        {fillText(copy.adminSeedOpeningLiquidityLadder, {
          b: String(liquidity.b),
          levels: liquidity.levels,
          quantity: liquidity.quantity,
          safetyTicks: liquidity.safetyTicks,
        })}
      </Text>
      <Text whiteSpace="nowrap" data-testid={`seed-opening-review-${marketId}-m15-rules`}>
        {copy.marketLiquidityM15Rules}: {m15RulesText(liquidity.m15Rules)}
      </Text>
      {liquidity.m15Rules && (
        <Text wordBreak="break-word" data-testid={`seed-opening-review-${marketId}-supply-caps`}>
          {copy.marketLiquiditySupplyCaps}:{' '}
          {supplyCapsText(liquidity.supplyCaps, liquidity.quantity)}
        </Text>
      )}
      {liquidity.m15Rules && (
        <Text wordBreak="break-word" data-testid={`seed-opening-review-${marketId}-trial-cap`}>
          {copy.marketLiquidityTrialCap} {trialCapText(liquidity.trialCap)}
        </Text>
      )}
      <Text color="fg.muted" wordBreak="break-word">
        {fillText(copy.adminSeedOpeningLiquidityReason, { reason: liquidity.reason })}
      </Text>
      {off.length > 0 && (
        <Text
          color="fg.warning"
          fontWeight="medium"
          data-testid={`seed-opening-review-${marketId}-off-default`}
        >
          {fillText(copy.adminSeedOpeningLiquidityOffDefault, {
            fields: off.map((field) => LIQUIDITY_LABEL[field]).join(' · '),
          })}
        </Text>
      )}
    </Stack>
  );
}
