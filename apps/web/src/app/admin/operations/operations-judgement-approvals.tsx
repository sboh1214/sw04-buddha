'use client';

import { Badge, HStack, Link as ChakraLink, Table, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { useAdminMarketJudgements } from '@/hooks/use-admin-markets';
import { nicknameShown } from '@/lib/account-closure';
import {
  ADMIN_OPERATIONS_LIST_TEXT,
  MARKET_JUDGEMENT_ANCHOR,
  adminMarketIssuePath,
} from '@/lib/admin-operations';
import { formatKst } from '@/lib/datetime';
import {
  MARKET_RESULT_LABEL,
  MARKET_STATUS_LABEL,
  MARKET_STATUS_PALETTE,
  judgementVersionMove,
} from '@/lib/market-admin';
import { judgementEarly } from '@/lib/market-judgement';
import { JudgingBlockedBadge } from './judging-blocked-badge';
import { OperationsQueue } from './operations-queue';

/**
 * 판정 승인 대기 (#152, ADR-0103; ADR-0093 decision 3 the #152 rows): every judgement registration
 * waiting for its approval, the one waiting longest first — on a market in any status, since one
 * still waiting once the market moved on ends only by its 반려 or 철회. The 승인·반려 is in each
 * market's 판정 panel, where the question leads: the source, the evidence and what was confirmed
 * are there — and no market price (#152 AC 8). One row per registration: the question, the
 * market's status — for a 판정 정정 (#176, ADR-0105: the same approval kind) '판정 정정 v1 → v2'
 * beside it, and '이해충돌로 판정 불가' on a market the admin on screen may not judge (#143) — the
 * result registered, who registered it and when, the scheduled judgement (marked 예정 판정 전 while
 * it is still ahead: the approver then confirms the event deadline, decision 3 '등록 시점') and the
 * close, every time in KST.
 */
export function OperationsJudgementApprovals() {
  const list = useAdminMarketJudgements();
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <OperationsQueue
      prefix="admin-market-judgements"
      title={ADMIN_OPERATIONS_LIST_TEXT.approvals.label}
      intro={copy.adminMarketJudgementsIntro}
      empty={ADMIN_OPERATIONS_LIST_TEXT.approvals.empty}
      list={list}
      count={rows.length}
      header={
        <Table.Row>
          <Table.ColumnHeader>{copy.adminMarketJudgementsColTitle}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementsColStatus}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementsColResult}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementsColRequestedBy}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementsColRequestedAt}</Table.ColumnHeader>
          <Table.ColumnHeader>
            {copy.adminMarketJudgementsColScheduledJudgementAt}
          </Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketJudgementsColCloseAt}</Table.ColumnHeader>
        </Table.Row>
      }
    >
      {rows.map((row) => (
        <Table.Row
          key={row.requestId}
          data-testid={`admin-market-judgement-${row.requestId}`}
          data-market={row.marketId}
        >
          <Table.Cell minW="48" whiteSpace="normal" wordBreak="break-word">
            <ChakraLink asChild fontWeight="semibold">
              <NextLink
                href={adminMarketIssuePath(row.marketId, MARKET_JUDGEMENT_ANCHOR)}
                data-testid={`admin-market-judgement-link-${row.requestId}`}
              >
                {row.title}
              </NextLink>
            </ChakraLink>
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">
            <HStack gap="2">
              <Badge colorPalette={MARKET_STATUS_PALETTE[row.status]} variant="subtle">
                {MARKET_STATUS_LABEL[row.status]}
              </Badge>
              {row.correction !== null && (
                <Badge
                  colorPalette="orange"
                  variant="outline"
                  data-testid={`admin-market-judgement-correction-${row.requestId}`}
                >
                  {copy.adminMarketJudgementsCorrection}{' '}
                  {judgementVersionMove(row.correction.baseVersion)}
                </Badge>
              )}
              {row.conflicted && (
                <JudgingBlockedBadge testId={`admin-market-judgement-blocked-${row.requestId}`} />
              )}
            </HStack>
          </Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-judgement-result-${row.requestId}`}
          >
            {MARKET_RESULT_LABEL[row.result]}
          </Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-judgement-requested-by-${row.requestId}`}
          >
            {nicknameShown(row.requestedBy.nickname)}
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">{formatKst(row.requestedAt)}</Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-judgement-scheduled-${row.requestId}`}
          >
            <HStack gap="2">
              <Text as="span">{formatKst(row.scheduledJudgementAt)}</Text>
              {judgementEarly(row) && (
                <Badge
                  colorPalette="orange"
                  variant="subtle"
                  data-testid={`admin-market-judgement-early-${row.requestId}`}
                >
                  {copy.adminMarketJudgementsEarly}
                </Badge>
              )}
            </HStack>
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">{formatKst(row.closeAt)}</Table.Cell>
        </Table.Row>
      ))}
    </OperationsQueue>
  );
}
