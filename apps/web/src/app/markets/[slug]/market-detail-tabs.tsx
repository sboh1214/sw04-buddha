'use client';

import { Tabs } from '@chakra-ui/react';
import { type ReactNode, useEffect, useState } from 'react';
import { copy } from '@/copy';
import {
  JUDGING_RECORD_ANCHOR,
  MARKET_DETAIL_TABS,
  ORDER_COLUMN_TOP,
  type MarketDetailTab,
  detailTabForHash,
  detailTabPath,
} from '@/lib/market-detail';

const triggerId = (value: string) => `market-detail-tab-${value}`;
const panelId = (value: string) => `market-detail-panel-${value}`;
type Selection = { tab: MarketDetailTab; anchor?: string };

/** All panels are in the HTML. A switch never re-reads a list or resets a disclosure. */
export function MarketDetailTabs({ panels }: { panels: Record<MarketDetailTab, ReactNode> }) {
  const [selection, select] = useState<Selection | null>(null);

  // Fragments aren't sent to the server. Follow the initial link after hydration, and
  // subsequent links (including the result and correction recap) on the same page.
  useEffect(() => {
    function follow() {
      const { hash } = window.location;
      const tab = detailTabForHash(hash);
      if (hash === `#${JUDGING_RECORD_ANCHOR}`) select({ tab, anchor: JUDGING_RECORD_ANCHOR });
      else if (tab !== 'rules' || hash === '#rules') select({ tab, anchor: triggerId(tab) });
      else select({ tab: 'rules' });
    }
    window.addEventListener('hashchange', follow);
    follow();
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  // The record is hidden until the selected panel commits. Keep ordinary tab changes
  // on the trigger, so arrow-key navigation stays in the tab list.
  useEffect(() => {
    const anchor = selection?.anchor;
    if (!anchor) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(anchor);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selection]);

  return (
    <Tabs.Root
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
