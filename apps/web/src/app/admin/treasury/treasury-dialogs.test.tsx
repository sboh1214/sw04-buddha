import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { byTestId, renderWithQueries } from '@/test/render';
import { treasury } from '@/test/treasury';
import type * as ReviewDialogs from '../markets/[id]/market-review-dialogs';
import { TreasuryIssueDialog, TreasuryIssueFacts } from './treasury-dialogs';

// Replace only the portal container. The real form and submit guard render.
vi.mock('../markets/[id]/market-review-dialogs', async (importOriginal) => {
  const original = await importOriginal<typeof ReviewDialogs>();
  return {
    ...original,
    ReviewDialogShell: (props: ComponentProps<typeof ReviewDialogs.ReviewDialogShell>) => (
      <section data-testid={props.testId}>
        {props.children}
        <button data-testid="dialog-confirm" disabled={props.confirmDisabled}>
          {props.confirmLabel}
        </button>
      </section>
    ),
  };
});

describe('the issuance dialog', () => {
  it('opens on the amount and the reason, and its button only leads to the confirm step', () => {
    const html = renderWithQueries(
      <TreasuryIssueDialog operatorId="admin-a" onClose={() => undefined} />,
      [[['me'], { id: 'admin-a' }]],
    );
    expect(byTestId(html, 'treasury-issue-amount')).toBeDefined();
    expect(byTestId(html, 'treasury-issue-reason')).toBeDefined();
    expect(byTestId(html, 'treasury-issue-facts')).toBeUndefined();
    const next = byTestId(html, 'dialog-confirm');
    expect(next?.text).toBe(copy.treasuryIssueNext);
    expect(next?.attributes).toHaveProperty('disabled');
  });

  it('confirms the amount, the available Coin after it and the reason', () => {
    const facts = (row: ComponentProps<typeof TreasuryIssueFacts>['treasury'], unsettled = false) =>
      renderWithQueries(
        <TreasuryIssueFacts
          amountCoin="50000"
          reason="첫 개장 재원"
          treasury={row}
          unsettled={unsettled}
        />,
      );
    const html = facts(treasury);
    expect(byTestId(html, 'treasury-issue-amount-fact')?.text).toContain('50,000');
    expect(byTestId(html, 'treasury-issue-after-fact')?.text).toContain('51,000');
    expect(byTestId(html, 'treasury-issue-reason-fact')?.text).toContain('첫 개장 재원');
    // No guess while the balance is unread or does not match the ledger.
    for (const unknown of [undefined, { ...treasury, status: 'inconsistent' as const }])
      expect(byTestId(facts(unknown), 'treasury-issue-after-fact')?.text).toContain(
        copy.treasuryIssueAvailableUnknown,
      );
    // The balance may hold the earlier send's Coin already, and this one may only repeat it.
    const after = byTestId(facts(treasury, true), 'treasury-issue-after-fact')?.text;
    expect(after).toContain(copy.treasuryIssueAfterUnsettled);
    expect(after).not.toContain('51,000');
  });
});
