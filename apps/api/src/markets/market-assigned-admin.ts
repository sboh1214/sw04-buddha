/**
 * 담당 관리자 (#401, ADR-0222; M15-D14, N07 §4.1 '운영 설정'): who may be named, and how a market's
 * is read. The writes are MarketAdminService's — the draft's create and edit, the approval and
 * `changeAssignedAdmin`.
 */
import { lockAdminRoles, schema } from '@buddha/db';
import {
  ASSIGNED_ADMIN_NOT_ADMIN,
  MARKET_REVIEW_APPROVAL_KIND,
  type AdminMarketAssignedAdmin,
  type MarketStatus,
} from '@buddha/shared';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { fieldError, type Executor, type Tx } from './market-item-rules.js';
import { type MarketRow } from './market.service.js';

const { approvalRequests, profiles } = schema;

/** The statuses whose review is behind them: an approval stands, or once stood. */
const PAST_REVIEW: ReadonlySet<MarketStatus> = new Set<MarketStatus>([
  'scheduled',
  'open',
  'paused',
  'closed',
  'provisional',
  'resolved',
  'settling',
  'settled',
  'cancelled',
]);

/**
 * Refuses `accountId` as a 담당 관리자 unless it holds the admin role now, its account open:
 * VALIDATION_ERROR on `assignedAdminId`, ASSIGNED_ADMIN_NOT_ADMIN — an account that does not
 * exist too. Takes the admin roles' lock shared (`lockAdminRoles`), so a revoke cannot land
 * between this check and the caller's commit; call it after the market's lock and before the
 * clock (clock.ts). Migration 0091's trigger holds the same rule as a last line.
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

/**
 * The admin who approved each of `marketIds`' last review — the decider of its latest approved
 * `market_review` request — by market id; none for a market opened before the review, or a seed
 * 개장 예정 one the seed wrote. One read (`approval_requests_target_idx`), DISTINCT ON the market.
 */
async function lastApprovers(
  executor: Executor,
  marketIds: readonly string[],
): Promise<Map<string, string>> {
  if (marketIds.length === 0) return new Map();
  const rows = await executor
    .selectDistinctOn([approvalRequests.targetId], {
      targetId: approvalRequests.targetId,
      decidedBy: approvalRequests.decidedBy,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        inArray(approvalRequests.targetId, [...marketIds]),
        eq(approvalRequests.status, 'approved'),
      ),
    )
    .orderBy(
      approvalRequests.targetId,
      desc(approvalRequests.decidedAt),
      desc(approvalRequests.id),
    );
  const approvers = new Map<string, string>();
  for (const { targetId, decidedBy } of rows) {
    if (targetId !== null && decidedBy !== null) approvers.set(targetId, decidedBy);
  }
  return approvers;
}

type AssignedAdminRow = Pick<MarketRow, 'id' | 'status' | 'assignedAdminId'>;

/**
 * The 담당 관리자 of `row` as the screen shows it, `{id, nickname, source, isAdmin}`, or null:
 * - the stored one (`assigned`);
 * - none stored on a market past its review — one approved before #401, the 547 production
 *   opened by ADR-0214 among them — its last review's approver (`approver`), as M15-D40 says
 *   ('담당자는 승인한 관리자로 채운다') and no row was rewritten to say (ADR-0222 I-3). A draft
 *   or a market in REVIEW reads none: its approval, if one stood, was released.
 * The nickname is null for an account closed since. `isAdmin` is whether it holds the admin role
 * now, its account open — false is the '공개 준비 경고' of a market before its open (#406,
 * ADR-0228; M15-D14), for either source (ADR-0222 I-3·I-6). A read: no lock on the roles.
 */
export async function readAssignedAdmin(
  executor: Executor,
  row: AssignedAdminRow,
): Promise<AdminMarketAssignedAdmin | null> {
  return (await readAssignedAdmins(executor, [row])).get(row.id) ?? null;
}

/**
 * `readAssignedAdmin` of each of `rows` in two reads at most — the approvers of those storing
 * none, then the profiles — by market id, a market with none left out (the admin list's page,
 * #406).
 */
export async function readAssignedAdmins(
  executor: Executor,
  rows: readonly AssignedAdminRow[],
): Promise<Map<string, AdminMarketAssignedAdmin>> {
  const approvers = await lastApprovers(
    executor,
    rows
      .filter((row) => row.assignedAdminId === null && PAST_REVIEW.has(row.status))
      .map((row) => row.id),
  );
  const ids = new Map<string, { id: string; stored: boolean }>();
  for (const row of rows) {
    const stored = row.assignedAdminId;
    const id = stored ?? approvers.get(row.id) ?? null;
    if (id !== null) ids.set(row.id, { id, stored: stored !== null });
  }
  const accounts = [...new Set([...ids.values()].map(({ id }) => id))];
  const profileRows =
    accounts.length === 0
      ? []
      : await executor
          .select({
            userId: profiles.userId,
            nickname: profiles.nickname,
            role: profiles.role,
            closedAt: profiles.closedAt,
          })
          .from(profiles)
          .where(inArray(profiles.userId, accounts));
  const byId = new Map(profileRows.map((profile) => [profile.userId, profile]));
  const shown = new Map<string, AdminMarketAssignedAdmin>();
  for (const [marketId, { id, stored }] of ids) {
    const profile = byId.get(id);
    shown.set(marketId, {
      id,
      nickname: profile?.nickname ?? null,
      source: stored ? 'assigned' : 'approver',
      isAdmin: profile?.role === 'admin' && profile.closedAt === null,
    });
  }
  return shown;
}
