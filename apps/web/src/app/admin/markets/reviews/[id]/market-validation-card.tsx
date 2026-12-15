'use client';

import { Badge, Card, HStack, Heading, Link as ChakraLink, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { adminMarketPath } from '@/lib/admin-operations';
import { type AdminMarket } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import {
  VALIDATION_SEVERITY_LABEL,
  type ValidationCheckRow,
  contentVersionName,
  validationCheckRows,
  validationLine,
  validationOpenClearable,
} from '@/lib/market-review';

/**
 * 자동 검증 (#402, ADR-0224; M15-D9) as the 질문 검토 화면's card (#403, ADR-0225; N07 §9 '검증
 * 오류'): the run of the version on screen — its one line ('자동 검증: 오류(승인할 수 없음) — …',
 * `market-review-validation`, which the approval's gate reads too), the version it checked and
 * when, then every check in MARKET_VALIDATION_CHECKS order: 통과, or its 오류 or 경고 and what it
 * found. The 승인 칸 below is off while the run holds an error, and asks a 경고 무시 사유 while it
 * warns — but for a 결과 선공개(날짜) found against the stored scheduled open alone, which the
 * approval's 공개 방식 can clear (#404, ADR-0226 I-11, `validationOpenClearable`): the line says
 * so. A market past REVIEW has no run (the read checks a draft and one in review alone): one line
 * says so.
 */
export function MarketValidationCard({ market }: { market: AdminMarket }) {
  const run = market.review.validation;
  return (
    <Card.Root data-testid="market-review-validation-card" data-result={run?.result ?? 'none'}>
      <Card.Body gap="3">
        <Heading as="h3" size="md">
          {copy.adminMarketValidation}
        </Heading>
        {run === null ? (
          <Text fontSize="sm" color="fg.muted" data-testid="market-review-validation-none">
            {copy.adminMarketValidationNone}
          </Text>
        ) : (
          <>
            <Text
              fontSize="sm"
              fontWeight="medium"
              data-testid="market-review-validation"
              data-result={run.result}
            >
              {validationLine(run, validationOpenClearable(run, market))}
            </Text>
            <Text fontSize="xs" color="fg.muted" data-testid="market-review-validation-run">
              {copy.adminMarketValidationRun} {contentVersionName(run.version)} ·{' '}
              {formatKst(run.ranAt)}
            </Text>
            <Stack
              as="ul"
              gap="2"
              listStyleType="none"
              data-testid="market-review-validation-checks"
            >
              {validationCheckRows(run, market.leadCloseGapMinutes).map((row) => (
                <ValidationCheckItem key={row.check} row={row} />
              ))}
            </Stack>
          </>
        )}
      </Card.Body>
    </Card.Root>
  );
}

/**
 * One check: its mark — 통과, or M15-D9's 오류 or 경고, never colour alone (PLAN 11.2) — its name and,
 * when it failed, what it found.
 */
export function ValidationCheckItem({
  row,
  approval = false,
  seedPrefix,
}: {
  row: ValidationCheckRow;
  approval?: boolean;
  seedPrefix?: string;
}) {
  // Live findings have no saved run to reopen. Keep them and the user's input in this tab.
  const livePrefix = approval ? 'market-review-approve' : seedPrefix;
  const testId = `${livePrefix ?? 'market-review-validation'}-check-${row.check}`;
  return (
    <HStack
      as="li"
      gap="2"
      align="flex-start"
      data-testid={testId}
      data-severity={row.severity}
      data-passed={row.passed ? 'true' : 'false'}
    >
      <Badge
        size="sm"
        variant="subtle"
        flexShrink={0}
        colorPalette={row.passed ? 'green' : row.severity === 'error' ? 'red' : 'orange'}
        data-testid={`${testId}-mark`}
      >
        {row.passed ? copy.adminMarketValidationPassed : VALIDATION_SEVERITY_LABEL[row.severity]}
      </Badge>
      <Stack gap="0" minW="0">
        <Text fontSize="sm">{row.label}</Text>
        {!livePrefix && row.check === 'sourceUnreachable' && (
          <Text fontSize="xs" color="fg.muted">
            {copy.validationSourcePreviouslyChecked}
          </Text>
        )}
        {row.candidateIds.length > 0 && (
          <HStack gap="3" flexWrap="wrap" data-testid={`${testId}-details`}>
            {row.candidateIds.map((id, index) => (
              <ChakraLink
                key={id}
                asChild
                fontSize="sm"
                colorPalette="brand"
                color="colorPalette.fg"
              >
                <NextLink
                  href={adminMarketPath(id)}
                  target={livePrefix ? '_blank' : undefined}
                  rel={livePrefix ? 'noopener noreferrer' : undefined}
                  data-testid={`${livePrefix ?? 'market-review'}-similar-${id}`}
                >
                  {copy.validationSimilarCandidate} {index + 1}
                </NextLink>
              </ChakraLink>
            ))}
          </HStack>
        )}
        {row.details !== '' && (
          <Text
            fontSize="xs"
            color="fg.muted"
            wordBreak="break-word"
            data-testid={`${testId}-details`}
          >
            {row.details}
          </Text>
        )}
      </Stack>
    </HStack>
  );
}
