import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_CATEGORIES_KEY } from '@/hooks/use-admin-categories';
import { ADMIN_INTEREST_KEYWORDS_KEY, ADMIN_SOURCES_KEY } from '@/hooks/use-admin-collection';
import { type AdminAllowedSource } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import { AdminInterestKeywords } from '../interest-keywords/admin-interest-keywords';
import { AdminSources } from './admin-sources';

const source: AdminAllowedSource = {
  id: 1,
  name: '공식 자료',
  domain: 'example.org',
  kind: 'official',
  feedUrl: 'https://example.org/news',
  category: null,
  nightCollection: true,
  expectedIntervalMinutes: 60,
  enabled: true,
  suggested: false,
  lastRun: null,
  collection: 'collected',
  updatedAt: '2026-12-15T00:00:00.000Z',
  updatedBy: { id: 'admin', nickname: '담당자' },
};

function draw(rows: AdminAllowedSource[]) {
  return renderWithQueries(<AdminSources />, [
    [ADMIN_CATEGORIES_KEY, []],
    [ADMIN_SOURCES_KEY, rows],
  ]);
}

describe('scheduled collection guidance (#438)', () => {
  it('distinguishes the two KST schedules from a source’s publishing interval', () => {
    const html = draw([]);
    const hint = byTestId(html, 'admin-sources-hint')?.text;
    expect(hint).toContain('KST');
    expect(hint).toContain('08:00부터 23:00까지 15분마다');
    expect(hint).toContain('00:00부터 07:00까지는 매시 정각');
    expect(hint).toContain('야간 보관을 켠 공식 기관의 자료만 저장');
    expect(hint).toContain('당직 관리자가 있는 주요 일정');
    expect(hint).toContain('새 글이 없으면 관리자에게 알립니다');
    expect(hint).toContain('나머지 글은 최신 100건까지 저장합니다');
    expect(byTestId(html, 'source-form-form-new')?.text).toContain(copy.adminSourceIntervalHint);
  });

  it('shows overnight eligibility only for opted-in official sources, even when a wire opts in', () => {
    const html = draw([
      source,
      { ...source, id: 2, nightCollection: false },
      { ...source, id: 3, kind: 'wire' },
    ]);
    expect(byTestId(html, 'admin-source-interval-1')?.text).toContain(copy.adminSourceNightOn);
    for (const id of [2, 3]) {
      expect(byTestId(html, `admin-source-interval-${id}`)?.text).toContain(
        copy.adminSourceNightOff,
      );
    }
    expect(byTestId(html, 'admin-sources-hint')?.text).toContain(
      '통신사 RSS는 야간 보관을 켜도 제외',
    );
  });

  it('shows the last reading with the entries it left out, or why there are none', () => {
    const at = '2027-01-06T03:00:00.000Z';
    const run = { at, status: 'succeeded', failure: null, itemCount: 12, skippedCount: 0 } as const;
    const html = draw([
      source,
      { ...source, id: 2, lastRun: run },
      { ...source, id: 3, lastRun: { ...run, skippedCount: 3 } },
      {
        ...source,
        id: 4,
        lastRun: { ...run, status: 'failed', failure: 'invalid_content', itemCount: 0 },
      },
      {
        ...source,
        id: 5,
        lastRun: { ...run, status: 'disabled', failure: 'missing_key', itemCount: 0 },
      },
    ]);
    const shown = (id: number) => byTestId(html, `admin-source-run-${String(id)}`)?.text;
    expect(shown(1)).toBe('마지막 수집: 아직 없음');
    expect(shown(2)).toMatch(/^마지막 수집: 2027.*12:00.* · 읽은 글 12건$/);
    expect(shown(3)).toContain(' · 읽은 글 12건 · 건너뜀 3건');
    expect(shown(4)).toContain(' · 실패(쓸 수 있는 글이 없는 응답)');
    expect(shown(5)).toContain(' · 읽지 않음(인증 키 설정 없음)');
  });

  it('shows the ID and exact-address requirement for key templates without asking for a secret', () => {
    const html = draw([
      source,
      { ...source, id: 7, feedUrl: 'https://example.org/api?serviceKey={key}' },
    ]);
    const form = byTestId(html, 'source-form-form-new')?.text;
    expect(form).toContain('인증 키나 비밀번호는 입력하지 마세요');
    expect(form).toContain('HTTPS');
    expect(form).toContain('{key}');
    expect(form).toContain(copy.adminSourceKeyBinding);
    expect(byTestId(html, 'admin-source-key-1')).toBeUndefined();
    expect(byTestId(html, 'admin-source-id-1')?.text).toBe('출처 ID 1');
    const key = byTestId(html, 'admin-source-key-7')?.text;
    expect(key).toContain('출처 ID 7');
    expect(key).toContain('수집 주소 전체');
    expect(key).toContain('키가 없거나 설정이 다르면 이 출처는 건너뜁니다');
  });

  it('explains that general collection counts matches and keeps unmatched articles too', () => {
    const html = renderWithQueries(<AdminInterestKeywords />, [
      [ADMIN_CATEGORIES_KEY, []],
      [ADMIN_INTEREST_KEYWORDS_KEY, []],
    ]);
    const hint = byTestId(html, 'admin-keywords-hint')?.text;
    expect(hint).toContain('일반 수집 때 제목과 본문');
    expect(hint).toContain('일치하는 글 수를 셉니다');
    expect(hint).toContain('키워드가 없는 글도 저장');
    expect(hint).toContain('야간 보관 때는 키워드를 찾지 않습니다');
  });
});
