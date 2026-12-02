import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SRC } from '@/test/screen-text';

/**
 * The community list's market filter (ADR-0206, closing ADR-0143's 있던 틈): the screen needs the
 * app router around it, which this node-only runner does not mount, so the wiring is read off the
 * source, as MY's `MarketFilterBar` test does (`app/my/market-filter.test.ts`). What it pins: the
 * picker closes whichever way a market got set, and after a pick or a clear made on this screen
 * the control that replaced the removed one takes focus (it would fall to the page otherwise).
 * The screen's own push is `go`.
 */
describe('CommunityScreen market filter', () => {
  const source = readFileSync(path.join(SRC, 'app/community/community-screen.tsx'), 'utf8');
  const screen = source.slice(
    source.indexOf('export function CommunityScreen('),
    source.indexOf('function SearchBox('),
  );

  it('closes the picker whenever a market is set, not only when it is picked here', () => {
    // During render, before anything is drawn: Back or Forward set the market too, and the screen
    // is not mounted again for a new address.
    const close = 'if (picking && filters.market !== undefined) setPicking(false);';
    expect(screen).toContain(close);
    expect(screen.indexOf(close)).toBeLessThan(screen.indexOf('return ('));
    // The panel is drawn only while no market is set either.
    expect(screen).toContain('{picking && filters.market === undefined && (');
  });

  it('focuses the control that replaced the removed one, only after a change made here', () => {
    expect(screen).toMatch(/<Button\s+ref=\{pickRef\}/);
    expect(screen).toMatch(/<CloseButton\s+ref=\{clearRef\}/);
    // The clear asks for the pick button, the pick for the clear button, each before its push.
    expect(screen).toMatch(
      /focusAfter\.current = 'pick';\s*go\(\{ \.\.\.filters, market: undefined \}\);/,
    );
    expect(screen).toMatch(
      /setPicking\(false\);\s*pickRef\.current\?\.focus\(\);\s*focusAfter\.current = 'clear';\s*go\(\{ \.\.\.filters, market: market\.id \}\);/,
    );
    // Run once the new address has rendered, and only for the target asked for: a plain load, a
    // link or another filter leaves `focusAfter` null and moves nothing; a stale request is
    // dropped.
    const effect = screen.slice(screen.indexOf('useEffect(() => {'));
    expect(effect).toMatch(/const wanted = filters\.market === undefined \? 'pick' : 'clear';/);
    expect(effect).toMatch(
      /const target = focusAfter\.current;\s*focusAfter\.current = null;\s*if \(target === wanted\)/,
    );
    expect(effect).toMatch(/\}, \[filters\.market\]\);/);
    expect(screen.match(/focusAfter\.current = '(pick|clear)'/g)).toHaveLength(2);
  });
});
