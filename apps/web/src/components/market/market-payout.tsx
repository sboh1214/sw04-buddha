import { Card, Heading, Link as ChakraLink, Skeleton, Stack, Table, Text } from '@chakra-ui/react';
import { formatCoin, settlementPayoutPerContract } from '@buddha/shared';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { SERVICE_FACTS } from '@/legal/service-facts';
import { formatContracts } from '@/lib/market-admin';
import type { PersonalAreaView } from '@/lib/market-detail';
import {
  PAYOUT_RESULTS,
  payoutExample,
  personalPayout,
  type PayoutReading,
} from '@/lib/market-payout';
import { payoutLedgerPath } from '@/lib/wallet';

const examplePrice = 70;
const voidAmount = settlementPayoutPerContract('VOID', 'YES');
const voidExample = copy.marketPayoutVoidExample
  .replace('{price}', formatCoin(examplePrice))
  .replace('{amount}', formatCoin(voidAmount))
  .replace('{loss}', formatCoin(examplePrice - voidAmount));

/** '지갑에서 보기' beside a payout: the ledger rows it wrote. None for a payout of 0. */
export function PayoutWalletLink({
  marketId,
  amount,
  testId,
}: {
  marketId: string;
  amount: bigint;
  testId: string;
}) {
  if (amount <= 0n) return null;
  return (
    <ChakraLink
      asChild
      alignSelf="flex-start"
      minH={{ base: '44px', md: 'auto' }}
      fontSize="sm"
      colorPalette="brand"
      color="colorPalette.fg"
    >
      <NextLink href={payoutLedgerPath(marketId)} prefetch={false} data-testid={testId}>
        {copy.marketPayoutWallet}
      </NextLink>
    </ChakraLink>
  );
}

/** Both admin previews render the public table alone. The market detail
 * supplies its existing account-scoped reading after hydration. */
export function MarketPayout({
  testId,
  headingAs = 'h2',
  viewer = 'visitor',
  reading,
  marketId,
}: {
  testId: string;
  headingAs?: 'h2' | 'h4';
  viewer?: PersonalAreaView;
  reading?: PayoutReading;
  marketId?: string;
}) {
  const info = personalPayout(viewer, reading);
  return (
    <Card.Root data-testid={testId} minW="0" overflowWrap="anywhere">
      <Card.Header>
        <Heading as={headingAs} size="md">
          {copy.marketPayoutCriteria}
        </Heading>
      </Card.Header>
      <Card.Body gap="4">
        <Table.Root
          size="sm"
          tableLayout="fixed"
          aria-label={copy.marketPayoutPerContract}
          data-testid={`${testId}-table`}
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader scope="col" px="1">
                {copy.marketResolvedResult}
              </Table.ColumnHeader>
              {(['YES', 'NO'] as const).map((contract) => (
                <Table.ColumnHeader scope="col" px="1" textAlign="end" key={contract}>
                  {contract} {formatContracts(1)}
                </Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {PAYOUT_RESULTS.map((result) => (
              <Table.Row
                key={result}
                fontVariantNumeric="tabular-nums"
                data-testid={`${testId}-${result.toLowerCase()}`}
              >
                <Table.ColumnHeader scope="row" px="1">
                  {result === 'VOID' ? copy.marketPayoutVoid : result}
                </Table.ColumnHeader>
                {(['YES', 'NO'] as const).map((contract) => (
                  <Table.Cell px="1" textAlign="end" key={contract}>
                    {formatCoin(settlementPayoutPerContract(result, contract))}
                  </Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
        <Stack gap="1.5" fontSize="sm">
          <Text data-testid={`${testId}-void-note`}>{SERVICE_FACTS.voidResult}</Text>
          <Text color="fg.muted" data-testid={`${testId}-void-example`}>
            {voidExample}
          </Text>
        </Stack>
        {info.kind === 'pending' && <Skeleton height="12" data-testid={`${testId}-pending`} />}
        {info.kind === 'guidance' && (
          <Text fontSize="sm" color="fg.muted" data-testid={`${testId}-guidance`}>
            {info.text}
          </Text>
        )}
        {info.kind === 'paid' && (
          <Stack gap="1" bg="bg.subtle" p="3" borderRadius="md">
            <Text fontWeight="semibold" data-testid={`${testId}-paid`}>
              {copy.marketPayoutPaid} {formatCoin(info.amount)}
            </Text>
            <Text fontSize="sm" color="fg.muted">
              {copy.marketPayoutPaidNote}
            </Text>
            {marketId !== undefined && (
              <PayoutWalletLink
                marketId={marketId}
                amount={info.amount}
                testId={`${testId}-wallet`}
              />
            )}
          </Stack>
        )}
        {info.kind === 'examples' && (
          <Stack gap="2" bg="bg.subtle" p="3" borderRadius="md" data-testid={`${testId}-examples`}>
            <Text fontWeight="semibold">{copy.marketPayoutExampleTitle}</Text>
            <Text fontSize="sm" color="fg.muted">
              {copy.yes} {formatContracts(info.yes)} · {copy.no} {formatContracts(info.no)}
            </Text>
            {PAYOUT_RESULTS.map((result) => (
              <Text
                key={result}
                fontVariantNumeric="tabular-nums"
                data-testid={`${testId}-example-${result.toLowerCase()}`}
              >
                {copy.marketPayoutIf
                  .replace('{result}', result === 'VOID' ? copy.marketResultVoid : result)
                  .replace('{amount}', formatCoin(payoutExample(result, info.yes, info.no)))}
              </Text>
            ))}
          </Stack>
        )}
      </Card.Body>
    </Card.Root>
  );
}
