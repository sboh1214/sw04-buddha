import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SEED_DRAFT_PAYLOAD, isSeedDraftEvent, type SeedDraftEventFields } from './seed-drafts.js';

/**
 * 시드 초안 (ADR-0227): how one is told — its status event the seed's own insert of a draft — and
 * who writes such an event. seed-display.test.ts has the rows: which drafts the bulk tool takes.
 */

const event = (fields: Partial<SeedDraftEventFields>): SeedDraftEventFields => ({
  type: 'created',
  fromStatus: null,
  toStatus: 'draft',
  payload: { ...SEED_DRAFT_PAYLOAD },
  ...fields,
});

describe('the seed status event (ADR-0227)', () => {
  it('is the seed created into a draft', () => {
    expect(SEED_DRAFT_PAYLOAD).toEqual({ source: 'seed' });
    expect(isSeedDraftEvent(event({}))).toBe(true);
  });

  it('is no other event: the API create, a generated draft and the later moves', () => {
    const others: SeedDraftEventFields[] = [
      event({ payload: { slug: 'admin-made', title: '운영자 시장' } }),
      // A generated draft (ADR-0246): its payload has no `source` of its own.
      event({ payload: { runId: 'run', issueId: 'issue', primarySource: { name: 'seed' } } }),
      event({ payload: null }),
      event({ payload: { source: 'job' } }),
      event({ payload: { source: 'SEED' } }),
      event({ toStatus: 'scheduled' }),
      event({ fromStatus: 'draft' }),
      event({ type: 'submitted', fromStatus: 'draft', toStatus: 'review' }),
      event({
        type: 'reverted',
        fromStatus: 'scheduled',
        payload: { approvalId: 'a', reason: '규칙을 고친다', source: 'seed' },
      }),
    ];
    for (const other of others) expect(isSeedDraftEvent(other), JSON.stringify(other)).toBe(false);
  });
});

/**
 * The writers of a market's first event: `created` into a draft alone, by the admin create, the
 * generation, the series and the seed — so `isSeedDraftEvent` cannot match a row another writer left.
 */
describe('the writers of the created event (ADR-0227)', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  function sources(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.next', '.turbo', 'coverage'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...sources(path));
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
    }
    return out;
  }
  const files = ['apps/api/src', 'apps/worker/src', 'packages/db/src']
    .flatMap((dir) => sources(join(root, dir)))
    .filter((path) => !path.includes(`${join('packages', 'db', 'src', 'test')}${sep}`));
  const writing = (pattern: RegExp) =>
    files
      .filter((path) => pattern.test(readFileSync(path, 'utf8')))
      .map((path) => relative(root, path).split('\\').join('/'))
      .sort();

  const generation = 'packages/db/src/draft-settlement.ts';
  const seriesDraft = 'packages/db/src/series-draft.ts';
  const draftWriters = [
    'apps/api/src/markets/market-admin.service.ts',
    generation,
    'packages/db/src/seed-display.ts',
    'packages/db/src/seed.ts',
    seriesDraft,
  ];

  it('writes created in admin create, generation and seed', () => {
    expect(writing(/type: 'created'/)).toEqual(draftWriters);
  });

  it('inserts no market SCHEDULED (ADR-0227, ADR-0246)', () => {
    expect(writing(/toStatus: 'scheduled'/)).toEqual([]);
    expect(writing(/toStatus: 'draft'/)).toEqual(draftWriters);
  });

  it.each([generation, seriesDraft])(
    'links one generated draft to its own non-seed event in %s',
    (file) => {
      const source = readFileSync(join(root, file), 'utf8');
      const writes = source.match(/\.(?:insert|update|delete)\((?:markets|marketEvents)\)[^;]*;/g);
      expect(writes).toHaveLength(3);
      const [draft, created, link] = writes!;
      expect(draft).toContain('.insert(markets)');
      expect(draft).toContain("status: 'draft'");
      expect(draft).toContain('openAt: null');
      expect(draft).toContain('createdBy: actor');
      expect(created).toContain('.insert(marketEvents)');
      expect(created).toContain("type: 'created'");
      expect(created).toContain("toStatus: 'draft'");
      expect(created).toContain('actorId: actor');
      if (file === generation) {
        expect(created).toContain('issueId: attempt.issueId');
        expect(created).toContain('runId,');
      } else {
        expect(created).toContain('seriesId: row.id');
        expect(created).toContain('occurrenceId: period.id');
        expect(created).toContain('ruleVersion: period.ruleVersion');
      }
      expect(created).not.toMatch(/\bsource\b|SEED_DRAFT_PAYLOAD/);
      expect(link).toContain('.update(markets)');
      expect(link).toContain('statusEventId: event!.id');
      expect(link).toContain('.where(eq(markets.id, marketId))');
      expect(link).not.toMatch(/\bstatus\s*:/);
    },
  );
});
