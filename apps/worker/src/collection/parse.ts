import { normaliseLink, POST_LINK_MAX_LENGTH, STORABLE_INSTANT_MIN } from '@buddha/shared';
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

function mediaType(value: string): string {
  return value.split(';', 1)[0]!.trim().toLowerCase();
}

// One budget for the whole response, including HTML embedded in individual entries.
type Count = (depth?: number) => void;

function read<T>(document: Document, extract: (mime: string, count: Count) => T): T {
  try {
    const { text, contentType } = document;
    if (Buffer.byteLength(text) > 1024 * 1024 || text.includes('\0') || !text.isWellFormed())
      invalid();
    let nodes = 0;
    return extract(mediaType(contentType), (depth = 0) => {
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
const MIN_TIMESTAMP = Date.parse(STORABLE_INSTANT_MIN);
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
// Named RFC 822 zones have fixed offsets. Do not ask the host to infer one from a local date.
const RSS_ZONES: Readonly<Record<string, string>> = {
  UT: 'Z',
  UTC: 'Z',
  GMT: 'Z',
  Z: 'Z',
  EST: '-05:00',
  EDT: '-04:00',
  CST: '-06:00',
  CDT: '-05:00',
  MST: '-07:00',
  MDT: '-06:00',
  PST: '-08:00',
  PDT: '-07:00',
};
const RSS_DATE =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d\d:\d\d(?::\d\d)?)\s+([A-Z]{1,3}|[+-]\d\d:?\d\d)$/i;

// Validate the calendar before constructing the Date. Date.parse alone rolls February 30
// into March and accepts missing fields and implicit local time.
function timestamp(value: string): Date | undefined {
  let date = value.trim();
  const rss = RSS_DATE.exec(date);
  if (rss) {
    const [, day, month, year, time, zone] = rss;
    const mm = String(MONTHS.indexOf(month!.toLowerCase()) + 1).padStart(2, '0');
    const offset = /^[A-Z]/i.test(zone!) ? RSS_ZONES[zone!.toUpperCase()] : zone;
    if (!offset) return undefined;
    date = `${year}-${mm}-${day!.padStart(2, '0')}T${time}${offset}`;
  }
  date = date.replace(/([+-]\d\d)(\d\d)$/, '$1:$2').replace(/(T\d\d:\d\d)(?=Z|[+-])/, '$1:00');
  if (!ISO.safeParse(date).success) return undefined;
  const ms = Date.parse(date);
  return Number.isFinite(ms) && ms >= MIN_TIMESTAMP ? new Date(ms) : undefined;
}

function publication(value?: string): Date {
  return timestamp(required(value)) ?? invalid();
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
    createElement(name, namespace, attrs) {
      count();
      for (let i = 0; i < attrs.length; i++) count();
      return defaultTreeAdapter.createElement(name, namespace, attrs);
    },
    adoptAttributes(node, attrs) {
      for (let i = 0; i < attrs.length; i++) count();
      defaultTreeAdapter.adoptAttributes(node, attrs);
    },
    createCommentNode(data) {
      count();
      return defaultTreeAdapter.createCommentNode(data);
    },
    // parse5 may append to an existing text node. Charge each new node once, including
    // text in ignored subtrees and text moved before a table during HTML parsing.
    insertText(parent, text) {
      const before = parent.childNodes.length;
      defaultTreeAdapter.insertText(parent, text);
      if (parent.childNodes.length > before) count();
    },
    insertTextBefore(parent, text, reference) {
      const before = parent.childNodes.length;
      defaultTreeAdapter.insertTextBefore(parent, text, reference);
      if (parent.childNodes.length > before) count();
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

function visible(root: Html.ParentNode, exclude?: Set<Html.Element>) {
  const elements: Html.Element[] = [];
  const text: string[] = [];
  function visit(parent: Html.ParentNode, depth: number) {
    if (depth > MAX_DEPTH) invalid();
    for (const node of parent.childNodes) {
      if ('value' in node) {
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

function plain(value?: string): string {
  return required(value).replace(/\s+/g, ' ');
}

// We never follow article links. An unmarked URL is no more evidence than a link
// label, including in Atom text content which never passes through an HTML parser.
function prose(value?: string): string {
  const body = plain(value);
  const outsideLinks = body.replace(/(?:https?:\/\/|\/\/|www\.)\S+/giu, ' ');
  if (!/[\p{L}\p{N}]/u.test(outsideLinks)) invalid();
  return body;
}

// Decode only an HTML field. Text from an HTML or XHTML tree is already decoded.
function htmlFragment(html: string | undefined, count: Count, field: 'title' | 'body'): string {
  const value = required(html);
  if (!/[<&]/.test(value)) return value;
  const root = parseFragment(value, htmlOptions(count));
  const { elements, text } = visible(root);
  if (field === 'body') {
    // A feed never follows a link. Its label can be part of a sentence, but cannot be the body.
    const links = elements.filter((node) => node.tagName === 'a');
    if (links.length) prose(visible(root, new Set(links)).text);
  }
  return text;
}

type Fields = Partial<Record<keyof Article, string>>;

function article(fields: Fields, base: string): Article {
  return {
    url: new URL(required(fields.url), base).href,
    title: plain(fields.title),
    body: prose(fields.body),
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
  return items.map((item) => {
    const fields = API_ITEM.parse(item);
    return article(
      {
        ...fields,
        title: htmlFragment(fields.title, count, 'title'),
        body: htmlFragment(fields.body, count, 'body'),
      },
      document.url,
    );
  });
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

function xmlText(
  node: Xml | undefined,
  mode: 'text' | 'markup' | 'prose' = 'text',
): string | undefined {
  if (!node) return undefined;
  return node.children
    .map((child) => {
      if (typeof child === 'string') return child;
      if (mode === 'text') invalid();
      const tag = child.tag.local.toLowerCase();
      const attrs = child.tag.attributes;
      if (SKIP.has(tag) || attrs.hidden || attrs['aria-hidden']?.value === 'true') return '';
      if (mode === 'prose' && tag === 'a') return '';
      const text = xmlText(child, mode);
      return BLOCK.has(tag) ? ' ' + text + ' ' : text;
    })
    .join('');
}

function xmlBody(node: Xml): string | undefined {
  prose(xmlText(node, 'prose'));
  return xmlText(node, 'markup');
}

function atomType(node?: Xml): string | undefined {
  const type = node?.tag.attributes.type;
  return type && mediaType(type.value);
}

function atomText(node: Xml | undefined, count: Count): string | undefined {
  if (!node) return undefined;
  const type = atomType(node);
  const field = node.tag.local === 'title' ? 'title' : 'body';
  if (type === 'xhtml' || type === 'application/xhtml+xml') {
    return field === 'title' ? xmlText(node, 'markup') : xmlBody(node);
  }
  const value = xmlText(node);
  return type === 'html' || type === 'text/html' ? htmlFragment(value, count, field) : value;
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
    const title = field('title');
    if (atom) {
      const link = children(entry, 'link').find(
        (node) =>
          (node.tag.attributes.rel?.value ?? 'alternate') === 'alternate' &&
          ['text/html', 'application/xhtml+xml', undefined].includes(atomType(node)),
      );
      const content = field('content');
      const inline =
        content &&
        !content.tag.attributes.src &&
        ['text', 'html', 'xhtml', 'text/plain', 'text/html', 'application/xhtml+xml'].includes(
          atomType(content) ?? 'text',
        );
      const body = atomText(inline ? content : field('summary'), count);
      // updated is an edit timestamp, not evidence for the publication time.
      return article(
        {
          title: atomText(title, count),
          body,
          url: link?.tag.attributes.href?.value,
          publishedAt: xmlText(field('published')),
        },
        xmlBase(entryBase, link),
      );
    }
    const description =
      field('encoded', 'http://purl.org/rss/1.0/modules/content/') ?? field('description');
    // RSS descriptions can contain escaped HTML or actual XML elements. Extract each once.
    const body = description?.children.some((child) => typeof child !== 'string')
      ? xmlBody(description)
      : htmlFragment(xmlText(description), count, 'body');
    const publishedAt = xmlText(
      field('pubDate') ?? field('date', 'http://purl.org/dc/elements/1.1/'),
    );
    const link = field('link');
    return article(
      { title: xmlText(title, 'markup'), body, url: xmlText(link), publishedAt },
      xmlBase(entryBase, link),
    );
  });
}

export function parseFeed(document: Document, method: 'rss' | 'api'): Article[] {
  const items = read(document, (mime, count) => {
    if (method === 'api' && /^application\/(?:[\w.+-]+\+)?json$/.test(mime))
      return parseApi(document, count);
    if (
      method === 'rss' &&
      ['application/rss+xml', 'application/atom+xml', 'application/xml', 'text/xml'].includes(mime)
    )
      return parseRss(document, count);
    return invalid();
  });
  // Use the same canonical identity as persistence, including after an xml:base override.
  const feed = normaliseLink(document.url) ?? invalid();
  if (items.some((item) => normaliseLink(item.url) === feed)) invalid();
  return items;
}

function articleScope(node: Html.Element): boolean {
  if (attr(node, 'itemscope') === undefined) return false;
  return (attr(node, 'itemtype') ?? '')
    .split(/\s+/)
    .some((type) => /^https?:\/\/schema\.org\/(?:Article|NewsArticle|BlogPosting)$/.test(type));
}

function selectStory(elements: Html.Element[]): Html.Element {
  const main = one(elements.filter((e) => e.tagName === 'main'));
  const scope = main ? [main, ...visible(main).elements] : elements;
  const article = one(scope.filter((e) => e.tagName === 'article'));
  const primary = one(scope.filter(articleScope));
  if (primary) {
    // A wrapper can hold the primary scope. A competing article is ambiguous.
    if (article && article !== primary && !visible(article).elements.includes(primary)) invalid();
    return primary;
  }
  if (main && article) {
    // A separate headline or story in main could make this article a related-news card.
    const other = visible(main, new Set([article]));
    if (other.elements.some((e) => e.tagName === 'h1' || e.tagName === 'p')) invalid();
  }
  return article ?? main ?? invalid();
}

// Without an explicit publication marker, accept only a clock immediately following the
// headline or at the start of the article's own header. A date in prose can describe an event.
function bylineClock(times: Html.Element[], story: Html.Element, heading?: Html.Element) {
  const clocks = new Set(times);
  const candidates: Html.Element[] = [];
  function scan(parent: Html.Element) {
    let previous: Html.ChildNode | undefined;
    for (const node of parent.childNodes) {
      if (node.nodeName === '#comment' || ('value' in node && !node.value.trim())) continue;
      const byline =
        (heading && previous === heading) || (!previous && parent.tagName === 'header');
      if (byline && 'tagName' in node && clocks.has(node)) candidates.push(node);
      previous = node;
    }
  }
  scan(story);
  for (const node of story.childNodes) {
    if ('tagName' in node && node.tagName === 'header') scan(node);
  }
  return one(candidates);
}

/** Admin input is a single article. Never follow links, canonical metadata, or embedded resources. */
export function parseEmergency(document: Document): Article {
  return read(document, (mime, count) => {
    if (mime !== 'text/html') invalid();
    const { elements } = visible(parse(document.text, htmlOptions(count)));
    const tags = (name: string) => elements.filter((e) => e.tagName === name);
    const main = selectStory(elements);
    // Nested items (e.g. a comment with its own datePublished) do not describe this story.
    const excluded = new Set(
      elements.filter((e) => e !== main && attr(e, 'itemscope') !== undefined),
    );
    const story = visible(main, excluded).elements;
    const head = one(tags('head'));
    const metadata = [
      ...tags('meta').filter((e) => e.parentNode === head),
      ...story.filter((e) => e.tagName === 'meta'),
    ];
    const meta = (key: string) => {
      const element = one(
        metadata.filter(
          (e) => (attr(e, 'property') ?? attr(e, 'name') ?? attr(e, 'itemprop')) === key,
        ),
      );
      return element && attr(element, 'content');
    };
    const heading = one(story.filter((e) => e.tagName === 'h1'));
    const titleElement = heading ?? one(tags('title').filter((e) => e.parentNode === head));
    const title = meta('og:title') ?? (titleElement && visible(titleElement).text);
    const times = story.filter((e) => e.tagName === 'time');
    const marked = one(times.filter((e) => attr(e, 'itemprop') === 'datePublished'));
    const declared = meta('article:published_time') ?? meta('datePublished');
    const byline = bylineClock(
      times.filter((e) => !attr(e, 'itemprop') && attr(e, 'datetime')),
      main,
      heading,
    );
    const stamp = marked ?? byline;
    const publishedAt = publication(declared ?? (stamp && attr(stamp, 'datetime')));
    if (heading) excluded.add(heading);
    if (marked) excluded.add(marked);
    for (const clock of times) {
      if (attr(clock, 'itemprop') === 'dateModified') excluded.add(clock);
    }
    // A relative byline changes as the page ages. Keep prose at the same instant intact.
    if (byline && timestamp(attr(byline, 'datetime')!)?.getTime() === publishedAt.getTime()) {
      excluded.add(byline);
    }
    // Remove the byline and link-only blocks from the returned text, not just the body check.
    // A list or paragraph with independent prose keeps its inline links and event dates.
    const links = new Set(story.filter((e) => e.tagName === 'a'));
    for (const node of story) {
      if (node.tagName === 'header') excluded.add(node);
      if (
        links.size &&
        ['ul', 'ol', 'dl', 'p'].includes(node.tagName) &&
        !visible(node, links).text
      )
        excluded.add(node);
    }
    const body = visible(main, excluded);
    // A main landmark may be a news index. Without explicit article metadata require one
    // clear headline. Neither a main nor an article made of links and headers is a story.
    const explicit =
      main.tagName === 'article' ||
      articleScope(main) ||
      declared !== undefined ||
      marked !== undefined ||
      meta('og:type') === 'article';
    if (!explicit && (!heading || !visible(heading).text)) invalid();
    for (const node of body.elements) {
      if (/^h[2-6]$/.test(node.tagName)) {
        if (!explicit) invalid();
        excluded.add(node);
      }
      if (['a', 'ul', 'ol', 'dl', 'header', 'time'].includes(node.tagName)) excluded.add(node);
    }
    prose(visible(main, excluded).text);
    return {
      url: document.url,
      title: plain(title),
      body: required(body.text),
      publishedAt,
    };
  });
}
