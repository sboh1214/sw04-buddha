import type { APIResponse } from '@playwright/test';
import type { AdminAlert } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  adminAccount,
  expect,
  mailMessageIds,
  mailText,
  signIn,
  smsMessageIds,
  test,
} from './helpers';
import { notificationFixture } from './notification-fixture';

/**
 * 관리자 알림 발송함과 전달 기록 (#397, ADR-0218): an alert written to the outbox from a process of
 * its own — as a worker job writes one (the fixture's child, buddha_app) — goes out through the
 * API's one dispatcher with the development senders: a regular alert as one mail to each admin
 * however often its event key is written, an urgent one as a text to the named admin's verified
 * number only. The admin screen lists each with its delivery records, and no number or address.
 * The admins are shared by the workers and the e2e database may hold others, so a test
 * reads its own alert by its event key and its own admins' records only. The global setup turned
 * the sending on (`ensureAdminAlertsOn`).
 */

const ALERTS = '/api/v1/admin/alerts';
/** The admins' numbers, as the fixtures verify them (helpers.ts SEED_ADMIN, OTHER_ADMIN). */
const SEED_ADMIN_PHONE = '01000000000';
const OTHER_ADMIN_PHONE = '01000000001';
/** Longer than one dispatcher pass (ADMIN_ALERT_TIMING.dispatchIntervalMs, 5 s), with room. */
const DISPATCH_MS = 30_000;

async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  if (!response.ok()) throw new Error(`${response.url()} -> ${String(response.status())} ${body}`);
  return (JSON.parse(body) as { data: T }).data;
}

const uniqueKey = (label: string) =>
  `e2e:${label}:${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;

/** The ids of the messages in `ids` that are not in `seen`. */
const fresh = (ids: readonly string[], seen: readonly string[]) =>
  ids.filter((id) => !seen.includes(id));

test.describe('관리자 알림 (#397)', () => {
  test('워커처럼 넣은 정기 알림은 관리자마다 이메일 한 통으로 가고, 같은 사건 키를 다시 넣어도 다시 가지 않으며, 관리자 화면에 보냄으로 남는다', async ({
    page,
    admin,
  }) => {
    const me = await dataOf<{ id: string }>(await admin.get('/api/v1/me'));
    const eventKey = uniqueKey('regular');
    /** The alerts the seed admin's records say were mailed to it. */
    const mailedAlerts = async () =>
      (await dataOf<AdminAlert[]>(await admin.get(`${ALERTS}?limit=50`)))
        .filter(({ deliveries }) =>
          deliveries.some(
            ({ recipient, channel, status }) =>
              recipient.id === me.id && channel === 'email' && status === 'sent',
          ),
        )
        .map(({ id }) => id);
    const mailed = await mailedAlerts();
    const seen = await mailMessageIds(adminAccount.email);
    let alertId = '';
    const fixture = await notificationFixture();
    try {
      const first = await fixture.adminAlert({
        type: 'e2e_admin_alert',
        eventKey,
        urgency: 'regular',
      });
      expect(first.created).toBe(true);
      alertId = first.alertId;
      // Every admin by default: the seed admin among them.
      expect(first.delivered).toContain(me.id);
      const again = await fixture.adminAlert({
        type: 'e2e_admin_alert',
        eventKey,
        urgency: 'regular',
      });
      expect(again).toMatchObject({ alertId, created: false, delivered: [] });
      expect(again.duplicate).toContain(me.id);
    } finally {
      await fixture.close();
    }

    // The dispatcher sends it within a pass: one mail to the admin, pointing at the list. A mail
    // names no alert, and the worker writes alerts of its own meanwhile, so the new mails are
    // counted against the alerts recorded as mailed.
    const sentSince = async () => {
      const alerts = fresh(await mailedAlerts(), mailed);
      const mails = fresh(await mailMessageIds(adminAccount.email), seen);
      return { own: alerts.includes(alertId), unrecorded: mails.length - alerts.length };
    };
    const once = { own: true, unrecorded: 0 };
    await expect.poll(sentSince, { timeout: DISPATCH_MS }).toEqual(once);
    const [mailId] = fresh(await mailMessageIds(adminAccount.email), seen);
    const text = await mailText(mailId!);
    expect(text).toContain('관리자 화면의 관리자 알림 목록에 새 알림이 있습니다.');
    expect(text).toMatch(/확인하기: https?:\/\/\S+\/admin\/alerts/);

    // The admin reaches the list from the menu: the alert, its urgency, and its record 보냄.
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/markets');
    await page
      .getByTestId('admin-nav')
      .getByRole('link', { name: copy.adminAlerts, exact: true })
      .click();
    await expect(page).toHaveURL('/admin/alerts');
    await expect(page.getByTestId('admin-alerts')).toContainText(copy.adminAlertsIntro);
    const row = page.getByTestId(`admin-alert-${eventKey}`);
    await expect(row.getByTestId('admin-alert-urgency')).toHaveText(copy.adminAlertsRegular);
    await expect(row.getByTestId('admin-alert-type')).toHaveText('e2e_admin_alert');
    const mine = row.getByTestId(`admin-alert-delivery-${me.id}`);
    await expect(mine.getByTestId('admin-alert-channel')).toHaveText(copy.adminAlertsChannelEmail);
    await expect(mine.getByTestId('admin-alert-status')).toHaveText(copy.adminAlertsStatusSent);
    await expect(mine.getByTestId('admin-alert-attempts')).toHaveText('시도 1회');
    await expect(row).not.toContainText(adminAccount.email);

    // A later pass sends it no more: still the one mail (인수 조건 1).
    await page.waitForTimeout(6_000);
    await expect.poll(sentSince, { timeout: DISPATCH_MS }).toEqual(once);
  });

  test('지정한 관리자 한 명에게만 긴급 알림이 확인된 번호로 문자로 가고, 전달 기록은 하나다', async ({
    admin,
    otherAdmin,
  }) => {
    const other = await dataOf<{ id: string }>(await otherAdmin.get('/api/v1/me'));
    const eventKey = uniqueKey('urgent');
    const seenOther = await smsMessageIds(OTHER_ADMIN_PHONE);
    const fixture = await notificationFixture();
    const written = await fixture
      .adminAlert({ type: 'e2e_admin_alert', eventKey, urgency: 'urgent', recipients: [other.id] })
      .finally(() => fixture.close());
    expect(written.delivered).toEqual([other.id]);

    await expect
      .poll(async () => fresh(await smsMessageIds(OTHER_ADMIN_PHONE), seenOther).length, {
        timeout: DISPATCH_MS,
      })
      .toBe(1);
    const [textId] = fresh(await smsMessageIds(OTHER_ADMIN_PHONE), seenOther);
    expect(await mailText(textId!)).toContain(
      '[buddha] 긴급 관리자 알림이 있습니다. 관리자 화면에서 확인해 주세요.',
    );

    // One record, the named admin's, 보냄 by SMS — and neither number nor address in the answer.
    const response = await admin.get(`${ALERTS}?limit=50`);
    const body = await response.text();
    const listed = (JSON.parse(body) as { data: AdminAlert[] }).data.find(
      (alert) => alert.id === written.alertId,
    );
    expect(listed).toMatchObject({ eventKey, urgency: 'urgent' });
    expect(listed!.deliveries).toHaveLength(1);
    expect(listed!.deliveries[0]).toMatchObject({
      recipient: { id: other.id },
      channel: 'sms',
      status: 'sent',
      reason: null,
      attempts: 1,
    });
    expect(body).not.toContain(OTHER_ADMIN_PHONE);
    expect(body).not.toContain(SEED_ADMIN_PHONE);
    expect(body).not.toContain(adminAccount.email);
  });
});
