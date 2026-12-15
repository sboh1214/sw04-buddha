'use client';

import {
  Button,
  Card,
  Field,
  Heading,
  HStack,
  Input,
  NativeSelect,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  MARKET_RECOMMENDATION_DEFAULT_HOURS,
  MARKET_RECOMMENDATION_MAX_HOURS,
  MARKET_RECOMMENDATION_SLOTS,
  type AdminMarketRecommendations,
} from '@buddha/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { ADMIN_MARKET_WORK_KEY } from '@/hooks/use-admin-market-work';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminMarket, api, isApiError, unwrap, validationPath } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { MARKETS_KEY, WATCHLIST_PAGES_KEY } from '@/lib/market-keys';

const root = ['admin', 'market-recommendations'] as const;
const keyOf = (marketId: string) => [...root, marketId] as const;

export function MarketRecommendationPanel({ market }: { market: AdminMarket }) {
  const operator = useOperatorId();
  const query = useQuery({
    queryKey: keyOf(market.id),
    queryFn: async ({ signal }) =>
      unwrap(
        await api.GET('/api/v1/admin/market-recommendations', {
          params: { query: { marketId: market.id } },
          signal,
        }),
      ).data,
    enabled: operator !== undefined,
    staleTime: 0,
    // Use elapsed time to the next DB deadline. A fast device clock must
    // never hide a placement that the server still lets an admin change.
    refetchInterval: ({ state }) => {
      const data = state.data;
      if (!data) return 60_000;
      const at = Date.parse(data.asOf);
      if (at >= Date.parse(market.closeAt)) return false;
      const deadline = Math.min(
        Date.parse(market.closeAt),
        data.selected ? Date.parse(data.selected.expiresAt) : Infinity,
        ...data.slots.map(({ expiresAt }) => Date.parse(expiresAt)),
      );
      return Math.max(1_000, Math.min(60_000, deadline - at));
    },
  });
  const current = query.data;
  const closed = current && Date.parse(current.asOf) >= Date.parse(market.closeAt);

  return (
    <Card.Root data-testid="admin-market-recommendation">
      <Card.Body gap="3">
        <Heading size="md">{copy.adminRecommendation}</Heading>
        {closed ? (
          <Text>{copy.adminRecommendationClosed}</Text>
        ) : query.isError ? (
          <Button variant="outline" onClick={() => void query.refetch()}>
            {copy.retry}
          </Button>
        ) : !current || !operator ? (
          <Text>{copy.loading}</Text>
        ) : (
          <RecommendationForm
            key={`${operator}/${current.selected?.id ?? 'empty'}`}
            data={current}
            operator={operator}
          />
        )}
      </Card.Body>
    </Card.Root>
  );
}

function RecommendationForm({
  data,
  operator,
}: {
  data: AdminMarketRecommendations;
  operator: string;
}) {
  const { marketId, selected, slots } = data;
  const [hours, setHours] = useState(String(MARKET_RECOMMENDATION_DEFAULT_HOURS));
  const [slot, setSlot] = useState(String(selected?.slot ?? ''));
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const occupied = slots.filter((entry) => entry.marketId !== marketId);
  const valid =
    /^[1-9]\d?$/.test(hours) &&
    Number(hours) <= MARKET_RECOMMENDATION_MAX_HOURS &&
    !occupied.some((entry) => entry.slot === Number(slot));

  const change = useMutation({
    mutationFn: async (remove: boolean) =>
      unwrap(
        await api.PUT('/api/v1/admin/market-recommendations/{marketId}', {
          params: { path: { marketId } },
          body: {
            expectedAccountId: operator,
            expectedPlacementId: selected?.id ?? null,
            recommendation: remove
              ? null
              : { slot: slot === '' ? null : Number(slot), durationHours: Number(hours) },
          },
        }),
      ).data,
    onSuccess: async (answer, remove) => {
      await client.cancelQueries({ queryKey: keyOf(marketId) });
      client.setQueryData(keyOf(marketId), answer);
      toaster.create({
        type: 'success',
        title: remove ? copy.adminRecommendationRemoved : copy.adminRecommendationSaved,
      });
      await Promise.all(
        [root, ADMIN_MARKET_WORK_KEY, MARKETS_KEY, WATCHLIST_PAGES_KEY].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
    onError: (error) => {
      if (sessionChanged(error)) {
        toaster.create({ type: 'error', title: copy.sessionChanged });
        return;
      }
      const field = isApiError(error, 'VALIDATION_ERROR')
        ? validationPath(error)?.join('.')
        : undefined;
      const title =
        field === 'recommendation.slot'
          ? copy.adminRecommendationBusy
          : field === 'expectedPlacementId'
            ? copy.adminRecommendationStale
            : field === 'marketId'
              ? copy.adminRecommendationClosed
              : copy.errUnknown;
      toaster.create({ type: 'error', title });
      void client.invalidateQueries({ queryKey: root });
      void client.invalidateQueries({ queryKey: adminMarketKey(marketId) });
    },
  });

  return (
    <Stack gap="3">
      {selected && (
        <Text data-testid="operator-current">
          {copy.adminRecommendationCurrent} {formatKst(selected.expiresAt)}
          {selected.slot !== null && ` · ${copy.adminRecommendationSlot} ${String(selected.slot)}`}
        </Text>
      )}
      <Text fontSize="sm" color="fg.muted">
        {copy.adminRecommendationHint}
      </Text>
      <HStack align="start" wrap="wrap">
        <Field.Root flex="2" minW="12rem">
          <Field.Label>{copy.adminRecommendationSlot}</Field.Label>
          <NativeSelect.Root disabled={change.isPending}>
            <NativeSelect.Field
              data-testid="operator-slot"
              value={slot}
              onChange={(event) => setSlot(event.target.value)}
            >
              <option value="">{copy.adminRecommendationNone}</option>
              {MARKET_RECOMMENDATION_SLOTS.map((value) => {
                const taken = occupied.find((entry) => entry.slot === value);
                return (
                  <option key={value} value={value} disabled={!!taken}>
                    {value}
                    {taken && ` · ${taken.title}`}
                  </option>
                );
              })}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </Field.Root>
        <Field.Root flex="1" minW="10rem">
          <Field.Label>{copy.adminRecommendationHours}</Field.Label>
          <Input
            data-testid="operator-hours"
            type="number"
            min={1}
            max={MARKET_RECOMMENDATION_MAX_HOURS}
            value={hours}
            disabled={change.isPending}
            onChange={(event) => setHours(event.target.value)}
          />
        </Field.Root>
      </HStack>
      <HStack wrap="wrap">
        <Button
          type="button"
          data-testid="operator-save"
          colorPalette="brand"
          disabled={!valid || change.isPending}
          onClick={() => change.mutate(false)}
        >
          {copy.adminRecommendationSave}
        </Button>
        {selected && (
          <Button
            type="button"
            data-testid="operator-remove"
            variant="outline"
            disabled={change.isPending}
            onClick={() => change.mutate(true)}
          >
            {copy.adminRecommendationRemove}
          </Button>
        )}
      </HStack>
    </Stack>
  );
}
