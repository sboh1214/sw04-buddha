import { createHash } from 'node:crypto';

// Shared by the complete market form and global setup. A spec can supply other, undated links.
export const E2E_BACKGROUND_URL = 'https://example.com/e2e-background';

export function datedMarketEvidence() {
  const title = '자동화 시험용 발표';
  const excerpt = '시험용 발표 자료입니다.';
  return {
    sourceKind: 'admin',
    sourceName: '관리자 입력',
    url: E2E_BACKGROUND_URL,
    canonicalUrl: E2E_BACKGROUND_URL,
    title,
    titleFingerprint: createHash('sha256').update(title).digest('hex'),
    excerpt,
    fingerprint: createHash('sha256')
      .update(excerpt + ' 발행 시각이 있는 근거 자료입니다.')
      .digest('hex'),
    publishedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}
