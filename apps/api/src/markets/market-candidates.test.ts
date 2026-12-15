import { connectTestDb, createCategory, createMarket, type TestDb } from '@buddha/db/test';
import { MARKET_REVIEW_UNFINISHED_STATUSES } from '@buddha/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hasTestInfra } from '../test/setup-env.js';
import { similarMarketIds, similarMarketsById } from './market-candidates.js';

const title = '2027년 2월 한국은행이 기준금리를 3.5% 이상으로 올릴까?';
const near = '2027년 2월 한국은행 기준금리를 3.5% 이상으로 올릴까?';
const eventDeadline = new Date('2027-02-18T06:00:00Z');

describe.skipIf(!hasTestInfra)('market duplicate candidates (#437)', () => {
  let t: TestDb;
  let categoryId: number;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    categoryId = (await createCategory(t.db)).id;
  });

  it('matches normalized titles across categories, excluding the subject and finished markets', async () => {
    const subject = await createMarket(t.db, { title: 'KOSPI 3,500 이상일까?', status: 'draft' });
    const equivalent = await createMarket(t.db, {
      title: 'ｋｏｓｐｉ 3500  이상일까'.normalize('NFD'),
      status: 'open',
    });
    for (const status of ['resolved', 'settling', 'settled', 'cancelled'] as const) {
      await createMarket(t.db, { title: subject.title, status });
    }
    expect(await similarMarketIds(t.db, subject)).toEqual([equivalent.id]);
    expect(await similarMarketIds(t.db, { ...subject, title: '   ?' })).toEqual([]);
  });

  it('orders exact before fuzzy even for drafts, uses the supplied content, and batches the same results', async () => {
    const subject = await createMarket(t.db, {
      title,
      categoryId,
      eventDeadline,
      status: 'review',
    });
    const exact = await createMarket(t.db, { title, status: 'draft' });
    const fuzzy = await createMarket(t.db, { title: near, categoryId, eventDeadline });
    const unrelated = await createMarket(t.db, {
      title: '첫눈이 올까?',
      categoryId,
      eventDeadline,
    });
    expect(await similarMarketIds(t.db, subject)).toEqual([exact.id, fuzzy.id]);
    expect(await similarMarketIds(t.db, { ...subject, title: unrelated.title })).toEqual([
      unrelated.id,
    ]);
    const ids = [subject.id, exact.id, fuzzy.id, unrelated.id];
    expect(await similarMarketsById(t.db, ids)).toEqual(
      new Map([
        [subject.id, [exact.id, fuzzy.id]],
        [exact.id, [subject.id]],
        [fuzzy.id, [subject.id]],
        [unrelated.id, []],
      ]),
    );
    expect(await similarMarketsById(t.db, [])).toEqual(new Map());
  });

  it('distinguishes date and threshold templates, including decimal boundaries and the KST date', async () => {
    const subject = await createMarket(t.db, { title, categoryId, eventDeadline });
    for (const different of [
      title.replace('2027', '2028'),
      title.replace('2월', '3월'),
      title.replace('3.5%', '3.6%'),
      title.replace('3.5%', '35%'),
      title.replace('3.5%', '-3.5%'),
      title.replace('3.5%', '3.5억'),
    ]) {
      await createMarket(t.db, { title: different, categoryId, eventDeadline });
    }
    await createMarket(t.db, {
      title: near,
      categoryId,
      eventDeadline: new Date('2027-02-18T15:00:00Z'),
    });
    await createMarket(t.db, { title: near, eventDeadline });
    expect(await similarMarketIds(t.db, subject)).toEqual([]);
    const draft = await createMarket(t.db, {
      title: near,
      categoryId,
      eventDeadline: null,
      status: 'draft',
    });
    expect(await similarMarketIds(t.db, subject)).toEqual([draft.id]);
  });

  it.each([
    {
      template: '2027년 2월 한국은행이 기준금리를 전월보다 -.5% 조정할까?',
      unit: '-.5%',
      equivalent: '−0.5％',
      different: ['+.5%', '5%', '-5%'],
    },
    {
      template: title,
      unit: '3.5%',
      equivalent: '3.50%',
      different: ['3.51%', '3.50000000000000000001%', '3.50%p'],
    },
    {
      template: '2027년 2월 마지막 거래일 회사채와 국고채 3년물 금리차가 0.65%p 이상일까?',
      unit: '0.65%p',
      equivalent: '0.65％ Ｐ',
      different: ['0.65%'],
    },
    {
      template: '2027년 1분기 한국 농산물의 미국 수출액이 3천만 달러 이상일까?',
      unit: '3천만 달러',
      equivalent: '3천만달러',
      different: ['3천 달러', '3천억 달러', '3천만 원'],
    },
    {
      template: '2027년 1월 서울의 하루 최대 강수량이 30mm 이상일까?',
      unit: '30mm',
      equivalent: '30 mm',
      different: ['30cm'],
    },
  ])(
    'keeps the entire unit of $unit when comparing thresholds',
    async ({ template, unit, equivalent, different }) => {
      const create = (value: string) =>
        createMarket(t.db, { title: template.replace(unit, value), categoryId, eventDeadline });
      const subject = await create(unit);
      const match = await create(equivalent);
      for (const value of different) await create(value);

      expect(await similarMarketIds(t.db, subject)).toEqual([match.id]);
      expect((await similarMarketsById(t.db, [subject.id])).get(subject.id)).toEqual([match.id]);
    },
  );

  it('does not flag different subjects merely sharing a long template', async () => {
    const subject = await createMarket(t.db, {
      categoryId,
      eventDeadline,
      title: '2027년 1분기 인삼류 수출액이 5,200만 달러 이상일까?',
    });
    await createMarket(t.db, {
      categoryId,
      eventDeadline,
      title: subject.title.replace('인삼류', '딸기'),
    });
    expect(await similarMarketIds(t.db, subject)).toEqual([]);
  });

  it('includes every unfinished status', async () => {
    const subject = await createMarket(t.db, { title });
    for (const status of MARKET_REVIEW_UNFINISHED_STATUSES) {
      const other = await createMarket(t.db, { title: `${title} ${status}`, status });
      expect(await similarMarketIds(t.db, { ...subject, title: other.title })).toEqual([other.id]);
    }
  });

  it('caps deterministic ties at five per market', async () => {
    const subject = await createMarket(t.db, { title });
    const matches: string[] = [];
    for (let i = 0; i < 7; i++) matches.push((await createMarket(t.db, { title })).id);
    const top = matches.sort().slice(0, 5);
    expect(await similarMarketIds(t.db, subject)).toEqual(top);
    expect((await similarMarketsById(t.db, [subject.id, subject.id])).get(subject.id)).toEqual(top);
  });
});
