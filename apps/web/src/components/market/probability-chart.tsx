'use client';

import {
  Alert,
  Box,
  Button,
  HStack,
  SegmentGroup,
  Skeleton,
  Stack,
  Text,
  VisuallyHidden,
} from '@chakra-ui/react';
import { type MarketStatus, isPreCloseMarketStatus } from '@buddha/shared';
import { type PointerEvent, useId, useMemo, useRef, useState } from 'react';
import { useDisplayTimeZone } from '@/components/time-zone/time-zone-provider';
import { ChartDataTable, LineChart } from '@/components/ui/line-chart';
import { copy } from '@/copy';
import { useMarketTicks } from '@/hooks/use-markets';
import {
  type ChartLayout,
  type ChartSide,
  type ChartSummaryLabels,
  axisLabels,
  chartLayout,
  chartSummary,
  formatChartPct,
  pointerIndex,
  readoutIndex,
  readoutMove,
  sampleForTable,
} from '@/lib/chart';
import { formatChartTime } from '@/lib/datetime';
import { formatContracts } from '@/lib/market-admin';
import { TICK_RANGES, type TickRange, initialTickRange, isClosedWindow } from '@/lib/ticks';

/**
 * The four words the accessible summary joins its readings with (lib/chart.ts keeps `copy` out).
 * The last is '현재' while trading goes on and '마지막' after it (ADR-0139).
 */
function summaryLabels(status: MarketStatus, catchingUp: boolean): ChartSummaryLabels {
  return {
    start: copy.chartSummaryStart,
    high: copy.chartSummaryHigh,
    low: copy.chartSummaryLow,
    current:
      isPreCloseMarketStatus(status) && !catchingUp
        ? copy.chartSummaryCurrent
        : copy.chartSummaryLast,
  };
}

const RANGE_ITEMS: { value: TickRange; label: string }[] = [
  { value: '1H', label: copy.chartRangeHour },
  { value: '1D', label: copy.chartRangeDay },
  { value: '1W', label: copy.chartRangeWeek },
  { value: 'all', label: copy.chartRangeAll },
];
const SIDE_ITEMS: { value: ChartSide; label: string }[] = [
  { value: 'YES', label: copy.yes },
  { value: 'NO', label: copy.no },
];

export interface ProbabilityChartProps {
  /**
   * The market's canonical lower-cased uuid. `GET /markets/:id/ticks` is guarded by
   * `uuidParamSchema` and answers 400 for a slug, so a slug-routed page passes `market.id`.
   */
  marketId: string;
  /** The market question; the chart's accessible name is built from it. */
  label: string;
  /**
   * The live last-fill price in bp, from the market cache the socket writes to, or `null` before
   * the first fill — when the series is empty too and there is no level to hold.
   */
  currentBp: number | null;
  /** This price, count and instant must come from the same market snapshot. */
  currentTradeCount: number;
  lastFillAt: string | null;
  /** The same row's status: whether the summary ends on '현재' or '마지막'. */
  status: MarketStatus;
  /**
   * The range the toggle opens on (`initialTickRange`), read once at mount: a status that
   * changes under the reader leaves the range they chose.
   */
  defaultRange?: TickRange;
  'data-testid'?: string;
}

export function ProbabilityChart({
  marketId,
  label,
  currentBp,
  currentTradeCount,
  lastFillAt,
  status,
  defaultRange,
  'data-testid': testId = 'probability-chart',
}: ProbabilityChartProps) {
  const [range, setRange] = useState<TickRange>(defaultRange ?? initialTickRange(status));
  const [side, setSide] = useState<ChartSide>('YES');
  const series = useMarketTicks(marketId, range, currentTradeCount);
  const held = series.data;
  const layout = useMemo(
    () =>
      held &&
      chartLayout(
        held,
        { bp: currentBp, lastFillAt, tradeCount: currentTradeCount },
        isClosedWindow(held),
        side,
      ),
    [held, currentBp, lastFillAt, currentTradeCount, side],
  );
  // A snapshot ahead of /ticks cannot tell us the missing fill's size.
  const hasTrades = currentTradeCount > 0 || (held?.tradeCount ?? 0) > 0 || !!layout?.points.length;
  const draw = layout && (layout.points.length > 0 || !!layout.geometry.dotted);
  return (
    <Stack gap="2" data-testid={testId}>
      <HStack wrap="wrap" gap="2" justify="space-between">
        {hasTrades && (
          <SegmentGroup.Root
            size="sm"
            value={side}
            onValueChange={({ value }) => {
              if (value === 'YES' || value === 'NO') setSide(value);
            }}
            aria-label={copy.chartSideLabel}
            data-testid="chart-side"
          >
            <SegmentGroup.Indicator />
            <SegmentGroup.Items items={SIDE_ITEMS} />
          </SegmentGroup.Root>
        )}
        <SegmentGroup.Root
          size="sm"
          ms="auto"
          value={range}
          onValueChange={({ value }) => {
            const next = TICK_RANGES.find((candidate) => candidate === value);
            if (next) setRange(next);
          }}
          aria-label={copy.chartRangeLabel}
          data-testid="chart-range"
        >
          <SegmentGroup.Indicator />
          <SegmentGroup.Items items={RANGE_ITEMS} />
        </SegmentGroup.Root>
      </HStack>
      {hasTrades && side === 'NO' && (
        <Text color="fg.muted" fontSize="sm" data-testid="chart-no-complement">
          {copy.chartNoComplement}
        </Text>
      )}
      {series.isPending ? (
        // A SIBLING skeleton, never a wrapper: `Skeleton`'s `loading` variant defaults to true,
        // so `<Skeleton>` around the chart would hide it for good.
        <Skeleton height="32" />
      ) : series.isLoadingError ? (
        <Stack gap="2" align="flex-start">
          <Alert.Root status="error" role="alert">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{copy.errUnknown}</Alert.Description>
            </Alert.Content>
          </Alert.Root>
          <Button size="sm" variant="outline" onClick={() => void series.refetch()}>
            {copy.retry}
          </Button>
        </Stack>
      ) : (
        <Stack gap="2">
          {/* A failed REFETCH keeps the series that is already drawn — the numbers on screen are
              simply the last ones that arrived, which is what the notice says. */}
          {series.isRefetchError && (
            <Alert.Root status="warning" role="status">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{copy.marketRefreshFailed}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
          )}

          {draw ? (
            <ExecutionPlot
              key={`${marketId}:${range}`}
              layout={layout}
              label={label}
              status={status}
              side={side}
            />
          ) : (
            <>
              {!hasTrades && (
                <Text color="fg.muted" data-testid="probability-chart-empty">
                  {copy.noFills}
                </Text>
              )}
              <Text data-testid="chart-readout" />
            </>
          )}
          {hasTrades && (!draw || layout.catchingUp) && (
            <Text role="status" color="fg.muted" fontSize="sm">
              {copy.chartCatchingUp}
            </Text>
          )}
          {held?.truncated === true && (
            <Text fontSize="xs" color="fg.muted">
              {copy.chartTruncated}
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );
}

interface Readout {
  fillId: string;
  index: number;
  spoken: boolean;
}

interface ExecutionPlotProps {
  layout: ChartLayout;
  label: string;
  status: MarketStatus;
  side: ChartSide;
}

/** The plot spans the chart except the 48px reserved for the right axis. The
 * tooltip, crosshair and last fill dot are HTML positioned in that same box. */
function ExecutionPlot({ layout, label, status, side }: ExecutionPlotProps) {
  const { points, geometry, lastFill } = layout;
  const interactive = points.length > 0;
  const [held, setHeld] = useState<Readout | null>(null);
  const tableId = useId();
  const readoutId = useId();
  const hintId = useId();
  const zone = useDisplayTimeZone();
  const plotRef = useRef<HTMLDivElement>(null);
  const summary =
    chartSummary(points, summaryLabels(status, layout.catchingUp)) ||
    (lastFill ? `${copy.chartSummaryLast} ${formatChartPct(lastFill.bp)}` : '');
  // A live update can move the selected fill. Preserve its identity if it is
  // still here, otherwise clamp the selection to the new window.
  const found = held ? points.findIndex((p) => p.fillId === held.fillId) : -1;
  const index = found >= 0 ? found : readoutIndex(held?.index ?? null, points.length);
  const point = points[index];
  const marker = geometry.at[index];
  const select = (next: number, spoken: boolean) => {
    const fill = points[next];
    if (fill && (fill.fillId !== held?.fillId || spoken !== held?.spoken)) {
      setHeld({ fillId: fill.fillId, index: next, spoken });
    }
  };
  const pointAt = (event: PointerEvent<HTMLDivElement>) => {
    if (!interactive) return;
    const rect = plotRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    select(
      pointerIndex(
        geometry.at,
        (event.clientX - rect.left) / rect.width,
        (event.clientY - rect.top) / rect.height,
        rect.width,
      ),
      false,
    );
  };
  const markerLeft = `${String((marker?.x ?? 0) * 100)}%`;
  return (
    <>
      <Box
        position="relative"
        h={{ base: '40', md: '56' }}
        colorPalette="brand"
        color="colorPalette.fg"
        role={interactive ? 'group' : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-label={interactive ? `${side} ${copy.chartLabel}` : undefined}
        aria-describedby={interactive ? `${hintId} ${readoutId}` : undefined}
        _focusVisible={{
          outline: '2px solid',
          outlineColor: 'colorPalette.focusRing',
          outlineOffset: '2px',
        }}
        touchAction="pan-y pinch-zoom"
        onPointerDown={pointAt}
        onPointerMove={pointAt}
        onPointerLeave={(event) => {
          // A touch releases the pointer immediately. Leave the reading on screen.
          if (event.pointerType === 'mouse' && !held?.spoken) setHeld(null);
        }}
        onPointerCancel={() => setHeld(null)}
        onKeyDown={(event) => {
          const move = readoutMove(event.key, index, points.length);
          if (move.kind === 'ignore') return;
          event.preventDefault();
          if (move.kind === 'clear') setHeld(null);
          else select(move.index, true);
        }}
      >
        {/* Label the floating y-axis. The table gives each fill's exact reading. */}
        <Box position="absolute" inset="0" pointerEvents="none" aria-hidden="true">
          {axisLabels(geometry.domain).map((row) => (
            <Box
              key={`${String(row.bp)}:${String(row.y)}`}
              position="absolute"
              left="0"
              right="0"
              top={`${String(row.y * 100)}%`}
              borderTopWidth="1px"
              borderColor="border"
            >
              <Text
                as="span"
                position="absolute"
                right="0"
                transform="translateY(-50%)"
                px="1"
                bg="bg"
                fontSize="xs"
                color="fg.muted"
                data-testid="probability-chart-axis-label"
              >
                {formatChartPct(row.bp)}
              </Text>
            </Box>
          ))}
        </Box>

        {/* Keep the rightmost dot clear of the axis labels. */}
        <Box
          ref={plotRef}
          position="absolute"
          top="0"
          bottom="0"
          left="0"
          right="12"
          data-testid="probability-chart-plot"
        >
          <LineChart
            geometry={geometry}
            // The summary comes first so a screen reader hears the shape of the series
            // ('시작 61%, 최고 66%, 최저 60%, 현재 63%') before it reaches the sampled table.
            label={`${copy.chartLabel} · ${label} · ${side} · ${summary}`}
            describedBy={interactive ? tableId : undefined}
            area
            data-testid="probability-chart-svg"
            lineTestId="probability-chart-line"
            dottedTestId="probability-chart-dotted"
            shadeTestId="probability-chart-shade"
          />

          {/* Keep the dot round outside the stretched SVG. */}
          {geometry.dot === null ? null : (
            <Box
              position="absolute"
              left={`${String(geometry.dot.x * 100)}%`}
              top={`${String(geometry.dot.y * 100)}%`}
              w="2"
              h="2"
              borderRadius="full"
              bg="colorPalette.fg"
              transform="translate(-50%, -50%)"
              pointerEvents="none"
              aria-hidden="true"
              data-testid="probability-chart-dot"
            />
          )}

          {marker === undefined ? null : (
            <Box
              position="absolute"
              left={markerLeft}
              top="0"
              bottom="0"
              borderLeftWidth="1px"
              borderColor="colorPalette.fg"
              borderStyle="dashed"
              pointerEvents="none"
              aria-hidden="true"
            >
              <Box
                position="absolute"
                top={`${String(marker.y * 100)}%`}
                w="2.5"
                h="2.5"
                borderRadius="full"
                bg="colorPalette.fg"
                transform="translate(-50%, -50%)"
              />
            </Box>
          )}

          <Text
            id={readoutId}
            role="tooltip"
            data-testid="chart-readout"
            aria-live={held?.spoken ? 'polite' : 'off'}
            aria-atomic="true"
            position="absolute"
            left={markerLeft}
            transform={`translateX(-${markerLeft})`}
            top={marker && marker.y > 0.5 ? '0' : undefined}
            bottom={marker && marker.y <= 0.5 ? '0' : undefined}
            w="max-content"
            maxW="100%"
            overflowWrap="anywhere"
            pointerEvents="none"
            bg="bg"
            color="fg"
            fontSize="xs"
            fontVariantNumeric="tabular-nums"
            borderWidth={point ? '1px' : '0'}
            borderRadius="md"
            px={point ? '2' : '0'}
            py={point ? '1' : '0'}
            shadow={point ? 'sm' : undefined}
          >
            {point
              ? `${formatChartTime(point.t, zone)} · ${copy.fillQty} ${formatContracts(point.quantity)} · ${formatChartPct(point.bp)}`
              : ''}
          </Text>
        </Box>
      </Box>
      {geometry.shade && lastFill && (
        <Text fontSize="sm" color="fg.muted" textAlign="end" data-testid="chart-no-hold-label">
          {`${formatChartTime(lastFill.t, zone, 'minute')} ${copy.chartAfter}`}
        </Text>
      )}
      {points.length > 1 && (
        <HStack display={{ base: 'flex', md: 'none' }} justify="space-between">
          <Button
            size="sm"
            variant="outline"
            disabled={index === 0}
            onClick={() => select(index < 0 ? points.length - 2 : index - 1, true)}
          >
            {copy.chartPrevious}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={index === points.length - 1}
            onClick={() => select(index < 0 ? points.length - 1 : index + 1, true)}
          >
            {copy.chartNext}
          </Button>
        </HStack>
      )}
      {interactive && (
        <>
          <VisuallyHidden id={hintId}>{copy.chartReadHint}</VisuallyHidden>
          <ChartDataTable id={tableId} rows={sampleForTable(points, 12)} side={side} zone={zone} />
        </>
      )}
    </>
  );
}
