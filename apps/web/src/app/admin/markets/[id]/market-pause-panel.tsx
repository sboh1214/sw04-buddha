'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  HStack,
  Link as ChakraLink,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { type ReactNode, type RefObject, useEffect, useRef } from 'react';
import { copy } from '@/copy';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { ANCHOR_SCROLL_MARGIN_TOP, MARKET_PAUSE_ANCHOR } from '@/lib/admin-operations';
import { type AdminMarket, type AdminMarketPause } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { type EventRow, PAUSE_REASON_LABEL } from '@/lib/market-admin';
import {
  currentPause,
  pauseActorName,
  pauseDecisionUnavailable,
  pauseEndLabel,
  pauseNoticeTarget,
  pauseOffer,
  pauseRows,
  pauseUnavailable,
  showsPausePanel,
} from '@/lib/market-pause';
import { type PauseDialogKind, PauseDialog } from './market-pause-dialogs';

/** What the panel opened: one of its dialogs (`offer` is the pause a 의미 변경 반려 suggests). */
export type PauseAction = PauseDialogKind;

/**
 * 거래 일시 중단 (#114, ADR-0102; ADR-0093 decision 1 #173 items 1–4·13, decision 2 #172 items 14·15,
 * the owner's answers Q1·Q2 of 2026-11-02), on a market OPEN or PAUSED and on any that has a pause
 * (`showsPausePanel`): what it asks of the admin on screen (`PausePanelBody`) and the dialog it
 * opened, held for that admin (`useHeldForOperator`, ADR-0092 answer 1) — once `['me']` turns from A
 * to B in place, it closes with what A picked and typed. A write that went through takes its button
 * away (the pause's, its next path's), so focus comes back to what took its place
 * (`usePauseRefocus`).
 */
export function MarketPausePanel({ market, readAt }: { market: AdminMarket; readAt: number }) {
  const operatorId = useOperatorId();
  const [action, setAction] = useHeldForOperator<PauseAction>();
  const refocus = usePauseRefocus(market, action);
  const close = (sent: boolean) => {
    if (sent) refocus.sent();
    setAction(null);
  };
  return (
    <>
      {showsPausePanel(market) && (
        <PausePanelBody
          market={market}
          readAt={readAt}
          operatorId={operatorId}
          onOpen={setAction}
          targets={refocus.targets}
        />
      )}
      {action !== null && (
        <PauseDialog kind={action} market={market} readAt={readAt} onClose={close} />
      )}
    </>
  );
}

/** The panel's headings focus comes back to once a write went through (`usePauseRefocus`). */
export interface PauseFocusTargets {
  title: RefObject<HTMLParagraphElement | null>;
  current: RefObject<HTMLParagraphElement | null>;
}

/**
 * Focus once a write went through (WCAG 2.4.3): the dialog closes and the button that opened it
 * goes with the market the write answered (a pause takes 거래 일시 중단 away, its next path the
 * current pause), so the next draw of that market puts focus on the current pause's heading, else
 * the panel's own. Only when focus went with the dialog: an admin who has moved on keeps it where
 * it is.
 */
function usePauseRefocus(market: AdminMarket, action: PauseAction | null) {
  const title = useRef<HTMLParagraphElement>(null);
  const current = useRef<HTMLParagraphElement>(null);
  const sent = useRef<AdminMarket | null>(null);
  useEffect(() => {
    const from = sent.current;
    if (from === null || action !== null || from === market) return;
    sent.current = null;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    (current.current ?? title.current)?.focus();
  }, [action, market]);
  return {
    targets: { title, current } satisfies PauseFocusTargets,
    sent: () => {
      sent.current = market;
    },
  };
}

/**
 * The panel as drawn for `operatorId` (undefined until `GET /me` answers), read at `readAt` (the
 * query's `dataUpdatedAt`, what a close is judged at):
 * - OPEN: 거래 일시 중단 while the close is ahead (`pauseUnavailable`), or why not — and in its
 *   place, after a 의미 변경 반려 not followed by a pause, the offer to pause as 실질 기준 변경 with
 *   the 반려's 설명 (`pauseOffer`, #172 item 15);
 * - PAUSED: the current pause — its reason, note, who paused and when, an early result's
 *   publication instant — and 재개·조기 마감 while the close is ahead (`pauseDecisionUnavailable`), or
 *   why not;
 * - the 일시 중단 기록, newest first: each pause with how it ended (재개, 조기 마감, 예정 마감 — or 진행
 *   중).
 * No button is live until the admin on screen is known. `targets` are what focus comes back to.
 */
export function PausePanelBody({
  market,
  readAt,
  operatorId,
  onOpen,
  targets,
}: {
  market: AdminMarket;
  readAt: number;
  operatorId: string | undefined;
  onOpen: (action: PauseAction) => void;
  targets?: PauseFocusTargets;
}) {
  const current = currentPause(market);
  return (
    <Card.Root
      id={MARKET_PAUSE_ANCHOR}
      scrollMarginTop={ANCHOR_SCROLL_MARGIN_TOP}
      data-testid="market-pause"
      data-status={market.status}
    >
      <Card.Header>
        <Stack gap="1">
          <Text
            ref={targets?.title}
            tabIndex={-1}
            fontWeight="semibold"
            data-testid="market-pause-title"
          >
            {copy.adminMarketPause}
          </Text>
          <Text fontSize="sm" color="fg.muted">
            {copy.adminMarketPauseIntro}
          </Text>
        </Stack>
      </Card.Header>
      <Card.Body>
        <Stack gap="5">
          {(market.status === 'paused' ||
            market.pause.history.some(
              (pause) => pause.reason === 'ledger_failure' && pause.endKind === 'closed_at_close',
            )) && (
            <Stack gap="2" data-testid="market-pause-reconciliation">
              <Text fontSize="sm" color="fg.muted">
                {market.status === 'paused'
                  ? copy.reconciliationPauseGuide
                  : copy.reconciliationIntro}
              </Text>
              <ChakraLink asChild alignSelf="flex-start" fontSize="sm">
                <NextLink
                  href="/admin/audit-failures"
                  data-testid="market-pause-reconciliation-link"
                >
                  {copy.reconciliationTitle}
                </NextLink>
              </ChakraLink>
            </Stack>
          )}
          {market.status === 'open' && (
            <PauseStart market={market} readAt={readAt} operatorId={operatorId} onOpen={onOpen} />
          )}
          {current !== null && (
            <CurrentPause pause={current} headingRef={targets?.current}>
              {market.status === 'paused' && (
                <CurrentNotice
                  market={market}
                  readAt={readAt}
                  operatorId={operatorId}
                  onOpen={onOpen}
                />
              )}
              <DecisionStart
                market={market}
                readAt={readAt}
                operatorId={operatorId}
                onOpen={onOpen}
              />
            </CurrentPause>
          )}
          <PauseHistory market={market} />
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}

/**
 * 거래 일시 중단 on an OPEN market: the button, or the 의미 변경 반려's offer in its place, or — past
 * the close by `readAt` — why there is none.
 */
function PauseStart({
  market,
  readAt,
  operatorId,
  onOpen,
}: {
  market: AdminMarket;
  readAt: number;
  operatorId: string | undefined;
  onOpen: (action: PauseAction) => void;
}) {
  const unavailable = pauseUnavailable(market, readAt);
  if (unavailable === 'closed') {
    return (
      <Text
        fontSize="sm"
        color="fg.muted"
        data-testid="market-pause-unavailable"
        data-reason={unavailable}
      >
        {copy.adminMarketPauseUnavailableClosed}
      </Text>
    );
  }
  if (unavailable !== null) return null;
  if (pauseOffer(market, readAt) !== null) {
    return (
      <Alert.Root status="warning" role="status" data-testid="market-pause-offer">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Description>{copy.adminMarketPauseOffer}</Alert.Description>
        </Alert.Content>
        <Button
          size="xs"
          ml="auto"
          disabled={operatorId === undefined}
          onClick={() => onOpen('offer')}
          data-testid="market-pause-offer-pause"
        >
          {copy.adminMarketPause}
        </Button>
      </Alert.Root>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      colorPalette="orange"
      alignSelf="flex-start"
      disabled={operatorId === undefined}
      onClick={() => onOpen('pause')}
      data-testid="market-pause-start"
    >
      {copy.adminMarketPause}
    </Button>
  );
}

/** A heading inside the panel; one focus may come back to (`headingRef`) takes it from script. */
function PanelHeading({
  children,
  headingRef,
  testId,
}: {
  children: string;
  headingRef?: RefObject<HTMLParagraphElement | null>;
  testId?: string;
}) {
  return (
    <Text
      ref={headingRef}
      tabIndex={headingRef === undefined ? undefined : -1}
      fontWeight="medium"
      fontSize="sm"
      data-testid={testId}
    >
      {children}
    </Text>
  );
}

/** One labelled value of the panel's small print, its value under `testId`. */
function Line({ label, children, testId }: { label: string; children: string; testId: string }) {
  return (
    <Text fontSize="sm" whiteSpace="pre-wrap" wordBreak="break-word">
      <Text as="span" fontWeight="medium">
        {label}
      </Text>{' '}
      <Text as="span" data-testid={testId}>
        {children}
      </Text>
    </Text>
  );
}

/** Label/value rows in the panel's small print, one line each. */
function Rows({ rows, testId }: { rows: readonly EventRow[]; testId: string }) {
  return (
    <Stack gap="0" fontSize="sm" color="fg.muted" data-testid={testId}>
      {rows.map((row) => (
        <Text key={row.label} whiteSpace="pre-wrap" wordBreak="break-word">
          <Text as="span" fontWeight="medium">
            {row.label}
          </Text>{' '}
          {row.value}
        </Text>
      ))}
    </Stack>
  );
}

/**
 * The pause lasting now: its reason, the note saying what happened, who paused and when, and for an
 * early result when it was published — then what comes next (`children`).
 */
function CurrentPause({
  pause,
  headingRef,
  children,
}: {
  pause: AdminMarketPause;
  headingRef?: RefObject<HTMLParagraphElement | null>;
  children: ReactNode;
}) {
  return (
    <Stack gap="3" borderWidth="1px" borderRadius="l2" p="3" data-testid="market-pause-current">
      <PanelHeading headingRef={headingRef} testId="market-pause-current-title">
        {copy.adminMarketPauseCurrent}
      </PanelHeading>
      <Stack gap="1">
        <Line label={copy.adminMarketPauseReason} testId="market-pause-current-reason">
          {PAUSE_REASON_LABEL[pause.reason]}
        </Line>
        <Line label={copy.adminMarketPauseNote} testId="market-pause-current-note">
          {pause.note}
        </Line>
        <Line label={copy.adminMarketPausedBy} testId="market-pause-current-by">
          {pauseActorName(pause.pausedBy)}
        </Line>
        <Line label={copy.adminMarketPausedAt} testId="market-pause-current-at">
          {formatKst(pause.pausedAt)}
        </Line>
        {pause.resultPublishedAt !== null && (
          <Line
            label={copy.adminMarketPauseResultPublishedAt}
            testId="market-pause-current-published-at"
          >
            {formatKst(pause.resultPublishedAt)}
          </Line>
        )}
      </Stack>
      {children}
    </Stack>
  );
}

type Notice = AdminMarketPause['notices'][number];

function NoticeLines({ notice, testId }: { notice: Notice; testId: string }) {
  return (
    <Stack gap="1" data-testid={testId} data-revision={notice.revision}>
      <Line label={copy.adminMarketPauseNote} testId={`${testId}-note`}>
        {notice.note}
      </Line>
      <Line label={copy.adminMarketPauseNoticeConfirmedAt} testId={`${testId}-confirmed-at`}>
        {formatKst(notice.confirmedAt)}
      </Line>
      <Line label={copy.adminMarketPauseNoticeNext} testId={`${testId}-next`}>
        {formatKst(notice.nextNoticeAt)}
      </Line>
    </Stack>
  );
}

function CurrentNotice({
  market,
  readAt,
  operatorId,
  onOpen,
}: {
  market: AdminMarket;
  readAt: number;
  operatorId: string | undefined;
  onOpen: (action: PauseAction) => void;
}) {
  const queryClient = useQueryClient();
  const target = pauseNoticeTarget(market);
  const latest = currentPause(market)?.notices[0];
  const next = latest?.nextNoticeAt ?? null;
  const dueAtRead = next !== null && Date.parse(next) <= readAt;
  // Another admin may have published a later revision while this tab was open.
  // A response that already covers the deadline needs no further read.
  const reached = useInstantReached(target && !dueAtRead ? next : null, undefined, () => {
    void queryClient.invalidateQueries({ queryKey: adminMarketKey(market.id), exact: true });
  });
  if (!target) return null;
  const overdue = dueAtRead || reached;
  return (
    <Stack gap="2" align="flex-start" borderTopWidth="1px" pt="3">
      {!latest ? (
        <Badge colorPalette="orange" data-testid="market-pause-notice-missing">
          {copy.adminMarketPauseNoticeRequired}
        </Badge>
      ) : (
        <>
          <HStack flexWrap="wrap">
            <PanelHeading>{copy.adminMarketPauseNoticeLatest}</PanelHeading>
            {overdue && (
              <Badge colorPalette="orange" role="status" data-testid="market-pause-notice-overdue">
                {copy.adminMarketPauseNoticeOverdue}
              </Badge>
            )}
          </HStack>
          <NoticeLines notice={latest} testId="market-pause-notice" />
        </>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={operatorId === undefined}
        onClick={() => onOpen('notice')}
        data-testid="market-pause-notice-open"
      >
        {copy.adminMarketPauseNoticeAdd}
      </Button>
    </Stack>
  );
}

/** 재개·조기 마감 on a PAUSED market, or — past the close by `readAt` — why not. */
function DecisionStart({
  market,
  readAt,
  operatorId,
  onOpen,
}: {
  market: AdminMarket;
  readAt: number;
  operatorId: string | undefined;
  onOpen: (action: PauseAction) => void;
}) {
  const unavailable = pauseDecisionUnavailable(market, readAt);
  if (unavailable === null) {
    return (
      <Button
        size="sm"
        alignSelf="flex-start"
        disabled={operatorId === undefined}
        onClick={() => onOpen('decide')}
        data-testid="market-pause-decide"
      >
        {copy.adminMarketPauseDecide}
      </Button>
    );
  }
  if (unavailable !== 'closed') return null;
  return (
    <Text
      fontSize="sm"
      color="fg.muted"
      data-testid="market-pause-decide-unavailable"
      data-reason={unavailable}
    >
      {copy.adminMarketPauseDecideUnavailableClosed}
    </Text>
  );
}

/**
 * 일시 중단 기록 (`pause.history`, newest first): each pause with how it ended in its badge (or 진행
 * 중), its rows (`pauseRows`) and its public notices. `market-pause-history-<n>` counts from the
 * newest and carries how it ended in `data-end`.
 */
function PauseHistory({ market }: { market: AdminMarket }) {
  const { history } = market.pause;
  return (
    <Stack gap="2" data-testid="market-pause-history">
      <PanelHeading>{copy.adminMarketPauseHistory}</PanelHeading>
      {history.length === 0 ? (
        <Text fontSize="sm" color="fg.muted" data-testid="market-pause-history-empty">
          {copy.adminMarketPauseHistoryEmpty}
        </Text>
      ) : (
        <Stack gap="4">
          {history.map((pause, index) => {
            const at = `market-pause-history-${String(index)}`;
            return (
              <Stack key={pause.id} gap="2" data-testid={at} data-end={pause.endKind ?? 'ongoing'}>
                <HStack gap="2" flexWrap="wrap">
                  <Badge variant="subtle" data-testid={`${at}-end`}>
                    {pauseEndLabel(pause)}
                  </Badge>
                  <Text fontSize="sm" fontWeight="medium">
                    {PAUSE_REASON_LABEL[pause.reason]}
                  </Text>
                  <Text fontSize="xs" color="fg.muted">
                    {formatKst(pause.pausedAt)}
                  </Text>
                </HStack>
                <Rows rows={pauseRows(pause, formatKst)} testId={`${at}-rows`} />
                {pause.notices.length > 0 && (
                  <details>
                    <summary>{copy.adminMarketPauseNoticeHistory}</summary>
                    <Stack mt="2" gap="3">
                      {pause.notices.map((notice) => (
                        <NoticeLines
                          key={notice.revision}
                          notice={notice}
                          testId={`${at}-notice-${String(notice.revision)}`}
                        />
                      ))}
                    </Stack>
                  </details>
                )}
              </Stack>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}
