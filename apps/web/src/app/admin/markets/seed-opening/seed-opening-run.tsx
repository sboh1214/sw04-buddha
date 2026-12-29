'use client';

import {
  Alert,
  Button,
  HStack,
  Link as ChakraLink,
  Progress,
  Skeleton,
  Stack,
  Table,
  Text,
} from '@chakra-ui/react';
import { type MarketValidationCheck, formatCoin } from '@buddha/shared';
import NextLink from 'next/link';
import { type ReactNode } from 'react';
import { copy } from '@/copy';
import { type AdminTreasury } from '@/lib/api';
import { validationCheckRows } from '@/lib/market-review';
import { fillText, seedOpeningTreasuryAvailable } from '@/lib/seed-opening';
import { ValidationCheckItem } from '../reviews/[id]/market-validation-card';

/**
 * Where a run of either step stands (ADR-0213): reading the markets to send (`listing`), sending a
 * chunk, waiting out a 429 (`waiting`), or ended — every chunk sent (`done`), stopped before the
 * next (`stopped`), or a whole request refused (`failed`, with what it said).
 */
export type SeedOpeningRunPhase = 'listing' | 'sending' | 'waiting' | 'stopped' | 'failed' | 'done';

export interface SeedOpeningRunView {
  /** Markets answered so far, and how many the run sends. */
  done: number;
  total: number;
  phase: SeedOpeningRunPhase;
  /** The 429's wait while `waiting`. */
  waitMs: number | null;
  /** What the refused request said, once `failed`. */
  failure: string | null;
}

/**
 * '쓸 수 있는 금고' as the readiness and the prepare's need show it: a placeholder while it is read,
 * '금고 준비 전' before the first issuance (no treasury account yet — the treasury screen's own
 * words; the need weighs it as 0, `seedOpeningTreasuryAvailable`), the treasury screen's
 * '확인 필요' for an account without its balance, the Coin otherwise, and '읽지 못했습니다' only when
 * the read failed with nothing held.
 */
export function SeedOpeningTreasuryAvailable({
  treasury,
  testId,
}: {
  treasury: { data: AdminTreasury | undefined; isError: boolean };
  testId?: string;
}) {
  const { data } = treasury;
  const available = seedOpeningTreasuryAvailable(data);
  return (
    <HStack gap="1" fontSize="sm" flexWrap="wrap" data-testid={testId}>
      <Text>{copy.adminSeedOpeningTreasuryAvailable}:</Text>
      {data === undefined ? (
        treasury.isError ? (
          <Text>{copy.adminSeedOpeningTreasuryUnknown}</Text>
        ) : (
          <Skeleton height="4" width="20" data-testid="seed-opening-treasury-pending" />
        )
      ) : (
        <Text>
          {data.status === 'uninitialized'
            ? copy.treasuryUninitialized
            : available === null
              ? copy.treasuryInconsistent
              : formatCoin(available)}
        </Text>
      )}
    </HStack>
  );
}

/** Whether a run is on its way: its step's button and fields wait for it. */
export function seedOpeningRunActive(phase: SeedOpeningRunPhase | undefined): boolean {
  return phase === 'listing' || phase === 'sending' || phase === 'waiting';
}

/**
 * A run's progress under its step: the markets answered of the run's whole, the bar (busy only while
 * the run goes and its whole is not known yet), a 429's wait, 멈추기 while it goes (the chunk on its
 * way still lands), and once it ended why — with 이어서 보내기 when markets are left, which sends
 * them in the same batch; a stop whose run holds nothing to send (today only 1단계 stopped while it
 * read the markets) says only that it stopped. What came back (`children`) under it.
 */
export function SeedOpeningRunProgress({
  testId,
  run,
  stopping,
  onStop,
  onResume,
  children,
}: {
  testId: string;
  run: SeedOpeningRunView;
  stopping: boolean;
  onStop: () => void;
  onResume: (() => void) | null;
  children: ReactNode;
}) {
  const active = seedOpeningRunActive(run.phase);
  return (
    <Stack gap="3" data-testid={testId} data-phase={run.phase}>
      <Progress.Root
        value={active && (run.phase === 'listing' || run.total === 0) ? null : run.done}
        max={Math.max(1, run.total)}
        size="sm"
        colorPalette="brand"
      >
        <Progress.Track>
          <Progress.Range />
        </Progress.Track>
      </Progress.Root>
      <Text fontSize="sm" role="status" data-testid={`${testId}-progress`}>
        {run.phase === 'listing'
          ? copy.adminSeedOpeningListing
          : fillText(copy.adminSeedOpeningProgress, { done: run.done, total: run.total })}
      </Text>
      {run.phase === 'waiting' && run.waitMs !== null && (
        <Text fontSize="sm" color="fg.muted" data-testid={`${testId}-waiting`}>
          {fillText(copy.adminSeedOpeningRateLimited, { n: Math.ceil(run.waitMs / 1_000) })}
        </Text>
      )}
      {run.phase === 'done' && (
        <Text fontSize="sm" data-testid={`${testId}-done`}>
          {run.total === 0 ? copy.adminSeedOpeningNothing : copy.adminSeedOpeningRunDone}
        </Text>
      )}
      {run.phase === 'stopped' && (
        <Text fontSize="sm" data-testid={`${testId}-stopped`}>
          {onResume === null ? copy.adminSeedOpeningStoppedEnd : copy.adminSeedOpeningStopped}
        </Text>
      )}
      {run.phase === 'failed' && (
        <Alert.Root status="error" role="alert" data-testid={`${testId}-failed`}>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>
              {copy.adminSeedOpeningRunFailed}: {run.failure ?? copy.errUnknown}
            </Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
      <HStack gap="2" flexWrap="wrap">
        {active && (
          <Button
            size="sm"
            variant="outline"
            loading={stopping}
            onClick={onStop}
            data-testid={`${testId}-stop`}
          >
            {copy.adminSeedOpeningStop}
          </Button>
        )}
        {!active && onResume !== null && (
          <Button size="sm" variant="outline" onClick={onResume} data-testid={`${testId}-resume`}>
            {copy.adminSeedOpeningResume}
          </Button>
        )}
      </HStack>
      {children}
    </Stack>
  );
}

/** These checks have no saved run. Keep each answer next to its market at the step that saw it. */
export function SeedOpeningWarnings({
  step,
  marketId,
  warnings,
  explanation,
}: {
  step: 'preview' | 'prepare' | 'approve';
  marketId: string;
  warnings: readonly MarketValidationCheck[] | undefined;
  explanation?: string;
}) {
  const checks = warnings?.filter((check) => check.severity === 'warning' && !check.passed);
  if (!checks?.length) return explanation ?? null;
  const rows = validationCheckRows({ checks }, null);
  if (!rows.length) return explanation ?? null;
  return (
    <Stack gap="2">
      {explanation && <Text>{explanation}</Text>}
      <Stack as="ul" gap="2" listStyleType="none">
        {rows.map((row) => (
          <ValidationCheckItem
            key={row.check}
            row={row}
            seedPrefix={`seed-opening-${step}-${marketId}`}
          />
        ))}
      </Stack>
    </Stack>
  );
}

/**
 * The markets a run did not take as asked, one row each: the market (linked to its detail) and why,
 * in the words of its step (`why`). `testId` names the table, `-<marketId>` each row.
 */
export function SeedOpeningRunResults({
  testId,
  title,
  rows,
}: {
  testId: string;
  title: string;
  rows: readonly { marketId: string; title: string | null; why: ReactNode; outcome: string }[];
}) {
  if (rows.length === 0) return null;
  return (
    <Stack gap="2">
      <Text fontWeight="medium">{title}</Text>
      <Table.ScrollArea borderWidth="1px" borderRadius="l2">
        <Table.Root size="sm" data-testid={testId}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>{copy.adminSeedOpeningColMarket}</Table.ColumnHeader>
              <Table.ColumnHeader>{copy.adminSeedOpeningColWhy}</Table.ColumnHeader>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => (
              <Table.Row
                key={row.marketId}
                data-testid={`${testId}-${row.marketId}`}
                data-outcome={row.outcome}
              >
                <Table.Cell minW="48" whiteSpace="normal" wordBreak="break-word">
                  <ChakraLink asChild>
                    <NextLink href={`/admin/markets/${row.marketId}`}>
                      {row.title ?? row.marketId}
                    </NextLink>
                  </ChakraLink>
                </Table.Cell>
                <Table.Cell minW="48" whiteSpace="normal" wordBreak="break-word">
                  {row.why}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Stack>
  );
}
