'use client';

import { Alert, Badge, Button, Card, Heading, HStack, Link, Stack, Text } from '@chakra-ui/react';
import { uuidParamSchema, type SeriesDetail, type SeriesOccurrence } from '@buddha/shared';
import NextLink from 'next/link';
import { useState } from 'react';
import { copy } from '@/copy';
import { ADMIN_CALENDAR_KEY, useAdminCalendar } from '@/hooks/use-admin-calendar';
import { ADMIN_SOURCES_KEY, useAdminSources } from '@/hooks/use-admin-collection';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import {
  seriesDetailKey,
  useAdminSeriesDetail,
  useSeriesWrite,
  useSeriesMarket,
  type SeriesWrite,
} from '@/hooks/use-admin-series';
import { calendarAccessError, calendarSourceLabel } from '@/lib/admin-calendar';
import { adminMarketPath } from '@/lib/admin-operations';
import { isApiError, type AdminAllowedSource, type AdminCalendarEvent } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { MARKET_STATUS_LABEL } from '@/lib/market-admin';
import { marketReviewScreenPath } from '@/lib/market-review';
import { SeriesAccess, SeriesAlert, SeriesReads, useSeriesDenial, writeError } from '../access';
import { RuleForm, RuleSummary } from '../rule';
import { labels, SERIES_DRAFT_FAILURE_TEXT } from '../series-copy';
import { CalendarChange, CalendarReview } from './calendar-review';
import { SeriesConfirm, type Transition } from './confirm';
import { renderVersion, Review } from './review';
import { calendarMatches, ScheduleForm, ScheduleSummary } from './schedule';

export function AdminSeriesDetail({ id }: { id: string }) {
  const parsed = uuidParamSchema.safeParse(id);
  return (
    <SeriesAccess>
      {(account) =>
        parsed.success ? (
          <Detail key={parsed.data} account={account} id={parsed.data} />
        ) : (
          <SeriesAlert message={labels.missing} />
        )
      }
    </SeriesAccess>
  );
}

function Detail({ account, id }: { account: string; id: string }) {
  const read = useAdminSeriesDetail(account, id);
  const calendar = useAdminCalendar({ staleTime: 0 });
  const sources = useAdminSources();
  // A conflict can refresh the detail to a newer revision before the rejection is
  // displayed. Keep its mutation outside the revision-keyed editor until dismissed.
  const save = useSeriesWrite();
  if (calendarAccessError(save.error))
    return <SeriesAlert message={writeError(save.error)} retry={() => window.location.reload()} />;
  if (isApiError(read.error, 'NOT_FOUND')) return <SeriesAlert message={labels.missing} />;
  return (
    <SeriesReads
      account={account}
      queries={[
        [seriesDetailKey(account, id), read],
        [ADMIN_CALENDAR_KEY, calendar],
        [ADMIN_SOURCES_KEY, sources],
      ]}
    >
      {read.data && calendar.data && sources.data && (
        // A successful write or another operator's update retires the previous revision's controls.
        <Workspace
          key={read.data.series.revision}
          account={account}
          detail={read.data}
          save={save}
          events={calendar.data.filter((event) => calendarMatches(read.data.series, event))}
          sources={sources.data}
        />
      )}
    </SeriesReads>
  );
}

type Editor =
  | { kind: 'rule' | 'add' }
  | { kind: 'edit' | 'review'; id: string }
  | { kind: 'calendar'; id: string; eventUpdatedAt: string };

function Workspace({
  account,
  detail,
  save,
  sources,
  events,
}: {
  account: string;
  detail: SeriesDetail;
  save: SeriesWrite;
  sources: AdminAllowedSource[];
  events: AdminCalendarEvent[];
}) {
  const { series, occurrences, versions } = detail;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [action, setAction] = useState<Transition | null>(null);
  const review = editor?.kind === 'review' ? occurrences.find((row) => row.id === editor.id) : null;
  // A refusal on the review read also hides the cached series and all other controls.
  const market = useSeriesMarket(review?.marketId);
  const denied = useSeriesDenial(
    account,
    review?.marketId ? [[adminMarketKey(review.marketId), market]] : [],
  );
  if (denied) return denied;
  const version = versions.find((entry) => entry.version === series.ruleVersion);
  if (!version) return <SeriesAlert message={copy.errUnknown} />;
  const source = sources.find(({ id }) => id === series.sourceId);
  const prior = versions.filter((entry) => entry.version !== series.ruleVersion);
  const ended = series.state === 'ended';
  const active = series.state === 'active';
  const pending = occurrences.some((period) => period.pendingRuleVersion !== null);
  const calendarPending = occurrences.some((period) => !!period.calendarChange);
  const calendarEvent = (period: SeriesOccurrence) =>
    events.find((event) => event.id === period.calendarEventId);
  const current = (period: SeriesOccurrence) =>
    !period.calendarChange && calendarEvent(period)?.updatedAt === period.calendarUpdatedAt;
  const canActivate =
    !!occurrences.length && occurrences.every((period) => period.marketId || current(period));
  const busy = !!editor || !!action || save.isPending;
  const close = () => {
    save.reset();
    setEditor(null);
  };
  const open = (editor: Editor) => {
    save.reset();
    setEditor(editor);
  };
  const form = { series, events, account, save, cancel: close };
  const transition = (kind: 'activate' | 'pause' | 'end', disabled = false) => (
    <Button
      size="sm"
      variant={kind === 'activate' ? 'solid' : 'outline'}
      disabled={busy || disabled}
      data-testid={`series-${kind}`}
      onClick={() => setAction({ kind })}
    >
      {kind === 'activate' && series.state === 'paused' ? labels.resume : labels[kind]}
    </Button>
  );

  return (
    <Stack gap="4" minW="0" overflowWrap="anywhere">
      <Link asChild alignSelf="start">
        <NextLink href="/admin/series">{labels.list}</NextLink>
      </Link>
      <HStack flexWrap="wrap">
        <Heading size="lg" as="h3">
          {series.name}
        </Heading>
        <Badge data-testid="series-state">{labels.state[series.state]}</Badge>
      </HStack>
      <HStack flexWrap="wrap" fontSize="sm">
        <Link asChild>
          <NextLink href={`/admin/themes/${series.themeId}`}>{labels.theme}</NextLink>
        </Link>
        <Text>
          {labels.source} · {source ? calendarSourceLabel(source) : `#${series.sourceId}`}
        </Text>
      </HStack>
      {!ended && (
        <HStack flexWrap="wrap">
          {active ? transition('pause') : transition('activate', !canActivate)}
          {transition('end', pending || calendarPending)}
        </HStack>
      )}
      {!ended && (
        <Text fontSize="sm" color="fg.muted">
          {labels.daily}
        </Text>
      )}
      {calendarPending && (
        <Text role="status" color="fg.muted">
          {labels.calendarPending}
        </Text>
      )}
      {pending && (
        <Text role="status" color="fg.muted">
          {labels.pendingHint}
        </Text>
      )}
      {!editor && save.isError && <SeriesAlert message={writeError(save.error)} />}
      <Card.Root>
        <Card.Header>
          <Card.Title as="h4">
            {labels.rule} · {labels.version(series.ruleVersion)}
          </Card.Title>
        </Card.Header>
        <Card.Body gap="3">
          {editor?.kind === 'rule' ? (
            <>
              <Text fontSize="sm">{labels.ruleHint}</Text>
              <RuleForm
                account={account}
                sources={sources}
                save={save}
                options={{ kind: 'edit', series, rule: version.rule, cancel: close }}
              />
            </>
          ) : (
            <>
              <RuleSummary rule={version.rule} />
              {!ended && (
                <Button
                  size="sm"
                  variant="outline"
                  alignSelf="start"
                  disabled={busy || pending}
                  data-testid="series-edit-rule"
                  onClick={() => open({ kind: 'rule' })}
                >
                  {labels.editRule}
                </Button>
              )}
            </>
          )}
          {prior.length > 0 && (
            <details>
              <summary>{labels.versions}</summary>
              {prior.map((entry) => (
                <Stack gap="2" key={entry.version} mt="3">
                  <Text fontWeight="semibold">
                    {labels.version(entry.version)} · {formatKst(entry.createdAt)}
                  </Text>
                  <RuleSummary rule={entry.rule} />
                </Stack>
              ))}
            </details>
          )}
        </Card.Body>
      </Card.Root>
      <HStack flexWrap="wrap">
        <Heading size="md" as="h4">
          {labels.occurrences}
        </Heading>
        {!ended && (
          <Button
            size="sm"
            disabled={busy}
            data-testid="series-add"
            onClick={() => open({ kind: 'add' })}
          >
            {labels.add}
          </Button>
        )}
      </HStack>
      {!occurrences.length && !ended && (
        <Text fontSize="sm" color="fg.muted">
          {labels.noOccurrences}
        </Text>
      )}
      {editor?.kind === 'add' && (
        <Card.Root>
          <Card.Body>
            <ScheduleForm {...form} period={undefined} />
          </Card.Body>
        </Card.Root>
      )}
      {occurrences.map((period) => {
        const { id, marketId, marketStatus, pendingRuleVersion, calendarChange, autoCreated } =
          period;
        const preview = !marketId && renderVersion(detail, period);
        return (
          <Card.Root key={id} data-testid={`series-occurrence-${id}`}>
            <Card.Header>
              <HStack flexWrap="wrap">
                <Card.Title as="h5">
                  {period.targetStart} – {period.targetEnd}
                </Card.Title>
                <Badge>{labels.version(period.ruleVersion)}</Badge>
                {marketStatus && <Badge>{MARKET_STATUS_LABEL[marketStatus]}</Badge>}
                {autoCreated && (
                  <Badge colorPalette="brand" data-testid={`series-auto-${id}`}>
                    {labels.auto}
                  </Badge>
                )}
                {pendingRuleVersion && (
                  <Badge colorPalette="orange">
                    {labels.pending} · {labels.version(pendingRuleVersion)}
                  </Badge>
                )}
              </HStack>
            </Card.Header>
            <Card.Body gap="3">
              {autoCreated && (
                <Text fontSize="sm" color="fg.muted">
                  {labels.autoHint}
                </Text>
              )}
              {!marketId && period.draftFailure && period.draftFailedAt && (
                <Alert.Root status="warning" role="status" data-testid={`series-failure-${id}`}>
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>{labels.failed(formatKst(period.draftFailedAt))}</Alert.Title>
                    <Alert.Description>
                      {SERIES_DRAFT_FAILURE_TEXT[period.draftFailure]}
                    </Alert.Description>
                  </Alert.Content>
                </Alert.Root>
              )}
              {calendarChange && <CalendarChange period={period} change={calendarChange} />}
              {editor?.kind === 'edit' && editor.id === id ? (
                <ScheduleForm {...form} period={period} />
              ) : (
                <>
                  <ScheduleSummary period={period} event={calendarEvent(period)} />
                  {preview && (
                    <details>
                      <summary>{labels.preview}</summary>
                      <RuleSummary rule={preview} />
                    </details>
                  )}
                  <HStack flexWrap="wrap">
                    {!ended && !marketId && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid={`series-edit-${id}`}
                          disabled={busy}
                          onClick={() => open({ kind: 'edit', id })}
                        >
                          {labels.edit}
                        </Button>
                        {active && (
                          <Button
                            size="sm"
                            data-testid={`series-draft-${id}`}
                            disabled={busy || !current(period) || !preview}
                            onClick={() => setAction({ kind: 'draft', period })}
                          >
                            {labels.draft}
                          </Button>
                        )}
                      </>
                    )}
                    {marketId && (
                      <>
                        <Link asChild>
                          <NextLink href={adminMarketPath(marketId)}>{labels.market}</NextLink>
                        </Link>
                        <Link asChild>
                          <NextLink href={marketReviewScreenPath(marketId)}>
                            {labels.marketReview}
                          </NextLink>
                        </Link>
                        {!ended && pendingRuleVersion && (
                          <Button
                            size="sm"
                            disabled={busy}
                            data-testid={`series-review-${id}`}
                            onClick={() => open({ kind: 'review', id })}
                          >
                            {labels.review}
                          </Button>
                        )}
                      </>
                    )}
                    {!ended && calendarChange && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        data-testid={`series-calendar-review-${id}`}
                        onClick={() =>
                          open({
                            kind: 'calendar',
                            id,
                            eventUpdatedAt: calendarChange.eventUpdatedAt,
                          })
                        }
                      >
                        {labels.calendarReview}
                      </Button>
                    )}
                  </HStack>
                </>
              )}
              {editor?.kind === 'calendar' && editor.id === id && (
                <CalendarReview
                  account={account}
                  series={series}
                  period={period}
                  eventUpdatedAt={editor.eventUpdatedAt}
                  save={save}
                  cancel={close}
                />
              )}
              {editor?.kind === 'review' && editor.id === id && (
                <Review
                  account={account}
                  period={period}
                  detail={detail}
                  market={market}
                  save={save}
                  cancel={close}
                />
              )}
            </Card.Body>
          </Card.Root>
        );
      })}
      {action && (
        <SeriesConfirm
          series={series}
          account={account}
          action={action}
          save={save}
          cancel={() => setAction(null)}
        />
      )}
    </Stack>
  );
}
