import { describe, expect, it } from 'vitest';
import { parseEmergency, parseFeed } from './parse.js';

const url = 'https://notice.example.org/news/latest';
const publishedAt = '2026-12-15T09:01:02+09:00';
const published = new Date('2026-12-15T00:01:02Z');
const item = {
  title: '<b>새</b> 소식',
  body: '<p>본문</p><p>둘째 단락</p>',
  url: '123',
  publishedAt,
};
const article = {
  title: '새 소식',
  body: '본문 둘째 단락',
  url: 'https://notice.example.org/news/123',
  publishedAt: published,
};

function rss(text: string, contentType = 'application/rss+xml') {
  return parseFeed({ url, contentType, text }, 'rss');
}

function api(items: unknown) {
  return parseFeed(
    { url, contentType: 'application/json', text: JSON.stringify({ items }) },
    'api',
  );
}

function emergency(text: string) {
  return parseEmergency({ url, contentType: 'text/html; charset=UTF-8', text });
}

describe('feed extraction', () => {
  it('reads each item separately, prefers content:encoded, and ignores unrelated extensions', () => {
    const entries = rss(
      `<?xml version="1.0"?>
      <rss version="2.0" xmlns:media="urn:media"
          xmlns:content="http://purl.org/rss/1.0/modules/content/"
          xmlns:dc="http://purl.org/dc/elements/1.1/">
        <channel>
          <title>Channel</title>
          <item>
            <media:title>Other</media:title><title>새 소식</title>
            <link>123</link><pubDate>Tue, 15 Dec 2026 09:01:02 +0900</pubDate>
            <description>Shorter text</description>
            <content:encoded><![CDATA[
              <p>본문</p><script>ignore()</script><p>둘째 단락</p>
            ]]></content:encoded>
          </item>
          <item>
            <title>교육 &amp; 과학</title><link>/news/456?x=1&amp;y=2</link>
            <description>&lt;p&gt;자료&lt;br&gt;발표&lt;/p&gt;</description>
            <dc:date>${publishedAt}</dc:date>
          </item>
        </channel>
      </rss>`,
      'Application/XML; charset=utf-8',
    );
    expect(entries).toEqual([
      article,
      {
        title: '교육 & 과학',
        body: '자료 발표',
        url: 'https://notice.example.org/news/456?x=1&y=2',
        publishedAt: published,
      },
    ]);
  });

  it('uses the Atom alternate link and publication time, handling XHTML and inline summaries', () => {
    const feed = `<feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title type="html">&lt;b&gt;새&lt;/b&gt; 소식</title><link rel="self" href="wrong"/>
        <link rel="alternate" type="text/html" href="123"/>
        <updated>2026-12-16T00:00:00Z</updated>
        <published>${publishedAt}</published>
        <content type="xhtml">
          <div xmlns="http://www.w3.org/1999/xhtml">
            <p>본문</p><style>ignore</style><span hidden="">hidden</span><p>둘째 단락</p>
          </div>
        </content>
      </entry>
      <entry>
        <title>새 소식</title><link href="123"/><published>${publishedAt}</published>
        <content src="/outside"/><summary>본문 둘째 단락</summary>
      </entry>
    </feed>`;
    expect(rss(feed, 'application/atom+xml')).toEqual([article, article]);
    expect(() => rss(feed.replace(/<published>.*?<\/published>/, ''))).toThrow(/^invalid_content$/);
  });

  it('inherits xml:base at every level and preserves the resolved origin for collection checks', () => {
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://elsewhere.example.org/news/">
      <entry xml:base="2026/">
        <title>새 소식</title><link xml:base="dec/" href="123"/>
        <published>${publishedAt}</published><summary>본문</summary>
      </entry>
      <entry>
        <title>둘째</title><link href="456"/>
        <published>${publishedAt}</published><summary>본문</summary>
      </entry>
    </feed>`;
    expect(rss(atom).map((entry) => entry.url)).toEqual([
      'https://elsewhere.example.org/news/2026/dec/123',
      'https://elsewhere.example.org/news/456',
    ]);
    const feed = `<rss xml:base="../bulletins/"><channel xml:base="official/">
      <item xml:base="2026/"><title>새 소식</title><link xml:base="dec/">123</link>
        <pubDate>${publishedAt}</pubDate><description>본문</description>
      </item>
    </channel></rss>`;
    expect(rss(feed)[0]?.url).toBe('https://notice.example.org/bulletins/official/2026/dec/123');
    expect(() => rss(feed.replace('dec/', 'https://['))).toThrow(/^invalid_content$/);
    expect(() => rss(atom.replace('news/', 'x'.repeat(2049) + '/'))).toThrow(/^invalid_content$/);
  });

  it('reads only the explicit JSON adapter and requires all fields for the entire response', () => {
    expect(api([item])).toEqual([article]);
    for (const invalid of [
      { title: '' },
      { url: ' ' },
      { body: '<script>ignore</script>' },
      { publishedAt: 42 },
      { title: '\0' },
      { body: '\ud800' },
    ]) {
      expect(() => api([item, { ...item, ...invalid }])).toThrow(/^invalid_content$/);
    }
    expect(() => api(null)).toThrow(/^invalid_content$/);
  });

  it('distinguishes a valid empty feed from a non-feed, wrong method or missing channel', () => {
    expect(rss('<rss><channel/></rss>', 'text/xml')).toEqual([]);
    expect(rss('<feed/>')).toEqual([]);
    expect(api([])).toEqual([]);
    expect(() => rss('<rss/>')).toThrow(/^invalid_content$/);
    expect(() => rss('<html><body>page</body></html>')).toThrow(/^invalid_content$/);
    expect(() => rss('<feed/>', 'text/html')).toThrow(/^invalid_content$/);
    expect(() => parseFeed({ url, contentType: 'text/html', text: '{"items":[]}' }, 'api')).toThrow(
      /^invalid_content$/,
    );
    expect(() => parseEmergency({ url, contentType: 'application/xml', text: '<feed/>' })).toThrow(
      /^invalid_content$/,
    );
  });

  it.each([
    '',
    '2026-12-15',
    '2026-12-15T09:01:02',
    '2026-02-29T09:01:02Z',
    '2026-12-15T25:01:02Z',
    '15 Dec 2026 09:01:02',
    '30 Feb 2026 09:01:02 GMT',
    'not a date',
  ])('rejects ambiguous or invalid publication date %s', (date) => {
    expect(() => api([{ ...item, publishedAt: date }])).toThrow(/^invalid_content$/);
  });
});

describe('manual single article', () => {
  it('keeps the supplied URL and reads only visible article text and explicit publication metadata', () => {
    const text = `<!doctype html>
      <html>
        <head>
          <title>Site</title><meta property="og:title" content="새 &amp; 소식">
          <link rel="canonical" href="https://unrelated.example/">
          <meta property="article:published_time" content="${publishedAt}">
        </head>
        <body>
          <main>Other news
            <article>
              <p>본문</p><script>ignore()</script><style>css</style>
              <noscript>fallback</noscript><nav>links</nav><span hidden>hidden</span>
              <p>둘째 단락</p>
            </article>
          </main>
        </body>
      </html>`;
    expect(emergency(text)).toEqual({ ...article, title: '새 & 소식', url });
  });

  it('uses a heading and time inside a single main when Open Graph is absent', () => {
    const text = `<header><h1>Site</h1></header>
      <main><h1>새 소식</h1><time datetime="${publishedAt}">오늘</time>${item.body}</main>`;
    expect(emergency(text)).toEqual({ ...article, url });
  });

  it('ignores a site clock and reads the one unqualified timestamp inside the selected story', () => {
    const clock = '<time datetime="2026-12-20T12:00:00Z">현재 시각</time>';
    const story = `<h1>새 소식</h1><time datetime="${publishedAt}">오늘</time>${item.body}`;
    expect(emergency(`<main>${clock}<article>${story}</article></main>`)).toEqual({
      ...article,
      url,
    });
    expect(emergency(`<header>${clock}</header><main>${story}</main>`)).toEqual({
      ...article,
      url,
    });
  });

  it('accepts explicit article metadata in place of a main heading', () => {
    const text = `<meta property="article:published_time" content="${publishedAt}">
      <meta property="og:title" content="새 소식"><main>${item.body}</main>`;
    expect(emergency(text)).toEqual({ ...article, url });
  });

  it('rejects a site clock as the only publication time, including one outside a nested article', () => {
    const clock = `<time datetime="${publishedAt}">현재 시각</time>`;
    const story = `<h1>새 소식</h1>${item.body}`;
    for (const page of [
      `<header>${clock}</header><main>${story}</main>`,
      `<header>${clock}</header><article>${story}</article>`,
      `<main>${clock}<article>${story}</article></main>`,
    ]) {
      expect(() => emergency(page)).toThrow(/^invalid_content$/);
    }
  });

  it('rejects multiple headlines and listings even within a single main', () => {
    const date = `<time datetime="${publishedAt}">오늘</time>`;
    const headings = '<h1>첫 소식</h1><h1>둘째 소식</h1>';
    const links = '<ul><li><a href="/1">첫 소식</a></li><li><a href="/2">둘째 소식</a></li></ul>';
    for (const page of [
      `<main>${date}${headings}${item.body}</main>`,
      `<article>${date}${headings}${item.body}</article>`,
      `<title>소식</title><main>${date}${item.body}</main>`,
      `<main><h1>소식</h1>${date}${links}</main>`,
      `<main><h1>소식</h1>${date}<h2>첫 소식</h2><p>요약</p><h2>둘째 소식</h2><p>요약</p></main>`,
    ]) {
      expect(() => emergency(page)).toThrow(/^invalid_content$/);
    }
  });

  it('rejects listing pages, absent evidence, and modification dates', () => {
    const head = '<title>Title</title><time datetime="' + publishedAt + '"></time>';
    for (const text of [
      head + '<article>First</article><article>Second</article>',
      head + '<p>Text</p>',
      head + '<article><h1>Title</h1></article>',
      '<article>Text</article>',
      `<title>Title</title><article>Text<time itemprop="dateModified" datetime="${publishedAt}"></time></article>`,
      `<title>Title</title><article>Text<time itemprop="startDate" datetime="${publishedAt}"></time></article>`,
      `<title>Title</title><article>Text<time datetime="${publishedAt}"></time><time datetime="${publishedAt}"></time></article>`,
    ]) {
      expect(() => emergency(text)).toThrow(/^invalid_content$/);
    }
  });
});

describe('untrusted response limits', () => {
  it('rejects DTDs, custom entities, malformed XML and JSON, without leaking input through errors', () => {
    const cases = [
      () => rss('<!DOCTYPE feed SYSTEM "https://private.example/secret"><feed/>'),
      () => rss('<!DOCTYPE feed [<!ENTITY custom "secret">]><feed>&custom;</feed>'),
      () => rss('<feed>&secret;</feed>'),
      () => rss('<?xml version="1.0" encoding="EUC-KR"?><feed/>'),
      () => rss(`<feed xmlns:x="${'x'.repeat(2049)}"/>`),
      () =>
        emergency(`<!DOCTYPE html SYSTEM "secret"><title>Title</title>
        <article><time datetime="${publishedAt}"></time>Body</article>`),
      () =>
        emergency(
          `<title>Title</title><article><time datetime="${publishedAt}" datetime="secret"></time>Body</article>`,
        ),
      () => rss('<feed><entry>secret</feed>'),
      () => parseFeed({ url, contentType: 'application/json', text: 'secret' }, 'api'),
      () => api([{ ...item, url: 'https://[secret]' }]),
    ];
    for (const parse of cases) expect(parse).toThrow(/^invalid_content$/);
  });

  it('counts depth and nodes even in ignored content, and limits entries and UTF-8 bytes', () => {
    expect(() => rss('<feed>' + '<x>'.repeat(65) + '</x>'.repeat(65) + '</feed>')).toThrow(
      /^invalid_content$/,
    );
    expect(() => rss('<feed>' + '<x/>'.repeat(20_001) + '</feed>')).toThrow(/^invalid_content$/);
    expect(() =>
      api([{ ...item, body: '<div>'.repeat(65) + 'text' + '</div>'.repeat(65) }]),
    ).toThrow(/^invalid_content$/);
    const text = '{"items":[],"other":' + '['.repeat(65) + ']'.repeat(65) + '}';
    expect(() => parseFeed({ url, text, contentType: 'application/json' }, 'api')).toThrow(
      /^invalid_content$/,
    );
    expect(api(Array.from({ length: 100 }, () => item))).toHaveLength(100);
    expect(() => api(Array.from({ length: 101 }, () => item))).toThrow(/^invalid_content$/);
    expect(() => api([{ ...item, body: '한'.repeat(350_000) }])).toThrow(/^invalid_content$/);
  });
});
