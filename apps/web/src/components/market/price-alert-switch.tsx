'use client';

import { Box, Stack, Switch, Text, VisuallyHidden } from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { useMe } from '@/hooks/use-me';
import {
  type WatchlistPage,
  usePriceAlert,
  useWatchPressPending,
  watchStateQueryOptions,
} from '@/hooks/use-watchlist';
import type { Market, PriceAlertRule, WatchlistItem } from '@/lib/api';
import { useSession } from '@/lib/use-session';
import {
  type PriceAlertView,
  priceAlertFailureMessage,
  priceAlertPressAction,
  priceAlertRuleText,
  priceAlertToggleLabelFor,
  priceAlertView,
} from '@/lib/watchlist';

/**
 * 가격 변동 알림 (#146, ADR-0183; owner answers 146-2, 146-8, 146-9, 146-12, 146-16): one watched
 * market's switch, in the two places 146-12 names — the detail's header, under 관심 등록 (I-13), and
 * under each MY 관심 시장 card (the tab and the /my preview, one body). Off on every new watch
 * (146-2), drawn only while the market is watched and before its close (146-8, I-12), with the rule
 * in force under it in the owner's sentence (146-9) — or, until both release settings are
 * '승인됨', the '준비 중' line in its place (146-16). The rung is `priceAlertView` and the press
 * `priceAlertPressAction` (lib/watchlist.ts); this file draws and dispatches them.
 *
 * Nothing of it is in the server's HTML: the watch is the member's alone (#37), read in the browser
 * (the detail's state, MY's list), so the detail's HTML is the same for every visitor.
 */

/** What a drawn switch's place shows: the switch with its rule, or the '준비 중' line. */
type ShownPriceAlert = Exclude<PriceAlertView, { kind: 'hidden' }>;

/**
 * The switch and its rule line, or the '준비 중' line (146-16, no switch).
 *
 * - The rule line is the switch's description (`aria-describedby`, 146-9 '켜는 곳 옆에') — muted, under
 *   it. On MY a card has one switch each, so its name says whose (`nameFor` — '<시장> 가격 변동
 *   알림', I-17), by a visually hidden name the input is labelled with: Chakra's input carries
 *   `aria-labelledby` (its visible label), which an `aria-label` would not override.
 * - A press shows the state asked for at once and keeps it until the write settles (`asked`); the
 *   switch is never `disabled` — that would drop the keyboard focus it holds — so a press while a
 *   write is on the wire is dropped (`wait`) and the input says it is busy (I-14, as 관심 등록). It
 *   is `readOnly` meanwhile: the input's own click is then cancelled, so a dropped press does not
 *   leave the native checkbox flipped under a switch drawn the other way.
 * - No toast on success: the switch's state is the answer, as for 관심 등록, and the 알림 수신 card's
 *   '가격 변동 알림을 켰습니다.' stays that card's alone (I-14). A failure toasts why
 *   (`priceAlertFailureMessage`) and the switch is back to what was held.
 */
export function PriceAlertSwitch({
  view,
  write,
  nameFor,
  testId,
}: {
  view: ShownPriceAlert;
  /** Sends the state asked for; settles once the answer is in the cache, rejects on a refusal. */
  write: (enabled: boolean) => Promise<unknown>;
  /** MY's card: the market's title, for the switch's name (I-17). */
  nameFor?: string;
  testId: string;
}) {
  const ruleId = useId();
  const nameId = useId();
  const [asked, setAsked] = useState<boolean | null>(null);

  if (view.kind === 'preparing') {
    return (
      <Text textStyle="bodySm" color="fg.muted" data-testid="price-alert-preparing">
        {copy.priceAlertPreparing}
      </Text>
    );
  }

  const checked = asked ?? view.checked;
  const busy = view.press === 'wait';
  const press = () => {
    const action = priceAlertPressAction(view.press);
    if (action === null) return;
    const { enabled } = action;
    setAsked(enabled);
    write(enabled).then(
      () => setAsked(null),
      (error: unknown) => {
        // Nothing was written: the held value again, and why.
        setAsked(null);
        toaster.create({ type: 'error', title: priceAlertFailureMessage(error, enabled) });
      },
    );
  };

  return (
    <Stack gap="1" align="flex-start">
      <Switch.Root
        checked={checked}
        readOnly={busy}
        onCheckedChange={press}
        colorPalette="brand"
        size="sm"
        data-testid={testId}
      >
        <Switch.HiddenInput
          aria-describedby={ruleId}
          aria-busy={busy ? true : undefined}
          {...(nameFor === undefined ? {} : { 'aria-labelledby': nameId })}
        />
        <Switch.Control />
        <Switch.Label textStyle="bodySm">{copy.priceAlertToggle}</Switch.Label>
      </Switch.Root>
      {nameFor !== undefined && (
        <VisuallyHidden id={nameId}>{priceAlertToggleLabelFor(nameFor)}</VisuallyHidden>
      )}
      <Text id={ruleId} textStyle="bodySm" color="fg.muted" data-testid="price-alert-rule">
        {priceAlertRuleText(view.rule)}
      </Text>
    </Stack>
  );
}

/**
 * The detail's place (I-13): under the header row, right-aligned under 관심 등록 (146-12 '관심 버튼
 * 가까이'), the whole width at 375. The state is the one 관심 등록 reads (`watchStateKey` of the
 * header's `Me`, ADR-0091 — no request of its own), the status the live row's, and the close the
 * order panel's reading of the server's clock (`useInstantReached(closeAt, now)`), so a market
 * that reaches its close loses the switch on screen, before the worker's transition (I-12). A
 * watcher of a pre-close market sees the question move down once when the state lands (I-13).
 */
export function MarketPriceAlert({ market, now }: { market: Market; now?: number }) {
  const me = useMe();
  const accountId = me.data?.id;
  const { data: session } = useSession();
  const state = useQuery(watchStateQueryOptions(market.id, accountId));
  const closeReached = useInstantReached(market.closeAt, now);
  const watchPending = useWatchPressPending(market.id, accountId);
  const priceAlert = usePriceAlert();
  const view = priceAlertView({
    signedIn: session != null,
    profileFailed: me.isLoggedIn && me.isError && accountId === undefined,
    watch: state.data,
    status: market.status,
    closeReached,
    saving: watchPending || priceAlert.isPending,
  });
  // Nothing at all otherwise — no empty box in the header's stack, whose gap would move the row.
  if (view.kind === 'hidden' || accountId === undefined) return null;
  return (
    // Right-aligned under 관심 등록 from md up; the row's whole width at 375.
    <Box alignSelf={{ base: 'stretch', md: 'flex-end' }}>
      <PriceAlertSwitch
        view={view}
        write={(enabled) =>
          priceAlert.mutateAsync({ marketId: market.id, enabled, expectedAccountId: accountId })
        }
        testId="price-alert-switch"
      />
    </Box>
  );
}

/**
 * A MY 관심 시장 card's place (146-12): under the card, outside its link. The row is the watch (a
 * listed market is watched), the rule the list's (`rule`, its first page's), and the close the
 * browser's clock — MY has no server instant to anchor on. The home's 관심 시장 view draws none
 * (146-12 names the detail and MY only).
 */
export function WatchlistPriceAlert({
  row,
  rule,
  accountId,
}: {
  row: WatchlistItem;
  rule: PriceAlertRule | null;
  accountId: string;
}) {
  const closeReached = useInstantReached(row.closeAt);
  const watchPending = useWatchPressPending(row.id, accountId);
  const priceAlert = usePriceAlert();
  const view = priceAlertView({
    signedIn: true,
    profileFailed: false,
    watch: { watched: true, priceAlert: row.priceAlert, priceAlertRule: rule },
    status: row.status,
    closeReached,
    saving: watchPending || priceAlert.isPending,
  });
  if (view.kind === 'hidden') return null;
  return (
    // MY's grid sets its rows 8px apart (watchlist.tsx): 8px under the switch makes the 16px to the
    // next row of cards that a card with nothing under it gets from the two empty gaps alone.
    <Box pb="2">
      <PriceAlertSwitch
        view={view}
        write={(enabled) =>
          priceAlert.mutateAsync({ marketId: row.id, enabled, expectedAccountId: accountId })
        }
        nameFor={row.title}
        testId={`price-alert-switch-${row.id}`}
      />
    </Box>
  );
}

/** The rule MY's list carries: its first page's (every page carries the same, 146-9). */
export function watchlistPriceAlertRule(
  pages: readonly Pick<WatchlistPage, 'priceAlertRule'>[] | undefined,
): PriceAlertRule | null {
  return pages?.[0]?.priceAlertRule ?? null;
}
