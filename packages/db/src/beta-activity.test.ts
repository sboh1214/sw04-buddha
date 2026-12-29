import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readBetaActivity } from './beta-activity.js';
import { watchSignature } from './maker-watch.js';
import { adminAlerts, fills, marketEvents, reconciliationResults } from './schema/index.js';
import {
  createApprovalRequest,
  createMarket,
  createMarketMakerAccount,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { createOrder, type OrderRow } from './test/orders.js';

// Ten seconds of 2024-02-29 KST, read from the database much later.
const at = (ms: number) => new Date(Date.parse('2024-02-28T15:00:00.000Z') + ms);

describe.skipIf(!hasTestDb())('beta operating activity (#466)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });
  const read = (from = 0, to = 10_000) =>
    t.db.transaction((tx) => readBetaActivity(tx, at(from), at(to)), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  const market = (close = 20_000) => createMarket(t.db, { openAt: at(-2_000), closeAt: at(close) });

  it('returns only aggregate decimal strings and never invents unobserved time', async () => {
    await market();
    expect(await read()).toEqual({
      botPostedQty: '0',
      botFilledQty: '0',
      memberSellQty: '0',
      memberSoldQty: '0',
      openMs: '0',
      twoSidedMs: '0',
      botTwoSidedMs: '0',
      approvalCount: '0',
      approvalMs: '0',
      assetMismatches: '0',
      collateralMismatches: '0',
      settlementMismatches: '0',
    });
  });

  it('counts posted remainders and sale quantities, clipping both linked fill directions to the period', async () => {
    const { id: marketId } = await market();
    const maker = await createMarketMakerAccount(t.db);
    const member = (await createUser(t.db)).user.id;
    const trade = (incoming: OrderRow, resting: OrderRow, qty: number) =>
      t.db.insert(fills).values({
        marketId,
        kind: 'trade',
        incomingOrderId: incoming.id,
        restingOrderId: resting.id,
        incomingOwnerId: incoming.userId,
        restingOwnerId: resting.userId,
        incomingAccountType: incoming.userId === maker ? 'market_maker' : 'member',
        restingAccountType: resting.userId === maker ? 'market_maker' : 'member',
        outcome: 'YES',
        side: incoming.side,
        qty,
        priceCoin: 50,
        yesPriceCoin: 50,
        amountCoin: BigInt(50 * qty),
        createdAt: incoming.createdAt,
      });
    const buy = { marketId, userId: maker } as const;
    const sell = { marketId, userId: member, side: 'sell' } as const;
    const ioc = { ...sell, timeInForce: 'ioc' } as const;
    const old = await createOrder(t.db, { ...buy, qty: 20, createdAt: at(-1) });
    const memberAsk = await createOrder(t.db, { ...sell, qty: 7, createdAt: at(0) });
    const bid = await createOrder(t.db, { ...buy, qty: 5, createdAt: at(1) });
    // Another member buys three of the first sale. The member's next sale is partially filled.
    const buyer = (await createUser(t.db)).user.id;
    const bought = (qty: number, ms: number) =>
      createOrder(t.db, {
        marketId,
        userId: buyer,
        timeInForce: 'ioc',
        qty,
        filledQty: qty,
        status: 'filled',
        createdAt: at(ms),
      });
    await trade(await bought(3, 1), memberAsk, 3);
    const partial = await createOrder(t.db, {
      ...ioc,
      qty: 6,
      filledQty: 2,
      status: 'cancelled',
      createdAt: at(2),
    });
    await trade(partial, bid, 2);
    const sold = await createOrder(t.db, {
      ...ioc,
      qty: 1,
      filledQty: 1,
      status: 'filled',
      createdAt: at(3),
    });
    await trade(sold, old, 1);
    await createOrder(t.db, { ...ioc, qty: 4, createdAt: at(4), rejectReason: 'no_quote' });
    await createOrder(t.db, { ...ioc, qty: 9, createdAt: at(5), rejectReason: 'paused' });
    await createOrder(t.db, {
      ...ioc,
      qty: 9,
      createdAt: at(6),
      rejectReason: 'insufficient_contracts',
    });
    // A sale from before the period counts nowhere, whenever it fills.
    const oldAsk = await createOrder(t.db, { ...sell, qty: 2, createdAt: at(-1) });
    await trade(await bought(2, 7), oldAsk, 2);
    // Four rested before a later withdrawal: a same-millisecond end hides nothing. A rejected bid
    // never rested.
    await createOrder(t.db, { ...buy, qty: 4, status: 'cancelled', createdAt: at(7) });
    await createOrder(t.db, { ...buy, qty: 10, status: 'rejected', createdAt: at(8) });
    const later = await createOrder(t.db, {
      ...ioc,
      qty: 1,
      filledQty: 1,
      status: 'filled',
      createdAt: at(10_000),
    });
    await trade(later, bid, 1);
    const laterBuy = await createOrder(t.db, {
      marketId,
      qty: 1,
      filledQty: 1,
      status: 'filled',
      createdAt: at(10_001),
    });
    await trade(laterBuy, memberAsk, 1);

    expect(await read()).toMatchObject({
      botPostedQty: '9',
      botFilledQty: '2',
      memberSellQty: '18',
      memberSoldQty: '6',
    });
    expect(await read(0, 11_000)).toMatchObject({
      botPostedQty: '9',
      botFilledQty: '3',
      memberSellQty: '19',
      memberSoldQty: '8',
    });
    expect(await read(10_000, 11_000)).toMatchObject({
      botPostedQty: '0',
      botFilledQty: '0',
      memberSellQty: '1',
      memberSoldQty: '1',
    });
  });

  it('clips observation history and current state to open time, pauses, scheduled close and early close', async () => {
    const a = await market();
    const b = await market(7500);
    // Only the isolated test owner can supply historical observer records.
    await t.asOwner(
      `INSERT INTO market_maker_supply_intervals
      (market_id,started_at,ended_at,applied_txid,is_open,close_at,bot_yes_buy,bot_no_buy,yes_ask,no_ask)
      VALUES ($1,$2,$3,'1',true,$7,false,false,true,false),
        ($1,$3,$4,'2',true,$7,true,false,true,true),
        ($1,$4,$5,'3',false,$7,true,true,true,true),
        ($1,$5,$6,'4',true,$7,true,true,true,true)`,
      [a.id, at(-1000), at(1000), at(3000), at(5000), at(8000), a.closeAt],
    );
    await t.asOwner(
      `UPDATE market_maker_supply_states SET first_observed_at=$2, started_at=$3,
      is_open=true,bot_yes_buy=true,bot_no_buy=false,yes_ask=true,no_ask=true WHERE market_id=$1`,
      [a.id, at(-1000), at(8000)],
    );
    await t.asOwner(
      `UPDATE market_maker_supply_states SET first_observed_at=$2,started_at=$2,
      is_open=true,bot_yes_buy=true,bot_no_buy=true,yes_ask=true,no_ask=true WHERE market_id=$1`,
      [b.id, at(6000)],
    );
    await t.db.insert(marketEvents).values({
      marketId: a.id,
      type: 'closed',
      fromStatus: 'paused',
      toStatus: 'closed',
      createdAt: at(9000),
    });
    await createOrder(t.db, { marketId: a.id, side: 'sell', createdAt: at(9000) });
    await createOrder(t.db, { marketId: b.id, side: 'sell', createdAt: at(7500) });
    // A: [0,3s) + [5s,9s); B: [6s,7.5s). Physical supply after a close is ignored.
    expect(await read()).toMatchObject({
      openMs: '8500',
      twoSidedMs: '7500',
      botTwoSidedMs: '4500',
      memberSellQty: '0',
    });
    expect(await read(5500, 6500)).toMatchObject({
      openMs: '1500',
      twoSidedMs: '1500',
      botTwoSidedMs: '1500',
    });
  });

  it('times only approved opening reviews by decision day, retaining the full wait', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const targetId = (await market()).id;
    const review = { requestedBy: admin, targetType: 'market', targetId, kind: 'market_review' };
    const approve = (ms: number) => ({ status: 'approved', by: admin, at: at(ms) }) as const;
    await createApprovalRequest(t.db, { ...review, requestedAt: at(-6001), decision: approve(0) });
    await createApprovalRequest(t.db, { ...review, requestedAt: at(500), decision: approve(621) });
    await createApprovalRequest(t.db, {
      ...review,
      requestedAt: at(800),
      decision: approve(10_000),
    });
    await createApprovalRequest(t.db, {
      ...review,
      requestedAt: at(800),
      decision: { ...approve(850), status: 'rejected' },
    });
    await createApprovalRequest(t.db, {
      ...review,
      requestedAt: at(800),
      kind: 'market_supplement',
      decision: { ...approve(900), by: (await createUser(t.db, { role: 'admin' })).user.id },
    });
    await createApprovalRequest(t.db, { ...review, requestedAt: at(900) });
    expect(await read()).toMatchObject({ approvalCount: '2', approvalMs: '6122' });
  });

  it('counts fresh #423 categories once, including concrete settlement evidence and inbox-only duplicate payouts', async () => {
    const { id: marketId } = await market();
    const targetKey = `market:${marketId}`;
    type Finding = Parameters<typeof watchSignature>[0];
    const loss = (code: Finding['code'], detail: string): Finding => ({
      code,
      detail,
      expected: '0',
      actual: '1',
    });
    const asset = loss('contract_lock', 'holder:YES');
    const collateral = loss('account_balance', '17');
    const pair = loss('pair_collateral', '');
    const settlement = loss('settlement_books', 'mismatch');
    const payout = loss('pair_ledger', 'settlement:payout:3');
    const both = ['asset_mismatch', 'duplicate_payout'];
    const audit = async (
      ms: number,
      findings: Finding[],
      causes: string[],
      concrete?: Finding[],
      newMismatchCategories: string[] = [],
    ) => {
      const checkedAt = at(ms);
      const assets = [
        ...findings.filter((f) => f.code !== 'settlement_books'),
        ...(concrete ?? []),
      ].map(watchSignature);
      const [row] = await t.db
        .insert(reconciliationResults)
        .values({
          scope: 'market',
          targetKey,
          marketId,
          source: 'scheduled',
          checkedAt,
          ledgerCursor: 0,
          findings,
          passed: findings.length === 0,
          facts: {
            newMismatchCategories,
            watch: { assets, settlement: concrete },
            accounts: [{ kind: 'market_collateral', accountId: '17' }],
          },
        })
        .returning({ id: reconciliationResults.id });
      for (const cause of causes) {
        const resultId = String(row!.id);
        await t.db.insert(adminAlerts).values({
          type: 'reconciliation_watch',
          eventKey: `${targetKey}:audit:${resultId}:${cause}`,
          params: { cause, marketId, resultId, automaticPause: false },
          createdAt: checkedAt,
          urgency: 'urgent',
        });
      }
    };
    const changed = ['asset_mismatch'];
    await audit(-1, [asset], changed);
    await audit(0, [asset, collateral, pair], changed, [], ['collateral']);
    await audit(1, [asset, collateral, pair], []);
    expect(await read()).toMatchObject({
      assetMismatches: '0',
      collateralMismatches: '1',
      settlementMismatches: '0',
    });
    await audit(
      2,
      [asset, collateral, pair, loss('empty_position_cost', 'holder:NO'), settlement],
      both,
      [payout],
      ['settlement', 'asset'],
    );
    await audit(3, [], []);
    await audit(4, [], ['duplicate_payout']);
    await audit(5, [settlement], changed, [payout], ['settlement']);
    await audit(6, [collateral, settlement], changed, [payout], ['collateral']);
    await audit(7, [], ['post_close_fill', 'duplicate_active_strategy']);
    // An old worker observed a repair while a different category persisted.
    // The next audit can have identical signatures, but only one new category.
    await audit(8, [asset, collateral], [], []);
    await audit(9, [asset, collateral], changed, [], ['asset']);
    await audit(
      10,
      [settlement, loss('market_maker_recall', 'recall:remaining')],
      changed,
      [payout],
      ['asset'],
    );
    expect(await read(8, 11)).toMatchObject({
      assetMismatches: '2',
      collateralMismatches: '0',
      settlementMismatches: '0',
    });
    await audit(10_000, [asset], both);
    expect(await read()).toMatchObject({
      assetMismatches: '3',
      collateralMismatches: '2',
      settlementMismatches: '3',
    });
    expect(await read(2, 3)).toMatchObject({
      assetMismatches: '1',
      collateralMismatches: '0',
      settlementMismatches: '1',
    });
  });
});
