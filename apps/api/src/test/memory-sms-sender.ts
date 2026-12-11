import {
  type AdminAlertSms,
  SmsSendError,
  type SmsSender,
  type SmsSendOutcome,
  type VerificationCodeSms,
} from '../sms/sms-sender.js';

export interface MemorySmsSender extends SmsSender {
  /** True unless a test sets it false: a sender with no keys (ADR-0218 `channel_off`). */
  configured: boolean;
  /** Every verification code sent so far, oldest first. */
  messages: VerificationCodeSms[];
  /** Every urgent admin alert texted so far (ADR-0218), oldest first. */
  alerts: AdminAlertSms[];
  /**
   * Makes the next sends reject. `refused` is the provider saying no, or out of reach before the
   * request left: no message is recorded. `unknown` is a send whose answer was lost after the
   * provider took it (a timeout): the message IS recorded — the phone got the text — and the
   * send rejects all the same.
   */
  failNext(times: number, outcome?: SmsSendOutcome): void;
  /** Makes the next send take `ms` before it resolves or rejects (a slow provider). */
  delayNext(ms: number): void;
  /** The code of the newest message to `phone` (digits), or a throw when there is none. */
  lastCodeTo(phone: string): string;
}

/** In-memory SmsSender for tests: records messages instead of texting anyone. */
export function createMemorySmsSender(): MemorySmsSender {
  let failures = 0;
  let failureOutcome: SmsSendOutcome = 'refused';
  let delayMs = 0;
  const messages: VerificationCodeSms[] = [];
  const alerts: AdminAlertSms[] = [];
  /** Waits, then fails or records `sms` in `into`, as `failNext`/`delayNext` asked. */
  async function deliver<T>(sms: T, into: T[]): Promise<void> {
    if (delayMs > 0) {
      const ms = delayMs;
      delayMs = 0;
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
    if (failures > 0) {
      failures -= 1;
      if (failureOutcome === 'unknown') into.push(sms);
      throw new SmsSendError(failureOutcome, 'provider unavailable (memory sender)');
    }
    into.push(sms);
    await Promise.resolve();
  }
  return {
    configured: true,
    messages,
    alerts,
    failNext(times, outcome = 'refused') {
      failures = times;
      failureOutcome = outcome;
    },
    delayNext(ms) {
      delayMs = ms;
    },
    lastCodeTo(phone) {
      const message = messages.findLast((candidate) => candidate.to === phone);
      if (message === undefined) throw new Error(`no code was texted to ${phone}`);
      return message.code;
    },
    async sendVerificationCode(sms) {
      await deliver(sms, messages);
    },
    async sendAdminAlert(sms) {
      await deliver(sms, alerts);
    },
  };
}
