/**
 * 담당 관리자 (#401, ADR-0222; M15-D14, N07 §4.1 '운영 설정'): who may be named, and how a market's
 * is read. The writes are MarketAdminService's — the draft's create and edit, the approval and
 * `changeAssignedAdmin`.
 */
import { lockAdminRoles, schema } from '@buddha/db';
import { ASSIGNED_ADMIN_NOT_ADMIN, type AdminMarketAssignedAdmin } from '@buddha/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { fieldError, type Executor, type Tx } from './market-item-rules.js';
import { type MarketRow } from './market.service.js';

const { profiles } = schema;

/**
 * Refuses `accountId` as a 담당 관리자 unless it holds the admin role now, its account open:
 * VALIDATION_ERROR on `assignedAdminId`, ASSIGNED_ADMIN_NOT_ADMIN — an account that does not
 * exist too. Takes the admin roles' lock shared (`lockAdminRoles`), so a revoke cannot land
 * between this check and the caller's commit; call it after the market's lock and before the
 * clock (clock.ts). The trigger `markets_assigned_admin_is_admin` holds the same rule as a last
 * line.
 */
export async function assertAssignableAdmin(tx: Tx, accountId: string): Promise<void> {
  await lockAdminRoles(tx, 'shared');
  const [admin] = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(eq(profiles.userId, accountId), eq(profiles.role, 'admin'), isNull(profiles.closedAt)),
    )
    .limit(1);
  if (!admin) {
    throw fieldError('assignedAdminId', 'The account is not an admin', ASSIGNED_ADMIN_NOT_ADMIN);
  }
}

type AssignedAdminRow = Pick<MarketRow, 'id' | 'assignedAdminId'>;

/**
 * The 담당 관리자 `row` stores as the screen shows it, `{id, nickname, isAdmin}`, or null for a
 * market with none yet (before its approval). The nickname is null for an account closed since.
 * `isAdmin` is whether it holds the admin role now, its account open — false is the '공개 준비
 * 경고' of a market before its open (#406, ADR-0228; M15-D14; ADR-0222 I-6). A read: no lock on
 * the roles.
 */
export async function readAssignedAdmin(
  executor: Executor,
  row: AssignedAdminRow,
): Promise<AdminMarketAssignedAdmin | null> {
  return (await readAssignedAdmins(executor, [row])).get(row.id) ?? null;
}

/**
 * `readAssignedAdmin` of each of `rows` in one read, by market id, a market with none left out
 * (the admin list's page, #406).
 */
export async function readAssignedAdmins(
  executor: Executor,
  rows: readonly AssignedAdminRow[],
): Promise<Map<string, AdminMarketAssignedAdmin>> {
  const named = rows.flatMap((row) =>
    row.assignedAdminId === null ? [] : [{ marketId: row.id, id: row.assignedAdminId }],
  );
  if (named.length === 0) return new Map();
  const profileRows = await executor
    .select({
      userId: profiles.userId,
      nickname: profiles.nickname,
      role: profiles.role,
      closedAt: profiles.closedAt,
    })
    .from(profiles)
    .where(inArray(profiles.userId, [...new Set(named.map(({ id }) => id))]));
  const byId = new Map(profileRows.map((profile) => [profile.userId, profile]));
  return new Map(
    named.map(({ marketId, id }) => {
      const profile = byId.get(id);
      return [
        marketId,
        {
          id,
          nickname: profile?.nickname ?? null,
          isAdmin: profile?.role === 'admin' && profile.closedAt === null,
        },
      ];
    }),
  );
}
