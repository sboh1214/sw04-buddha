'use client';

import { type AdminMarketOpenings, formatCoin, parseCoinAmount } from '@buddha/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  Heading,
  HStack,
  Input,
  Link,
  NativeSelect,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { useState } from 'react';
import { copy } from '@/copy';
import { ADMIN_MARKETS_KEY } from '@/hooks/use-admin-markets';
import { api, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { OPEN_HOLD_REASON_LABEL, OPEN_WARNING_LABEL, openHoldText } from '@/lib/market-open-hold';
import { readRefusal } from '@/lib/query-client';

type Row = AdminMarketOpenings['markets'][number];
type Filter = 'all' | 'held' | 'budget';
const PAGE_SIZE = 10;

export const marketOpeningsKey = (operator: string | undefined) =>
  [...ADMIN_MARKETS_KEY, 'openings', operator] as const;

const held = ({ openReadiness }: Row) =>
  openReadiness.hold !== null || openReadiness.knownResultHold !== null;

const budgetIssue = ({ budget }: Row) => budget.reason !== null;

/** Filter the entire ordered snapshot, never just the visible page. A scan can
 * open the last rows while we are on the last page. */
export function openingPage(
  rows: readonly Row[],
  filter: Filter,
  title: string,
  requested: number,
) {
  const needle = title.trim().toLowerCase();
  const filtered = rows.filter((row) => {
    if (filter === 'held' && !held(row)) return false;
    if (filter === 'budget' && !budgetIssue(row)) return false;
    return !needle || row.title.toLowerCase().includes(needle);
  });
  const pages = Math.ceil(filtered.length / PAGE_SIZE);
  const index = Math.max(0, Math.min(requested, pages - 1));
  return { pages, index, items: filtered.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE) };
}

function amount(coin: string | null) {
  return coin === null ? copy.adminOpeningNoAmount : formatCoin(parseCoinAmount(coin));
}

function OpeningRow({ row }: { row: Row }) {
  const {
    id,
    title,
    scheduledOpenAt,
    closeAt,
    budget,
    openReadiness: { hold, knownResultHold, warnings },
  } = row;
  const { reason } = budget;
  return (
    <Stack
      gap="1"
      py="3"
      borderTopWidth="1px"
      minW="0"
      overflowWrap="anywhere"
      data-testid={`admin-opening-${id}`}
    >
      <Link asChild fontWeight="semibold" alignSelf="start" maxW="full">
        <NextLink href={`/admin/markets/${id}`} prefetch={false}>
          {title}
        </NextLink>
      </Link>
      <Text fontSize="sm" color="fg.muted">
        {copy.marketScheduledOpenAt}{' '}
        {scheduledOpenAt ? formatKst(scheduledOpenAt) : copy.adminOpeningNoSchedule}
        {' · '}
        {copy.adminMarketCloseAtShort} {formatKst(closeAt)}
      </Text>
      <HStack fontSize="sm" flexWrap="wrap" gap="2" data-testid="admin-opening-budget">
        <Badge colorPalette={reason === null ? 'green' : 'orange'} whiteSpace="normal">
          {reason === null ? (
            copy.adminOpeningBudgetReady
          ) : (
            <>
              {copy.adminOpeningBudgetBlocked} ·{' '}
              {
                OPEN_HOLD_REASON_LABEL[
                  reason === 'funds_inconsistent' ? 'market_maker_funds_inconsistent' : reason
                ]
              }
            </>
          )}
        </Badge>
        <Text>
          {copy.adminOpenHoldRequired} {amount(budget.requiredCoin)}
        </Text>
        <Text>
          {copy.adminOpenHoldAvailable} {amount(budget.availableCoin)}
        </Text>
      </HStack>
      {hold && (
        <Stack gap="1" align="start" data-testid="admin-opening-hold">
          <Badge colorPalette="orange" variant="solid" whiteSpace="normal">
            {openHoldText(hold)}
          </Badge>
          {hold.reasons.includes('not_checked') && (
            <Text fontSize="sm">{copy.adminOpenHoldNotCheckedNote}</Text>
          )}
          {hold.checkedAt !== null && (
            <Text fontSize="xs" color="fg.muted">
              {copy.adminOpenHoldCheckedAt} {formatKst(hold.checkedAt)}
            </Text>
          )}
        </Stack>
      )}
      {knownResultHold && !hold?.reasons.includes('known_result_hold') && (
        <Badge
          colorPalette="orange"
          alignSelf="start"
          whiteSpace="normal"
          data-testid="admin-opening-known-result"
        >
          {copy.adminKnownResultHoldActive}
        </Badge>
      )}
      {warnings.length > 0 && (
        <Text fontSize="sm" color="red.fg" data-testid="admin-opening-warning">
          {copy.adminOpenWarning} ·{' '}
          {warnings.map((warning) => OPEN_WARNING_LABEL[warning]).join(' · ')}
        </Text>
      )}
    </Stack>
  );
}

function Schedule({ data }: { data: AdminMarketOpenings }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [title, setTitle] = useState('');
  const [page, setPage] = useState(0);
  const rows = data.markets;
  const { items, pages, index } = openingPage(rows, filter, title, page);
  return (
    <>
      <HStack justify="space-between" gap="2" flexWrap="wrap" fontSize="sm">
        <Text fontWeight="medium" data-testid="admin-openings-count">
          {copy.adminOpeningsSummary
            .replace('{total}', String(rows.length))
            .replace('{held}', String(rows.filter(held).length))
            .replace('{budget}', String(rows.filter(budgetIssue).length))}
        </Text>
        <Text color="fg.muted">
          {copy.adminOpeningsAsOf} {formatKst(data.asOf)} (KST)
        </Text>
      </HStack>
      {rows.length === 0 ? (
        <Text color="fg.muted">{copy.adminOpeningsEmpty}</Text>
      ) : (
        <>
          <Text color="fg.muted" fontSize="sm">
            {copy.adminOpeningsNote}
          </Text>
          <HStack flexWrap="wrap">
            <NativeSelect.Root size="sm" w="36">
              <NativeSelect.Field
                aria-label={copy.adminOpeningsFilter}
                value={filter}
                data-testid="admin-openings-filter"
                onChange={(event) => {
                  setFilter(event.target.value as Filter);
                  setPage(0);
                }}
              >
                <option value="all">{copy.adminMarketStatusAll}</option>
                <option value="held">{copy.adminOpeningsHeld}</option>
                <option value="budget">{copy.adminOpeningsBudget}</option>
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
            <Input
              type="search"
              flex="1 1 12rem"
              size="sm"
              aria-label={copy.adminOpeningsSearch}
              placeholder={copy.adminOpeningsSearch}
              data-testid="admin-openings-search"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                setPage(0);
              }}
            />
          </HStack>
          {items.length === 0 && <Text color="fg.muted">{copy.adminOpeningsNoMatch}</Text>}
          <Stack gap="0">
            {items.map((row) => (
              <OpeningRow key={row.id} row={row} />
            ))}
          </Stack>
          {pages > 1 && (
            <HStack flexWrap="wrap" justify="center" fontSize="sm">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={index === 0}
                data-testid="admin-openings-prev"
                onClick={() => setPage(index - 1)}
              >
                {copy.adminOpeningsPrev}
              </Button>
              <Text aria-live="polite">
                {copy.adminOpeningsPage
                  .replace('{current}', String(index + 1))
                  .replace('{pages}', String(pages))}
              </Text>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={index + 1 >= pages}
                data-testid="admin-openings-next"
                onClick={() => setPage(index + 1)}
              >
                {copy.adminOpeningsNext}
              </Button>
            </HStack>
          )}
        </>
      )}
    </>
  );
}

export function useMarketOpenings(operator: string | undefined) {
  return useQuery({
    queryKey: marketOpeningsKey(operator),
    enabled: !!operator,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/admin/market-openings', { signal })).data,
    refetchInterval: 30_000,
    refetchOnMount: 'always',
  });
}

export function MarketOpenings({
  operator,
  openings,
}: {
  operator: string | undefined;
  openings: ReturnType<typeof useMarketOpenings>;
}) {
  const client = useQueryClient();
  const failed = openings.isError || readRefusal(client, marketOpeningsKey(operator));
  return (
    <Card.Root data-testid="admin-market-openings">
      <Card.Body gap="3" minW="0">
        <HStack flexWrap="wrap" justify="space-between">
          <Heading as="h3" size="md">
            {copy.adminMarketOpenings}
          </Heading>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="admin-openings-refresh"
            loading={openings.isFetching}
            disabled={!operator}
            onClick={() => void openings.refetch()}
          >
            {copy.adminOpeningsRefresh}
          </Button>
        </HStack>
        {failed ? (
          <Alert.Root status="error" role="alert">
            <Alert.Indicator />
            <Alert.Description>{copy.adminOpeningsError}</Alert.Description>
          </Alert.Root>
        ) : !operator || !openings.data ? (
          <Skeleton height="16" />
        ) : (
          <Schedule key={operator} data={openings.data} />
        )}
      </Card.Body>
    </Card.Root>
  );
}
