import { and, desc, eq, inArray } from 'drizzle-orm';
import { type KnownResultHoldSource } from '@buddha/shared';
import type { Db } from './client.js';
import { marketEvents } from './schema/index.js';

type Reader = Pick<Db, 'select'>;

/** The '결과 선공개 의심' hold's two market events (#406, ADR-0228; M15-D12). */
export const KNOWN_RESULT_HOLD_EVENT_TYPES = [
  'known_result_hold_set',
  'known_result_hold_released',
] as const;

/** An active '결과 선공개 의심' hold: its set event, who set it, when, why and from where. */
export interface KnownResultHold {
  eventId: number;
  setBy: string | null;
  setAt: Date;
  reason: string;
  source: KnownResultHoldSource;
}

/**
 * The active '결과 선공개 의심' hold of `marketId`, or null: the market's latest hold event, when it
 * is a `known_result_hold_set` (a `known_result_hold_released` after it ended it). No table of its
 * own — the events are the record, each the twin of its admin action (#406 '보류 사유는 기존 개장
 * 시도 사유에 더함 — 새 병렬 기록 없음'). Read under the market's lock by the open and by the set and
 * release writes, so neither can pass the other; the admin screens read it without one.
 */
export async function readKnownResultHold(
  reader: Reader,
  marketId: string,
): Promise<KnownResultHold | null> {
  const [latest] = await reader
    .select({
      id: marketEvents.id,
      type: marketEvents.type,
      actorId: marketEvents.actorId,
      payload: marketEvents.payload,
      createdAt: marketEvents.createdAt,
    })
    .from(marketEvents)
    .where(
      and(
        eq(marketEvents.marketId, marketId),
        inArray(marketEvents.type, [...KNOWN_RESULT_HOLD_EVENT_TYPES]),
      ),
    )
    .orderBy(desc(marketEvents.id))
    .limit(1);
  if (latest?.type !== 'known_result_hold_set') return null;
  const reason = latest.payload?.['reason'];
  return {
    eventId: Number(latest.id),
    setBy: latest.actorId,
    setAt: latest.createdAt,
    reason: typeof reason === 'string' ? reason : '',
    // Only an admin sets one today; a later Claude recheck may set one too (M15-D12).
    source: 'admin',
  };
}
