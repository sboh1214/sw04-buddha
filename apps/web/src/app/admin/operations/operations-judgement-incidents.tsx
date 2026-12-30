'use client';

import { Badge, HStack, Link as ChakraLink, Table, Text } from '@chakra-ui/react';
import { formatCoin, parseCoinAmount } from '@buddha/shared';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { useAdminMarketJudgementIncidents } from '@/hooks/use-admin-markets';
import { nicknameShown } from '@/lib/account-closure';
import { ADMIN_OPERATIONS_LIST_TEXT } from '@/lib/admin-operations';
import { formatKst } from '@/lib/datetime';
import {
  MARKET_RESULT_LABEL,
  MARKET_STATUS_LABEL,
  MARKET_STATUS_PALETTE,
} from '@/lib/market-admin';
import {
  COMPENSATION_QUEUE_KIND_LABEL,
  compensationSummaryText,
} from '@/lib/market-judgement-compensation';
import { JudgingBlockedBadge } from './judging-blocked-badge';
import { OperationsQueue } from './operations-queue';

/**
 * 판정 오류 사건 검토 대기 (#144, ADR-0165·0166; 144-3, 144-13): every 판정 오류 사건 waiting for its
 * 오류 확인 or 기각 and every 판정 오류 보상 request waiting for its 보상 승인 or 반려, in one table, the
 * one waiting longest first. The decision is on each market's detail, where the description, the
 * evidence and the listed accounts are. One row each: the question (to its admin detail), the
 * `종류` that tells the two apart — a compensation's with its frozen list's count and total, never
 * an account —, the market's status (a 오류 확인 waits for 지급 완료, 144-13) with '이해충돌로 판정
 * 불가' on a market the admin on screen may not judge (#143), the paid result and the correct one,
 * who registered it and when, every time in KST. No polling (ADR-0138): every admin write to a
 * market asks it again (`invalidateMarket`).
 */
export function OperationsJudgementIncidents() {
  const list = useAdminMarketJudgementIncidents();
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <OperationsQueue
      prefix="admin-market-judgement-incidents"
      title={ADMIN_OPERATIONS_LIST_TEXT.incidents.label}
      intro={`${copy.adminMarketJudgementIncidentsIntro} ${copy.adminMarketJudgementCompensationQueueIntro}`}
      empty={ADMIN_OPERATIONS_LIST_TEXT.incidents.empty}
      list={list}
      count={rows.length}
      header={
        <Table.Row>
          <Table.ColumnHeader>{copy.adminMarketJudgementIncidentsColTitle}</Table.ColumnHeader>
          <Table.ColumnHeader>
            {copy.adminMarketJudgementCompensationQueueColKind}
          </Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementIncidentsColStatus}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementIncidentsColOriginal}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementIncidentsColCorrected}</Table.ColumnHeader>
          <Table.ColumnHeader>
            {copy.adminMarketJudgementIncidentsColRequestedBy}
          </Table.ColumnHeader>
          <Table.ColumnHeader>
            {copy.adminMarketJudgementIncidentsColRequestedAt}
          </Table.ColumnHeader>
        </Table.Row>
      }
    >
      {rows.map((row) => (
        <Table.Row
          key={row.requestId}
          data-testid={`admin-market-judgement-incident-${row.requestId}`}
          data-market={row.marketId}
          data-kind={row.kind}
        >
          <Table.Cell minW="48" whiteSpace="normal" wordBreak="break-word">
            <ChakraLink asChild fontWeight="semibold">
              <NextLink
                href={`/admin/markets/${row.marketId}`}
                data-testid={`admin-market-judgement-incident-link-${row.requestId}`}
              >
                {row.title}
              </NextLink>
            </ChakraLink>
          </Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-judgement-incident-kind-${row.requestId}`}
          >
            <Text>{COMPENSATION_QUEUE_KIND_LABEL[row.kind]}</Text>
            {row.kind === 'compensation' && row.accountCount !== null && row.totalCoin !== null && (
              <Text
                fontSize="xs"
                color="fg.muted"
                data-testid={`admin-market-judgement-incident-summary-${row.requestId}`}
              >
                {compensationSummaryText(
                  row.accountCount,
                  formatCoin(parseCoinAmount(row.totalCoin)),
                )}
              </Text>
            )}
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">
            <HStack gap="2">
              <Badge
                colorPalette={MARKET_STATUS_PALETTE[row.status]}
                variant="subtle"
                data-testid={`admin-market-judgement-incident-status-${row.requestId}`}
              >
                {MARKET_STATUS_LABEL[row.status]}
              </Badge>
              {row.conflicted && (
                <JudgingBlockedBadge
                  testId={`admin-market-judgement-incident-blocked-${row.requestId}`}
                />
              )}
            </HStack>
          </Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-judgement-incident-original-${row.requestId}`}
          >
            {MARKET_RESULT_LABEL[row.originalResult]}
          </Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-judgement-incident-result-${row.requestId}`}
          >
            {MARKET_RESULT_LABEL[row.correctedResult]}
          </Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-judgement-incident-requested-by-${row.requestId}`}
          >
            {nicknameShown(row.requestedBy.nickname)}
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">{formatKst(row.requestedAt)}</Table.Cell>
        </Table.Row>
      ))}
    </OperationsQueue>
  );
}
