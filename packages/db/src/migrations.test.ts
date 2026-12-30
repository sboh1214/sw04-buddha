import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { migrationsFolder } from './migrator.js';

/**
 * The migrations as the migrator and drizzle-kit read them. Reads files only: no database is
 * needed.
 *
 * drizzle-orm's Postgres migrator (0.45) looks only at the NEWEST row of
 * `drizzle.__drizzle_migrations` and applies a journal entry only when its `when` (the folder's
 * millis) is later than that row's `created_at`; it compares no hash or tag. So an entry whose
 * `when` is not above every earlier one is skipped without a word on a database that already
 * applied the earlier ones, while a fresh database (CI) applies it and passes. That happens when a
 * stacked PR's migration is renumbered behind one generated later and its `when` is left as it was.
 */

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

const journal = JSON.parse(
  readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
) as { entries: JournalEntry[] };

const sqlFiles = (folder: string) =>
  readdirSync(folder)
    .filter((file) => file.endsWith('.sql'))
    .sort();

describe('the migrations', () => {
  it('are numbered 0, 1, 2… in the journal, one file for each entry and no other', () => {
    journal.entries.forEach((entry, position) => {
      expect(entry.idx).toBe(position);
      expect(entry.tag.startsWith(`${String(position).padStart(4, '0')}_`), entry.tag).toBe(true);
    });
    expect(sqlFiles(migrationsFolder)).toEqual(journal.entries.map((entry) => `${entry.tag}.sql`));
  });

  it('have every `when` later than the one before, or the migrator would skip the entry', () => {
    for (let position = 1; position < journal.entries.length; position += 1) {
      const before = journal.entries[position - 1]!;
      const entry = journal.entries[position]!;
      expect(
        entry.when > before.when,
        `${entry.tag} (${String(entry.when)}) must be later than ${before.tag} (${String(before.when)})`,
      ).toBe(true);
    }
  });

  it('hold the whole schema: `drizzle-kit generate` finds no difference', () => {
    const packageRoot = fileURLToPath(new URL('..', import.meta.url));
    // On a copy, so a difference writes its migration there. `--out` is read from the package root.
    const copy = mkdtempSync(join(tmpdir(), 'buddha-drizzle-'));
    try {
      cpSync(migrationsFolder, copy, { recursive: true });
      const { status, stdout, stderr } = spawnSync(
        join(packageRoot, 'node_modules', '.bin', 'drizzle-kit'),
        [
          'generate',
          '--dialect=postgresql',
          '--casing=snake_case',
          '--schema=./src/schema/index.ts',
          `--out=${relative(packageRoot, copy)}`,
        ],
        { cwd: packageRoot, encoding: 'utf8', timeout: 60_000 },
      );
      expect(status, stderr).toBe(0);
      expect(stdout).toContain('No schema changes');
      expect(sqlFiles(copy)).toEqual(sqlFiles(migrationsFolder));
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }, 90_000);
});
