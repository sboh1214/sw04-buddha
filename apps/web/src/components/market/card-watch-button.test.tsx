import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { cardWatchKey } from '@/lib/market-keys';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { CardWatchButton } from './card-watch-button';

// Simulate hydration; market-card.test.tsx exercises the real SSR session gate.
const session = vi.hoisted(() => ({ id: null as string | null }));
vi.mock('@/lib/use-session', () => ({
  useSession: () => ({
    data: session.id ? { user: { id: session.id } } : null,
    isPending: false,
    refetch: vi.fn(),
  }),
}));

const market = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const title = '금리가 내릴까?';
const draw = (identity: string | null, watched: boolean | null) => {
  session.id = identity;
  return renderWithQueries(<CardWatchButton marketId={market} title={title} />, [
    [ME_QUERY_KEY, { id: 'a' }],
    [cardWatchKey(market, 'a'), watched === null ? null : { watched }],
  ]);
};

describe('card watch control (#454)', () => {
  it.each([true, false])('uses a named native button with stable aria-pressed=%s', (pressed) => {
    const html = draw('a', pressed);
    expect(byTagName(html, 'a')).toEqual([]);
    expect(byTagName(html, 'button')).toHaveLength(1);
    expect(byTestId(html, 'market-card-watch')?.attributes).toMatchObject({
      type: 'button',
      'aria-label': `${title} ${copy.watchToggle}`,
      'aria-pressed': String(pressed),
    });
    expect(byTagName(html, 'svg')[0]?.attributes).toMatchObject({
      'aria-hidden': 'true',
      fill: pressed ? 'currentColor' : 'none',
    });
  });

  it('never shows a previous account’s star to visitors, a new session, or an omitted market', () => {
    expect(byTestId(draw(null, true), 'market-card-watch')?.attributes['aria-pressed']).toBe(
      'false',
    );
    expect(byTestId(draw('b', true), 'market-card-watch')).toBeUndefined();
    expect(byTestId(draw('b', true), 'market-card-watch-pending')).toBeDefined();
    expect(byTestId(draw('a', null), 'market-card-watch')).toBeUndefined();
  });

  it('blocks the stretched card link at the pending star while the batch is still out', () => {
    session.id = 'a';
    const html = renderWithQueries(<CardWatchButton marketId={market} title={title} />, [
      [ME_QUERY_KEY, { id: 'a' }],
    ]);
    expect(byTestId(html, 'market-card-watch-pending')).toBeDefined();
    expect(byTagName(html, 'button')).toHaveLength(0);
    const source = readFileSync(new URL('./card-watch-button.tsx', import.meta.url), 'utf8');
    const skeleton = source.slice(
      source.indexOf('<Skeleton'),
      source.indexOf('data-testid="market-card-watch-pending"'),
    );
    expect(skeleton).toContain('pointerEvents="auto"');
    expect(skeleton).toContain('zIndex="1"');
  });
});
