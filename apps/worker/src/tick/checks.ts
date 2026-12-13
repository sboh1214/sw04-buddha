import { type EnqueueMarketMaker } from '../market-maker-jobs.js';
import { type Publish } from '../realtime.js';
import { type CheckTickCheck } from './check-tick.js';

/** What a registered check may need beyond its tick's context, from the worker (main.ts). */
export interface CheckTickDeps {
  /** Realtime events after a check's transaction commits (realtime.ts); never throws. */
  publish: Publish;
  /** A bot's refresh after a check's transaction commits (market-maker-jobs.ts); best effort. */
  enqueueMarketMaker: EnqueueMarketMaker;
}

/**
 * The checks registered on the 1-second tick (점검 등록 방식, #416, ADR-0234 결정 7) — the one
 * place: a later issue adds its check here, built from `deps`, rather than a timer of its own
 * (#419 the 3-second protection signal, #421 the end of a trial supply's observation, #424 the bot
 * order expiry). None is registered yet, so the tick reads and writes nothing (#416 AC3).
 */
export function createCheckTickChecks(_deps: CheckTickDeps): readonly CheckTickCheck[] {
  return [];
}
