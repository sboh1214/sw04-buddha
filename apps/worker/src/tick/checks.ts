import { type EnqueueMarketMaker } from '../market-maker-jobs.js';
import { type Publish } from '../realtime.js';
import { botOrderExpiryCheck } from './bot-order-expiry.js';
import { botOrderRenewalCheck } from './bot-order-renewal.js';
import { type CheckTickCheck } from './check-tick.js';
import { marketMakerSignalCheck } from './market-maker-protection.js';

/** What a registered check may need beyond its tick's context, from the worker (main.ts). */
export interface CheckTickDeps {
  /** Realtime events after a check's transaction commits (realtime.ts); never throws. */
  publish: Publish;
  /** A bot's refresh after a check's transaction commits (market-maker-jobs.ts); best effort. */
  enqueueMarketMaker: EnqueueMarketMaker;
}

/**
 * The checks registered on the 1-second tick (점검 등록 방식, #416, ADR-0234 결정 7) — the one
 * place to register a check. Expire due quotes first (#424), then evaluate
 * protection signals (#419) before any trial deadline (#421). Only then
 * consider renewing still-live orders (#425).
 */
export function createCheckTickChecks(deps: CheckTickDeps): readonly CheckTickCheck[] {
  return [
    botOrderExpiryCheck(deps),
    marketMakerSignalCheck(deps, 'protection'),
    marketMakerSignalCheck(deps, 'trial'),
    botOrderRenewalCheck,
  ];
}
