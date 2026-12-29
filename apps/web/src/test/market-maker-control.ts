import type { MarketMakerControlExecution } from '@/lib/api';
import { marketMaker } from './market-maker';

export const makerExecution: MarketMakerControlExecution = {
  approvalId: '00000000-0000-4000-8000-000000000010',
  marketId: marketMaker.marketId,
  action: 'stop',
  beforeVersion: 1,
  afterVersion: 1,
  beforeControlGeneration: '1',
  afterControlGeneration: '2',
  beforeDesiredEnabled: true,
  afterDesiredEnabled: false,
  additionalCoin: null,
  ledgerEntryId: null,
  performedAt: '2026-11-11T00:01:00.000Z',
};
