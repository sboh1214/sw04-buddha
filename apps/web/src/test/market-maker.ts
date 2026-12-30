import type { AdminMarketMaker } from '@/lib/api';

/** A bot in ordinary operation: nothing special to say about it. */
export const idleOperation: AdminMarketMaker['operation'] = {
  state: null,
  fault: null,
  trialRequired: false,
  trialCapLocked: false,
  incidentKey: null,
  protection: null,
  trial: null,
};

/** Explicit test readings; no production value is chosen by this fixture. */
export const marketMaker: AdminMarketMaker = {
  controlWindowOpen: true,
  marketId: '00000000-0000-4000-8000-000000000001',
  config: {
    marketId: '00000000-0000-4000-8000-000000000001',
    version: 1,
    budgetCoin: '1000',
    maxLossCoin: '500',
    b: 100,
    quantity: 10,
    safetyTicks: 1,
    preset: {
      id: '00000000-0000-4000-8000-000000000427',
      version: 1,
      name: '표준',
      deviated: false,
    },
    supplyCaps: { increaseQty: 20, decreaseQty: 100 },
    trialCap: 5,
    reason: '비공개 설정 근거',
    createdAt: '2026-11-10T01:00:00.000Z',
    createdBy: { id: 'admin-a', nickname: '관리자' },
  },
  operation: idleOperation,
  operationAsOf: '2026-11-10T01:10:00.000Z',
  openedVersion: 1,
  runtime: {
    desiredEnabled: true,
    controlGeneration: '1',
    generation: '3',
    completedGeneration: '2',
    state: 'waiting',
    reason: null,
    lastConfigVersion: 1,
    lastAttemptAt: '2026-11-10T01:10:00.000Z',
    lastSuccessAt: '2026-11-10T01:09:00.000Z',
    lastFailureAt: null,
    lastError: null,
    consecutiveFailures: 0,
    updatedAt: '2026-11-10T01:10:00.000Z',
  },
  settings: { status: 'ready', keys: [] },
  readiness: { blockers: [] },
  recall: { status: 'not_due' },
  recallAttempt: null,
  lastOpenAttempt: {
    lastAttemptAt: '2026-11-10T01:05:00.000Z',
    reason: null,
    requiredCoin: '1000',
    availableCoin: '2000',
    liquidityVersion: 1,
    succeededAt: '2026-11-10T01:05:00.000Z',
  },
};
