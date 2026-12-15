'use client';

import {
  Alert,
  Button,
  Card,
  chakra,
  Heading,
  HStack,
  Skeleton,
  Stack,
  Table,
  Text,
} from '@chakra-ui/react';
import { isPreCloseMarketStatus } from '@buddha/shared';
import {
  focusManager,
  onlineManager,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { memo, useCallback, useState, useSyncExternalStore } from 'react';
import { copy } from '@/copy';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { useOrderBook } from '@/hooks/use-markets';
import {
  type Market,
  type OrderBook,
  type OrderBookContract,
  type OrderBookLevel,
} from '@/lib/api';
import { formatContracts, formatPricePerContract } from '@/lib/market-admin';
import { marketBookKey, marketKey } from '@/lib/market-keys';
import { bookClockCorrection, noteBookClose } from '@/lib/market-depth-live';
import {
  BOOK_SIDES,
  type BookOutcome,
  type BookSide,
  type BookSideKey,
  bookLiquidityHint,
  bookMoreLabel,
  bookReasonMessage,
  bookRereadAt,
  bookSideKey,
  depthLevels,
  hiddenLevelCount,
} from '@/lib/order-book-view';
import { useLiveConnection } from '@/components/realtime/connection';
import type { OrderTerms } from '@/lib/order-panel';
import {
  type ListView,
  listView,
  observeResnapshot,
  resnapshotPending,
  restartQueries,
} from '@/lib/query-client';
import { type OrderPanelContextValue, useOrderPanel } from './order-panel-provider';

/**
 * Show the order panel's selected contract (#452). Each returned price level
 * already includes any converted supply. Only cumulative quantities are local.
 * Visibility, the close timer and each side's expansion stay independent of
 * the panel's order submission flow.
 */
export interface OrderBookSectionProps {
  /** The row's canonical lower-cased uuid — the key `market:book` restarts. */
  marketId: string;
  /** The live row, `undefined` while it is pending or failed: only the close's re-read uses it. */
  market: Market | undefined;
  /** The server's instant at the read (`detailWindowEnd`), the anchor of the close's timer. */
  now?: number;
}

/** Only expose input actions. A book row has no route to confirmation or submission. */
export function bookPanelControls(
  panel: Pick<
    OrderPanelContextValue,
    | 'state'
    | 'orderArea'
    | 'inputClosed'
    | 'viewer'
    | 'accountKnown'
    | 'accountFailed'
    | 'mdUp'
    | 'opening'
    | 'account'
    | 'edit'
    | 'pickBookPrice'
  >,
  inspection?: { outcome: BookOutcome; onSelect: (next: BookOutcome) => void },
): Pick<OrderBookViewProps, 'outcome' | 'onSelect' | 'onPrice'> {
  const { outcome } = panel.state.input;
  // Visitors can edit and preview a quote. Never edit during confirmation,
  // recovery or while account checks hide the inputs.
  const editing =
    panel.orderArea &&
    panel.inputClosed === null &&
    panel.viewer !== 'unknown' &&
    panel.accountKnown &&
    panel.mdUp !== null &&
    !panel.opening &&
    (panel.state.step.name === 'editing' || panel.state.step.name === 'signIn');
  // A failed private read cannot prevent inspecting either public contract.
  // The local selection is discarded when panel controls return.
  if (panel.accountFailed && inspection) return inspection;
  if (!editing) return { outcome };
  return {
    outcome,
    onSelect: (next) => {
      if (next !== outcome) panel.edit({ outcome: next });
    },
    onPrice: panel.account === null ? panel.pickBookPrice : undefined,
  };
}

export function liquidityTerms(
  panel: Pick<OrderPanelContextValue, 'check' | 'block' | 'inputClosed' | 'shortfall'>,
) {
  return panel.check.ok && !panel.block && !panel.inputClosed && !panel.shortfall
    ? panel.check.terms
    : undefined;
}

/** Silence actionable guidance when the cached depth might have missed changes.
 * The table and its own reconnect/refresh behavior remain independent. */
export function bookHintActive(client: QueryClient, marketId: string, connected: boolean) {
  return (
    connected &&
    onlineManager.isOnline() &&
    focusManager.isFocused() &&
    !resnapshotPending(client, marketBookKey(marketId))
  );
}

function useBookHintActive(client: QueryClient, marketId: string) {
  const connected = useLiveConnection() !== null;
  const subscribe = useCallback(
    (notify: () => void) => {
      const network = onlineManager.subscribe(notify);
      const visibility = focusManager.subscribe(notify);
      const recovery = observeResnapshot(client, notify);
      return () => {
        network();
        visibility();
        recovery();
      };
    },
    [client],
  );
  return useSyncExternalStore(
    subscribe,
    () => bookHintActive(client, marketId, connected),
    () => false,
  );
}

export function OrderBookSection({ marketId, market, now }: OrderBookSectionProps) {
  const queryClient = useQueryClient();
  const query = useOrderBook(marketId);
  const panel = useOrderPanel();
  const active = useBookHintActive(queryClient, marketId);
  const [inspected, inspect] = useState<BookOutcome>(panel.state.input.outcome);
  // One state per side, each its own: opening YES 매수호가 opens nothing else, and its 접기 folds
  // it back to five. A re-read keeps them; a reload starts folded (ADR-0138).
  const [expanded, setExpanded] = useState<Record<BookSideKey, boolean>>({
    'yes-asks': false,
    'yes-bids': false,
    'no-asks': false,
    'no-bids': false,
  });
  const toggleSide = useCallback((key: BookSideKey) => {
    setExpanded((previous) => ({ ...previous, [key]: !previous[key] }));
  }, []);
  // Nothing is published at the close itself, so an open market's book is read once more a
  // second past it (`bookRereadAt`); the worker's `market:status` follows when it closes.
  const clock = bookClockCorrection(queryClient, marketId) ?? now;
  const closing = useInstantReached(bookRereadAt(market), clock, () => {
    if (market) noteBookClose(queryClient, marketId, market.closeAt);
    void restartQueries(queryClient, marketBookKey(marketId));
  });
  // An old executable book is no longer usable after the close, including
  // while the final read is pending or if that read needs a retry.
  const staleDepth =
    query.data?.marketRejectReason === null &&
    (closing || (market && !isPreCloseMarketStatus(market.status)));
  return (
    <OrderBookView
      view={staleDepth ? (query.isFetching ? 'pending' : 'failed') : listView(query)}
      book={query.data}
      {...bookPanelControls(panel, { outcome: inspected, onSelect: inspect })}
      showLiquidityHint={
        active &&
        market?.status === 'open' &&
        !market.publicReadRejected &&
        market.id === query.data?.marketId &&
        queryClient.getQueryState(marketKey(marketId))?.status === 'success' &&
        query.fetchStatus === 'idle' &&
        query.failureCount === 0
      }
      terms={liquidityTerms(panel)}
      expanded={expanded}
      onToggle={toggleSide}
      onRetry={() => {
        void query.refetch();
      }}
    />
  );
}

export interface OrderBookViewProps {
  view: ListView;
  /** The last answer; drawn while `ready` and, under a notice, while `stale`. */
  book: OrderBook | undefined;
  outcome: BookOutcome;
  onSelect?: (outcome: BookOutcome) => void;
  onPrice?: OrderPanelContextValue['pickBookPrice'];
  showLiquidityHint: boolean;
  terms?: OrderTerms;
  expanded: Readonly<Record<BookSideKey, boolean>>;
  /** Opens a folded side or folds an open one: its 더 보기 and 접기 are one button. */
  onToggle: (key: BookSideKey) => void;
  onRetry: () => void;
}

/**
 * The section as drawn. The card and its `h2` are there in every state — the server's HTML is the
 * pending one, a skeleton under the title — so the slot keeps its place and its heading.
 *
 * A book with a reason (`marketRejectReason`) draws one line in place of the contracts; the
 * reason, not the market's status, decides it (ADR-0135 B3), which is why this takes no status.
 */
export function OrderBookView({
  view,
  book,
  outcome,
  onSelect,
  onPrice,
  showLiquidityHint,
  terms,
  expanded,
  onToggle,
  onRetry,
}: OrderBookViewProps) {
  const contract = book?.contracts.find((entry) => entry.outcome === outcome);
  const pick = view === 'ready' ? onPrice : undefined;
  const hint =
    showLiquidityHint && pick && contract && book?.marketRejectReason === null
      ? bookLiquidityHint(contract, terms)
      : null;
  return (
    <Card.Root data-testid="market-order-book">
      <Card.Header>
        <HStack justify="space-between" flexWrap="wrap">
          <Heading as="h2" size="md">
            {copy.marketOrderBook}
          </Heading>
          {book?.marketRejectReason === null && (
            <HStack role="group" aria-label={copy.marketBookContract} gap="1">
              {(['YES', 'NO'] as const).map((choice) => {
                const key = choice === 'YES' ? 'yes' : 'no';
                return (
                  <Button
                    key={choice}
                    type="button"
                    size="sm"
                    minW="14"
                    colorPalette={key}
                    variant={choice === outcome ? 'solid' : 'outline'}
                    aria-pressed={choice === outcome}
                    disabled={view !== 'ready' || !onSelect}
                    onClick={() => {
                      if (view === 'ready') onSelect?.(choice);
                    }}
                    data-testid={`market-order-book-select-${key}`}
                  >
                    {choice === 'YES' ? copy.yes : copy.no}
                  </Button>
                );
              })}
            </HStack>
          )}
        </HStack>
      </Card.Header>
      <Card.Body>
        {/* A failed re-read keeps the last book on screen and says so, as 최근 체결 does. */}
        {view === 'stale' && (
          <Alert.Root status="warning" role="status" data-testid="market-order-book-stale" mb="3">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{copy.marketRefreshFailed}</Alert.Description>
            </Alert.Content>
            <Button size="xs" variant="outline" ml="auto" onClick={onRetry}>
              {copy.retry}
            </Button>
          </Alert.Root>
        )}
        {view === 'pending' ? (
          <Skeleton height="6" data-testid="market-order-book-pending" />
        ) : view === 'failed' ? (
          <Stack gap="2" align="flex-start" data-testid="market-order-book-failed">
            <Alert.Root status="error" role="alert">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{copy.errUnknown}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
            <Button size="sm" variant="outline" onClick={onRetry}>
              {copy.retry}
            </Button>
          </Stack>
        ) : book === undefined ? null : book.marketRejectReason !== null ? (
          <Text color="fg.muted" data-testid="market-order-book-reason">
            {bookReasonMessage(book.marketRejectReason)}
          </Text>
        ) : contract ? (
          <Stack gap="3">
            {hint && (
              <Text fontSize="sm" role="status" data-testid="market-order-book-liquidity-hint">
                {hint}
              </Text>
            )}
            {pick && (contract.asks.length > 0 || contract.bids.length > 0) && (
              <Text fontSize="sm" color="fg.muted">
                {copy.marketBookLimitHint}
              </Text>
            )}
            <BookContract
              key={contract.outcome}
              contract={contract}
              expanded={expanded}
              onToggle={onToggle}
              onPrice={pick}
            />
          </Stack>
        ) : null}
      </Card.Body>
    </Card.Root>
  );
}

/** One contract: its name as an `h3`, then 매도호가 over 매수호가. */
const BookContract = memo(function BookContract({
  contract,
  expanded,
  onToggle,
  onPrice,
}: {
  contract: OrderBookContract;
  onPrice?: OrderBookViewProps['onPrice'];
  expanded: Readonly<Record<BookSideKey, boolean>>;
  onToggle: (key: BookSideKey) => void;
}) {
  const yes = contract.outcome === 'YES';
  const testId = `market-order-book-${yes ? 'yes' : 'no'}`;
  return (
    <Stack gap="4" minW="0" data-testid={testId}>
      <Heading as="h3" srOnly>
        {yes ? copy.yes : copy.no}
      </Heading>
      {BOOK_SIDES.map((side) => (
        <BookSideLevels
          key={side}
          outcome={contract.outcome}
          side={side}
          levels={contract[side]}
          onPrice={onPrice}
          best={side === 'asks' ? contract.bestAskCoin : contract.bestBidCoin}
          // One visible header row per contract, over its first table: 매도호가's, or 매수호가's when
          // there is no ask. The other keeps its header for screen readers (`scope="col"`).
          showsHead={side === 'asks' || contract.asks.length === 0}
          expanded={expanded[bookSideKey(contract.outcome, side)]}
          onToggle={() => {
            onToggle(bookSideKey(contract.outcome, side));
          }}
          testId={`${testId}-${side}`}
        />
      ))}
    </Stack>
  );
});

/**
 * One side: its name and best price on one line — '매도호가 · 최우선 60.00 Coin', or '매도호가 · 호가
 * 없음' with no table when the side is empty (N02 §5) — then the levels, the first five until its
 * 더 보기 and again after its 접기. The best price is the answer's `bestAskCoin`·`bestBidCoin`,
 * never re-read off a row, and it is said here only: the first row is not made bold as well.
 */
function BookSideLevels({
  outcome,
  side,
  levels,
  best,
  onPrice,
  showsHead,
  expanded,
  onToggle,
  testId,
}: {
  outcome: BookOutcome;
  side: BookSide;
  levels: readonly OrderBookLevel[];
  best: number | null;
  onPrice?: OrderBookViewProps['onPrice'];
  showsHead: boolean;
  expanded: boolean;
  onToggle: () => void;
  testId: string;
}) {
  const name = side === 'asks' ? copy.marketBookAsks : copy.marketBookBids;
  return (
    <Stack gap="2" data-testid={testId}>
      <Text fontSize="sm" color="fg.muted">
        <Text as="span" fontWeight="semibold" color="fg">
          {name}
        </Text>
        {' · '}
        {best === null ? (
          <Text as="span" data-testid={`${testId}-empty`}>
            {copy.marketBookEmpty}
          </Text>
        ) : (
          <Text as="span" data-testid={`${testId}-best`}>
            {`${copy.marketBookBest} ${formatPricePerContract(best * 100)}`}
          </Text>
        )}
      </Text>
      {levels.length > 0 && (
        <Table.Root
          size="sm"
          tableLayout="fixed"
          aria-label={`${outcome === 'YES' ? copy.yes : copy.no} ${name}`}
        >
          <Table.Header {...(showsHead ? {} : { srOnly: true })}>
            <Table.Row>
              <Table.ColumnHeader scope="col" px="1">
                {copy.marketBookPrice}
              </Table.ColumnHeader>
              <Table.ColumnHeader scope="col" px="1" textAlign="end">
                {copy.marketBookQty}
              </Table.ColumnHeader>
              <Table.ColumnHeader scope="col" px="1" textAlign="end">
                {copy.marketBookCumulative}
              </Table.ColumnHeader>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {depthLevels(levels, expanded).map(({ priceCoin, qty, cumulativeQty }) => {
              const price = formatPricePerContract(priceCoin * 100);
              return (
                <Table.Row
                  key={priceCoin}
                  position="relative"
                  fontVariantNumeric="tabular-nums"
                  overflowWrap="anywhere"
                  _hover={onPrice ? { bg: 'bg.subtle' } : undefined}
                  _focusWithin={{ bg: 'bg.subtle' }}
                  data-testid={`${testId}-level-${String(priceCoin)}`}
                >
                  <Table.Cell px="1" py="0" h="11">
                    {/* One native button per row. Its hit area spans all three
                        cells without replacing the table's row/column semantics. */}
                    <chakra.button
                      type="button"
                      disabled={!onPrice}
                      cursor={onPrice ? 'pointer' : 'default'}
                      _focusVisible={{
                        outline: '2px solid',
                        outlineColor: 'brand.focusRing',
                        outlineOffset: '2px',
                      }}
                      _after={{ content: '""', position: 'absolute', inset: '0' }}
                      aria-label={`${outcome} ${name} ${price} ${copy.marketBookLimitAction}`}
                      onClick={(event) => onPrice?.(outcome, priceCoin, event.currentTarget)}
                    >
                      {price}
                    </chakra.button>
                  </Table.Cell>
                  <Table.Cell px="1" textAlign="end">
                    {formatContracts(qty)}
                  </Table.Cell>
                  <Table.Cell px="1" textAlign="end">
                    {formatContracts(cumulativeQty)}
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Root>
      )}
      <BookMoreButton
        outcome={outcome}
        side={side}
        hiddenCount={hiddenLevelCount(levels)}
        expanded={expanded}
        onToggle={onToggle}
        testId={`${testId}-more`}
      />
    </Stack>
  );
}

/**
 * A side's 더 보기: opens the rest of that side and no other (B2). Once open, the same button
 * reads 접기 and folds the side back to five (owner decision 2026-11-16, ADR-0138). It stays
 * drawn either way, so the focus stays on it and `aria-expanded` says which it is. A side of five
 * levels or fewer has no button, open or not.
 */
function BookMoreButton({
  outcome,
  side,
  hiddenCount,
  expanded,
  onToggle,
  testId,
}: {
  outcome: BookOutcome;
  side: BookSide;
  /** The levels the folded side leaves out. */
  hiddenCount: number;
  expanded: boolean;
  onToggle: () => void;
  testId: string;
}) {
  if (hiddenCount === 0) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      type="button"
      alignSelf="flex-start"
      aria-label={bookMoreLabel(outcome, side, expanded)}
      aria-expanded={expanded}
      onClick={onToggle}
      data-testid={testId}
    >
      {expanded ? copy.marketBookCollapse : copy.marketBookShowAll}
    </Button>
  );
}
