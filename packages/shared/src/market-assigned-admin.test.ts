import { describe, expect, it } from 'vitest';
import { ADMIN_ACTION_TYPES } from './enums.js';
import {
  MARKET_ASSIGNED_ADMIN_SOURCES,
  adminMarketAssignedAdminSchema,
  changeMarketAssignedAdminBodySchema,
} from './market-assigned-admin.js';
import { CONTENT_VERSION_ITEMS } from './market-review.js';
import { RULE_VERSION_ITEMS } from './market-supplement.js';
import { MARKET_WORK_ACTION_KIND, MARKET_WORK_ACTION_REASON } from './market-work.js';

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe('담당 관리자 (#401, ADR-0222; M15-D14)', () => {
  it('reads the stored one or the approver, with a nickname that may be gone', () => {
    expect(MARKET_ASSIGNED_ADMIN_SOURCES).toEqual(['assigned', 'approver']);
    for (const value of [
      { id: 'admin-1', nickname: '운영자1', source: 'assigned', isAdmin: true },
      // An approver who has lost the admin role since: #406's '공개 준비 경고' (ADR-0228).
      { id: 'admin-2', nickname: null, source: 'approver', isAdmin: false },
    ]) {
      expect(adminMarketAssignedAdminSchema.parse(value)).toEqual(value);
    }
    expect(
      adminMarketAssignedAdminSchema.safeParse({
        id: 'a',
        nickname: null,
        source: 'creator',
        isAdmin: true,
      }).success,
    ).toBe(false);
    expect(
      adminMarketAssignedAdminSchema.safeParse({ id: 'a', nickname: null, source: 'assigned' })
        .success,
    ).toBe(false);
  });

  it('changes with the account, a reason and the admin on screen', () => {
    const body = { assignedAdminId: 'admin-2', reason: ' 휴가 ', expectedAccountId: 'admin-1' };
    expect(changeMarketAssignedAdminBodySchema.parse(body)).toEqual({ ...body, reason: '휴가' });
    for (const field of ['assignedAdminId', 'reason', 'expectedAccountId'] as const) {
      const { [field]: _gone, ...without } = body;
      expect(issuePaths(changeMarketAssignedAdminBodySchema.safeParse(without)), field).toEqual([
        field,
      ]);
    }
    expect(
      issuePaths(changeMarketAssignedAdminBodySchema.safeParse({ ...body, reason: '  ' })),
    ).toEqual(['reason']);
    expect(
      issuePaths(changeMarketAssignedAdminBodySchema.safeParse({ ...body, assignedAdminId: '' })),
    ).toEqual(['assignedAdminId']);
  });

  it('is no version item, and its change is a recorded 그 밖 entry (M15-D10)', () => {
    const versioned: readonly string[] = [...CONTENT_VERSION_ITEMS, ...RULE_VERSION_ITEMS];
    expect(versioned).not.toContain('assignedAdmin');
    expect(versioned).not.toContain('assignedAdminId');
    expect(ADMIN_ACTION_TYPES).toContain('market_assigned_admin_change');
    expect(MARKET_WORK_ACTION_KIND.market_assigned_admin_change).toBe('other');
    expect(MARKET_WORK_ACTION_REASON.market_assigned_admin_change).toBe('recorded');
  });
});
