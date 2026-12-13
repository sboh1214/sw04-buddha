// 제안 출처 목록 (#434, ADR-0233; M15-Q3): the seed's suggested allowed sources and the step that puts
// them in, apart from seed.ts — the CLI entry, which runs at import — so a test can call them.
import type { AllowedSourceKind, AllowedSourceMethod, CategorySlug } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import type { Db } from './client.js';
import { adminActions, allowedSources } from './schema/index.js';
import { lockSeed, seedMarketCategoryIds } from './seed-writes.js';

/** One row of the suggested list: what the owner is asked to confirm (M15-Q3). */
export interface SuggestedSource {
  name: string;
  kind: AllowedSourceKind;
  /** The host the seed markets cite, `www.` dropped (normalizeSourceDomain leaves it so). */
  domain: string;
  /** A proposal: nobody fetched the site to see whether it has the feed or the API. */
  method: AllowedSourceMethod;
  /**
   * The seed category two thirds or more of the seed markets citing it are filed under, else none
   * (a source of every category); the wire service has none.
   */
  category: CategorySlug | null;
  /** On for an official body (M15-D7: official items are kept at night), off for the wire. */
  nightCollection: boolean;
  /** 예상 갱신 간격 (M15-D36) in minutes, a proposal by what the source publishes. */
  expectedIntervalMinutes: number;
}

const HOUR = 60;
const DAY = 24 * HOUR;

/** An official body's row: read at night too (M15-D7: official items are kept at night). */
function official(
  domain: string,
  name: string,
  category: CategorySlug | null,
  method: AllowedSourceMethod,
  expectedIntervalMinutes: number,
): SuggestedSource {
  return {
    name,
    kind: 'official',
    domain,
    method,
    category,
    nightCollection: true,
    expectedIntervalMinutes,
  };
}

/**
 * The suggested list (M15-Q3 '공식 기관+통신사 1곳 … 초기 목록은 시드 시장이 인용한 약 40개 도메인으로
 * 만들어 PR에서 오너가 확인'; ADR-0233 decision 4): every Korean official body's host that three or
 * more seed markets (SEED_MARKETS and SEED_DISPLAY_MARKETS) cite as a 1차 or 대체 출처 — 40 — in
 * the order of how many cite it, then the one wire service, 연합뉴스, the most cited host that is
 * no official body's (seed-sources.test.ts derives the counts from the seed markets). Private
 * companies, foreign bodies, associations and press outlets the seed cites are not on it. Every
 * row goes in turned off: turning one on is the owner's step once the list is confirmed and its
 * address written (LAUNCH-CHECKLIST '허용 출처 초기 목록 확인'). Methods and intervals are proposals.
 */
export const SUGGESTED_SOURCES: readonly SuggestedSource[] = [
  // The forty official bodies, most cited first: host, name, category, method, interval.
  official('korea.kr', '대한민국 정책브리핑', null, 'rss', DAY),
  official('weather.go.kr', '기상청 날씨누리', 'society', 'api', 3 * HOUR),
  official('motir.go.kr', '산업통상부', null, 'rss', 3 * DAY),
  official('data.kma.go.kr', '기상청 기상자료개방포털', 'society', 'api', DAY),
  official('ecos.bok.or.kr', '한국은행 경제통계시스템(ECOS)', 'economy', 'api', DAY),
  official('mods.go.kr', '국가데이터처', 'economy', 'rss', 3 * DAY),
  official('kosis.kr', '국가통계포털(KOSIS)', 'economy', 'api', 7 * DAY),
  official('bok.or.kr', '한국은행', 'economy', 'rss', 3 * DAY),
  official('dart.fss.or.kr', '금융감독원 전자공시시스템(DART)', null, 'api', 3 * DAY),
  official('kind.krx.co.kr', '한국거래소 KIND', null, 'rss', 3 * DAY),
  official('msit.go.kr', '과학기술정보통신부', 'tech', 'rss', 3 * DAY),
  official('likms.assembly.go.kr', '국회 의안정보시스템', 'politics', 'api', 3 * DAY),
  official('molit.go.kr', '국토교통부', 'economy', 'rss', 3 * DAY),
  official('kobis.or.kr', '영화진흥위원회 통합전산망(KOBIS)', 'culture', 'api', DAY),
  official('reb.or.kr', '한국부동산원', 'economy', 'api', 7 * DAY),
  official('mcst.go.kr', '문화체육관광부', 'culture', 'rss', 3 * DAY),
  official('cleanair.seoul.go.kr', '서울특별시 대기환경정보', 'society', 'api', HOUR),
  official('president.go.kr', '청와대', 'politics', 'rss', 3 * DAY),
  official('mafra.go.kr', '농림축산식품부', 'culture', 'rss', 3 * DAY),
  official('mofa.go.kr', '외교부', 'politics', 'rss', 3 * DAY),
  official('kma.go.kr', '기상청', 'society', 'rss', 3 * DAY),
  official('moel.go.kr', '고용노동부', 'economy', 'rss', 3 * DAY),
  official('gwanbo.go.kr', '대한민국 전자관보', null, 'rss', 3 * DAY),
  official('kati.net', 'aT 농식품수출정보(KATI)', 'culture', 'rss', 7 * DAY),
  official('museum.go.kr', '국립중앙박물관', 'culture', 'rss', 7 * DAY),
  official('airkorea.or.kr', '에어코리아', 'society', 'api', HOUR),
  official('kari.re.kr', '한국항공우주연구원', 'tech', 'rss', 7 * DAY),
  official('fta.motir.go.kr', '산업통상부 FTA 강국 KOREA', 'politics', 'rss', 7 * DAY),
  official('mmca.go.kr', '국립현대미술관', 'culture', 'rss', 7 * DAY),
  official('mofe.go.kr', '재정경제부', null, 'rss', 3 * DAY),
  official('kopis.or.kr', '공연예술통합전산망(KOPIS)', 'culture', 'api', 7 * DAY),
  official('stat.molit.go.kr', '국토교통 통계누리', 'economy', 'api', 31 * DAY),
  official('mois.go.kr', '행정안전부', 'politics', 'rss', 3 * DAY),
  official('gokams.or.kr', '예술경영지원센터', 'culture', 'rss', 31 * DAY),
  official('index.krx.co.kr', '한국거래소 KRX 지수', 'economy', 'api', 3 * DAY),
  official('mpm.go.kr', '인사혁신처', 'politics', 'rss', 7 * DAY),
  official('law.go.kr', '국가법령정보센터', null, 'api', 3 * DAY),
  official('laborstat.moel.go.kr', '고용노동통계', 'economy', 'api', 31 * DAY),
  official('eis.work24.go.kr', '고용행정통계(고용24)', 'economy', 'api', 31 * DAY),
  official('record.assembly.go.kr', '국회 회의록 시스템', 'politics', 'api', 7 * DAY),
  // The one wire service, read by day only (M15-D7), filed under no category.
  {
    name: '연합뉴스',
    kind: 'wire',
    domain: 'yna.co.kr',
    method: 'rss',
    category: null,
    nightCollection: false,
    expectedIntervalMinutes: HOUR,
  },
];

/** What `seedSuggestedSources` did. */
export type SuggestedSourcesOutcome =
  { kind: 'inserted'; count: number } | { kind: 'listed' } | { kind: 'managed' };

/**
 * The suggested list goes in, turned off, into a table that holds no source and that no admin has
 * written — a fresh database, a reset one (RESET.md), or one migrated past 0098 whose table is
 * still empty (the deployed site's on the deploy after this, ADR-0233 decision 4) — and nothing of
 * it goes in anywhere else: once a source is listed or an admin wrote one (an `allowed_source`
 * admin record), the list is the admins' (as `seedChargePackages` reads its table). One INSERT
 * under the seed lock, so two seeds at once insert it once and a seed that stops leaves all or
 * none. Each row is `suggested`, turned off and recorded by no admin (`updated_by` null): the
 * seed's first values, not an admin's change. Its category is the seed tree's of that slug when
 * the database has it as a top-level category with no sub-category (seedMarketCategoryIds — the
 * deployed site's legacy tree has none such of the five), else none.
 */
export async function seedSuggestedSources(db: Db): Promise<SuggestedSourcesOutcome> {
  return db.transaction(async (tx) => {
    await lockSeed(tx);
    const [listed] = await tx.select({ id: allowedSources.id }).from(allowedSources).limit(1);
    if (listed) return { kind: 'listed' };
    const [managed] = await tx
      .select({ id: adminActions.id })
      .from(adminActions)
      .where(eq(adminActions.targetType, 'allowed_source'))
      .limit(1);
    if (managed) return { kind: 'managed' };
    const categoryIds = await seedMarketCategoryIds(tx);
    const rows = await tx
      .insert(allowedSources)
      .values(
        SUGGESTED_SOURCES.map((source) => ({
          name: source.name,
          kind: source.kind,
          domain: source.domain,
          method: source.method,
          feedUrl: null,
          categoryId: source.category === null ? null : (categoryIds.get(source.category) ?? null),
          nightCollection: source.nightCollection,
          expectedIntervalMinutes: source.expectedIntervalMinutes,
          enabled: false,
          suggested: true,
        })),
      )
      .returning({ id: allowedSources.id });
    return { kind: 'inserted', count: rows.length };
  });
}
