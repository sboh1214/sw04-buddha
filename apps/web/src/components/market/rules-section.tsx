import { Box, Card, DataList, Heading, Link as ChakraLink } from '@chakra-ui/react';
import { type RuleItem, type TimeItem, longDelayDeadline } from '@buddha/shared';
import { type ReactNode } from 'react';
import { DateTimeText, TimeZoneNameText } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { type Market, type PreviewTerms } from '@/lib/api';
import { disputeWindowText } from '@/lib/market-timeline';
import {
  LONG_DELAY_SEPARATOR,
  type RuleSource,
  longDelayText,
  ruleText,
  showsScheduledOpen,
  sourceView,
  voidPayoutText,
} from '@/lib/market-detail';

/**
 * 규칙 (PLAN 11.4 RulesSection, PLAN 11.1's Kalshi principle): what counts as YES and as NO, by
 * when, where the answer comes from, what a delay, a cancelled event or VOID means, and when
 * trading closes and the market is judged — the market's rule items (#23, ADR-0097), one row each
 * in the admin form's order, then the fixed 조기 결과 공개 and 무효 지급 lines, then its times (#22,
 * ADR-0098, in the form's order too): 예정 개장 시각 while it has not opened (`showsScheduledOpen`),
 * 거래 마감 시각, 발표 예정 시각 ('없음' for an event with no scheduled release, #172 item 13), 예정
 * 판정 시각 and 판정 기준 시간대. The times are rules: #172 item 7 puts them in the rule version.
 * 배경 is a rule item too, but it is its own section before this one (ADR-0067;
 * `LiveBackgroundSection`).
 *
 * #400 (ADR-0221; N07 §4.1, §8.3): 판정 기준 시점 has a row after the fallbacks only when the market
 * has one — a seed market may be without it (M15-D40) — and 조기 결과 공개 is one fixed sentence for
 * every market (M15-D13), after 취소·연기·자료 미발표 처리. The YES·NO 쉬운 설명 are no row here: §8.3's full
 * rules do not list them, and their summary line is #457's.
 *
 * Never collapsed, and there is no prop to collapse it — that is the whole principle (ADR-0093
 * decision 3 '#23 문장 길이와 표시'), and a `Collapsible` here would be one screen refactor away
 * from hiding the section a visitor is asked to trust before spending Coin.
 *
 * No directive, so the section renders inside the server's HTML: AC 2 reads a rules snippet
 * (the YES 조건) out of view-source, before any hydration. Every text is plain on a `pre-wrap`
 * row — no markdown renderer exists in this repo, and adding one for a paragraph would be a
 * dependency plus an HTML-injection surface.
 *
 * A source's name opens its address in a new tab (ADR-0093 decision 3 '#23 출처 주소'; `sourceView`
 * for a half-filled one). `nofollow` as on any outside address, but not `ugc`: the operator wrote
 * it. The fallbacks are numbered in priority order, or read '없음' (#172 item 9), and the switch
 * condition has a row only while there is a fallback to switch to.
 *
 * Every time — 사건 기한, the 장기 지연 기한 instant and the times — is a client island in it
 * (`DateTimeText`): it reads the member's zone (ADR-0063), which the server's HTML and the first
 * client render give as KST, so view-source still holds it. Once the zone is settled, a time also
 * reads in the market's 판정 기준 시간대 on a second line when that is another zone (ADR-0093
 * decision 3 '#22 시간대'); the zone row's Korean name follows hydration too (`TimeZoneNameText`).
 * In the admin preview the admin layout holds them all at KST, with no second line.
 */

/** The repo's placeholder for a field the market has not filled in (admin-market-detail.tsx). */
const EMPTY = '—';

/**
 * What 규칙 draws: every rule item but 배경 and the YES·NO 쉬운 설명 (`RULE_ITEMS`), the times and
 * the 판정 기준 시간대 (`TIME_ITEMS`), and the status, which says whether the 예정 개장 시각 row is
 * drawn. `Market` satisfies it; so does the synthetic row the admin preview builds from the form,
 * whose terms may still be blank (`PreviewTerms`).
 */
export type RulesSectionMarket = Omit<PreviewTerms, 'description'> &
  Pick<
    Market,
    | Exclude<
        RuleItem | TimeItem,
        keyof PreviewTerms | 'backgroundLinks' | 'yesExplanation' | 'noExplanation'
      >
    | 'status'
    | 'disputeWindowMinutes'
    | 'judgingRecordStale'
    | 'publicReadRejected'
  >;

export interface RulesSectionProps {
  market: RulesSectionMarket;
  /**
   * The card's id; each row's is this with its suffix (`-yes`, `-close-at`…), and a time's two
   * lines that with `-viewer-zone` and `-judgement-zone` (`DateTimeText`). No default: each
   * caller has its own to distinguish the admin preview from the form beside it.
   */
  'data-testid': string;
  /**
   * The card's heading level, one below the heading it sits under: `h2` on the member's detail,
   * beside its `h1` question; `h4` in the admin's 질문 검토 화면 preview, under that screen's `h3`
   * (ADR-0225) — an `h2` there would outrank the screen and file the panels after it under 규칙
   * for anyone moving by headings (A-M4-31, as `MarketCard`'s `titleAs`).
   */
  headingAs?: 'h2' | 'h3' | 'h4';
}

export function RulesSection({
  market,
  'data-testid': testId,
  headingAs = 'h2',
}: RulesSectionProps) {
  const hasFallback = market.fallbackSources.length > 0;
  // Blank on a market without one: no row (ADR-0221).
  const judgementAsOf = ruleText(market.judgementAsOf);
  const zone = market.judgementTimeZone;
  return (
    <Card.Root data-testid={testId}>
      <Card.Header>
        <Heading as={headingAs} size="md">
          {copy.rulesSectionTitle}
        </Heading>
      </Card.Header>
      <Card.Body>
        {/* Label above value below md, where a label column would leave a 5,000-character text
            a third of a phone's width; beside it from md up. */}
        <DataList.Root orientation={{ base: 'vertical', md: 'horizontal' }} size="sm">
          <RuleRow label={copy.rulesYes} testId={`${testId}-yes`}>
            {ruleText(market.yesCondition) ?? EMPTY}
          </RuleRow>
          <RuleRow label={copy.rulesNo} testId={`${testId}-no`}>
            {ruleText(market.noCondition) ?? EMPTY}
          </RuleRow>
          <RuleRow label={copy.rulesEventDeadline} testId={`${testId}-event-deadline`}>
            <RuleTime iso={market.eventDeadline} zone={zone} testId={`${testId}-event-deadline`} />
          </RuleRow>
          <RuleRow label={copy.rulesPrimarySource} testId={`${testId}-primary-source`}>
            <RuleSourceLink source={market.primarySource} />
          </RuleRow>
          <RuleRow label={copy.rulesFallbackSources} testId={`${testId}-fallback-sources`}>
            {hasFallback ? (
              <Box as="ol" ps="5" listStyleType="decimal">
                {market.fallbackSources.map((source, index) => (
                  // A fallback's place is its priority, so its index is its identity.
                  <Box as="li" key={index}>
                    <RuleSourceLink source={source} />
                  </Box>
                ))}
              </Box>
            ) : (
              copy.rulesFallbackNone
            )}
          </RuleRow>
          {hasFallback && (
            <RuleRow label={copy.rulesFallbackCondition} testId={`${testId}-fallback-condition`}>
              {ruleText(market.fallbackCondition) ?? EMPTY}
            </RuleRow>
          )}
          {judgementAsOf !== null && (
            <RuleRow label={copy.rulesJudgementAsOf} testId={`${testId}-judgement-as-of`}>
              {judgementAsOf}
            </RuleRow>
          )}
          <RuleRow label={copy.rulesLongDelay} testId={`${testId}-long-delay`}>
            <RuleLongDelay market={market} testId={`${testId}-long-delay`} />
          </RuleRow>
          <RuleRow label={copy.rulesDelayHandling} testId={`${testId}-delay-handling`}>
            {ruleText(market.delayHandling) ?? EMPTY}
          </RuleRow>
          <RuleRow label={copy.rulesEarlyResult} testId={`${testId}-early-result`}>
            {copy.rulesEarlyResultText}
          </RuleRow>
          <RuleRow label={copy.rulesVoidPayout} testId={`${testId}-void-payout`}>
            {voidPayoutText()}
          </RuleRow>
          <RuleRow label={copy.rulesDisputeWindow} testId={`${testId}-dispute-window`}>
            {disputeWindowText(market)}
          </RuleRow>
          <RuleRow label={copy.rulesDisputeProcedure} testId={`${testId}-dispute-procedure`}>
            {copy.rulesDisputeProcedureText}
          </RuleRow>
          {showsScheduledOpen(market.status) && (
            <RuleRow label={copy.rulesScheduledOpenAt} testId={`${testId}-scheduled-open-at`}>
              <RuleTime
                iso={market.scheduledOpenAt}
                zone={zone}
                testId={`${testId}-scheduled-open-at`}
              />
            </RuleRow>
          )}
          <RuleRow label={copy.rulesCloseAt} testId={`${testId}-close-at`}>
            <RuleTime iso={market.closeAt} zone={zone} testId={`${testId}-close-at`} />
          </RuleRow>
          <RuleRow label={copy.rulesAnnouncementAt} testId={`${testId}-announcement-at`}>
            {/* No announcement time is '없음', an event with no scheduled release (#172 item 13). */}
            {market.scheduledAnnouncementAt === null ? (
              copy.rulesAnnouncementNone
            ) : (
              <RuleTime
                iso={market.scheduledAnnouncementAt}
                zone={zone}
                testId={`${testId}-announcement-at`}
              />
            )}
          </RuleRow>
          <RuleRow label={copy.rulesJudgementAt} testId={`${testId}-judgement-at`}>
            <RuleTime
              iso={market.scheduledJudgementAt}
              zone={zone}
              testId={`${testId}-judgement-at`}
            />
          </RuleRow>
          <RuleRow label={copy.rulesJudgementTimeZone} testId={`${testId}-judgement-time-zone`}>
            {zone === null ? EMPTY : <TimeZoneNameText zone={zone} />}
          </RuleRow>
        </DataList.Root>
      </Card.Body>
    </Card.Root>
  );
}

/**
 * A time of the rules: `DateTimeText` in the viewer's zone, with the market's 판정 기준 시간대 as
 * its second line when that differs, or '—' for one not filled in (a draft's). This and the three
 * below draw a rule version's items too (rule-versions-section.tsx, #80), so a version reads as the
 * rules area does.
 */
export function RuleTime({
  iso,
  zone,
  testId,
}: {
  iso: string | null;
  zone: string | null;
  testId: string;
}) {
  if (iso === null) return EMPTY;
  return <DateTimeText iso={iso} judgementTimeZone={zone} testId={testId} />;
}

/**
 * 장기 지연 기한: '예정 판정 시각에서 N일 뒤' (`longDelayText`), and once the market has a scheduled
 * judgement the instant itself (`longDelayDeadline`, #172 item 10: N×24 hours) — the one the admin
 * 판정 panel warns from (#142) and #145's list acts on — so the reader adds no days (#22, ADR-0098).
 * '—' while the days are not set.
 */
export function RuleLongDelay({
  market,
  testId,
}: {
  market: Pick<RulesSectionMarket, 'longDelayDays' | 'scheduledJudgementAt' | 'judgementTimeZone'>;
  testId: string;
}) {
  const text = longDelayText(market.longDelayDays);
  if (text === null) return EMPTY;
  const deadline = longDelayDeadline(market.scheduledJudgementAt, market.longDelayDays);
  if (deadline === null) return text;
  return (
    <>
      {text}
      {LONG_DELAY_SEPARATOR}
      <DateTimeText iso={deadline} judgementTimeZone={market.judgementTimeZone} testId={testId} />
    </>
  );
}

/** A source: its name as a link to its address, or what `sourceView` leaves of a half one. */
export function RuleSourceLink({ source }: { source: RuleSource | null }) {
  const view = sourceView(source);
  if (view === null) return EMPTY;
  if (view.href === null) return view.text;
  return (
    <ChakraLink
      href={view.href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      colorPalette="brand"
      color="colorPalette.fg"
      textDecoration="underline"
    >
      {view.text}
    </ChakraLink>
  );
}

/** One row of the rules: its label, and its value under `testId`. */
export function RuleRow({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    // The direction restated: the horizontal recipe sets none, so the vertical one's column would
    // last past md. Top-aligned: a value of several lines keeps its label on its first. The value
    // is a block, not the recipe's flex row: a time's judgement zone line (`DateTimeText`, #22)
    // goes under the time, and text runs on as text.
    <DataList.Item flexDirection={{ base: 'column', md: 'row' }} alignItems="flex-start">
      <DataList.ItemLabel minW={{ md: '10rem' }}>{label}</DataList.ItemLabel>
      <DataList.ItemValue
        display="block"
        whiteSpace="pre-wrap"
        wordBreak="break-word"
        data-testid={testId}
      >
        {children}
      </DataList.ItemValue>
    </DataList.Item>
  );
}
