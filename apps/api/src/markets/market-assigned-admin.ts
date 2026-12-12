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
import { and, desc, eq, isNull } from 'drizzle-orm';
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
 * The admin who approved `marketId`'s last review — the decider of its latest approved
 * `market_review` request — or null for none (a market opened before the review, or a seed 개장
 * 예정 one the seed wrote). One indexed read (`approval_requests_target_idx`).
 */
async function lastApprover(executor: Executor, marketId: string): Promise<string | null> {
  const [row] = await executor
    .select({ decidedBy: approvalRequests.decidedBy })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        eq(approvalRequests.targetId, marketId),
        eq(approvalRequests.status, 'approved'),
      ),
    )
    .orderBy(desc(approvalRequests.decidedAt), desc(approvalRequests.id))
    .limit(1);
  return row?.decidedBy ?? null;
}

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
  row: Pick<MarketRow, 'id' | 'status' | 'assignedAdminId'>,
): Promise<AdminMarketAssignedAdmin | null> {
  const stored = row.assignedAdminId;
  const id = stored ?? (PAST_REVIEW.has(row.status) ? await lastApprover(executor, row.id) : null);
  if (id === null) return null;
  const [profile] = await executor
    .select({ nickname: profiles.nickname, role: profiles.role, closedAt: profiles.closedAt })
    .from(profiles)
    .where(eq(profiles.userId, id))
    .limit(1);
  return {
    id,
    nickname: profile?.nickname ?? null,
    source: stored === null ? 'approver' : 'assigned',
    isAdmin: profile?.role === 'admin' && profile.closedAt === null,
  };
}
