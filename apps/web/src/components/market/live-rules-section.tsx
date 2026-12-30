'use client';

import { CoreRules } from '@/components/market/core-rules';
import { RuleVersionsSection } from '@/components/market/rule-versions-section';
import { RulesSection } from '@/components/market/rules-section';
import { useMarket } from '@/hooks/use-markets';
import { type Market } from '@/lib/api';

export function LiveCoreRules({ fallback }: { fallback: Market }) {
  const market = useMarket(fallback.id).data ?? fallback;
  return <CoreRules market={market} links />;
}

/**
 * 규칙, drawn from the live `['market', id]` row rather than the snapshot the server
 * component happened to fetch, and after it 규칙 버전 (#80, ADR-0101: `RuleVersionsSection`).
 *
 * What this section shows changes while a market is open: every version item (#80) — the title, the
 * rule items (#23) and the times (#22) — by an approved supplement (ADR-0093 decision 2 #172 items
 * 14·15), whose approval republishes `market:status` with the status unchanged so the row is read
 * again — and the rest of the detail already follows the row: a focus refetch could move the
 * countdown to a new `closeAt` while this section still quoted the old deadline and the old rules
 * until a full route reload. That is the one panel PLAN 11.1 asks a visitor to trust before
 * spending Coin, so it may not be the last thing on the screen still describing a market that has
 * changed; the version history beside it reads the same row, so the current version it names is
 * always the text above it.
 *
 * The SSR row stays as a guaranteed FALLBACK, and that is what keeps AC 2 intact. This renders
 * inside the page's `HydrationBoundary`, so the server pass reads the seeded row and writes the
 * rules into the HTML exactly as `MarketDetail`'s own header writes the question and the
 * probability — and if the query ever holds nothing, `fallback` is the row the server fetched,
 * so no branch here can leave 규칙 out of view-source.
 */
export function LiveRulesSection({ fallback }: { fallback: Market }) {
  const market = useMarket(fallback.id).data ?? fallback;
  return (
    <>
      <RulesSection market={market} data-testid="market-rules" />
      <RuleVersionsSection market={market} data-testid="market-rule-versions" />
    </>
  );
}
