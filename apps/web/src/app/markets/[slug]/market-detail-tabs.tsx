'use client';

import { Tabs } from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { copy } from '@/copy';
import {
  JUDGING_RECORD_ANCHOR,
  REVEAL_JUDGING_RECORD,
  MARKET_DETAIL_TABS,
  ORDER_COLUMN_TOP,
  type MarketDetailTab,
  detailTabForHash,
  detailTabPath,
} from '@/lib/market-detail';

const triggerId = (value: string) => `market-detail-tab-${value}`;
const panelId = (value: string) => `market-detail-panel-${value}`;
type Selection = { tab: MarketDetailTab; anchor?: string };

// A Back/Forward visit reuses its page id. Keep no URL, post id or account
// information. Select its panel on the first render so the browser has the
// full list height when restoring the reader's scroll position.
const drawnPages = new Set<string>();

/** The book, fills and personal panels above the tabs fill in independently.
 * Re-align on their initial size changes only while the link still has focus.
 * No polling or further focus changes. Any interaction hands control back. */
function revealAnchor(target: HTMLElement, column: HTMLElement) {
  const events = new AbortController();
  const align = () => {
    target.scrollIntoView({ block: 'start' });
    return { top: target.getBoundingClientRect().top, y: window.scrollY };
  };
  let placed: ReturnType<typeof align>;
  const observer = new ResizeObserver(() => {
    if (document.activeElement !== target) return stop();
    // Native anchoring may already have kept the target in position. A
    // separate scroll away (e.g. via a scrollbar) belongs to the reader.
    if (Math.abs(target.getBoundingClientRect().top - placed.top) <= 1) {
      placed.y = window.scrollY;
    } else if (Math.abs(window.scrollY - placed.y) > 1) stop();
    else placed = align();
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    target.focus({ preventScroll: true });
    placed = align();
    observer.observe(column);
    timeout = setTimeout(stop, 10_000);
  });
  function stop() {
    cancelAnimationFrame(frame);
    observer.disconnect();
    clearTimeout(timeout);
    events.abort();
  }
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(event, stop, { capture: true, passive: true, signal: events.signal });
  }
  return stop;
}

/** All panels are in the HTML. A switch never re-reads a list or resets a disclosure. */
export function MarketDetailTabs({ panels }: { panels: Record<MarketDetailTab, ReactNode> }) {
  const { bfcacheId } = useRouter();
  const tabs = useRef<HTMLDivElement>(null);
  const [selection, select] = useState<Selection | null>(() =>
    drawnPages.has(bfcacheId) ? { tab: detailTabForHash(window.location.hash) } : null,
  );

  useEffect(() => {
    const showRecord = () => select({ tab: 'timeline', anchor: JUDGING_RECORD_ANCHOR });
    function follow(event?: HashChangeEvent) {
      const { hash, pathname } = window.location;
      // A history traversal between pages can fire hashchange as well.
      if (event?.oldURL && new URL(event.oldURL).pathname !== pathname) return;
      const tab = detailTabForHash(hash);
      if (hash === `#${JUDGING_RECORD_ANCHOR}`) showRecord();
      else if (tab !== 'rules' || hash === '#rules') select({ tab, anchor: triggerId(tab) });
      else select({ tab: 'rules' });
    }
    if (!drawnPages.has(bfcacheId)) {
      drawnPages.add(bfcacheId);
      follow();
    }
    window.addEventListener('hashchange', follow);
    window.addEventListener(REVEAL_JUDGING_RECORD, showRecord);
    return () => {
      window.removeEventListener('hashchange', follow);
      window.removeEventListener(REVEAL_JUDGING_RECORD, showRecord);
    };
  }, [bfcacheId]);

  // Wait for the selected panel to commit. Ordinary tab changes keep focus
  // on the trigger, so arrow-key navigation stays in the tab list.
  useEffect(() => {
    const column = tabs.current?.parentElement;
    const target = selection?.anchor && document.getElementById(selection.anchor);
    if (target && column) return revealAnchor(target, column);
  }, [selection]);

  return (
    <Tabs.Root
      ref={tabs}
      value={selection?.tab ?? 'rules'}
      onValueChange={({ value }) => {
        const item = MARKET_DETAIL_TABS.find((tab) => tab.value === value);
        if (!item || item.value === selection?.tab) return;
        const { pathname, search } = window.location;
        window.history.replaceState(null, '', detailTabPath(pathname + search, item.value));
        select({ tab: item.value });
      }}
      activationMode="automatic"
      ids={{ trigger: triggerId, content: panelId }}
      colorPalette="brand"
      variant="line"
      minW="0"
      data-testid="market-detail-tabs"
      data-ready={selection !== null}
    >
      <Tabs.List aria-label={copy.marketDetailTabs}>
        {MARKET_DETAIL_TABS.map(({ value, label }) => (
          <Tabs.Trigger
            key={value}
            value={value}
            aria-controls={panelId(value)}
            data-testid={triggerId(value)}
            minH="44px"
            minW="0"
            flex={{ base: '1', md: 'initial' }}
            px={{ base: '0.5', md: '4' }}
            py="2"
            justifyContent="center"
            textAlign="center"
            whiteSpace="normal"
            scrollMarginTop={ORDER_COLUMN_TOP}
            scrollMarginBottom="1"
          >
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {MARKET_DETAIL_TABS.map(({ value }) => (
        <Tabs.Content key={value} value={value} data-testid={panelId(value)} pt="4" minW="0">
          {panels[value]}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
