import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import NotFound, { metadata } from './not-found';

describe('the not-found page', () => {
  it('says in Korean that the page is not there, names nothing hidden and leads to 시장 탐색', () => {
    const html = renderWithQueries(<NotFound />);
    // The e2e specs find the page by the number in its heading.
    expect(byTagName(html, 'h2').map((heading) => heading.text)).toEqual([
      '페이지를 찾을 수 없습니다 (404)',
    ]);
    expect(byTestId(html, 'not-found')?.text).toContain(copy.notFoundBody);
    const [link, ...others] = byTagName(html, 'a');
    expect(others).toEqual([]);
    expect(link).toMatchObject({ attributes: { href: '/' }, text: copy.navExplore });
  });

  it('titles the document itself, over the title of the route that threw', () => {
    const [title] = byTagName(renderWithQueries(<NotFound />), 'title');
    expect(title?.text).toBe('페이지를 찾을 수 없습니다 (404) | buddha');
    expect(metadata.title).toBe(title?.text);
  });
});
