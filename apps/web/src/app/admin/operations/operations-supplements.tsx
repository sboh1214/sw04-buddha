'use client';

import { Badge, Link as ChakraLink, Table } from '@chakra-ui/react';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { useAdminMarketSupplements } from '@/hooks/use-admin-markets';
import { nicknameShown } from '@/lib/account-closure';
import {
  ADMIN_OPERATIONS_LIST_TEXT,
  MARKET_SUPPLEMENT_ANCHOR,
  adminMarketIssuePath,
} from '@/lib/admin-operations';
import { formatKst } from '@/lib/datetime';
import {
  MARKET_STATUS_LABEL,
  MARKET_STATUS_PALETTE,
  ruleVersionItemList,
} from '@/lib/market-admin';
import { ruleVersionName } from '@/lib/rule-versions';
import { OperationsQueue } from './operations-queue';

/**
 * 규칙 보충 승인 대기 (#80, ADR-0101; ADR-0093 decision 2 #172 item 15): every supplement request
 * waiting for its approval, the one waiting longest first — on a market in any status, since one
 * still waiting at the close ends only by its 반려 or 철회. The 승인·반려 is in each market's 규칙 보충
 * panel, where the question leads: the old and new texts are there. One row per request: the
 * question, the market's status, who asked and when, the version it was written against, the items
 * it changes and the close, every time in KST.
 */
export function OperationsSupplements() {
  const list = useAdminMarketSupplements();
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <OperationsQueue
      prefix="admin-market-supplements"
      title={ADMIN_OPERATIONS_LIST_TEXT.supplements.label}
      intro={copy.adminMarketSupplementsIntro}
      empty={ADMIN_OPERATIONS_LIST_TEXT.supplements.empty}
      list={list}
      count={rows.length}
      header={
        <Table.Row>
          <Table.ColumnHeader>{copy.adminMarketSupplementsColTitle}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketSupplementsColStatus}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketSupplementsColRequestedBy}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketSupplementsColRequestedAt}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketSupplementsColBase}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketSupplementsColItems}</Table.ColumnHeader>
          <Table.ColumnHeader>{copy.adminMarketSupplementsColCloseAt}</Table.ColumnHeader>
        </Table.Row>
      }
    >
      {rows.map((row) => (
        <Table.Row
          key={row.requestId}
          data-testid={`admin-market-supplement-${row.requestId}`}
          data-market={row.marketId}
        >
          <Table.Cell minW="48" whiteSpace="normal" wordBreak="break-word">
            <ChakraLink asChild fontWeight="semibold">
              <NextLink
                href={adminMarketIssuePath(row.marketId, MARKET_SUPPLEMENT_ANCHOR)}
                data-testid={`admin-market-supplement-link-${row.requestId}`}
              >
                {row.title}
              </NextLink>
            </ChakraLink>
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">
            <Badge colorPalette={MARKET_STATUS_PALETTE[row.status]} variant="subtle">
              {MARKET_STATUS_LABEL[row.status]}
            </Badge>
          </Table.Cell>
          <Table.Cell
            whiteSpace="nowrap"
            data-testid={`admin-market-supplement-requested-by-${row.requestId}`}
          >
            {nicknameShown(row.requestedBy.nickname)}
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">{formatKst(row.requestedAt)}</Table.Cell>
          <Table.Cell whiteSpace="nowrap">{ruleVersionName(row.baseVersion)}</Table.Cell>
          <Table.Cell minW="40" data-testid={`admin-market-supplement-items-${row.requestId}`}>
            {ruleVersionItemList(row.items)}
          </Table.Cell>
          <Table.Cell whiteSpace="nowrap">{formatKst(row.closeAt)}</Table.Cell>
        </Table.Row>
      ))}
    </OperationsQueue>
  );
}
