import { describe, expect, it } from 'vitest';
import { createUrgentIssueBodySchema } from './issue-triage.js';

describe('urgent collection input (#443)', () => {
  const expectedAccountId = 'actor';
  it.each(['https://journal.example/뉴스?id=17', 'http://outside.example/report'])(
    'allows an external article for the safe collector (%s)',
    (input) => {
      const parsed = createUrgentIssueBodySchema.parse({
        kind: 'link',
        input: '  ' + input + '  ',
        expectedAccountId,
      });
      expect(parsed.input).toBe(input);
    },
  );
  it.each([
    'https://news.example/?%73ignature=example',
    'https://news.example/?sessionid=s',
    'https://news.example/?auth=s',
    'file:///tmp/page',
    'https://journal.example/?apikey=example',
    'https://journal.example/?apikey={key}',
    'https://journal.example/{key}/',
    'https://journal.example/#secret',
    'https://user:pass@journal.example/',
    'https://journal.example/\u0000test',
    'https://journal.example/\u200Btext',
  ])('rejects credentials, fragments and invalid link text (%s)', (input) => {
    expect(
      createUrgentIssueBodySchema.safeParse({ kind: 'link', input, expectedAccountId }).success,
    ).toBe(false);
  });
  it.each([
    '',
    '1',
    '가'.repeat(101),
    '010-1234-5678',
    'agent@example.org',
    'https://example.com',
    'token=example',
    '\u200b보도',
    '소식\n모음',
  ])('rejects unsuitable keyword text (%s)', (input) => {
    expect(
      createUrgentIssueBodySchema.safeParse({ kind: 'keyword', input, expectedAccountId }).success,
    ).toBe(false);
  });
});
