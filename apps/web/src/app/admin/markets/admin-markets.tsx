'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  Heading,
  HStack,
  Link as ChakraLink,
  NativeSelect,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { MARKET_STATUSES, type MarketStatus, formatCoin, parseCoinAmount } from '@buddha/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  keepPreviousData,
  skipToken,
  useQuery,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import type { Route } from 'next';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { ADMIN_LIST_KEY, useAdmins } from '@/hooks/use-admin-accounts';
import { useCategories } from '@/hooks/use-categories';
import { ADMIN_MARKETS_KEY, refreshAfterMarketFormRefusal } from '@/hooks/use-admin-markets';
import { ME_QUERY_KEY, useMe } from '@/hooks/use-me';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { adminOperationsPath } from '@/lib/admin-operations';
import { type CreateMarketBody, api, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import {
  MARKET_STATUS_LABEL,
  MARKET_STATUS_PALETTE,
  formatYesPrice,
  isAwaitingResolution,
  isAwaitingSettlement,
  isClosingSoon,
  marketFormError,
  transitionErrorMessage,
} from '@/lib/market-admin';
import {
  EMPTY_MARKET_FORM,
  type MarketFormValues,
  marketFormSchema,
  toCreateMarketBody,
} from '@/lib/market-form';
import { openHoldText } from '@/lib/market-open-hold';
import { isAccessRefusal, readFailed, readRefusal } from '@/lib/query-client';
import { MarketFormFields } from './market-form-fields';
import { MarketEmergency } from './market-emergency';
import { MarketOpenings, marketOpeningsKey, useMarketOpenings } from './market-openings';

const createSchema = marketFormSchema();

/**
 * PLAN 12 시장 목록 + 생성 폼. The status filter is every status in lifecycle order, drafts and
 * reviews included, which the public list hides (ADR-0093 decision 1, item 12).
 */
export const marketAccessRefusalKey = (operator: string | undefined) =>
  ['admin', 'market-access-refusal', operator] as const;

export function AdminMarkets({ initialStatus = '' }: { initialStatus?: 'draft' | '' }) {
  const [status, setStatus] = useState<MarketStatus | ''>(initialStatus);
  // The admin on screen: 시장 만들기 is drawn again for each (ADR-0092 answer 1, `OperatorFieldset`).
  const operatorId = useOperatorId();
  const me = useMe();
  const client = useQueryClient();
  // A stale profile can outlive this route. A failed emergency check or
  // write must outlive it too, scoped to the operator that initiated it.
  const key = marketAccessRefusalKey(operatorId);
  const refused = useQuery<true>({ queryKey: key, queryFn: skipToken, gcTime: Infinity }).data;
  const denyAccess = () => {
    if (operatorId) client.setQueryData(key, true);
  };
  const signedOut = !me.isPending && !me.isLoggedIn;
  const canRead = !refused && !signedOut && me.data?.profile.role === 'admin';
  // Observe the creation form’s selector for refusals without starting
  // another request or depending on the form staying mounted.
  const admins = useAdmins(false);
  const openings = useMarketOpenings(canRead ? operatorId : undefined);
  const listKey = [...ADMIN_MARKETS_KEY, status] as const;

  // Cursor-paginated, 20 per page (PLAN 7), newest first; the same 더 보기 idiom as the coupon
  // screen. Keyed by filter under the shared prefix so a write invalidates every filter; the
  // previous filter's rows stay up while the next loads (as the user search does), so
  // changing the filter does not flash the skeleton.
  const markets = useInfiniteQuery({
    queryKey: listKey,
    enabled: canRead,
    queryFn: async ({ pageParam }: { pageParam: string | undefined }) => {
      const { data, meta } = unwrap(
        await api.GET('/api/v1/admin/markets', {
          params: {
            query: {
              ...(status ? { status } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      );
      return { items: data, nextCursor: meta.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const rows = markets.data?.pages.flatMap((page) => page.items) ?? [];

  // A role change can keep the same account ID. Unmount private rows and
  // both dialogs together on an access refusal, including a failed poll.
  const denied =
    refused ||
    (me.data && !canRead) ||
    [
      me.error,
      markets.error,
      admins.error,
      openings.error,
      readRefusal(client, ME_QUERY_KEY),
      readRefusal(client, listKey),
      readRefusal(client, ADMIN_LIST_KEY),
      readRefusal(client, marketOpeningsKey(operatorId)),
    ].some(isAccessRefusal);
  if (signedOut) {
    return (
      <Stack align="start">
        <Text role="alert">{copy.errUnauthenticated}</Text>
        <Button asChild variant="outline">
          <NextLink href={{ pathname: '/login', query: { next: '/admin/markets' } }}>
            {copy.login}
          </NextLink>
        </Button>
      </Stack>
    );
  }
  if (denied) {
    return (
      <Stack>
        <Text role="alert">{copy.adminOnly}</Text>
        <Button type="button" variant="outline" onClick={() => window.location.reload()}>
          {copy.retry}
        </Button>
      </Stack>
    );
  }
  if (!operatorId) {
    if (me.isPending || me.isFetching) return <Skeleton height="24" />;
    return (
      <Stack align="start">
        <Text role="alert">{copy.errProfileLoad}</Text>
        <Button type="button" variant="outline" onClick={() => void me.refetch()}>
          {copy.retry}
        </Button>
      </Stack>
    );
  }

  return (
    <Stack gap="4">
      {/* The creation form also belongs to this operator. Distinct sibling keys
          ensure a refusal unmounts both the panel and its portal. */}
      <MarketEmergency key={`emergency-${operatorId}`} onAccessDenied={denyAccess} />
      <HStack gap="4" flexWrap="wrap" fontSize="sm" fontWeight="medium">
        <ChakraLink href="#admin-market-list">{copy.adminOpeningsList}</ChakraLink>
        <ChakraLink href="#admin-market-create">{copy.adminMarketCreate}</ChakraLink>
        <ChakraLink asChild>
          <NextLink href="/admin/markets/seed-opening" data-testid="admin-markets-seed-opening">
            {copy.adminSeedOpening}
          </NextLink>
        </ChakraLink>
        <ChakraLink asChild>
          <NextLink
            href={adminOperationsPath({ list: 'supplements' }) as Route}
            data-testid="admin-markets-supplements"
          >
            {copy.adminMarketSupplements}
          </NextLink>
        </ChakraLink>
      </HStack>
      <MarketOpenings operator={operatorId} openings={openings} />
      <CreateMarketCard key={operatorId} onAccessDenied={denyAccess} />

      {/* A Field, not a Text beside the select: only the label's `htmlFor` gives the select an
          accessible name. Horizontal and shrink-wrapped, so it reads as the one-line filter it
          was. */}
      <Heading as="h4" size="md" id="admin-market-list" scrollMarginTop="20">
        {copy.adminOpeningsList}
      </Heading>
      <Field.Root orientation="horizontal" w="auto" gap="2">
        <Field.Label flex="0 0 auto">{copy.adminMarketStatusFilter}</Field.Label>
        <NativeSelect.Root maxW="48" size="sm">
          <NativeSelect.Field
            value={status}
            onChange={(event) => setStatus(event.target.value as MarketStatus | '')}
            data-testid="market-status-filter"
          >
            <option value="">{copy.adminMarketStatusAll}</option>
            {MARKET_STATUSES.map((value) => (
              <option key={value} value={value}>
                {MARKET_STATUS_LABEL[value]}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </Field.Root>

      {markets.isPending ? (
        <Skeleton height="24" />
      ) : readFailed(markets) ? (
        <Alert.Root status="error" role="alert">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.errUnknown}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      ) : rows.length === 0 ? (
        <Text color="fg.muted">{copy.adminNoMarkets}</Text>
      ) : (
        <Stack gap="2">
          {rows.map((market) => (
            <HStack
              key={market.id}
              justify="space-between"
              borderWidth="1px"
              borderRadius="l2"
              p="3"
              gap="3"
              flexWrap="wrap"
              data-testid={`admin-market-${market.id}`}
            >
              <Stack gap="0.5" minW="0">
                <HStack gap="2" flexWrap="wrap">
                  <ChakraLink asChild fontWeight="semibold">
                    <NextLink href={`/admin/markets/${market.id}`}>{market.title}</NextLink>
                  </ChakraLink>
                  <Badge colorPalette={MARKET_STATUS_PALETTE[market.status]} variant="subtle">
                    {MARKET_STATUS_LABEL[market.status]}
                  </Badge>
                  {isClosingSoon(market) && (
                    <Badge colorPalette="orange" variant="solid">
                      {copy.adminMarketClosingSoon}
                    </Badge>
                  )}
                  {/* The two "waits on someone" badges (ADR-0046): closed waits for the admins'
                      판정 (registered and approved, #152), resolved and settling for the worker's
                      payout — a settling row that keeps its badge is a failing step, which the
                      detail's 정산 단계 panel names. A provisional one waits for its deadline,
                      which its detail shows. */}
                  {isAwaitingResolution(market.status) && (
                    <Badge colorPalette="brand" variant="solid">
                      {copy.adminMarketAwaitingResolution}
                    </Badge>
                  )}
                  {isAwaitingSettlement(market.status) && (
                    <Badge colorPalette="brand" variant="solid">
                      {copy.adminMarketAwaitingSettlement}
                    </Badge>
                  )}
                  {/* 공개 준비 (#406, ADR-0228; M15-D12·D14): a due 개장 예정 market not open, with
                      its reasons; a '결과 선공개 의심' hold not yet due; the 담당 관리자's lost role.
                      Admin-only — the public list shows 개장 예정. */}
                  {market.openReadiness.hold !== null && (
                    <Badge
                      colorPalette="orange"
                      variant="solid"
                      whiteSpace="normal"
                      data-testid={`admin-market-open-hold-${market.id}`}
                    >
                      {openHoldText(market.openReadiness.hold)}
                    </Badge>
                  )}
                  {market.openReadiness.hold === null &&
                    market.openReadiness.knownResultHold !== null && (
                      <Badge
                        colorPalette="orange"
                        variant="subtle"
                        data-testid={`admin-market-known-result-hold-${market.id}`}
                      >
                        {copy.adminKnownResultHoldActive}
                      </Badge>
                    )}
                  {market.openReadiness.warnings.length > 0 && (
                    <Badge
                      colorPalette="red"
                      variant="subtle"
                      data-testid={`admin-market-open-warning-${market.id}`}
                    >
                      {copy.adminOpenWarning}
                    </Badge>
                  )}
                </HStack>
                <Text fontSize="xs" color="fg.muted">
                  {market.category.nameKo} · {formatYesPrice(market.lastPrice)} ·{' '}
                  {copy.marketVolume} {formatCoin(parseCoinAmount(market.volumeCoin))} ·{' '}
                  {copy.adminMarketCloseAtShort} {formatKst(market.closeAt)}
                </Text>
              </Stack>
            </HStack>
          ))}
          {markets.hasNextPage && (
            <>
              <LoadMoreFailed
                list={markets}
                message={copy.errUnknown}
                data-testid="admin-markets-more-failed"
              />
              <Button
                alignSelf="center"
                size="sm"
                variant="ghost"
                loading={markets.isFetchingNextPage}
                onClick={() => void markets.fetchNextPage()}
                data-testid="admin-markets-more"
              >
                {copy.loadMore}
              </Button>
            </>
          )}
        </Stack>
      )}
    </Stack>
  );
}

/**
 * 시장 만들기 → a draft (design 3.4). On success the admin lands on the detail page, where
 * 검수 제출 is: a draft is not submitted from here, and what it may still lack for review — rule
 * items (#23), times (#22), tags (#17) — is named there and filled in from its form; a draft may be
 * made without any of them. It opens once approved, at its scheduled open (#21, ADR-0100). The
 * draft is made as the admin on screen (`useOperatorId`, ADR-0092): 만들기 waits for `GET /me`, and
 * the cookie of another account is refused (`copy.sessionChanged`, the session asked again). The
 * card is drawn for that admin (keyed by it above) and its fields wait for it too
 * (`OperatorFieldset`): `['me']` turning from A to B in place drops what A typed (ADR-0092, owner
 * decision 2026-10-26 17:21 answer 1).
 */
function CreateMarketCard({ onAccessDenied }: { onAccessDenied: () => void }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const categories = useCategories();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();

  const form = useForm<MarketFormValues>({
    resolver: zodResolver(createSchema),
    defaultValues: EMPTY_MARKET_FORM,
  });
  const {
    handleSubmit,
    setError,
    formState: { isSubmitting },
  } = form;

  const create = useMutation({
    mutationFn: async (body: CreateMarketBody) =>
      unwrap(await api.POST('/api/v1/admin/markets', { body })).data,
    onSuccess: async (market) => {
      toaster.create({
        type: 'success',
        title: copy.adminMarketCreated,
        description: market.title,
      });
      await queryClient.invalidateQueries({ queryKey: ADMIN_MARKETS_KEY });
      router.push(`/admin/markets/${market.id}`);
    },
    onError: (error) => {
      const changed = sessionChanged(error);
      if (isAccessRefusal(error)) {
        // The form disappears on refusal. Keep the account-switch notice visible across the reset.
        if (changed) toaster.create({ type: 'error', title: copy.sessionChanged });
        return onAccessDenied();
      }
      // A taken slug, a category a market may not be filed under, a refused tag or rule item (a
      // source's name or address on its own input) lands on its field (design §4, #17, #23); the
      // rest — and a VALIDATION_ERROR naming nothing the form has — is the toast. A refused
      // category also reads the select's list again.
      const fieldError = marketFormError(error);
      if (fieldError) {
        setError(fieldError.field, { message: fieldError.message });
        void refreshAfterMarketFormRefusal(queryClient, fieldError.field);
        return;
      }
      toaster.create({ type: 'error', title: transitionErrorMessage(error) });
    },
  });

  // Reset only on success (the coupon screen's rule): a refused form keeps what was typed.
  // Nothing to reset here either — the page navigates away.
  const submit = handleSubmit(async (values) => {
    if (operatorId === undefined) return;
    await create
      .mutateAsync({ ...toCreateMarketBody(values), expectedAccountId: operatorId })
      .catch(() => undefined); // reported by onError
  });

  return (
    <Card.Root id="admin-market-create" scrollMarginTop="20">
      <Card.Header>
        <Text fontWeight="semibold">{copy.adminMarketCreate}</Text>
      </Card.Header>
      <Card.Body>
        {/* Only a first load that failed has no list to offer; a refetch that failed keeps the
            cached categories, and with them the form and whatever is typed into it. */}
        {categories.isPending ? (
          <Skeleton height="24" />
        ) : categories.isLoadingError ? (
          <Alert.Root status="error" role="alert">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{copy.errUnknown}</Alert.Description>
            </Alert.Content>
          </Alert.Root>
        ) : (
          <form onSubmit={(e) => void submit(e)} noValidate>
            <OperatorFieldset disabled={operatorId === undefined}>
              <Stack gap="3">
                <MarketFormFields form={form} categories={categories.data} showSlug />
                <Button
                  type="submit"
                  size="sm"
                  alignSelf="flex-start"
                  loading={isSubmitting}
                  disabled={operatorId === undefined}
                  data-testid="market-create"
                >
                  {copy.adminMarketCreate}
                </Button>
              </Stack>
            </OperatorFieldset>
          </form>
        )}
      </Card.Body>
    </Card.Root>
  );
}
