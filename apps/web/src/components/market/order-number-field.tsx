'use client';

import { Field, HStack, Input, Text } from '@chakra-ui/react';
import {
  ORDER_BUDGET_MAX_COIN,
  ORDER_QTY_MAX,
  PRICE_MAX,
  PRICE_MIN,
  formatCoin,
} from '@buddha/shared';
import type { ReactNode } from 'react';
import { copy } from '@/copy';
import { formatContracts } from '@/lib/market-admin';
import type { FieldProblem, OrderField } from '@/lib/order-panel';

const FIELD_TEXT = {
  qty: { label: copy.orderQty, unit: copy.unitContracts },
  budget: { label: copy.orderBudgetInput, unit: 'Coin' },
  limit: { label: copy.orderLimit, unit: 'Coin' },
};

/** The range line of a field: '1계약부터 1,000,000계약까지 입력할 수 있습니다.' */
function rangeText(field: OrderField): string {
  switch (field) {
    case 'qty':
      return `${formatContracts(1)}${copy.orderRangeFrom} ${formatContracts(ORDER_QTY_MAX)}${copy.orderRangeTo}`;
    case 'budget':
      return `${formatCoin(1)}${copy.orderRangeFrom} ${formatCoin(ORDER_BUDGET_MAX_COIN)}${copy.orderRangeTo}`;
    case 'limit':
      return `${formatCoin(PRICE_MIN)}${copy.orderRangeFrom} ${formatCoin(PRICE_MAX)}${copy.orderRangeTo}`;
  }
}

function problemText(field: OrderField, problem: FieldProblem | undefined): string | null {
  if (problem === undefined || problem === 'empty') return null;
  return problem === 'digits' ? copy.orderDigitsOnly : rangeText(field);
}

export interface OrderNumberFieldProps {
  field: OrderField;
  value: string;
  problem?: FieldProblem;
  disabled?: boolean;
  /** Omit for a read-only example. The live panel owns every edit. */
  onChange?: (text: string) => void;
  /** A button beside the field that fills it ('전량'). */
  action?: ReactNode;
}

/** A number field: text with the numeric keyboard, never `type=number` (it eats '1,000'). */
export function OrderNumberField({
  field,
  value,
  problem,
  disabled = false,
  onChange,
  action,
}: OrderNumberFieldProps) {
  const { label, unit } = FIELD_TEXT[field];
  const message = problemText(field, problem);
  return (
    <Field.Root invalid={message !== null} disabled={disabled}>
      <Field.Label>{label}</Field.Label>
      <HStack gap="2" w="full">
        <Input
          inputMode="numeric"
          enterKeyHint="done"
          autoComplete="off"
          value={value}
          readOnly={onChange === undefined}
          onChange={onChange && ((event) => onChange(event.target.value))}
          data-testid={`order-${field}`}
        />
        <Text flexShrink={0} color="fg.muted" fontSize="sm">
          {unit}
        </Text>
        {action}
      </HStack>
      {message !== null && <Field.ErrorText>{message}</Field.ErrorText>}
    </Field.Root>
  );
}
