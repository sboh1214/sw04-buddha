'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  HStack,
  Heading,
  Link as ChakraLink,
  NativeSelect,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { type SeedOpeningState } from '@buddha/shared';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { copy } from '@/copy';
import { useReleaseSettings } from '@/hooks/use-admin-release-settings';
import { useSeedOpening, useSeedOpeningCandidates } from '@/hooks/use-admin-seed-opening';
import { useCategories } from '@/hooks/use-categories';
import { useTreasury } from '@/hooks/use-treasury';
import { nicknameShown } from '@/lib/account-closure';
import { type AdminSeedOpening as Summary } from '@/lib/api';
import { groupCategories } from '@/lib/category-tree';
import { formatKst } from '@/lib/datetime';
import { OPEN_ITEM_LABEL } from '@/lib/market-admin';
import {
  RELEASE_SETTING_STATUS_BADGE,
  formatReleaseSettingValue,
  releaseSettingStatusLabel,
} from '@/lib/release-settings';
import {
  SEED_OPENING_READINESS_KEYS,
  SEED_OPENING_SHOWN_STATES,
  SEED_OPENING_STATE_LABEL,
  fillText,
  openItemLine,
} from '@/lib/seed-opening';
import { SeedOpeningApprove } from './seed-opening-approve';
import { SeedOpeningPrepare } from './seed-opening-prepare';
import { SeedOpeningTreasuryAvailable, SeedOpeningWarnings } from './seed-opening-run';

const PATH = '/admin/markets/seed-opening';

/** Each state's count in the summary (`AdminSeedOpening.counts`). */
const COUNT_OF: Readonly<Record<SeedOpeningState, keyof Summary['counts']>> = {
  eligible: 'eligible',
  touched: 'touched',
  no_approver: 'noApprover',
  close_soon: 'closeSoon',
  open_items_missing: 'openItemsMissing',
  known_result: 'knownResult',
  validation_warnings: 'validationWarnings',
};

/**
 * 시드 시장 일괄 개장 (ADR-0213; the owner's answer of 2026-12-08, "Bulk admin tool"; ADR-0227): the
 * seed's drafts (ADR-0227, M15-D15: the seed inserts drafts) and the 개장 예정 markets a seed before
 * it published without a review (ADR-0210), opened in two steps that one admin may take both of
 * (ADR-0219, M15-D40) — 1단계 일괄 준비 (a 개장 예정 market back to a draft, then each one
 * scheduled open, liquidity version 1, submitted for review, each in its own transaction) and
 * 2단계 일괄 승인 (one batch's reviews approved with the checklist confirmed once). Above them the
 * rules, the category the screen is narrowed to (`?categoryId=`, to open in parts), what to check
 * before opening (the release settings the open and the trading after it read, and the treasury),
 * and the counts by state as the server judges them, the same for every admin, with the excluded
 * markets listed by why. Not in the menu: the market list and the seed note of a market's
 * 검수 link here (I-7). Access is checked in the admin layout; the API checks it on every call.
 *
 * The two steps hold their run (the markets sent, what came back, 이어서 보내기) in their own
 * state, so once the summary has been read they stay drawn whatever it does next: a read again
 * that failed (a 429 of the address's limit, the API gone a moment) is a notice above the counts,
 * which show what was read last, and a category being read shows the last one's until it comes
 * (`placeholderData`). The category is not changed while either step runs — a run sends what it
 * read under its category.
 */
export function AdminSeedOpening({ categoryId }: { categoryId: number | undefined }) {
  const summary = useSeedOpening(categoryId);
  const [preparing, setPreparing] = useState(false);
  const [approving, setApproving] = useState(false);
  return (
    <Stack gap="6" data-testid="admin-seed-opening">
      <Stack gap="2">
        <Heading as="h3" size="lg">
          {copy.adminSeedOpening}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSeedOpeningIntro}
        </Text>
        <Stack as="ul" gap="1" fontSize="sm" ps="5" listStyleType="disc">
          <li>{copy.adminSeedOpeningRuleOneAdmin}</li>
          <li>{copy.adminSeedOpeningRuleOneWay}</li>
          <li>{copy.adminSeedOpeningRuleChunks}</li>
        </Stack>
      </Stack>
      <CategoryFilter categoryId={categoryId} disabled={preparing || approving} />
      <Readiness />
      {summary.data === undefined ? (
        summary.isError ? (
          <Stack gap="2" align="flex-start">
            <Alert.Root status="error" role="alert" data-testid="admin-seed-opening-error">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{copy.errUnknown}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
            <Button size="sm" variant="outline" onClick={() => void summary.refetch()}>
              {copy.retry}
            </Button>
          </Stack>
        ) : (
          <Skeleton height="24" />
        )
      ) : (
        <>
          {summary.isRefetchError && (
            <Alert.Root status="warning" role="status" data-testid="admin-seed-opening-stale">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
          )}
          <Counts summary={summary.data} categoryId={categoryId} />
          <SeedOpeningPrepare
            categoryId={categoryId}
            eligible={summary.data.counts.eligible}
            settled={!summary.isPlaceholderData}
            onActiveChange={setPreparing}
          />
          <SeedOpeningApprove batches={summary.data.batches} onActiveChange={setApproving} />
        </>
      )}
    </Stack>
  );
}

/**
 * The category the screen counts and prepares: all, a top-level one (with its sub-categories, as
 * the server narrows by id or parent), or one sub-category. Kept in the address, so a reload or a
 * link keeps it. Off while a step runs (`disabled`, on the Field: Chakra's select takes the field's
 * state before its own).
 */
export function CategoryFilter({
  categoryId,
  disabled,
}: {
  categoryId: number | undefined;
  disabled: boolean;
}) {
  const router = useRouter();
  const categories = useCategories();
  const tree = groupCategories(categories.data ?? []);
  return (
    <Field.Root maxW="md" disabled={disabled}>
      <Field.Label>{copy.adminSeedOpeningCategory}</Field.Label>
      <NativeSelect.Root size="sm">
        <NativeSelect.Field
          value={categoryId === undefined ? '' : String(categoryId)}
          onChange={(event) => {
            const value = event.currentTarget.value;
            router.replace(value === '' ? PATH : `${PATH}?categoryId=${value}`);
          }}
          data-testid="seed-opening-category"
        >
          <option value="">{copy.adminSeedOpeningCategoryAll}</option>
          {/* A category the list no longer holds (hidden since the link was made) stays the
              select's value, so the screen does not claim to count every category. */}
          {categoryId !== undefined &&
            !(categories.data ?? []).some((category) => category.id === categoryId) && (
              <option value={String(categoryId)}>{String(categoryId)}</option>
            )}
          {tree.flatMap(({ category: parent, children }) => [
            <option key={parent.id} value={String(parent.id)}>
              {parent.nameKo}
            </option>,
            ...children.map((leaf) => (
              <option key={leaf.id} value={String(leaf.id)}>
                {parent.nameKo} · {leaf.nameKo}
              </option>
            )),
          ])}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
      <Field.HelperText>{copy.adminSeedOpeningCategoryHint}</Field.HelperText>
    </Field.Root>
  );
}

/**
 * 열기 전에 확인할 것: the release settings the open and the trading after it read, each with its
 * status and value as the settings screen shows them, and the treasury there is to allocate. The
 * server judges none of this here; the runbook of ADR-0213 checks it before the approval.
 */
function Readiness() {
  const settings = useReleaseSettings();
  const treasury = useTreasury();
  const rows = SEED_OPENING_READINESS_KEYS.flatMap((key) => {
    const row = settings.data?.find((item) => item.key === key);
    return row === undefined ? [] : [row];
  });
  return (
    <Card.Root data-testid="seed-opening-readiness">
      <Card.Body gap="3">
        <Heading as="h4" size="md">
          {copy.adminSeedOpeningReadiness}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSeedOpeningReadinessHint}
        </Text>
        {settings.isPending ? (
          <Skeleton height="16" />
        ) : settings.isError ? (
          <Text color="fg.error">{copy.errUnknown}</Text>
        ) : (
          <Stack gap="2" fontSize="sm">
            {rows.map((row) => {
              const { palette, variant } = RELEASE_SETTING_STATUS_BADGE[row.status];
              return (
                <HStack
                  key={row.key}
                  gap="2"
                  align="baseline"
                  flexWrap="wrap"
                  data-testid={`seed-opening-readiness-${row.key}`}
                  data-status={row.status}
                >
                  <Badge colorPalette={palette} variant={variant}>
                    {releaseSettingStatusLabel(row.status)}
                  </Badge>
                  <Text>{row.label}</Text>
                  {row.status !== 'undecided' && (
                    <Text color="fg.muted">
                      {formatReleaseSettingValue(row.value)}
                      {row.unit === null ? '' : ` ${row.unit}`}
                    </Text>
                  )}
                </HStack>
              );
            })}
          </Stack>
        )}
        <SeedOpeningTreasuryAvailable
          treasury={treasury}
          testId="seed-opening-readiness-treasury"
        />
      </Card.Body>
    </Card.Root>
  );
}

/**
 * The seed's markets the tool takes under the category by state, as the server judges them: the
 * ones the prepare takes, and the ones it leaves — each of those listed by why — with the open
 * items the excluded miss and who created the eligible ones (a record: any one admin prepares and
 * approves them, their creator too — ADR-0219, ADR-0227). `no_approver` is not shown
 * (`SEED_OPENING_SHOWN_STATES`).
 */
function Counts({ summary, categoryId }: { summary: Summary; categoryId: number | undefined }) {
  const excluded = SEED_OPENING_SHOWN_STATES.filter(
    (state) => state !== 'eligible' && summary.counts[COUNT_OF[state]] > 0,
  );
  return (
    <Card.Root data-testid="seed-opening-counts">
      <Card.Body gap="3">
        <Heading as="h4" size="md">
          {copy.adminSeedOpeningCounts}
        </Heading>
        <Stack gap="1" fontSize="sm">
          {SEED_OPENING_SHOWN_STATES.map((state) => (
            <HStack key={state} gap="2" data-testid={`seed-opening-count-${state}`}>
              <Text>{SEED_OPENING_STATE_LABEL[state]}</Text>
              <Text fontWeight="medium" data-testid={`seed-opening-count-${state}-value`}>
                {fillText(copy.adminSeedOpeningCountValue, {
                  n: summary.counts[COUNT_OF[state]],
                })}
              </Text>
            </HStack>
          ))}
        </Stack>
        {summary.missingItems.length > 0 && (
          <Text fontSize="sm" data-testid="seed-opening-missing">
            {copy.adminSeedOpeningMissing}:{' '}
            {summary.missingItems
              .map(({ item, count }) => `${OPEN_ITEM_LABEL[item]} ${count}`)
              .join(' · ')}
          </Text>
        )}
        {summary.creators.length > 0 && (
          <Stack gap="1" fontSize="sm" data-testid="seed-opening-creators">
            <Text>
              {copy.adminSeedOpeningCreators}:{' '}
              {summary.creators
                .map(({ actor, count }) => `${nicknameShown(actor.nickname)} ${count}`)
                .join(' · ')}
            </Text>
            <Text color="fg.muted">{copy.adminSeedOpeningCreatorsHint}</Text>
          </Stack>
        )}
        {excluded.length > 0 && (
          <Stack gap="3">
            <Text fontSize="sm" color="fg.muted">
              {copy.adminSeedOpeningExcludedHint}
            </Text>
            {excluded.map((state) => (
              <ExcludedList key={state} state={state} categoryId={categoryId} />
            ))}
          </Stack>
        )}
      </Card.Body>
    </Card.Root>
  );
}

/** Each excluded market with its detail link, close, missing items and any preview warnings. */
function ExcludedList({
  state,
  categoryId,
}: {
  state: SeedOpeningState;
  categoryId: number | undefined;
}) {
  const list = useSeedOpeningCandidates(state, categoryId, true);
  return (
    <Stack gap="1" fontSize="sm" data-testid={`seed-opening-excluded-${state}`}>
      <Text fontWeight="medium">{SEED_OPENING_STATE_LABEL[state]}</Text>
      {list.isPending ? (
        <Skeleton height="6" />
      ) : list.isError ? (
        <Text color="fg.error">{copy.errUnknown}</Text>
      ) : (
        <Stack as="ul" gap="1" ps="5" listStyleType="disc">
          {list.data.map((market) => (
            <li key={market.id} data-testid={`seed-opening-excluded-${state}-${market.id}`}>
              <ChakraLink asChild>
                <NextLink href={`/admin/markets/${market.id}`}>{market.title}</NextLink>
              </ChakraLink>{' '}
              <Text as="span" color="fg.muted">
                · {market.categoryName} · {formatKst(market.closeAt)}
                {market.missingItems.length > 0 && ` · ${openItemLine(market.missingItems)}`}
              </Text>
              {market.state === 'validation_warnings' && (
                <SeedOpeningWarnings
                  step="preview"
                  marketId={market.id}
                  warnings={market.warnings}
                />
              )}
            </li>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
