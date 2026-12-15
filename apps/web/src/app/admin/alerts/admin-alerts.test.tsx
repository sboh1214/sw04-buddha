import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_ALERTS_KEY } from '@/hooks/use-admin-alerts';
import type { AdminAlert } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import { AdminAlerts } from './admin-alerts';

const marketId = 'd0733888-f322-45a3-9ca0-4d8f0e16a58d';
const watch: AdminAlert = {
  id: '00000000-0000-4000-8000-000000000001',
  type: 'reconciliation_watch',
  eventKey: 'market:test:audit:37',
  urgency: 'urgent',
  createdAt: '2026-12-16T00:00:00.000Z',
  params: {
    marketId: marketId.toUpperCase(),
    resultId: '37',
    cause: 'asset_mismatch',
    automaticPause: true,
  },
  deliveries: [],
};

function render(alert: AdminAlert) {
  return renderWithQueries(<AdminAlerts />, [
    [ADMIN_ALERTS_KEY, { pages: [{ items: [alert], nextCursor: null }], pageParams: [undefined] }],
  ]);
}

describe('reconciliation watch (#423)', () => {
  it.each([
    ['asset_mismatch', '자산·담보 불일치'],
    ['post_close_fill', '거래 마감 후 체결'],
    ['duplicate_payout', '중복 지급'],
    ['duplicate_active_strategy', '마켓메이커 전략 중복 실행'],
  ])('names %s, its result and only the affected market', (cause, label) => {
    const html = render({
      ...watch,
      params: { ...watch.params, cause, privateNote: 'hidden-source' },
    });
    expect(byTestId(html, 'admin-alert-type')?.text).toBe(label);
    expect(byTestId(html, 'admin-alert-urgency')?.text).toBe('긴급');
    const body = byTestId(html, 'admin-alert-reconciliation')?.text;
    expect(body).toContain(copy.adminAlertsAutomaticPause);
    expect(body).toContain('대사 결과 번호 37');
    expect(byTestId(html, 'admin-alert-reconciliation-market')?.attributes.href).toBe(
      '/admin/markets/' + marketId,
    );
    expect(byTestId(html, 'admin-alert-no-deliveries')?.text).toBe(copy.adminAlertsNoDeliveries);
    expect(html).not.toContain('hidden-source');
  });

  it('distinguishes no new pause from the current market state and retains delivery results', () => {
    const html = render({
      ...watch,
      params: { ...watch.params, automaticPause: false },
      deliveries: [
        {
          recipient: { id: 'admin', nickname: '관리자' },
          channel: 'sms',
          status: 'not_sent',
          reason: 'channel_off',
          attempts: 0,
          finishedAt: watch.createdAt,
        },
      ],
    });
    expect(html).toContain(copy.adminAlertsNoNewPause);
    expect(html).not.toContain(copy.adminAlertsAutomaticPause);
    expect(byTestId(html, 'admin-alert-status')?.text).toBe('보내지 않음 · 발송 꺼짐');
    expect(byTestId(html, 'admin-alert-channel')?.text).toBe('SMS');
  });

  it('does not trust malformed fields, other alert types or arbitrary URLs', () => {
    for (const id of ['../issues', 'https://example.org', null, 3]) {
      const html = render({
        ...watch,
        params: { marketId: id, cause: 'toString', automaticPause: 'false', resultId: 'invalid' },
      });
      expect(byTestId(html, 'admin-alert-type')?.text).toBe(copy.adminAlertsReconciliation);
      expect(byTestId(html, 'admin-alert-reconciliation-market')).toBeUndefined();
      expect(html).not.toContain(copy.adminAlertsAutomaticPause);
      expect(html).not.toContain(copy.adminAlertsNoNewPause);
      expect(html).not.toContain('invalid');
    }
    const other = render({ ...watch, type: 'unrelated' });
    expect(byTestId(other, 'admin-alert-reconciliation')).toBeUndefined();
    expect(byTestId(other, 'admin-alert-params')?.text).toContain('resultId: 37');
  });
});
