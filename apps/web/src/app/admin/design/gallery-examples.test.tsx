import { ChakraProvider } from '@chakra-ui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TimeZoneScope } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { formatKst } from '@/lib/datetime';
import { byTagName, byTestId } from '@/test/render';
import { DESIGNS } from '@/theme/designs';
import { system } from '@/theme/system';
import { GALLERY_SAMPLES, GalleryExample } from './gallery-examples';

// All eighteen examples in one tree, without a query client or a signed-in member.
const html = renderToStaticMarkup(
  <ChakraProvider value={system}>
    <TimeZoneScope zone="America/New_York" settled>
      {GALLERY_SAMPLES.map((sample) =>
        DESIGNS.map((design) => (
          <section key={`${sample}-${design}`} data-design={design} data-sample={sample}>
            <GalleryExample sample={sample} />
          </section>
        )),
      )}
    </TimeZoneScope>
  </ChakraProvider>,
).replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '');

describe('static design examples (#469)', () => {
  it.each(GALLERY_SAMPLES)('shows identical %s data under each design', (sample) => {
    const cells = byTagName(html, 'section').filter(
      ({ attributes }) => attributes['data-sample'] === sample,
    );
    expect(cells.map(({ attributes }) => attributes['data-design'])).toEqual(DESIGNS);
    expect(new Set(cells.map(({ text }) => text)).size).toBe(1);
    const text = cells[0]!.text;
    expect(text).toContain(sample === 'long' ? copy.designSampleLongTitle : copy.designSampleTitle);
    if (sample !== 'late' && sample !== 'empty') {
      expect(text).toContain('YES 매수 60 Coin');
      expect(text).toContain('NO 매수 41 Coin');
    }
  });

  it('keeps the examples independent, with no navigation, orders or duplicate DOM ids', () => {
    expect(byTagName(html, 'article')).toHaveLength(GALLERY_SAMPLES.length * DESIGNS.length);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    for (const tag of ['a', 'form', 'img']) expect(byTagName(html, tag)).toHaveLength(0);
    expect(byTestId(html, 'order-submit')).toBeUndefined();
    expect(byTestId(html, 'market-card-watch')).toBeUndefined();
    for (const { attributes } of byTagName(html, 'button')) {
      expect(attributes.type).not.toBe('submit');
    }
  });

  it('pins chart, full rules and delayed judgement to the same KST schedule', () => {
    expect(byTestId(html, 'chart-no-hold-label')?.text).toContain('2027.06.29 14:54');
    expect(byTestId(html, 'market-core-rules-yes')?.text).toBe(copy.designSampleCondition);
    expect(byTestId(html, 'market-core-rules-source')?.text).toBe(copy.designSampleSource);
    const close = formatKst('2027-06-30T09:00:00.000Z');
    expect(byTestId(html, 'market-core-rules-close')?.text).toBe(close);
    expect(byTestId(html, 'market-timeline-close')?.text).toContain(close);
    expect(byTestId(html, 'market-timeline-status')?.text).toBe(copy.marketStatusJudgementDelayed);
    expect(byTestId(html, 'market-timeline-next-review')?.text).toContain(
      formatKst('2027-07-02T07:00:00.000Z'),
    );
    expect(byTestId(html, 'design-example-late')?.text).not.toContain('YES 매수');
  });

  it('shows empty depth and one filled contract out of three in the other scenario', () => {
    expect(byTestId(html, 'design-example-empty')?.text).toContain(copy.noFills);
    for (const side of ['asks', 'bids']) {
      expect(byTestId(html, `market-order-book-yes-${side}-empty`)?.text).toBe(
        copy.marketBookEmpty,
      );
    }
    const partial = byTestId(html, 'design-example-order')!.text;
    expect(partial).toContain('주문 수량3계약');
    expect(partial).toContain('체결 수량1계약');
    expect(partial).toContain('대기 수량2계약');
    expect(byTestId(html, 'market-order-book-yes-asks-level-60')?.text).toContain('1계약');
  });

  it('uses only read-only numeric fields and a purely visual keyboard', () => {
    const inputs = byTagName(html, 'input');
    expect(inputs).toHaveLength(DESIGNS.length * 2);
    for (const { attributes } of inputs)
      expect(attributes).toMatchObject({ readOnly: '', inputMode: 'numeric' });
    expect(byTestId(html, 'order-limit')?.attributes.value).toBe('60');
    expect(byTestId(html, 'order-qty')?.attributes.value).toBe('3');
    expect(byTestId(html, 'design-example-keypad')?.text).toContain('1234567890');
  });
});
