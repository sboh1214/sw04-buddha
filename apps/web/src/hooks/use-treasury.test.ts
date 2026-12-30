import { type InfiniteData, QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdminTreasury, TreasuryIssuance } from '@/lib/api';
import { api } from '@/lib/api';
import { IdempotencyKeys, type KeyStorage } from '@/lib/idempotency';
import { treasury, treasuryIssuance, treasuryIssued } from '@/test/treasury';
import {
  ADMIN_TREASURY_KEY,
  applyTreasuryWrite,
  issueTreasury,
  treasuryBalanceKey,
  treasuryHistoryKey,
} from './use-treasury';

type Pages = InfiniteData<
  { items: TreasuryIssuance[]; nextCursor: string | null },
  string | undefined
>;
const page = (items: TreasuryIssuance[]): Pages => ({
  pages: [{ items, nextCursor: null }],
  pageParams: [undefined],
});

describe('committed treasury cache', () => {
  it('keeps a committed issuance after a late older response and a failed follow-up read', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['me'], { id: 'admin-a' });
    try {
      client.setQueryData(treasuryBalanceKey, treasury);
      client.setQueryData(treasuryHistoryKey, page([]));
      await applyTreasuryWrite(client, 'admin-a', treasuryIssued);
      await applyTreasuryWrite(client, 'admin-a', {
        treasury,
        issuance: { ...treasuryIssuance, id: 'older', issuedAt: '2026-11-09T01:00:00.000Z' },
      });
      await expect(
        client.fetchQuery({
          queryKey: treasuryBalanceKey,
          queryFn: () => Promise.reject(new Error('offline')),
        }),
      ).rejects.toThrow('offline');
      expect(client.getQueryData(treasuryBalanceKey)).toEqual(treasuryIssued.treasury);
      expect(client.getQueryData(treasuryHistoryKey)).toEqual(page([treasuryIssuance]));
    } finally {
      client.clear();
    }
  });
  it.each([
    {
      name: 'a market allocation',
      before: treasury,
      after: { ...treasury, availableCoin: '700', ledgerCoin: '700' },
    },
    {
      name: 'a market recall',
      before: { ...treasury, availableCoin: '700', ledgerCoin: '700' },
      after: treasury,
    },
    {
      name: 'an actual-balance restoration without a new ledger entry',
      before: {
        ...treasury,
        status: 'inconsistent' as const,
        availableCoin: '90',
        ledgerCoin: '100',
      },
      after: { ...treasury, availableCoin: '100', ledgerCoin: '100' },
    },
  ])(
    'keeps the completed GET after $name when an older same-issuance POST arrives',
    async ({ before, after }) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      client.setQueryData(['me'], { id: 'admin-a' });
      try {
        // The POST took its snapshot before this independent operation. Its network response
        // arrives only after the GET has already stored the later balance in this client.
        await client.fetchQuery({
          queryKey: treasuryBalanceKey,
          queryFn: () => Promise.resolve(after),
        });
        await applyTreasuryWrite(client, 'admin-a', {
          treasury: before,
          issuance: treasuryIssuance,
        });
        expect(client.getQueryData(treasuryBalanceKey)).toEqual(after);
        await client.invalidateQueries({ queryKey: ADMIN_TREASURY_KEY, refetchType: 'none' });
        expect(client.getQueryState(treasuryBalanceKey)?.isInvalidated).toBe(true);
        await expect(
          client.fetchQuery({
            queryKey: treasuryBalanceKey,
            queryFn: () => Promise.reject(new Error('offline')),
          }),
        ).rejects.toThrow('offline');
        expect(client.getQueryData(treasuryBalanceKey)).toEqual(after);
        expect(client.getQueryState(treasuryBalanceKey)?.status).toBe('error');
      } finally {
        client.clear();
      }
    },
  );
  it('lists an issuance once, and leaves an unloaded older one behind the cursor', async () => {
    const client = new QueryClient();
    client.setQueryData(['me'], { id: 'admin-a' });
    try {
      const newer = { ...treasuryIssuance, id: 'newer', issuedAt: '2026-11-10T02:00:00.000Z' };
      const pages: Pages = {
        pages: [
          { items: [newer], nextCursor: 'next' },
          { items: [treasuryIssuance], nextCursor: null },
        ],
        pageParams: [undefined, 'next'],
      };
      client.setQueryData(treasuryHistoryKey, pages);
      await applyTreasuryWrite(client, 'admin-a', treasuryIssued);
      await applyTreasuryWrite(client, 'admin-a', {
        ...treasuryIssued,
        issuance: { ...treasuryIssuance, id: 'older', issuedAt: '2026-11-09T01:00:00.000Z' },
      });
      expect(client.getQueryData(treasuryHistoryKey)).toEqual(pages);
    } finally {
      client.clear();
    }
  });
  it('cancels an in-flight stale balance response before applying the issuance snapshot', async () => {
    const client = new QueryClient();
    client.setQueryData(['me'], { id: 'admin-a' });
    let resolve: ((value: AdminTreasury) => void) | undefined;
    try {
      const pending = client
        .fetchQuery({
          queryKey: treasuryBalanceKey,
          queryFn: () =>
            new Promise<AdminTreasury>((done) => {
              resolve = done;
            }),
        })
        .catch(() => undefined);
      await applyTreasuryWrite(client, 'admin-a', treasuryIssued);
      resolve?.({ ...treasury, issuedCoin: '0', availableCoin: '0', ledgerCoin: '0' });
      await pending;
      expect(client.getQueryData(treasuryBalanceKey)).toEqual(treasuryIssued.treasury);
    } finally {
      client.clear();
    }
  });
});

describe('the issuance request id', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const draft = { amountCoin: '1000', reason: '개장 재원' };
  function setup() {
    const items = new Map<string, string>();
    const storage: KeyStorage = {
      getItem: (name) => items.get(name) ?? null,
      setItem: (name, value) => void items.set(name, value),
      removeItem: (name) => void items.delete(name),
    };
    const post = vi.spyOn(api, 'POST');
    /** One open dialog: its handle on the tab's keys and the id it still waits on. */
    const dialog = (by = 'admin-a') => {
      const keys = new IdempotencyKeys(by, storage, 'treasury-issue-key');
      const sent = { key: null };
      return (of = draft) => issueTreasury(by, of, keys, sent);
    };
    /** A new handle each time, as a dialog opened again or a reloaded page has. */
    const send = (by = 'admin-a', of = draft) => dialog(by)(of);
    const keyOf = (call: number) =>
      (post.mock.calls[call]![1] as { params: { header: Record<string, string> } }).params.header[
        'Idempotency-Key'
      ];
    const answer = (status: number, body: object) =>
      post.mockResolvedValueOnce({
        response: new Response(null, { status }),
        ...body,
      });
    return { post, dialog, send, keyOf, answer };
  }
  const refusal = (code: string, details?: object) => ({
    error: { error: { code, message: '', details } },
  });

  it('repeats a send whose answer was lost or a 5xx with the same id, whatever the amount', async () => {
    const h = setup();
    h.post.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(h.send()).rejects.toThrow('fetch failed');
    h.answer(503, refusal('INTERNAL'));
    await expect(h.send()).rejects.toMatchObject({ status: 503 });
    h.answer(409, refusal('DUPLICATE_REQUEST'));
    await expect(h.send('admin-a', { ...draft, amountCoin: '2000' })).rejects.toMatchObject({
      code: 'DUPLICATE_REQUEST',
    });
    expect(h.keyOf(1)).toBe(h.keyOf(0));
    expect(h.keyOf(2)).toBe(h.keyOf(0));
    // The refusal was a decision: the next issuance is a new one.
    h.answer(200, { data: { data: treasuryIssued } });
    await expect(h.send()).resolves.toEqual(treasuryIssued);
    expect(h.keyOf(3)).not.toBe(h.keyOf(0));
    h.answer(200, { data: { data: treasuryIssued } });
    await h.send();
    expect(h.keyOf(4)).not.toBe(h.keyOf(3));
  });
  it('keeps the id of a lost answer over a refusal that judged no issuance', async () => {
    const h = setup();
    // The first send may have issued; what comes back next says nothing about it.
    h.post.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(h.send()).rejects.toThrow('fetch failed');
    const refusals = [
      [401, 'UNAUTHENTICATED'],
      [403, 'FORBIDDEN'],
      [429, 'RATE_LIMITED'],
      [400, 'VALIDATION_ERROR'],
    ] as const;
    for (const [status, code] of refusals) {
      h.answer(status, refusal(code));
      await expect(h.send()).rejects.toMatchObject({ code });
    }
    h.answer(200, { data: { data: treasuryIssued } });
    await h.send();
    for (let call = 1; call <= refusals.length + 1; call += 1)
      expect(h.keyOf(call)).toBe(h.keyOf(0));
  });
  it.each([
    ['the issuance it made', 200, { data: { data: treasuryIssued } }],
    ['the refusal of another draft', 409, refusal('DUPLICATE_REQUEST')],
  ] as const)(
    'keeps the id of a newer send when an older send of a spent id answers late with %s',
    async (_name, status, body) => {
      const h = setup();
      let late!: () => void;
      h.post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            late = () => resolve({ response: new Response(null, { status }), ...body });
          }),
      );
      // The same id twice, from a dialog left while its send was out and the one opened after it.
      const older = h.send().catch(() => undefined);
      h.answer(200, { data: { data: treasuryIssued } });
      await h.send();
      expect(h.keyOf(1)).toBe(h.keyOf(0));
      h.post.mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(h.send()).rejects.toThrow('fetch failed');
      expect(h.keyOf(2)).not.toBe(h.keyOf(0));
      late();
      await older;
      h.answer(200, { data: { data: treasuryIssued } });
      await h.send();
      expect(h.keyOf(3)).toBe(h.keyOf(2));
    },
  );
  it.each([
    ['before', 'the issuance it made', 200, { data: { data: treasuryIssued } }],
    ['after', 'the refusal of another draft', 409, refusal('DUPLICATE_REQUEST')],
  ] as const)(
    'repeats the id of an open dialog when an older send of it succeeds %s its own answer is lost, until %s',
    async (order, _name, status, body) => {
      const h = setup();
      let succeed!: () => void, lose!: () => void;
      h.post
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              succeed = () =>
                resolve({
                  response: new Response(null, { status: 200 }),
                  data: { data: treasuryIssued },
                });
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              lose = () => reject(new TypeError('fetch failed'));
            }),
        );
      // A dialog left while its send was out, and the one opened after it.
      const older = h.send();
      const press = h.dialog();
      const newer = press().catch((error: unknown) => error);
      const steps = [() => (succeed(), older), () => (lose(), newer)];
      for (const step of order === 'before' ? steps : steps.reverse()) await step();
      h.answer(429, refusal('RATE_LIMITED'));
      await expect(press()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      h.answer(status, body);
      await press().catch(() => undefined);
      for (const call of [1, 2, 3]) expect(h.keyOf(call)).toBe(h.keyOf(0));
      h.answer(200, { data: { data: treasuryIssued } });
      await press();
      expect(h.keyOf(4)).not.toBe(h.keyOf(0));
    },
  );
  it('keeps the id over an account refusal, and never shares it between admins', async () => {
    const h = setup();
    h.answer(403, refusal('FORBIDDEN', [{ path: ['expectedAccountId'], message: 'mismatch' }]));
    await expect(h.send()).rejects.toMatchObject({ status: 403 });
    h.post.mockRejectedValue(new TypeError('fetch failed'));
    await expect(h.send('admin-b')).rejects.toThrow();
    await expect(h.send()).rejects.toThrow();
    expect(h.keyOf(1)).not.toBe(h.keyOf(0));
    expect(h.keyOf(2)).toBe(h.keyOf(0));
  });
});
