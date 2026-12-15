import {
  parseCoinAmount,
  settlementPayoutPerContract,
  type MarketResult,
  type MarketStatus,
} from '@buddha/shared';
import { copy } from '@/copy';
import type { MySettlement, Position } from './api';
import type { PersonalAreaView } from './market-detail';
import type { RecapView } from './market-recap';

export const PAYOUT_RESULTS = ['YES', 'NO', 'VOID'] as const;

export type PayoutReading = {
  status: MarketStatus;
  accountId?: string;
  stale: boolean;
  view: RecapView;
  rows: readonly Pick<Position, 'outcome' | 'qty'>[];
  recordRows: readonly Pick<MySettlement, 'payoutCoin'>[];
};

type PersonalPayout =
  | { kind: 'hidden' | 'pending' }
  | { kind: 'guidance'; text: string }
  | { kind: 'paid'; amount: bigint }
  | { kind: 'examples'; yes: number; no: number };

/** The position card supplies the account's rows for just this market. An
 * unfilled sell order still belongs to the holder. Once paid, only immutable
 * records say what was received, even after a judgement correction. */
export function personalPayout(viewer: PersonalAreaView, reading?: PayoutReading): PersonalPayout {
  if (viewer === 'unknown') return { kind: 'hidden' };
  const paid = reading?.status === 'settled';
  if (reading?.status === 'cancelled')
    return { kind: 'guidance', text: copy.marketPayoutCancelled };
  if (viewer === 'visitor') {
    return { kind: 'guidance', text: paid ? copy.marketPayoutPaidLogin : copy.marketPayoutLogin };
  }
  if (!reading) return { kind: 'pending' };
  if (reading.stale || reading.view === 'failed' || reading.view === 'recordsFailed') {
    return { kind: 'guidance', text: copy.marketPayoutUnavailable };
  }
  if (!reading.accountId || reading.view === 'pending') return { kind: 'pending' };
  if (paid) {
    if (reading.view !== 'recap' || !reading.recordRows.length)
      return { kind: 'guidance', text: copy.marketPayoutPaidEmpty };
    const amount = reading.recordRows.reduce(
      (sum, row) => sum + parseCoinAmount(row.payoutCoin),
      0n,
    );
    return { kind: 'paid', amount };
  }
  const yes = reading.rows.find((row) => row.outcome === 'YES')?.qty ?? 0;
  const no = reading.rows.find((row) => row.outcome === 'NO')?.qty ?? 0;
  if (reading.view !== 'holding' || !(yes || no))
    return { kind: 'guidance', text: copy.marketPayoutEmpty };
  return { kind: 'examples', yes, no };
}

export function payoutExample(result: MarketResult, yes: number, no: number): bigint {
  return (
    BigInt(yes) * BigInt(settlementPayoutPerContract(result, 'YES')) +
    BigInt(no) * BigInt(settlementPayoutPerContract(result, 'NO'))
  );
}
