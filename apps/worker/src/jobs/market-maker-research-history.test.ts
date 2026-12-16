import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const folders = [
  '71-economic-simulation',
  '131-service-scenarios',
  '332-regrant-simulation',
  '333-launch-value-rerun',
];

function files(folder: string): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((item) => {
    const path = `${folder}/${item.name}`;
    if (item.name === '.DS_Store') return [];
    return item.isDirectory() ? files(path) : [path];
  });
}

// Frozen at 6266bc52fb. This reads raw bytes, including gzip receipts.
// Never regenerate the old models or golden trace to satisfy this test.
it('keeps historical research and the unmarked-market trace byte-identical (#430)', () => {
  const expected = JSON.parse(
    readFileSync(join(root, 'docs/research/430-market-maker-policy/history-sha256.json'), 'utf8'),
  ) as Record<string, string>;
  expect(Object.keys(expected).filter((path) => path.startsWith('docs/research/'))).toHaveLength(
    35,
  );
  const actual = folders.flatMap((name) => files(`docs/research/${name}`));
  actual.push('apps/worker/src/jobs/market-maker-same-behaviour.golden.json');
  expect(actual.sort()).toEqual(Object.keys(expected).sort());
  for (const file of actual) {
    expect(
      createHash('sha256')
        .update(readFileSync(join(root, file)))
        .digest('hex'),
      file,
    ).toBe(expected[file]);
  }
});
