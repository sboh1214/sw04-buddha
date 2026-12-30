import {
  type MarketMakerProtectionReason,
  type MarketMakerSignalFacts,
  formatCoin,
} from '@buddha/shared';
import { copy } from '@/copy';
import { metricsCount, metricsPercent } from '@/lib/market-maker-metrics';

export const PROTECTION_REASON_LABEL: Record<MarketMakerProtectionReason, string> = {
  directional_flow: copy.marketMakerDirectionalFlow,
  cumulative_risk: copy.marketMakerCumulativeRisk,
  trial_timeout: copy.marketMakerTrialTimeout,
};

/** What put a bot into protection: the values, the time they cover and the limits in force then. */
export function protectionFacts(signal: MarketMakerSignalFacts): string {
  if (signal.kind === 'loss')
    return copy.marketMakerLossFacts
      .replace('{loss}', formatCoin(BigInt(signal.lossCoin)))
      .replace('{limit}', formatCoin(BigInt(signal.limitCoin)))
      .replace('{seconds}', metricsCount(signal.holdSeconds));
  const facts =
    signal.kind === 'flow'
      ? copy.marketMakerFlowFacts
      : copy.marketMakerTrialFacts.replace('{cap}', metricsCount(signal.capQty));
  return facts
    .replace('{seconds}', metricsCount(signal.windowSeconds))
    .replace('{qty}', metricsCount(signal.totalQty))
    .replace('{bias}', metricsPercent(signal.biasBp))
    .replace('{minQty}', metricsCount(signal.minQty))
    .replace('{limit}', metricsPercent(signal.limitBp));
}
