import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { type ReconciliationHoldDetail, type ReconciliationResult } from '@/lib/api';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import {
  AdminReconciliation,
  ReconciliationResultCard,
  ReconciliationResultRows,
} from './admin-reconciliation';

const AT = '2026-11-09T01:00:00.000Z';
const row: ReconciliationHoldDetail = {
  hold: {
    id: '00000000-0000-4000-8000-000000000001',
    scope: 'account',
    targetKey: 'user:holder',
    marketId: null,
    userId: 'holder',
    failureResultId: '10',
    pauseId: null,
    startedAt: AT,
    recoveredAt: null,
  },
  latestResult: {
    id: '11',
    scope: 'account',
    targetKey: 'user:holder',
    marketId: null,
    accountId: '1',
    userId: 'holder',
    source: 'manual',
    passed: true,
    checkedAt: AT,
    ledgerCursor: '3',
    findings: [],
    facts: {},
  },
  recovery: null,
  market: null,
  user: { id: 'holder', nickname: '보유자' },
};
const draw = (operator: string | undefined, item = row) =>
  renderWithQueries(<AdminReconciliation />, [
    ...(operator ? [[['me'], { id: operator }] as const] : []),
    [
      ['admin', 'reconciliation', 'holds', false],
      { pages: [{ items: [item], nextCursor: null }], pageParams: [undefined] },
    ],
    [
      ['admin', 'reconciliation', 'results', false],
      { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] },
    ],
  ]);
const off = (html: string, id: string) =>
  Object.hasOwn(byTestId(html, id)?.attributes ?? {}, 'disabled');

describe('reconciliation screen', () => {
  const button = `reconciliation-recover-${row.hold.id}`;
  it('shows a clean audit and the hold it leaves in place, which one operator may recover', () => {
    const html = draw('a');
    expect(html).toContain(copy.reconciliationPassed);
    expect(html).toContain(copy.reconciliationHeld);
    expect(html).toContain(copy.reconciliationAccountHoldHint);
    expect(html).not.toContain(copy.reconciliationRecoverNeedsPass);
    expect(byTestId(html, button)?.text).toBe(copy.reconciliationRecover);
    expect(off(html, button)).toBe(false);
    expect(off(draw(undefined), button)).toBe(true);
  });
  it('says the recovery rechecks when the last audit did not pass', () => {
    const html = draw('a', { ...row, latestResult: { ...row.latestResult!, passed: false } });
    expect(html).toContain(copy.reconciliationRecoverNeedsPass);
    expect(off(html, button)).toBe(false);
  });
  it('sends a PAUSED market to its own page and offers no recovery here', () => {
    const paused = {
      ...row,
      market: {
        id: '00000000-0000-4000-8000-000000000004',
        title: '검증 시장',
        status: 'paused' as const,
      },
    };
    const html = draw('b', paused);
    expect(html).toContain(copy.reconciliationPausePath);
    expect(html).toContain(`/admin/markets/${paused.market.id}`);
    expect(byTestId(html, button)).toBeUndefined();
  });
  it.each(['market', 'account'] as const)(
    'stops claiming a recovered %s is held and shows who recovered it, when and why',
    (scope) => {
      const marketId = '00000000-0000-4000-8000-000000000004';
      const item: ReconciliationHoldDetail = {
        ...row,
        hold: {
          ...row.hold,
          scope,
          marketId: scope === 'market' ? marketId : null,
          userId: scope === 'account' ? 'holder' : null,
          targetKey: scope === 'market' ? `market:${marketId}` : 'user:holder',
        },
        market:
          scope === 'market' ? { id: marketId, title: '복구된 시장', status: 'cancelled' } : null,
        user: scope === 'account' ? row.user : null,
      };
      const hint =
        scope === 'market' ? copy.reconciliationMarketHoldHint : copy.reconciliationAccountHoldHint;
      expect(draw('b', item)).toContain(hint);
      const html = draw('b', {
        ...item,
        hold: { ...item.hold, recoveredAt: AT },
        recovery: {
          resultId: '11',
          recoveredBy: { id: 'b', nickname: '복구운영자' },
          reason: '최신 대사를 확인했습니다.',
          recoveredAt: AT,
        },
      });
      expect(html).toContain(copy.reconciliationRecovered);
      const recovery = byTestId(html, `reconciliation-recovery-${row.hold.id}`)?.text;
      expect(recovery).toContain(copy.reconciliationRecoveredAt);
      expect(recovery).toContain(`${copy.reconciliationRecoveredBy} 복구운영자`);
      expect(recovery).toContain('최신 대사를 확인했습니다.');
      expect(html).not.toContain(hint);
      expect(byTestId(html, button)).toBeUndefined();
      expect(byTestId(html, `reconciliation-rerun-${row.hold.id}`)).toBeUndefined();
    },
  );
  it('links a market’s result to the market, and names no target for the Coin supply', () => {
    const marketId = '00000000-0000-4000-8000-000000000004';
    const target = (result: Partial<ReconciliationResult>) => {
      const html = renderWithQueries(
        <ReconciliationResultCard result={{ ...row.latestResult!, ...result }} />,
      );
      return {
        text: byTestId(html, 'reconciliation-result-target')?.text,
        href: byTagName(html, 'a')[0]?.attributes.href,
      };
    };
    expect(target({ scope: 'market', marketId, targetKey: `market:${marketId}` })).toEqual({
      text: `${copy.reconciliationTarget} ${marketId}`,
      href: `/admin/markets/${marketId}`,
    });
    expect(target({ scope: 'supply', targetKey: 'supply' })).toEqual({});
    expect(target({})).toEqual({ text: `${copy.reconciliationTarget} user:holder` });
  });
  it('offers the mismatches alone, off at first, and says what an empty list means', () => {
    const html = draw('a');
    const filter = byTestId(html, 'reconciliation-results-failed-only');
    expect(filter?.text).toBe(copy.reconciliationFailedOnly);
    expect(filter?.attributes['data-state']).toBe('unchecked');
    expect(byTestId(html, 'reconciliation-results-empty')?.text).toBe(copy.reconciliationNoResults);
    const rows = (failedOnly: boolean, items: ReconciliationResult[]) =>
      renderWithQueries(
        <ReconciliationResultRows
          rows={items}
          failedOnly={failedOnly}
          onCorrection={() => undefined}
        />,
      );
    expect(byTestId(rows(true, []), 'reconciliation-results-empty')?.text).toBe(
      '불일치가 없습니다.',
    );
    const failed = { ...row.latestResult!, passed: false };
    const filled = rows(true, [failed]);
    expect(byTestId(filled, `reconciliation-result-${failed.id}`)).toBeDefined();
    expect(byTestId(filled, 'reconciliation-results-empty')).toBeUndefined();
  });
  it('shows exact large Coin values and a Korean finding label', () => {
    const html = renderWithQueries(
      <ReconciliationResultCard
        result={{
          ...row.latestResult!,
          passed: false,
          findings: [
            {
              code: 'account_balance',
              expected: '900719925474099312345',
              actual: '900719925474099312346',
            },
          ],
        }}
      />,
    );
    expect(html).toContain(copy.reconciliationFindingAccountBalance);
    expect(html).toContain('900719925474099312345');
    expect(html).toContain('900719925474099312346');
  });
  it.each([
    ['closed_position_holder', copy.reconciliationFindingClosedHolder, '1'],
    ['empty_position_cost', copy.reconciliationFindingEmptyCost, '9007199254740993'],
  ] as const)(
    'explains %s as a failed contract audit with its exact evidence',
    (code, label, actual) => {
      const html = renderWithQueries(
        <ReconciliationResultCard
          result={{
            ...row.latestResult!,
            passed: false,
            scope: 'market',
            marketId: '00000000-0000-4000-8000-000000000004',
            targetKey: 'market:00000000-0000-4000-8000-000000000004',
            accountId: null,
            userId: null,
            findings: [{ code, expected: '0', actual, detail: 'holder:YES' }],
          }}
        />,
      );
      expect(html).toContain(copy.reconciliationFailed);
      expect(html).toContain(label);
      expect(html).toContain(`${copy.reconciliationExpected} 0`);
      expect(html).toContain(`${copy.reconciliationActual} ${actual}`);
      expect(html).toContain('holder:YES');
      expect(html).not.toContain(code);
    },
  );
});
