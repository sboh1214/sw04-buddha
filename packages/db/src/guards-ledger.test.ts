/**
 * Guards of the ledger's permanent records that no feature test reaches: settlement records and
 * fill realizations, written past the library (drizzle/0004_ledger_guards.sql).
 */
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { settleMarketPositions } from './market-settlement.js';
import { fillRealizations, positions, positionSettlements } from './schema/index.js';
import { createMarket, createMarketMakerAccount, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { mintTestPairs } from './test/ledger.js';
import { createFillRecord, openOrderIntake } from './test/orders.js';

const PERMANENT = /permanent/;
const DENIED = { cause: { code: '42501' } };

describe.skipIf(!hasTestDb())('ledger guards (integration)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
  });

  describe('position_settlements', () => {
    async function fixture() {
      const market = await createMarket(t.db, { status: 'settling', resolvedResult: 'YES' });
      const yes = (await createUser(t.db, { balanceCoin: 500n })).user.id;
      const no = (await createUser(t.db, { balanceCoin: 500n })).user.id;
      await mintTestPairs(t.db, { marketId: market.id, yesHolderId: yes, noHolderId: no, qty: 1 });
      const losing = {
        marketId: market.id,
        userId: no,
        outcome: 'NO' as const,
        result: 'YES' as const,
        judgementVersion: 1,
        ruleVersion: market.ruleVersion!,
        qty: 1,
        costBasisCoin: 50n,
        realizedPnlBeforeCoin: 0n,
        payoutPerContractCoin: 0,
        payoutCoin: 0n,
        settlementPnlCoin: -50n,
        ledgerEntryId: null,
        settledAt: new Date(),
      };
      return { market, no, losing };
    }

    it('requires the holding’s retirement in the same commit even for a zero payout', async () => {
      const { market, losing } = await fixture();
      await expect(t.db.insert(positionSettlements).values(losing)).rejects.toThrow();
      expect(await t.db.select().from(positionSettlements)).toEqual([]);
      expect(await t.db.select().from(positions).where(eq(positions.marketId, market.id))).toEqual(
        expect.arrayContaining([expect.objectContaining({ qty: 1, settled: false })]),
      );
    });

    it('refuses a falsified holding snapshot, calculation, result and payout link', async () => {
      const { losing } = await fixture();
      for (const change of [
        { qty: 2 },
        { costBasisCoin: 49n },
        { realizedPnlBeforeCoin: 1n },
        { settlementPnlCoin: 0n },
        { payoutPerContractCoin: 50 },
        { result: 'VOID' as const },
        { payoutCoin: 1n },
        { ledgerEntryId: 12345 },
      ]) {
        await expect(
          t.db.insert(positionSettlements).values({ ...losing, ...change }),
          Object.keys(change).join(),
        ).rejects.toThrow();
      }
      expect(await t.db.select().from(positionSettlements)).toEqual([]);
    });

    it('is permanent for the app and the owner, and admits no second payment', async () => {
      const { market, no } = await fixture();
      await t.db.transaction((tx) => settleMarketPositions(tx, market.id));
      const where = and(
        eq(positionSettlements.marketId, market.id),
        eq(positionSettlements.userId, no),
      );
      const [record] = await t.db.select().from(positionSettlements).where(where);
      await expect(
        t.db.update(positionSettlements).set({ qty: 2 }).where(where),
      ).rejects.toMatchObject(DENIED);
      await expect(t.db.delete(positionSettlements).where(where)).rejects.toMatchObject(DENIED);
      await expect(
        t.asOwner('UPDATE position_settlements SET qty = qty WHERE market_id = $1', [market.id]),
      ).rejects.toThrow(PERMANENT);
      await expect(
        t.asOwner('DELETE FROM position_settlements WHERE market_id = $1', [market.id]),
      ).rejects.toThrow(PERMANENT);
      await expect(t.db.insert(positionSettlements).values(record!)).rejects.toThrow();
      expect((await t.db.select().from(positionSettlements).where(where))[0]).toEqual(record);
    });
  });

  describe('fill_realizations (ADR-0143)', () => {
    let adminId: string;
    beforeEach(async () => {
      adminId = (await createUser(t.db, { role: 'admin' })).user.id;
      await openOrderIntake(t.db, { adminId });
    });

    const member = async () => (await createUser(t.db, { balanceCoin: 1_000n })).user.id;
    const openMarket = async () => (await createMarket(t.db, { createdBy: adminId })).id;
    const values = (fillId: number, proceeds: bigint, cost: bigint, pnl = proceeds - cost) => ({
      fillId,
      proceedsCoin: proceeds,
      costReleasedCoin: cost,
      realizedPnlCoin: pnl,
    });
    const stored = () => t.db.select().from(fillRealizations).orderBy(asc(fillRealizations.fillId));

    it('takes one record per trade fill of a member seller, the three amounts one fact', async () => {
      // A member's sale to a member, written to `fills` alone: 2 YES at 30, amount 60.
      const { fill } = await createFillRecord(t.db, {
        marketId: await openMarket(),
        incomingOwnerId: await member(),
        restingOwnerId: await member(),
        side: 'sell',
        priceCoin: 30,
        qty: 2,
      });
      for (const [refused, constraint] of [
        // Not proceeds − cost.
        [values(fill.id, 60n, 45n, 16n), 'fill_realizations_realized_pnl_coin_check'],
        // A negative cost.
        [values(fill.id, 60n, -1n), 'fill_realizations_cost_released_coin_check'],
        // Not the fill's amount less its fee.
        [values(fill.id, 59n, 45n), 'fill_realizations_check'],
        [values(fill.id, 61n, 45n), 'fill_realizations_check'],
        // No such fill: the trigger answers before the foreign key is looked at.
        [values(fill.id + 1_000, 60n, 45n), 'fill_realizations_check'],
      ] as const) {
        await expect(t.db.insert(fillRealizations).values(refused)).rejects.toMatchObject({
          cause: { constraint },
        });
      }
      expect(await stored()).toEqual([]);
      // A loss is a record too: the cost above the proceeds.
      await t.db.insert(fillRealizations).values(values(fill.id, 60n, 75n));
      expect(await stored()).toEqual([values(fill.id, 60n, 75n, -15n)]);
      await expect(
        t.db.insert(fillRealizations).values(values(fill.id, 60n, 45n)),
      ).rejects.toMatchObject({ cause: { constraint: 'fill_realizations_pkey' } });
    });

    it('refuses a pair mint’s fill and a sale by the 운영 마켓메이커', async () => {
      const market = await openMarket();
      const marketMaker = await createMarketMakerAccount(t.db);
      const mint = await createFillRecord(t.db, {
        marketId: market,
        incomingOwnerId: await member(),
        restingOwnerId: await member(),
        priceCoin: 60,
      });
      expect(mint.fill.kind).toBe('pair_mint');
      // The bot only rests, so it sells as the resting side of a buy.
      const botRests = await createFillRecord(t.db, {
        marketId: market,
        incomingOwnerId: await member(),
        restingOwnerId: marketMaker,
        side: 'buy',
        kind: 'trade',
        priceCoin: 60,
      });
      for (const { fill } of [mint, botRests]) {
        await expect(
          t.db.insert(fillRealizations).values(values(fill.id, 60n, 50n)),
          `${fill.kind} ${fill.side}`,
        ).rejects.toMatchObject({ cause: { constraint: 'fill_realizations_check' } });
      }
      expect(await stored()).toEqual([]);
      // A member selling to the bot is a member's sale: recorded.
      const memberSells = await createFillRecord(t.db, {
        marketId: market,
        incomingOwnerId: await member(),
        restingOwnerId: marketMaker,
        side: 'sell',
        priceCoin: 60,
        realization: { realizedPnlCoin: 10n },
      });
      expect(await stored()).toEqual([values(memberSells.fill.id, 60n, 50n)]);
      // The trigger names `member` where the live write asks the one rule (`isHumanAccount`). They
      // agree while `member` is the only type of a person: a second one must widen the trigger,
      // or its sales would be refused at intake.
      const { rows } = await t.asOwner(
        `SELECT e.enumlabel::text AS kind FROM pg_enum e
         WHERE e.enumtypid = 'account_type'::regtype
           AND is_human_account_type(e.enumlabel::text::account_type)`,
      );
      expect(rows).toEqual([{ kind: 'member' }]);
    });

    it('is permanent for the app and the owner', async () => {
      const recorded = await createFillRecord(t.db, {
        marketId: await openMarket(),
        incomingOwnerId: await member(),
        restingOwnerId: await member(),
        side: 'sell',
        priceCoin: 30,
        qty: 2,
        realization: { realizedPnlCoin: -7n },
      });
      const before = await stored();
      expect(before).toEqual([values(recorded.fill.id, 60n, 67n)]);
      const mine = eq(fillRealizations.fillId, recorded.fill.id);
      // The app holds neither privilege, whatever the trigger would say.
      await expect(
        t.db.update(fillRealizations).set({ realizedPnlCoin: 1n }).where(mine),
      ).rejects.toMatchObject(DENIED);
      await expect(t.db.delete(fillRealizations).where(mine)).rejects.toMatchObject(DENIED);
      // The owner too: the trigger refuses what the privileges would allow.
      await expect(
        t.asOwner('UPDATE fill_realizations SET realized_pnl_coin = realized_pnl_coin'),
      ).rejects.toThrow(PERMANENT);
      await expect(t.asOwner('DELETE FROM fill_realizations')).rejects.toThrow(PERMANENT);
      expect(await stored()).toEqual(before);
      const { rows } = await t.asOwner<{ privilege: string }>(
        `SELECT privilege_type AS privilege FROM information_schema.role_table_grants
         WHERE grantee = 'buddha_app' AND table_schema = 'public'
           AND table_name = 'fill_realizations' ORDER BY 1`,
      );
      expect(rows.map((row) => row.privilege)).toEqual(['INSERT', 'SELECT']);
    });

    it('fixes the search path of both functions, pg_temp last, and runs as the caller', async () => {
      const { rows } = await t.asOwner(
        `SELECT proname AS name, proconfig AS config, prosecdef AS definer FROM pg_proc
         WHERE proname IN ('fill_realizations_check', 'fill_realizations_keep_record')
         ORDER BY proname`,
      );
      expect(rows).toEqual(
        ['fill_realizations_check', 'fill_realizations_keep_record'].map((name) => ({
          name,
          config: ['search_path=pg_catalog, public, pg_temp'],
          definer: false,
        })),
      );
    });
  });
});
