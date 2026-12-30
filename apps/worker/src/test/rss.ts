export type FeedEntry = { url: string; title: string; body: string; publishedAt: string };

const xml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** What a feed with these entries answers, as RSS. */
export function rssOf(entries: FeedEntry[]) {
  const items = entries.map(
    ({ url, title, body, publishedAt }) =>
      `<item><title>${xml(title)}</title><link>${xml(url)}</link>` +
      `<description>${xml(body)}</description><pubDate>${publishedAt}</pubDate></item>`,
  );
  return {
    contentType: 'application/rss+xml',
    text: `<rss><channel>${items.join('')}</channel></rss>`,
  };
}
