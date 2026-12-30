import { createHash } from 'node:crypto';
import { type Db, schema } from '@buddha/db';
import { normaliseLink } from '@buddha/shared';

/** Mark just this fixture's evidence as previously collected. Other links are undated. */
export async function datedArticle(db: Db, url = 'https://www.bok.or.kr/portal/main/main.do') {
  const canonicalUrl = normaliseLink(url);
  if (!canonicalUrl) throw new Error('invalid evidence fixture');
  await db
    .insert(schema.collectedItems)
    .values({
      sourceKind: 'admin',
      sourceName: '관리자 입력',
      url,
      canonicalUrl,
      title: '발표 자료',
      excerpt: '발표 요약',
      fingerprint: createHash('sha256').update(url).digest('hex'),
      titleFingerprint: createHash('sha256').update('발표 자료').digest('hex'),
      publishedAt: new Date('2026-09-01T00:00:00Z'),
    })
    .onConflictDoNothing();
}
