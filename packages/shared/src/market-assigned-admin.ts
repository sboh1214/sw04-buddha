import * as z from 'zod';
import { adminAccountIdSchema } from './admin-accounts.js';
import { approvalReasonSchema } from './approvals.js';
import { expectedAccountIdSchema } from './expected-account.js';

/**
 * 담당 관리자 (#401, ADR-0222; M15-D14 '시장마다 담당 관리자 1명을 승인 전 필수로 지정. 승인 뒤에는
 * 사유와 함께 재승인 없이 바꾸고 … §3.3의 검토 담당 표시와는 별개'; N07 §4.1 '운영 설정 | 봇 설정
 * 버전·배정 예산·담당자'): one admin account per market, `markets.assigned_admin_id`.
 *
 * - A draft names it in its form, as any field (`assignedAdminId` of the create and edit bodies);
 *   the open-items check asks for it (`assignedAdmin`) on a draft made by the new paths.
 * - From the review on it changes by its own write, with a reason
 *   (`changeMarketAssignedAdminBodySchema`), never by the edit: no new review, no released
 *   approval, no 내용 버전 (M15-D10 leaves 담당자 out of both; ADR-0220 I-11).
 * - Only an account holding the admin role, not closed, is named (`ASSIGNED_ADMIN_NOT_ADMIN`) —
 *   the API refuses any other, and migration 0091's trigger does too. An admin who loses the role
 *   afterwards stays named, and a market before its open shows the 공개 준비 경고 for it (#406,
 *   ADR-0228: `assignedAdmin.isAdmin`, `openReadiness.warnings`).
 * - M15-D40 '담당자는 승인한 관리자로 채운다': a `legacy_open_items` market approved with none is
 *   named the approving admin by the approval. One approved before #401 has none stored and reads
 *   its last approver (`source: 'approver'`) — no row was rewritten (ADR-0222 I-3).
 */

/** Where a market's 담당 관리자 comes from: stored, or read as its last review's approver. */
export const MARKET_ASSIGNED_ADMIN_SOURCES = ['assigned', 'approver'] as const;
export type MarketAssignedAdminSource = (typeof MARKET_ASSIGNED_ADMIN_SOURCES)[number];

/**
 * `AdminMarket.assignedAdmin`: the account and its nickname (null for one closed since), where it
 * comes from — `assigned`, the stored one; `approver`, none stored on a market past its review,
 * read as the admin who approved its last review (ADR-0222 I-3) — and whether it holds the admin
 * role now, its account open (`isAdmin`: false is #406's '공개 준비 경고' before the open). Null:
 * none.
 */
export const adminMarketAssignedAdminSchema = z
  .object({
    id: z.string(),
    nickname: z.string().nullable(),
    source: z.enum(MARKET_ASSIGNED_ADMIN_SOURCES),
    isAdmin: z.boolean(),
  })
  .meta({ id: 'AdminMarketAssignedAdmin' });
export type AdminMarketAssignedAdmin = z.infer<typeof adminMarketAssignedAdminSchema>;

/** The detail of `assignedAdminId` naming an account that is no admin now (or none at all). */
export const ASSIGNED_ADMIN_NOT_ADMIN = 'not an admin';
/** The detail of a change naming the 담당 관리자 the market has already. */
export const ASSIGNED_ADMIN_UNCHANGED = 'unchanged';
/** The detail of an edit naming `assignedAdminId` past the draft: it changes with a reason. */
export const ASSIGNED_ADMIN_CHANGE_WITH_REASON = 'change with a reason';

/**
 * `POST /admin/markets/:id/assigned-admin` (#401, M15-D14): a market past its draft names another
 * 담당 관리자, by one admin with the reason — every status but the draft, whose form names it. The
 * approval, the 내용 버전 and the rule version stay as they are.
 */
export const changeMarketAssignedAdminBodySchema = z
  .object({
    assignedAdminId: adminAccountIdSchema,
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'ChangeMarketAssignedAdminBody' });
export type ChangeMarketAssignedAdminBody = z.infer<typeof changeMarketAssignedAdminBodySchema>;

/**
 * The `market_assigned_admin_change` record's payload: the 담당 관리자 before — as the screen showed
 * it, the last approver of a market that stored none (`beforeSource`), null for none — the one
 * after and the reason.
 */
export interface MarketAssignedAdminChangePayload {
  before: string | null;
  beforeSource: MarketAssignedAdminSource | null;
  after: string;
  reason: string;
}
