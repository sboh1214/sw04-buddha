import { type FactoryProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type Db,
  draftForMarket,
  inactiveDraft,
  readSemanticReviews,
  ruleContentOf,
  schema,
} from '@buddha/db';
import {
  changedContentItems,
  normaliseLink,
  semanticFindings,
  type MarketValidationExtras,
  type SemanticReview,
} from '@buddha/shared';
import { publicUrl, probePublicUrl } from '@buddha/shared/public-http';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import { similarMarketIds } from './market-candidates.js';
import { withContent } from './market-item-rules.js';
import { readMarketSources, type MarketSources } from './market-sources.js';

type Reader = Pick<Db, 'select'>;
type Row = typeof schema.markets.$inferSelect;
type Inputs = MarketSources & Pick<Row, 'backgroundLinks'>;
export type SourceProbe = (url: string) => Promise<boolean>;
export type UrlResults = ReadonlyMap<string, boolean>;
export const SOURCE_PROBE = Symbol('SOURCE_PROBE');

// Local and Playwright runs use the same URL syntax and address policy without
// connecting to third parties. Test applications can replace this single boundary.
function permittedUrl(url: string): boolean {
  try {
    const host = publicUrl(url).hostname.replace(/\.$/, '');
    return !host.endsWith('.invalid');
  } catch {
    return false;
  }
}

export const offlineProbe: SourceProbe = (url) => Promise.resolve(permittedUrl(url));

/** Local failures are known even on a read that must not contact any source. */
export function blockedSources(input: Inputs): string[] {
  return targets(input)
    .filter(({ url }) => !permittedUrl(url))
    .map(({ path }) => path);
}

export const sourceProbeProvider: FactoryProvider<SourceProbe> = {
  provide: SOURCE_PROBE,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>) =>
    config.get('NODE_ENV', { infer: true }) === 'production' ? probePublicUrl : offlineProbe,
};

function targets({ primarySource, fallbackSources, backgroundLinks }: Inputs) {
  return [
    { path: 'primarySource', url: primarySource?.url ?? '' },
    ...fallbackSources.map(({ url }, i) => ({ path: `fallbackSources.${String(i)}`, url })),
    ...backgroundLinks.map((url, i) => ({ path: `backgroundLinks.${String(i)}`, url })),
  ].filter(({ url }) => url.trim().length > 0);
}

// Before entering a write transaction. At most four rule sources + five evidence
// links, once per distinct URL. Only failed field paths reach validation records.
export async function probeSources(
  probe: SourceProbe,
  input: Partial<Inputs>,
): Promise<UrlResults> {
  const urls = new Set(
    targets({
      primarySource: input.primarySource ?? null,
      fallbackSources: input.fallbackSources ?? [],
      backgroundLinks: input.backgroundLinks ?? [],
    }).map(({ url }) => url),
  );
  return probeUrls(probe, urls);
}

// A bulk request can contain 25 markets. Share results only within this request.
// Stop starting work after ten seconds. In-flight probes have their own ten-second
// deadline. Absent results require review, just like an unverified replacement URL.
export async function probeUrls(probe: SourceProbe, urls: Set<string>): Promise<UrlResults> {
  const results = new Map<string, boolean>();
  // Validate every raw input before grouping. A rejected address must never
  // inherit success from a safe one after normalization.
  const groups = new Map<string, string[]>();
  for (const url of urls) {
    try {
      const request = publicUrl(url).href;
      const group = groups.get(request);
      if (group) group.push(url);
      else groups.set(request, [url]);
    } catch {
      results.set(url, false);
    }
  }
  const remaining = groups.values();
  const until = performance.now() + 10_000;
  async function next() {
    while (performance.now() < until) {
      const item = remaining.next();
      if (item.done) break;
      // The transport derives the same URL from any member. Keep the original
      // spelling at this boundary so the exact post-lock lookup still works.
      let ok = false;
      try {
        ok = await probe(item.value[0]!);
      } catch {
        // A failed request is a warning for every link to that resource.
      }
      for (const url of item.value) results.set(url, ok);
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, groups.size) }, next));
  return results;
}

export async function probeMarket(
  db: Db,
  probe: SourceProbe,
  id: string,
  patch?: Parameters<typeof withContent>[1],
) {
  const [row] = await db.select().from(schema.markets).where(eq(schema.markets.id, id));
  if (!row || !['draft', 'review', 'scheduled'].includes(row.status))
    return new Map<string, boolean>();
  // Avoid probing links on a retired draft. Writes recheck under the market lock.
  if (row.status === 'draft' && inactiveDraft(await draftForMarket(db, id))) {
    return new Map<string, boolean>();
  }
  const sources = await readMarketSources(db, id);
  if (!patch) return probeSources(probe, { ...sources, backgroundLinks: row.backgroundLinks });
  const current = ruleContentOf(row, sources);
  const proposed = withContent(current, patch);
  // If another edit wins the lock and this PATCH now creates a version, an empty map
  // marks every untested URL as a warning. Only a true no-op reuses recorded checks.
  if (!changedContentItems(current, proposed).length) return new Map<string, boolean>();
  return probeSources(probe, proposed);
}

// Reads reuse only a recorded result for this exact version. Reads never fetch a URL.
async function recordedFailures(executor: Reader, row: Row): Promise<string[] | undefined> {
  const runs = schema.marketValidationRuns;
  const [last] = await executor
    .select({ checks: runs.checks })
    .from(runs)
    .where(and(eq(runs.marketId, row.id), eq(runs.contentVersion, row.contentVersion)))
    .orderBy(desc(runs.ranAt), desc(runs.id))
    .limit(1);
  return last?.checks.find((check) => check.check === 'sourceUnreachable')?.details;
}

/** A manual link is dated only when the collector has actually established a publication time.
 * A planned announcement or the collection clock says nothing about publication. */
export async function datedEvidence(
  executor: Reader,
  rows: readonly Pick<Row, 'backgroundLinks'>[],
) {
  const keys = [
    ...new Set(
      rows
        .flatMap((row) => row.backgroundLinks.map(normaliseLink))
        .filter((key): key is string => key !== undefined),
    ),
  ];
  if (keys.length === 0) return new Set<string>();
  const items = schema.collectedItems;
  const found = await executor
    .select({ key: items.canonicalUrl, publishedAt: items.publishedAt })
    .from(items)
    .where(inArray(items.canonicalUrl, keys));
  return new Set(found.filter((item) => item.publishedAt !== null).map((item) => item.key));
}

export function undated(links: readonly string[], dated: ReadonlySet<string>): string[] {
  return links.flatMap((url, i) => (dated.has(normaliseLink(url) ?? '') ? [] : [String(i)]));
}

export async function reviewFindings(
  executor: Reader,
  row: Row,
  sources: MarketSources,
  probed?: UrlResults,
): Promise<{ extra: MarketValidationExtras; semanticReview: SemanticReview | undefined }> {
  const links = targets({ ...sources, backgroundLinks: row.backgroundLinks });
  // Check the actual URLs read after the market lock, never just the indices of
  // a preflight snapshot. A concurrent replacement has no successful result.
  const sourceUnreachable = probed
    ? links.filter(({ url }) => !probed.get(url)).map(({ path }) => path)
    : links.length === 0
      ? []
      : await recordedFailures(executor, row);
  // Read one version-bound receipt for both the detail and its validation.
  // The approval reads it again under the market lock.
  const semanticReview = (await readSemanticReviews(executor, [row])).get(row.id);
  return {
    semanticReview,
    extra: {
      ...(sourceUnreachable === undefined ? {} : { sourceUnreachable }),
      evidenceTimeMissing: undated(row.backgroundLinks, await datedEvidence(executor, [row])),
      similarMarkets: await similarMarketIds(executor, row),
      ...semanticFindings(semanticReview),
    },
  };
}
