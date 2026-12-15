'use client';

import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Field,
  Input,
  NativeSelect,
  Portal,
  RadioGroup,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react';
import {
  APPROVAL_REASON_MAX_LENGTH,
  MARKET_REJECT_REASONS,
  MARKET_REVIEW_CHECKLIST,
  type MarketRejectReason,
  type MarketReviewChecklistItem,
  OPEN_TIMINGS,
  type OpenTiming,
  SEMANTIC_REVIEW_PENDING,
} from '@buddha/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { adminMarketKey, useApplyMarket } from '@/hooks/use-admin-markets';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminMarket, api, isApiError, unwrap, validationMessage } from '@/lib/api';
import { formatKst, isoToKstLocal } from '@/lib/datetime';
import { generatedTagsChanged, pendingGeneratedTags } from '@/lib/generated-draft';
import { REJECT_REASON_LABEL, REVIEW_CHECK_LABEL } from '@/lib/market-admin';
import { knownResultHoldReleaseStale } from '@/lib/market-open-hold';
import {
  REVIEW_CHECK_HINT,
  type ReviewField,
  type ValidationCheckRow,
  approvalOverride,
  approvalWarnings,
  approvalWarningRefusal,
  approveDraft,
  approveOpenDraft,
  initialOpenChoice,
  needsResultConfirmation,
  rejectDraft,
  rescheduleDraft,
  resultConfirmation,
  semanticApprovalBlocked,
  revertDraft,
  reviewFailure,
  reviewWriteSuccess,
  scheduledOpenMoved,
  validationBlocksApproval,
  withCompletedReview,
} from '@/lib/market-review';
import { ValidationCheckItem } from '../reviews/[id]/market-validation-card';

/**
 * The 개설 검수's dialogs (#78, ADR-0099; ADR-0093 decision 2 #172 items 4·5·6): 승인 (every
 * checklist item, each a checkbox with its line of what to confirm, the reason and — for a version
 * the 자동 검증 warns on, #402 — the 경고 무시 사유), 반려 (a reason
 * from the list and the 설명 the creator reads), 초안으로 되돌리기 (the reason) and 예정 개장 시각 변경
 * (the new time in KST and the reason), and since #406 결과 선공개 의심 보류 and its 해제 (the reason).
 * Each confirm stays off until what it would send is whole —
 * the server's own rules (lib/market-review.ts) — and until the admin on screen is known
 * (`useOperatorId`, ADR-0092): every write names that admin. Mounted only while the panel holds
 * it for the admin who opened it (`useHeldForOperator`), so what was checked and typed for A goes
 * with it once `['me']` turns to B (ADR-0092 answer 1). A refusal stays in the dialog, under the
 * field it is about or above the buttons (`reviewFailure`); another account's cookie closes it with
 * a toast.
 * Sent, it closes with a toast and the market as the write committed it goes on screen
 * (`useApplyMarket`). An approval or a reschedule that found the scheduled open come opened the
 * market in the same write (#21, ADR-0100): its toast says so (`reviewWriteSuccess`).
 */

export type ReviewDialogKind =
  'approve' | 'reject' | 'revert' | 'reschedule' | 'knownResultHold' | 'knownResultHoldRelease';

export function ReviewDialog({
  kind,
  market,
  onClose,
}: {
  kind: ReviewDialogKind;
  market: AdminMarket;
  onClose: () => void;
}) {
  switch (kind) {
    case 'approve':
      return <ApproveDialog market={market} onClose={onClose} />;
    case 'reject':
      return <RejectDialog market={market} onClose={onClose} />;
    case 'revert':
      return <RevertDialog market={market} onClose={onClose} />;
    case 'reschedule':
      return <RescheduleDialog market={market} onClose={onClose} />;
    case 'knownResultHold':
      return <KnownResultHoldDialog market={market} release={false} onClose={onClose} />;
    case 'knownResultHoldRelease':
      return <KnownResultHoldDialog market={market} release onClose={onClose} />;
  }
}

/** A refusal said under one of the dialog's fields. */
type FieldError = { field: ReviewField; message: string } | null;

/**
 * The submission a 승인 or 반려 dialog was opened on (Codex review of #78): its request, sent as
 * `requestId` and kept from the dialog's first draw — a refetch while it is open must not move it
 * — so a market sent back and submitted again meanwhile is decided by no confirmation its admin
 * gave the old content. `changed` once the market's pending request is another (or none): the
 * dialog says so and its confirm stays off; the server refuses the old one regardless. The 내용
 * 버전 the screen showed is kept the same way (#399, ADR-0220): the approval sends it as `version`,
 * and `versionChanged` once the market's is another — the server refuses an old one as not the
 * latest ('version').
 */
function useReviewedRequest(market: AdminMarket): {
  requestId: string | null;
  version: number;
  changed: boolean;
  versionChanged: boolean;
} {
  const [requestId] = useState(() => market.review.pending?.requestId ?? null);
  const [version] = useState(() => market.review.contentVersion.version);
  return {
    requestId,
    version,
    changed: requestId === null || market.review.pending?.requestId !== requestId,
    versionChanged: market.review.contentVersion.version !== version,
  };
}

/** What each write sends, taken from the dialog when its confirm is pressed; `by` is the admin. */
interface ApproveVariables {
  requestId: string;
  version: number;
  generatedTags: string[] | undefined;
  checklist: MarketReviewChecklistItem[];
  reason: string;
  override: ReturnType<typeof approvalOverride> &
    NonNullable<ReturnType<typeof resultConfirmation>>;
  /** #404 (M15-D11): 즉시, or 예약 with its instant. */
  openTiming: OpenTiming;
  scheduledOpenAt: string | null;
  /** #404 (ADR-0226 I-6): the stored scheduled open the dialog read, which the server compares. */
  expectedScheduledOpenAt: string | null;
  by: string;
}
interface RejectVariables {
  requestId: string;
  rejectReason: MarketRejectReason;
  reason: string;
  by: string;
}
interface RevertVariables {
  reason: string;
  by: string;
}
interface RescheduleVariables {
  scheduledOpenAt: string;
  reason: string;
  by: string;
}

/**
 * One review write: sent as the admin on screen, its refusal said where `reviewFailure` puts it —
 * the detail read again when the screen behind is out of date (a status another admin moved, a
 * request decided or retracted since, the open-items check, a scheduled open another admin set) —
 * and its answer applied.
 * `success` is the toast, or how to say it from the market the write answered with (#21).
 */
function useReviewWrite<V>(
  market: AdminMarket,
  onClose: () => void,
  success: string | ((fresh: AdminMarket) => string),
  send: (variables: V) => Promise<AdminMarket>,
) {
  const apply = useApplyMarket(market.id);
  const queryClient = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [fieldError, setFieldError] = useState<FieldError>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pendingAtRead, setPendingAtRead] = useState<number | null>(null);
  const mutation = useMutation({
    mutationFn: send,
    onMutate: () => {
      setPendingAtRead(null);
      setFieldError(null);
      setRefusal(null);
    },
    onSuccess: async (fresh) => {
      toaster.create({
        type: 'success',
        title: typeof success === 'string' ? success : success(fresh),
      });
      onClose();
      await apply(fresh);
    },
    onError: (error) => {
      sessionChanged(error);
      const failure = reviewFailure(error);
      if (failure.kind === 'toast') {
        // Another account's cookie: the page drops this dialog once the session names the admin
        // really signed in, so the refusal is a toast that outlives it.
        toaster.create({ type: 'error', title: failure.message });
        onClose();
        return;
      }
      if (failure.kind === 'field')
        setFieldError({ field: failure.field, message: failure.message });
      else setRefusal(failure.message);
      if (failure.refresh) {
        if (
          isApiError(error, 'VALIDATION_ERROR') &&
          validationMessage(error) === SEMANTIC_REVIEW_PENDING
        ) {
          // Snapshot before starting the refetch. A failed read keeps the old receipt and count.
          setPendingAtRead(
            queryClient.getQueryState(adminMarketKey(market.id))?.dataUpdateCount ?? 0,
          );
        }
        void queryClient.invalidateQueries({ queryKey: adminMarketKey(market.id) });
      }
    },
  });
  const errorOf = (field: ReviewField) => (fieldError?.field === field ? fieldError.message : null);
  return { mutation, errorOf, refusal, pendingAtRead };
}

/**
 * The frame every review dialog shares: the title, what the write does, the fields, a refusal above
 * the buttons, 취소 and the confirm. Pinned while the write runs — 취소, Esc and the backdrop wait, as
 * `ConfirmDialog`'s do. `testId` names the content, `-confirm`, `-cancel` and `-refusal`. The 규칙
 * 보충's dialogs (#80, market-supplement-dialogs.tsx) are drawn in it too.
 */
export function ReviewDialogShell({
  testId,
  title,
  body,
  confirmLabel,
  pending,
  confirmDisabled,
  refusal,
  onClose,
  onConfirm,
  children,
}: {
  testId: string;
  title: string;
  body: string;
  confirmLabel: string;
  pending: boolean;
  confirmDisabled: boolean;
  refusal: string | null;
  onClose: () => void;
  onConfirm: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(details) => {
        if (!details.open && !pending) onClose();
      }}
      lazyMount
      unmountOnExit
      closeOnInteractOutside={!pending}
      closeOnEscape={!pending}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content data-testid={testId}>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (!pending && !confirmDisabled) onConfirm();
              }}
            >
              <Dialog.Header>
                <Dialog.Title>{title}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">
                  <Dialog.Description color="fg">{body}</Dialog.Description>
                  {children}
                  {refusal !== null && (
                    <Alert.Root status="error" role="alert" data-testid={`${testId}-refusal`}>
                      <Alert.Indicator />
                      <Alert.Content>
                        <Alert.Description>{refusal}</Alert.Description>
                      </Alert.Content>
                    </Alert.Root>
                  )}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={onClose}
                  data-testid={`${testId}-cancel`}
                >
                  {copy.cancel}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  loading={pending}
                  disabled={confirmDisabled}
                  data-testid={`${testId}-confirm`}
                >
                  {confirmLabel}
                </Button>
              </Dialog.Footer>
            </form>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

/**
 * A reason (or a 반려's 설명): required, at most APPROVAL_REASON_MAX_LENGTH characters, recorded in
 * the 검수 기록 with the admin and the time — or, under another `hint`, where the 규칙 보충's reasons
 * go (#80). `testId` names the textarea and `-error` its refusal.
 */
export function ReasonField({
  testId,
  label,
  value,
  onChange,
  error,
  disabled,
  hint = copy.adminMarketReviewReasonHint,
}: {
  testId: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  disabled: boolean;
  hint?: string;
}) {
  return (
    <Field.Root invalid={error !== null} required>
      <Field.Label>{label}</Field.Label>
      <Textarea
        rows={3}
        value={value}
        maxLength={APPROVAL_REASON_MAX_LENGTH}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        data-testid={testId}
      />
      <Field.HelperText>{hint}</Field.HelperText>
      <Field.ErrorText data-testid={`${testId}-error`}>{error}</Field.ErrorText>
    </Field.Root>
  );
}

/**
 * 승인's fields: every checklist item in MARKET_REVIEW_CHECKLIST order, a checkbox whose label is the
 * item's name with its line of what to confirm under it (#172 item 4) — the test id on the label
 * element, so a click on it is the click that checks — then the reason, then (`warning`, #402) the
 * 자동 검증's warnings and the 경고 무시 사유 they ask for. The bulk approval passes none: a market
 * with a warning is refused there and goes to its own review (ADR-0224).
 */
export function ApproveFields({
  checked,
  onToggle,
  reason,
  onReason,
  reasonError,
  checklistError,
  disabled,
  warning,
}: {
  checked: readonly MarketReviewChecklistItem[];
  onToggle: (item: MarketReviewChecklistItem, on: boolean) => void;
  reason: string;
  onReason: (value: string) => void;
  reasonError: string | null;
  checklistError: string | null;
  disabled: boolean;
  warning?: {
    /** The panel's line of the run: its warnings by name. */
    line: string;
    rows?: ValidationCheckRow[];
    value: string;
    onChange: (value: string) => void;
    error: string | null;
  };
}) {
  return (
    <Stack gap="4">
      <Stack gap="2" data-testid="market-review-checklist">
        <Text fontWeight="medium">{copy.adminMarketReviewChecklist}</Text>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminMarketReviewChecklistHint}
        </Text>
        {MARKET_REVIEW_CHECKLIST.map((item) => (
          <Checkbox.Root
            key={item}
            checked={checked.includes(item)}
            onCheckedChange={(details) => onToggle(item, details.checked === true)}
            disabled={disabled}
            colorPalette="brand"
            alignItems="flex-start"
            data-testid={`market-review-check-${item}`}
          >
            <Checkbox.HiddenInput />
            <Checkbox.Control mt="0.5" />
            <Stack gap="0">
              <Checkbox.Label>{REVIEW_CHECK_LABEL[item]}</Checkbox.Label>
              <Text fontSize="sm" color="fg.muted">
                {REVIEW_CHECK_HINT[item]}
              </Text>
            </Stack>
          </Checkbox.Root>
        ))}
        {checklistError !== null && (
          <Text fontSize="sm" color="fg.error" data-testid="market-review-checklist-error">
            {checklistError}
          </Text>
        )}
      </Stack>
      <ReasonField
        testId="market-review-approve-reason"
        label={copy.adminMarketReviewReason}
        value={reason}
        onChange={onReason}
        error={reasonError}
        disabled={disabled}
      />
      {warning !== undefined && (
        <Stack gap="2">
          <Alert.Root status="warning" data-testid="market-review-approve-warnings">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{warning.line}</Alert.Description>
              {warning.rows && warning.rows.length > 0 && (
                <Stack as="ul" gap="2" listStyleType="none">
                  {warning.rows.map((row) => (
                    <ValidationCheckItem key={row.check} row={row} approval />
                  ))}
                </Stack>
              )}
            </Alert.Content>
          </Alert.Root>
          <ReasonField
            testId="market-review-warning-reason"
            label={copy.adminMarketReviewWarningReason}
            hint={copy.adminMarketReviewWarningReasonHint}
            value={warning.value}
            onChange={warning.onChange}
            error={warning.error}
            disabled={disabled}
          />
        </Stack>
      )}
    </Stack>
  );
}

const OPEN_TIMING_LABEL: Record<OpenTiming, string> = {
  immediate: copy.adminMarketReviewOpenImmediate,
  scheduled: copy.adminMarketReviewOpenScheduled,
};
const OPEN_TIMING_HINT: Record<OpenTiming, string> = {
  immediate: copy.adminMarketReviewOpenImmediateHint,
  scheduled: copy.adminMarketReviewOpenScheduledHint,
};

/**
 * 승인's 공개 방식 (#404, M15-D11): 즉시 공개 or 예약 공개, each with its line, and under 예약 the
 * time as a KST `datetime-local` (`approveOpenDraft`'s sentence or the server's refusal under it).
 * Only the single approval draws it; the seed's bulk approval sends none (ADR-0213).
 */
function OpenTimingFields({
  timing,
  onTiming,
  local,
  onLocal,
  timingError,
  atError,
  disabled,
}: {
  timing: OpenTiming | null;
  onTiming: (timing: OpenTiming) => void;
  local: string;
  onLocal: (value: string) => void;
  timingError: string | null;
  atError: string | null;
  disabled: boolean;
}) {
  return (
    <Stack gap="3" data-testid="market-review-open-timing">
      <Field.Root invalid={timingError !== null} required>
        <RadioGroup.Root
          name="open-timing"
          value={timing}
          onValueChange={(details) => {
            const picked = OPEN_TIMINGS.find((value) => value === details.value);
            if (picked !== undefined) onTiming(picked);
          }}
          disabled={disabled}
          colorPalette="brand"
        >
          <RadioGroup.Label fontWeight="medium" mb="1">
            {copy.adminMarketReviewOpenTiming}
          </RadioGroup.Label>
          <Stack gap="3">
            {OPEN_TIMINGS.map((value) => (
              <RadioGroup.Item
                key={value}
                value={value}
                alignItems="flex-start"
                data-testid={`market-review-open-${value}`}
              >
                <RadioGroup.ItemHiddenInput />
                <RadioGroup.ItemIndicator mt="0.5" />
                <Stack gap="0">
                  <RadioGroup.ItemText>{OPEN_TIMING_LABEL[value]}</RadioGroup.ItemText>
                  <Text fontSize="sm" color="fg.muted">
                    {OPEN_TIMING_HINT[value]}
                  </Text>
                </Stack>
              </RadioGroup.Item>
            ))}
          </Stack>
        </RadioGroup.Root>
        <Field.ErrorText data-testid="market-review-open-timing-error">
          {timingError}
        </Field.ErrorText>
      </Field.Root>
      {timing === 'scheduled' && (
        <Field.Root invalid={atError !== null} required>
          <Field.Label>{copy.adminMarketReviewOpenAt}</Field.Label>
          <Input
            type="datetime-local"
            value={local}
            onChange={(event) => onLocal(event.target.value)}
            disabled={disabled}
            maxW="56"
            data-testid="market-review-open-at"
          />
          <Field.ErrorText data-testid="market-review-open-at-error">{atError}</Field.ErrorText>
        </Field.Root>
      )}
    </Stack>
  );
}

/**
 * 승인 (REVIEW → SCHEDULED): the confirm waits for every item and a reason (`approveDraft`) and a
 * 공개 방식 (#404, M15-D11, `approveOpenDraft`): 즉시 — the worker opens the market at its next open
 * scan — or 예약 at a time ahead, which opens on the market's own scheduled open while that is ahead
 * (`initialOpenChoice`).
 */
function ApproveDialog({ market, onClose }: { market: AdminMarket; onClose: () => void }) {
  const operatorId = useOperatorId();
  const [checked, setChecked] = useState<MarketReviewChecklistItem[]>([]);
  const [reasonText, setReasonText] = useState('');
  const [warningText, setWarningText] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [resultReason, setResultReason] = useState('');
  // The clock the dialog opened at: the 예약 time's check while typing; the confirm checks again.
  const [openedAt] = useState(() => Date.now());
  const [initial] = useState(() => initialOpenChoice(market.scheduledOpenAt, openedAt));
  // The stored scheduled open the dialog read: an edit in review moves it without a new 내용 버전,
  // and the 예약 default must not send the old instant over the new one (#404). The server compares
  // it too (`expectedScheduledOpenAt`), since this screen learns of another admin's edit late.
  const [readOpenAt] = useState(() => market.scheduledOpenAt);
  // Tags may change independently of contentVersion. Confirm only the displayed list in order.
  const [generatedTags] = useState(() => pendingGeneratedTags(market));
  const tagsChanged = generatedTagsChanged(generatedTags, market);
  const openMoved = scheduledOpenMoved(readOpenAt, market.scheduledOpenAt);
  const [timing, setTiming] = useState<OpenTiming | null>(initial.timing);
  const [local, setLocal] = useState(initial.local);
  const [sentLocal, setSentLocal] = useState<string | null>(null);
  const [lateAt, setLateAt] = useState<string | null>(null);
  const open = approveOpenDraft(timing, local, market, openedAt);
  // A source may be unreachable only at approval. Remember the refusal for this dialog's
  // original request and version even when the next detail read reports no warnings (#437).
  const [heldWarnings, setHeldWarnings] = useState(() =>
    approvalWarnings(market.review.validation, market),
  );
  const reviewed = useReviewedRequest(market);
  const stale = reviewed.changed || reviewed.versionChanged || openMoved || tagsChanged;
  const run = market.review.validation;
  // Only a new read may update an origin. The old GET must not replace a newer approval refusal.
  const [lastRead, setLastRead] = useState(run);
  const warnings = stale
    ? null
    : lastRead === run
      ? heldWarnings
      : withCompletedReview(heldWarnings, run, market);
  if (lastRead !== run) setLastRead(run);
  // Consent written before the poll returned cannot cover the new findings.
  if (!stale && warnings !== heldWarnings) {
    setHeldWarnings(warnings);
    setWarningText('');
    setConfirmed(false);
    setResultReason('');
  }
  const result = resultConfirmation(warnings, confirmed, resultReason);
  const draft = approveDraft(checked, reasonText, warningText, warnings !== null);
  const queryClient = useQueryClient();
  const { mutation, errorOf, refusal, pendingAtRead } = useReviewWrite(
    market,
    onClose,
    (approved) => reviewWriteSuccess('approve', approved.status, timing ?? undefined),
    async ({
      requestId,
      version,
      generatedTags: approvedTags,
      checklist,
      reason,
      override,
      openTiming,
      scheduledOpenAt,
      expectedScheduledOpenAt,
      by,
    }: ApproveVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/approve', {
          params: { path: { id: market.id } },
          body: {
            requestId,
            version,
            checklist,
            reason,
            ...override,
            ...(approvedTags === undefined ? {} : { generatedTags: approvedTags }),
            openTiming,
            ...(scheduledOpenAt === null ? {} : { scheduledOpenAt }),
            expectedScheduledOpenAt,
            expectedAccountId: by,
          },
        }),
      ).data,
  );
  // A reviewer in another tab may have started a check after this dialog opened.
  // Hold that refusal until the detail reports a terminal status for this version.
  const refusedPending = pendingAtRead !== null;
  const waitingForReview = semanticApprovalBlocked(
    market.review.semanticReview?.status,
    pendingAtRead,
    queryClient.getQueryState(adminMarketKey(market.id))?.dataUpdateCount,
  );
  // The server's refusal of the 예약 time holds while the field holds what was sent.
  const serverAtError = sentLocal === local ? errorOf('scheduledOpenAt') : null;
  // Said, and holding the confirm, under the 예약 time alone: 즉시 hides the field (Codex review).
  const atError =
    timing === 'scheduled'
      ? (open.atError ?? (lateAt === local ? copy.errMarketReviewOpenNotAhead : null))
      : null;
  return (
    <ReviewDialogShell
      testId="market-review-approve-dialog"
      title={copy.adminMarketReviewApproveTitle}
      body={copy.adminMarketReviewApproveBody}
      confirmLabel={copy.adminMarketReviewApprove}
      pending={mutation.isPending}
      confirmDisabled={
        !draft.ready ||
        result === null ||
        !open.ready ||
        atError !== null ||
        operatorId === undefined ||
        stale ||
        waitingForReview ||
        validationBlocksApproval(run, market)
      }
      refusal={
        (!stale && waitingForReview ? copy.adminSemanticWaitForApproval : null) ??
        (!reviewed.changed && !reviewed.versionChanged && tagsChanged
          ? copy.adminGeneratedTagsChanged
          : null) ??
        (refusedPending ? null : refusal) ??
        (reviewed.changed
          ? copy.adminMarketReviewRequestChanged
          : reviewed.versionChanged
            ? copy.adminMarketReviewVersionChanged
            : openMoved
              ? copy.adminMarketReviewOpenMoved
              : null)
      }
      onClose={onClose}
      onConfirm={() => {
        const { requestId, version } = reviewed;
        if (
          operatorId === undefined ||
          requestId === null ||
          stale ||
          open.openTiming === null ||
          !result ||
          waitingForReview
        )
          return;
        // The 예약 time passed while the dialog stood open: said under the field, not sent.
        if (
          open.scheduledOpenAt !== null &&
          new Date(open.scheduledOpenAt).getTime() <= Date.now()
        ) {
          setLateAt(local);
          return;
        }
        setSentLocal(local);
        mutation.mutate(
          {
            requestId,
            version,
            generatedTags,
            checklist: draft.checklist,
            reason: draft.reason,
            override: { ...approvalOverride(draft.warningReason, warnings), ...result },
            openTiming: open.openTiming,
            scheduledOpenAt: open.scheduledOpenAt,
            expectedScheduledOpenAt: readOpenAt,
            by: operatorId,
          },
          {
            onError: (error) => {
              const warning = approvalWarningRefusal(error, run);
              if (warning !== null) {
                setHeldWarnings(warning);
                setWarningText('');
                setConfirmed(false);
                setResultReason('');
              }
            },
          },
        );
      }}
    >
      {generatedTags !== undefined && (
        <Stack gap="1" data-testid="market-review-generated-tags">
          <Text fontWeight="medium">{copy.adminGeneratedApproveTags}</Text>
          <Text fontSize="sm" overflowWrap="anywhere">
            {generatedTags.join(', ')}
          </Text>
          <Text fontSize="sm" color="fg.muted">
            {copy.adminGeneratedApproveTagsHint}
          </Text>
        </Stack>
      )}
      <ApproveFields
        checked={checked}
        onToggle={(item, on) =>
          setChecked((held) => (on ? [...held, item] : held.filter((other) => other !== item)))
        }
        reason={reasonText}
        onReason={setReasonText}
        reasonError={errorOf('reason')}
        checklistError={errorOf('checklist')}
        disabled={mutation.isPending}
        warning={
          warnings !== null
            ? {
                line: warnings.line,
                rows: warnings.rows,
                value: warningText,
                onChange: setWarningText,
                error: errorOf('warningReason'),
              }
            : undefined
        }
      />
      {needsResultConfirmation(warnings) && (
        <Stack gap="3">
          <Checkbox.Root
            checked={confirmed}
            onCheckedChange={({ checked }) => setConfirmed(checked === true)}
            disabled={mutation.isPending}
            data-testid="market-review-result-unconfirmed"
          >
            <Checkbox.HiddenInput autoComplete="off" />
            <Checkbox.Control />
            <Checkbox.Label>{copy.adminSemanticResultUnconfirmed}</Checkbox.Label>
          </Checkbox.Root>
          <ReasonField
            testId="market-review-result-reason"
            label={copy.adminSemanticResultReason}
            hint={copy.adminSemanticResultHint}
            value={resultReason}
            onChange={setResultReason}
            error={errorOf('resultUnconfirmedReason')}
            disabled={mutation.isPending}
          />
        </Stack>
      )}
      <OpenTimingFields
        timing={timing}
        onTiming={setTiming}
        local={local}
        onLocal={setLocal}
        timingError={errorOf('openTiming')}
        atError={atError ?? serverAtError}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}

/** 반려's fields: the reason from the list (the checklist's names and 기타), then the 설명. */
export function RejectFields({
  value,
  onValue,
  description,
  onDescription,
  reasonError,
  descriptionError,
  disabled,
}: {
  value: string;
  onValue: (value: string) => void;
  description: string;
  onDescription: (value: string) => void;
  reasonError: string | null;
  descriptionError: string | null;
  disabled: boolean;
}) {
  return (
    <Stack gap="4">
      <Field.Root invalid={reasonError !== null} required>
        <Field.Label>{copy.adminMarketReviewRejectReason}</Field.Label>
        <NativeSelect.Root disabled={disabled}>
          <NativeSelect.Field
            value={value}
            onChange={(event) => onValue(event.target.value)}
            placeholder={copy.adminMarketReviewRejectReasonPlaceholder}
            data-testid="market-review-reject-reason"
          >
            {MARKET_REJECT_REASONS.map((reason) => (
              <option key={reason} value={reason}>
                {REJECT_REASON_LABEL[reason]}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        <Field.ErrorText data-testid="market-review-reject-reason-error">
          {reasonError}
        </Field.ErrorText>
      </Field.Root>
      <ReasonField
        testId="market-review-reject-description"
        label={copy.adminMarketReviewRejectDescription}
        value={description}
        onChange={onDescription}
        error={descriptionError}
        disabled={disabled}
      />
    </Stack>
  );
}

/** 반려 (REVIEW → DRAFT): the confirm waits for a reason picked and a 설명 (`rejectDraft`). */
function RejectDialog({ market, onClose }: { market: AdminMarket; onClose: () => void }) {
  const operatorId = useOperatorId();
  const [value, setValue] = useState('');
  const [description, setDescription] = useState('');
  const draft = rejectDraft(value, description);
  const reviewed = useReviewedRequest(market);
  const { mutation, errorOf, refusal } = useReviewWrite(
    market,
    onClose,
    copy.adminMarketReviewRejected,
    async ({ requestId, rejectReason, reason, by }: RejectVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/reject', {
          params: { path: { id: market.id } },
          body: { requestId, rejectReason, reason, expectedAccountId: by },
        }),
      ).data,
  );
  return (
    <ReviewDialogShell
      testId="market-review-reject-dialog"
      title={copy.adminMarketReviewRejectTitle}
      body={copy.adminMarketReviewRejectBody}
      confirmLabel={copy.adminMarketReviewReject}
      pending={mutation.isPending}
      confirmDisabled={!draft.ready || operatorId === undefined || reviewed.changed}
      refusal={refusal ?? (reviewed.changed ? copy.adminMarketReviewRequestChanged : null)}
      onClose={onClose}
      onConfirm={() => {
        const { requestId } = reviewed;
        if (operatorId === undefined || requestId === null || draft.rejectReason === null) return;
        mutation.mutate({
          requestId,
          rejectReason: draft.rejectReason,
          reason: draft.reason,
          by: operatorId,
        });
      }}
    >
      <RejectFields
        value={value}
        onValue={setValue}
        description={description}
        onDescription={setDescription}
        reasonError={errorOf('rejectReason')}
        descriptionError={errorOf('reason')}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}

/**
 * 초안으로 되돌리기 (REVIEW or SCHEDULED → DRAFT), open to every admin, the creator too (#172 item 6):
 * what it does in each status — in review the submitter's own retracts the request and anyone
 * else's rejects it with this reason; from scheduled the market leaves the public screens — and the
 * reason (`revertDraft`).
 */
function RevertDialog({ market, onClose }: { market: AdminMarket; onClose: () => void }) {
  const operatorId = useOperatorId();
  const [reasonText, setReasonText] = useState('');
  const draft = revertDraft(reasonText);
  const { mutation, errorOf, refusal } = useReviewWrite(
    market,
    onClose,
    copy.adminMarketReviewReverted,
    async ({ reason, by }: RevertVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/revert', {
          params: { path: { id: market.id } },
          body: { reason, expectedAccountId: by },
        }),
      ).data,
  );
  return (
    <ReviewDialogShell
      testId="market-review-revert-dialog"
      title={copy.adminMarketReviewRevertTitle}
      body={
        market.status === 'scheduled'
          ? copy.adminMarketReviewRevertScheduledBody
          : copy.adminMarketReviewRevertReviewBody
      }
      confirmLabel={copy.adminMarketReviewRevert}
      pending={mutation.isPending}
      confirmDisabled={!draft.ready || operatorId === undefined}
      refusal={refusal}
      onClose={onClose}
      onConfirm={() => {
        if (operatorId !== undefined) mutation.mutate({ reason: draft.reason, by: operatorId });
      }}
    >
      <ReasonField
        testId="market-review-revert-reason"
        label={copy.adminMarketReviewReason}
        value={reasonText}
        onChange={setReasonText}
        error={errorOf('reason')}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}

/**
 * '결과 선공개 의심' 보류 and its 해제 (#406, ADR-0228; M15-D12 '관리자 1인이 사유와 함께 거는 … 보류(1인이
 * 해제)'): the reason alone, as 되돌리기's. The hold keeps a due 개장 예정 market from opening; the
 * release ends that hold alone — a shortfall and the other 공개 보류 reasons are released by no
 * reason. The release names the hold the dialog showed when it opened (`holdId`, its reason shown
 * above the field), held as the approval holds its request: a detail read again meanwhile does
 * not move it. A hold set or released by another admin meanwhile — or released and set again —
 * is refused above the buttons and the detail read again (`reviewFailure`). Once the release's
 * hold is not the active one — refused as changed since read, or the detail read again shows
 * another hold or none — its confirm stays off and the dialog says to close it and open it again
 * on the hold now active (`knownResultHoldReleaseStale`, #406 review).
 */
function KnownResultHoldDialog({
  market,
  release,
  onClose,
}: {
  market: AdminMarket;
  release: boolean;
  onClose: () => void;
}) {
  const operatorId = useOperatorId();
  // The hold on screen when the dialog opened: the one the reason is written for.
  const [shownHold] = useState(() => market.openReadiness.knownResultHold);
  const [reasonText, setReasonText] = useState('');
  const draft = revertDraft(reasonText);
  const { mutation, errorOf, refusal } = useReviewWrite(
    market,
    onClose,
    release ? copy.adminKnownResultHoldReleased : copy.adminKnownResultHoldSetDone,
    async ({ reason, by }: RevertVariables) =>
      unwrap(
        release
          ? await api.POST('/api/v1/admin/markets/{id}/known-result-hold/release', {
              params: { path: { id: market.id } },
              body: { holdId: shownHold?.id ?? '', reason, expectedAccountId: by },
            })
          : await api.POST('/api/v1/admin/markets/{id}/known-result-hold', {
              params: { path: { id: market.id } },
              body: { reason, expectedAccountId: by },
            }),
      ).data,
  );
  const testId = release ? 'market-known-result-hold-release' : 'market-known-result-hold-set';
  const stale =
    release &&
    knownResultHoldReleaseStale(
      shownHold?.id ?? null,
      market.openReadiness.knownResultHold?.id ?? null,
      refusal === copy.errKnownResultHoldChanged,
    );
  return (
    <ReviewDialogShell
      testId={`${testId}-dialog`}
      title={release ? copy.adminKnownResultHoldReleaseTitle : copy.adminKnownResultHoldSetTitle}
      body={release ? copy.adminKnownResultHoldReleaseBody : copy.adminKnownResultHoldSetBody}
      confirmLabel={release ? copy.adminKnownResultHoldRelease : copy.adminKnownResultHoldSet}
      pending={mutation.isPending}
      confirmDisabled={
        !draft.ready || operatorId === undefined || (release && shownHold === null) || stale
      }
      refusal={refusal ?? (stale ? copy.adminKnownResultHoldMoved : null)}
      onClose={onClose}
      onConfirm={() => {
        if (operatorId !== undefined) mutation.mutate({ reason: draft.reason, by: operatorId });
      }}
    >
      {release && shownHold !== null && (
        <Text fontSize="sm" whiteSpace="pre-wrap" data-testid={`${testId}-target`}>
          <Text as="span" fontWeight="medium">
            {copy.adminKnownResultHoldReleaseTarget}
          </Text>{' '}
          {shownHold.reason}
        </Text>
      )}
      <ReasonField
        testId={`${testId}-reason`}
        label={copy.adminMarketReviewReason}
        value={reasonText}
        onChange={setReasonText}
        error={errorOf('reason')}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}

/**
 * 예정 개장 시각 변경's fields: the market's scheduled open and close as they stand, the new time as a
 * KST `datetime-local` like the form's — the order rule's sentence under it as soon as it is broken
 * (`rescheduleDraft`), or the server's refusal — then the reason.
 */
export function RescheduleFields({
  market,
  local,
  onLocal,
  atError,
  reason,
  onReason,
  reasonError,
  disabled,
}: {
  market: Pick<AdminMarket, 'scheduledOpenAt' | 'closeAt'>;
  local: string;
  onLocal: (value: string) => void;
  atError: string | null;
  reason: string;
  onReason: (value: string) => void;
  reasonError: string | null;
  disabled: boolean;
}) {
  return (
    <Stack gap="4">
      <Text fontSize="sm" color="fg.muted" data-testid="market-review-reschedule-current">
        {copy.adminMarketScheduledOpenAt}{' '}
        {market.scheduledOpenAt === null ? '—' : formatKst(market.scheduledOpenAt)} ·{' '}
        {copy.adminMarketCloseAt} {formatKst(market.closeAt)}
      </Text>
      <Field.Root invalid={atError !== null} required>
        <Field.Label>{copy.adminMarketReviewRescheduleAt}</Field.Label>
        <Input
          type="datetime-local"
          value={local}
          onChange={(event) => onLocal(event.target.value)}
          disabled={disabled}
          data-testid="market-review-reschedule-at"
        />
        <Field.HelperText>{copy.adminMarketReviewRescheduleAtHint}</Field.HelperText>
        <Field.ErrorText data-testid="market-review-reschedule-at-error">{atError}</Field.ErrorText>
      </Field.Root>
      <ReasonField
        testId="market-review-reschedule-reason"
        label={copy.adminMarketReviewReason}
        value={reason}
        onChange={onReason}
        error={reasonError}
        disabled={disabled}
      />
    </Stack>
  );
}

/**
 * 예정 개장 시각 변경 (SCHEDULED, no new review; ADR-0093 decision 3 '#21 앞당긴 개장'): the field
 * opens on the time the market holds, and the confirm waits until it moves to an ordered instant
 * and a reason is typed (`rescheduleDraft`). A refusal of the time — the order, or 'unchanged'
 * after another admin's change — goes under the field while the field holds the time it was sent
 * with. A time at or before now opens the market in the same write (#21, ADR-0100), and the toast
 * says so.
 */
function RescheduleDialog({ market, onClose }: { market: AdminMarket; onClose: () => void }) {
  const operatorId = useOperatorId();
  const [local, setLocal] = useState(() =>
    market.scheduledOpenAt === null ? '' : isoToKstLocal(market.scheduledOpenAt),
  );
  const [reasonText, setReasonText] = useState('');
  const [sentLocal, setSentLocal] = useState<string | null>(null);
  const draft = rescheduleDraft(local, reasonText, market);
  const { mutation, errorOf, refusal } = useReviewWrite(
    market,
    onClose,
    (moved) => reviewWriteSuccess('reschedule', moved.status),
    async ({ scheduledOpenAt, reason, by }: RescheduleVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/reschedule', {
          params: { path: { id: market.id } },
          body: { scheduledOpenAt, reason, expectedAccountId: by },
        }),
      ).data,
  );
  // The server's refusal of the time holds while the field holds what was sent; the rule's own
  // sentence comes first once the admin types again.
  const serverAtError = sentLocal === local ? errorOf('scheduledOpenAt') : null;
  return (
    <ReviewDialogShell
      testId="market-review-reschedule-dialog"
      title={copy.adminMarketReviewRescheduleTitle}
      body={copy.adminMarketReviewRescheduleBody}
      confirmLabel={copy.adminMarketReviewReschedule}
      pending={mutation.isPending}
      confirmDisabled={!draft.ready || operatorId === undefined}
      refusal={refusal}
      onClose={onClose}
      onConfirm={() => {
        if (operatorId === undefined || draft.scheduledOpenAt === null) return;
        setSentLocal(local);
        mutation.mutate({
          scheduledOpenAt: draft.scheduledOpenAt,
          reason: draft.reason,
          by: operatorId,
        });
      }}
    >
      <RescheduleFields
        market={market}
        local={local}
        onLocal={setLocal}
        atError={draft.atError ?? serverAtError}
        reason={reasonText}
        onReason={setReasonText}
        reasonError={errorOf('reason')}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}
