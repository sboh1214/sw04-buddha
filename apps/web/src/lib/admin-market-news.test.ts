import { MARKET_STATUSES, type MarketStatus, findExcludedText } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import {
  EMPTY_MARKET_NEWS_FORM,
  MARKET_NEWS_UNAVAILABLE_TEXT,
  type MarketNewsFormValues,
  excludedWordsMessage,
  marketNewsDraftErrors,
  marketNewsEditErrors,
  marketNewsFormValues,
  marketNewsRefusal,
  marketNewsWindowText,
  newsHint,
  newsUnavailable,
  toCreateMarketNewsBody,
  toUpdateMarketNewsBody,
} from './admin-market-news';
import { type AdminMarketNewsItem, ApiError } from './api';

/**
 * 관련 소식 (#82, ADR-0184), the admin panel's decisions: when it takes a write (82-7), its hint,
 * what its form sends (KST in, UTC out; an edit's changed fields only, I-6), what it says before
 * sending (the API's own field schemas, 82-5 and 82-10) and what each refusal says (I-10, I-25).
 */

const CLOSE_AT = '2026-12-01T03:00:00.000Z';
const CLOSE_MS = Date.parse(CLOSE_AT);
/** 2026-11-30 12:00 KST, as a `datetime-local` holds it, and its instant. */
const LOCAL = '2026-11-30T12:00';
const LOCAL_ISO = '2026-11-30T03:00:00.000Z';
const AFTER_LOCAL = Date.parse(LOCAL_ISO) + 60_000;

const apiError = (status: number, code: string, details?: unknown) =>
  new ApiError(status, {
    code,
    message: 'x',
    ...(details === undefined ? {} : { details }),
  } as never);

const values = (fields: Partial<MarketNewsFormValues> = {}): MarketNewsFormValues => ({
  title: '가상 경제신문의 소식',
  sourceName: '예시 통신',
  sourceUrl: 'https://example.com/news/1',
  publishedLocal: LOCAL,
  ...fields,
});

const item: AdminMarketNewsItem = {
  id: 'a1b2c3d4-0000-4000-8000-000000000001',
  title: '가상 경제신문의 소식',
  sourceName: '예시 통신',
  sourceUrl: 'https://example.com/news/1',
  // Stored with seconds (an API write, say): the form shows the minute.
  publishedAt: '2026-11-30T03:00:37.000Z',
  createdBy: { id: 'admin-1', nickname: '운영자' },
  createdAt: '2026-11-30T04:00:00.000Z',
  editedAt: null,
};

describe('newsUnavailable (82-7)', () => {
  it('takes a write on 개장 예정·거래 중·거래 일시 중단 before the close, as read', () => {
    for (const status of ['scheduled', 'open', 'paused'] as const) {
      expect(newsUnavailable({ status, closeAt: CLOSE_AT }, CLOSE_MS - 1), status).toBeNull();
      // The close is a time as well as a status: at it, and after it, nothing is written.
      expect(newsUnavailable({ status, closeAt: CLOSE_AT }, CLOSE_MS), status).toBe('ended');
      expect(newsUnavailable({ status, closeAt: CLOSE_AT }, CLOSE_MS + 1), status).toBe('ended');
    }
  });

  it('says a draft or a market in review is not public yet, and every later status ended', () => {
    const expected: Record<MarketStatus, 'not_public' | 'ended' | null> = {
      draft: 'not_public',
      review: 'not_public',
      scheduled: null,
      open: null,
      paused: null,
      closed: 'ended',
      provisional: 'ended',
      resolved: 'ended',
      settling: 'ended',
      settled: 'ended',
      cancelled: 'ended',
    };
    for (const status of MARKET_STATUSES) {
      expect(newsUnavailable({ status, closeAt: CLOSE_AT }, CLOSE_MS - 1), status).toBe(
        expected[status],
      );
    }
    expect(MARKET_NEWS_UNAVAILABLE_TEXT).toEqual({
      not_public: copy.adminMarketNewsNotPublic,
      ended: copy.adminMarketNewsEnded,
    });
  });
});

describe('marketNewsWindowText (a status or close refusal, after the market is read again)', () => {
  it('says what the fresh read says: not public for a market sent back, ended otherwise', () => {
    const at = CLOSE_MS - 1;
    // Sent back to draft (#78) — and maybe on to review — while the panel was open.
    for (const status of ['draft', 'review'] as const) {
      expect(marketNewsWindowText({ status, closeAt: CLOSE_AT }, at), status).toBe(
        copy.adminMarketNewsNotPublic,
      );
    }
    for (const status of ['closed', 'cancelled', 'provisional'] as const) {
      expect(marketNewsWindowText({ status, closeAt: CLOSE_AT }, at), status).toBe(
        copy.adminMarketNewsEnded,
      );
    }
    // Open past its close, the worker not there yet.
    expect(marketNewsWindowText({ status: 'open', closeAt: CLOSE_AT }, CLOSE_MS)).toBe(
      copy.adminMarketNewsEnded,
    );
  });

  it('says the window ended with no fresh read, or one that still takes a write by this clock', () => {
    expect(marketNewsWindowText(undefined, CLOSE_MS - 1)).toBe(copy.adminMarketNewsEnded);
    // The server's clock refused it a moment before this one reaches the close (I-18).
    expect(marketNewsWindowText({ status: 'open', closeAt: CLOSE_AT }, CLOSE_MS - 1)).toBe(
      copy.adminMarketNewsEnded,
    );
  });
});

describe('newsHint', () => {
  it('names the statuses a write is taken in by their badge labels, from the API’s list', () => {
    expect(newsHint()).toBe(
      '시장 상세의 관련 소식에 게시 시각 최신순으로 보입니다. ' +
        '개장 예정·거래 중·거래 일시 중단인 시장에 거래 마감 전까지 넣고 고치고 삭제할 수 있습니다. ' +
        '마감 뒤에는 넣거나 고치거나 삭제할 수 없고, 넣은 소식은 그대로 보입니다.',
    );
  });
});

describe('what the form sends', () => {
  it('adds with the texts trimmed and the KST minute as its UTC instant', () => {
    expect(
      toCreateMarketNewsBody(
        values({ title: '  소식 제목 ', sourceName: ' 예시 통신 ', sourceUrl: ' https://a.b/c ' }),
      ),
    ).toEqual({
      title: '소식 제목',
      sourceName: '예시 통신',
      sourceUrl: 'https://a.b/c',
      publishedAt: LOCAL_ISO,
    });
  });

  it('opens an item’s edit with its values, the time in KST to the minute', () => {
    expect(marketNewsFormValues(item)).toEqual({
      title: item.title,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      publishedLocal: LOCAL,
    });
  });

  it('edits only what changed (I-6): an untouched time stored with seconds is not sent', () => {
    const opened = marketNewsFormValues(item);
    expect(toUpdateMarketNewsBody(opened, item)).toEqual({});
    // Only the title edited: no publishedAt, which would move the item from :37 to :00.
    expect(toUpdateMarketNewsBody({ ...opened, title: ' 새 제목 ' }, item)).toEqual({
      title: '새 제목',
    });
    expect(
      toUpdateMarketNewsBody(
        { ...opened, sourceName: '다른 통신', sourceUrl: 'https://example.com/news/2' },
        item,
      ),
    ).toEqual({ sourceName: '다른 통신', sourceUrl: 'https://example.com/news/2' });
    expect(toUpdateMarketNewsBody({ ...opened, publishedLocal: '2026-11-30T11:30' }, item)).toEqual(
      { publishedAt: '2026-11-30T02:30:00.000Z' },
    );
    // Padding and the same text again are no change.
    expect(toUpdateMarketNewsBody({ ...opened, title: ` ${item.title}  ` }, item)).toEqual({});
  });
});

describe('marketNewsEditErrors (I-6: an edit checks what it sends)', () => {
  // Stored before a D21/D22 word or allowance change that now refuses its title.
  const old: AdminMarketNewsItem = { ...item, title: '고배당 소식' };
  const opened = marketNewsFormValues(old);

  it('lets an edit of another field go with a stored title today’s rule refuses', () => {
    expect(marketNewsDraftErrors(opened, AFTER_LOCAL).title).toBe(excludedWordsMessage(['배당']));
    const moved = { ...opened, sourceUrl: 'https://example.com/news/2' };
    expect(marketNewsEditErrors(moved, old, AFTER_LOCAL)).toEqual({});
    expect(toUpdateMarketNewsBody(moved, old)).toEqual({ sourceUrl: 'https://example.com/news/2' });
    expect(marketNewsEditErrors(opened, old, AFTER_LOCAL)).toEqual({});
  });

  it('holds a field it sends to the rule', () => {
    expect(marketNewsEditErrors({ ...opened, title: '당첨 소식' }, old, AFTER_LOCAL)).toEqual({
      title: excludedWordsMessage(['당첨']),
    });
    expect(marketNewsEditErrors({ ...opened, sourceUrl: 'ftp://x' }, old, AFTER_LOCAL)).toEqual({
      sourceUrl: copy.errMarketNewsSourceUrl,
    });
    expect(marketNewsEditErrors({ ...opened, title: '' }, old, AFTER_LOCAL)).toEqual({
      title: copy.errMarketNewsTitle,
    });
    expect(marketNewsEditErrors({ ...opened, publishedLocal: '' }, old, AFTER_LOCAL)).toEqual({
      publishedAt: copy.errMarketNewsPublishedAtRequired,
    });
  });

  it('says an untouched time nothing when this clock is behind, a changed one after now', () => {
    const behind = Date.parse(LOCAL_ISO) - 1;
    expect(marketNewsDraftErrors(marketNewsFormValues(item), behind).publishedAt).toBe(
      copy.errMarketNewsPublishedAtAfter,
    );
    expect(marketNewsEditErrors(marketNewsFormValues(item), item, behind)).toEqual({});
    const changed = { ...marketNewsFormValues(item), publishedLocal: '2026-11-30T12:01' };
    expect(marketNewsEditErrors(changed, item, behind)).toEqual({
      publishedAt: copy.errMarketNewsPublishedAtAfter,
    });
  });
});

describe('marketNewsDraftErrors (82-5, 82-10)', () => {
  it('says nothing of a whole draft at or before now', () => {
    expect(marketNewsDraftErrors(values(), Date.parse(LOCAL_ISO))).toEqual({});
    expect(marketNewsDraftErrors(values(), AFTER_LOCAL)).toEqual({});
  });

  it('asks for every field of an empty form', () => {
    expect(marketNewsDraftErrors(EMPTY_MARKET_NEWS_FORM, AFTER_LOCAL)).toEqual({
      title: copy.errMarketNewsTitle,
      sourceName: copy.errMarketNewsSourceName,
      sourceUrl: copy.errMarketNewsSourceUrl,
      publishedAt: copy.errMarketNewsPublishedAtRequired,
    });
  });

  it('holds the texts to the API’s rules: visible, one line, within their bounds', () => {
    for (const title of ['   ', '\u200b', '한\n줄', 'a'.repeat(101), '\u202e순서']) {
      expect(marketNewsDraftErrors(values({ title }), AFTER_LOCAL).title, title).toBe(
        copy.errMarketNewsTitle,
      );
    }
    expect(marketNewsDraftErrors(values({ title: 'a'.repeat(100) }), AFTER_LOCAL)).toEqual({});
    // 100 code points with two emoji are 102 UTF-16 units: the count is the rule (I-8).
    const emoji = '가'.repeat(98) + '😀😀';
    expect(emoji).toHaveLength(102);
    expect(marketNewsDraftErrors(values({ title: emoji }), AFTER_LOCAL)).toEqual({});
    expect(marketNewsDraftErrors(values({ title: `가${emoji}` }), AFTER_LOCAL).title).toBe(
      copy.errMarketNewsTitle,
    );
    for (const sourceName of ['\u3164', '\u2800']) {
      expect(marketNewsDraftErrors(values({ sourceName }), AFTER_LOCAL).sourceName).toBe(
        copy.errMarketNewsSourceName,
      );
    }
    for (const sourceUrl of ['ftp://example.com', 'javascript:alert(1)', 'example.com']) {
      expect(marketNewsDraftErrors(values({ sourceUrl }), AFTER_LOCAL).sourceUrl, sourceUrl).toBe(
        copy.errMarketNewsSourceUrl,
      );
    }
  });

  it('names the D21/D22 words of a title, with the genre sentence when 예측 is one (I-25)', () => {
    expect(marketNewsDraftErrors(values({ title: '고배당 소식' }), AFTER_LOCAL).title).toBe(
      '제목에 쓸 수 없는 낱말이 있습니다: 배당. 이 낱말 없이 고쳐 적어 주세요.',
    );
    expect(marketNewsDraftErrors(values({ title: '기상 예측과 당첨' }), AFTER_LOCAL).title).toBe(
      "제목에 쓸 수 없는 낱말이 있습니다: 예측·당첨. 이 낱말 없이 고쳐 적어 주세요. 장르 이름 '예측시장'은 그대로 쓸 수 있습니다.",
    );
    // A word split by an invisible character is still the word.
    expect(marketNewsDraftErrors(values({ title: '배\u200b당 소식' }), AFTER_LOCAL).title).toBe(
      excludedWordsMessage(['배당']),
    );
    // The genre name passes either way, and the source name is not scanned (I-9).
    for (const title of ['예측시장 소식', '예측 시장 소식']) {
      expect(marketNewsDraftErrors(values({ title }), AFTER_LOCAL), title).toEqual({});
    }
    expect(marketNewsDraftErrors(values({ sourceName: '배당 예측 통신' }), AFTER_LOCAL)).toEqual(
      {},
    );
  });

  it('says a time not yet come, and one that cannot be read', () => {
    expect(marketNewsDraftErrors(values(), Date.parse(LOCAL_ISO) - 1).publishedAt).toBe(
      copy.errMarketNewsPublishedAtAfter,
    );
    expect(
      marketNewsDraftErrors(values({ publishedLocal: 'not a time' }), AFTER_LOCAL).publishedAt,
    ).toBe(copy.errMarketNewsPublishedAtTime);
  });
});

describe('marketNewsRefusal (I-10)', () => {
  const sent = values({ title: '배당과 예측의 소식' });

  it('names the title’s words the server refused, worked out from what was sent (I-25)', () => {
    const refusal = marketNewsRefusal(
      apiError(400, 'VALIDATION_ERROR', [{ path: ['title'], message: 'excluded word' }]),
      sent,
    );
    expect(refusal).toEqual({
      // In `marketNewsExcludedWords`' order (the shared check's), each once.
      message: excludedWordsMessage(['예측', '배당']),
      field: 'title',
      reread: null,
    });
    expect(refusal.message).toContain(copy.errMarketNewsTitleGenreTail.trim());
  });

  it('puts a field’s refusal under the field', () => {
    const under = (path: string, message: string) =>
      marketNewsRefusal(apiError(400, 'VALIDATION_ERROR', [{ path: [path], message }]), sent);
    expect(under('publishedAt', 'after now')).toEqual({
      message: copy.errMarketNewsPublishedAtAfter,
      field: 'publishedAt',
      reread: null,
    });
    expect(under('title', 'at most 100 characters').message).toBe(copy.errMarketNewsTitle);
    expect(under('sourceName', 'required')).toEqual({
      message: copy.errMarketNewsSourceName,
      field: 'sourceName',
      reread: null,
    });
    expect(under('sourceUrl', 'Invalid URL')).toEqual({
      message: copy.errMarketNewsSourceUrl,
      field: 'sourceUrl',
      reread: null,
    });
  });

  it('reads the market again on the status or the close, the window ended until it says why', () => {
    for (const [path, message] of [
      ['status', 'not editable'],
      ['closeAt', 'closed'],
    ] as const) {
      // The panel toasts `marketNewsWindowText` of the fresh read; this message is its fallback.
      expect(
        marketNewsRefusal(apiError(400, 'VALIDATION_ERROR', [{ path: [path], message }]), sent),
      ).toEqual({ message: copy.adminMarketNewsEnded, field: null, reread: 'window' });
    }
  });

  it('says an item already deleted and reads the list again; an unknown market likewise', () => {
    expect(
      marketNewsRefusal(
        apiError(404, 'NOT_FOUND', [{ path: ['newsId'], message: 'not found' }]),
        null,
      ),
    ).toEqual({ message: copy.errMarketNewsGone, field: null, reread: 'list' });
    expect(copy.errMarketNewsGone).toBe('이미 삭제된 소식입니다. 목록을 다시 읽었습니다.');
    expect(marketNewsRefusal(apiError(404, 'NOT_FOUND'), null)).toEqual({
      message: copy.adminMarketNotFound,
      field: null,
      reread: 'market',
    });
  });

  it('says another admin’s cookie as the session’s change, and anything else as unknown', () => {
    expect(
      marketNewsRefusal(
        apiError(403, 'FORBIDDEN', [{ path: ['expectedAccountId'], message: 'x' }]),
        sent,
      ),
    ).toEqual({ message: copy.sessionChanged, field: null, reread: null });
    expect(marketNewsRefusal(apiError(500, 'INTERNAL'), sent).message).toBe(copy.errUnknown);
    expect(marketNewsRefusal(new Error('offline'), sent).message).toBe(copy.errUnknown);
  });
});

describe('the panel’s words', () => {
  it('hold no gambling word of their own: the refused words are the operator’s input', () => {
    const own = Object.entries(copy).filter(
      ([key]) => key.startsWith('adminMarketNews') || key.startsWith('errMarketNews'),
    );
    expect(own.length).toBeGreaterThan(20);
    for (const [key, text] of own) {
      expect(findExcludedText(text, { features: ['gambling'] }), key).toEqual([]);
    }
  });
});
