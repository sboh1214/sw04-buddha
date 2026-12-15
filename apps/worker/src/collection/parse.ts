import { POST_LINK_MAX_LENGTH } from '@buddha/shared';
import {
  defaultTreeAdapter,
  ErrorCodes,
  type ParserError,
  parse,
  parseFragment,
  type DefaultTreeAdapterTypes as Html,
  type TreeAdapter,
} from 'parse5';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import * as z from 'zod';

type Document = { url: string; contentType: string; text: string };
export type Article = { url: string; title: string; body: string; publishedAt: Date };

const MAX_ENTRIES = 100;
const MAX_DEPTH = 64;
const MAX_NODES = 20_000;

function invalid(): never {
  throw new Error('invalid_content');
}

// One budget for the whole response, including HTML embedded in individual entries.
type Count = (depth?: number) => void;

function read<T>(document: Document, extract: (mime: string, count: Count) => T): T {
  try {
    const { text, contentType } = document;
    if (Buffer.byteLength(text) > 1024 * 1024 || text.includes('\0') || !text.isWellFormed())
      invalid();
    let nodes = 0;
    return extract(contentType.split(';', 1)[0]!.trim().toLowerCase(), (depth = 0) => {
      if (++nodes > MAX_NODES || depth > MAX_DEPTH) invalid();
    });
  } catch {
    // URL, JSON, Zod and XML errors can quote input. Never attach the original as a cause.
    return invalid();
  }
}

function required(value?: string): string {
  if (!value?.trim() || value.includes('\0') || !value.isWellFormed()) invalid();
  return value.trim();
}

const ISO = z.iso.datetime({ offset: true });
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const RSS_DATE =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d\d:\d\d(?::\d\d)?)\s+(UT|UTC|GMT|[+-]\d\d:?\d\d)$/i;

// Validate the calendar before constructing the Date. Date.parse alone rolls February 30
// into March and accepts missing fields and implicit local time.
function publication(value?: string): Date {
  let date = required(value);
  const rss = RSS_DATE.exec(date);
  if (rss) {
    const [, day, month, year, time, zone] = rss;
    const mm = String(MONTHS.indexOf(month!.toLowerCase()) + 1).padStart(2, '0');
    const offset = /^[A-Z]/i.test(zone!) ? 'Z' : zone;
    date = `${year}-${mm}-${day!.padStart(2, '0')}T${time}${offset}`;
  }
  date = date.replace(/([+-]\d\d)(\d\d)$/, '$1:$2').replace(/(T\d\d:\d\d)(?=Z|[+-])/, '$1:00');
  if (!ISO.safeParse(date).success) invalid();
  return new Date(date);
}

const SKIP = new Set(
  'script style noscript template iframe svg canvas nav aside footer'.split(' '),
);
const BLOCK = new Set(
  'br p div li tr td th blockquote hr section article header h1 h2 h3 h4 h5 h6'.split(' '),
);

function attr(node: Html.Element, name: string): string | undefined {
  return node.attrs.find((a) => a.name === name)?.value;
}

// Enforce the stack limit during tree construction, even inside ignored subtrees.
function htmlOptions(count: Count) {
  let depth = 0;
  const treeAdapter: TreeAdapter<Html.DefaultTreeAdapterMap> = {
    ...defaultTreeAdapter,
    createElement(...args) {
      count();
      return defaultTreeAdapter.createElement(...args);
    },
    createCommentNode(data) {
      count();
      return defaultTreeAdapter.createCommentNode(data);
    },
    onItemPush() {
      if (++depth > MAX_DEPTH) invalid();
    },
    onItemPop() {
      depth--;
    },
  };
  return {
    treeAdapter,
    onParseError({ code }: ParserError) {
      // Many feeds omit a document type or include a literal '<' in a comparison.
      if (code !== ErrorCodes.missingDoctype && code !== ErrorCodes.invalidFirstCharacterOfTagName)
        invalid();
    },
  };
}

// Only count text on the first walk. Smaller walks select the heading and article body.
function visible(root: Html.ParentNode, count?: Count, exclude?: Set<Html.Element>) {
  const elements: Html.Element[] = [];
  const text: string[] = [];
  function visit(parent: Html.ParentNode, depth: number) {
    if (depth > MAX_DEPTH) invalid();
    for (const node of parent.childNodes) {
      if ('value' in node) {
        count?.();
        text.push(node.value);
      } else if (
        'tagName' in node &&
        !SKIP.has(node.tagName) &&
        !exclude?.has(node) &&
        attr(node, 'hidden') === undefined &&
        attr(node, 'aria-hidden') !== 'true'
      ) {
        elements.push(node);
        if (BLOCK.has(node.tagName)) text.push(' ');
        visit(node, depth + 1);
        if (BLOCK.has(node.tagName)) text.push(' ');
      }
    }
  }
  visit(root, 0);
  return { elements, text: text.join('').replace(/\s+/g, ' ').trim() };
}

function plain(html: string | undefined, count: Count): string {
  const value = required(html);
  if (!/[<&]/.test(value)) return value.replace(/\s+/g, ' ');
  return required(visible(parseFragment(value, htmlOptions(count)), count).text);
}

type Fields = Partial<Record<keyof Article, string>>;

function article(fields: Fields, base: string, count: Count): Article {
  return {
    url: new URL(required(fields.url), base).href,
    title: plain(fields.title, count),
    body: plain(fields.body, count),
    publishedAt: publication(fields.publishedAt),
  };
}

const API = z.object({ items: z.array(z.unknown()).max(MAX_ENTRIES) });
const API_ITEM = z.object({
  url: z.string(),
  title: z.string(),
  body: z.string(),
  publishedAt: z.string(),
});

function parseApi(document: Document, count: Count): Article[] {
  // JSON.parse without a reviver does not recurse via the JS stack. Count unknown fields
  // too, before schema validation or any work on the individual articles.
  const data: unknown = JSON.parse(document.text);
  function check(value: unknown, depth: number): void {
    count(depth);
    if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) check(child, depth + 1);
    }
  }
  check(data, 1);
  const { items } = API.parse(data);
  return items.map((item) => article(API_ITEM.parse(item), document.url, count));
}

type Xml = { tag: SaxesTagNS; children: (Xml | string)[] };

function xml(text: string, count: Count): Xml {
  const stack: Xml[] = [];
  const parser = new SaxesParser({ xmlns: true });
  let root: Xml | undefined;
  parser.on('doctype', invalid);
  parser.on('error', invalid);
  parser.on('comment', () => count());
  parser.on('processinginstruction', () => count());
  parser.on('xmldecl', ({ encoding }) => {
    if (encoding && !/^utf-?8$/i.test(encoding)) invalid();
  });
  parser.on('attribute', ({ name, prefix, value }) => {
    count();
    // saxes expands namespace URIs into each qualified attribute's duplicate-check key.
    if ((name === 'xmlns' || prefix === 'xmlns') && value.length > 2048) invalid();
  });
  parser.on('opentag', (tag) => {
    count(stack.length + 1);
    const node: Xml = { tag, children: [] };
    stack.at(-1)?.children.push(node);
    root ??= node;
    stack.push(node);
  });
  parser.on('closetag', () => stack.pop());
  const append = (value: string) => {
    count();
    stack.at(-1)?.children.push(value);
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.write(text).close();
  return root ?? invalid();
}

// Look only at direct children in the expected namespace. For example an RSS item's
// media:title or atom:link must never override its own title or link.
function children(node: Xml, name: string, uri = node.tag.uri): Xml[] {
  return node.children.filter(
    (child): child is Xml =>
      typeof child !== 'string' && child.tag.local === name && child.tag.uri === uri,
  );
}

function one<T>(nodes: T[]): T | undefined {
  if (nodes.length > 1) invalid();
  return nodes[0];
}

function xmlText(node: Xml | undefined, markup = false): string | undefined {
  if (!node) return undefined;
  return node.children
    .map((child) => {
      if (typeof child === 'string') return child;
      if (!markup) invalid();
      const tag = child.tag.local.toLowerCase();
      const attrs = child.tag.attributes;
      if (SKIP.has(tag) || attrs.hidden || attrs['aria-hidden']?.value === 'true') return '';
      const text = xmlText(child, true);
      return BLOCK.has(tag) ? ' ' + text + ' ' : text;
    })
    .join('');
}

// Resolve only the ancestors of the selected link. The collector checks the resulting origin.
function xmlBase(inherited: string, node?: Xml): string {
  const base = node?.tag.attributes['xml:base']?.value;
  if (base === undefined) return inherited;
  const resolved = new URL(base, inherited).href;
  // A single large base could otherwise be copied into every entry's URL.
  if (resolved.length > POST_LINK_MAX_LENGTH) invalid();
  return resolved;
}

function parseRss(document: Document, count: Count): Article[] {
  const root = xml(document.text, count);
  const { local, uri, attributes } = root.tag;
  const atom = local === 'feed' && (!uri || uri === 'http://www.w3.org/2005/Atom');
  if (
    !atom &&
    (local !== 'rss' || uri || (attributes.version && attributes.version.value !== '2.0'))
  )
    invalid();
  const container = atom ? root : (one(children(root, 'channel')) ?? invalid());
  const rootBase = xmlBase(document.url, root);
  const containerBase = atom ? rootBase : xmlBase(rootBase, container);
  const entries = children(container, atom ? 'entry' : 'item');
  if (entries.length > MAX_ENTRIES) invalid();
  return entries.map((entry) => {
    const entryBase = xmlBase(containerBase, entry);
    const field = (name: string, ns?: string) => one(children(entry, name, ns));
    const title = xmlText(field('title'), true);
    if (atom) {
      const link = children(entry, 'link').find(
        ({ tag }) =>
          (tag.attributes.rel?.value ?? 'alternate') === 'alternate' &&
          ['text/html', 'application/xhtml+xml', undefined].includes(tag.attributes.type?.value),
      );
      const content = field('content');
      const inline =
        content &&
        !content.tag.attributes.src &&
        ['text', 'html', 'xhtml', 'text/plain', 'text/html'].includes(
          content.tag.attributes.type?.value ?? 'text',
        );
      const body = xmlText(inline ? content : field('summary'), true);
      // updated is an edit timestamp, not evidence for the publication time.
      return article(
        {
          title,
          body,
          url: link?.tag.attributes.href?.value,
          publishedAt: xmlText(field('published')),
        },
        xmlBase(entryBase, link),
        count,
      );
    }
    const body = xmlText(
      field('encoded', 'http://purl.org/rss/1.0/modules/content/') ?? field('description'),
      true,
    );
    const publishedAt = xmlText(
      field('pubDate') ?? field('date', 'http://purl.org/dc/elements/1.1/'),
    );
    const link = field('link');
    return article(
      { title, body, url: xmlText(link), publishedAt },
      xmlBase(entryBase, link),
      count,
    );
  });
}

export function parseFeed(document: Document, method: 'rss' | 'api'): Article[] {
  return read(document, (mime, count) => {
    if (method === 'api' && /^application\/(?:[\w.+-]+\+)?json$/.test(mime))
      return parseApi(document, count);
    if (
      method === 'rss' &&
      ['application/rss+xml', 'application/atom+xml', 'application/xml', 'text/xml'].includes(mime)
    )
      return parseRss(document, count);
    return invalid();
  });
}

/** Admin input is a single article. Never follow links, canonical metadata, or embedded resources. */
export function parseEmergency(document: Document): Article {
  return read(document, (mime, count) => {
    if (mime !== 'text/html') invalid();
    const { elements } = visible(parse(document.text, htmlOptions(count)), count);
    const tags = (name: string) => elements.filter((e) => e.tagName === name);
    const main = one(tags('article')) ?? one(tags('main')) ?? invalid();
    const meta = (key: string) => {
      const element = one(
        tags('meta').filter(
          (e) => (attr(e, 'property') ?? attr(e, 'name') ?? attr(e, 'itemprop')) === key,
        ),
      );
      return element && attr(element, 'content');
    };
    const inArticle = (node: Html.Element) => {
      for (let p = node.parentNode; p; p = 'parentNode' in p ? p.parentNode : null) {
        if (p === main) return true;
      }
      return false;
    };
    const times = tags('time').filter((e) => attr(e, 'datetime'));
    const dateOf = (node?: Html.Element) => node && attr(node, 'datetime');
    const declared =
      meta('article:published_time') ??
      meta('datePublished') ??
      dateOf(one(times.filter((e) => attr(e, 'itemprop') === 'datePublished')));
    // An unlabelled time outside the selected story may just be the site's clock.
    const publishedAt =
      declared ?? dateOf(one(times.filter((e) => inArticle(e) && !attr(e, 'itemprop'))));
    const headings = tags('h1');
    const heading = one(headings.filter(inArticle));
    const titleElement = heading ?? one(tags('title')) ?? one(headings);
    const title = meta('og:title') ?? (titleElement && visible(titleElement).text);
    const excluded = new Set([...headings, ...times]);
    const body = visible(main, undefined, excluded);
    if (main.tagName === 'main') {
      // A main landmark may be a news index. Without explicit publication metadata require
      // one clear headline. In either case, links and lists alone do not constitute a story.
      const explicit = declared !== undefined || meta('og:type') === 'article';
      if (!explicit && (!heading || !visible(heading).text)) invalid();
      for (const node of body.elements) {
        if (/^h[2-6]$/.test(node.tagName)) {
          if (!explicit) invalid();
          excluded.add(node);
        }
        if (['a', 'ul', 'ol', 'dl', 'header'].includes(node.tagName)) excluded.add(node);
      }
      required(visible(main, undefined, excluded).text);
    }
    return {
      url: document.url,
      title: plain(title, count),
      body: required(body.text),
      publishedAt: publication(publishedAt),
    };
  });
}
