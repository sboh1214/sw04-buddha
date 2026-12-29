'use client';

import { Button, Card, Stack, Text } from '@chakra-ui/react';
import { type RefObject, useEffect, useRef } from 'react';
import { copy } from '@/copy';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { type AdminMarket } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { showsCancelPanel } from '@/lib/market-cancel';
import { CancelMarketDialog } from './market-cancel-dialog';

/**
 * 시장 취소 (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로'), on a SCHEDULED market and on a
 * cancelled one (`showsCancelPanel`): what it asks of the admin on screen (`CancelPanelBody`) and
 * its dialog, held for that admin (`useHeldForOperator`, ADR-0092 answer 1) and drawn until it is
 * closed, on a market that left SCHEDULED under it too: it says so itself. A cancel that went
 * through takes the button away, so focus comes back to the panel's heading (as the pause panel's
 * `usePauseRefocus`), above the reason and the instant now drawn in its place.
 */
export function MarketCancelPanel({ market }: { market: AdminMarket }) {
  const operatorId = useOperatorId();
  const [action, setAction] = useHeldForOperator<'cancel'>();
  const refocus = useCancelRefocus(market, action);
  const close = (sent: boolean) => {
    if (sent) refocus.sent();
    setAction(null);
  };
  return (
    <>
      {showsCancelPanel(market) && (
        <CancelPanelBody
          market={market}
          operatorId={operatorId}
          onOpen={() => setAction('cancel')}
          titleRef={refocus.title}
        />
      )}
      {action !== null && <CancelMarketDialog market={market} onClose={close} />}
    </>
  );
}

/**
 * Focus once the cancel went through (WCAG 2.4.3): the next draw of the market the write answered
 * puts focus on the panel's heading — only when focus went with the dialog.
 */
function useCancelRefocus(market: AdminMarket, action: 'cancel' | null) {
  const title = useRef<HTMLParagraphElement>(null);
  const sent = useRef<AdminMarket | null>(null);
  useEffect(() => {
    const from = sent.current;
    if (from === null || action !== null || from === market) return;
    sent.current = null;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    title.current?.focus();
  }, [action, market]);
  return {
    title,
    sent: () => {
      sent.current = market;
    },
  };
}

/**
 * The panel as drawn for `operatorId` (undefined until `GET /me` answers): 시장 취소 on a SCHEDULED
 * market, live once the admin on screen is known; on a cancelled one its public reason and when.
 */
export function CancelPanelBody({
  market,
  operatorId,
  onOpen,
  titleRef,
}: {
  market: AdminMarket;
  operatorId: string | undefined;
  onOpen: () => void;
  titleRef?: RefObject<HTMLParagraphElement | null>;
}) {
  const { cancellation } = market.judgingRecord;
  return (
    <Card.Root data-testid="market-cancel" data-status={market.status}>
      <Card.Header>
        <Stack gap="1">
          <Text
            ref={titleRef}
            tabIndex={-1}
            fontWeight="semibold"
            data-testid="market-cancel-title"
          >
            {copy.adminMarketCancel}
          </Text>
          {cancellation === null && (
            <Text fontSize="sm" color="fg.muted">
              {copy.adminMarketCancelIntro}
            </Text>
          )}
        </Stack>
      </Card.Header>
      <Card.Body>
        {cancellation === null ? (
          <Button
            size="sm"
            variant="outline"
            colorPalette="red"
            alignSelf="flex-start"
            disabled={operatorId === undefined}
            onClick={onOpen}
            data-testid="market-cancel-start"
          >
            {copy.adminMarketCancel}
          </Button>
        ) : (
          <Stack gap="1" fontSize="sm" data-testid="market-cancel-record">
            <Text>
              <Text as="span" fontWeight="medium">
                {copy.adminMarketCancelledAt}
              </Text>{' '}
              <Text as="span" data-testid="market-cancel-record-at">
                {formatKst(cancellation.cancelledAt)}
              </Text>
            </Text>
            <Text whiteSpace="pre-wrap" wordBreak="break-word">
              <Text as="span" fontWeight="medium">
                {copy.adminMarketCancelReason}
              </Text>{' '}
              <Text as="span" data-testid="market-cancel-record-reason">
                {cancellation.reason}
              </Text>
            </Text>
          </Stack>
        )}
      </Card.Body>
    </Card.Root>
  );
}
