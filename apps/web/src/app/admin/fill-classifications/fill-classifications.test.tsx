import { ChakraProvider } from '@chakra-ui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { classifiableFillKey, classificationListKey } from '@/hooks/use-fill-classifications';
import { classification, classificationFill, classifiedFill } from '@/test/fill-classifications';
import { byTestId } from '@/test/render';
import { system } from '@/theme/system';
import type * as ReviewDialogs from '../markets/[id]/market-review-dialogs';
import {
  ClassifiableFillFacts,
  ClassifyDialog,
  FillClassificationScreen,
} from './fill-classifications';
vi.mock('../markets/[id]/market-review-dialogs', async (importOriginal) => {
  const original = await importOriginal<typeof ReviewDialogs>();
  return {
    ...original,
    ReviewDialogShell: (props: ComponentProps<typeof ReviewDialogs.ReviewDialogShell>) => (
      <section data-testid={props.testId}>
        {props.children}
        {props.refusal && <p data-testid="refusal">{props.refusal}</p>}
        <button data-testid="confirm" disabled={props.confirmDisabled}>
          {props.confirmLabel}
        </button>
      </section>
    ),
  };
});
const draw = (client: QueryClient, node: ReactNode) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </ChakraProvider>,
  );
const fresh = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
const key = classifiableFillKey('operator', classificationFill.id);
const dialog = (
  <ClassifyDialog target={{ action: 'mark', fill: classificationFill }} onClose={() => undefined} />
);
describe('fill classification screen', () => {
  it('pins the fill the screen showed and refuses once its classification changed', () => {
    const c = fresh();
    try {
      c.setQueryData(['me'], { id: 'operator' });
      c.setQueryData(key, classifiedFill);
      const html = draw(c, dialog);
      expect(byTestId(html, 'classification-fill-facts')?.text).toContain(
        copy.classificationsNormal,
      );
      expect(byTestId(html, 'refusal')?.text).toBe(copy.classificationsStale);
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      c.clear();
    }
  });
  it('holds the fill facts during a failed refresh and refuses the write', async () => {
    const c = fresh();
    try {
      c.setQueryData(['me'], { id: 'operator' });
      c.setQueryData(key, classificationFill);
      await expect(
        c.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error('503')) }),
      ).rejects.toThrow('503');
      const html = draw(c, dialog);
      expect(html).toContain(classificationFill.marketTitle);
      expect(html).toContain(copy.classificationsReadFailed);
      expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
    } finally {
      c.clear();
    }
  });
  it('lists who classified which fill and why, and links every fill’s row to the fill', () => {
    const c = fresh();
    try {
      c.setQueryData(['me'], { id: 'another-admin' });
      c.setQueryData(classificationListKey('another-admin'), {
        pages: [{ items: [classification], nextCursor: null }],
        pageParams: [undefined],
      });
      const row = byTestId(
        draw(c, <FillClassificationScreen />),
        `classification-${classification.revision}`,
      );
      expect(row?.text).toContain(copy.classificationsMarkAction);
      expect(row?.text).toContain(classification.performedBy.nickname);
      expect(row?.text).toContain(classification.reason);
      expect(draw(c, <FillClassificationScreen />)).toContain(
        `/admin/fills/${classification.fillId}`,
      );
    } finally {
      c.clear();
    }
  });
  it('renders the private fixed fill summary without adding account or editable financial controls', () => {
    const c = fresh();
    try {
      const html = draw(c, <ClassifiableFillFacts fill={classificationFill} />);
      expect(html).toContain('120 Coin');
      expect(html).not.toContain('Coin Coin');
      expect(html).toContain(copy.classificationsNormal);
      expect(html).not.toContain('<input');
      expect(html).not.toContain('operator');
    } finally {
      c.clear();
    }
  });
});
