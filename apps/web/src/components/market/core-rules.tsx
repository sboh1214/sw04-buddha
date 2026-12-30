import {
  Box,
  Card,
  DataList,
  Grid,
  Heading,
  HStack,
  Link as ChakraLink,
  Stack,
  Text,
} from '@chakra-ui/react';
import { CONTRACT_TERMS, formatCoin, isPreCloseMarketStatus } from '@buddha/shared';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { type Market } from '@/lib/api';
import { payoutFragment, ruleText, rulesFragment } from '@/lib/market-detail';
import { RuleRow, RuleSourceLink, RuleTime, type RulesSectionMarket } from './rules-section';

type ExplanationFields = Pick<Market, 'yesExplanation' | 'noExplanation'>;

/** Either explanation can be blank. The complete YES condition stays in CoreRules. */
export function MarketExplanations({
  market,
  testId = 'market-explanation',
}: {
  market: ExplanationFields;
  testId?: string;
}) {
  const yes = ruleText(market.yesExplanation);
  const no = ruleText(market.noExplanation);
  if (!yes && !no) return null;
  return (
    <Stack gap="1.5" fontSize="sm">
      {(
        [
          ['yes', copy.yes, yes],
          ['no', copy.no, no],
        ] as const
      ).map(
        ([side, label, text]) =>
          text && (
            <HStack key={side} align="baseline" gap="2" data-testid={`${testId}-${side}`}>
              <Text minW="8" fontWeight="semibold">
                {label}
              </Text>
              <Text whiteSpace="pre-wrap" overflowWrap="anywhere">
                {text}
              </Text>
            </HStack>
          ),
      )}
    </Stack>
  );
}

type SummaryFields = ExplanationFields &
  Pick<
    Market,
    'status' | 'closeAt' | 'scheduledJudgementAt' | 'judgementTimeZone' | 'judgingRecordStale'
  > & { judgingRecord: Pick<Market['judgingRecord'], 'pauses'> };

export function SummaryFacts({ market }: { market: SummaryFields }) {
  // A closing status can arrive before its early-close record. Until the new history
  // arrives, the close in the rules might still be in the future.
  const awaitingClose = market.judgingRecordStale && !isPreCloseMarketStatus(market.status);
  const earlyClosedAt = awaitingClose
    ? null
    : market.judgingRecord.pauses.find((entry) => entry.endKind === 'early_closed')?.endedAt;
  // A no-fill early close cancels the market but still has an actual closing time.
  // Only the rules retain a cancelled market's original schedule.
  if (market.status === 'cancelled' && !earlyClosedAt)
    return <MarketExplanations market={market} />;
  return (
    <Stack gap="3" fontSize="sm" data-testid="market-summary-facts">
      <MarketExplanations market={market} />
      <Grid templateColumns={{ base: '1fr', md: 'repeat(2, minmax(0, 1fr))' }} gap="2">
        {(
          [
            [
              'close',
              earlyClosedAt ? copy.judgingEarlyClosedAt : copy.marketTradingClose,
              awaitingClose ? null : (earlyClosedAt ?? market.closeAt),
            ],
            ['judgement', copy.marketJudgementAt, market.scheduledJudgementAt],
          ] as const
        )
          .filter(([name]) => name === 'close' || market.status !== 'cancelled')
          .map(([name, label, iso]) => (
            <HStack
              key={name}
              align="baseline"
              gap="2"
              wrap="wrap"
              data-testid={`market-summary-${name}`}
            >
              <Text minW="16" color="fg.muted">
                {label}
              </Text>
              <Box fontWeight="medium">
                <RuleTime
                  iso={iso}
                  zone={market.judgementTimeZone}
                  testId={`market-summary-${name}`}
                />
              </Box>
            </HStack>
          ))}
      </Grid>
    </Stack>
  );
}

/**
 * The same permanently expanded card in the public HTML and on the admin review screen. The detail
 * alone has tabs to lead to, so it alone draws the `links` to the full rules and the VOID payout.
 */
export function CoreRules({
  market,
  testId = 'market-core-rules',
  headingAs = 'h2',
  links = false,
}: {
  market: Pick<
    RulesSectionMarket,
    'yesCondition' | 'closeAt' | 'judgementTimeZone' | 'primarySource'
  >;
  testId?: string;
  headingAs?: 'h2' | 'h4' | 'h6';
  links?: boolean;
}) {
  return (
    <Card.Root data-testid={testId} size="sm" overflowWrap="anywhere">
      <Card.Header>
        <Heading as={headingAs} size="md">
          {copy.marketCoreRules}
        </Heading>
      </Card.Header>
      <Card.Body gap="3">
        <DataList.Root orientation={{ base: 'vertical', md: 'horizontal' }} size="sm">
          <RuleRow label={copy.rulesYes} testId={`${testId}-yes`}>
            {ruleText(market.yesCondition) ?? '—'}
          </RuleRow>
          <RuleRow label={copy.marketRuleClose} testId={`${testId}-close`}>
            <RuleTime
              iso={market.closeAt}
              zone={market.judgementTimeZone}
              testId={`${testId}-close`}
            />
          </RuleRow>
          <RuleRow label={copy.marketJudgementSource} testId={`${testId}-source`}>
            <RuleSourceLink source={market.primarySource} />
          </RuleRow>
        </DataList.Root>
        <PayoutCriteria
          testId={`${testId}-payout`}
          headingAs={headingAs === 'h2' ? 'h3' : headingAs === 'h4' ? 'h5' : 'p'}
        />
        {links && (
          <HStack columnGap="4" rowGap="0" wrap="wrap" fontSize="sm">
            {(
              [
                ['rules', copy.marketAllRules, rulesFragment],
                ['payout', copy.marketVoidRules, payoutFragment],
              ] as const
            ).map(([name, label, fragment]) => (
              <ChakraLink
                key={name}
                asChild
                minH={{ base: '44px', md: 'auto' }}
                colorPalette="brand"
                color="colorPalette.fg"
              >
                <NextLink {...fragment} data-testid={`${testId}-link-${name}`}>
                  {label}
                </NextLink>
              </ChakraLink>
            ))}
          </HStack>
        )}
      </Card.Body>
    </Card.Root>
  );
}

/** The compact rates shown above the chart. The payout tab includes the full table. */
function PayoutCriteria({ testId, headingAs }: { testId: string; headingAs: 'h3' | 'h5' | 'p' }) {
  return (
    <Stack gap="1.5" bg="bg.subtle" borderRadius="md" p="3" fontSize="sm" data-testid={testId}>
      <Heading as={headingAs} size="sm">
        {copy.marketPayoutCriteria}
      </Heading>
      {(
        [
          ['correct', copy.marketCorrectContract, CONTRACT_TERMS.payoutCoin],
          ['incorrect', copy.marketIncorrectContract, 0],
          ['void', copy.marketVoidContract, CONTRACT_TERMS.voidPayoutYesCoin],
        ] as const
      ).map(([outcome, label, amount]) => (
        <HStack
          key={outcome}
          data-testid={`${testId}-${outcome}`}
          justify="space-between"
          align="baseline"
          flexWrap="wrap"
        >
          <Text>{label}</Text>
          <Text fontWeight="semibold" whiteSpace="nowrap" fontVariantNumeric="tabular-nums">
            {formatCoin(amount)}
          </Text>
        </HStack>
      ))}
    </Stack>
  );
}
