import { describe, expect, it } from 'vitest';
import { identifiesOutcome } from './issue-stages.js';

describe('same-question YES and deadline fallback (#442)', () => {
  const title = '한국 시간으로 12월 20일까지 교육부가 수능 연기를 공식 발표할까?';
  it.each([
    '한국 시간으로 12월 20일까지 공식 발표가 있으면 YES.',
    '한국 시간 기준 12월 20일까지 공식적으로 발표하면 YES.',
    '12월 20일(ＫＳＴ)까지 공식 연기 발표가 나올 경우 YES.',
    '사건 기한 내 조건을 충족하면 YES.',
    '마감 시각(2027-12-20 18:30)까지 공식발표가 있으면 YES.',
    '이사회가 대표 사임을 공식 발표하면 YES.',
  ])('ignores timing, boilerplate and unrelated subjects in %s', (condition) => {
    expect(identifiesOutcome(title, condition)).toBe(false);
  });

  it('does not identify an outcome by a shared relative period', () => {
    expect(identifiesOutcome('삼성전자가 7일 내에 10% 오를까?', '7일 내에 10% 오르면 YES.')).toBe(
      false,
    );
    expect(identifiesOutcome('이번 주 삼성전자가 10% 오를까?', '이번 주 10% 오르면 YES.')).toBe(
      false,
    );
  });

  it.each([
    ['12월 국제유가가 80달러를 넘을까?', '12월 국제유가 80달러 초과 시 YES.'],
    ['이상기온이 12월까지 계속될까?', '12월까지 이상기온이 계속되면 YES.'],
    [title, '공식 발표된 수능 일자가 변경되면 YES.'],
    [title, '12월 20일까지 교육부에서 수능 연기를 공식 발표하면 YES.'],
    ['다음 회의에서 기준금리가 3% 이상일까?', '기준금리를 3% 이상으로 결정하면 YES.'],
    ['ＫＯＳＰＩ가 2500을 넘을까?', 'kospi 종가가 2500을 넘으면 YES.'],
  ])('recognizes a named subject of %s', (question, condition) => {
    expect(identifiesOutcome(question, condition)).toBe(true);
  });
});
