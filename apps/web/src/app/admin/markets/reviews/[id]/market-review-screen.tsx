'use client';

import {
  Alert,
  Badge,
  Card,
  DataList,
  Grid,
  HStack,
  Heading,
  Link as ChakraLink,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import { BackgroundSection } from '@/components/market/live-background-section';
import { MarketCard } from '@/components/market/market-card';
import { CoreRules, MarketExplanations } from '@/components/market/core-rules';
import { MarketPayout } from '@/components/market/market-payout';
import { RulesSection } from '@/components/market/rules-section';
import { copy } from '@/copy';
import { useAdminMarket } from '@/hooks/use-admin-markets';
import { issueDetailPath } from '@/lib/admin-issues';
import { adminMarketPath } from '@/lib/admin-operations';
import { type AdminMarket, isApiError } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { inDraftReview } from '@/lib/draft-reviews';
import { MARKET_STATUS_LABEL, MARKET_STATUS_PALETTE, marketIdParam } from '@/lib/market-admin';
import { backgroundLinksShown } from '@/lib/market-detail';
import { PresetRecord } from '../../liquidity-preset';
import { trialCapText } from '@/lib/market-liquidity';
import { toReviewPreviewMarket } from '@/lib/market-preview';
import { contentVersionName } from '@/lib/market-review';
import { MarketOperationsSettings } from '../../[id]/market-operations-settings';
import { MarketReviewPanel } from '../../[id]/market-review-panel';
import { GeneratedDraftCard } from './generated-draft-card';
import { DraftReviewMarker } from './draft-review-marker';
import { MarketSemanticReview } from './market-semantic-review';
import { MarketValidationCard } from './market-validation-card';

/**
 * 질문 검토 화면 (#403, ADR-0225; N07 §9 '질문 검토 화면은 왼쪽에 사용자 노출 미리보기, 오른쪽에 근거·검증
 * 오류·설정·승인 버튼을 둔다'): one market of the 질문 검토 area, read as its admin detail is
 * (`useAdminMarket`, the same key and the same re-reads — a write here moves the detail too). The
 * 검수 대기 list's rows and the detail's 질문 검토 card open it, in any status: the 검수 기록 and
 * 되돌리기 live here now. A segment that cannot name a market, or a market the API does not know,
 * is 찾을 수 없습니다; a first read that fails says so, and a later one keeps the last row with a
 * notice, as the detail does.
 */
export function MarketReviewScreen({ id }: { id: string }) {
  const validId = marketIdParam(id) !== undefined;
  const market = useAdminMarket(id);
  if (!validId || (market.isError && isApiError(market.error, 'NOT_FOUND'))) {
    return (
      <Stack gap="4">
        <BackLink />
        <Alert.Root status="error" role="alert" data-testid="market-review-screen-not-found">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.adminMarketNotFound}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      </Stack>
    );
  }
  if (market.isPending) return <Skeleton height="48" />;
  if (market.isLoadingError) {
    return (
      <Stack gap="4">
        <BackLink />
        <Alert.Root status="error" role="alert" data-testid="market-review-screen-error">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.errUnknown}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      </Stack>
    );
  }
  return (
    <ReviewScreenBody
      market={market.data}
      readAt={market.dataUpdatedAt}
      refreshFailed={market.isRefetchError}
    />
  );
}

/**
 * The screen for a market in hand: its title, status and the way to its admin detail, then two
 * columns from `lg` on — one below the other on a narrower screen, the preview first (ADR-0225 I-2:
 * what the member will see is read before it is decided):
 * - 사용자 노출 미리보기 and the 내용 버전 it shows: the member screen's own `MarketCard`,
 *   YES/NO explanations, 핵심 규칙, 배경 and 전체 규칙, drawn from the stored row (ADR-0225 I-3).
 * - 근거 (the source used for generation, when available), 자동 검증, 운영 설정 with the 예정 개장
 *   시각, 카테고리 and 태그, and the 승인 칸 (`MarketReviewPanel`). Each panel is keyed by the market, as on
 * the detail, so a dialog never names the next market.
 */
export function ReviewScreenBody({
  market,
  readAt,
  refreshFailed,
}: {
  market: AdminMarket;
  /** When `market` was read (the query's `dataUpdatedAt`), for the 승인 칸's close check. */
  readAt: number;
  /** A re-read after the first failed: the screen keeps the last row and says so. */
  refreshFailed: boolean;
}) {
  return (
    <Stack gap="4" data-testid="market-review-screen" data-status={market.status}>
      <BackLink />
      {refreshFailed && (
        <Alert.Root
          status="warning"
          role="status"
          data-testid="market-review-screen-refresh-failed"
        >
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
      <Stack gap="1">
        <HStack gap="2" flexWrap="wrap" align="baseline">
          <Heading
            as="h3"
            size="lg"
            wordBreak="break-word"
            data-testid="market-review-screen-title"
          >
            {market.title}
          </Heading>
          <Badge
            colorPalette={MARKET_STATUS_PALETTE[market.status]}
            variant="subtle"
            data-testid="market-review-screen-status"
          >
            {MARKET_STATUS_LABEL[market.status]}
          </Badge>
          <ChakraLink asChild fontSize="sm" colorPalette="brand" color="colorPalette.fg">
            <NextLink
              href={adminMarketPath(market.id)}
              data-testid="market-review-screen-detail-link"
            >
              {copy.adminMarketReviewScreenDetail}
            </NextLink>
          </ChakraLink>
          {market.generatedDraft && (
            <ChakraLink asChild fontSize="sm" colorPalette="brand" color="colorPalette.fg">
              <NextLink
                href={issueDetailPath(market.generatedDraft.issueId)}
                data-testid="market-review-screen-issue-link"
              >
                {copy.adminIssueDetail}
              </NextLink>
            </ChakraLink>
          )}
          {market.seriesDraft && (
            <ChakraLink asChild fontSize="sm" colorPalette="brand" color="colorPalette.fg">
              <NextLink
                href={`/admin/series/${market.seriesDraft.seriesId}`}
                data-testid="market-review-screen-series-link"
              >
                {copy.adminDraftReviewFromSeries} · {market.seriesDraft.name}
              </NextLink>
            </ChakraLink>
          )}
        </HStack>
        <Text fontSize="sm" color="fg.muted" fontFamily="mono">
          {market.slug}
        </Text>
      </Stack>
      <Grid
        templateColumns={{ base: 'minmax(0, 1fr)', lg: 'repeat(2, minmax(0, 1fr))' }}
        gap="4"
        alignItems="start"
        data-testid="market-review-columns"
      >
        <PreviewColumn market={market} />
        <Stack gap="4" minW="0" data-testid="market-review-side">
          {inDraftReview(market) && <DraftReviewMarker marketId={market.id} />}
          {market.generatedDraft ? (
            <GeneratedDraftCard
              key={`draft-${market.id}`}
              market={market}
              readAt={readAt}
              refreshFailed={refreshFailed}
            />
          ) : (
            <EvidenceCard market={market} />
          )}
          <MarketValidationCard market={market} />
          {(market.status === 'draft' || market.status === 'review') && (
            <MarketSemanticReview key={market.id} market={market} refreshFailed={refreshFailed} />
          )}
          <MarketOperationsSettings key={`operations-${market.id}`} market={market}>
            <ReviewSettingRows market={market} />
          </MarketOperationsSettings>
          <MarketReviewPanel key={`review-${market.id}`} market={market} readAt={readAt} />
        </Stack>
      </Grid>
    </Stack>
  );
}

/** The way back to the 검수 대기 list, the screen's place in the 질문 검토 area (ADR-0216 결정 3). */
function BackLink() {
  return (
    <ChakraLink
      asChild
      fontSize="sm"
      colorPalette="brand"
      color="colorPalette.fg"
      alignSelf="flex-start"
    >
      <NextLink href="/admin/markets/reviews" data-testid="market-review-screen-back">
        ← {copy.adminMarketReviewScreenBack}
      </NextLink>
    </ChakraLink>
  );
}

/**
 * 사용자 노출 미리보기 (N07 §9): the member screen's components, never a copy of them — the card as
 * the home grid draws it but not a link (`interactive={false}`: a market not yet public has no
 * page), then explanations and rules as the member's detail draws them. The admin layout holds the screen at
 * KST, so no time shows a second 판정 기준 시간대 line, as in the edit form's preview.
 */
function PreviewColumn({ market }: { market: AdminMarket }) {
  return (
    <Stack as="section" gap="3" minW="0" data-testid="market-review-preview">
      <HStack gap="2" flexWrap="wrap" align="baseline">
        <Heading as="h3" size="md">
          {copy.adminMarketReviewPreview}
        </Heading>
        <Badge variant="outline" data-testid="market-review-preview-version">
          {contentVersionName(market.review.contentVersion.version)}
        </Badge>
      </HStack>
      <Text fontSize="sm" color="fg.muted">
        {copy.adminMarketReviewPreviewHint}
      </Text>
      <MarketCard
        market={toReviewPreviewMarket(market)}
        interactive={false}
        titleAs="h4"
        data-testid="market-review-preview-card"
      />
      <MarketExplanations market={market} testId="market-review-preview-explanation" />
      {/* `h4` as the card's title: under the preview's `h3`, so the panels on the right stay
          the screen's and are never filed under 규칙 by a heading outline (A-M4-31). */}
      <CoreRules market={market} testId="market-review-preview-core" headingAs="h4" />
      <BackgroundSection market={market} testId="market-review-preview-background" headingAs="h4" />
      {/* Its own id: a test reaching `market-rules` means the public detail's. */}
      <RulesSection market={market} data-testid="market-review-preview-rules" headingAs="h4" />
      <MarketPayout testId="market-review-preview-payout" headingAs="h4" />
    </Stack>
  );
}

/**
 * Non-generated markets have no generation evidence (ADR-0225 I-5).
 * The 근거 링크 the admin wrote are 배경's, in the preview.
 */
function EvidenceCard({ market }: { market: AdminMarket }) {
  const links = backgroundLinksShown(market.backgroundLinks);
  return (
    <Card.Root data-testid="market-review-evidence">
      <Card.Body gap="2">
        <Heading as="h3" size="md">
          {copy.adminMarketReviewEvidence}
        </Heading>
        <Text fontSize="sm" color="fg.muted" data-testid="market-review-evidence-empty">
          {copy.adminMarketReviewEvidenceEmpty}
        </Text>
        {links.length > 0 && (
          <Text fontSize="xs" color="fg.muted" data-testid="market-review-evidence-hint">
            {copy.adminMarketReviewEvidenceHint}
          </Text>
        )}
      </Card.Body>
    </Card.Root>
  );
}

/**
 * The 운영 설정 card's rows of this screen (ADR-0225 I-6): the 예정 개장 시각, the category and the
 * tags as stored — settings outside the 내용 버전 (ADR-0220) the reviewer checks before approving,
 * changed by the detail's edit form and 예정 개장 시각 변경. The preview's card already shows the
 * category and its rules the 예정 개장 시각; the rows repeat them beside the tags, read-only.
 */
function ReviewSettingRows({ market }: { market: AdminMarket }) {
  return (
    <>
      {market.liquidity.current && (
        <>
          <Row label={copy.liquidityPreset} testId="market-operations-preset-row">
            <PresetRecord
              labelled
              preset={market.liquidity.current.preset}
              reason={market.liquidity.current.reason}
              testId="market-operations-preset"
            />
          </Row>
          <Row label={copy.marketLiquidityTrialCap} testId="market-operations-trial-cap">
            {trialCapText(market.liquidity.current.trialCap)}
          </Row>
        </>
      )}
      <Row label={copy.adminMarketScheduledOpenAt} testId="market-operations-scheduled-open-at">
        {market.scheduledOpenAt === null ? '—' : formatKst(market.scheduledOpenAt)}
      </Row>
      <Row label={copy.adminMarketCategory} testId="market-operations-category">
        {market.category.nameKo}
      </Row>
      <Row label={copy.adminMarketTags} testId="market-operations-tags">
        {market.tags.length === 0 ? '—' : market.tags.join(', ')}
      </Row>
    </>
  );
}

function Row({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <DataList.Item data-testid={testId}>
      <DataList.ItemLabel>{label}</DataList.ItemLabel>
      <DataList.ItemValue>{children}</DataList.ItemValue>
    </DataList.Item>
  );
}
