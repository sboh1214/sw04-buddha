'use client';

import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  DataList,
  Grid,
  HStack,
  Link as ChakraLink,
  SegmentGroup,
  Skeleton,
  Stack,
  Tag,
  Text,
} from '@chakra-ui/react';
import { formatCoin, isPreCloseMarketStatus, parseCoinAmount } from '@buddha/shared';
import { useQueryClient } from '@tanstack/react-query';
import type { Route } from 'next';
import NextLink from 'next/link';
import { Fragment, type ReactNode, useEffect, useState } from 'react';
import { SummaryFacts } from '@/components/market/core-rules';
import { MarketJudgingRecord } from '@/components/market/market-judging-record';
import { MarketSeriesOrTheme } from '@/components/market/market-series-or-theme';
import { MarketShareButton } from '@/components/market/market-share-button';
import { CountdownBadge } from '@/components/market/countdown-badge';
import { MyPosition } from '@/components/market/my-position';
import { OrderBookSection } from '@/components/market/order-book';
import { OrderEntryBar } from '@/components/market/order-entry-bar';
import { OrderPanel } from '@/components/market/order-panel';
import { OrderPanelProvider, useOrderPanel } from '@/components/market/order-panel-provider';
import { MarketPriceAlert } from '@/components/market/price-alert-switch';
import { ProbabilityChart } from '@/components/market/probability-chart';
import { ProbabilityDisplay } from '@/components/market/probability-display';
import { RecentFills } from '@/components/market/recent-fills';
import { SignInPrompt } from '@/components/market/sign-in-prompt';
import { WatchButton } from '@/components/market/watch-button';
import { MyMarketTrades } from '@/components/orders/my-market-trades';
import { MarketMyOpenOrders } from '@/components/orders/pending-orders';
import { DateTimeText } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { useDisputeOpen } from '@/hooks/use-disputes';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { useMarketSocket } from '@/hooks/use-market-socket';
import { useCategories, useMarket, useMarketBaselineRefresh } from '@/hooks/use-markets';
import { useRecordMarketVisit } from '@/hooks/use-record-market-visit';
import { type Market } from '@/lib/api';
import { cardMarketPending } from '@/lib/card-order-intent';
import { CATEGORY_TRAIL_SEPARATOR, categoryBreadcrumb } from '@/lib/category-label';
import { disputePath } from '@/lib/disputes';
import { MARKET_RESULT_LABEL, MARKET_STATUS_PALETTE } from '@/lib/market-admin';
import {
  type CopiedSection,
  DEFAULT_DETAIL_VIEW,
  DETAIL_SLOTS,
  DETAIL_VIEW_ITEMS,
  type DetailView,
  type DetailWidth,
  JUDGING_RECORD_ANCHOR,
  ORDER_COLUMN_MAX_H,
  ORDER_COLUMN_TOP,
  type PersonalAreaView,
  type SharedSection,
  canShareMarket,
  copyDisplay,
  copyTestId,
  delta24h,
  detailViewOf,
  marketRefreshNotice,
  nextReviewWaitAt,
  perWidth,
  personalAreaView,
  scrollToJudgingRecord,
  showsOrderArea,
  shownJudgementDelay,
  statusNotice,
  viewDisplay,
} from '@/lib/market-detail';
import { marketKey } from '@/lib/market-keys';
import { marketStatusLabel } from '@/lib/market-status';
import { serviceGuideHref } from '@/lib/service-guide';
import { initialTickRange } from '@/lib/ticks';
import { useSession } from '@/lib/use-session';
import { MarketDiscussion } from './market-discussion';
import { MarketNews } from './market-news';
import { MarketTags } from './market-tags';

/**
 * The live half of 시장 상세: everything that a `market:tick` or a `market:status` may change
 * while the page is open (PLAN 11.3, AC 1).
 *
 * It takes an id, not a row. The page seeded `['market', id]` and `['ticks', id, <range>]` into
 * the cache it dehydrated, so the first client render reads the server's own values out of
 * that cache — no second fetch, no skeleton beside hydrated content — and every later value
 * arrives through the same key, whether it comes from the socket or from a refetch. Nothing on
 * this screen holds a copy of the row.
 *
 * `useMarketSocket([marketId])` is the whole of the realtime wiring here: the provider owns
 * the connection and writes the caches through the reducers in `lib/market-live.ts`, so a
 * status transition moves the badge and the notice below without one line of event handling in
 * this file.
 *
 * The frame (#122, ADR-0067) is N02 §4's list in the owner's order (ADR-0061 decision 1, item 16;
 * approved from this PR's screenshots, owner decisions 2026-10-17): 요약 — the question with its
 * category, status, countdown, 관심 등록, YES·NO, 거래량 and 참여자, and at its end the links out:
 * the tags (#17) and the themes (#81) — then 배경, 규칙 (the rule items of #23, the VOID payout
 * and 마감), 공개 판정 기록, the chart, 호가창 with 최근 체결 and 내 거래, 내 포지션 and 내 대기 주문,
 * 토론 (#47, ADR-0075), and optional 관련 시장 (#445) — and 관련 소식 (#82, ADR-0184) where
 * its one line in `DETAIL_SLOTS` puts it (the owner's place from screen mocks). The order at each
 * width is `lib/market-detail.ts`'s — the sections are rendered by iterating `DETAIL_SLOTS`, where
 * 배경, 규칙 and 공개 판정 기록 have one copy for each width's place, so the DOM holds what each
 * width draws in the order it draws it — and this file builds each section and lays the two
 * columns out.
 *
 * - From md up: two columns. The left one holds every section; the right one is the order panel
 *   (#66, ADR-0140), sticky under the header so it stays beside the chart and the 호가 while the
 *   page scrolls (N02 §4 "차트·호가와 주문 패널을 병렬 배치"), and scrolling in itself when 확인 is
 *   taller than the window. Any other status than 거래 중 leaves the column empty: the status
 *   notice on the left already says what the market is (ADR-0048, ADR-0135 D1), and the left
 *   column keeps its width when a market closes under a reader.
 * - Below md: one column whose first screen is 요약 and the chart, then a switch between 호가 and
 *   거래 내역 (최근 체결 and 내 거래), then the rest (N02 §4). The order panel is a bottom sheet
 *   opened from a YES 매수 · NO 매수 bar on an open market (`OrderEntryBar`); a signed-out visitor
 *   types and reads a quote there too and is asked to sign in at 주문 확인 (ADR-0135 D3).
 *
 * The order panel is one (`OrderPanelProvider`): the column and the sheet draw the same state, and
 * only one of them at a time. The provider wraps the whole detail whatever the status, so an order
 * whose answer was lost is read back even after a `market:status` took the area away.
 * - 내 거래 and 내 대기 주문 are the account's own fills and live orders here (#123, ADR-0141:
 *   `MyMarketTrades`, `MarketMyOpenOrders`). 호가창 shows the panel's chosen contract
 *   in the public book (`OrderBookSection`, #452). The personal areas —
 *   내 포지션, 내 거래 and 내 대기 주문 — are drawn for a signed-in reader only; a signed-out visitor
 *   gets one sign-in prompt where 내 포지션 · 내 대기 주문 stand, and neither is ever in the server's
 *   HTML (`personalAreaView`).
 */

/**
 * The two tracks from md up: every section, and the order panel. The panel's track is fixed so
 * the order panel (#66) has a known width to be built in, and the sections take the rest; at md
 * itself (768px, 720px inside the page's padding) that still leaves the chart its own column.
 * `minmax(0, …)` so a long question or a wide table cannot blow the sections out past their track
 * and take the order panel off screen with it.
 */
const DETAIL_COLUMNS = {
  base: 'minmax(0, 1fr)',
  md: 'minmax(0, 1fr) 320px',
  lg: 'minmax(0, 1fr) 360px',
};

/**
 * `/markets/<slug>#judging-record` (#124, ADR-0143 결정 11-8): the way 거래·정산 이력's 정산 줄 opens the
 * detail at 공개 판정 기록. The record is in the DOM once per width, so the address names a
 * `data-anchor`, not an id, and the copy this width draws is the one scrolled to (`drawnAnchor`).
 * Once, when the market's row — which carries the record — is there (`ready`): the sections above
 * it are laid out by then, so the place holds. Nothing happens under any other address.
 */
function useJudgingRecordAnchor(ready: boolean) {
  useEffect(() => {
    if (!ready || window.location.hash !== `#${JUDGING_RECORD_ANCHOR}`) return;
    scrollToJudgingRecord();
  }, [ready]);
}

export interface MarketDetailProps {
  /** The row's canonical lower-cased uuid — the key the page seeded and the socket writes. */
  marketId: string;
  /** Timestamp of the server's detail query for this navigation. */
  marketSeedUpdatedAt: number;
  /**
   * The instant the countdown measures its first render against: the API's own window end,
   * passed down from the page. Never read from the clock here — a `Date.now()` in a render body
   * is a different string on the server and in the browser's first render.
   */
  now?: number;
  /**
   * The question, 배경 and 규칙, rendered by the SERVER component and passed through. This file
   * only places them; it never renders them, so no branch of the ladder below — and no hydration
   * failure — can take the question or the rules out of the HTML that AC 2 reads. Each follows
   * the live row on its own (`LiveQuestionHeading`, `LiveBackgroundSection`, `LiveRulesSection`).
   * 배경 and 규칙 come as one copy per width, each built with that copy's test ids
   * (`copyTestId`): the two widths draw them in different places (`DETAIL_SLOTS`).
   */
  question: ReactNode;
  coreRules: ReactNode;
  background: Record<DetailWidth, ReactNode>;
  rules: Record<DetailWidth, ReactNode>;
  /**
   * Public suggestions (#445) are rendered in the initial HTML when present.
   * One node, not one per width: both widths draw it last (`DETAIL_SLOTS`), and it holds a query
   * and its cards' socket rooms, so it is mounted once.
   */
  related: ReactNode;
  /**
   * The themes this market is in (#81, ADR-0088): a line of links at the end of 요약, rendered by
   * the server component with the list it read. It renders nothing when there is none.
   */
  themes: ReactNode;
}

export function MarketDetail({
  marketId,
  marketSeedUpdatedAt,
  now,
  question,
  coreRules,
  background,
  rules,
  related,
  themes,
}: MarketDetailProps) {
  useMarketSocket([marketId]);
  const market = useMarket(marketId);
  // Re-reads an open market's row every five minutes, for the 24시간 badge's baseline that no
  // event carries — a fixed timer that ticks cannot push back (ADR-0139).
  useMarketBaselineRefresh(marketId, market.data?.status === 'open');
  // 방문 기록 (#151, ADR-0170): this open of the detail, for the signed-in member, once per mount —
  // from the browser, since the server render carries no cookie and the background re-reads above
  // are not opens. The server decides who is not recorded; any failure is swallowed.
  useRecordMarketVisit(marketId);
  const session = useSession();
  // `unknown` on the server and through hydration, so nothing that depends on who is reading — the
  // personal areas, their sign-in prompt, the sheet's body — differs between visitors' HTML.
  const viewer = personalAreaView({
    isPending: session.isPending,
    signedIn: session.data != null,
  });
  const data = market.data;
  useJudgingRecordAnchor(data !== undefined);
  // Read off the live row, so a `market:status` that closes the market takes the order column,
  // the 매수 bar and an open sheet away with it (ADR-0048).
  const orderArea = showsOrderArea(data?.status);

  // Every shared section by its key, and every copied one by its key and width: `DETAIL_SLOTS`,
  // iterated below, is the order they are rendered in. The records have to name a node for each
  // key, and the list alone decides where it goes.
  const sections: Record<SharedSection, ReactNode> = {
    summary: (
      <>
        <Stack gap="4" data-testid="market-summary">
          {/* A failed REFETCH keeps the row that is already drawn — the numbers on screen are
            simply the last ones that arrived, which is what the notice says; a NOT_FOUND says the
            market is not public any more (#78: sent back to a draft). */}
          <MarketRefreshAlert market={market} />
          <Stack gap="3">
            {data !== undefined && (
              <MarketHeaderRow
                market={data}
                now={now}
                shareable={canShareMarket(data, market.error)}
              />
            )}
            {question}
          </Stack>
          {data === undefined ? (
            market.isLoadingError ? (
              <Stack gap="2" align="flex-start">
                <Alert.Root status="error" role="alert">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{copy.errUnknown}</Alert.Description>
                  </Alert.Content>
                </Alert.Root>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void market.refetch();
                  }}
                >
                  {copy.retry}
                </Button>
              </Stack>
            ) : (
              // A sibling skeleton, never a wrapper: `loading` defaults to true, so a Skeleton
              // AROUND the header would hide it for good.
              <Skeleton height="48" />
            )
          ) : (
            <>
              <MarketSummary market={data} />
              <StatusNotice market={data} now={now} />
              {/* The '#이름' chips (#17), each its tag's search: the first of the two lines of links
                out at the end of 요약, the themes' after it (market-tags.tsx). */}
              <MarketTags tags={data.tags} />
            </>
          )}
          {themes}
        </Stack>
        {coreRules}
      </>
    ),
    chart: (
      <Box minW="0">
        {/* `currentBp`, `lastFillAt` and `currentTradeCount` come from ONE read of the row, so
            the chart can never draw one fill's price under another's claim. The range it opens
            on follows the status the page opened with (ADR-0135 C4). */}
        {data !== undefined && (
          <ProbabilityChart
            marketId={marketId}
            label={data.title}
            currentBp={data.lastPrice === null ? null : data.lastPrice * 100}
            currentTradeCount={data.tradeCount}
            lastFillAt={data.lastFillAt}
            status={data.status}
            defaultRange={initialTickRange(data.status)}
          />
        )}
        {/* Right under the chart on every public status (ADR-0135 결정 1의 3, A4), and outside
            the row's condition: a row or a series still loading or failed leaves it there. Its
            link opens the guide's 시장가격의 뜻 (ADR-0135 '남은 것', #136, ADR-0177). The link's
            line box is a fractional height (fontSize xs), so the scroll that brings it above the
            매수 bar on focus (ORDER_ENTRY_SCROLL_PADDING) rounds to a whole pixel and could leave
            its ring a fraction under the bar; its own 4px scroll margin keeps it clear. */}
        <HStack mt="2" wrap="wrap" columnGap="2" rowGap="0.5" fontSize="xs">
          <Text color="fg.muted" data-testid="market-price-notice">
            {copy.marketPriceNotice}
          </Text>
          <ChakraLink
            asChild
            color="fg.muted"
            textDecoration="underline"
            scrollMarginBottom="1"
            data-testid="market-price-guide-link"
          >
            <NextLink href={serviceGuideHref('market-price')}>{copy.guideLinkMarketPrice}</NextLink>
          </ChakraLink>
        </HStack>
      </Box>
    ),
    activity: (
      <MarketActivity marketId={marketId} market={data} now={now} member={viewer === 'member'} />
    ),
    // 내 포지션 and 내 대기 주문: personal areas, so a signed-in reader's only (ADR-0061 decision 1,
    // item 18). A signed-out visitor gets ONE sign-in prompt in their place, which stands for 내
    // 거래 as well (owner decision 2026-10-17, '로그인 안내 하나'). Neither is in the server's HTML.
    position: (
      <PersonalArea viewer={viewer}>
        {/* Both readings follow the LIVE row rather than the positions list's own copy of it:
            `status` says which of the two position lists this account's rows moved to — a
            settled market's holder is in 정산 이력, and asking the open list would tell them
            they never participated — and `live` is what 최근 체결가 and 미실현 손익 are marked
            to (price, time and status, each on its key, #67), so the card cannot disagree with
            the price above it. `undefined` while the row is unknown, which is each prop's
            documented default; the page seeds the cache before the first client render, so that
            is a fallback and not the path. */}
        <MyPosition
          marketId={marketId}
          status={data?.status}
          live={data}
          correction={data?.judgingRecord.correction ?? null}
        />
        {/* 내 대기 주문 (#123, ADR-0141): this market's live orders of the account, the rows MY
            draws with 주문 취소 and '취소 요청 중'. */}
        <MarketMyOpenOrders marketId={marketId} />
      </PersonalArea>
    ),
    // 토론 (#47, ADR-0075): this market's posts as the community list's cards (without their
    // market line), newest first, every one of them a 더 보기 at a time, the count beside the
    // heading and 글쓰기 always there. Public, but read in the browser only — no post in the
    // server's HTML (market-discussion.tsx). One slot at both widths: it holds a query.
    discussion: <MarketDiscussion marketId={marketId} now={now} />,
    // 관련 소식 (#82, ADR-0184): the news items an operator entered, under 82-8's fixed line, newest
    // publish time first. Public: the page read the list on the server (market-news.tsx). One slot
    // at both widths — it holds a query — whose place is `DETAIL_SLOTS`' one line (I-14).
    news: <MarketNews marketId={marketId} />,
    // Public suggestions come last at both widths, when the server has any (#445).
    related,
  };
  // The sections each width draws in its own place, one copy per width. Only 공개 판정 기록 is
  // built here; 배경 and 규칙 are the server's, already one per width.
  const copies: Record<CopiedSection, Record<DetailWidth, ReactNode>> = {
    background,
    rules,
    // 공개 판정 기록 (#24) right after the rules it applies (N03 §8 lists the rules, the current
    // state, the result and the 출처 together), on every public status (owner decision
    // 2026-10-17).
    judging: perWidth((width) => (
      <MarketJudgingRecord market={data} testId={copyTestId('market-judging-record', width)} />
    )),
  };

  return (
    <OrderPanelProvider
      key={marketId}
      marketId={marketId}
      market={data}
      marketPending={cardMarketPending(market, marketSeedUpdatedAt)}
      now={now}
      viewer={viewer}
    >
      <Box data-testid="market-detail">
        <Grid templateColumns={DETAIL_COLUMNS} gap={{ base: '6', md: '8' }}>
          {/* One flex column, in DOM order (`DETAIL_SLOTS`): each width draws its own copies
              and the shared sections, and never anything out of the order the DOM holds it in. A
              copy's wrapper is `display: contents` at its width, so the section in it is the flex
              item, and `none` at the other. Fragments keep each shared section's own element the
              item. */}
          <Stack gap="6" minW="0" data-testid="market-detail-sections">
            {DETAIL_SLOTS.map((slot) =>
              slot.width === 'all' ? (
                <Fragment key={slot.section}>{sections[slot.section]}</Fragment>
              ) : (
                <Box key={`${slot.section}-${slot.width}`} display={copyDisplay(slot.width)}>
                  {copies[slot.section][slot.width]}
                </Box>
              ),
            )}
          </Stack>

          {orderArea ? <OrderArea /> : null}
        </Grid>
        {/* Last in the detail, so its sticky box rests under the last section and leaves with the
            detail (order-entry-bar.tsx). Below md only. */}
        {orderArea ? <OrderEntryBar /> : null}
      </Box>
    </OrderPanelProvider>
  );
}

/**
 * 내 포지션 · 내 대기 주문's place in the column: the member's two areas (`children`), or for a
 * signed-out visitor the one sign-in prompt that stands for every personal area — this pair and 내
 * 거래 in 거래 내역 alike — and says plainly what signing in shows (owner decision 2026-10-17). It
 * comes back to this market. Nothing while the session is unknown, i.e. in the server's HTML and
 * through hydration, so the page is the same for every visitor; the prompt is a card like the
 * sections around it, with no heading of its own, since it names no one section.
 */
function PersonalArea({ viewer, children }: { viewer: PersonalAreaView; children: ReactNode }) {
  if (viewer === 'member') return <>{children}</>;
  if (viewer === 'unknown') return null;
  return (
    <Card.Root data-testid="market-personal-signed-out">
      <Card.Body>
        <SignInPrompt
          message={copy.marketPersonalSignedOut}
          data-testid="market-personal-signed-out-prompt"
        />
      </Card.Body>
    </Card.Root>
  );
}

/**
 * 호가 and 거래 내역 (N02 §4): from md up the 호가창 (#122, ADR-0138: the public book of #179) and,
 * under it, 최근 체결 with 내 거래 (#123, ADR-0116 결정 10의 18; signed-in only — a visitor's prompt
 * is the one at 내 포지션's place); below md a switch between the two, opening on 호가 (ADR-0061
 * decision 1, item 16: 거래 내역 is the market's recent fills and the reader's own trades).
 *
 * Both panels are always rendered and the switch only decides which is displayed below md
 * (`viewDisplay`), so one DOM serves both widths: 호가창 and 최근 체결 are mounted once and never
 * refetched by a switch, the server's HTML is the same at every width, and no test id is drawn
 * twice. The switch is the chart's control (`SegmentGroup`, a radio group under a name) rather
 * than ARIA tabs: from md up the same two panels stand side by side under their own headings with
 * no switch, and a `tabpanel` there would point at tabs nobody can see.
 *
 * `market` is the live row, undefined while it is unknown, and `now` the server's instant: the
 * 호가창 reads its book once more at an open market's close (`bookRereadAt`).
 */
function MarketActivity({
  marketId,
  market,
  now,
  member,
}: {
  marketId: string;
  market: Market | undefined;
  now?: number;
  member: boolean;
}) {
  const [view, setView] = useState<DetailView>(DEFAULT_DETAIL_VIEW);
  return (
    <Stack gap={{ base: '4', md: '6' }} minW="0" data-testid="market-activity">
      <SegmentGroup.Root
        hideFrom="md"
        size="md"
        w="full"
        value={view}
        onValueChange={(details) => {
          const next = detailViewOf(details.value);
          if (next !== undefined) setView(next);
        }}
        aria-label={copy.marketDetailViewLabel}
        data-testid="market-activity-switch"
      >
        <SegmentGroup.Indicator />
        <SegmentGroup.Items items={DETAIL_VIEW_ITEMS} flex="1" justifyContent="center" />
      </SegmentGroup.Root>
      <Box display={viewDisplay(view, 'book')} data-testid="market-activity-book">
        <OrderBookSection marketId={marketId} market={market} now={now} />
      </Box>
      <Stack
        gap="6"
        display={viewDisplay(view, 'history', 'flex')}
        data-testid="market-activity-history"
      >
        <RecentFills marketId={marketId} />
        {member && <MyMarketTrades marketId={marketId} />}
      </Stack>
    </Stack>
  );
}

/**
 * 주문 영역 of an open market from md up: the order panel (#66, ADR-0140) in the right column,
 * sticky under the two-row header and no taller than the window under it, scrolling in itself
 * when 확인 is longer (its buttons stay at its bottom). Below md the same place is the bottom
 * sheet (`OrderEntryBar`), and this column is only hidden there by CSS — so its panel is drawn
 * once the page knows it is md and up (`mdUp`), and a Skeleton holds the place before that (the
 * server's HTML, hydration) and below md: one panel is ever mounted.
 */
function OrderArea() {
  return (
    <Box
      hideBelow="md"
      position="sticky"
      // Where it stands unscrolled, and no taller than the window under that (결정 2-24).
      top={ORDER_COLUMN_TOP}
      alignSelf="start"
      maxH={ORDER_COLUMN_MAX_H}
      overflowY="auto"
      data-testid="order-area"
    >
      <Card.Root>
        <Card.Body>
          <OrderColumnBody />
        </Card.Body>
      </Card.Root>
    </Box>
  );
}

function OrderColumnBody() {
  const { mdUp } = useOrderPanel();
  if (mdUp !== true) return <Skeleton height="48" data-testid="order-panel-pending" />;
  return <OrderPanel place="column" />;
}

/**
 * 요약's first row — 카테고리 · 시리즈 또는 대표 주제 · 상태 · 마감 카운트다운 · 관심 등록 — over the question.
 *
 * The status badge is rendered for every status, including 거래 중, because it is the one
 * reading that says what the server currently thinks this market is — and it is what a
 * `market:status` visibly moves. The countdown is rendered only while the market has not closed
 * (개장 예정, 거래 중, 거래 일시 중단: `isPreCloseMarketStatus`, #174): a settled market has
 * nothing to count down to, and its badge already says so. The two DO disagree for an open
 * market whose close time has passed (거래 중 + 마감됨), and that is the truth: the close job has
 * not run yet, so the row is still `open` (A-M3-31).
 *
 * The category tag writes the whole trail, 경제 › 주택, rather than the leaf alone (ADR-0041's
 * two-level tree): the row only carries the leaf's `{slug, nameKo}`, so the parent's name is
 * read off the `['categories']` query — the one the header's `Nav` already holds, so this is a
 * second observer of a query in flight, never a second request. Until it resolves (the server
 * render, the first client paint) `categoryBreadcrumb` answers the leaf name the row carries,
 * i.e. exactly what this tag said before the tree existed, so the HTML and the hydrating render
 * agree and nothing waits on the query. The tag is also the way back to that leaf's list, as
 * the card's category header is: `prefetch={false}` because `/` is force-dynamic and a
 * prefetch there is a whole filtered list rendered for a link that may never be clicked — the
 * rule every link into `/` in this app follows (the header's search form, the category rows).
 * A UrlObject rather than a template literal, so `href` takes it without a `Route` cast and
 * Next encodes the slug.
 *
 * Under the row, right-aligned under 관심 등록, a watcher's 가격 변동 알림 switch (#146, ADR-0183
 * I-13; `MarketPriceAlert`) — client-only, so the HTML is the same for every visitor; for a watcher
 * of a market before its close the question moves down once when the watch state lands (accepted:
 * 146-12 puts it near the watch button).
 */
export function MarketHeaderRow({
  market,
  now,
  shareable,
}: {
  market: Market;
  now?: number;
  shareable: boolean;
}) {
  const categories = useCategories();
  const trail = categoryBreadcrumb(
    categories.data,
    market.category.slug,
    market.category.nameKo,
  ).join(CATEGORY_TRAIL_SEPARATOR);
  return (
    <Stack gap="1">
      <HStack gap="2" flexWrap="wrap">
        <Tag.Root size="sm" variant="surface" asChild>
          <NextLink
            href={{ pathname: '/', query: { category: market.category.slug } }}
            prefetch={false}
            data-testid="market-detail-category"
          >
            <Tag.Label>{trail}</Tag.Label>
          </NextLink>
        </Tag.Root>
        <MarketSeriesOrTheme market={market} />
        <Badge
          colorPalette={MARKET_STATUS_PALETTE[market.status]}
          variant="subtle"
          data-testid="market-status-badge"
        >
          {/* '판정 지연' in place of '거래 마감' once the scheduled judgement has passed (#22), and
            '이의 검토 중' or '판정 지연' in place of '잠정 결과' while a 판정 이의 holds it (#175). */}
          {marketStatusLabel(market)}
        </Badge>
        {/* Until the market has closed — 개장 예정, 거래 중 and 거래 일시 중단, which closes on schedule
          (ADR-0093 decision 1, item 3) — the time left to the close; after it, the status says it. */}
        {isPreCloseMarketStatus(market.status) && <CountdownBadge market={market} now={now} />}
        {/* 관심 등록 (#89): the end of the first row, above the question, on every public status
          (ADR-0061 decision 3) — where ADR-0064 put it and the owner kept it from this PR's
          screenshots (owner decision 2026-10-17). Client-only state behind a placeholder, so this
          row's HTML is the same for every visitor (watch-button.tsx). */}
        <HStack ms="auto" gap="1">
          {shareable && <MarketShareButton slug={market.slug} title={market.title} />}
          <WatchButton marketId={market.id} />
        </HStack>
      </HStack>
      {/* 가격 변동 알림 (#146, ADR-0183 I-13): under the row, right-aligned under 관심 등록 (146-12
          '관심 버튼 가까이'), for a watcher of a market before its close — nothing for anybody else,
          so this row's HTML stays the same for every visitor (price-alert-switch.tsx). */}
      <MarketPriceAlert market={market} now={now} />
    </Stack>
  );
}

/** Keep recovery tied to stale content: a tick can clear the query's error without re-reading it. */
export function MarketRefreshAlert({
  market,
}: {
  market: {
    data: Pick<Market, 'judgingRecordStale' | 'publicReadRejected'> | undefined;
    isRefetchError: boolean;
    error: unknown;
    isFetching: boolean;
    refetch: () => unknown;
  };
}) {
  const data = market.data;
  if (
    data === undefined ||
    (!market.isRefetchError && !data.judgingRecordStale && !data.publicReadRejected)
  )
    return null;
  return (
    <Alert.Root status="warning" role="status" data-testid="market-detail-refresh-failed">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>
          {market.isRefetchError || data.publicReadRejected
            ? marketRefreshNotice(market.error, data)
            : copy.judgingRecordStale}
        </Alert.Description>
        {(data.judgingRecordStale || data.publicReadRejected) && (
          <Button
            size="sm"
            variant="outline"
            alignSelf="flex-start"
            loading={market.isFetching}
            disabled={market.isFetching}
            onClick={() => {
              void market.refetch();
            }}
            data-testid="market-detail-refresh-retry"
          >
            {copy.retry}
          </Button>
        )}
      </Alert.Content>
    </Alert.Root>
  );
}

/**
 * 요약 under the question: YES with its 24시간 badge on a market 거래 중, on the line under it its
 * NO complement (ADR-0061 decision 1, item 2; owner decision 2026-10-17), under that '시장가격 ·
 * 최근 체결 <시각>' (ADR-0139), then 거래량 and 참여자. With the row above and the question it is
 * the mobile first screen's '요약' (N02 §4). Every reading is the row's: the badge is
 * `lastPrice − lastPrice24hAgo` (`delta24h`), and a judged market keeps its price and time with
 * no badge, its result in the status notice (ADR-0135 C5).
 */
function MarketSummary({ market }: { market: Market }) {
  return (
    <Stack gap="3">
      <ProbabilityDisplay
        lastPrice={market.lastPrice}
        delta24hPp={delta24h(market)}
        lastFillAt={market.lastFillAt}
      />
      <SummaryFacts market={market} />

      <HStack gap="4" flexWrap="wrap" fontSize="sm" color="fg.muted">
        <Text whiteSpace="nowrap" data-testid="market-detail-volume">
          {copy.marketVolume} {formatCoin(parseCoinAmount(market.volumeCoin))}
        </Text>
        {/* Grouped by `formatCoin` everywhere else; a plain count is written out as it is, and
            deliberately not through `toLocaleString` — the server's ICU data and the
            browser's would then have to agree on this string. */}
        <Text data-testid="market-detail-traders">
          {copy.marketTraders} {String(market.traderCount)}
        </Text>
      </HStack>
    </Stack>
  );
}

/**
 * 상태별 안내 (PLAN 11.3), plus the one read-only fact a decided market carries: the 결과 —
 * YES·NO·무효 (`MARKET_RESULT_LABEL`), and no row while there is none (before a judgement, and on a
 * cancelled market). A settled market adds the line that says the payout has landed, a 잠정 결과 a
 * 판정 이의 holds why it waits (`statusNotice`). The 판정 record itself (note, evidence, instant,
 * the disputes' count and statuses) is #24's.
 *
 * A 잠정 결과 (#175, ADR-0104; #173 item 6: 기한과 접수 링크는 비로그인에게도 보인다) adds its 이의
 * 기한 row — the viewer's zone and the market's 판정 기준 시간대 (`DateTimeText`) — for as long as it
 * is PROVISIONAL: past the deadline it says when the period ended. While disputes are taken, the
 * link to the submission screen under it, which goes at the deadline without a reload
 * (`useDisputeOpen`, a one-shot timer from the server's `now`). Both are public data, in the
 * server's HTML and the same for every visitor; who may dispute is the submission screen's.
 *
 * A market that reads '판정 지연' with an operator's 판정 지연 기록 (#142, ADR-0106; ADR-0093 decision
 * 3 '#142 지연 사유', #173 items 11·13) adds its 지연 사유 — the one public sentence — and its 다음
 * 검토 시각 in the viewer's zone and the market's 판정 기준 시간대 (`DateTimeText`), never who
 * recorded it nor when (`shownJudgementDelay`). Once that time has passed with no new record —
 * the API's `nextReviewPassed`, or the time come on screen by a one-shot timer from the server's
 * `now` (`useInstantReached`, owner answer 2026-11-03 (2)) — the row is marked '갱신 대기' and says
 * that no result comes of the time passing; the reason stays. The detail reads the market again
 * then, as at the deadline, and a new record's `market:status` repeat (A-M4-36) brings it in.
 * Below md the two rows put the label above the value, as the rules' rows do.
 *
 * `role="status"` rather than `role="alert"`: a market closing while someone reads it is worth
 * announcing, but it is not an emergency that should interrupt them mid-sentence.
 *
 * The 결과 row is deliberately NOT gated on the status: it is the market's answer and PLAN 11.3
 * asks for it on a settled screen as much as on a resolved one.
 */
export function StatusNotice({ market, now }: { market: Market; now?: number }) {
  const queryClient = useQueryClient();
  // At the deadline a held market publishes nothing: its label turns 판정 지연 on a fresh read. A
  // waiting correction holds one too (#176, ADR-0105), which the public market cannot tell apart
  // (it has no 이의 검토 중), so every 잠정 결과 is read again then; an unheld one is soon confirmed.
  const readAgain = () => {
    void queryClient.invalidateQueries({ queryKey: marketKey(market.id) });
  };
  const open = useDisputeOpen(market, now, readAgain);
  const delay = shownJudgementDelay(market);
  // 갱신 대기 without a reload: nothing is published as the next review time passes (#173 item 11).
  const reviewCame = useInstantReached(nextReviewWaitAt(delay), now, readAgain);
  const notice = statusNotice(market);
  if (notice === undefined) return null;
  const deadline = market.status === 'provisional' ? market.disputeDeadline : null;
  const reviewPassed = delay !== null && (delay.nextReviewPassed || reviewCame);
  const resultRows = market.resolvedResult !== null || deadline !== null;
  // A confirmed 판정 오류 사건 (#144, 144-5): the 결과 줄 follows the corrected result and marks it,
  // the mark leading to the record's 판정 정정. The market row keeps the paid one.
  const correction = market.judgingRecord.correction;
  return (
    <Alert.Root status={notice.tone} role="status" data-testid="market-status-notice">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{notice.message}</Alert.Description>
        {notice.detail !== undefined && (
          <Alert.Description data-testid="market-status-notice-detail">
            {notice.detail}
          </Alert.Description>
        )}
        {resultRows && (
          <DataList.Root orientation="horizontal" size="sm">
            {market.resolvedResult !== null && (
              <DataList.Item>
                <DataList.ItemLabel>{copy.marketResolvedResult}</DataList.ItemLabel>
                <DataList.ItemValue>
                  <HStack gap="2" flexWrap="wrap">
                    <Text as="span" data-testid="market-detail-result">
                      {MARKET_RESULT_LABEL[correction?.result ?? market.resolvedResult]}
                    </Text>
                    {correction !== null && (
                      // The record is in the page once per width with no id (`data-anchor`), so
                      // the mark scrolls to the drawn copy itself rather than leaving it to the
                      // hash; the address stays a working link without script.
                      <ChakraLink
                        href={`#${JUDGING_RECORD_ANCHOR}`}
                        onClick={(event) => {
                          event.preventDefault();
                          scrollToJudgingRecord();
                        }}
                        data-testid="market-detail-result-corrected"
                      >
                        <Badge colorPalette="orange" variant="subtle">
                          {copy.marketResultCorrected}
                        </Badge>
                      </ChakraLink>
                    )}
                  </HStack>
                </DataList.ItemValue>
              </DataList.Item>
            )}
            {deadline !== null && (
              // Top-aligned with a block value, as the rules' times: the judgement zone's line goes
              // under the time (`RuleRow`).
              <DataList.Item alignItems="flex-start" data-testid="market-detail-dispute-deadline">
                <DataList.ItemLabel>{copy.marketDisputeDeadline}</DataList.ItemLabel>
                <DataList.ItemValue display="block">
                  <DateTimeText
                    iso={deadline}
                    judgementTimeZone={market.judgementTimeZone}
                    testId="market-detail-dispute-deadline"
                  />
                </DataList.ItemValue>
              </DataList.Item>
            )}
          </DataList.Root>
        )}
        {delay !== null && (
          // Label above value below md, as the rules' rows: beside a 120px label column a reason of
          // up to 500 characters and the two zones' times would get a strip of a phone's width. A
          // list of its own, so the result and deadline rows keep theirs; `mt` makes up the lists'
          // gap between the two. Each item restates its direction (`RuleRow`): the horizontal
          // recipe sets none, so the vertical one's column would last past md.
          <DataList.Root
            orientation={{ base: 'vertical', md: 'horizontal' }}
            size="sm"
            mt={resultRows ? '2' : undefined}
            data-testid="market-detail-delay-rows"
          >
            <DataList.Item flexDirection={{ base: 'column', md: 'row' }} alignItems="flex-start">
              <DataList.ItemLabel>{copy.marketJudgementDelayReason}</DataList.ItemLabel>
              <DataList.ItemValue
                display="block"
                whiteSpace="pre-wrap"
                wordBreak="break-word"
                data-testid="market-detail-delay-reason"
              >
                {delay.reason}
              </DataList.ItemValue>
            </DataList.Item>
            <DataList.Item
              flexDirection={{ base: 'column', md: 'row' }}
              alignItems="flex-start"
              data-testid="market-detail-next-review"
              data-passed={reviewPassed}
            >
              <DataList.ItemLabel>{copy.marketNextReviewAt}</DataList.ItemLabel>
              <DataList.ItemValue display="block">
                <DateTimeText
                  iso={delay.nextReviewAt}
                  judgementTimeZone={market.judgementTimeZone}
                  testId="market-detail-next-review"
                />
                {reviewPassed && (
                  <Text as="span" display="block" mt="1">
                    <Badge
                      colorPalette="orange"
                      variant="subtle"
                      data-testid="market-detail-next-review-passed"
                    >
                      {copy.marketNextReviewPassed}
                    </Badge>{' '}
                    <Text
                      as="span"
                      color="fg.muted"
                      data-testid="market-detail-next-review-passed-note"
                    >
                      {copy.marketNextReviewPassedNote}
                    </Text>
                  </Text>
                )}
              </DataList.ItemValue>
            </DataList.Item>
          </DataList.Root>
        )}
        {open && (
          <ChakraLink
            asChild
            colorPalette="brand"
            color="colorPalette.fg"
            fontWeight="medium"
            fontSize="sm"
          >
            <NextLink href={disputePath(market.slug) as Route} data-testid="market-dispute-link">
              {copy.marketDisputeSubmit}
            </NextLink>
          </ChakraLink>
        )}
      </Alert.Content>
    </Alert.Root>
  );
}
