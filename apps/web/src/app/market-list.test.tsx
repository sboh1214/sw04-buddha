import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { byTagName, renderWithQueries } from '@/test/render';
import { type CardList, MarketGrid } from './market-list';

const empty: CardList = {
  data: { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] },
  dataUpdatedAt: 0,
  isPending: false,
  isLoadingError: false,
  isRefetchError: false,
  error: null,
  failureReason: null,
  hasNextPage: false,
  isFetchingNextPage: false,
  isFetchNextPageError: false,
  fetchNextPage: () => Promise.resolve(),
  refetch: () => Promise.resolve(),
};
function draw(state: Partial<CardList> = {}) {
  return renderWithQueries(
    <MarketGrid
      list={{ ...empty, ...state }}
      now={undefined}
      emptyMessage={copy.marketsSearchEmpty}
      testId="list"
    />,
  );
}

describe('empty list decoration (#468)', () => {
  it('keeps the empty message accessible and the replaceable decoration still and silent', () => {
    const html = draw();
    const pebble = byTagName(html, 'svg').find(
      (node) => node.attributes['data-mascot'] === 'dolmaeng',
    );
    expect(pebble?.attributes).toMatchObject({ 'aria-hidden': 'true', focusable: 'false' });
    expect(html).toContain(copy.marketsSearchEmpty);
    expect(html).not.toContain('<animate');
  });

  it.each(['isLoadingError', 'isRefetchError', 'isFetchNextPageError'] as const)(
    'keeps the mascot out of %s',
    (key) => {
      expect(draw({ [key]: true, error: new Error() })).not.toContain('data-mascot');
    },
  );
});
