import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { APIRequestContext } from '@playwright/test';
import type {
  ReleaseSetting,
  ReleaseSettingChange,
  ReleaseSettingChangeRequest,
  ReleaseSettingChangeRequestWrite,
  ReleaseSettingChangeResult,
} from '@buddha/shared';
import { accountIdOf, dataOf, expect } from './helpers';

const TTL = 'realtime.bot_order_ttl_seconds';
const SECONDS = 12;
const SETTINGS = '/api/v1/admin/release-settings';
const REQUESTS = `${SETTINGS}/change-requests`;
const timeout = 5_000;
// Allow the API's 5s pool checkout and a 30s setting lock wait plus transport.
// Multiple statements can still take longer. Elapsed time never proves rollback.
const activationTimeout = 40_000;

// A request ID is not available when the PATCH response is lost. The unique
// reason also distinguishes retries run by the same pair of seed admins.
export async function restartTtl(admin: APIRequestContext, reviewer: APIRequestContext) {
  const [requester, approver] = await Promise.all([accountIdOf(admin), accountIdOf(reviewer)]);
  const reason = `재시작 시험 시장의 봇 주문 만료 확인 ${randomUUID()}`;
  const read = async () => {
    const settings = await dataOf<ReleaseSetting[]>(await admin.get(SETTINGS, { timeout }));
    const item = settings.find((s) => s.key === TTL);
    if (!item) throw new Error('Missing bot order TTL');
    return item;
  };
  const original = await read();
  expect(original).toMatchObject({ status: 'undecided', pendingRequest: null });
  let requestId: string | undefined;
  let revision: string | undefined;
  let closing = false;
  let activation: Promise<void> | undefined;
  let requestDeadline = 0;

  const owns = (req: ReleaseSettingChangeRequest) =>
    req.key === TTL &&
    req.reason === reason &&
    req.requestedBy.id === requester &&
    req.after.status === 'approved' &&
    req.after.value === SECONDS &&
    (!requestId || req.id === requestId);

  async function requestApproval() {
    requestDeadline = Date.now() + activationTimeout;
    const write = await dataOf<ReleaseSettingChangeResult>(
      await admin.patch(`${SETTINGS}/${TTL}`, {
        timeout: activationTimeout,
        data: {
          status: 'approved',
          value: SECONDS,
          expectedUpdatedAt: original.updatedAt,
          expectedAccountId: requester,
          reason,
        },
      }),
    );
    if (!write.request || !owns(write.request)) throw new Error('Unrecognized restart TTL request');
    requestId = write.request.id;
    expect(write.outcome).toBe('requested');
    if (closing) return;
    const approved = await dataOf<ReleaseSettingChangeRequestWrite>(
      await reviewer.post(`${REQUESTS}/${requestId}/approve`, {
        timeout: activationTimeout,
        data: { expectedAccountId: approver, reason: '격리된 시험 설정과 적용 범위 확인' },
      }),
    );
    expect(approved.request).toMatchObject({ id: requestId, status: 'approved' });
    expect(approved.setting).toMatchObject({ key: TTL, status: 'approved', value: SECONDS });
    if (!approved.setting?.updatedAt) throw new Error('Missing restart TTL revision');
    revision = approved.setting.updatedAt;
  }

  async function restore(ensureApi: () => Promise<void>) {
    closing = true;
    if (!activation) return;
    // A Playwright timeout can start fixture teardown while a write is still in flight.
    await activation.catch(() => undefined);
    await ensureApi();
    let item = await read();
    // A lost connection can precede the server commit. Look for our unique
    // reason within the same request budget, without repeating the PATCH.
    while (
      !requestId &&
      item.updatedAt === original.updatedAt &&
      !item.pendingRequest &&
      Date.now() < requestDeadline
    ) {
      await delay(400);
      item = await read();
    }
    if (item.pendingRequest && owns(item.pendingRequest)) requestId = item.pendingRequest.id;
    if (!requestId) throw new Error('Cannot establish the outcome of the restart TTL request');
    if (!revision && (item.status !== 'approved' || item.pendingRequest?.id === requestId)) {
      await ensureApi();
      // The settings and pending requests are two reads. Approval can commit
      // between them, leaving a stale undecided row with no pending request.
      // Use the known ID to serialize with the approval (409 if it won).
      let retractionError: Error | undefined;
      try {
        const response = await admin.post(`${REQUESTS}/${requestId}/retract`, {
          timeout,
          data: { expectedAccountId: requester },
        });
        if (!response.ok() && response.status() !== 409)
          throw new Error('Cannot confirm restart TTL retraction');
      } catch (error) {
        retractionError =
          error instanceof Error ? error : new Error('Restart TTL retraction failed');
      }
      item = await read();
      // A failed retraction cannot prove rollback. An approval that raced it
      // can still be verified against the change history below.
      if (retractionError && item.status !== 'approved') throw retractionError;
      if (item.pendingRequest?.id === requestId) throw new Error('Restart TTL is still pending');
    }
    if (item.status === 'undecided') return;
    // The approval response reads the setting after commit. Only the change
    // history binds the actual request to the current version (createdAt is
    // written to updatedAt in the same transaction). Never undo a later edit.
    const [change] = await dataOf<ReleaseSettingChange[]>(
      await admin.get(`${SETTINGS}/changes`, {
        timeout,
        params: { key: TTL, limit: 1 },
      }),
    );
    if (
      change?.key !== TTL ||
      change?.approvalId !== requestId ||
      change.reason !== reason ||
      change.requestedBy?.id !== requester ||
      change.actor.id !== approver ||
      change.createdAt !== item.updatedAt ||
      (revision && revision !== item.updatedAt) ||
      item.updatedBy?.id !== approver ||
      item.status !== 'approved' ||
      item.value !== SECONDS
    )
      throw new Error('Refusing to overwrite another TTL revision');
    await ensureApi();
    const restored = await dataOf<ReleaseSettingChangeResult>(
      await admin.patch(`${SETTINGS}/${TTL}`, {
        timeout,
        data: {
          status: 'undecided',
          expectedUpdatedAt: item.updatedAt,
          expectedAccountId: requester,
          reason: '재시작 시험 후 유효기간 원복',
        },
      }),
    );
    expect(restored).toMatchObject({
      outcome: 'applied',
      setting: { status: 'undecided', value: null },
    });
  }

  return {
    activate() {
      if (activation || closing) throw new Error('Invalid restart TTL activation');
      activation = requestApproval();
      return activation;
    },
    restore,
  };
}
