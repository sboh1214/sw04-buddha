'use client';

import { Checkbox, Field, Input, RadioGroup, Stack, Text } from '@chakra-ui/react';
import {
  MARKET_PAUSE_PATHS,
  MARKET_PAUSE_REASONS,
  MARKET_PAUSE_REVIEW_RESULTS,
  type MarketPausePath,
  type MarketPauseReason,
  type MarketPauseReviewResult,
  pauseReasonNeedsPublishedAt,
  pauseReasonNeedsReview,
  statusSupersedes,
} from '@buddha/shared';
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { adminMarketKey, applyMarket, invalidateMarket } from '@/hooks/use-admin-markets';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminMarket, type Me, api, unwrap } from '@/lib/api';
import { PAUSE_REASON_LABEL, PAUSE_REVIEW_RESULT_LABEL } from '@/lib/market-admin';
import {
  PAUSE_PATH_HINT,
  PAUSE_PATH_LABEL,
  PAUSE_REASON_HINT,
  PAUSE_REVIEW_RESULT_HINT,
  type PauseField,
  type PausePreset,
  type PauseWrite,
  currentPause,
  pauseDecisionDraft,
  pauseDecisionSuccess,
  pauseDraft,
  pauseFailure,
  pauseNoticeChanged,
  pauseNoticeDraft,
  pauseNoticeTarget,
  pauseOffer,
  publishedAtWait,
} from '@/lib/market-pause';
import { isAccessRefusal, readRefusal } from '@/lib/query-client';
import { ReasonField, ReviewDialogShell } from './market-review-dialogs';

/**
 * The 거래 일시 중단's dialogs (#114, ADR-0102; ADR-0093 decision 1 #173 items 2–4, decision 3 '#114
 * 조기 결과의 공개 시각', the owner's answers Q1·Q2 of 2026-11-02): 거래 일시 중단 (one admin, at once:
 * a reason of the three, the note, and for an early result the publication instant in KST — opened
 * from a 의미 변경 반려 as 실질 기준 변경 with the 반려's 설명, `offer`), 공개 안내 추가, and 재개·조기
 * 마감 (one admin, at once: the path, a 실질 기준 변경 pause's review result — 판정 불가 turns 재개
 * off, as an early result's pause does, ADR-0223 — and the reason).
 * Drawn in the review's frame (`ReviewDialogShell`), each confirm off until what it would send is
 * whole and until the admin on screen is known (`useOperatorId`, ADR-0092): every write names that
 * admin. Mounted only while the panel holds it for the admin who opened it (`useHeldForOperator`),
 * so what was picked and typed for A goes with it once `['me']` turns to B (ADR-0092 answer 1).
 * 재개·조기 마감 names the pause it was opened on (`pauseId`, `usePinnedPause`). A refusal stays in
 * the dialog, under the field it is about or above the buttons (`pauseFailure`); another account's
 * cookie closes it with a toast.
 * Sent, it closes with a toast and the market as the write committed it goes on screen
 * (`applyMarket`) — and the panel puts focus on what took the button's place (`onClose(true)`).
 */

export type PauseDialogKind = 'pause' | 'offer' | 'notice' | 'decide';

export function PauseDialog({
  kind,
  market,
  readAt,
  onClose,
}: {
  kind: PauseDialogKind;
  market: AdminMarket;
  readAt: number;
  onClose: (sent: boolean) => void;
}) {
  switch (kind) {
    case 'pause':
      return <PauseMarketDialog market={market} preset={null} onClose={onClose} />;
    case 'offer':
      return (
        <PauseMarketDialog market={market} preset={pauseOffer(market, readAt)} onClose={onClose} />
      );
    case 'notice':
      return <AppendNoticeDialog market={market} onClose={onClose} />;
    case 'decide':
      return <DecidePauseDialog market={market} onClose={onClose} />;
  }
}

/**
 * The pause a 재개·조기 마감 dialog was opened on, kept from its first draw — a refetch while it is open
 * must not move it — with its reason, which says whether a review result is asked; sent as
 * `pauseId`, so a pause resumed and another made meanwhile gets no path its admin picked for the
 * old one (the server refuses it 'stale'). `changed` once the market's current pause is another
 * (or none): the dialog says so and its confirm stays off.
 */
function usePinnedPause(market: AdminMarket) {
  const [pause] = useState(() => currentPause(market));
  return { pause, changed: pause === null || currentPause(market)?.id !== pause.id };
}

/** What each write sends, taken from the dialog when its confirm is pressed; `by` is the admin. */
interface PauseVariables {
  reason: MarketPauseReason;
  note: string;
  resultPublishedAt: string | null;
  nextNoticeAt: string;
  by: string;
}
interface NoticeVariables {
  pauseId: string;
  expectedRevision: number;
  note: string;
  nextNoticeAt: string;
  by: string;
}
interface DecideVariables {
  pauseId: string;
  path: MarketPausePath;
  reviewResult: MarketPauseReviewResult | null;
  reason: string;
  by: string;
}

// Both reads can retain the previous admin's data after a background refusal.
// A subsequent transport error or local patch does not restore this permission.
export function pausePublicationRefusal(client: QueryClient, id: string) {
  for (const key of [ME_QUERY_KEY, adminMarketKey(id)]) {
    const error = readRefusal(client, key) ?? client.getQueryState(key)?.error;
    if (!isAccessRefusal(error)) continue;
    if (error.code === 'ONBOARDING_REQUIRED') return copy.errPostOnboarding;
    return error.status === 401 || error.code === 'UNAUTHENTICATED'
      ? copy.errUnauthenticated
      : copy.adminOnly;
  }
  return null;
}

// A status event orders whole episodes, including resume and another pause.
// Within the same episode only the notice revision orders these publications.
// Keep a read that already includes this write (or a later one), but an unrelated
// refresh must not hide the committed notice if the next GET fails.
export function applyPausePublication(client: QueryClient, fresh: AdminMarket) {
  const held = client.getQueryData<AdminMarket>(adminMarketKey(fresh.id));
  if (held) {
    const cached = pauseNoticeTarget(held);
    const published = pauseNoticeTarget(fresh);
    if (
      statusSupersedes(held, fresh) ||
      (held.statusEventId === fresh.statusEventId &&
        cached &&
        published &&
        cached.pauseId === published.pauseId &&
        cached.expectedRevision >= published.expectedRevision)
    )
      return invalidateMarket(client, fresh.id);
  }
  return applyMarket(client, fresh.id, fresh);
}

/**
 * One pause write: sent as the admin on screen, its refusal said where `pauseFailure` puts it — the
 * detail read again when the screen behind is out of date — and its answer applied. `success` is
 * the toast, or how to say it from the market the write answered with (재개·조기 마감's).
 */
function usePauseWrite<V extends { by: string }>(
  market: AdminMarket,
  onClose: (sent: boolean) => void,
  write: PauseWrite,
  success: string | ((fresh: AdminMarket) => string),
  send: (variables: V) => Promise<AdminMarket>,
) {
  const queryClient = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [fieldError, setFieldError] = useState<{ field: PauseField; message: string } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const publication = write === 'pause' || write === 'notice';
  const denied = publication ? pausePublicationRefusal(queryClient, market.id) : null;
  const stillHere = (by: string) =>
    queryClient.getQueryData<Me>(ME_QUERY_KEY)?.id === by &&
    !pausePublicationRefusal(queryClient, market.id);
  const mutation = useMutation({
    mutationFn: (variables: V) => {
      // A refusal can land after the last render, even after onMutate.
      if (publication && !stillHere(variables.by)) throw new Error(copy.sessionChanged);
      return send(variables);
    },
    // A public announcement or stop must not queue offline and run later.
    ...(publication ? { networkMode: 'always' as const, retry: false } : {}),
    onMutate: () => {
      setFieldError(null);
      setRefusal(null);
    },
    onSuccess: async (fresh, variables) => {
      if (publication && !stillHere(variables.by)) return;
      toaster.create({
        type: 'success',
        title: typeof success === 'string' ? success : success(fresh),
      });
      onClose(true);
      if (publication) await applyPausePublication(queryClient, fresh);
      else await applyMarket(queryClient, market.id, fresh);
    },
    onError: (error, variables) => {
      if (publication && !stillHere(variables.by)) return;
      sessionChanged(error);
      const failure = pauseFailure(error, write);
      if (failure.kind === 'toast') {
        // Another account's cookie: the page drops this dialog once the session names the admin
        // really signed in, so the refusal is a toast that outlives it.
        toaster.create({ type: 'error', title: failure.message });
        onClose(false);
        return;
      }
      if (failure.kind === 'field') {
        setFieldError({ field: failure.field, message: failure.message });
        return;
      }
      setRefusal(failure.message);
      if (failure.refresh) {
        void queryClient.invalidateQueries({ queryKey: adminMarketKey(market.id) });
      }
    },
  });
  const errorOf = (field: PauseField) => (fieldError?.field === field ? fieldError.message : null);
  return { mutation, errorOf, refusal, denied };
}

interface NoticeFieldsProps {
  note: string;
  onNote: (value: string) => void;
  noteError: string | null;
  publicNoticeConfirmed: boolean;
  onPublicNoteConfirmed: (confirmed: boolean) => void;
  publicNoteError: string | null;
  nextNoticeLocal: string;
  onNextNoticeLocal: (value: string) => void;
  nextNoticeError: string | null;
  disabled: boolean;
}

function PauseNoticeFields({
  note,
  onNote,
  noteError,
  publicNoticeConfirmed,
  onPublicNoteConfirmed,
  publicNoteError,
  nextNoticeLocal,
  onNextNoticeLocal,
  nextNoticeError,
  disabled,
}: NoticeFieldsProps) {
  return (
    <>
      <ReasonField
        testId="market-pause-note"
        label={copy.adminMarketPauseNote}
        hint={copy.adminMarketPauseNoteHint}
        value={note}
        onChange={onNote}
        error={noteError}
        disabled={disabled}
      />
      <Field.Root invalid={nextNoticeError !== null} required>
        <Field.Label>{copy.adminMarketPauseNoticeNext} (KST)</Field.Label>
        <Input
          type="datetime-local"
          value={nextNoticeLocal}
          onChange={(event) => onNextNoticeLocal(event.target.value)}
          disabled={disabled}
          data-testid="market-pause-next-notice-at"
        />
        <Field.HelperText>{copy.adminMarketPauseNoticeNextHint}</Field.HelperText>
        <Field.ErrorText data-testid="market-pause-next-notice-at-error">
          {nextNoticeError}
        </Field.ErrorText>
      </Field.Root>
      <Field.Root invalid={publicNoteError !== null} required>
        <Checkbox.Root
          checked={publicNoticeConfirmed}
          onCheckedChange={(details) => onPublicNoteConfirmed(details.checked === true)}
          disabled={disabled}
          data-testid="market-pause-public-note-confirmed"
          alignItems="start"
        >
          <Checkbox.HiddenInput />
          <Checkbox.Control />
          <Checkbox.Label>{copy.adminMarketPausePublicNoteConfirm}</Checkbox.Label>
        </Checkbox.Root>
        <Field.ErrorText>{publicNoteError}</Field.ErrorText>
      </Field.Root>
    </>
  );
}

function useNoticeFields(
  errorOf: (field: PauseField) => string | null,
  disabled: boolean,
  initialNote = '',
) {
  const [note, setNote] = useState(initialNote);
  const [confirmed, setConfirmed] = useState(false);
  const [nextLocal, setNextLocal] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const draft = pauseNoticeDraft(note, confirmed, nextLocal);
  // Age out a time typed into an open form, and recheck on submission.
  const passed = useInstantReached(draft.nextNoticeAt);
  const serverError = sent === nextLocal ? errorOf('nextNoticeAt') : null;
  return {
    ready: draft.publication !== null && !passed && !serverError,
    submit: () => {
      const { publication } = pauseNoticeDraft(note, confirmed, nextLocal);
      if (publication) setSent(nextLocal);
      return publication;
    },
    fields: {
      note,
      onNote: (text: string) => {
        setNote(text);
        setConfirmed(false);
      },
      noteError: draft.noteError ?? errorOf('note'),
      publicNoticeConfirmed: confirmed,
      onPublicNoteConfirmed: setConfirmed,
      publicNoteError: errorOf('publicNoticeConfirmed'),
      nextNoticeLocal: nextLocal,
      onNextNoticeLocal: setNextLocal,
      nextNoticeError: draft.error ?? serverError,
      disabled,
    } satisfies NoticeFieldsProps,
  };
}

/**
 * 거래 일시 중단's fields: the reason of the three, each a radio with its line of when it is the one
 * (MARKET_PAUSE_REASONS order; 실질 기준 변경's says a schedule moved earlier belongs here, Q2) — the
 * test id on the label element, so a click on it is the click that picks — then the note, and for
 * an early result the publication instant as a KST `datetime-local` (decision 3), its rule's
 * sentence under it as soon as it is broken (`pauseDraft`) or the server's refusal.
 */
export function PauseFields({
  value,
  onValue,
  reasonError,
  publishedLocal,
  onPublishedLocal,
  publishedAtError,
  disabled,
  ...notice
}: NoticeFieldsProps & {
  value: string;
  onValue: (value: string) => void;
  reasonError: string | null;
  publishedLocal: string;
  onPublishedLocal: (value: string) => void;
  publishedAtError: string | null;
}) {
  const picked = MARKET_PAUSE_REASONS.find((reason) => reason === value);
  return (
    <Stack gap="4">
      <Field.Root invalid={reasonError !== null} required>
        {/* The group's accessible name is its own Label part (as the 판정 form's): zag emits
            `role="radiogroup"` with `aria-labelledby` pointing at that id. */}
        <RadioGroup.Root
          name="pause-reason"
          value={value === '' ? null : value}
          onValueChange={(details) => onValue(details.value ?? '')}
          disabled={disabled}
          colorPalette="brand"
        >
          <RadioGroup.Label fontWeight="medium" mb="1">
            {copy.adminMarketPauseReason}
          </RadioGroup.Label>
          <Stack gap="3">
            {MARKET_PAUSE_REASONS.map((reason) => (
              <RadioGroup.Item
                key={reason}
                value={reason}
                alignItems="flex-start"
                data-testid={`market-pause-reason-${reason}`}
              >
                <RadioGroup.ItemHiddenInput />
                <RadioGroup.ItemIndicator mt="0.5" />
                <Stack gap="0">
                  <RadioGroup.ItemText>{PAUSE_REASON_LABEL[reason]}</RadioGroup.ItemText>
                  <Text fontSize="sm" color="fg.muted">
                    {PAUSE_REASON_HINT[reason]}
                  </Text>
                </Stack>
              </RadioGroup.Item>
            ))}
          </Stack>
        </RadioGroup.Root>
        <Field.ErrorText data-testid="market-pause-reason-error">{reasonError}</Field.ErrorText>
      </Field.Root>
      <PauseNoticeFields {...notice} disabled={disabled} />
      {picked !== undefined && pauseReasonNeedsPublishedAt(picked) && (
        <Field.Root invalid={publishedAtError !== null} required>
          <Field.Label>{copy.adminMarketPauseResultPublishedAt}</Field.Label>
          <Input
            type="datetime-local"
            value={publishedLocal}
            onChange={(event) => onPublishedLocal(event.target.value)}
            disabled={disabled}
            data-testid="market-pause-published-at"
          />
          <Field.HelperText>{copy.adminMarketPauseResultPublishedAtHint}</Field.HelperText>
          <Field.ErrorText data-testid="market-pause-published-at-error">
            {publishedAtError}
          </Field.ErrorText>
        </Field.Root>
      )}
    </Stack>
  );
}

/**
 * 거래 일시 중단 (OPEN → PAUSED, one admin, #173 item 2): the confirm waits for a reason, a note and,
 * for an early result, a publication instant not after now (`pauseDraft`, drawn again as that
 * minute comes — `publishedAtWait`). `preset` is what it opens with — the 의미 변경 반려's 실질 기준
 * 변경 and 설명 (`pauseOffer`), every field still the admin's to change.
 */
function PauseMarketDialog({
  market,
  preset,
  onClose,
}: {
  market: AdminMarket;
  preset: PausePreset | null;
  onClose: (sent: boolean) => void;
}) {
  const operatorId = useOperatorId();
  const [value, setValue] = useState<string>(preset?.reason ?? '');
  const [publishedLocal, setPublishedLocal] = useState('');
  const [sentLocal, setSentLocal] = useState<string | null>(null);
  const { mutation, errorOf, refusal, denied } = usePauseWrite(
    market,
    onClose,
    'pause',
    copy.adminMarketPaused,
    async ({ reason, note, nextNoticeAt, resultPublishedAt, by }: PauseVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/pause', {
          params: { path: { id: market.id } },
          body: {
            reason,
            note,
            publicNoticeConfirmed: true,
            nextNoticeAt,
            resultPublishedAt,
            expectedAccountId: by,
          },
        }),
      ).data,
  );
  const notice = useNoticeFields(errorOf, denied !== null || mutation.isPending, preset?.note);
  const draft = pauseDraft(value, notice.fields.note, publishedLocal);
  const changed = market.status !== 'open';
  // `pauseDraft` reads the clock as the dialog draws: while 'after now' is said, draw again once
  // the minute typed has come, so the sentence goes and the confirm comes on by themselves. No
  // wait left (the minute came between the draw and this effect) is a draw again at once: that
  // draw no longer says 'after now', so no timer follows it.
  const [drawn, setDrawn] = useState(0);
  const afterNow = draft.publishedAtError === copy.errMarketPausePublishedAtAfter;
  useEffect(() => {
    if (!afterNow) return;
    const wait = publishedAtWait(publishedLocal, Date.now()) ?? 0;
    const timer = setTimeout(() => setDrawn((count) => count + 1), wait);
    return () => clearTimeout(timer);
  }, [afterNow, publishedLocal, drawn]);
  // The server's refusal of the instant holds while the field holds what was sent; the rule's own
  // sentence comes first once the admin types again.
  const serverAtError = sentLocal === publishedLocal ? errorOf('resultPublishedAt') : null;
  return (
    <ReviewDialogShell
      testId="market-pause-dialog"
      title={copy.adminMarketPauseTitle}
      body={copy.adminMarketPauseBody}
      confirmLabel={copy.adminMarketPause}
      pending={mutation.isPending}
      confirmDisabled={
        denied !== null || !draft.ready || !notice.ready || changed || operatorId === undefined
      }
      refusal={denied ?? (changed ? copy.errMarketPauseStatus : refusal)}
      onClose={() => onClose(false)}
      onConfirm={() => {
        if (operatorId === undefined || draft.reason === null || changed) return;
        const publication = notice.submit();
        if (!publication) return;
        setSentLocal(publishedLocal);
        mutation.mutate({
          reason: draft.reason,
          ...publication,
          resultPublishedAt: draft.resultPublishedAt,
          by: operatorId,
        });
      }}
    >
      <PauseFields
        value={value}
        onValue={setValue}
        reasonError={errorOf('pauseReason')}
        {...notice.fields}
        publishedLocal={publishedLocal}
        onPublishedLocal={setPublishedLocal}
        publishedAtError={draft.publishedAtError ?? serverAtError}
      />
    </ReviewDialogShell>
  );
}

function AppendNoticeDialog({
  market,
  onClose,
}: {
  market: AdminMarket;
  onClose: (sent: boolean) => void;
}) {
  const operatorId = useOperatorId();
  const [target] = useState(() => pauseNoticeTarget(market));
  const changed = pauseNoticeChanged(target, market);
  const { mutation, errorOf, refusal, denied } = usePauseWrite(
    market,
    onClose,
    'notice',
    copy.adminMarketPauseNoticeAdded,
    async ({ pauseId, expectedRevision, note, nextNoticeAt, by }: NoticeVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/pause-notices', {
          params: { path: { id: market.id } },
          body: {
            pauseId,
            expectedRevision,
            note,
            publicNoticeConfirmed: true,
            nextNoticeAt,
            expectedAccountId: by,
          },
        }),
      ).data,
  );
  const notice = useNoticeFields(errorOf, denied !== null || mutation.isPending);
  return (
    <ReviewDialogShell
      testId="market-pause-notice-dialog"
      title={copy.adminMarketPauseNoticeAdd}
      body={copy.adminMarketPauseNoticeBody}
      confirmLabel={copy.adminMarketPauseNoticeAdd}
      pending={mutation.isPending}
      confirmDisabled={denied !== null || !notice.ready || changed || operatorId === undefined}
      refusal={denied ?? (changed ? copy.errMarketPauseNoticeChanged : refusal)}
      onClose={() => onClose(false)}
      onConfirm={() => {
        if (operatorId === undefined || !target || changed) return;
        const publication = notice.submit();
        if (publication) mutation.mutate({ ...target, ...publication, by: operatorId });
      }}
    >
      <PauseNoticeFields {...notice.fields} />
    </ReviewDialogShell>
  );
}

/**
 * 재개·조기 마감's fields, for a pause of `pauseReason`: — for a 실질 기준 변경 pause alone — the
 * review result, then the path, each choice with its line (Q1; the path's says what happens at
 * once); `resumeOff` turns 재개 off and says why under the paths — an early result's pause closes
 * early alone, as every market's rules say (ADR-0223), and 판정 불가 leaves the early close alone
 * with the judgement applying the VOID rule after the close (#173 item 4); then the reason. The
 * review result has no error line: the confirm waits for one where it is asked, and the server's
 * refusal of it is the dialog's alert (`pauseFailure`).
 */
export function PauseDecisionFields({
  pauseReason,
  path,
  onPath,
  pathError,
  review,
  onReview,
  resumeOff,
  reason,
  onReason,
  reasonError,
  disabled,
}: {
  pauseReason: MarketPauseReason;
  path: string;
  onPath: (value: string) => void;
  pathError: string | null;
  review: string;
  onReview: (value: string) => void;
  resumeOff: 'early_result' | 'not_judgeable' | null;
  reason: string;
  onReason: (value: string) => void;
  reasonError: string | null;
  disabled: boolean;
}) {
  return (
    <Stack gap="4">
      <Text fontSize="sm" color="fg.muted" data-testid="market-pause-decide-pause-reason">
        {copy.adminMarketPauseReason} {PAUSE_REASON_LABEL[pauseReason]}
      </Text>
      {pauseReasonNeedsReview(pauseReason) && (
        <Field.Root required>
          <RadioGroup.Root
            name="pause-review-result"
            value={review === '' ? null : review}
            onValueChange={(details) => onReview(details.value ?? '')}
            disabled={disabled}
            colorPalette="brand"
          >
            <RadioGroup.Label fontWeight="medium" mb="1">
              {copy.adminMarketPauseDecideReview}
            </RadioGroup.Label>
            <Text fontSize="sm" color="fg.muted" mb="2">
              {copy.adminMarketPauseDecideReviewHint}
            </Text>
            <Stack gap="3">
              {MARKET_PAUSE_REVIEW_RESULTS.map((result) => (
                <RadioGroup.Item
                  key={result}
                  value={result}
                  alignItems="flex-start"
                  data-testid={`market-pause-decide-review-${result}`}
                >
                  <RadioGroup.ItemHiddenInput />
                  <RadioGroup.ItemIndicator mt="0.5" />
                  <Stack gap="0">
                    <RadioGroup.ItemText>{PAUSE_REVIEW_RESULT_LABEL[result]}</RadioGroup.ItemText>
                    <Text fontSize="sm" color="fg.muted">
                      {PAUSE_REVIEW_RESULT_HINT[result]}
                    </Text>
                  </Stack>
                </RadioGroup.Item>
              ))}
            </Stack>
          </RadioGroup.Root>
        </Field.Root>
      )}
      <Field.Root invalid={pathError !== null} required>
        <RadioGroup.Root
          name="pause-path"
          value={path === '' ? null : path}
          onValueChange={(details) => onPath(details.value ?? '')}
          disabled={disabled}
          colorPalette="brand"
        >
          <RadioGroup.Label fontWeight="medium" mb="1">
            {copy.adminMarketPauseDecidePath}
          </RadioGroup.Label>
          <Stack gap="3">
            {MARKET_PAUSE_PATHS.map((option) => (
              <RadioGroup.Item
                key={option}
                value={option}
                alignItems="flex-start"
                disabled={option === 'resume' && resumeOff !== null}
                data-testid={`market-pause-decide-path-${option}`}
              >
                <RadioGroup.ItemHiddenInput />
                <RadioGroup.ItemIndicator mt="0.5" />
                <Stack gap="0">
                  <RadioGroup.ItemText>{PAUSE_PATH_LABEL[option]}</RadioGroup.ItemText>
                  <Text fontSize="sm" color="fg.muted">
                    {PAUSE_PATH_HINT[option]}
                  </Text>
                </Stack>
              </RadioGroup.Item>
            ))}
          </Stack>
        </RadioGroup.Root>
        {resumeOff !== null && (
          <Text
            fontSize="sm"
            color="fg.muted"
            data-testid="market-pause-decide-early-close-only"
            data-reason={resumeOff}
          >
            {resumeOff === 'early_result'
              ? copy.pauseEarlyResultEarlyCloseOnly
              : copy.pauseReviewNotJudgeableHint}
          </Text>
        )}
        <Field.ErrorText data-testid="market-pause-decide-path-error">{pathError}</Field.ErrorText>
      </Field.Root>
      <ReasonField
        testId="market-pause-decide-reason"
        label={copy.adminMarketPauseDecideReason}
        hint={copy.adminMarketPauseDecideReasonHint}
        value={reason}
        onChange={onReason}
        error={reasonError}
        disabled={disabled}
      />
    </Stack>
  );
}

/**
 * 재개·조기 마감 (PAUSED → OPEN, or CLOSED — CANCELLED when no person's account had filled; one admin,
 * at once): the confirm names the path picked, and waits for one the pause's reason allows and for a
 * reason (`pauseDecisionDraft`). Picking 판정 불가 drops a 재개 picked before it; an early result's
 * pause has 재개 off from the start (ADR-0223). It names the pause it was opened on (`pauseId`);
 * refused for another ('stale'), it says to decide again. The toast says what the market became.
 */
function DecidePauseDialog({
  market,
  onClose,
}: {
  market: AdminMarket;
  onClose: (sent: boolean) => void;
}) {
  const operatorId = useOperatorId();
  const pinned = usePinnedPause(market);
  // The panel offers this on a lasting pause alone; opened on none, `changed` keeps the confirm off
  // and says so, and the fields are drawn as a pause that takes no review result.
  const pauseReason = pinned.pause?.reason ?? 'ledger_failure';
  const [path, setPath] = useState('');
  const [review, setReview] = useState('');
  const [reasonText, setReasonText] = useState('');
  const draft = pauseDecisionDraft(pauseReason, path, review, reasonText);
  const { mutation, errorOf, refusal } = usePauseWrite(
    market,
    onClose,
    'decision',
    (fresh) => pauseDecisionSuccess(fresh.status),
    async ({ pauseId, path, reviewResult, reason, by }: DecideVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/pause-decisions', {
          params: { path: { id: market.id } },
          body: { pauseId, path, reviewResult, reason, expectedAccountId: by },
        }),
      ).data,
  );
  return (
    <ReviewDialogShell
      testId="market-pause-decide-dialog"
      title={copy.adminMarketPauseDecideTitle}
      body={copy.adminMarketPauseDecideBody}
      confirmLabel={
        draft.path === null ? copy.adminMarketPauseDecide : PAUSE_PATH_LABEL[draft.path]
      }
      pending={mutation.isPending}
      confirmDisabled={!draft.ready || operatorId === undefined || pinned.changed}
      refusal={refusal ?? (pinned.changed ? copy.adminMarketPauseChanged : null)}
      onClose={() => onClose(false)}
      onConfirm={() => {
        const pauseId = pinned.pause?.id;
        if (operatorId === undefined || pauseId === undefined || draft.path === null) return;
        mutation.mutate({
          pauseId,
          path: draft.path,
          reviewResult: draft.reviewResult,
          reason: draft.reason,
          by: operatorId,
        });
      }}
    >
      <PauseDecisionFields
        pauseReason={pauseReason}
        path={path}
        onPath={setPath}
        pathError={errorOf('path')}
        review={review}
        onReview={(value) => {
          setReview(value);
          if (value === 'not_judgeable' && path === 'resume') setPath('');
        }}
        resumeOff={draft.resumeOff}
        reason={reasonText}
        onReason={setReasonText}
        reasonError={errorOf('reason')}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}
