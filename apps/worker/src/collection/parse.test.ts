import { describe, expect, it } from 'vitest';
import { parseEmergency, parseFeed } from './parse.js';

const url = 'https://notice.example.org/news/latest';
const publishedAt = '2026-12-15T09:01:02+09:00';
const published = new Date('2026-12-15T00:01:02Z');
const item = {
  title: '새 소식',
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
  return parseFeed({ url, contentType, text });
}

function feedOf(items: (typeof item)[]) {
  const entries = items.map(
    ({ title, body, url: link, publishedAt: date }) => `<item><title>${title}</title>
      <link>${link}</link><description><![CDATA[${body}]]></description>
      <pubDate>${date}</pubDate></item>`,
  );
  return rss(`<rss><channel>${entries.join('')}</channel></rss>`);
}

// Left out, but its address can still be told.
const unusable = { articles: [], unread: [expect.any(String) as string] };

function emergency(text: string) {
  return parseEmergency({ url, contentType: 'text/html; charset=UTF-8', text });
}

describe('feed extraction', () => {
  it('reads each item separately, prefers content:encoded, and ignores unrelated extensions', () => {
    const feed = rss(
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
    expect(feed).toEqual({
      articles: [
        article,
        {
          title: '교육 & 과학',
          body: '자료 발표',
          url: 'https://notice.example.org/news/456?x=1&y=2',
          publishedAt: published,
        },
      ],
      unread: [],
    });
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
    expect(rss(feed, 'application/atom+xml')).toEqual({ articles: [article, article], unread: [] });
    // The edit time does not stand in for a missing publication time.
    expect(rss(feed.replace(/<published>.*?<\/published>/, ''))).toEqual({
      articles: [article],
      unread: [article.url],
    });
  });

  it('normalizes Atom link and field types with mixed case and parameters before decoding', () => {
    const feed = `<feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title type="HTML">&lt;b&gt;새&lt;/b&gt; 소식</title>
        <link type="application/json; charset=UTF-8" href="wrong"/>
        <link type=" TEXT/HTML ; charset=UTF-8" href="123"/>
        <published>${publishedAt}</published><summary>요약</summary>
        <content type="Text/HTML; charset=UTF-8">&lt;p&gt;본문&lt;/p&gt;&lt;p&gt;둘째 단락&lt;/p&gt;</content>
      </entry>
      <entry>
        <title>새 소식</title><link type="Application/XHTML+XML; profile=web" href="123"/>
        <published>${publishedAt}</published><summary>요약</summary>
        <content type="TEXT/PLAIN; charset=UTF-8">&lt;ABC&gt; 본문</content>
      </entry>
    </feed>`;
    expect(rss(feed).articles).toEqual([article, { ...article, body: '<ABC> 본문' }]);
  });

  it('preserves decoded text and XHTML while parsing declared HTML exactly once', () => {
    const plain = '&lt;ABC&gt; 관련 &amp;lt; 이슈';
    const literal = '<ABC> 관련 &lt; 이슈';
    const feed = `<feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>${plain}</title><link href="123"/><published>${publishedAt}</published>
        <content type="text">${plain}</content>
      </entry>
      <entry>
        <title type="text">${plain}</title><link href="123"/><published>${publishedAt}</published>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>${plain}</p></div></content>
      </entry>
      <entry>
        <title type="html">&lt;b&gt;화제&lt;/b&gt;</title><link href="123"/><published>${publishedAt}</published>
        <summary type="html">&lt;p&gt;&amp;lt;ABC&amp;gt; 관련 이슈&lt;/p&gt;</summary>
      </entry>
    </feed>`;
    const decoded = { ...article, title: literal, body: literal };
    expect(rss(feed).articles).toEqual([
      decoded,
      decoded,
      { ...article, title: '화제', body: '<ABC> 관련 이슈' },
    ]);
    expect(
      rss(`<rss><channel><item><title>${plain}</title><link>123</link>
      <description><p>${plain}</p></description><pubDate>${publishedAt}</pubDate>
      </item></channel></rss>`).articles,
    ).toEqual([decoded]);
  });

  it.each([
    ['UT', 4],
    ['GMT', 4],
    ['EDT', 8],
    ['est', 9],
    ['CDT', 9],
    ['CST', 10],
    ['MDT', 10],
    ['MST', 11],
    ['PDT', 11],
    ['PST', 12],
  ] as const)('applies the named RSS time zone %s', (zone, utcHour) => {
    const feed = `<rss><channel><item><title>소식</title><link>123</link>
      <description>본문</description><pubDate>Tue, 10 Jun 2003 04:00:00 ${zone}</pubDate>
      </item></channel></rss>`;
    expect(rss(feed).articles[0]?.publishedAt).toEqual(new Date(Date.UTC(2003, 5, 10, utcHour)));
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
    expect(rss(atom).articles.map((entry) => entry.url)).toEqual([
      'https://elsewhere.example.org/news/2026/dec/123',
      'https://elsewhere.example.org/news/456',
    ]);
    const feed = `<rss xml:base="../bulletins/"><channel xml:base="official/">
      <item xml:base="2026/"><title>새 소식</title><link xml:base="dec/">123</link>
        <pubDate>${publishedAt}</pubDate><description>본문</description>
      </item>
    </channel></rss>`;
    expect(rss(feed).articles[0]?.url).toBe(
      'https://notice.example.org/bulletins/official/2026/dec/123',
    );
    expect(rss(feed.replace('dec/', 'https://['))).toEqual({
      articles: [],
      unread: [undefined],
    });
    expect(() => rss(atom.replace('news/', 'x'.repeat(2049) + '/'))).toThrow(/^invalid_content$/);
  });

  it('requires text outside bare links even when the adapter skips HTML parsing', () => {
    const link = 'https://notice.example.org/full';
    for (const body of [
      link,
      'HTTPS://example.org',
      '//example.org/full',
      'www.example.org',
      `(${link}) · ${link}`,
    ]) {
      expect(feedOf([{ ...item, body }])).toEqual(unusable);
      expect(
        rss(`<rss><channel><item><title>발표</title><link>123</link>
        <description>${body}</description><pubDate>${publishedAt}</pubDate></item></channel></rss>`),
      ).toEqual(unusable);
      expect(
        rss(`<feed><entry><title>발표</title><link href="123"/>
        <published>${publishedAt}</published><content type="text">${body}</content></entry></feed>`),
      ).toEqual(unusable);
    }
    expect(feedOf([{ ...item, body: `<a href="/1">원문</a> ${link}` }])).toEqual(unusable);
    expect(() =>
      emergency(
        `<article><h1>발표</h1><time datetime="${publishedAt}"></time><p>${link}</p></article>`,
      ),
    ).toThrow(/^invalid_content$/);
    const body = `원문 ${link} 에서 발표를 확인했습니다.`;
    expect(feedOf([{ ...item, body }]).articles[0]?.body).toBe(body);
  });

  it('rejects navigation as a feed body and preserves link text within article prose', () => {
    const link = '<a href="/full">원문</a>';
    const rssPage = (description: string) =>
      rss(`<rss><channel><item>
      <title>소식</title><link>123</link><pubDate>${publishedAt}</pubDate>
      <description>${description}</description></item></channel></rss>`);
    const atomPage = (markup: string) =>
      rss(`<feed><entry>
      <title>소식</title><link href="123"/><published>${publishedAt}</published>
      ${markup}</entry></feed>`);
    for (const read of [
      (text: string) => rssPage(`<![CDATA[<p>${text}</p>]]>`),
      (text: string) => rssPage(`<p>${text}</p>`),
      (text: string) => atomPage(`<summary type="html"><![CDATA[${text}]]></summary>`),
      (text: string) => atomPage(`<content type="xhtml"><div>${text}</div></content>`),
    ]) {
      expect(read(link)).toEqual(unusable);
      expect(read(`기관이 ${link}을 발표했다.`).articles[0]?.body).toBe('기관이 원문을 발표했다.');
    }
  });

  it('requires an article URL distinct from the feed after resolving and normalizing links', () => {
    for (const href of ['#123', url, './latest/?utm_source=feed#top']) {
      expect(feedOf([{ ...item, url: href }])).toEqual(unusable);
      expect(
        rss(`<feed><entry><title>소식</title><link href="${href}"/>
        <published>${publishedAt}</published><summary>본문</summary></entry></feed>`),
      ).toEqual(unusable);
    }
    expect(
      rss(`<rss xml:base="https://notice.example.org/"><channel><item>
      <title>소식</title><link>news/latest</link><pubDate>${publishedAt}</pubDate>
      <description>본문</description></item></channel></rss>`),
    ).toEqual(unusable);
    expect(feedOf([{ ...item, url: '?article=123' }]).articles[0]?.url).toBe(url + '?article=123');
  });

  it('bounds publication instants by the UTC value stored by the database', () => {
    for (const date of [
      '2026-12-20T10:00:00+24:00',
      '0000-03-01T00:00:00Z',
      '0099-12-31T23:59:59Z',
      '0100-01-01T00:00:00+09:00',
    ]) {
      expect(feedOf([{ ...item, publishedAt: date }])).toEqual(unusable);
    }
    expect(
      feedOf([{ ...item, publishedAt: '0100-01-01T09:00:00+09:00' }]).articles[0]?.publishedAt,
    ).toEqual(new Date('0100-01-01T00:00:00Z'));
  });

  it('keeps the readable entries of a feed and gives the address of the others', () => {
    for (const invalid of [
      { title: '' },
      { url: ' ' },
      { url: 'https://[' },
      { body: '' },
      { body: '<script>ignore</script>' },
      { publishedAt: '2026-12-15' },
    ]) {
      const other = { ...item, ...invalid };
      const address = 'url' in invalid ? undefined : article.url;
      expect(feedOf([item, other, { ...item, url: '456' }])).toEqual({
        articles: [article, { ...article, url: 'https://notice.example.org/news/456' }],
        unread: [address],
      });
      expect(feedOf([other, other])).toEqual({ articles: [], unread: [address, address] });
    }
    // An entry that names two links or two titles is ambiguous. The next one is not.
    expect(
      rss(`<feed><entry><title>하나</title><title>둘</title><link href="1"/>
        <published>${publishedAt}</published><summary>본문</summary></entry>
        <entry><title>새 소식</title><link href="123"/><published>${publishedAt}</published>
        <summary>본문 둘째 단락</summary></entry></feed>`),
    ).toEqual({ articles: [article], unread: ['https://notice.example.org/news/1'] });
  });

  it('distinguishes a valid empty feed from a non-feed or missing channel', () => {
    expect(rss('<rss><channel/></rss>', 'text/xml')).toEqual({ articles: [], unread: [] });
    expect(rss('<feed/>')).toEqual({ articles: [], unread: [] });
    expect(() => rss('<rss/>')).toThrow(/^invalid_content$/);
    expect(() => rss('<html><body>page</body></html>')).toThrow(/^invalid_content$/);
    expect(() => rss('<feed/>', 'text/html')).toThrow(/^invalid_content$/);
    expect(() => rss('{"items":[]}', 'application/json')).toThrow(/^invalid_content$/);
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
    '15 Dec 2026 09:01:02 IST',
    '15 Dec 2026 09:01:02 J',
    '30 Feb 2026 09:01:02 GMT',
    'not a date',
  ])('rejects ambiguous or invalid publication date %s', (date) => {
    expect(feedOf([{ ...item, publishedAt: date }])).toEqual(unusable);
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

  it('keeps the story inside the main landmark separate from unrelated article cards', () => {
    const head = `<meta property="article:published_time" content="${publishedAt}">`;
    const card = '<article><h1>관련 뉴스</h1><p>다른 기사</p></article>';
    const story = `<h1>새 소식</h1>${item.body}`;
    for (const content of [story, `<article>${story}</article>`]) {
      expect(emergency(`${head}${card}<main>${content}</main>`)).toEqual({ ...article, url });
    }
    for (const page of [
      `<main>${story}</main><main>${card}</main>`,
      `<main>${story}${card}</main>`,
      `<main>${item.body}</main>${card}`,
    ]) {
      expect(() => emergency(head + page)).toThrow(/^invalid_content$/);
    }
  });

  it('rejects event times in prose without publication markup and accepts a header byline', () => {
    const clock = `<time datetime="${publishedAt}">12월 15일</time>`;
    for (const text of [
      `참석 일자는 ${clock}입니다.`,
      `<p>참석 일자는 ${clock}입니다.</p>`,
      `<header>행사 시작 ${clock}</header><p>안내문</p>`,
      `<p>${clock}에 방문해 주세요.</p>`,
    ]) {
      expect(() => emergency(`<article><h1>행사</h1>${text}</article>`)).toThrow(
        /^invalid_content$/,
      );
    }
    expect(
      emergency(`<article><h1>새 소식</h1><header>${clock}</header>${item.body}</article>`),
    ).toEqual({ ...article, url });
  });

  it('selects the primary article microdata before excluding subordinate items', () => {
    const head = `<meta property="article:published_time" content="${publishedAt}">
      <meta property="og:title" content="새 소식">`;
    const scope = `<div itemscope itemtype="https://schema.org/NewsArticle">
      ${item.body}<section itemscope itemtype="https://schema.org/Comment">댓글</section></div>`;
    expect(emergency(`${head}<main>${scope}<p>구독하세요</p></main>`)).toEqual({ ...article, url });
    expect(() => emergency(`${head}<main>${scope}${scope}</main>`)).toThrow(/^invalid_content$/);
  });

  it('omits byline wrappers and navigation lists while keeping inline links and event dates', () => {
    const page = (
      label: string,
    ) => `<meta property="article:published_time" content="${publishedAt}">
      <article><header><h1>새 소식</h1><div><time datetime="${publishedAt}">${label}</time></div></header>
      <p><a href="/info">행사</a>는 <time datetime="${publishedAt}">오늘</time>입니다.</p>
      <ul><li><a href="/other">${label}</a></li></ul></article>`;
    expect(emergency(page('한 시간 전')).body).toBe('행사는 오늘입니다.');
    expect(emergency(page('두 시간 전'))).toEqual(emergency(page('한 시간 전')));
  });

  it('keeps nested microdata out of the article body and publication metadata', () => {
    const nested = `<section itemscope itemtype="https://schema.org/Comment">
      <meta itemprop="datePublished" content="2026-12-28T10:00:00Z">
      <time itemprop="datePublished" datetime="2026-12-29T10:00:00Z">어제</time>
      <p>의견입니다.</p></section>`;
    const page = (byline: string) => `<article itemscope itemtype="https://schema.org/NewsArticle">
      <h1>새 소식</h1>${byline}${item.body}${nested}</article>`;
    expect(emergency(page(`<time datetime="${publishedAt}">오늘</time>`))).toEqual({
      ...article,
      url,
    });
    expect(() => emergency(page(''))).toThrow(/^invalid_content$/);
  });

  it('preserves an event at the publication instant and drops relative modification clocks', () => {
    const text = (
      label: string,
    ) => `<meta property="article:published_time" content="${publishedAt}">
      <article><header><h1>새 소식</h1><time datetime="${publishedAt}">오늘</time>
        <time itemprop="dateModified" datetime="2026-12-20T10:00:00Z">${label}</time></header>
        <p>행사는 <time datetime="${publishedAt}">오전 9시</time>에 시작합니다.</p></article>`;
    expect(emergency(text('1시간 전')).body).toBe('행사는 오전 9시에 시작합니다.');
    expect(emergency(text('2시간 전'))).toEqual(emergency(text('1시간 전')));
    const direct = `<article><h1>새 소식</h1><time datetime="${publishedAt}">오늘</time>
      행사는 <time datetime="${publishedAt}">오전 9시</time>에 시작합니다.</article>`;
    expect(emergency(direct).body).toBe('행사는 오전 9시에 시작합니다.');
  });

  it('excludes duplicate publication clocks by instant and keeps unrelated event timestamps', () => {
    const announcement = (label: string) =>
      emergency(`
      <meta property="article:published_time" content="${publishedAt}">
      <article><h1>새 소식</h1><time datetime="2026-12-15T00:01:02Z">${label}</time>
      <p>마감은 <time datetime="2026-12-20T10:00:00Z">12월 20일</time>입니다.</p></article>`);
    const first = announcement('1시간 전');
    expect(first.body).toBe('마감은 12월 20일입니다.');
    expect(announcement('2시간 전')).toEqual(first);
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

  it('keeps event dates and decoded titles while excluding the publication time', () => {
    const body = '<p>기한은 <time datetime="2026-12-20">12월 20일</time>입니다.</p>';
    const title = '<h1>&lt;ABC&gt; 공지</h1>';
    const expected = {
      url,
      title: '<ABC> 공지',
      body: '기한은 12월 20일입니다.',
      publishedAt: published,
    };
    expect(
      emergency(`<meta property="article:published_time" content="${publishedAt}">
      <article>${title}${body}</article>`),
    ).toEqual(expected);
    expect(
      emergency(`<article>${title}
      <time itemprop="datePublished" datetime="${publishedAt}">오늘</time>${body}</article>`),
    ).toEqual(expected);
    expect(
      emergency(`<article>${title}
      <time datetime="${publishedAt}">오늘</time>${body}</article>`),
    ).toEqual(expected);
  });

  it('ignores unrelated datePublished microdata and accepts document-level publication metadata', () => {
    const other = '2026-11-01T00:00:00Z';
    const related = `<section><meta itemprop="datePublished" content="${other}">
      <time itemprop="datePublished" datetime="${other}"></time></section>`;
    const local = `<time datetime="${publishedAt}">오늘</time>`;
    const story = `<article><h1>새 소식</h1>${local}${item.body}</article>`;
    expect(emergency(related + story)).toEqual({ ...article, url });
    expect(emergency(story + related + related)).toEqual({ ...article, url });
    const undated = story.replace(local, '');
    expect(() => emergency(related + undated)).toThrow(/^invalid_content$/);
    expect(
      emergency(`<head><meta itemprop="datePublished" content="${publishedAt}"></head>${undated}`),
    ).toEqual({ ...article, url });
  });

  it('rejects article cards consisting of headers, lists or a link with no story text', () => {
    const header = `<header><h1>새 소식</h1><time datetime="${publishedAt}">오늘</time>작성자</header>`;
    const link = '<a href="/full">더 읽기</a>';
    for (const body of ['', link, `<ul><li>${link}</li></ul>`, '<h2>헤드라인</h2>']) {
      expect(() => emergency(`<article>${header}${body}</article>`)).toThrow(/^invalid_content$/);
    }
    expect(() =>
      emergency(`<meta property="article:published_time" content="${publishedAt}">
      <article><h1>새 소식</h1><time datetime="${publishedAt}">오늘</time>${link}</article>`),
    ).toThrow(/^invalid_content$/);
    expect(emergency(`<article>${header}<p>본문과 ${link}</p></article>`).body).toContain(
      '본문과 더 읽기',
    );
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
  it('rejects DTDs, custom entities, and malformed XML, without leaking input through errors', () => {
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
      () => rss('<feed>\ud800</feed>'),
    ];
    for (const parse of cases) expect(parse).toThrow(/^invalid_content$/);
  });

  it('charges HTML attributes to the response budget even when the element is hidden', () => {
    const many = Array.from({ length: 20_001 }, (_, index) => 'a' + index).join(' ');
    const story = `<article><h1>소식</h1><time datetime="${publishedAt}"></time>내용</article>`;
    expect(() => emergency(`<aside ${many}></aside>${story}`)).toThrow(/^invalid_content$/);
    // No single entry can be left out to get past the budget of the whole response.
    expect(() => feedOf([item, { ...item, body: `<p ${many}>내용</p>` }])).toThrow(
      /^invalid_content$/,
    );
  });

  it('counts text created inside hidden subtrees and embedded HTML fragments', () => {
    const many = '<b>a</b>'.repeat(10_001);
    const story = `<article><h1>소식</h1><time datetime="${publishedAt}"></time>내용</article>`;
    expect(() => emergency(`<aside>${many}</aside>${story}`)).toThrow(/^invalid_content$/);
    expect(() => feedOf([{ ...item, body: `<div hidden>${many}</div>내용` }])).toThrow(
      /^invalid_content$/,
    );
    expect(emergency(`<aside>${'<b>a</b>'.repeat(9000)}</aside>${story}`).body).toBe('내용');
  });

  it('counts depth and nodes even in ignored content, and limits UTF-8 bytes', () => {
    expect(() => rss('<feed>' + '<x>'.repeat(65) + '</x>'.repeat(65) + '</feed>')).toThrow(
      /^invalid_content$/,
    );
    expect(() => rss('<feed>' + '<x/>'.repeat(20_001) + '</feed>')).toThrow(/^invalid_content$/);
    expect(
      feedOf([item, { ...item, body: '<div>'.repeat(65) + 'text' + '</div>'.repeat(65) }]),
    ).toEqual({ articles: [article], unread: [article.url] });
    expect(feedOf(Array.from({ length: 150 }, () => item)).articles).toHaveLength(150);
    expect(() => feedOf([{ ...item, body: '한'.repeat(350_000) }])).toThrow(/^invalid_content$/);
  });
});
