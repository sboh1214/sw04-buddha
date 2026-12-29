import {
  type AdminBetaMetrics,
  formatCoin,
  marketMakerProtectionReasonSchema,
} from '@buddha/shared';
import { Badge, Heading, HStack, SimpleGrid, Stack, Text } from '@chakra-ui/react';
import { copy } from '@/copy';
import { observationAsOf } from '@/lib/admin-observation-metrics';
import { isoToKstLocal } from '@/lib/datetime';
import { PROTECTION_REASON_LABEL } from '../market-makers/protection';

const number = (n: string | bigint | number) => BigInt(n).toLocaleString('ko-KR');
const count = (value: string) => copy.adminBetaCount.replace('{n}', number(value));
const contracts = (value: string) => copy.adminBetaContracts.replace('{n}', number(value));
const loss = (value: string | null) =>
  value === null ? copy.adminObservationNoData : formatCoin(BigInt(value));

// A current period can end during its first minute. Retain the exact
// cutoff rather than presenting it as an empty interval.
function boundary(iso: string) {
  const seconds = new Date(iso)
    .toISOString()
    .slice(16, 23)
    .replace(/\.000$/, '');
  return isoToKstLocal(iso).replace('T', ' ') + (seconds === ':00' ? '' : seconds);
}

// Same tenths-of-a-percent rounding as 관측 지표, with exact aggregate counts.
function percent(part: string, total: string) {
  const denominator = BigInt(total);
  if (!denominator) return copy.adminObservationNoTarget;
  const tenths = (1_000n * BigInt(part) + denominator / 2n) / denominator;
  return `${tenths / 10n}.${tenths % 10n}%`;
}

function duration(value: string | bigint) {
  const ms = BigInt(value);
  const hours = ms / 3_600_000n;
  const minutes = (ms / 60_000n) % 60n;
  const fraction = String(ms % 1_000n)
    .padStart(3, '0')
    .replace(/0+$/, '');
  const seconds = String((ms / 1_000n) % 60n) + (fraction ? `.${fraction}` : '');
  return [
    hours && copy.adminObservationElapsedHours.replace('{n}', number(hours)),
    minutes && copy.adminObservationElapsedMinutes.replace('{n}', number(minutes)),
    (seconds !== '0' || !ms) && copy.adminBetaSeconds.replace('{n}', seconds),
  ]
    .filter(Boolean)
    .join(' ');
}

function Metric({
  id,
  label,
  value,
  detail,
  hint,
  attention,
}: {
  id: string;
  label: string;
  value: string;
  detail?: string;
  hint?: string;
  attention?: boolean;
}) {
  return (
    <Stack
      gap="1"
      minW="0"
      borderWidth="1px"
      borderRadius="md"
      p="3"
      bg={attention ? 'red.subtle' : 'bg.panel'}
      data-testid={`beta-${id}`}
    >
      <HStack flexWrap="wrap" justify="space-between">
        <Heading as="h5" size="sm">
          {label}
        </Heading>
        {attention && (
          <Badge colorPalette="red" variant="solid">
            {copy.adminBetaReview}
          </Badge>
        )}
      </HStack>
      <Text fontWeight="semibold" fontSize="xl">
        {value}
      </Text>
      {detail && <Text fontSize="sm">{detail}</Text>}
      {hint && (
        <Text fontSize="sm" color="fg.muted">
          {hint}
        </Text>
      )}
    </Stack>
  );
}

function Ratio({
  id,
  label,
  hint,
  part,
  total,
  format = contracts,
}: {
  id: string;
  label: string;
  hint: string;
  part: string;
  total: string;
  format?: (value: string) => string;
}) {
  return (
    <Metric
      id={id}
      label={label}
      hint={hint}
      value={percent(part, total)}
      detail={`${format(part)} / ${format(total)}`}
    />
  );
}

const reasons = marketMakerProtectionReasonSchema.options;

function Quality({ quality }: { quality: AdminBetaMetrics['quality'] }) {
  const { generation } = quality;
  return (
    <>
      <Stack as="section" gap="2" data-testid="beta-generation">
        <Heading as="h4" size="md">
          {copy.adminBetaGeneration}
        </Heading>
        {generation.attempts === '0' ? (
          <Text color="fg.muted">{copy.adminBetaNoAttempts}</Text>
        ) : (
          <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
            <Ratio
              id="generation-success"
              label={copy.adminBetaSuccess}
              part={generation.succeeded}
              total={generation.attempts}
              hint={copy.adminBetaSuccessHint}
              format={count}
            />
            <Ratio
              id="generation-duplicates"
              label={copy.adminBetaDuplicates}
              part={generation.duplicates}
              total={generation.attempts}
              hint={copy.adminBetaDuplicatesHint}
              format={count}
            />
          </SimpleGrid>
        )}
        <Metric
          id="generation-edits"
          label={copy.adminBetaEdits}
          value={copy.adminBetaEditedDrafts.replace('{n}', number(generation.editedDrafts))}
          detail={copy.adminBetaEditedItems
            .replace('{edits}', number(generation.edits))
            .replace('{items}', number(generation.changedItems))}
          hint={copy.adminBetaEditsHint}
        />
      </Stack>

      <Stack as="section" gap="2">
        <Heading as="h4" size="md">
          {copy.adminBetaBotQuality}
        </Heading>
        <Text color="fg.muted" fontSize="sm">
          {copy.adminBetaBotWindow}
        </Text>
        <SimpleGrid columns={{ base: 1, md: 3 }} gap="3">
          <Ratio
            id="bot-expiry"
            label={copy.adminBetaExpiry}
            part={quality.expiredWithoutRenewal}
            total={quality.botQuotes}
            hint={`${copy.adminBetaExpiryHint} · ${copy.adminBetaTimed.replace('{n}', number(quality.timedQuotes))}`}
            format={count}
          />
          <Metric
            id="bot-protection"
            label={copy.adminBetaProtection}
            value={count(
              String(
                reasons.reduce((sum, key) => sum + BigInt(quality.protectionEntries[key]), 0n),
              ),
            )}
            detail={reasons
              .map(
                (key) => `${PROTECTION_REASON_LABEL[key]} ${count(quality.protectionEntries[key])}`,
              )
              .join(' · ')}
          />
          <Ratio
            id="bot-resume"
            label={copy.adminBetaResume}
            part={quality.expandedTrials}
            total={quality.trialApprovals}
            hint={copy.adminBetaResumeHint}
            format={count}
          />
          <Metric
            id="bot-failed-trials"
            label={copy.adminBetaFailedTrials}
            value={count(quality.failedTrials)}
            hint={copy.adminBetaFailedTrialsHint}
          />
          <Metric
            id="bot-false-alarms"
            label={copy.adminBetaFalseAlarms}
            value={count(quality.falseAlarms)}
            hint={copy.adminBetaFalseAlarmsHint}
          />
        </SimpleGrid>
      </Stack>
    </>
  );
}

type Latency = AdminBetaMetrics['latency'];

function Timing({
  id,
  label,
  sample,
  hint,
}: {
  id: string;
  label: string;
  sample: Latency['trade'];
  hint?: string;
}) {
  return (
    <Metric
      id={`latency-${id}`}
      label={label}
      value={
        sample ? copy.adminBetaP95.replace('{ms}', number(sample.p95Ms)) : copy.adminBetaUnavailable
      }
      detail={
        sample
          ? copy.adminBetaSampled
              .replace('{count}', number(sample.count))
              .replace('{ms}', number(sample.maxMs))
          : undefined
      }
      hint={hint}
    />
  );
}

function Timings({ latency }: { latency: Latency }) {
  const { screen } = latency;
  return (
    <>
      <Stack as="section" gap="2">
        <Heading as="h4" size="md">
          {copy.adminBetaServer}
        </Heading>
        <Text color="fg.muted" fontSize="sm">
          {copy.adminBetaServerHint}
        </Text>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
          <Timing
            id="trade"
            label={copy.adminBetaTrade}
            sample={latency.trade}
            hint={copy.adminBetaTradeHint}
          />
          <Timing
            id="cancel"
            label={copy.adminBetaCancel}
            sample={latency.cancel}
            hint={copy.adminBetaCancelHint}
          />
        </SimpleGrid>
      </Stack>
      <Stack as="section" gap="2" data-testid="beta-latency-screen">
        <Heading as="h4" size="md">
          {copy.adminBetaSynthetic}
        </Heading>
        <Text color="fg.muted" fontSize="sm">
          {copy.adminBetaSyntheticHint}
        </Text>
        {screen ? (
          <>
            <HStack flexWrap="wrap">
              <Badge
                colorPalette={screen.passed ? 'green' : 'red'}
                data-testid="beta-screen-result"
              >
                {screen.passed ? copy.adminBetaSyntheticPassed : copy.adminBetaSyntheticFailed}
              </Badge>
              <Text fontSize="sm">
                {copy.adminBetaSyntheticRun
                  .replace('{at}', boundary(screen.createdAt))
                  .replace('{commit}', screen.commit.slice(0, 7))}
              </Text>
            </HStack>
            <Text color="fg.muted" fontSize="sm">
              {copy.adminBetaSyntheticCriteria}
            </Text>
            <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
              <Timing
                id="mobile"
                label={copy.adminBetaMobile}
                sample={screen.mobile}
                hint={screen.mobile ? undefined : copy.adminBetaIncomplete}
              />
              <Timing
                id="desktop"
                label={copy.adminBetaDesktop}
                sample={screen.desktop}
                hint={screen.desktop ? undefined : copy.adminBetaIncomplete}
              />
            </SimpleGrid>
          </>
        ) : (
          <Text color="fg.muted">{copy.adminBetaUnavailable}</Text>
        )}
      </Stack>
    </>
  );
}

/** The safety result and the user-experience one stand apart: neither can hide the other. */
function Results({ activity, latency }: Pick<AdminBetaMetrics, 'activity' | 'latency'>) {
  const safe = [
    activity.assetMismatches,
    activity.collateralMismatches,
    activity.settlementMismatches,
  ].every((incidents) => incidents === '0');
  const { screen } = latency;
  const delays = [screen?.mobile, screen?.desktop].flatMap((sample) =>
    sample ? [sample.p95Ms] : [],
  );
  const experience = [
    ['sell', copy.adminBetaMemberSell, percent(activity.memberSoldQty, activity.memberSellQty)],
    ['two-sided', copy.adminBetaTwoSided, percent(activity.twoSidedMs, activity.openMs)],
  ] as const;
  return (
    <Stack as="section" gap="2" data-testid="beta-results">
      <Heading as="h4" size="md">
        {copy.adminBetaResults}
      </Heading>
      <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
        <Stack gap="1" borderWidth="1px" borderRadius="md" p="3" data-testid="beta-safety">
          <HStack justify="space-between" flexWrap="wrap">
            <Heading as="h5" size="sm">
              {copy.adminBetaSafety}
            </Heading>
            <Badge colorPalette={safe ? 'green' : 'red'}>
              {safe ? copy.adminBetaPassed : copy.adminBetaReview}
            </Badge>
          </HStack>
          <Text fontSize="sm" color="fg.muted">
            {copy.adminBetaSafetyHint}
          </Text>
        </Stack>
        <Stack gap="1" borderWidth="1px" borderRadius="md" p="3" data-testid="beta-experience">
          <Heading as="h5" size="sm">
            {copy.adminBetaExperience}
          </Heading>
          {experience.map(([id, label, value]) => (
            <HStack key={id} justify="space-between" flexWrap="wrap" fontSize="sm">
              <Text>
                {label} {value}
              </Text>
              <Badge>{copy.adminBetaNoGoal}</Badge>
            </HStack>
          ))}
          <HStack justify="space-between" flexWrap="wrap" fontSize="sm">
            <Text>
              {copy.adminBetaScreenTarget}{' '}
              {delays.length > 0 && copy.adminBetaP95.replace('{ms}', number(Math.max(...delays)))}
            </Text>
            <Badge
              colorPalette={screen ? (screen.passed ? 'green' : 'red') : undefined}
              data-testid="beta-experience-screen"
            >
              {screen
                ? screen.passed
                  ? copy.adminBetaPassed
                  : copy.adminBetaMissedTarget
                : copy.adminBetaUnavailable}
            </Badge>
          </HStack>
          <Text fontSize="sm" color="fg.muted">
            {copy.adminBetaExperienceHint}
          </Text>
        </Stack>
      </SimpleGrid>
    </Stack>
  );
}

export function BetaReport({ data }: { data: AdminBetaMetrics }) {
  const { activity, risk } = data;
  const approvals = BigInt(activity.approvalCount);
  const average = approvals
    ? duration((BigInt(activity.approvalMs) + approvals / 2n) / approvals)
    : copy.adminObservationNoTarget;

  return (
    <Stack
      gap="5"
      minW="0"
      wordBreak="keep-all"
      overflowWrap="anywhere"
      fontVariantNumeric="tabular-nums"
    >
      <Stack gap="1" role="status">
        <Text fontWeight="medium" data-testid="beta-range">
          {copy.adminBetaRange
            .replace('{from}', boundary(data.from))
            .replace('{to}', boundary(data.to))}
        </Text>
        <Text color="fg.muted" fontSize="sm" data-testid="beta-as-of">
          {observationAsOf(data.asOf)}
        </Text>
      </Stack>

      <Results activity={activity} latency={data.latency} />

      <Stack as="section" gap="2">
        <Heading as="h4" size="md">
          {copy.adminBetaLiquidity}
        </Heading>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
          <Ratio
            id="bot-fill"
            label={copy.adminBetaBotFill}
            hint={copy.adminBetaBotFillHint}
            part={activity.botFilledQty}
            total={activity.botPostedQty}
          />
          <Ratio
            id="member-sell"
            label={copy.adminBetaMemberSell}
            hint={copy.adminBetaMemberSellHint}
            part={activity.memberSoldQty}
            total={activity.memberSellQty}
          />
          <Ratio
            id="two-sided"
            label={copy.adminBetaTwoSided}
            hint={copy.adminBetaTwoSidedHint}
            part={activity.twoSidedMs}
            total={activity.openMs}
            format={duration}
          />
          <Ratio
            id="bot-two-sided"
            label={copy.adminBetaBotTwoSided}
            hint={copy.adminBetaBotTwoSidedHint}
            part={activity.botTwoSidedMs}
            total={activity.openMs}
            format={duration}
          />
        </SimpleGrid>
      </Stack>

      <Stack as="section" gap="2">
        <Heading as="h4" size="md">
          {copy.adminBetaLoss}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminBetaLossHint}
        </Text>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
          <Metric id="risk-held" label={copy.adminBetaHeld} value={loss(risk.maxHeldLossCoin)} />
          <Metric
            id="risk-reserved"
            label={copy.adminBetaReserved}
            value={loss(risk.maxReservedLossCoin)}
          />
          <Metric
            id="risk-slow"
            label={copy.adminBetaSlowLoss}
            value={copy.adminBetaMarkets.replace('{n}', number(risk.slowLossMarkets))}
            hint={copy.adminBetaSlowLossHint}
          />
        </SimpleGrid>
        <Text fontSize="sm" data-testid="beta-risk-samples">
          {copy.adminBetaSamples
            .replace('{n}', number(risk.observations))
            .replace('{missed}', number(risk.missed))}
        </Text>
        {risk.missed !== '0' && (
          <Text color="orange.fg" fontSize="sm">
            {copy.adminBetaMissed}
          </Text>
        )}
      </Stack>

      <Stack as="section" gap="2">
        <Heading as="h4" size="md">
          {copy.adminBetaMismatch}
        </Heading>
        <SimpleGrid columns={{ base: 1, md: 3 }} gap="3">
          {(
            [
              ['assets', copy.adminBetaAssets, activity.assetMismatches],
              ['collateral', copy.adminBetaCollateral, activity.collateralMismatches],
              ['settlement', copy.adminBetaSettlement, activity.settlementMismatches],
            ] as const
          ).map(([field, label, incidents]) => (
            <Metric
              key={field}
              id={`mismatch-${field}`}
              label={label}
              value={count(incidents)}
              attention={incidents !== '0'}
            />
          ))}
        </SimpleGrid>
      </Stack>

      <Metric
        id="approval"
        label={copy.adminBetaApproval}
        value={average}
        detail={copy.adminBetaApprovalHint
          .replace('{n}', number(approvals))
          .replace('{duration}', duration(activity.approvalMs))}
      />
      <Quality quality={data.quality} />
      <Timings latency={data.latency} />
    </Stack>
  );
}
