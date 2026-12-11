'use client';

import { Field, NativeSelect } from '@chakra-ui/react';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { copy } from '@/copy';
import { useAdmins } from '@/hooks/use-admin-accounts';
import { formerAssignedAdmin } from '@/lib/market-assigned-admin';
import { type MarketFormValues } from '@/lib/market-form';

interface MarketAssignedAdminFieldProps {
  form: UseFormReturn<MarketFormValues>;
  disabled: boolean;
}

/**
 * 담당 관리자 (#401, ADR-0222; M15-D14): a draft's select of the accounts that hold the admin role
 * now (`GET /admin/admins`), '고르지 않음' first. 검수 제출 needs one on a draft the form made
 * (M15-D40); the API refuses an account that is no admin, and so does the database. Past the
 * draft the field is not drawn: the 운영 설정 card changes it with a reason.
 *
 * Controlled (`Controller`), not registered: the list arrives after the form's reset, and a
 * registered select written before its option exists would show '고르지 않음' for a stored pick. A
 * stored account that has since lost the role is in no list: once the list is read it gets a
 * disabled option of its own ('관리자 권한을 잃은 계정', `formerAssignedAdmin`), so the select shows
 * that a pick is stored and '고르지 않음' is a change that clears it — the form keeps the id, which
 * is never sent unless the admin picks another.
 */
export function MarketAssignedAdminField({ form, disabled }: MarketAssignedAdminFieldProps) {
  const {
    control,
    formState: { errors },
  } = form;
  const admins = useAdmins();
  return (
    <Field.Root invalid={!!errors.assignedAdminId} disabled={disabled} maxW="md">
      <Field.Label>{copy.adminMarketAssignedAdmin}</Field.Label>
      <Controller
        name="assignedAdminId"
        control={control}
        render={({ field }) => (
          <NativeSelect.Root>
            <NativeSelect.Field
              data-testid="market-assigned-admin"
              name={field.name}
              ref={field.ref}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
            >
              <option value="">{copy.adminMarketAssignedAdminNone}</option>
              {formerAssignedAdmin(field.value, admins.data) && (
                <option value={field.value} disabled>
                  {copy.adminMarketAssignedAdminFormer}
                </option>
              )}
              {(admins.data ?? []).map((admin) => (
                <option key={admin.id} value={admin.id}>
                  {admin.nickname}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        )}
      />
      <Field.HelperText>{copy.adminMarketAssignedAdminHint}</Field.HelperText>
      <Field.ErrorText>{errors.assignedAdminId?.message}</Field.ErrorText>
    </Field.Root>
  );
}
