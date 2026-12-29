import { QueryClient, type InfiniteData } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { FillClassification } from '@/lib/api';
import { classification, classificationFill, classifiedFill } from '@/test/fill-classifications';
import {
  applyClassificationWrite,
  classifiableFillKey,
  classificationListKey,
} from './use-fill-classifications';
type Pages = InfiniteData<
  { items: FillClassification[]; nextCursor: string | null },
  string | undefined
>;
const page = (items: FillClassification[]): Pages => ({
  pages: [{ items, nextCursor: null }],
  pageParams: [undefined],
});
const by = 'operator';
const fillKey = classifiableFillKey(by, classificationFill.id);
describe('committed fill classification cache', () => {
  it('lists the classification once and keeps it after a repeated answer and a failed GET', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      client.setQueryData(['me'], { id: by });
      client.setQueryData(fillKey, classificationFill);
      client.setQueryData(classificationListKey(by), page([]));
      client.setQueryData(classificationListKey(by, classificationFill.id), page([]));
      client.setQueryData(classificationListKey(by, '99'), page([]));
      for (let send = 0; send < 2; send += 1)
        expect(await applyClassificationWrite(client, by, classifiedFill)).toBe(true);
      expect(client.getQueryData(classificationListKey(by))).toEqual(page([classification]));
      expect(client.getQueryData(classificationListKey(by, classificationFill.id))).toEqual(
        page([classification]),
      );
      expect(client.getQueryData(classificationListKey(by, '99'))).toEqual(page([]));
      await expect(
        client.fetchQuery({
          queryKey: fillKey,
          queryFn: () => Promise.reject(new Error('503')),
        }),
      ).rejects.toThrow('503');
      expect(client.getQueryData(fillKey)).toEqual(classifiedFill);
    } finally {
      client.clear();
    }
  });
  it('retains a newer clear while an older mark response arrives', async () => {
    const client = new QueryClient();
    try {
      client.setQueryData(['me'], { id: by });
      const clear: FillClassification = { ...classification, revision: '10', action: 'clear' };
      const cleared = {
        ...classifiedFill,
        excluded: false,
        classificationRevision: clear.revision,
        classification: clear,
      };
      client.setQueryData(fillKey, cleared);
      client.setQueryData(classificationListKey(by), page([clear]));
      await applyClassificationWrite(client, by, {
        ...classifiedFill,
        classificationRevision: '9',
        classification: { ...classification, revision: '9' },
      });
      expect(client.getQueryData(fillKey)).toEqual(cleared);
      expect(client.getQueryData(classificationListKey(by))).toEqual(page([clear]));
    } finally {
      client.clear();
    }
  });
  it('aborts a first GET before the write’s snapshot, and discards a response after account switching', async () => {
    const client = new QueryClient();
    let resolve!: (value: typeof classificationFill) => void;
    try {
      client.setQueryData(['me'], { id: by });
      const fetching = client
        .fetchQuery({
          queryKey: fillKey,
          queryFn: () =>
            new Promise<typeof classificationFill>((done) => {
              resolve = done;
            }),
        })
        .catch(() => undefined);
      await applyClassificationWrite(client, by, classifiedFill);
      resolve(classificationFill);
      await fetching;
      expect(client.getQueryData(fillKey)).toEqual(classifiedFill);
      client.clear();
      client.setQueryData(['me'], { id: 'new-account' });
      expect(await applyClassificationWrite(client, by, classifiedFill)).toBe(false);
      expect(client.getQueryData(fillKey)).toBeUndefined();
    } finally {
      client.clear();
    }
  });
});
