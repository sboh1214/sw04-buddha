'use client';

import { Box, Button, DataList, HStack, Heading, Stack, Text } from '@chakra-ui/react';
import { useEffect, useRef, useState } from 'react';
import { copy } from '@/copy';
import {
  confirmNotes,
  confirmRows,
  confirmTotal,
  immediateFillNotice,
  partialFillNotice,
  reviewPriceLimit,
} from '@/lib/order-confirm';
import { type FrozenQuote, coinShortfall } from '@/lib/order-panel';
import { insufficientCoinLine } from '@/lib/order-reasons';
import { FirstOrderGuide } from './first-order-guide';
import { OrderConnectionWarning } from './order-connection-warning';
import { useOrderPanel } from './order-panel-provider';

/**
 * 확인 화면 (#66, ADR-0140; N02 §6, ADR-0135 결정 4 '확인 화면의 자리'): the next step in the same
 * place — not a dialog — with every row open, none folded (N02 §4), each from the frozen quote and
 * `CONTRACT_TERMS` alone (`confirmRows`). The quote does not move under it: a book that moves is
 * said once with 다시 견적 beside it (D7), and never blocks 주문 제출.
 *
 * On taller screens the buttons stay at the bottom while the rows scroll, and D7's line
 * and 다시 견적 ride with them, above the buttons, so the line and its button's focus are never
 * under the bar (WCAG 2.4.11). The order's amount is repeated there from its rows
 * (`confirmTotal`): the open guide can push those rows below the bar, and 주문 제출 is never
 * pressed without the amount in sight (plan 02 §4.2). In the sheet the bar carries the body's
 * bottom padding (the safe area included), so nothing scrolls by below it.
 */
export function OrderConfirm({
  place,
  closedId,
  accountLineId,
}: {
  place: 'column' | 'sheet';
  closedId: string;
  accountLineId: string;
}) {
  const panel = useOrderPanel();
  const { state, me, inputClosed, account } = panel;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { step } = state;
  const requestId = step.name === 'confirm' ? step.requestId : null;
  // A 다시 견적 that froze a new quote is a new confirmation (a new id): said in the line that is
  // always there, decided while rendering (react.dev, "Storing information from previous renders").
  const [shownId, setShownId] = useState(requestId);
  const [requoted, setRequoted] = useState(false);
  if (shownId !== requestId) {
    setShownId(requestId);
    setRequoted(shownId !== null && requestId !== null);
  }
  // On 확인, and again on each new quote: the focus to its title, so a reader of the screen hears
  // the rows from the top — the 다시 견적 button it was on is gone by then (결정 2-19).
  useEffect(() => {
    headingRef.current?.focus();
  }, [requestId]);
  if (step.name !== 'confirm') return null;
  const { frozen } = step;
  // D11 for a buy: told, never blocked — the balance was read again as 확인 opened (결정 2-10).
  const shortfall =
    frozen.terms.side === 'buy' ? coinShortfall(frozen.quote, me?.balance.availableCoin) : null;
  const requoting = step.requote !== null;
  // D13 learned while 확인 is open turns 주문 제출 off as it does 주문 확인 (owner answer 66-Q3).
  const submitOff =
    !panel.connected || requoting || inputClosed !== null || me === undefined || account !== null;
  const offReasons = [
    !panel.connected ? `order-disconnected-${place}` : null,
    inputClosed !== null ? closedId : null,
    account !== null ? accountLineId : null,
  ].filter((id) => id !== null);
  // D7's line, in a live region that is always there so its words are read when they come.
  const notice = step.requoteFailed
    ? { text: copy.orderQuoteFailed, testId: 'order-review-requote-failed' }
    : step.bookChanged
      ? { text: copy.orderBookChanged, testId: 'order-review-book-changed' }
      : requoted
        ? { text: copy.orderRequoted, testId: 'order-review-requoted' }
        : null;
  const offersRequote = step.bookChanged || step.requoteFailed;
  // `data-baseline`: D7's baseline is in, so a book move from here on is told (the e2e waits).
  return (
    <Stack
      gap="4"
      data-testid="order-review"
      data-baseline={step.baseline !== null ? 'true' : 'false'}
    >
      <Heading as="h3" size="sm" tabIndex={-1} ref={headingRef} outline="none">
        {copy.orderReviewTitle}
      </Heading>
      {/* What the order is on, whole at both widths, ahead of its terms (plan 02 §6.2). */}
      {panel.market !== undefined && (
        <Box data-testid="order-review-question">
          <Text fontSize="xs" color="fg.muted">
            {copy.orderQuestion}
          </Text>
          <Text fontWeight="medium">{panel.market.title}</Text>
        </Box>
      )}
      {/* 첫 주문 안내 (#59, ADR-0154): open until the account's first order is taken, folded after —
          under the title, ahead of the rows, so its toggle and its opened text are never under the
          sticky bar below (WCAG 2.4.11). */}
      <FirstOrderGuide
        firstOrderPlaced={me?.firstOrderPlaced}
        timeInForce={frozen.terms.timeInForce}
        side={frozen.terms.side}
      />
      <OrderReviewRows frozen={frozen} />
      {shortfall !== null && (
        <Text fontSize="sm" color="fg.warning" role="status" data-testid="order-shortfall">
          {insufficientCoinLine(shortfall.availableCoin, shortfall.needCoin)}
        </Text>
      )}
      {/* A short sheet loses 7rem to the toast area plus its header. Let the whole bar scroll
          with the rows there so even the disconnected warning, retry and 다시 견적 together
          cannot cover the quote. Keeping the controls together also keeps their focus visible. */}
      <Box
        css={{ position: 'static', '@media (min-height: 40rem)': { position: 'sticky' } }}
        bottom="0"
        bg="bg.panel"
        pt="2"
        pb={place === 'sheet' ? 'calc(24px + env(safe-area-inset-bottom))' : '1'}
        zIndex="1"
        data-testid="order-review-actions"
      >
        <OrderConnectionWarning place={place} />
        <HStack gap="3" flexWrap="wrap" mb={notice !== null || offersRequote ? '2' : '0'}>
          <Box role="status">
            {notice !== null && (
              <Text
                fontSize="sm"
                color={notice.testId === 'order-review-requoted' ? 'fg.muted' : 'fg.warning'}
                data-testid={notice.testId}
              >
                {notice.text}
              </Text>
            )}
          </Box>
          {offersRequote && (
            <Button
              size="xs"
              variant="outline"
              loading={requoting}
              disabled={requoting}
              onClick={() => {
                void panel.requote();
              }}
              data-testid="order-review-requote"
            >
              {copy.orderRequote}
            </Button>
          )}
        </HStack>
        <Text
          fontSize="sm"
          fontWeight="medium"
          fontVariantNumeric="tabular-nums"
          mb="2"
          data-testid="order-review-total"
        >
          {confirmTotal(frozen)}
        </Text>
        <HStack gap="3">
          <Button
            flex="1"
            variant="outline"
            disabled={requoting}
            onClick={panel.back}
            data-testid="order-review-edit"
          >
            {copy.orderEdit}
          </Button>
          <Button
            flex="1"
            colorPalette="brand"
            disabled={submitOff}
            aria-describedby={offReasons.length > 0 ? offReasons.join(' ') : undefined}
            onClick={() => {
              void panel.submit();
            }}
            data-testid="order-submit"
          >
            {copy.orderSubmit}
          </Button>
        </HStack>
      </Box>
    </Stack>
  );
}

/** All figures and notices follow the frozen quote, including on a book change. */
export function OrderReviewRows({ frozen }: { frozen: Pick<FrozenQuote, 'terms' | 'quote'> }) {
  const { terms, quote } = frozen;
  const crossed = immediateFillNotice(frozen);
  const partial = partialFillNotice(frozen);
  const gtc = terms.timeInForce === 'gtc';
  return (
    <>
      <DataList.Root orientation="horizontal" size="sm" data-testid="order-review-rows">
        {confirmRows(frozen).map((row) => (
          <DataList.Item key={row.id} data-testid={`order-review-${row.id}`}>
            <DataList.ItemLabel>{row.label}</DataList.ItemLabel>
            <DataList.ItemValue
              fontVariantNumeric="tabular-nums"
              fontWeight={
                row.id === 'pay' || row.id === 'payout-win' || row.id === 'net'
                  ? 'semibold'
                  : undefined
              }
              minW="0"
              overflowWrap="anywhere"
            >
              {row.value}
            </DataList.ItemValue>
          </DataList.Item>
        ))}
      </DataList.Root>
      {(partial !== null || crossed !== null) && (
        <Text
          fontSize="sm"
          fontWeight="medium"
          color="fg.warning"
          role="status"
          data-testid={crossed !== null ? 'order-review-immediate-notice' : undefined}
        >
          {partial !== null ? <span data-testid="order-review-partial">{partial}</span> : crossed}
        </Text>
      )}
      <Stack gap="1" fontSize="sm" color="fg.muted">
        {gtc && quote.filledQty === 0 && (
          <Text data-testid="order-review-waiting">{copy.orderReviewWaiting}</Text>
        )}
        <Text data-testid="order-review-protection">{reviewPriceLimit(frozen)}</Text>
        {terms.side === 'buy' && (
          <Text data-testid="order-review-payout-note">
            {gtc ? copy.orderReviewPayoutGtc : copy.orderReviewPayoutIoc}
          </Text>
        )}
        {confirmNotes(frozen).map((note) => (
          <Text key={note} fontSize="xs">
            {note}
          </Text>
        ))}
      </Stack>
    </>
  );
}
