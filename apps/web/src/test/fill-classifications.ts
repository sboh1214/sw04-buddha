import type { AdminClassifiableFill, FillClassification } from '@/lib/api';
export const classificationFill: AdminClassifiableFill = {
  id: '12',
  marketId: '11111111-1111-4111-8111-111111111111',
  marketTitle: '시험 시장',
  outcome: 'YES',
  priceCoin: 60,
  qty: 2,
  amountCoin: '120',
  createdAt: '2026-11-11T00:00:00.000Z',
  classificationRevision: '0',
  excluded: false,
  classification: null,
};
export const classification: FillClassification = {
  revision: '1',
  approvalId: '22222222-2222-4222-8222-222222222222',
  fillId: classificationFill.id,
  marketId: classificationFill.marketId,
  action: 'mark',
  performedBy: { id: 'operator', nickname: '분류 관리자' },
  reason: '인위적 참여 증거 확인',
  performedAt: '2026-11-11T02:00:00.000Z',
};
export const classifiedFill: AdminClassifiableFill = {
  ...classificationFill,
  classificationRevision: classification.revision,
  excluded: true,
  classification,
};
