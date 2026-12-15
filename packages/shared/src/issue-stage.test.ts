import { describe, expect, it } from 'vitest';
import { isOfficialAnnouncementQuestion } from './issue-stage.js';

const draft = {
  title: '11월 11일까지 교육부가 수능 연기를 공식 발표할까?',
  yesCondition: '2027년 11월 11일 18시 30분까지 교육부가 수능 연기를 공식 발표하면 YES.',
  eventDeadline: '2027-11-11T09:30:00.000Z',
};

describe('official announcement wording for issues under consideration (#442)', () => {
  it('asks whether the postponement will be announced by the deadline (§3.2)', () => {
    expect(isOfficialAnnouncementQuestion(draft)).toBe(true);
    expect(
      isOfficialAnnouncementQuestion({
        title: '수능 공식 연기 발표가 2027-11-11 18:30까지 있을까?',
        yesCondition: '11월11일까지 수능 공식연기발표가 있으면 YES',
        eventDeadline: new Date(draft.eventDeadline),
      }),
    ).toBe(true);
  });

  it('permits the announcing authority to publish its decision by press release', () => {
    const text = '11월 11일까지 교육부가 보도자료로 수능 연기를 공식 발표';
    expect(
      isOfficialAnnouncementQuestion({
        ...draft,
        title: text + '할까?',
        yesCondition: text + '하면 YES.',
      }),
    ).toBe(true);
  });

  it('uses the Korean calendar day even across a year boundary', () => {
    expect(
      isOfficialAnnouncementQuestion({
        title: '1월 1일까지 대표 사임이 공식 발표될까?',
        yesCondition: '2028년 1월 1일 0시까지 대표 사임이 공식 발표되면 YES.',
        eventDeadline: '2027-12-31T15:00:00Z',
      }),
    ).toBe(true);
  });

  it('allows an explicit KST qualifier and a subject before the deadline', () => {
    expect(
      isOfficialAnnouncementQuestion({
        ...draft,
        title: '교육부가 한국 시간(KST) 기준으로 2027년 11월 11일까지 수능 연기를 공식 발표할까?',
        yesCondition: '수능 공식 연기 발표가 KST 기준 2027-11-11 18:30까지 있으면 YES.',
      }),
    ).toBe(true);
  });

  it.each([
    '2028년도 11월 11일까지',
    '2028년 말 11월 11일까지',
    '내년 11월 11일까지',
    'UTC 기준 11월 11일 18시 30분까지',
    '미국 동부 시간으로 11월 11일까지',
    '18:31 기준 11월 11일까지',
    '11월 11일 18:30까지(GMT)',
  ])('does not discard extra deadline qualifiers in either field (%s)', (when) => {
    const event = when + ' 교육부가 수능 연기를 공식 발표';
    expect(isOfficialAnnouncementQuestion({ ...draft, title: event + '할까?' })).toBe(false);
    expect(isOfficialAnnouncementQuestion({ ...draft, yesCondition: event + '하면 YES.' })).toBe(
      false,
    );
  });

  it.each([
    '11월 11일까지 수능이 연기될까?',
    '11월 11일까지 수능 연기 공식 발표 기사가 나올까?',
    '11월 11일까지 교육부가 수능 연기 가능성을 공식 발표할까?',
    '11월 11일까지 교육부가 수능 연기설을 공식 발표할까?',
    '11월 11일까지 수능 연기가 내부 결정될까?',
    '11월 11일까지 수능 연기를 비공식 발표할까?',
    '11월 11일까지 이미 확정된 수능 연기를 공식 발표할까?',
    '11월 11일까지 수능 연기가 공식 발표됐을까?',
    '11월 11일까지 수능 연기 공식 발표',
    '교육부가 수능 연기를 공식 발표할까?',
    '2028년 11월 11일까지 교육부가 수능 연기를 공식 발표할까?',
    '11월 11일 18시까지 교육부가 수능 연기를 공식 발표할까?',
  ])('rejects the title "%s" even with a valid YES rule', (title) => {
    expect(isOfficialAnnouncementQuestion({ ...draft, title })).toBe(false);
  });

  it.each([
    '11월 11일까지 수능 연기 관련 공식 발표를 언론이 보도하면 YES.',
    '11월 11일까지 교육부가 수능 연기를 결정하면 YES.',
    '11월 11일까지 수능 공식 연기 발표가 없으면 YES.',
    '11월 11일까지 수능 연기가 공식 발표되면 NO.',
    '교육부가 수능 연기를 공식 발표하면 YES.',
    '11월 10일까지 수능 공식 연기 발표가 있으면 YES.',
    '11월 11일 18:31까지 수능 공식 연기 발표가 있으면 YES.',
  ])('rejects the YES rule "%s" even with a valid title', (yesCondition) => {
    expect(isOfficialAnnouncementQuestion({ ...draft, yesCondition })).toBe(false);
  });

  it.each([null, 'invalid', '2027-11-11T18:30:00', new Date(NaN)])(
    'rejects an invalid or timezone-free deadline %s',
    (eventDeadline) => {
      expect(isOfficialAnnouncementQuestion({ ...draft, eventDeadline })).toBe(false);
    },
  );
});
