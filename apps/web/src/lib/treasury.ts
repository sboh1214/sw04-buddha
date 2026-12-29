import { APPROVAL_REASON_MAX_LENGTH, coinAmountInputSchema, MAX_COIN_AMOUNT } from '@buddha/shared';
import { copy } from '@/copy';
import {
  type AdminTreasury,
  isApiError,
  isApiUnreachable,
  isForAnotherAccount,
  validationField,
  validationMessage,
} from './api';

/**
 * The one intent an admin's issuance key is filed under (lib/idempotency.ts). Not the amount: after
 * an answer that never came, the next press may carry another amount, and the server then refuses
 * it (DUPLICATE_REQUEST) if the first issuance was made.
 */
export const TREASURY_ISSUE_INTENT = 'issue';

export function treasuryIssueDraft(amount: string, inputReason: string) {
  const amountCoin = amount.trim();
  const parsed = coinAmountInputSchema.safeParse(amountCoin);
  const reason = inputReason.trim();
  const validAmount = parsed.success && parsed.data > 0n && parsed.data <= MAX_COIN_AMOUNT;
  return {
    amountCoin,
    reason,
    validAmount,
    ready: validAmount && reason.length > 0 && reason.length <= APPROVAL_REASON_MAX_LENGTH,
  };
}

/** The available Coin this issuance would leave, or null while the treasury cannot be read. */
export function treasuryAvailableAfter(
  treasury: AdminTreasury | undefined,
  amountCoin: string,
): bigint | null {
  if (treasury === undefined || treasury.status === 'inconsistent') return null;
  return BigInt(treasury.availableCoin ?? '0') + BigInt(amountCoin);
}

/**
 * Whether a send ended with no word on what it did: no answer came, or a 5xx, which may have acted
 * first. The Coin may have been issued, so this is no refusal.
 */
export function treasuryOutcomeUnknown(error: unknown): boolean {
  return isApiUnreachable(error) || (isApiError(error) && error.status >= 500);
}

export function treasuryFailure(error: unknown): { message: string; close: boolean } {
  if (isForAnotherAccount(error)) return { message: copy.sessionChanged, close: true };
  if (isApiUnreachable(error)) return { message: copy.errNetwork, close: false };
  if (isApiError(error, 'UNAUTHENTICATED'))
    return { message: copy.errUnauthenticated, close: false };
  if (isApiError(error, 'FORBIDDEN')) return { message: copy.adminOnly, close: false };
  // Closed, not left ticked: one more press would issue this draft beside the earlier one.
  if (isApiError(error, 'DUPLICATE_REQUEST'))
    return { message: copy.treasuryIssueDuplicate, close: true };
  if (isApiError(error, 'VALIDATION_ERROR') && validationField(error) === 'treasuryIssue') {
    const message = validationMessage(error);
    if (message === 'treasury_inconsistent')
      return { message: copy.treasuryIssueLedgerMismatch, close: false };
    if (message === 'amount') return { message: copy.treasuryIssueAmountInvalid, close: false };
  }
  return { message: copy.errUnknown, close: false };
}
