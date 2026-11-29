import { describe, expect, it } from 'vitest';
import { MARKET_SOURCE_MAX, MARKET_SOURCE_URL_MAX } from './constants.js';
import { ADMIN_ACTION_TYPES, MARKET_STATUSES, type MarketStatus } from './enums.js';
import { EXCLUDED_FEATURE_IDS, findExcludedIdentifier } from './guards/excluded.js';
import { findPrivateField } from './guards/private-data.js';
import { PUBLIC_MARKET_STATUSES } from './market.js';
import {
  MARKET_NEWS_EDITABLE_STATUSES,
  MARKET_NEWS_EXCLUDED_FEATURES,
  MARKET_NEWS_FIELDS,
  MARKET_NEWS_REFUSALS,
  MARKET_NEWS_TITLE_MAX,
  adminMarketNewsItemSchema,
  createMarketNewsBodySchema,
  hasVisibleText,
  marketNewsExcludedWords,
  marketNewsFieldsSchema,
  marketNewsInputSchema,
  marketNewsItemPayloadSchema,
  marketNewsItemSchema,
  marketNewsPublishedAtSchema,
  marketNewsScanText,
  marketNewsSourceNameSchema,
  marketNewsSourceUrlSchema,
  marketNewsTitleSchema,
  marketNewsUpdatePayloadSchema,
  marketNewsWriteRefusal,
  updateMarketNewsBodySchema,
} from './market-news.js';
import { marketSourceUrlSchema, storableInstantSchema } from './market-rules.js';
import { NOTICE_TITLE_MAX_LENGTH } from './notice.js';
import { THEME_NOTICE_TITLE_MAX } from './themes.js';

const ID = '0b6c1f5e-6e0c-4b8f-9a3d-2f1e4c5d6a7b';
const AT = '2026-11-29T03:00:00.000Z';
const ACCOUNT = 'admin-1';

// Characters named by their code points, so the source shows what each case holds.
const ZWSP = '​';
const CGJ = '͏';
const HANGUL_FILLER = 'ㅤ';
const HALFWIDTH_FILLER = 'ﾠ';
const VS16 = '️';
const SOFT_HYPHEN = '­';
const RLO = '‮';
const LRI = '⁦';
const LRM = '‎';
const LINE_SEPARATOR = ' ';
const PARAGRAPH_SEPARATOR = ' ';
const IDEOGRAPHIC_SPACE = '　';
const BRAILLE_BLANK = '\u2800';
const NULL_NOTEHEAD = '\u{1D159}';
const NBSP = ' ';
const LONE_HIGH = '\uD800';
const LONE_LOW = '\uDC00';
const REPLACEMENT = '�';

/** The messages of a failed parse, in order (empty when it passed). */
function issuesOf(schema: { safeParse(value: unknown): unknown }, value: unknown): string[] {
  const result = schema.safeParse(value) as
    { success: true } | { success: false; error: { issues: { message: string }[] } };
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('관련 소식 constants (#82, ADR-0184)', () => {
  it('bounds a title as a post, notice and theme-notice title, and a source as a rule source', () => {
    expect(MARKET_NEWS_TITLE_MAX).toBe(100);
    expect(MARKET_NEWS_TITLE_MAX).toBe(NOTICE_TITLE_MAX_LENGTH);
    expect(MARKET_NEWS_TITLE_MAX).toBe(THEME_NOTICE_TITLE_MAX);
    // 82-5: the link is the rule source's rule — http/https, 500 characters.
    expect(MARKET_SOURCE_URL_MAX).toBe(500);
    expect(MARKET_SOURCE_MAX).toBe(500);
  });

  it('takes writes in the public statuses before the close only (82-7)', () => {
    expect(MARKET_NEWS_EDITABLE_STATUSES).toEqual(['scheduled', 'open', 'paused']);
    for (const status of MARKET_NEWS_EDITABLE_STATUSES) {
      expect(PUBLIC_MARKET_STATUSES).toContain(status);
    }
  });

  it('refuses D21 and D22 in a title, features the excluded list has (82-10)', () => {
    expect(MARKET_NEWS_EXCLUDED_FEATURES).toEqual(['gambling', 'prediction-word']);
    for (const id of MARKET_NEWS_EXCLUDED_FEATURES) expect(EXCLUDED_FEATURE_IDS).toContain(id);
  });

  it('names each refusal on its own path, the order the API checks them', () => {
    expect(MARKET_NEWS_REFUSALS).toEqual({
      status: { notEditable: 'not editable' },
      closeAt: { closed: 'closed' },
      newsId: { notFound: 'not found' },
      publishedAt: { afterNow: 'after now' },
      title: { excludedWord: 'excluded word' },
    });
  });

  it('records three admin action types, each within varchar(40) (82-6)', () => {
    const news = ADMIN_ACTION_TYPES.filter((type) => type.startsWith('market_news_'));
    expect(news).toEqual(['market_news_create', 'market_news_update', 'market_news_delete']);
    // Beside 관련 시장, the other actor-and-time-only market records.
    expect(ADMIN_ACTION_TYPES.indexOf('market_news_create')).toBe(
      ADMIN_ACTION_TYPES.indexOf('market_unlink') + 1,
    );
    for (const type of news) expect(type.length).toBeLessThanOrEqual(40);
  });
});

describe('the title (82-5, 82-10)', () => {
  it('trims, normalises to NFC and keeps the text otherwise', () => {
    expect(marketNewsTitleSchema.parse('  한국은행 기준금리 동결  ')).toBe(
      '한국은행 기준금리 동결',
    );
    const nfd = '기준금리'.normalize('NFD');
    expect(nfd).not.toBe('기준금리');
    expect(marketNewsTitleSchema.parse(nfd)).toBe('기준금리');
    // NFD 배당 is the word once composed.
    expect(issuesOf(marketNewsTitleSchema, '배당'.normalize('NFD'))).toEqual(['excluded word']);
  });

  it('is one line: no control character, line or paragraph separator or bidi control', () => {
    for (const text of [
      '첫 줄\n둘째 줄',
      '탭\t제목',
      '종\u0007소리',
      `줄${LINE_SEPARATOR}바꿈`,
      `문단${PARAGRAPH_SEPARATOR}바꿈`,
      `${RLO}목제`,
      `제목${LRI}abc`,
      `제목${LRM}`,
    ]) {
      expect(issuesOf(marketNewsTitleSchema, text), JSON.stringify(text)).toEqual([
        'must be one line, without control characters',
      ]);
    }
    // A bidi control is refused before the word scan: RLO 당배 draws as 배당.
    expect(issuesOf(marketNewsTitleSchema, `${RLO}당배`)).toEqual([
      'must be one line, without control characters',
    ]);
  });

  it('is required and visible: one `required` issue for empty or invisible text', () => {
    for (const text of [
      '',
      '   ',
      ZWSP,
      HANGUL_FILLER,
      ` ${ZWSP} `,
      `${HANGUL_FILLER}${HALFWIDTH_FILLER}${IDEOGRAPHIC_SPACE}`,
      VS16,
      // Symbols, not default-ignorable or white space, that draw an empty cell (ADR-0184 I-8).
      BRAILLE_BLANK,
      ` ${BRAILLE_BLANK}${BRAILLE_BLANK} `,
      `${BRAILLE_BLANK}${HANGUL_FILLER}`,
      NULL_NOTEHEAD,
    ]) {
      expect(issuesOf(marketNewsTitleSchema, text), JSON.stringify(text)).toEqual(['required']);
    }
    expect(hasVisibleText(`${ZWSP}a`)).toBe(true);
    expect(hasVisibleText(`${NBSP}${SOFT_HYPHEN}`)).toBe(false);
    // A blank cell beside real text is still a title, and it still parts words as a space does.
    expect(hasVisibleText(`${BRAILLE_BLANK}a`)).toBe(true);
    expect(marketNewsTitleSchema.parse(`기준금리${BRAILLE_BLANK}동결`)).toBe(
      `기준금리${BRAILLE_BLANK}동결`,
    );
    expect(marketNewsExcludedWords(`배${BRAILLE_BLANK}당`)).toEqual([]);
  });

  it('counts code points up to 100: an emoji is one, 101 is refused', () => {
    const hundred = '가'.repeat(99) + '😀';
    expect(hundred.length).toBe(101);
    expect(marketNewsTitleSchema.parse(hundred)).toBe(hundred);
    expect(issuesOf(marketNewsTitleSchema, '가'.repeat(101))).toEqual(['at most 100 characters']);
    expect(issuesOf(marketNewsTitleSchema, '😀'.repeat(100))).toEqual([]);
    expect(issuesOf(marketNewsTitleSchema, '😀'.repeat(101))).toEqual(['at most 100 characters']);
  });

  it('stores a lone surrogate as U+FFFD, as Postgres would', () => {
    expect(marketNewsTitleSchema.parse(`제목${LONE_HIGH}`)).toBe(`제목${REPLACEMENT}`);
    expect(marketNewsTitleSchema.parse(`${LONE_LOW}제목`)).toBe(`${REPLACEMENT}제목`);
  });

  it('refuses each D21 word and 예측 outside the genre name, as substrings too', () => {
    for (const text of [
      '베팅',
      '배당',
      '배당률',
      '승률',
      '판돈',
      '당첨',
      '배당금 확대 발표',
      '고배당',
      '복권 당첨 번호',
      '예측',
      '예측치 상회',
      '기상 예측',
    ]) {
      expect(issuesOf(marketNewsTitleSchema, text), text).toEqual(['excluded word']);
    }
  });

  it('reads past characters that draw nothing: ZWSP, CGJ, fillers and variation selectors', () => {
    for (const filler of [ZWSP, CGJ, HANGUL_FILLER, HALFWIDTH_FILLER, VS16, SOFT_HYPHEN]) {
      const text = `배${filler}당`;
      expect(marketNewsScanText(text), JSON.stringify(text)).toBe('배당');
      expect(issuesOf(marketNewsTitleSchema, text), JSON.stringify(text)).toEqual([
        'excluded word',
      ]);
    }
    expect(marketNewsExcludedWords(`예${ZWSP}측`)).toEqual(['예측']);
  });

  it('lets the genre name pass in either spelling, and the allowed economic words', () => {
    for (const text of [
      '예측시장 첫 개장',
      '예측 시장 첫 개장',
      `예측${IDEOGRAPHIC_SPACE}시장 소식`,
      `예측${NBSP}시장 소식`,
      `예측${ZWSP}시장`,
      '물가 상승률 둔화',
      '확률',
      '투표율 집계',
      '순위 발표',
    ]) {
      expect(issuesOf(marketNewsTitleSchema, text), JSON.stringify(text)).toEqual([]);
      expect(marketNewsExcludedWords(text), JSON.stringify(text)).toEqual([]);
    }
    expect(marketNewsScanText('예측 시장과 예측  시장')).toBe('예측시장과 예측시장');
    // 예측 beside the genre name is still a hit.
    expect(marketNewsExcludedWords('예측시장의 예측')).toEqual(['예측']);
  });

  it('names each distinct word once, in the shared check’s order — not the reading order (I-25)', () => {
    // EXCLUDED_FEATURES' order (D22 before D21), each feature's word patterns in order, then the
    // position; a word again later is not named again.
    expect(marketNewsExcludedWords('배당률')).toEqual(['배당', '배당률']);
    expect(marketNewsExcludedWords('당첨 배당 당첨')).toEqual(['배당', '당첨']);
    expect(marketNewsExcludedWords('기준금리 동결')).toEqual([]);
    expect(marketNewsExcludedWords('승률과 예측')).toEqual(['예측', '승률']);
  });

  it('stops a title past the wire bound at that one issue: never counted or scanned (I-26)', () => {
    // 202 UTF-16 code units, every pair a hit: unbounded, the scan's allowance check reads the
    // whole text once per hit. The bound aborts, so neither the count nor the scan runs.
    const title = '예측'.repeat(MARKET_NEWS_TITLE_MAX + 1);
    expect(title).toHaveLength(MARKET_NEWS_TITLE_MAX * 2 + 2);
    expect(issuesOf(marketNewsTitleSchema, title)).toEqual([
      'Too big: expected string to have <=200 characters',
    ]);
    const body = createMarketNewsBodySchema.safeParse({
      title,
      sourceName: '예시 통신',
      sourceUrl: 'https://example.com/news/1',
      publishedAt: AT,
      expectedAccountId: ACCOUNT,
    });
    expect(body.error?.issues.map((issue) => issue.path)).toEqual([['title']]);
    const edit = updateMarketNewsBodySchema.safeParse({ title, expectedAccountId: ACCOUNT });
    expect(edit.error?.issues.map((issue) => issue.path)).toEqual([['title']]);
    // At the bound the rules run as before: 200 code units of 예측 are 200 code points, over the
    // count, and hold the word.
    expect(issuesOf(marketNewsTitleSchema, '예측'.repeat(MARKET_NEWS_TITLE_MAX))).toEqual([
      'at most 100 characters',
      'excluded word',
    ]);
  });

  it('gives an over-long title with a word exactly two issues on `title`', () => {
    const result = createMarketNewsBodySchema.safeParse({
      title: '가'.repeat(150) + '배당',
      sourceName: '예시 통신',
      sourceUrl: 'https://example.com/news/1',
      publishedAt: AT,
      expectedAccountId: ACCOUNT,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
      [['title'], 'at most 100 characters'],
      [['title'], 'excluded word'],
    ]);
  });
});

describe('the source name, address and publish time (82-5)', () => {
  it('holds the source name to the title’s hygiene, up to 500 characters', () => {
    expect(marketNewsSourceNameSchema.parse('  예시 통신 ')).toBe('예시 통신');
    expect(marketNewsSourceNameSchema.parse('가'.repeat(MARKET_SOURCE_MAX))).toHaveLength(500);
    // Over the bound is that one issue (it aborts, as the title's, I-26).
    expect(issuesOf(marketNewsSourceNameSchema, '가'.repeat(MARKET_SOURCE_MAX + 1))).toEqual([
      'Too big: expected string to have <=500 characters',
    ]);
    for (const text of [
      '',
      ZWSP,
      ` ${HANGUL_FILLER} `,
      BRAILLE_BLANK,
      ` ${BRAILLE_BLANK} `,
      NULL_NOTEHEAD,
    ]) {
      expect(issuesOf(marketNewsSourceNameSchema, text), JSON.stringify(text)).toEqual([
        'required',
      ]);
    }
    for (const text of [
      '예시\n통신',
      `예시${LINE_SEPARATOR}통신`,
      `예시${PARAGRAPH_SEPARATOR}통신`,
      `${RLO}통신`,
    ]) {
      expect(issuesOf(marketNewsSourceNameSchema, text), JSON.stringify(text)).toEqual([
        'must be one line, without control characters',
      ]);
    }
    // A separator at either end is white space the trim takes off.
    expect(marketNewsSourceNameSchema.parse(`예시${PARAGRAPH_SEPARATOR}`)).toBe('예시');
    expect(marketNewsSourceNameSchema.parse(`통신${LONE_HIGH}`)).toBe(`통신${REPLACEMENT}`);
    expect(marketNewsSourceNameSchema.parse('통신'.normalize('NFD'))).toBe('통신');
  });

  it('does not scan the source name for words (82-10 names the title only)', () => {
    expect(marketNewsSourceNameSchema.parse('배당 신문')).toBe('배당 신문');
    expect(marketNewsSourceNameSchema.parse('예측 연구소')).toBe('예측 연구소');
  });

  it('takes the rule source’s address rule: http or https, trimmed, up to 500 characters', () => {
    expect(marketNewsSourceUrlSchema.parse('  https://example.com/news/1 ')).toBe(
      'https://example.com/news/1',
    );
    expect(marketNewsSourceUrlSchema.parse('http://example.com')).toBe('http://example.com');
    // Stored as entered, as a rule source's address is: no normalisation.
    expect(marketNewsSourceUrlSchema.parse('HTTPS://Example.com/A')).toBe('HTTPS://Example.com/A');
    for (const url of ['javascript:alert(1)', 'ftp://example.com/x', 'example.com', 'https://']) {
      expect(issuesOf(marketNewsSourceUrlSchema, url), url).toEqual(['Invalid URL']);
      expect(marketSourceUrlSchema.safeParse(url).success, url).toBe(false);
    }
    expect(issuesOf(marketNewsSourceUrlSchema, '')).toEqual(['required']);
    expect(issuesOf(marketNewsSourceUrlSchema, '   ')).toEqual(['required']);
    const base = 'https://example.com/';
    const longest = base + 'a'.repeat(MARKET_SOURCE_URL_MAX - base.length);
    expect(marketNewsSourceUrlSchema.parse(longest)).toBe(longest);
    expect(issuesOf(marketNewsSourceUrlSchema, `${longest}a`)).toHaveLength(1);
  });

  it('replaces a lone surrogate before the address check', () => {
    // U+FFFD in a host is no address, as Postgres would have stored it.
    expect(issuesOf(marketNewsSourceUrlSchema, `https://a${LONE_HIGH}.com`)).toEqual([
      'Invalid URL',
    ]);
    expect(marketNewsSourceUrlSchema.parse(`https://example.com/${LONE_LOW}`)).toBe(
      `https://example.com/${REPLACEMENT}`,
    );
  });

  it('takes the publish time as a storable ISO instant; after now is the server’s check', () => {
    expect(marketNewsPublishedAtSchema).toBe(storableInstantSchema);
    expect(marketNewsPublishedAtSchema.parse(AT)).toBe(AT);
    // A future instant parses: the API refuses it against the database clock ('after now').
    expect(marketNewsPublishedAtSchema.parse('2999-01-01T00:00:00.000Z')).toBe(
      '2999-01-01T00:00:00.000Z',
    );
    for (const value of ['2026-11-29', '2026-11-29T12:00', '0050-01-01T00:00:00.000Z', 1]) {
      expect(marketNewsPublishedAtSchema.safeParse(value).success, String(value)).toBe(false);
    }
  });
});

describe('the bodies and answers', () => {
  const fields = {
    title: '한국은행 기준금리 동결',
    sourceName: '예시 통신',
    sourceUrl: 'https://example.com/news/1',
    publishedAt: AT,
  };

  it('creates from the four fields and the account, the market from the path alone (82-3)', () => {
    expect(
      createMarketNewsBodySchema.parse({ ...fields, expectedAccountId: ACCOUNT, marketId: ID }),
    ).toEqual({ ...fields, expectedAccountId: ACCOUNT });
    expect(marketNewsInputSchema.parse({ ...fields, summary: '요약' })).toEqual(fields);
    for (const field of MARKET_NEWS_FIELDS) {
      const { [field]: _left, ...rest } = fields;
      expect(
        createMarketNewsBodySchema.safeParse({ ...rest, expectedAccountId: ACCOUNT }).success,
        field,
      ).toBe(false);
    }
    expect(createMarketNewsBodySchema.safeParse(fields).success).toBe(false);
  });

  it('edits any of the fields, at least one beside the account', () => {
    expect(
      updateMarketNewsBodySchema.parse({ title: ' 새 제목 ', expectedAccountId: ACCOUNT }),
    ).toEqual({ title: '새 제목', expectedAccountId: ACCOUNT });
    expect(issuesOf(updateMarketNewsBodySchema, { expectedAccountId: ACCOUNT })).toEqual([
      'at least one field is required',
    ]);
    expect(
      issuesOf(updateMarketNewsBodySchema, { expectedAccountId: ACCOUNT, title: undefined }),
    ).toEqual(['at least one field is required']);
    expect(issuesOf(updateMarketNewsBodySchema, { title: '새 제목' })).toHaveLength(1);
    expect(
      issuesOf(updateMarketNewsBodySchema, { title: '배당 확대', expectedAccountId: ACCOUNT }),
    ).toEqual(['excluded word']);
  });

  it('answers the public item with its id and the four fields only', () => {
    const item = { id: ID, ...fields };
    expect(marketNewsItemSchema.parse(item)).toEqual(item);
    const names = Object.keys(marketNewsItemSchema.shape).sort();
    expect(names).toEqual(['id', 'publishedAt', 'sourceName', 'sourceUrl', 'title']);
    for (const name of names) {
      expect(findPrivateField(name), name).toEqual([]);
      expect(findExcludedIdentifier(name, 'api'), name).toEqual([]);
    }
  });

  it('answers the admin item with who added it, when, and its last edit', () => {
    const item = {
      id: ID,
      ...fields,
      createdBy: { id: ACCOUNT, nickname: null },
      createdAt: AT,
      editedAt: null,
    };
    expect(adminMarketNewsItemSchema.parse(item)).toEqual(item);
    expect(adminMarketNewsItemSchema.parse({ ...item, editedAt: AT }).editedAt).toBe(AT);
  });

  it('records the values in the admin action payloads, the edit as previous and next', () => {
    expect(MARKET_NEWS_FIELDS).toEqual(Object.keys(marketNewsFieldsSchema.shape));
    expect(marketNewsItemPayloadSchema.parse({ newsId: ID, item: fields })).toEqual({
      newsId: ID,
      item: fields,
    });
    expect(
      marketNewsUpdatePayloadSchema.parse({
        newsId: ID,
        previous: { title: '옛 제목' },
        next: { title: '새 제목' },
      }),
    ).toEqual({ newsId: ID, previous: { title: '옛 제목' }, next: { title: '새 제목' } });
    expect(
      marketNewsItemPayloadSchema.safeParse({ newsId: ID, before: fields, after: fields }).success,
    ).toBe(false);
  });
});

describe('marketNewsWriteRefusal (82-7)', () => {
  const CLOSE = Date.parse(AT);

  it('takes scheduled, open and paused before the close, refuses every other status', () => {
    for (const status of MARKET_STATUSES) {
      const expected = (MARKET_NEWS_EDITABLE_STATUSES as readonly MarketStatus[]).includes(status)
        ? null
        : 'status';
      expect(marketNewsWriteRefusal({ status, closeAt: AT }, CLOSE - 1), status).toBe(expected);
    }
  });

  it('refuses at the close and after it, whatever the status says (the worker may be late)', () => {
    for (const status of MARKET_NEWS_EDITABLE_STATUSES) {
      expect(marketNewsWriteRefusal({ status, closeAt: AT }, CLOSE - 1)).toBeNull();
      expect(marketNewsWriteRefusal({ status, closeAt: AT }, CLOSE)).toBe('closeAt');
      expect(marketNewsWriteRefusal({ status, closeAt: new Date(AT) }, CLOSE + 1)).toBe('closeAt');
      expect(marketNewsWriteRefusal({ status, closeAt: new Date(AT) }, CLOSE - 1)).toBeNull();
    }
    // The status refusal comes first.
    expect(marketNewsWriteRefusal({ status: 'closed', closeAt: AT }, CLOSE + 1)).toBe('status');
  });
});
