/**
 * 공개 준비 (#406, ADR-0228; N07 §4.4, M15-D12·D14): how the admin screens read a market before its
 * open — its '공개 보류' (a due SCHEDULED market not open, with the reasons its last open attempt
 * recorded, `openHoldOf`), its active '결과 선공개 의심' hold and its '공개 준비 경고'. A read: it
 * locks nothing, and what it shows may be a minute behind the scan, which says when it checked.
 */
import { readKnownResultHold, readMarketMakerOpenAttempt, schema } from '@buddha/db';
import {
  type AdminMarketAssignedAdmin,
  type AdminMarketOpenReadiness,
  type OpenWarning,
  isBeforeOpen,
  openHoldOf,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { type Executor } from './market-item-rules.js';
import { type MarketRow } from './market.service.js';

const { marketEvents, profiles } = schema;

/** A market past its open, or none before it: nothing to show. */
export const NO_OPEN_READINESS: AdminMarketOpenReadiness = {
  hold: null,
  knownResultHold: null,
  warnings: [],
};

/**
 * `row`'s 공개 준비 at `now`, its 담당 관리자 as the screen shows it (`readAssignedAdmin`):
 * - `hold`: `openHoldOf` of the row, its last open attempt (`market_maker_open_attempts`), the
 *   instant of its status event and its '결과 선공개 의심' hold — null unless it is due;
 * - `knownResultHold`: the active hold, in any status before the open (a 되돌리기 keeps it);
 * - `warnings`: `assigned_admin_not_admin` while the 담당 관리자 — stored, or the last approver of a
 *   market that stores none — holds the admin role no more (M15-D14). A warning only: the open
 *   does not wait for it (ADR-0228 I-5).
 */
export async function readOpenReadiness(
  executor: Executor,
  row: MarketRow,
  assignedAdmin: AdminMarketAssignedAdmin | null,
  now: Date,
): Promise<AdminMarketOpenReadiness> {
  if (!isBeforeOpen(row.status)) return NO_OPEN_READINESS;
  const hold = await readKnownResultHold(executor, row.id);
  const setBy =
    hold?.setBy == null
      ? null
      : await executor
          .select({ nickname: profiles.nickname })
          .from(profiles)
          .where(eq(profiles.userId, hold.setBy))
          .limit(1)
          .then(([profile]) => ({ id: hold.setBy!, nickname: profile?.nickname ?? null }));
  const due =
    row.status === 'scheduled' &&
    row.scheduledOpenAt !== null &&
    row.scheduledOpenAt.getTime() <= now.getTime();
  const attempt = due ? await readMarketMakerOpenAttempt(executor, row.id) : null;
  const [statusEvent] =
    due && row.statusEventId !== null
      ? await executor
          .select({ createdAt: marketEvents.createdAt })
          .from(marketEvents)
          .where(eq(marketEvents.id, row.statusEventId))
      : [];
  const warnings: OpenWarning[] =
    assignedAdmin !== null && !assignedAdmin.isAdmin ? ['assigned_admin_not_admin'] : [];
  return {
    hold: openHoldOf(
      {
        status: row.status,
        scheduledOpenAt: row.scheduledOpenAt,
        closeAt: row.closeAt,
        liquidityConfigured: row.currentLiquidityVersion !== null,
        statusEventAt: statusEvent?.createdAt ?? null,
        attempt,
        knownResultHoldActive: hold !== null,
      },
      now,
    ),
    knownResultHold:
      hold === null
        ? null
        : { setBy, setAt: hold.setAt.toISOString(), reason: hold.reason, source: hold.source },
    warnings,
  };
}
