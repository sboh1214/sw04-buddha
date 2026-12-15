import { betaScreenSummarySchema, type AdminBetaMetrics } from '@buddha/shared';
import reports from './screen-reports.json' with { type: 'json' };

// Release builds may contain a small set of #431 CI summaries. No runtime
// GitHub credential, test output, per-fill sample or member telemetry.
export function latestScreenSummary(from: Date, to: Date, input: unknown = reports) {
  if (!Array.isArray(input)) return null;
  let latest: AdminBetaMetrics['latency']['screen'] = null;
  for (const row of input) {
    const result = betaScreenSummarySchema.safeParse(row);
    if (!result.success) continue;
    const item = result.data;
    const at = Date.parse(item.createdAt);
    if (at < from.getTime() || at >= to.getTime() || (latest && Date.parse(latest.createdAt) >= at))
      continue;
    const pair = [item.mobile, item.desktop];
    if (pair.some((part) => part && (part.count !== 20 || part.maxMs < part.p95Ms))) continue;
    if (item.passed && pair.some((part) => !part || part.p95Ms > 1000)) continue;
    latest = item;
  }
  return latest;
}
