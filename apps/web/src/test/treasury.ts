import type { AdminTreasury, TreasuryIssuance, TreasuryIssueWrite } from '@/lib/api';

export const treasury: AdminTreasury = {
  accountId: '1',
  status: 'ready',
  availableCoin: '1000',
  lockedCoin: '0',
  ledgerCoin: '1000',
  issuedCoin: '1200',
};
export const treasuryIssuance: TreasuryIssuance = {
  id: '00000000-0000-4000-8000-000000000001',
  amountCoin: '1000',
  ledgerEntryId: '20',
  issuedAt: '2026-11-10T01:01:00.000Z',
  issuedBy: { id: 'admin-a', nickname: '발행 운영자' },
  reason: '시장 개장 배정에 필요한 금고 재원',
};
/** The answer of `treasuryIssuance`, made on top of `treasury`. */
export const treasuryIssued: TreasuryIssueWrite = {
  treasury: { ...treasury, availableCoin: '2000', ledgerCoin: '2000', issuedCoin: '2200' },
  issuance: treasuryIssuance,
};
