'use client';

import { Alert } from '@chakra-ui/react';
import { type Me } from '@/lib/api';
import { startGrantNoticeText } from '@/lib/wallet';

/**
 * Why the balance has no start Coin (`startGrantNoticeText`): it waits for its amount (ADR-0069
 * decision 4 #70), or the account's number had its own already — `data-status` says which — and
 * nothing otherwise. Under the balance it explains, which is still the account's real one — 0 for
 * a new account — wherever MY shows that balance as the wallet's: the wallet's balance card
 * (`/my/wallet`) and MY 요약's wallet preview (owner decision 2026-10-18). When the worker pays a
 * waiting grant, `user:balance` moves the figure and asks for the profile again
 * (`applyBalanceEvent`), which takes the notice away in both.
 *
 * An info alert with no `role`: it is there from the moment the balance is, not news to announce,
 * like the wallet's fixed notice.
 */
export function StartGrantNotice({
  me,
  testId,
  mt,
  size,
}: {
  me: Pick<Me, 'startGrant'> | undefined;
  testId: string;
  mt?: string;
  size?: 'sm' | 'md';
}) {
  const text = startGrantNoticeText(me);
  if (text === null) return null;
  return (
    <Alert.Root
      status="info"
      mt={mt}
      size={size}
      data-testid={testId}
      data-status={me?.startGrant?.status}
    >
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{text}</Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}
