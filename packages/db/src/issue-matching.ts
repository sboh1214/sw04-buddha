import { createHash } from 'node:crypto';
import { normaliseLink } from '@buddha/shared';

/** The stored evidence available for grouping, without retaining the collector's full body. */
export type IssueArticle = {
  title: string;
  sourceName: string;
  sourceKind: 'official' | 'wire' | 'admin';
  sourceId: number | null;
  url: string;
  canonicalUrl: string;
  fingerprint: string;
  publishedAt: Date;
  excerpt: string;
};

function fold(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}

function publisherName(value: string) {
  return fold(value).replace(/[^\p{L}\p{N}]+/gu, '');
}

const wires = [
  {
    id: 'yonhap',
    host: 'yna.co.kr',
    names: ['연합뉴스', '연합뉴스통신', 'yonhap news agency', 'yonhap news', 'yonhap'],
  },
  { id: 'reuters', host: 'reuters.com', names: ['로이터통신', '로이터 통신', '로이터', 'reuters'] },
  {
    id: 'ap',
    host: 'apnews.com',
    names: ['ap통신', 'ap 통신', 'the associated press', 'associated press', 'ap'],
  },
  { id: 'afp', host: 'afp.com', names: ['afp통신', 'afp 통신', 'agence france-presse', 'afp'] },
  { id: 'newsis', host: 'newsis.com', names: ['뉴시스', 'newsis'] },
  { id: 'news1', host: 'news1.kr', names: ['뉴스1', 'news1'] },
];

const wireNames = new Map(
  wires.flatMap(({ id, names }) => names.map((name) => [publisherName(name), id] as const)),
);
// The alternatives are fixed agency names. Only a byline, dateline, prefix or explicit
// credit identifies a reprint. A mention in an article, even in its title, does not.
const agency = '(' + wires.flatMap(({ names }) => names).join('|') + ')';
const credits = [
  new RegExp(String.raw`^(?:\[[^\]]{1,12}\] *)?${agency} *(?:[:|–—-]|$)`, 'u'),
  new RegExp(
    String.raw`^(?:\[[^\]]{1,12}\] *)?[\[(](?:(?!사진|영상)[\p{L}·, ]{1,30}= *)?${agency}[\])]`,
    'u',
  ),
  new RegExp(String.raw`^[a-z][a-z\d., -]{0,49} \(${agency}\) *(?:[-–—]|$)`, 'u'),
  new RegExp(String.raw`^${agency} [가-힣]{2,5} (?:특파원|기자)(?: |$)`, 'u'),
  new RegExp(
    String.raw`(?:^|[\s[(])(?:출처|원문|기사 제공|전재|source|credit|by) *[:=] *${agency}(?![\p{L}\d])`,
    'u',
  ),
  new RegExp(
    String.raw`^(?:reporting )?by (?:[\p{L} .'-]{1,50}, )?(?:the )?${agency}(?![\p{L}\d])`,
    'u',
  ),
  new RegExp(
    String.raw`(?:©|저작권자|copyright) *(?:\(c\) *)?(?:\d{4} *)?${agency}(?![\p{L}\d])`,
    'u',
  ),
];

function hostname(url: string) {
  return URL.parse(url)
    ?.hostname.replace(/\.$/, '')
    .replace(/^(?:www|mobile|m)\./, '');
}

export function wireOrigin(article: IssueArticle, body?: string): string | null {
  for (const value of [article.title, body ?? article.excerpt]) {
    const text = fold(value.replaceAll('ⓒ', '©'));
    for (const pattern of credits) {
      const match = pattern.exec(text);
      if (match?.[1]) return wireNames.get(publisherName(match[1])) ?? null;
    }
  }
  const host = hostname(article.url);
  const publisher = publisherName(article.sourceName);
  return (
    wireNames.get(publisher) ??
    wires.find((wire) => host === wire.host || host?.endsWith('.' + wire.host))?.id ??
    (article.sourceKind === 'wire' && publisher ? publisher : null)
  );
}

type Evidence = IssueArticle & { wire: string | null };

// Separate sites in the seed markets and the two public-data services in
// collection-targets.test.ts also publish under their institutions' own domains.
const publisherAliases = new Map([
  ['weather.go.kr', 'kma.go.kr'],
  ['kopis.or.kr', 'gokams.or.kr'],
  ['apis.data.go.kr/1360000', 'kma.go.kr'],
  ['apis.data.go.kr/B552584', 'airkorea.or.kr'],
]);

function publisher(article: IssueArticle) {
  const host = hostname(article.url);
  if (!host) return;
  // On the public-data gateway two agencies can publish on the same host. Distinguish
  // only explicit agency codes, never arbitrary article paths or query parameters.
  if (host === 'apis.data.go.kr') {
    const code = /^\/([a-z\d]\d{6})(?:\/|$)/i.exec(new URL(article.url).pathname)?.[1];
    const agency = code ? host + '/' + code.toUpperCase() : host;
    return publisherAliases.get(agency) ?? agency;
  }
  // Retain the institution above a Korean registry suffix (e.g. bok.or.kr).
  // ECOS and the bank, or KIND and KRX indices, are one source each.
  const institution = /(?:^|\.)([^.]+\.(?:go|or|co|re)\.kr)$/.exec(host)?.[1] ?? host;
  return publisherAliases.get(institution) ?? institution;
}

/**
 * ADR-0215 D8 and D38. An item can bridge two previously separate groups, for example
 * the publisher of one and the fingerprint of another. Count connected components, in
 * any input order, without comparing every pair of articles.
 */
export function independentSources(rows: readonly Evidence[]): number {
  const parents = rows.map((_, index) => index);
  function root(index: number) {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]!]!;
      index = parents[index]!;
    }
    return index;
  }
  const seen = new Map<string, number>();
  let count = rows.length;
  rows.forEach((row, index) => {
    const connect = (kind: string, value: string | undefined) => {
      if (!value) return;
      const key = kind + ':' + value;
      const previous = seen.get(key);
      if (previous === undefined) {
        seen.set(key, index);
        return;
      }
      const from = root(index);
      const to = root(previous);
      if (from !== to) {
        parents[from] = to;
        count--;
      }
    };
    connect('link', normaliseLink(row.canonicalUrl) ?? row.canonicalUrl.trim());
    connect('fingerprint', row.fingerprint.trim());
    connect('publisher', publisher(row));
    const wire = row.wire ?? wireOrigin(row);
    if (wire) {
      const name = publisherName(wire);
      connect('wire', wireNames.get(name) ?? name);
    }
    if (row.sourceKind === 'admin') {
      // Separate manual submissions do not establish independent reporting.
      if (!wire) connect('source', 'admin');
    } else {
      if (row.sourceId !== null) connect('source', String(row.sourceId));
      connect('name', publisherName(row.sourceName));
    }
  });
  return count;
}

export function issueGrade(
  hasMarket: boolean,
  hasCalendar: boolean,
  independent: number,
): 1 | 2 | 3 | 4 {
  if (hasMarket) return 1;
  if (hasCalendar) return 2;
  return independent >= 2 ? 3 : 4;
}

interface CalendarMatch {
  categoryId: number;
  respondFrom: Date;
  endsAt: Date;
  cancelledAt: Date | null;
  keywords: string[];
  sourceIds: number[];
  title: string;
}

const calendarTerms = (event: CalendarMatch) =>
  event.keywords.length ? event.keywords : [event.title];

// The body is discarded after intake. Fingerprint only the terms that
// justified a text match. Recheck publication time and source links live.
export function calendarMatchKey(event: CalendarMatch): string {
  const terms = [...new Set(calendarTerms(event).map(fold))].sort();
  return createHash('sha256')
    .update(JSON.stringify([event.categoryId, terms]))
    .digest('hex');
}

/** Whether the article names the event: one of its keywords, or its title when it has none. */
export function namesCalendarEvent(article: IssueArticle, event: CalendarMatch, body?: string) {
  const title = fold(article.title);
  const text = fold(body ?? article.excerpt);
  return calendarTerms(event).some((value) => {
    const term = fold(value);
    return term.length > 0 && (title.includes(term) || text.includes(term));
  });
}

/**
 * From the response start until the end, an article that names the event belongs to it, whoever
 * published it. A linked source is enough by itself only while the event has no keywords.
 */
export function matchesCalendar(
  article: IssueArticle,
  categoryId: number | null,
  event: CalendarMatch,
  body?: string,
  priorMatchKey?: string | null,
): boolean {
  if (event.cancelledAt !== null || (categoryId !== null && categoryId !== event.categoryId))
    return false;
  if (!(event.respondFrom <= article.publishedAt && article.publishedAt < event.endsAt))
    return false;
  if (
    !event.keywords.length &&
    article.sourceId !== null &&
    event.sourceIds.includes(article.sourceId)
  )
    return true;
  if (priorMatchKey && priorMatchKey === calendarMatchKey(event)) return true;
  return namesCalendarEvent(article, event, body);
}

// Strip editorial labels only. Bracketed subjects, dates, amounts and signs carry meaning.
function headline(value: string) {
  return fold(value)
    .replace(/[[(](?:속보|단독|종합(?:\d+보)?|상보|\d+보|후속)[\])]/gu, ' ')
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, '')
    .replaceAll('−', '-');
}

/**
 * A conservative local fallback. A follow-up can extend a complete headline, but shared
 * boilerplate alone cannot outweigh a changed subject, direction, date or amount.
 */
export function relatedHeadlines(a: string, b: string): boolean {
  const left = headline(a);
  const right = headline(b);
  const numbers = (text: string) =>
    text.match(/[↑↓↗↘▲▼△▽<>≤≥]|[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:%p?)?/gu)?.join(' ');
  if (numbers(left) !== numbers(right)) return false;
  const tokens = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
  const first = tokens(left);
  const second = tokens(right);
  if (!first.length || !second.length) return false;
  if (first.join('') === second.join('')) return true;
  const [shorter, longer] = first.length <= second.length ? [first, second] : [second, first];
  if (shorter.length < 2 || shorter.join('').length < 5) return false;
  return shorter.every((word, i) => {
    const other = longer[i]!;
    if (word === other) return true;
    const [stem, inflected] = word.length < other.length ? [word, other] : [other, word];
    return (
      /^[가-힣]{2,}$/.test(stem) &&
      inflected.startsWith(stem) &&
      /^(?:은|는|이|가|을|를|의|에서)$/.test(inflected.slice(stem.length))
    );
  });
}
