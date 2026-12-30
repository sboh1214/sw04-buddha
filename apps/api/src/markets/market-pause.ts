import { schema } from '@buddha/db';
import {
  type AdminAccountActor,
  type AdminMarketPause,
  type AdminMarketPauseState,
} from '@buddha/shared';
import { desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { type Executor } from './market-item-rules.js';
import type { PauseNotices } from './market-pause-notices.js';

/**
 * 거래 일시 중단·재개·조기 마감 (#114, ADR-0102; market-pause.ts in @buddha/shared and @buddha/db)
 * as the admin screens read it: a market's pauses (`market_pauses`), each with the reason of the
 * decision that ended it (`AdminMarket.pause`).
 *
 * An account is named as every admin record names one (`AdminAccountActor`, as market-review.ts):
 * its id and its current nickname, read from `profiles` — null once its member closed it (#140).
 * The joins are LEFT, so a missing profile hides no row. Nothing here is public: the public
 * judging record reads the pauses from #24 (ADR-0093 decision 1 #173 item 13), naming nobody.
 */

const { approvalRequests, marketPauses, profiles } = schema;

/** An account as the admin screen names it (see the module doc). */
const actor = (id: string, nickname: string | null): AdminAccountActor => ({ id, nickname });

const pausedByProfile = alias(profiles, 'pause_paused_by');
const endedByProfile = alias(profiles, 'pause_ended_by');

/**
 * `AdminMarket.pause` (#114, every status), through `executor` so a write answers with what it
 * wrote: every pause of the market, the newest first (`paused_at`, then `id`) — the first is the
 * current one while it has no end — with who paused, who ended it and why (its approved
 * `market_pause_decision` request's reason; both null for the worker's close at `close_at`). One
 * statement.
 */
export async function readMarketPause(
  executor: Executor,
  marketId: string,
  notices: PauseNotices,
): Promise<AdminMarketPauseState> {
  const pauses = await executor
    .select({
      pause: marketPauses,
      pausedByNickname: pausedByProfile.nickname,
      endedByNickname: endedByProfile.nickname,
      endReason: approvalRequests.decisionReason,
    })
    .from(marketPauses)
    .leftJoin(pausedByProfile, eq(pausedByProfile.userId, marketPauses.pausedBy))
    .leftJoin(endedByProfile, eq(endedByProfile.userId, marketPauses.endedBy))
    .leftJoin(approvalRequests, eq(approvalRequests.id, marketPauses.endApprovalId))
    .where(eq(marketPauses.marketId, marketId))
    .orderBy(desc(marketPauses.pausedAt), desc(marketPauses.id));
  return {
    history: pauses.map((row): AdminMarketPause => {
      const { pause } = row;
      return {
        id: pause.id,
        reason: pause.reason,
        note: pause.note,
        notices: notices.get(pause.id) ?? [],
        resultPublishedAt: pause.resultPublishedAt?.toISOString() ?? null,
        pausedAt: pause.pausedAt.toISOString(),
        pausedBy: pause.pausedBy === null ? null : actor(pause.pausedBy, row.pausedByNickname),
        reviewResult: pause.reviewResult,
        endKind: pause.endKind,
        endedAt: pause.endedAt?.toISOString() ?? null,
        endedBy: pause.endedBy === null ? null : actor(pause.endedBy, row.endedByNickname),
        endReason: row.endReason,
      };
    }),
  };
}
