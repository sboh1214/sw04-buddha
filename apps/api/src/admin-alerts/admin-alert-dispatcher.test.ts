import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type * as DbModule from '@buddha/db';
import { ADMIN_ALERT_TIMING } from '@buddha/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../infra/db/db.provider.js';
import { MAILER } from '../mail/mail.provider.js';
import { SMS_SENDER } from '../sms/sms-sender.js';
import { AdminAlertDispatcher } from './admin-alert-dispatcher.js';
import { ADMIN_ALERT_OUTBOUND } from './admin-alert-outbound.js';

const sweep = vi.hoisted(() => vi.fn<typeof DbModule.processDraftReviewAlerts>());
vi.mock('@buddha/db', async (original) => ({
  ...(await original<typeof DbModule>()),
  processDraftReviewAlerts: sweep,
}));

const interval = ADMIN_ALERT_TIMING.dispatchIntervalMs;
const empty = { sent: 0, notSent: 0, deferred: 0, retried: 0, failed: 0, unconfirmed: 0 };

async function setup(nodeEnv: 'test' | 'production') {
  // No database or external sender is used. Exercise the real lifecycle
  // callbacks with production's outbound switch turned off.
  const db = {};
  const module = await Test.createTestingModule({
    providers: [
      AdminAlertDispatcher,
      { provide: DB, useValue: db },
      { provide: SMS_SENDER, useValue: {} },
      { provide: MAILER, useValue: {} },
      { provide: ADMIN_ALERT_OUTBOUND, useValue: false },
      { provide: ConfigService, useValue: new ConfigService({ NODE_ENV: nodeEnv }) },
    ],
  }).compile();
  const dispatcher = module.get(AdminAlertDispatcher);
  const dispatch = vi.spyOn(dispatcher, 'dispatchDue').mockResolvedValue(empty);
  sweep.mockReset().mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await module.init();
  return { module, db, dispatch };
}

describe('draft review alert timer (#444)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('leaves the timer off in tests', async () => {
    const { module, dispatch } = await setup('test');
    try {
      await vi.advanceTimersByTimeAsync(interval * 2);
      expect(dispatch).not.toHaveBeenCalled();
      expect(sweep).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });

  it('recovers a failed sweep without delaying delivery, and sweeps even while a send waits', async () => {
    const { module, dispatch, db } = await setup('production');
    const sending = Promise.withResolvers<typeof empty>();
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      sweep.mockRejectedValueOnce(new Error('sensitive query details'));
      dispatch.mockReturnValueOnce(sending.promise);
      await vi.advanceTimersByTimeAsync(interval * 2);
      expect(sweep).toHaveBeenCalledTimes(2);
      expect(sweep).toHaveBeenCalledWith(db);
      expect(error).toHaveBeenCalledWith('draft review alert sweep failed');
      expect(dispatch).toHaveBeenCalledOnce();
    } finally {
      sending.resolve(empty);
      await module.close();
    }
  });

  it('never overlaps sweeps, keeps dispatching, and waits for the active sweep at shutdown', async () => {
    const { module, dispatch } = await setup('production');
    const running = Promise.withResolvers<void>();
    sweep.mockReturnValueOnce(running.promise);
    await vi.advanceTimersByTimeAsync(interval * 2);
    const stopped = vi.fn();
    const closing = module.close().then(stopped);
    try {
      await vi.advanceTimersByTimeAsync(interval * 2);
      expect(stopped).not.toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalledTimes(2);
      expect(sweep).toHaveBeenCalledOnce();
    } finally {
      running.resolve();
      await closing;
    }
    expect(stopped).toHaveBeenCalledOnce();
  });
});
