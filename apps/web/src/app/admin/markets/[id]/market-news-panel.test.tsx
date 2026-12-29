import { readFileSync } from 'node:fs';
import { findExcludedText } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { adminMarketNewsKey } from '@/hooks/use-admin-markets';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import {
  EMPTY_MARKET_NEWS_FORM,
  marketNewsDraftErrors,
  marketNewsEditErrors,
  marketNewsFormValues,
} from '@/lib/admin-market-news';
import { type AdminMarket, type AdminMarketNewsItem, type Me } from '@/lib/api';
import { formatKst, kstLocalToIso } from '@/lib/datetime';
import { publishedAtWait } from '@/lib/market-pause';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { MarketNewsPanel, NewsForm, NewsLine } from './market-news-panel';

/**
 * 관련 소식 on the admin market detail (#82, ADR-0184; owner answers 82-5, 82-6, 82-7, 82-10) as
 * its first paint draws it: the hint, the form with its bounds (no `max` on the time), the line in
 * the form's place when the market takes no write, each item with who added it and when, and no
 * gambling word of the panel's own. The decisions behind it are lib/admin-market-news.test.ts's;
 * the operator-on-screen wiring is pinned in lib/admin-writes.test.ts; e2e market-news.spec.ts
 * drives it.
 */

const OPERATOR = 'operator';
const me = { id: OPERATOR } as Me;
const READ_AT = Date.parse('2026-11-30T03:00:00.000Z');

/** An OPEN market closing after `READ_AT`. */
const open: AdminMarket = {
  representativeTheme: null,
  series: null,
  id: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  slug: 'first-snow',
  title: '첫눈이 올까?',
  description: '배경',
  backgroundLinks: [],
  yesExplanation: '',
  noExplanation: '',
  judgementAsOf: '',
  disputeWindowMinutes: null,
  yesCondition: '관측되면 YES',
  noCondition: '11월 안에 관측되지 않으면 NO',
  eventDeadline: '2026-12-02T14:59:00.000Z',
  primarySource: { name: '기상청', url: 'https://www.weather.go.kr' },
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: 14,
  delayHandling: '장기 지연 기한까지 발표가 없으면 무효로 판정합니다.',
  scheduledOpenAt: '2026-11-01T00:00:00.000Z',
  closeAt: '2026-12-01T15:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2026-12-03T01:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
  category: { slug: 'weather', nameKo: '날씨' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  lastPrice24hAgo: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  openAt: '2026-11-01T00:00:00.000Z',
  resolvedResult: null,
  resolvedAt: null,
  settledAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  createdBy: 'creator',
  openInterest: { yes: 0, no: 0 },
  settlementSteps: [],
  statusEventId: '2',
  events: [],
  tags: ['날씨'],
  missingOpenItems: [],
  leadCloseGapMinutes: 60,
  priceProtectionTicks: 5,
  liquidity: { current: null, openedVersion: null, history: [] },
  assignedAdmin: null,
  openReadiness: { hold: null, knownResultHold: null, warnings: [] },
  review: {
    pending: null,
    contentVersion: { version: 1, changedItems: [], by: null, at: '2026-10-01T00:00:00.000Z' },
    createdBy: { id: 'creator', nickname: '만든이' },
    editors: [],
    sameCondition: [],
    log: [],
    validation: null,
  },
  ruleVersion: 1,
  judgingRecord: {
    versions: [],
    pauses: [],
    delays: [],
    disputes: { total: 0, byVersion: [], decisions: [] },
    cancellation: null,
    payoutDelayed: false,
    correction: null,
  },
  ruleVersions: [],
  supplement: { pending: null, log: [] },
  pause: { history: [] },
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  disputes: { holding: 0, items: [] },
  judgementDelay: null,
  judgementDelays: [],
  judgement: { current: null, history: [], pending: null, log: [], disputeWindowUndecided: false },
  judgementIncident: {
    registrable: false,
    confirmable: false,
    pending: null,
    confirmed: null,
    log: [],
    compensation: null,
  },
};

const added: AdminMarketNewsItem = {
  id: 'a1b2c3d4-0000-4000-8000-000000000001',
  title: '가상 경제신문의 소식',
  sourceName: '예시 통신',
  sourceUrl: 'https://example.com/news/1',
  publishedAt: '2026-11-29T03:00:00.000Z',
  createdBy: { id: 'admin-1', nickname: '운영자' },
  createdAt: '2026-11-29T04:00:00.000Z',
  editedAt: null,
};

/** The panel as drawn for `market`, its list `rows`, the admin on screen known unless `signedIn` is false. */
const panel = (
  market: AdminMarket,
  rows: AdminMarketNewsItem[] = [added],
  { signedIn = true }: { signedIn?: boolean } = {},
) =>
  renderWithQueries(<MarketNewsPanel market={market} readAt={READ_AT} />, [
    [adminMarketNewsKey(market.id), rows],
    ...(signedIn ? [[ME_QUERY_KEY, me] as const] : []),
  ]);

/** Whether the element under `testId` is drawn off (`disabled`). */
const isOff = (html: string, testId: string) =>
  byTestId(html, testId)?.attributes.disabled !== undefined;

describe('MarketNewsPanel (#82, ADR-0184)', () => {
  it('says where the items show and when they are written, and that they change nothing', () => {
    const html = panel(open);
    expect(byTestId(html, 'admin-market-news')?.text.startsWith(copy.adminMarketNews)).toBe(true);
    expect(byTestId(html, 'admin-market-news-hint')?.text).toContain(copy.adminMarketNewsHint);
    expect(byTestId(html, 'admin-market-news-no-effect')?.text).toBe(
      copy.adminMarketNewsHintNoEffect,
    );
  });

  it('draws the add form with the API’s bounds, a KST time with no max, and no native checks', () => {
    const html = panel(open);
    const form = byTagName(html, 'form');
    expect(form).toHaveLength(1);
    expect(form[0]?.attributes.noValidate).toBeDefined();
    // The title's native bound is the wire bound in UTF-16 units, twice the 100 code points the
    // count under the field holds it to, so an emoji title is never cut short (I-8).
    expect(byTestId(html, 'admin-market-news-new-title')?.attributes.maxLength).toBe('200');
    expect(byTestId(html, 'admin-market-news-new-source-name')?.attributes.maxLength).toBe('500');
    const url = byTestId(html, 'admin-market-news-new-source-url');
    expect(url?.attributes.maxLength).toBe('500');
    expect(url?.attributes.type).toBe('url');
    expect(url?.attributes.placeholder).toBe('https://');
    const time = byTestId(html, 'admin-market-news-new-published-at');
    expect(time?.attributes.type).toBe('datetime-local');
    expect(time?.attributes.max).toBeUndefined();
    expect(html).toContain(copy.adminMarketNewsPublishedAt);
    expect(byTestId(html, 'admin-market-news-new-submit')?.text).toBe(copy.adminMarketNewsCreate);
    expect(byTestId(html, 'admin-market-news-unavailable')).toBeUndefined();
    // On for the admin on screen: the fieldset is not off, nor 고치기 and 삭제.
    expect(byTagName(html, 'fieldset')[0]?.attributes.disabled).toBeUndefined();
    expect(isOff(html, `admin-market-news-edit-${added.id}`)).toBe(false);
    expect(isOff(html, `admin-market-news-delete-${added.id}`)).toBe(false);
  });

  it('holds everything off until `GET /me` says which admin is on screen', () => {
    const html = panel(open, [added], { signedIn: false });
    expect(byTagName(html, 'fieldset')[0]?.attributes.disabled).toBeDefined();
    expect(isOff(html, 'admin-market-news-new-submit')).toBe(true);
    expect(isOff(html, `admin-market-news-edit-${added.id}`)).toBe(true);
    expect(isOff(html, `admin-market-news-delete-${added.id}`)).toBe(true);
  });

  it('draws a line in the form’s place when the market takes no write, 고치기·삭제 off (82-7)', () => {
    const cases: [AdminMarket, string][] = [
      [{ ...open, status: 'draft' }, copy.adminMarketNewsNotPublic],
      [{ ...open, status: 'review' }, copy.adminMarketNewsNotPublic],
      [{ ...open, status: 'closed' }, copy.adminMarketNewsEnded],
      [{ ...open, status: 'cancelled' }, copy.adminMarketNewsEnded],
      // Open, but its close came by the read: the worker has not closed it yet.
      [{ ...open, closeAt: new Date(READ_AT).toISOString() }, copy.adminMarketNewsEnded],
    ];
    for (const [market, line] of cases) {
      const html = panel(market);
      const label = `${market.status} ${market.closeAt}`;
      expect(byTestId(html, 'admin-market-news-unavailable')?.text, label).toBe(line);
      expect(byTagName(html, 'form'), label).toEqual([]);
      // The items stay listed (82-7: shown, never changed).
      expect(byTestId(html, `admin-market-news-${added.id}`), label).toBeDefined();
      expect(isOff(html, `admin-market-news-edit-${added.id}`), label).toBe(true);
      expect(isOff(html, `admin-market-news-delete-${added.id}`), label).toBe(true);
    }
    for (const status of ['scheduled', 'paused'] as const) {
      expect(byTestId(panel({ ...open, status }), 'admin-market-news-unavailable')).toBeUndefined();
    }
  });

  it('says so when nothing was added', () => {
    expect(byTestId(panel(open, []), 'admin-market-news-empty')?.text).toBe(
      copy.adminMarketNewsEmpty,
    );
  });

  it('holds no gambling word of its own (GUARDS.md: the admin screens’ rule)', () => {
    for (const html of [panel(open), panel({ ...open, status: 'closed' }, [])]) {
      expect(findExcludedText(html.replace(/<[^>]+>/g, ' '), { features: ['gambling'] })).toEqual(
        [],
      );
    }
  });
});

describe('NewsLine', () => {
  it('links the title in a new tab, and says 게시, 등록 and the nickname in KST', () => {
    const html = renderWithQueries(<NewsLine item={added} />);
    const title = byTestId(html, `admin-market-news-title-${added.id}`);
    expect(title?.text).toBe(added.title);
    expect(title?.attributes.href).toBe(added.sourceUrl);
    expect(title?.attributes.target).toBe('_blank');
    expect(title?.attributes.rel).toBe('noopener noreferrer');
    expect(byTestId(html, `admin-market-news-source-${added.id}`)?.text).toBe(added.sourceName);
    expect(byTestId(html, `admin-market-news-published-${added.id}`)?.text).toBe(
      `${copy.adminMarketNewsPublishedLabel} ${formatKst(added.publishedAt)}`,
    );
    expect(byTestId(html, `admin-market-news-created-${added.id}`)?.text).toBe(
      `${copy.adminMarketNewsCreatedBy} 운영자 · ${formatKst(added.createdAt)}`,
    );
    expect(byTestId(html, `admin-market-news-edited-${added.id}`)).toBeUndefined();
  });

  it('says 고침 once edited, and 탈퇴한 사용자 for a closed account (I-13)', () => {
    const edited: AdminMarketNewsItem = {
      ...added,
      createdBy: { id: 'admin-1', nickname: null },
      editedAt: '2026-11-29T05:00:00.000Z',
    };
    const html = renderWithQueries(<NewsLine item={edited} />);
    expect(byTestId(html, `admin-market-news-created-by-${added.id}`)?.text).toBe(
      copy.postAuthorFormer,
    );
    expect(byTestId(html, `admin-market-news-edited-${added.id}`)?.text).toBe(
      `${copy.adminMarketNewsEditedAt} ${formatKst('2026-11-29T05:00:00.000Z')}`,
    );
  });

  it('draws an address that is not http(s) as plain text', () => {
    const html = renderWithQueries(<NewsLine item={{ ...added, sourceUrl: 'ftp://x.y' }} />);
    expect(byTestId(html, `admin-market-news-title-${added.id}`)?.attributes.href).toBeUndefined();
    expect(byTagName(html, 'a')).toEqual([]);
  });
});

describe('NewsForm', () => {
  const form = (initial = EMPTY_MARKET_NEWS_FORM) =>
    renderWithQueries(
      <NewsForm
        testId="edit"
        submitLabel={copy.save}
        initial={initial}
        onSubmit={() => Promise.resolve()}
        onCancel={() => undefined}
      />,
    );

  it('opens an item’s edit with its values, the time in KST to the minute', () => {
    const html = form(marketNewsFormValues({ ...added, publishedAt: '2026-11-29T03:00:37.000Z' }));
    expect(byTestId(html, 'edit-title')?.attributes.value).toBe(added.title);
    expect(byTestId(html, 'edit-source-name')?.attributes.value).toBe(added.sourceName);
    expect(byTestId(html, 'edit-source-url')?.attributes.value).toBe(added.sourceUrl);
    expect(byTestId(html, 'edit-published-at')?.attributes.value).toBe('2026-11-29T12:00');
    expect(byTestId(html, 'edit-submit')?.text).toBe(copy.save);
    expect(byTestId(html, 'edit-cancel')?.text).toBe(copy.cancel);
  });

  it('says nothing under an untouched empty form before a send is tried', () => {
    const html = form();
    for (const field of ['title', 'source-name', 'source-url', 'published-at']) {
      expect(byTestId(html, `edit-${field}-error`), field).toBeUndefined();
    }
  });

  it('says a typed title’s words and a time not yet come under their fields', () => {
    const later = new Date(Date.now() + 2 * 60 * 60 * 1_000);
    const local = new Date(later.getTime() + 9 * 60 * 60 * 1_000).toISOString().slice(0, 16);
    const html = form({
      title: '고배당 소식',
      sourceName: '예시 통신',
      sourceUrl: 'https://example.com/news/1',
      publishedLocal: local,
    });
    expect(byTestId(html, 'edit-title-error')?.text).toBe(
      '제목에 쓸 수 없는 낱말이 있습니다: 배당. 이 낱말 없이 고쳐 적어 주세요.',
    );
    expect(byTestId(html, 'edit-published-at-error')?.text).toBe(
      copy.errMarketNewsPublishedAtAfter,
    );
  });

  it('lifts the after-now sentence once the minute typed has come: the redraw it waits for', () => {
    // The form reads the clock as it draws and, while 'after now' is said, draws again after
    // `publishedAtWait` (the pause's publication instant's timer, I-18). At that instant the
    // sentence is gone.
    const local = '2026-11-30T12:05';
    const typedAt = Date.parse(kstLocalToIso(local) ?? '');
    const now = typedAt - 90_000;
    const draft = {
      ...EMPTY_MARKET_NEWS_FORM,
      title: 't',
      sourceName: 's',
      sourceUrl: 'https://a.b',
    };
    expect(marketNewsDraftErrors({ ...draft, publishedLocal: local }, now).publishedAt).toBe(
      copy.errMarketNewsPublishedAtAfter,
    );
    const wait = publishedAtWait(local, now);
    expect(wait).toBe(91_000);
    expect(marketNewsDraftErrors({ ...draft, publishedLocal: local }, now + (wait ?? 0))).toEqual(
      {},
    );
    const source = readFileSync(new URL('./market-news-panel.tsx', import.meta.url), 'utf8');
    expect(source).toContain(
      'const wait = publishedAtWait(values.publishedLocal, Date.now()) ?? 0;\n    const timer = setTimeout(() => setDrawn((count) => count + 1), wait);',
    );
  });

  it('checks an edit’s changed fields only: a stored title today’s rule refuses says nothing (I-6)', () => {
    const old: AdminMarketNewsItem = { ...added, title: '고배당 소식' };
    const html = renderWithQueries(
      <NewsForm
        testId="edit"
        submitLabel={copy.save}
        initial={marketNewsFormValues(old)}
        draftErrors={(values) => marketNewsEditErrors(values, old)}
        onSubmit={() => Promise.resolve()}
        onCancel={() => undefined}
      />,
    );
    expect(byTestId(html, 'edit-title')?.attributes.value).toBe('고배당 소식');
    expect(byTestId(html, 'edit-title-error')).toBeUndefined();
    // The panel's edit form passes the edit's check, and the send is held back by the same one
    // (the static renderer cannot click: the gate's behaviour is lib/admin-market-news.test.ts').
    const source = readFileSync(new URL('./market-news-panel.tsx', import.meta.url), 'utf8');
    expect(source).toContain('draftErrors={(values) => marketNewsEditErrors(values, item)}');
    expect(source).toContain('const errors = draftErrors(values);');
    expect(source).toContain('if (Object.keys(draftErrors(values)).length > 0) return;');
    expect(source).toContain('draftErrors = marketNewsDraftErrors,');
  });

  it('toasts a status or close refusal from the market read again (I-18)', () => {
    const source = readFileSync(new URL('./market-news-panel.tsx', import.meta.url), 'utf8');
    expect(source).toContain(
      "if (refusal.reread === 'window') {\n      // The status or the close refused it",
    );
    expect(source).toContain(
      "toaster.create({ type: 'error', title: marketNewsWindowText(fresh, Date.now()) });",
    );
  });

  it('asks before a delete, saying it cannot be undone and leaves the detail at once', () => {
    const source = readFileSync(new URL('./market-news-panel.tsx', import.meta.url), 'utf8');
    expect(source).toContain('title={copy.adminMarketNewsDeleteTitle}');
    expect(source).toContain('<Text>{copy.adminMarketNewsDeleteBody}</Text>');
    expect(copy.adminMarketNewsDeleteBody).toBe(
      '삭제한 소식은 되살릴 수 없고, 시장 상세의 관련 소식에서 바로 없어집니다. 계속할까요?',
    );
  });
});
