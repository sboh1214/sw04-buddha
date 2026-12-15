import { draftGenerationBodySchema, type DraftGenerationBody } from '@buddha/shared';
import { copy } from '@/copy';
import type { AdminMarket } from './api';
import { formatElapsed } from './admin-observation-metrics';
import { formatKst } from './datetime';

export type GeneratedDraft = NonNullable<AdminMarket['generatedDraft']>;
type Action = DraftGenerationBody['action'];

export const GENERATED_STATE_LABEL: Record<GeneratedDraft['state'], string> = {
  draft: copy.adminGeneratedDraft,
  rejected: copy.adminGeneratedRejected,
  discarded: copy.adminGeneratedDiscarded,
  requested: copy.adminGeneratedRequested,
  replaced: copy.adminGeneratedReplaced,
  submitted: copy.adminGeneratedSubmitted,
  approved: copy.adminGeneratedApproved,
};

/** These markets retain their evidence and history, but are no longer editable drafts. */
export function generatedDraftLocked(market: Pick<AdminMarket, 'generatedDraft'>): boolean {
  const state = market.generatedDraft?.state;
  return state === 'discarded' || state === 'requested' || state === 'replaced';
}

export function generatedAction(
  market: Pick<AdminMarket, 'status' | 'generatedDraft'>,
): Action | null {
  if (market.status !== 'draft') return null;
  switch (market.generatedDraft?.state) {
    case 'draft':
      return 'discard';
    case 'discarded':
    case 'rejected':
      return 'request';
    default:
      return null;
  }
}

export type DraftMarket = Pick<AdminMarket, 'id' | 'title' | 'status' | 'generatedDraft'> & {
  review: { contentVersion: { version: number } };
};

export interface DraftTarget {
  id: string;
  title: string;
  state: GeneratedDraft['state'];
  expectedAccountId: string;
  runId: string;
  lifecycleRevision: number;
  version: number;
  action: Action;
}

export function draftTarget(
  market: DraftMarket,
  operatorId: string | undefined,
): DraftTarget | null {
  const action = generatedAction(market);
  if (!operatorId || !market.generatedDraft || !action) return null;
  const { state, runId, lifecycleRevision } = market.generatedDraft;
  if (!draftGenerationBodySchema.shape.lifecycleRevision.safeParse(lifecycleRevision).success)
    return null;
  return {
    id: market.id,
    title: market.title,
    state,
    expectedAccountId: operatorId,
    runId,
    lifecycleRevision,
    version: market.review.contentVersion.version,
    action,
  };
}

export function sameDraftTarget(held: DraftTarget, current: DraftTarget | null): boolean {
  return (
    current !== null &&
    held.id === current.id &&
    held.title === current.title &&
    held.expectedAccountId === current.expectedAccountId &&
    held.runId === current.runId &&
    // A failed retry can leave the same run discarded again at the same content version.
    held.lifecycleRevision === current.lifecycleRevision &&
    held.version === current.version &&
    held.state === current.state &&
    held.action === current.action
  );
}

export function draftDecision(
  held: DraftTarget,
  current: DraftTarget | null,
  reason: string,
): DraftGenerationBody | null {
  if (!sameDraftTarget(held, current)) return null;
  const { expectedAccountId, runId, lifecycleRevision, version, action } = held;
  const parsed = draftGenerationBodySchema.safeParse({
    expectedAccountId,
    runId,
    lifecycleRevision,
    version,
    action,
    reason,
  });
  return parsed.success ? parsed.data : null;
}

/** Tags can change without a content version change. Freeze the effective tags in API order. */
export function pendingGeneratedTags(
  market: Pick<AdminMarket, 'generatedDraft' | 'tags'>,
): string[] | undefined {
  return market.generatedDraft?.tagsPending ? [...market.tags] : undefined;
}

export function generatedTagsChanged(
  held: string[] | undefined,
  market: Pick<AdminMarket, 'generatedDraft' | 'tags'>,
): boolean {
  const current = pendingGeneratedTags(market);
  if (!held || !current) return held !== current;
  return current.length !== held.length || held.some((tag, index) => current[index] !== tag);
}

/** Age at the detail read, with no invented age for a future or malformed timestamp. */
export function draftEvidenceTime(iso: string, readAt: number): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return copy.adminObservationNone;
  const time = formatKst(iso);
  const elapsed = readAt - at;
  return Number.isFinite(elapsed) && elapsed >= 0
    ? `${time} (${copy.adminGeneratedAge.replace('{age}', formatElapsed(elapsed))})`
    : time;
}
