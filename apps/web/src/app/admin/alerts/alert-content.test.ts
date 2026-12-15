import {
  ADMIN_ALERT_CHANNELS,
  ADMIN_ALERT_DELIVERY_STATUSES,
  ADMIN_ALERT_NOT_SENT_REASONS,
  ADMIN_ALERT_URGENCIES,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import {
  adminAlertAttemptsText,
  adminAlertChannelLabel,
  adminAlertParamLines,
  adminAlertStatusPalette,
  adminAlertStatusText,
  adminAlertUrgencyLabel,
  draftReviewAlertLink,
} from './alert-content';

describe('관리자 알림 in words (#397, ADR-0218)', () => {
  it('links only the two review alert types and canonical market IDs to the admin screen (#444)', () => {
    const marketId = 'd0733888-f322-45a3-9ca0-4d8f0e16a58d';
    const params = { marketId: marketId.toUpperCase(), runId: 'run', issueId: 'issue' };
    for (const type of ['draft_review_ready', 'draft_review_reminder']) {
      expect(draftReviewAlertLink({ type, params })?.href).toBe(
        '/admin/markets/reviews/' + marketId,
      );
      for (const id of ['https://example.org', '../issues', null, 7]) {
        expect(draftReviewAlertLink({ type, params: { marketId: id } })).toBeNull();
      }
    }
    expect(draftReviewAlertLink({ type: 'unrelated', params })).toBeNull();
  });
  it('names the urgencies and the channels as M15-Q5 does', () => {
    expect(ADMIN_ALERT_URGENCIES.map(adminAlertUrgencyLabel)).toEqual(['긴급', '정기']);
    expect(ADMIN_ALERT_CHANNELS.map(adminAlertChannelLabel)).toEqual(['SMS', '이메일']);
  });

  it('says each result, and why one was not sent', () => {
    expect(
      ADMIN_ALERT_DELIVERY_STATUSES.map((status) => adminAlertStatusText({ status, reason: null })),
    ).toEqual(['대기', '보내는 중', '보냄', '보내지 않음', '실패', '확인 안 됨']);
    expect(
      ADMIN_ALERT_NOT_SENT_REASONS.map((reason) =>
        adminAlertStatusText({ status: 'not_sent', reason }),
      ),
    ).toEqual([
      '보내지 않음 · 발송 꺼짐',
      '보내지 않음 · 관리자 아님',
      '보내지 않음 · 필수 동의 없음',
      '보내지 않음 · 확인된 연락처 없음',
      '보내지 않음 · 하루 SMS 한도',
      '보내지 않음 · 검토 시작 또는 대기 종료',
    ]);
    expect(adminAlertStatusPalette('sent')).toBe('green');
    expect(adminAlertStatusPalette('failed')).toBe('red');
    expect(adminAlertStatusPalette('not_sent')).toBe('gray');
  });

  it('counts the attempts only once one was made, and lists the parameters as written', () => {
    expect(adminAlertAttemptsText(0)).toBeNull();
    expect(adminAlertAttemptsText(2)).toBe('시도 2회');
    expect(adminAlertParamLines({ marketCount: 3, run: 'a', ok: true, none: null })).toEqual([
      'marketCount: 3',
      'run: a',
      'ok: true',
      'none: null',
    ]);
  });
});
