/**
 * 공개 준비 (#406, ADR-0228; N07 §4.4, M15-D12·D14): how the admin screens read a market before its
 * open — its '공개 보류' (a due SCHEDULED market not open, with the reasons its last open attempt
 * recorded, `openHoldOf`), its active '결과 선공개 의심' hold and its '공개 준비 경고'. A read: it
 * locks nothing, and what it shows may be a minute behind the scan, which says when it checked.
 */
import {
  readKnownResultHolds,
  readMarketMakerOpenAttempts,
  readMarketMakerSettings,
  schema,
  type KnownResultHold,
} from '@buddha/db';
import {
  type AdminMarketAssignedAdmin,
  type AdminMarketOpenReadiness,
  type OpenWarning,
  isBeforeOpen,
  openHoldOf,
} from '@buddha/shared';
import { inArray } from 'drizzle-orm';
import { type Executor } from './market-item-rules.js';
import { type MarketRow } from './market.service.js';

const { marketEvents, profiles } = schema;

/** A market past its open, or none before it: nothing to show. */
export const NO_OPEN_READINESS: AdminMarketOpenReadiness = {
  hold: null,
  knownResultHold: null,
  warnings: [],
};

/** A market and its 담당 관리자 as the screen shows it (`readAssignedAdmin`). */
export interface OpenReadinessEntry {
  row: Pick<MarketRow, 'id' | 'status' | 'scheduledOpenAt' | 'closeAt' | 'statusEventId'>;
  assignedAdmin: AdminMarketAssignedAdmin | null;
}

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
  row: OpenReadinessEntry['row'],
  assignedAdmin: AdminMarketAssignedAdmin | null,
  now: Date,
): Promise<AdminMarketOpenReadiness> {
  const [readiness] = await readOpenReadinessOf(executor, [{ row, assignedAdmin }], now);
  return readiness ?? NO_OPEN_READINESS;
}

/**
 * `readOpenReadiness` of each entry, in its order, in six reads at most whatever their number — the
 * holds, their setters' profiles, and for the due SCHEDULED markets their open attempts, status
 * events and the bot settings (the ones to decide first) — so the admin list's page costs as much
 * as one market (#406, ADR-0228). A market past its open reads nothing.
 */
export async function readOpenReadinessOf(
  executor: Executor,
  entries: readonly OpenReadinessEntry[],
  now: Date,
): Promise<AdminMarketOpenReadiness[]> {
  const before = entries.filter(({ row }) => isBeforeOpen(row.status)).map(({ row }) => row);
  if (before.length === 0) return entries.map(() => NO_OPEN_READINESS);
  const holds = await readKnownResultHolds(
    executor,
    before.map((row) => row.id),
  );
  const nicknames = await setterNicknames(executor, [...holds.values()]);
  const due = before.filter(
    (row) =>
      row.status === 'scheduled' &&
      row.scheduledOpenAt !== null &&
      row.scheduledOpenAt.getTime() <= now.getTime(),
  );
  const attempts = await readMarketMakerOpenAttempts(
    executor,
    due.map((row) => row.id),
  );
  const settings = due.length === 0 ? null : await readMarketMakerSettings(executor);
  const settingKeys = settings === null || settings.kind === 'ready' ? [] : settings.keys;
  const statusEventIds = due.flatMap((row) =>
    row.statusEventId === null ? [] : [row.statusEventId],
  );
  const statusEvents =
    statusEventIds.length === 0
      ? []
      : await executor
          .select({ id: marketEvents.id, createdAt: marketEvents.createdAt })
          .from(marketEvents)
          .where(inArray(marketEvents.id, statusEventIds));
  const statusEventAt = new Map(statusEvents.map((event) => [event.id, event.createdAt]));
  const dueIds = new Set(due.map((row) => row.id));
  return entries.map(({ row, assignedAdmin }) => {
    if (!isBeforeOpen(row.status)) return NO_OPEN_READINESS;
    const hold = holds.get(row.id) ?? null;
    const warnings: OpenWarning[] =
      assignedAdmin !== null && !assignedAdmin.isAdmin ? ['assigned_admin_not_admin'] : [];
    return {
      hold: openHoldOf(
        {
          status: row.status,
          scheduledOpenAt: row.scheduledOpenAt,
          closeAt: row.closeAt,
          statusEventAt:
            dueIds.has(row.id) && row.statusEventId !== null
              ? (statusEventAt.get(row.statusEventId) ?? null)
              : null,
          attempt: attempts.get(row.id) ?? null,
          knownResultHoldActive: hold !== null,
          settingKeys,
        },
        now,
      ),
      knownResultHold:
        hold === null
          ? null
          : {
              id: String(hold.eventId),
              setBy:
                hold.setBy === null
                  ? null
                  : { id: hold.setBy, nickname: nicknames.get(hold.setBy) ?? null },
              setAt: hold.setAt.toISOString(),
              reason: hold.reason,
              source: hold.source,
            },
      warnings,
    };
  });
}

/** The nicknames of the admins who set `holds`, by account id (null for one closed since). */
async function setterNicknames(
  executor: Executor,
  holds: readonly KnownResultHold[],
): Promise<Map<string, string | null>> {
  const ids = [...new Set(holds.flatMap((hold) => (hold.setBy === null ? [] : [hold.setBy])))];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ userId: profiles.userId, nickname: profiles.nickname })
    .from(profiles)
    .where(inArray(profiles.userId, ids));
  return new Map(rows.map((row) => [row.userId, row.nickname]));
}
