import { useForm } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { EMPTY_MARKET_FORM, type MarketFormValues } from '@/lib/market-form';
import { renderWithQueries } from '@/test/render';
import { MarketAssignedAdminField } from './market-assigned-admin-field';

/** `useAdmins`' key (hooks/use-admin-accounts.ts): the accounts that hold the admin role now. */
const ADMINS_KEY = ['admin', 'admins', 'list'] as const;
const ADMINS = [
  { id: 'admin-1', nickname: '운영자' },
  { id: 'admin-2', nickname: '검수자' },
];

/** The field inside a form holding `assignedAdminId`, as the market form mounts it. */
function Field({ assignedAdminId }: { assignedAdminId: string }) {
  const form = useForm<MarketFormValues>({
    defaultValues: { ...EMPTY_MARKET_FORM, assignedAdminId },
  });
  return <MarketAssignedAdminField form={form} disabled={false} />;
}

/** Drawn with the admins read (`admins`), or none read yet (null). */
const draw = (assignedAdminId: string, admins: readonly unknown[] | null = ADMINS) =>
  renderWithQueries(
    <Field assignedAdminId={assignedAdminId} />,
    admins === null ? [] : [[ADMINS_KEY, admins]],
  );

/** The select's options as drawn: value, text, and whether selected or disabled. */
function options(html: string) {
  return [...html.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(
    ([, attributes = '', text]) => ({
      value: /value="([^"]*)"/.exec(attributes)?.[1],
      text,
      selected: attributes.includes('selected'),
      disabled: attributes.includes('disabled'),
    }),
  );
}

/**
 * The draft form's 담당 관리자 select (#401, ADR-0222): '고르지 않음' and the accounts that hold the
 * admin role now. A stored account that has since lost the role keeps an option of its own, off,
 * so the select shows it and '고르지 않음' is a change that clears it.
 */
describe('MarketAssignedAdminField', () => {
  it('draws none and every admin, the stored one selected', () => {
    expect(options(draw('admin-2'))).toEqual([
      { value: '', text: copy.adminMarketAssignedAdminNone, selected: false, disabled: false },
      { value: 'admin-1', text: '운영자', selected: false, disabled: false },
      { value: 'admin-2', text: '검수자', selected: true, disabled: false },
    ]);
    expect(options(draw('')).filter((option) => option.selected)).toEqual([
      { value: '', text: copy.adminMarketAssignedAdminNone, selected: true, disabled: false },
    ]);
  });

  it('keeps a stored account that lost the role as a disabled option, selected', () => {
    expect(options(draw('admin-gone'))).toEqual([
      { value: '', text: copy.adminMarketAssignedAdminNone, selected: false, disabled: false },
      {
        value: 'admin-gone',
        text: copy.adminMarketAssignedAdminFormer,
        selected: true,
        disabled: true,
      },
      { value: 'admin-1', text: '운영자', selected: false, disabled: false },
      { value: 'admin-2', text: '검수자', selected: false, disabled: false },
    ]);
    // Not while the list is unread: every stored pick would look lost.
    expect(options(draw('admin-gone', null)).map((option) => option.value)).toEqual(['']);
  });
});
