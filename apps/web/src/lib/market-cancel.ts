import { copy } from '@/copy';
import {
  type AdminMarket,
  isApiError,
  isApiUnreachable,
  isForAnotherAccount,
  validationField,
} from './api';

/**
 * The pure half of the 시장 취소 panel (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로'):
 * whether the admin detail draws it, whether the SCHEDULED state its dialog was opened on still
 * stands, and what a refusal says. The panel and its dialog (app/admin/markets/[id]/
 * market-cancel-*.tsx) draw them. The operator cancels a SCHEDULED market alone; a market that
 * traded ends by its close or a pause's early close, which cancel it by themselves when no person's
 * account filled.
 */

/**
 * Whether the admin detail draws the 시장 취소 panel: on a SCHEDULED market (to cancel it) and on a
 * cancelled one, by whichever path (its reason and instant).
 */
export function showsCancelPanel(market: Pick<AdminMarket, 'status' | 'judgingRecord'>): boolean {
  return market.status === 'scheduled' || market.judgingRecord.cancellation !== null;
}

/**
 * Why the cancel a dialog was opened for no longer stands, in the API's order, or null while it
 * does: the market is not SCHEDULED any more, or it left the SCHEDULED state the dialog was opened
 * on (`statusEventId`) and is SCHEDULED again — a new approval may have let other content through.
 */
export function cancelChanged(
  opened: Pick<AdminMarket, 'statusEventId'>,
  market: Pick<AdminMarket, 'status' | 'statusEventId'>,
): string | null {
  if (market.status !== 'scheduled') return copy.errMarketCancelStatus;
  return market.statusEventId === opened.statusEventId ? null : copy.errMarketCancelStale;
}

/**
 * Where a refused cancel is said (#20):
 * - `field`: under the reason — the dialog's one input;
 * - `alert`: in the dialog, which stays — the market not SCHEDULED, the SCHEDULED state the dialog
 *   was opened on gone ('stale'), the market gone, a session ended or a role revoked, a request
 *   that never reached the API. `refresh` when the screen behind is out of date;
 * - `toast`: the cookie of another account (ADR-0092): the dialog closes.
 */
export type CancelFailure =
  | { kind: 'field'; message: string }
  | { kind: 'alert'; message: string; refresh: boolean }
  | { kind: 'toast'; message: string };

export function cancelFailure(error: unknown): CancelFailure {
  const alert = (message: string, refresh = false): CancelFailure => ({
    kind: 'alert',
    message,
    refresh,
  });
  if (isForAnotherAccount(error)) return { kind: 'toast', message: copy.sessionChanged };
  if (isApiError(error, 'UNAUTHENTICATED')) return alert(copy.errUnauthenticated);
  if (isApiError(error, 'FORBIDDEN')) return alert(copy.adminOnly);
  if (isApiError(error, 'NOT_FOUND')) return alert(copy.adminMarketNotFound, true);
  if (!isApiError(error, 'VALIDATION_ERROR')) {
    return alert(isApiUnreachable(error) ? copy.errNetwork : copy.errUnknown);
  }
  switch (validationField(error)) {
    case 'status':
      return alert(copy.errMarketCancelStatus, true);
    case 'cancel':
      return alert(copy.errMarketCancelStale, true);
    case 'reason':
      return { kind: 'field', message: copy.errMarketReviewReason };
    default:
      return alert(copy.errMarketInvalid);
  }
}
