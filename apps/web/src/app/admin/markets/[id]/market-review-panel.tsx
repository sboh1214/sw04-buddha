'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  HStack,
  Heading,
  Link as ChakraLink,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { adminMarketKey, useApplyMarket } from '@/hooks/use-admin-markets';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminMarket, api, isApiError, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { generatedDraftLocked } from '@/lib/generated-draft';
import {
  MARKET_EVENT_LABEL,
  MARKET_STATUS_LABEL,
  MARKET_STATUS_PALETTE,
  transitionErrorMessage,
} from '@/lib/market-admin';
import {
  contentVersionLine,
  isSeedScheduled,
  marketReviewScreenPath,
  reviewActorName,
  reviewLogRows,
  reviewParties,
  scheduledCloseLapsed,
  showsReviewParties,
  validationBlocksApproval,
} from '@/lib/market-review';
import {
  OPEN_HOLD_REASON_LABEL,
  OPEN_WARNING_LABEL,
  openHoldNote,
  openHoldRows,
  openHoldText,
} from '@/lib/market-open-hold';
import { type ReviewDialogKind, ReviewDialog } from './market-review-dialogs';

/**
 * 검수 제출 (DRAFT → REVIEW, #78, ADR-0099), the one way out of a draft since the interim 열기 went
 * (#21, ADR-0100): one press, which opens the review request any one admin decides — its submitter
 * too (ADR-0219) — on the 내용 버전 submitted; the content stays editable in review, each change a
 * new version the approval must name (#404, ADR-0226; M15-D10). Off while the open-items check
 * finds something missing — the notice under the buttons says what — and until the admin on screen
 * is known (ADR-0092). A refusal is a transition's toast (`transitionErrorMessage`:
 * OPEN_ITEMS_MISSING by its items, a close already passed, a status another admin moved), and the
 * detail is read again so the notice says what the server found. Nothing on any other status.
 */
export function SubmitReviewButton({ market }: { market: AdminMarket }) {
  const apply = useApplyMarket(market.id);
  const queryClient = useQueryClient();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const submit = useMutation({
    mutationFn: async (expectedAccountId: string) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/submit', {
          params: { path: { id: market.id } },
          body: { expectedAccountId },
        }),
      ).data,
    onSuccess: async (submitted) => {
      toaster.create({ type: 'success', title: copy.adminMarketReviewSubmitted });
      await apply(submitted);
    },
    onError: (error) => {
      // Another account's cookie submitted nothing: `copy.sessionChanged`, and the session is
      // asked again (ADR-0092).
      sessionChanged(error);
      toaster.create({ type: 'error', title: transitionErrorMessage(error) });
      // The screen's notice and status were the last read's: what the server refused for goes on
      // them now.
      if (isApiError(error, 'OPEN_ITEMS_MISSING') || isApiError(error, 'VALIDATION_ERROR')) {
        void queryClient.invalidateQueries({ queryKey: adminMarketKey(market.id) });
      }
    },
  });
  if (market.status !== 'draft') return null;
  return (
    <Button
      size="sm"
      loading={submit.isPending}
      disabled={
        operatorId === undefined ||
        generatedDraftLocked(market) ||
        market.missingOpenItems.length > 0
      }
      onClick={() => {
        if (operatorId !== undefined && !generatedDraftLocked(market)) submit.mutate(operatorId);
      }}
      data-testid="market-review-submit"
    >
      {copy.adminMarketReviewSubmit}
    </Button>
  );
}

/**
 * 질문 검토 on the admin detail (#403, ADR-0225): the 검수 칸 moved to the 질문 검토 화면, and this
 * card, in its old place and in every status, says what is there and opens it. A 개장 예정
 * market's notes stay on the detail too (`ReviewStatusNotices`; ADR-0100: the detail re-reads it at
 * its close so the close-lapsed warning judges a fresh row, and `readAt` is that read). 검수 제출 and
 * the open-items notice stay on the detail, beside the edit form they answer.
 */
export function MarketReviewScreenCard({
  market,
  readAt,
}: {
  market: AdminMarket;
  readAt: number;
}) {
  return (
    <Card.Root data-testid="market-review-screen-card" data-status={market.status}>
      <Card.Header>
        <Text fontWeight="semibold">{copy.adminMarketReviewScreenCard}</Text>
      </Card.Header>
      <Card.Body>
        <Stack gap="3">
          <ReviewStatusNotices market={market} readAt={readAt} />
          <OpenReadinessNotices market={market} />
          <Stack gap="2" align="flex-start">
            <Text fontSize="sm" color="fg.muted">
              {copy.adminMarketReviewScreenCardHint}
            </Text>
            <ChakraLink
              asChild
              fontSize="sm"
              fontWeight="medium"
              colorPalette="brand"
              color="colorPalette.fg"
            >
              <NextLink
                href={marketReviewScreenPath(market.id)}
                data-testid="market-review-screen-link"
              >
                {copy.adminMarketReviewScreenOpen}
              </NextLink>
            </ChakraLink>
          </Stack>
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}

/**
 * A 개장 예정 market's notes, on the 검수 칸 and on the detail's 질문 검토 card alike: that it opens
 * by itself at its scheduled open (#21, ADR-0100) — or, read still 개장 예정 once its close had
 * passed (`scheduledCloseLapsed` at `readAt`), the warning that it will not open and goes back to a
 * draft to fix its times; or, its scheduled open come and the market not open, its '공개 보류' and
 * the reasons (#406, ADR-0228; M15-D12, `OpenHoldNotice`) — and, for a seed's 개장 예정 market
 * (ADR-0210, `isSeedScheduled`), the seed note in place of all, with the way the seed's markets
 * open (ADR-0213). Nothing in any other status.
 */
function ReviewStatusNotices({ market, readAt }: { market: AdminMarket; readAt: number }) {
  if (market.status !== 'scheduled') return null;
  const seed = isSeedScheduled(market);
  const closeLapsed = scheduledCloseLapsed(market, readAt);
  if (seed) {
    return (
      <Alert.Root status="info" role="status" data-testid="market-review-seed-scheduled">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Description>{copy.adminMarketReviewSeedScheduledNote}</Alert.Description>
          {/* The way the seed's markets open (ADR-0213): prepared by one admin and approved by
              another, in bulk. */}
          <ChakraLink asChild fontSize="sm" fontWeight="medium">
            <NextLink
              href="/admin/markets/seed-opening"
              data-testid="market-review-seed-opening-link"
            >
              {copy.adminMarketReviewSeedScheduledLink}
            </NextLink>
          </ChakraLink>
        </Alert.Content>
      </Alert.Root>
    );
  }
  if (closeLapsed) {
    return (
      <Alert.Root status="warning" role="status" data-testid="market-review-close-passed">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Description>{copy.adminMarketReviewCloseLapsed}</Alert.Description>
        </Alert.Content>
      </Alert.Root>
    );
  }
  if (market.openReadiness.hold !== null) return <OpenHoldNotice market={market} />;
  return (
    <Alert.Root status="info" role="status" data-testid="market-review-scheduled">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{copy.adminMarketReviewScheduledNote}</Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

/**
 * '공개 보류' (#406, ADR-0228; N07 §4.4 '준비가 안 된 시장은 ‘공개 보류’ 상태로 두고 사유를 표시한다',
 * M15-D12): a 개장 예정 market whose scheduled open has come and which is not open — '공개 보류: …'
 * with each reason, what it means by what holds it (`openHoldNote`: a reason no scan mends sends
 * the market back to a draft; else the next scan opens it once the reasons pass, a shortfall
 * released by no reason; for 확인 대기, that the worker has not reached it, I-12), then when the
 * open last checked it, by which rules, and for a treasury reason the Coin it needed and found
 * (`openHoldRows`). A due market nothing holds, within the grace, has no hold (the server's
 * `openHoldOf`) and keeps the 개장 예정 note.
 */
function OpenHoldNotice({ market }: { market: AdminMarket }) {
  const { hold } = market.openReadiness;
  if (hold === null) return null;
  return (
    <Alert.Root status="warning" role="status" data-testid="market-open-hold">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title data-testid="market-open-hold-text">{openHoldText(hold)}</Alert.Title>
        <Alert.Description>
          <Stack gap="1">
            <Stack as="ul" gap="0" listStyleType="none" data-testid="market-open-hold-reasons">
              {hold.reasons.map((reason) => (
                <Text as="li" key={reason} fontSize="sm" data-reason={reason}>
                  {OPEN_HOLD_REASON_LABEL[reason]}
                </Text>
              ))}
            </Stack>
            <Text fontSize="sm" data-testid="market-open-hold-note">
              {openHoldNote(hold)}
            </Text>
            <Stack gap="0" fontSize="sm" color="fg.muted" data-testid="market-open-hold-rows">
              {openHoldRows(hold).map((row) => (
                <Text key={row.label}>
                  <Text as="span" fontWeight="medium">
                    {row.label}
                  </Text>{' '}
                  {row.value}
                </Text>
              ))}
            </Stack>
          </Stack>
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

/**
 * A market's '결과 선공개 의심' hold and '공개 준비 경고' before its open (#406; M15-D12·D14), on the
 * 검수 칸 and on the detail's 질문 검토 card alike: the active hold — who set it, when and why, and
 * that the market does not open while it stands — and the warning that its 담당 관리자 lost the
 * admin role (it holds nothing: the open goes on, ADR-0228 I-5). Nothing when neither is there.
 */
function OpenReadinessNotices({ market }: { market: AdminMarket }) {
  const { knownResultHold, warnings } = market.openReadiness;
  return (
    <>
      {knownResultHold !== null && (
        <Alert.Root status="warning" role="status" data-testid="market-known-result-hold">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{copy.adminKnownResultHoldActive}</Alert.Title>
            <Alert.Description>
              <Stack gap="0.5" fontSize="sm">
                <Text data-testid="market-known-result-hold-reason" whiteSpace="pre-wrap">
                  <Text as="span" fontWeight="medium">
                    {copy.reviewLogReason}
                  </Text>{' '}
                  {knownResultHold.reason}
                </Text>
                <Text>
                  <Text as="span" fontWeight="medium">
                    {copy.adminKnownResultHoldBy}
                  </Text>{' '}
                  {reviewActorName(knownResultHold.setBy)} · {copy.adminKnownResultHoldAt}{' '}
                  {formatKst(knownResultHold.setAt)}
                </Text>
                <Text>{copy.adminKnownResultHoldNote}</Text>
              </Stack>
            </Alert.Description>
          </Alert.Content>
        </Alert.Root>
      )}
      {warnings.length > 0 && (
        <Alert.Root status="warning" role="status" data-testid="market-open-warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{copy.adminOpenWarning}</Alert.Title>
            {warnings.map((warning) => (
              <Alert.Description key={warning} data-warning={warning}>
                {OPEN_WARNING_LABEL[warning]}
              </Alert.Description>
            ))}
          </Alert.Content>
        </Alert.Root>
      )}
    </>
  );
}

/**
 * 검수 (#78, ADR-0099; ADR-0093 decision 2 #172 items 4·5·6), in every status: what the review asks
 * of the admin on screen (`ReviewPanelBody`) and the dialog it opened, held for that admin
 * (`useHeldForOperator`, ADR-0092 answer 1) — once `['me']` turns from A to B in place, the dialog
 * closes with what A checked and typed. The 질문 검토 화면's 승인 칸 (#403, ADR-0225), last of its
 * right-hand column; the admin detail links there in its place.
 */
export function MarketReviewPanel({ market, readAt }: { market: AdminMarket; readAt: number }) {
  const operatorId = useOperatorId();
  const [dialog, setDialog] = useHeldForOperator<ReviewDialogKind>();
  return (
    <>
      <ReviewPanelBody market={market} readAt={readAt} operatorId={operatorId} onOpen={setDialog} />
      {dialog !== null && (
        <ReviewDialog kind={dialog} market={market} onClose={() => setDialog(null)} />
      )}
    </>
  );
}

/**
 * The panel as drawn for `operatorId` (undefined until `GET /me` answers):
 * - every status: the 내용 버전 an approval names (#399). The 자동 검증 of that version is the card
 *   above it on the 질문 검토 화면 (#402, #403; `MarketValidationCard`).
 * - 검수 중: who submitted it and when, that the content stays editable, each change a new 내용 버전
 *   (#404, M15-D10); 승인, 반려 and 초안으로
 *   되돌리기 for any admin — the creator, an editor and the submitter too (ADR-0219: the review is
 *   one admin's) — 승인 off while the 자동 검증 finds an error (M15-D9; a warning asks its 경고 무시
 *   사유 in the dialog); the markets with the same YES condition and event deadline (the 중복 aid,
 *   each to its admin detail).
 * - 개장 예정 (`ReviewStatusNotices`, the detail's 질문 검토 card shows the same): that it opens by
 *   itself at its scheduled open (#21, ADR-0100) and that a change of its content releases the
 *   approval (#404, M15-D10) — or, read still 개장
 *   예정 once its close had passed (`scheduledCloseLapsed` at `readAt`; the screen and the detail
 *   re-read it at the close, `scheduledMarketPollDelay`), the warning that it will not open and
 *   goes back to a draft to fix its times; 예정 개장 시각 변경 and 초안으로 되돌리기 for anyone. A
 *   seed's 개장 예정 market (ADR-0210, `isSeedScheduled`: its 검수 기록 is empty) gets the seed note
 *   in place of both — no liquidity and no scheduled open, so it never opens as it is, and the
 *   worker sends it back to a draft at its close — and 초안으로 되돌리기 alone: the server refuses
 *   its reschedule.
 * - 검수 중 and 개장 예정: 결과 선공개 의심 보류 for any admin while none stands (#406, ADR-0228;
 *   M15-D12), and — in any status before the open, a draft's too — 보류 해제 while one does; the
 *   active hold and the 공개 준비 경고 (`OpenReadinessNotices`), and a due 개장 예정 market's 공개 보류
 *   with its reasons (`ReviewStatusNotices`).
 * - 초안 and 검수 중: 만든·수정한·제출한 관리자 — the creator, every editor, the submitter, a record
 *   that refuses nothing — one row per account, '(나)' after the admin on screen.
 * - every status: the 검수 기록, newest first — who, when, which record, the status change and what
 *   it says (reason, 반려 사유, checklist, the times of a reschedule); 검수 기록이 없습니다 for a
 *   market never submitted.
 * No button is live until the admin on screen is known.
 */
export function ReviewPanelBody({
  market,
  readAt,
  operatorId,
  onOpen,
}: {
  market: AdminMarket;
  /** When `market` was read (the query's `dataUpdatedAt`): what `scheduledCloseLapsed` judges. */
  readAt: number;
  operatorId: string | undefined;
  onOpen: (kind: ReviewDialogKind) => void;
}) {
  const { review, status } = market;
  const waitingForReview = review.semanticReview?.status === 'pending';
  const revertable = status === 'review' || status === 'scheduled';
  const seed = isSeedScheduled(market);
  // #406 (M15-D12): set in review or 개장 예정 while none stands; released before the open.
  const held = market.openReadiness.knownResultHold !== null;
  const canSetHold = revertable && !seed && !held;
  const canReleaseHold =
    held && (status === 'draft' || status === 'review' || status === 'scheduled');
  return (
    <Card.Root data-testid="market-review" data-status={status}>
      <Card.Header>
        {/* An h3 as the other panels of the 질문 검토 화면 are (ADR-0225 결정 3): a heading
            outline reaches 승인·반려 as its own panel, not as part of 운영 설정 above it. */}
        <Heading as="h3" size="md">
          {copy.adminMarketReview}
        </Heading>
      </Card.Header>
      <Card.Body>
        <Stack gap="5">
          {/* The 내용 버전 an approval names, and what made it (#399). */}
          <Text fontSize="sm" data-testid="market-review-content-version">
            {contentVersionLine(review.contentVersion)}
          </Text>
          {status === 'review' && review.pending !== null && (
            <Alert.Root status="info" role="status" data-testid="market-review-pending">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>
                  {copy.adminMarketReviewPendingBy}{' '}
                  <Text as="span" fontWeight="medium" data-testid="market-review-pending-by">
                    {reviewActorName(review.pending.requestedBy)}
                  </Text>{' '}
                  · {copy.adminMarketReviewPendingAt}{' '}
                  <Text as="span" data-testid="market-review-pending-at">
                    {formatKst(review.pending.requestedAt)}
                  </Text>
                </Alert.Description>
                <Text fontSize="sm">{copy.adminMarketReviewPendingNote}</Text>
              </Alert.Content>
            </Alert.Root>
          )}
          <ReviewStatusNotices market={market} readAt={readAt} />
          <OpenReadinessNotices market={market} />
          {status === 'review' && waitingForReview && (
            <Text fontSize="sm" role="status" data-testid="market-review-wait-for-claude">
              {copy.adminSemanticWaitForApproval}
            </Text>
          )}
          {revertable && (
            <HStack gap="2" flexWrap="wrap" data-testid="market-review-actions">
              {status === 'review' && (
                <>
                  <Button
                    size="sm"
                    disabled={
                      operatorId === undefined ||
                      waitingForReview ||
                      validationBlocksApproval(review.validation, market)
                    }
                    onClick={() => onOpen('approve')}
                    data-testid="market-review-approve"
                  >
                    {copy.adminMarketReviewApprove}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={operatorId === undefined}
                    onClick={() => onOpen('reject')}
                    data-testid="market-review-reject"
                  >
                    {copy.adminMarketReviewReject}
                  </Button>
                </>
              )}
              {status === 'scheduled' && !seed && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={operatorId === undefined}
                  onClick={() => onOpen('reschedule')}
                  data-testid="market-review-reschedule"
                >
                  {copy.adminMarketReviewReschedule}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={operatorId === undefined}
                onClick={() => onOpen('revert')}
                data-testid="market-review-revert"
              >
                {copy.adminMarketReviewRevert}
              </Button>
              {canSetHold && (
                <Button
                  size="sm"
                  variant="outline"
                  colorPalette="orange"
                  disabled={operatorId === undefined}
                  onClick={() => onOpen('knownResultHold')}
                  data-testid="market-known-result-hold-set"
                >
                  {copy.adminKnownResultHoldSet}
                </Button>
              )}
            </HStack>
          )}
          {/* The release, wherever a hold stands before the open — a draft's too (a 되돌리기
              keeps it, ADR-0228 I-4). */}
          {canReleaseHold && (
            <HStack gap="2" flexWrap="wrap">
              <Button
                size="sm"
                variant="outline"
                colorPalette="orange"
                disabled={operatorId === undefined}
                onClick={() => onOpen('knownResultHoldRelease')}
                data-testid="market-known-result-hold-release"
              >
                {copy.adminKnownResultHoldRelease}
              </Button>
            </HStack>
          )}
          {status === 'review' && <SameConditionList market={market} />}
          {showsReviewParties(status) && (
            <ReviewPartiesList market={market} operatorId={operatorId} />
          )}
          <ReviewLog market={market} />
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}

/** A heading inside the panel. */
function PanelHeading({ children }: { children: string }) {
  return (
    <Text fontWeight="medium" fontSize="sm">
      {children}
    </Text>
  );
}

/**
 * 같은 조건의 진행 중인 시장 (#172 item 4, 중복): the other markets from 검수 중 until the result is
 * confirmed with exactly the same YES condition and event deadline (`review.sameCondition`), each
 * its title to its admin detail and its status badge. An aid: the reviewer still decides.
 */
function SameConditionList({ market }: { market: AdminMarket }) {
  const rows = market.review.sameCondition;
  return (
    <Stack gap="2" data-testid="market-review-same-condition">
      <PanelHeading>{copy.adminMarketReviewSameCondition}</PanelHeading>
      <Text fontSize="sm" color="fg.muted">
        {copy.adminMarketReviewSameConditionHint}
      </Text>
      {rows.length === 0 ? (
        <Text fontSize="sm" color="fg.muted" data-testid="market-review-same-condition-empty">
          {copy.adminMarketReviewSameConditionEmpty}
        </Text>
      ) : (
        <Stack gap="1">
          {rows.map((row) => (
            <HStack
              key={row.id}
              gap="2"
              flexWrap="wrap"
              data-testid={`market-review-same-condition-${row.id}`}
            >
              <ChakraLink asChild fontWeight="semibold" wordBreak="break-word">
                <NextLink href={`/admin/markets/${row.id}`}>{row.title}</NextLink>
              </ChakraLink>
              <Badge colorPalette={MARKET_STATUS_PALETTE[row.status]} variant="subtle">
                {MARKET_STATUS_LABEL[row.status]}
              </Badge>
            </HStack>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/**
 * 만든·수정한·제출한 관리자 (#78; a record since ADR-0219): one row per account, its places joined
 * (`reviewParties`).
 */
function ReviewPartiesList({
  market,
  operatorId,
}: {
  market: AdminMarket;
  operatorId: string | undefined;
}) {
  const rows = reviewParties(market.review, operatorId);
  return (
    <Stack gap="2" data-testid="market-review-parties">
      <PanelHeading>{copy.adminMarketReviewParties}</PanelHeading>
      <Text fontSize="sm" color="fg.muted">
        {copy.adminMarketReviewPartiesHint}
      </Text>
      <Stack as="ul" gap="1" listStyleType="none">
        {rows.map((row) => (
          <Text
            as="li"
            key={row.id}
            fontSize="sm"
            data-testid={`market-review-party-${row.id}`}
            data-viewer={row.viewer ? 'true' : undefined}
          >
            <Text as="span" fontWeight="medium">
              {row.name}
              {row.viewer ? ` ${copy.adminMarketReviewViewer}` : ''}
            </Text>{' '}
            <Text as="span" color="fg.muted">
              · {row.roles}
            </Text>
          </Text>
        ))}
      </Stack>
    </Stack>
  );
}

/**
 * 검수 기록 (`review.log`, newest first): each entry its record's name, who (by nickname), when in
 * KST, then its rows (`reviewLogRows`). `market-review-log-<n>` counts from the newest, and carries
 * the record's type in `data-type`.
 */
function ReviewLog({ market }: { market: AdminMarket }) {
  const log = market.review.log;
  return (
    <Stack gap="2" data-testid="market-review-log">
      <PanelHeading>{copy.adminMarketReviewLog}</PanelHeading>
      {log.length === 0 ? (
        <Text fontSize="sm" color="fg.muted" data-testid="market-review-log-empty">
          {copy.adminMarketReviewLogEmpty}
        </Text>
      ) : (
        <Stack gap="3">
          {log.map((entry, index) => (
            <Stack
              key={`${entry.at}-${entry.type}-${String(index)}`}
              gap="0.5"
              data-testid={`market-review-log-${String(index)}`}
              data-type={entry.type}
            >
              <HStack gap="2" flexWrap="wrap">
                <Badge variant="subtle" data-testid={`market-review-log-${String(index)}-type`}>
                  {MARKET_EVENT_LABEL[entry.type]}
                </Badge>
                <Text
                  fontSize="sm"
                  fontWeight="medium"
                  data-testid={`market-review-log-${String(index)}-actor`}
                >
                  {reviewActorName(entry.actor)}
                </Text>
                <Text fontSize="xs" color="fg.muted">
                  {formatKst(entry.at)}
                </Text>
              </HStack>
              <Stack
                gap="0"
                fontSize="sm"
                color="fg.muted"
                data-testid={`market-review-log-${String(index)}-rows`}
              >
                {reviewLogRows(entry, MARKET_STATUS_LABEL, formatKst).map((row) => (
                  <Text key={row.label} whiteSpace="pre-wrap" wordBreak="break-word">
                    <Text as="span" fontWeight="medium">
                      {row.label}
                    </Text>{' '}
                    {row.value}
                  </Text>
                ))}
              </Stack>
            </Stack>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
