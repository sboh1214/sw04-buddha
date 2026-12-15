import { createApiClient, type components } from '@buddha/api-client';
import { type ErrorCode, type ValidationIssue } from '@buddha/shared';

/**
 * Browser client for the API. OpenAPI paths carry the full `/api/v1/...` prefix, so the base
 * URL is the current origin (Next.js rewrites /api/* to the API; the session cookie rides
 * along). On the server the base URL would be NEXT_PUBLIC_API_URL.
 */
export const api = createApiClient({ baseUrl: '', credentials: 'include' });

/**
 * The wire DTOs, aliased here once. Nothing else in the app reaches into `components`: the
 * generated schema is rewritten wholesale by `pnpm api:openapi` on every contract change, so a
 * renamed or dropped schema has to break in this file rather than in every screen that named it.
 */
export type Me = components['schemas']['Me'];
export type LinkedAccount = components['schemas']['LinkedAccount'];
/**
 * 본인확인 (ADR-0070): the verified number, real name and time — `Me.verification`, and the answer
 * to the confirmation and to `PUT /me/real-name`.
 */
export type PhoneVerification = components['schemas']['PhoneVerification'];
/** `POST /me/phone-verification/code`: real name, number and the account on screen. */
export type RequestPhoneVerificationCodeBody =
  components['schemas']['RequestPhoneVerificationCodeBody'];
/** The answer to a sent code: seconds until it expires and until another may be requested. */
export type PhoneVerificationCodeSent = components['schemas']['PhoneVerificationCodeSent'];
/** `POST /me/phone-verification/confirm`: the six digits and the account on screen. */
export type ConfirmPhoneVerificationBody = components['schemas']['ConfirmPhoneVerificationBody'];
/** `PUT /me/real-name` (MY 설정): the new real name and the account on screen. */
export type UpdateRealNameBody = components['schemas']['UpdateRealNameBody'];
/** `PUT /me/time-zone` (ADR-0063): the zone, or null to follow the browser, and the account. */
export type UpdateTimeZoneBody = components['schemas']['UpdateTimeZoneBody'];
/** `POST /me/password`: the first password and the account on screen (A-PG-24). */
export type SetPasswordBody = components['schemas']['SetPasswordBody'];
/** `PATCH /me`: the nickname and the account the screen shows (#58). */
export type UpdateMeBody = components['schemas']['UpdateMeBody'];
/** `POST /me/consents` (#58): every consent item at its current version, and the account. */
export type RecordConsentsBody = components['schemas']['RecordConsentsBody'];
/** `POST /me/onboarding/nickname` (#58): the nickname the step sets or confirms, and the account. */
export type SetOnboardingNicknameBody = components['schemas']['SetOnboardingNicknameBody'];
/**
 * `POST /me/onboarding/interests` (#58): the interests step's categories picked (none: the skip,
 * also sent when the screen is left without an answer, ADR-0078), and the account.
 */
export type AnswerInterestsStepBody = components['schemas']['AnswerInterestsStepBody'];
/** `PUT /me/interest-categories` (MY 설정, #41): the categories kept (none: all dropped). */
export type SetInterestCategoriesBody = components['schemas']['SetInterestCategoriesBody'];
export type LedgerEntry = components['schemas']['LedgerEntry'];
export type Payment = components['schemas']['Payment'];
export type Balance = components['schemas']['Balance'];
export type AdminUser = components['schemas']['AdminUser'];
export type TradingAnomalyReport = components['schemas']['TradingAnomalyReport'];
export type TradingAnomalyCandidate = components['schemas']['TradingAnomalyCandidate'];
export type AdminTreasury = components['schemas']['AdminTreasury'];
export type TreasuryIssueRequest = components['schemas']['TreasuryIssueRequest'];
export type TreasuryIssueWrite = components['schemas']['TreasuryIssueWrite'];
export type TreasuryIssuance = components['schemas']['TreasuryIssuance'];
export type AdminMarketMaker = components['schemas']['AdminMarketMaker'];
export type MarketMakerControlRequest = components['schemas']['MarketMakerControlRequest'];
export type MarketMakerControlWrite = components['schemas']['MarketMakerControlWrite'];
export type MarketMakerControlExecution = components['schemas']['MarketMakerControlExecution'];
export type AdminMarketMakerMetrics = components['schemas']['AdminMarketMakerMetrics'];
export type AdminMarketMakerMetricsListItem =
  components['schemas']['AdminMarketMakerMetricsListItem'];
export type AdminMarketMakerMetricsOverview =
  components['schemas']['AdminMarketMakerMetricsOverview'];
export type ReconciliationResult = components['schemas']['ReconciliationResult'];
export type ReconciliationHoldDetail = components['schemas']['ReconciliationHoldDetail'];
export type ReconciliationRecoveryRequest = components['schemas']['ReconciliationRecoveryRequest'];
export type ReconciliationRun = components['schemas']['ReconciliationRun'];
export type ReconciliationCorrectionDetail =
  components['schemas']['ReconciliationCorrectionDetail'];
export type ReconciliationCorrectionRequest =
  components['schemas']['ReconciliationCorrectionRequest'];
export type ReconciliationCorrectionCandidate =
  components['schemas']['ReconciliationCorrectionCandidate'];
export type MemberReconciliationCorrection =
  components['schemas']['MemberReconciliationCorrection'];
export type ChargePackage = components['schemas']['ChargePackage'];
export type ChargeResult = components['schemas']['ChargeResult'];
export type Coupon = components['schemas']['Coupon'];
/** `POST /coupons/redeem`: the code and the account the wallet shows (A-M2-9). */
export type RedeemCouponBody = components['schemas']['RedeemCouponBody'];
export type Market = components['schemas']['Market'] & {
  /** Client-only: a newer status event is waiting for its public history REST snapshot. */
  judgingRecordStale?: boolean;
  /** Client-only: the public detail returned NOT_FOUND after this row was read. */
  publicReadRejected?: boolean;
};
/** A list row — `GET /markets` and `GET /admin/markets` — and what a market card draws. */
export type MarketSummary = components['schemas']['MarketSummary'];
export type HomeMarkets = components['schemas']['HomeMarkets'];
export type AdminMarket = components['schemas']['AdminMarket'];
/** One of a market's 관련 시장 on the admin detail (#65): the list row, who linked it and when. */
export type AdminRelatedMarket = components['schemas']['AdminRelatedMarket'];
/**
 * 관련 소식 (#82, ADR-0184): one item as a market's detail lists it (`GET /markets/:id/news` — the
 * four fields and its id), one as the admin detail lists it (who added it and when, its last
 * edit), and the admin's add and edit bodies.
 */
export type MarketNewsItem = components['schemas']['MarketNewsItem'];
export type AdminMarketNewsItem = components['schemas']['AdminMarketNewsItem'];
export type CreateMarketNewsBody = components['schemas']['CreateMarketNewsBody'];
export type UpdateMarketNewsBody = components['schemas']['UpdateMarketNewsBody'];
/**
 * 개설 검수 (#78, ADR-0099): `AdminMarket.review` — the pending request, the creator, the editors, the
 * markets with the same conditions and the 검수 기록 — one entry of that record, and a row of the
 * 검수 대기 queue (`GET /admin/market-reviews`).
 */
export type AdminMarketReview = components['schemas']['AdminMarketReview'];
export type AdminMarketContentVersion = components['schemas']['AdminMarketContentVersion'];
export type MarketReviewLogEntry = components['schemas']['MarketReviewLogEntry'];
export type AdminMarketReviewItem = components['schemas']['AdminMarketReviewItem'];
/**
 * 시드 시장 일괄 개장 (ADR-0213): the summary (`GET /admin/seed-opening` — the counts by state, what
 * the excluded ones miss, the creators and the batches), one batch, one seed market the tool takes
 * by state (ADR-0227: an unedited seed draft, or a seed 개장 예정 market of a seed before it), one
 * pending review of a batch, and each write's body and per-market result.
 */
export type AdminSeedOpening = components['schemas']['AdminSeedOpening'];
export type AdminSeedOpeningBatch = components['schemas']['AdminSeedOpeningBatch'];
export type AdminSeedOpeningCandidate = components['schemas']['AdminSeedOpeningCandidate'];
export type AdminSeedOpeningReview = components['schemas']['AdminSeedOpeningReview'];
export type PrepareSeedOpeningBody = components['schemas']['PrepareSeedOpeningBody'];
export type ApproveSeedOpeningBody = components['schemas']['ApproveSeedOpeningBody'];
export type SeedOpeningPrepareResult = components['schemas']['SeedOpeningPrepareResult'];
export type SeedOpeningApproveResult = components['schemas']['SeedOpeningApproveResult'];
export type SeedOpeningError = components['schemas']['SeedOpeningError'];
/**
 * 규칙 버전과 보충 (#80, ADR-0101): one rule version as the public detail lists it
 * (`Market.ruleVersions`: its full text, changed items, reason and time) and as the admin's
 * (`AdminMarket.ruleVersions`, with who asked for it and made it and the 정산 영향 검토), a version's
 * full text, `AdminMarket.supplement` — the waiting request and one entry of its log — a row of the
 * 규칙 보충 대기 queue (`GET /admin/market-supplements`) and a request's 보충 문구.
 */
export type MarketRuleVersion = components['schemas']['MarketRuleVersion'];
export type AdminRuleVersion = components['schemas']['AdminRuleVersion'];
export type MarketRuleContent = components['schemas']['MarketRuleContent'];
export type AdminMarketSupplement = components['schemas']['AdminMarketSupplement'];
export type MarketSupplementPending = components['schemas']['MarketSupplementPending'];
export type MarketSupplementLogEntry = components['schemas']['MarketSupplementLogEntry'];
export type AdminMarketSupplementItem = components['schemas']['AdminMarketSupplementItem'];
export type MarketSupplementChanges = components['schemas']['MarketSupplementChanges'];
/**
 * 거래 일시 중단·재개·조기 마감 (#114, ADR-0102): `AdminMarket.pause` — every pause, the next-path
 * request waiting on the market and one entry of their log — one pause, and a row of the 일시 중단
 * 결정 대기 queue (`GET /admin/market-pause-decisions`).
 */
export type AdminMarketPauseState = components['schemas']['AdminMarketPauseState'];
export type AdminMarketPause = components['schemas']['AdminMarketPause'];
export type MarketPauseDecisionPending = components['schemas']['MarketPauseDecisionPending'];
export type MarketPauseDecisionLogEntry = components['schemas']['MarketPauseDecisionLogEntry'];
export type AdminMarketPauseDecisionItem = components['schemas']['AdminMarketPauseDecisionItem'];
/**
 * 시장 취소 (#20, ADR-0117): `AdminMarket.cancel` — the cancel request waiting on a SCHEDULED market
 * and every request of the market — one request, one entry of the log, and a row of the 시장 취소
 * 대기 queue (`GET /admin/market-cancel-requests`).
 */
export type AdminMarketCancelState = components['schemas']['AdminMarketCancelState'];
export type MarketCancelRequest = components['schemas']['MarketCancelRequest'];
export type MarketCancelLogEntry = components['schemas']['MarketCancelLogEntry'];
export type AdminMarketCancelItem = components['schemas']['AdminMarketCancelItem'];
/**
 * 판정 등록과 별도 검토자 승인 (#152, ADR-0103): `AdminMarket.judgement` — the current judgement,
 * the versions a correction replaced (`history`, #176, ADR-0105), the registration waiting on the
 * market and every registration — one judgement, a registration waiting and one entry of the log,
 * what a correction's registration says (`correction`: the version it replaces, its reason and
 * the accepted disputes registered with it), a source as a judgement names it, the registration's
 * body and a row of the 판정 승인 대기 queue (`GET /admin/market-judgements`).
 */
export type AdminMarketJudgementState = components['schemas']['AdminMarketJudgementState'];
export type AdminMarketJudgement = components['schemas']['AdminMarketJudgement'];
export type MarketJudgementPending = components['schemas']['MarketJudgementPending'];
export type MarketJudgementLogEntry = components['schemas']['MarketJudgementLogEntry'];
export type MarketJudgementCorrection = components['schemas']['MarketJudgementCorrection'];
export type JudgementSource = components['schemas']['JudgementSource'];
export type RegisterJudgementBody = components['schemas']['RegisterJudgementBody'];
export type AdminMarketJudgementQueueItem = components['schemas']['AdminMarketJudgementQueueItem'];
/**
 * 판정 오류 사건 (#144, ADR-0165): the admin detail's state (`AdminMarket.judgementIncident` — the
 * waiting incident, the confirmed one and the log) and a row of the 판정 오류 사건 검토 대기 queue
 * (`GET /admin/market-judgement-incidents`); the public 판정 정정 (`Market.judgingRecord.correction`).
 */
export type AdminMarketJudgementIncident = components['schemas']['AdminMarketJudgementIncident'];
export type MarketJudgementIncidentPending =
  components['schemas']['MarketJudgementIncidentPending'];
export type MarketJudgementIncidentConfirmed =
  components['schemas']['MarketJudgementIncidentConfirmed'];
export type MarketJudgementIncidentLogEntry =
  components['schemas']['MarketJudgementIncidentLogEntry'];
export type AdminMarketJudgementIncidentQueueItem =
  components['schemas']['AdminMarketJudgementIncidentQueueItem'];
export type PublicMarketJudgementCorrection =
  components['schemas']['PublicMarketJudgementCorrection'];
/**
 * 판정 오류 보상 (#144 part 2, ADR-0166): the admin detail's state
 * (`AdminMarket.judgementIncident.compensation` — the preview, the waiting request, the payout and
 * the log) and a row of its recipients list (`GET /admin/markets/:id/judgement-compensations/
 * recipients`, admins only); the public figures are `PublicMarketJudgementCorrection.compensation`.
 */
export type AdminMarketJudgementCompensation =
  components['schemas']['AdminMarketJudgementCompensation'];
export type MarketJudgementCompensationPending =
  components['schemas']['MarketJudgementCompensationPending'];
export type MarketJudgementCompensationPaid =
  components['schemas']['MarketJudgementCompensationPaid'];
export type MarketJudgementCompensationLogEntry =
  components['schemas']['MarketJudgementCompensationLogEntry'];
export type AdminJudgementCompensationRecipient =
  components['schemas']['AdminJudgementCompensationRecipient'];
/**
 * 운영 대기열 (#145, ADR-0163): a row of 마감 예정 (`GET /admin/operations/closing`), of 판정 대기·지연
 * (`…/judgements`, with its current-episode delay record) and of 정산 실패 (`…/failures`: a failed
 * payout, a 처리 멈춤 or a failed bot recall, told apart by `kind`), and the 정산 다시 시도 body and
 * answer (`POST /admin/markets/:id/settlement-retries`: `settled` or `failed`, 145-7).
 */
export type AdminClosingMarket = components['schemas']['AdminClosingMarket'];
export type AdminAwaitingJudgementMarket = components['schemas']['AdminAwaitingJudgementMarket'];
export type AdminOperationsJudgementDelay = components['schemas']['AdminOperationsJudgementDelay'];
export type AdminOperationsFailure = components['schemas']['AdminOperationsFailure'];
export type AdminOperationsSettlement = components['schemas']['AdminOperationsSettlement'];
export type AdminSettlementRetryBody = components['schemas']['AdminSettlementRetryBody'];
export type AdminSettlementRetryResult = components['schemas']['AdminSettlementRetryResult'];
/**
 * 시장별 작업 이력 (#145 part 2, ADR-0164): one entry of `GET /admin/markets/:id/work-history` — an
 * admin action, a system event or the settlement step's failure record, with its kind, actor (null
 * for 시스템), reason and its basis, details, snapshot changes, a link's other market, the step's
 * record and a retry's outcome — and one record of `GET /admin/categories/changes` (145-10).
 */
export type AdminMarketWorkEntry = components['schemas']['AdminMarketWorkEntry'];
export type AdminMarketWorkChange = components['schemas']['AdminMarketWorkChange'];
export type AdminCategoryChange = components['schemas']['AdminCategoryChange'];
export type AdminCategoryRef = components['schemas']['AdminCategoryRef'];
/**
 * 판정 지연 기록 (#142, ADR-0106): the current record as every detail reads it while the market reads
 * '판정 지연' (`Market.judgementDelay`: the reason, the next review time and whether it has passed —
 * nobody's name, no record time), one record as the admin's history lists it
 * (`AdminMarket.judgementDelays`, newest first, with who recorded it, when and on what) and the
 * record's body.
 */
export type MarketJudgementDelay = components['schemas']['MarketJudgementDelay'];
export type AdminJudgementDelay = components['schemas']['AdminJudgementDelay'];
export type RecordJudgementDelayBody = components['schemas']['RecordJudgementDelayBody'];
/** One row of `AdminMarket.settlementSteps` (ADR-0046): a judged market's settlement step. */
export type AdminSettlementStep = components['schemas']['AdminSettlementStep'];
export type MarketEvent = components['schemas']['MarketEvent'];
export type Category = components['schemas']['Category'];
/**
 * 카테고리 관리 (#17, ADR-0093) for admins: a row of `GET /admin/categories` (hidden ones too, with
 * how many markets are filed under it, its 자동 생성 허용 and 범위 설명 — #407), and the bodies of
 * 카테고리 추가, 이름 바꾸기 and 범위 설명.
 */
export type AdminCategory = components['schemas']['AdminCategory'];
export type CreateCategoryBody = components['schemas']['CreateCategoryBody'];
// 허용 출처와 관심 키워드 (#434, ADR-0233).
export type AdminAllowedSource = components['schemas']['AdminAllowedSource'];
export type CreateAllowedSourceBody = components['schemas']['CreateAllowedSourceBody'];
export type UpdateAllowedSourceBody = components['schemas']['UpdateAllowedSourceBody'];
export type AdminInterestKeyword = components['schemas']['AdminInterestKeyword'];
// 운영 캘린더 (#435).
export type AdminCalendarEvent = components['schemas']['AdminCalendarEvent'];
export type SaveCalendarEventBody = components['schemas']['SaveCalendarEventBody'];
export type RenameCategoryBody = components['schemas']['RenameCategoryBody'];
export type SetCategoryScopeDescriptionBody =
  components['schemas']['SetCategoryScopeDescriptionBody'];
export type Fill = components['schemas']['Fill'];
export type PriceTick = components['schemas']['PriceTick'];
/** The tick route's envelope: the window and bucket the server chose, plus `points`. */
export type PriceSeries = components['schemas']['PriceSeries'];
export type Position = components['schemas']['Position'];
export type Order = components['schemas']['Order'];
/** One of the caller's own fills (`GET /me/fills`), its own side only (#119; #123's views). */
export type MyFill = components['schemas']['MyFill'];
/**
 * One of the caller's own settlement records (`GET /me/settlements`, #124, ADR-0143): what a
 * holding was when its market settled and what it was paid — a zero payout's included.
 */
export type MySettlement = components['schemas']['MySettlement'];
/**
 * 주문 패널 (#66, ADR-0140): a quote (`POST /markets/:id/quote`, public) and its body, an order's
 * body and answer (`POST /markets/:id/orders`), and the caller's 매도 가능액 on one market
 * (`GET /me/markets/:id/sellable`, owner only).
 */
export type OrderQuote = components['schemas']['OrderQuote'];
export type QuoteOrderBody = components['schemas']['QuoteOrderBody'];
export type PlaceOrderBody = components['schemas']['PlaceOrderBody'];
export type PlaceOrderResult = components['schemas']['PlaceOrderResult'];
export type Sellable = components['schemas']['Sellable'];
export type SellableContract = components['schemas']['SellableContract'];
/**
 * 공개 호가 (#179, ADR-0114): `GET /markets/:id/book` — per contract, every level's price and
 * summed quantity on each side, the best prices, and why the market takes no order if it does
 * not. What the detail's 호가창 draws (#122, ADR-0138).
 */
export type OrderBook = components['schemas']['OrderBook'];
export type OrderBookContract = components['schemas']['OrderBookContract'];
export type OrderBookLevel = components['schemas']['OrderBookLevel'];
/**
 * Whether the caller watches one market (#89), its 가격 변동 알림 and the rule in force (#146,
 * ADR-0183): `GET` and `PUT /me/watchlist/{marketId}` and `PUT …/price-alert`.
 */
export type WatchState = components['schemas']['WatchState'];
/** `PUT /me/watchlist/{marketId}`: watch or unwatch, and the account on screen (ADR-0064). */
export type UpdateWatchBody = components['schemas']['UpdateWatchBody'];
/** `PUT /me/watchlist/{marketId}/price-alert` (#146): the switch, and the account on screen. */
export type UpdatePriceAlertBody = components['schemas']['UpdatePriceAlertBody'];
/** The 가격 변동 알림 rule in force (146-9): both release settings '승인됨', else null where carried. */
export type PriceAlertRule = components['schemas']['PriceAlertRule'];
/** One row of `GET /me/watchlist` (#146): the market card's row and the watch's switch. */
export type WatchlistItem = components['schemas']['WatchlistItem'];
/** The meta of a `GET /me/watchlist` page (#146): the cursor and the rule in force. */
export type WatchlistPageMeta = components['schemas']['WatchlistPageMeta'];
/** One term of the recent searches (#15, ADR-0066): `GET /me/search-history` and its writes. */
export type RecentSearch = components['schemas']['RecentSearch'];
/** `POST /me/search-history`: the submitted term and the account on screen (ADR-0066). */
export type RecordSearchBody = components['schemas']['RecordSearchBody'];
/** `POST /me/market-visits` (#151, ADR-0170): the market a member opened, in the body. */
export type RecordMarketVisitBody = components['schemas']['RecordMarketVisitBody'];
/**
 * 근거 글 (#46, ADR-0073): a community card (`GET /posts`), a post page in one of its three states
 * (`GET /posts/:postId`), the published one alone, its author and its market as every public answer
 * names them, and the answer of a deletion.
 */
export type PostSummary = components['schemas']['PostSummary'];
export type Post = components['schemas']['Post'];
export type PublishedPost = components['schemas']['PublishedPost'];
export type PostAuthor = components['schemas']['PostAuthor'];
export type PostMarket = components['schemas']['PostMarket'];
export type PostDeletion = components['schemas']['PostDeletion'];
/** `POST /posts` and `PUT /posts/:postId`: the title, the editor's JSON and the account on screen. */
export type CreatePostBody = components['schemas']['CreatePostBody'];
export type UpdatePostBody = components['schemas']['UpdatePostBody'];
/**
 * 댓글·대댓글 (#48, ADR-0074): one 댓글 of `GET /posts/:postId/comments` with its first
 * COMMENT_REPLIES_PAGE_SIZE (50) 대댓글 and the cursor of the rest (`repliesNextCursor`, read by
 * `GET /comments/:commentId/replies`), a comment in one of its three states (the published one,
 * or the placeholder of a deleted 댓글 with 대댓글 under it or of a hidden comment), the published
 * one alone (what the writes answer), the answer of a deletion, and the bodies of a new comment
 * and of an edit.
 */
export type CommentThread = components['schemas']['CommentThread'];
export type PostComment = components['schemas']['PostComment'];
export type PublishedComment = components['schemas']['PublishedComment'];
export type CommentDeletion = components['schemas']['CommentDeletion'];
export type CreateCommentBody = components['schemas']['CreateCommentBody'];
export type UpdateCommentBody = components['schemas']['UpdateCommentBody'];
/**
 * 좋아요 (#49, ADR-0076): the answer of a like or an unlike (the caller's state and the target's
 * count), its body, and what the caller liked on one post page (`GET /me/likes/posts/:postId`,
 * owner-only — whether somebody liked something is theirs alone).
 */
export type LikeState = components['schemas']['LikeState'];
export type UpdateLikeBody = components['schemas']['UpdateLikeBody'];
export type MyPostLikes = components['schemas']['MyPostLikes'];
/**
 * 공개 프로필 (#41, ADR-0078): what `GET /profiles/:publicId` answers of a member — the public face
 * (`ProfileMember`, the `member` face of PostAuthor), the 소개, the interest categories with their
 * parents, the month joined and the three counts — and the body of `PUT /me/bio`.
 */
export type PublicProfile = components['schemas']['PublicProfile'];
export type ProfileMember = components['schemas']['ProfileMember'];
export type ProfileInterestCategory = components['schemas']['ProfileInterestCategory'];
export type UpdateBioBody = components['schemas']['UpdateBioBody'];
/** `POST /me/profile-image/delete` (#141, ADR-0079): the account the screen shows. */
export type DeleteProfileImageBody = components['schemas']['DeleteProfileImageBody'];
/**
 * 작성자별 글·댓글 (#51, ADR-0080): a profile's 댓글 tab item (`GET /profiles/:publicId/comments` —
 * the comment, its post as the public sees it and its market; the 글 tab's items are
 * `PostSummary`), and MY '내 글''s items (`GET /me/posts`, `/me/comments`), which add `hidden` —
 * the mark and the reason of an operator's hiding, the member's alone (#45-5): a report reason
 * (`ReportReason`, #45-10) and the operator's note, if any (owner decision 2026-10-22).
 */
export type AuthoredComment = components['schemas']['AuthoredComment'];
export type CommentedPost = components['schemas']['CommentedPost'];
export type HiddenNotice = components['schemas']['HiddenNotice'];
export type HiddenReason = components['schemas']['HiddenReason'];
export type ReportReason = components['schemas']['ReportReason'];
/**
 * The reason an action carries (#139): a report reason, or one of the two only an account
 * restriction takes (이상 거래, 다계정).
 */
export type ModerationReason = components['schemas']['ModerationReason'];
export type MyPost = components['schemas']['MyPost'];
export type MyComment = components['schemas']['MyComment'];
/**
 * 신고와 운영 처리 (#50, ADR-0081). The member's side: a report's body (one reason, the description
 * '기타' needs, the account on screen), one of their own reports as `GET /me/reports` and a report's
 * answer give it (what it was about as the public sees it now, and 접수·조치함·기각), and one action
 * an operator took on them (`GET /me/moderation/actions` — type, reason, subject, times; never the
 * operator nor a reporter).
 */
export type CreateReportBody = components['schemas']['CreateReportBody'];
export type MyReport = components['schemas']['MyReport'];
export type ReportTarget = components['schemas']['ReportTarget'];
export type ReportStatus = components['schemas']['ReportStatus'];
export type MyModerationAction = components['schemas']['MyModerationAction'];
export type MyActionSubject = components['schemas']['MyActionSubject'];
export type ModerationActionType = components['schemas']['ModerationActionType'];
/**
 * The operators' side (every admin reads them, ADR-0056 1-2): a queue entry (the reports on one
 * target together), one report with its reporter, one action with everything recorded, the three
 * moderation pages (a post, a comment, a member), and the bodies of an action, a warning, a
 * cancellation and a dismissal.
 */
export type AdminReportGroup = components['schemas']['AdminReportGroup'];
export type AdminReport = components['schemas']['AdminReport'];
export type AdminModerationAction = components['schemas']['AdminModerationAction'];
export type AdminPostModeration = components['schemas']['AdminPostModeration'];
/** A comment under a post on its operators' page: the way to the comment's own page. */
export type AdminPostComment = components['schemas']['AdminPostComment'];
export type AdminCommentModeration = components['schemas']['AdminCommentModeration'];
export type AdminUserModeration = components['schemas']['AdminUserModeration'];
export type AdminPostRevision = components['schemas']['AdminPostRevision'];
export type AdminCommentRevision = components['schemas']['AdminCommentRevision'];
export type ModerationTarget = components['schemas']['ModerationTarget'];
export type ModerationUser = components['schemas']['ModerationUser'];
export type ModerationItemState = components['schemas']['ModerationItemState'];
export type RemovedProfileItem = components['schemas']['RemovedProfileItem'];
export type ModerationActionBody = components['schemas']['ModerationActionBody'];
export type WarningBody = components['schemas']['WarningBody'];
export type WarningSubject = components['schemas']['WarningSubject'];
export type CancelModerationBody = components['schemas']['CancelModerationBody'];
/**
 * 작성 제한 (#185, ADR-0082): the body that gives one (a reason, the term in days or null for
 * 무기한, and what it is about, a warning's subject), the bodies of a shortening (감경, the new end)
 * and of an early lift, and one change of a restriction's end as operators read it with the action.
 */
export type WritingRestrictionBody = components['schemas']['WritingRestrictionBody'];
export type ShortenRestrictionBody = components['schemas']['ShortenRestrictionBody'];
export type LiftRestrictionBody = components['schemas']['LiftRestrictionBody'];
export type RestrictionEndChange = components['schemas']['RestrictionEndChange'];
/**
 * 계정 제한 (#139, ADR-0085): the body of a request to restrict a member's account (one of the
 * owner's eight reasons, the explanation the member reads — required — the term, what it is
 * about, and the operators' memo — optional), one request as operators read it (what it asks, who
 * asked, its decision or its retraction, and what would refuse its approval now — `moot`), the
 * answer of a decision (the request and the restriction as it stands), the body of a decision (the
 * deciding admin's reason) and of a retraction (the screen's admin alone), and another admin's
 * approval as a restriction, its cancellation and each change of its end carry it.
 */
export type AccountRestrictionBody = components['schemas']['AccountRestrictionBody'];
export type AccountRestrictionRequest = components['schemas']['AccountRestrictionRequest'];
export type AccountRestrictionDecision = components['schemas']['AccountRestrictionDecision'];
export type ApprovalDecisionBody = components['schemas']['ApprovalDecisionBody'];
export type ApprovalRetractionBody = components['schemas']['ApprovalRetractionBody'];
export type ModerationApproval = components['schemas']['ModerationApproval'];
export type DismissReportsBody = components['schemas']['DismissReportsBody'];
export type DismissedReports = components['schemas']['DismissedReports'];
/**
 * 탈퇴 (#140, ADR-0086): what a closure would do now (`GET /me/closure` — the Coin it forfeits and
 * what refuses it), the closure's body (the typed '탈퇴' and the account on screen) and its answer
 * (when, and the Coin forfeited).
 */
export type AccountClosureCheck = components['schemas']['AccountClosureCheck'];
export type AccountClosureBody = components['schemas']['AccountClosureBody'];
export type AccountClosureResult = components['schemas']['AccountClosureResult'];
/**
 * 재지급 (#74, ADR-0155): whether a re-grant would be given now (`GET /me/regrant` — open, eligible,
 * every refusal and the numbers the wallet's card shows; REGRANT_NOT_ALLOWED's details too), one
 * re-grant, `POST /me/regrant`'s answer (the re-grant, and whether its request id had been granted
 * before), and one record of `GET /admin/regrants`.
 */
export type RegrantStatus = components['schemas']['RegrantStatus'];
export type RegrantRefusal = components['schemas']['RegrantRefusal'];
export type Regrant = components['schemas']['Regrant'];
export type ApplyRegrantResult = components['schemas']['ApplyRegrantResult'];
export type AdminRegrant = components['schemas']['AdminRegrant'];
/**
 * 알림함 (#53, ADR-0157): one notification of the member's inbox as `GET /me/notifications` answers
 * it — `InboxNotification`, so the name does not shadow the DOM's global `Notification` — its
 * category, its flat params and its typed target, the unread count (`GET
 * /me/notifications/unread-count` and `POST /me/notifications/read-all`; the cap, 100, means "100
 * or more") and a read's answer (the notification as it now stands and the count after it).
 */
export type InboxNotification = components['schemas']['Notification'];
export type NotificationCategory = components['schemas']['NotificationCategory'];
export type NotificationParams = components['schemas']['NotificationParams'];
export type NotificationTarget = components['schemas']['NotificationTarget'];
export type NotificationUnreadCount = components['schemas']['NotificationUnreadCount'];
export type NotificationReadResult = components['schemas']['NotificationReadResult'];
/**
 * 알림 수신 설정 (#56, ADR-0162; 52-21): `GET /me/notifications/settings` and the answer of
 * `PUT /me/notifications/settings/:category` — one entry per category that has a type (56-2), in
 * the shared order, each on or off.
 */
export type NotificationSettings = components['schemas']['NotificationSettings'];
export type NotificationSetting = components['schemas']['NotificationSetting'];
/** `POST /media/images`'s answer: the stored image's id, which the editor's image node carries. */
export type UploadedImage = components['schemas']['UploadedImage'];
/**
 * 운영 공지 (#138): a pinned notice as the community list's fixed area shows it (`GET /notices`),
 * a pinned notice's page (`GET /notices/:noticeId`) — neither names a person — and the admin
 * screen's row and notice (whether and since when it is pinned), with the bodies of a new notice
 * and an edit (which names the version it was opened from), and an edit's answer: the notice and
 * whether that save changed it. The admin's notice screen also reads the notice's operation
 * records and its earlier versions, which name the operator (owner decision 2026-10-21).
 */
export type NoticeSummary = components['schemas']['NoticeSummary'];
export type Notice = components['schemas']['Notice'];
export type AdminNoticeSummary = components['schemas']['AdminNoticeSummary'];
export type AdminNotice = components['schemas']['AdminNotice'];
export type CreateNoticeBody = components['schemas']['CreateNoticeBody'];
export type UpdateNoticeBody = components['schemas']['UpdateNoticeBody'];
export type AdminNoticeUpdateResult = components['schemas']['AdminNoticeUpdateResult'];
export type AdminNoticeAction = components['schemas']['AdminNoticeAction'];
export type AdminNoticeRevisionSummary = components['schemas']['AdminNoticeRevisionSummary'];
export type AdminNoticeRevision = components['schemas']['AdminNoticeRevision'];
export type AdminPayment = components['schemas']['AdminPayment'];
/** `POST /admin/payments/{id}/refund`: why the admin refunds (required, audited). */
export type RefundPaymentBody = components['schemas']['RefundPaymentBody'];
export type AuditFailure = components['schemas']['AuditFailure'];
export type CreateMarketBody = components['schemas']['CreateMarketBody'];
export type UpdateMarketBody = components['schemas']['UpdateMarketBody'];
/**
 * A market write's fields without the admin it names (ADR-0092): what the forms build — the
 * 미리보기 draws one, and an edit sends only those that changed — before the press adds the admin
 * on screen.
 */
export type CreateMarketFields = Omit<CreateMarketBody, 'expectedAccountId'>;
export type UpdateMarketFields = Omit<UpdateMarketBody, 'expectedAccountId'>;
/** A release setting (#170): what the item is, its status and value, and who changed it last. */
export type ReleaseSetting = components['schemas']['ReleaseSetting'];
/** One `GET /admin/release-settings/changes` entry: before and after, reason, admin and time. */
export type ReleaseSettingChange = components['schemas']['ReleaseSettingChange'];
/** `PATCH /admin/release-settings/{key}`: the new status and value, and why (required, audited). */
export type ReleaseSettingChangeBody = components['schemas']['ReleaseSettingChangeBody'];
/** A status and value, before or after a change: `value` is null exactly while `undecided`. */
export type ReleaseSettingState = components['schemas']['ReleaseSettingState'];
// 출시 설정 변경의 묶음별 승인 (#331, ADR-0175): the PATCH's answer, a two-admin change request and
// a decision's answer.
export type ReleaseSettingChangeResult = components['schemas']['ReleaseSettingChangeResult'];
export type ReleaseSettingChangeRequest = components['schemas']['ReleaseSettingChangeRequest'];
export type ReleaseSettingChangeRequestWrite =
  components['schemas']['ReleaseSettingChangeRequestWrite'];
/** An account that holds the admin role now, with its latest grant (#171). */
export type AdminAccount = components['schemas']['AdminAccount'];
// 가입 허용 목록 (#330, ADR-0174): `/admin/signup-allowlist`.
export type SignupAllowlist = components['schemas']['SignupAllowlist'];
export type SignupAllowlistClearRequest = components['schemas']['SignupAllowlistClearRequest'];
export type SignupAllowlistSummary = components['schemas']['SignupAllowlistSummary'];
/** One admin grant or revoke as recorded: account, admin, reason and time (#171). */
export type AdminRoleChange = components['schemas']['AdminRoleChange'];
export type AdminMarketConflictWrite = components['schemas']['AdminMarketConflictWrite'];
/**
 * `POST /admin/admins`: the account to make an admin and why (required, recorded), and the admin
 * on screen (`expectedAccountId`).
 */
export type AdminGrantBody = components['schemas']['AdminGrantBody'];
/**
 * `GET /admin/sms/status` (#183, ADR-0070): the counts of the 본인확인 texts — the last 24 hours
 * against the service's daily limit, and seven Korean days, newest first.
 */
export type AdminSmsStatus = components['schemas']['AdminSmsStatus'];
/**
 * `GET /admin/alerts` (#397, ADR-0218): one admin alert — type, event key, urgency, its flat
 * parameters — with each admin's delivery: channel, result, the reason it was not sent and the
 * attempts. No number, no address.
 */
export type AdminAlert = components['schemas']['AdminAlert'];
export type AdminAlertDelivery = components['schemas']['AdminAlertDelivery'];
/**
 * `GET /admin/observation-metrics` (#96, ADR-0169; #151, ADR-0170): the six weekly service-wide
 * metrics in one snapshot — 첫 체결 전환, 정산 후 재참여, 유효 토론, 신고 처리 시간, 관심 등록 후
 * 재방문 and 결과 조회, OBSERVATION_WEEKS_SHOWN KST weeks each, newest first — with the instant
 * read (`asOf`), the earliest account (`dataStart`), when the visits began to be collected
 * (`visitsSince`) and the latest Korean date the visit purge may have reached
 * (`visitsPurgedThrough`). Counts and durations only (95-10).
 */
export type AdminObservationMetrics = components['schemas']['AdminObservationMetrics'];
export type AdminObservationFirstFillWeek = components['schemas']['AdminObservationFirstFillWeek'];
export type AdminObservationAfterSettlementWeek =
  components['schemas']['AdminObservationAfterSettlementWeek'];
export type AdminObservationDiscussionWeek =
  components['schemas']['AdminObservationDiscussionWeek'];
export type AdminObservationReportHandlingWeek =
  components['schemas']['AdminObservationReportHandlingWeek'];
export type AdminObservationRevisitWeek = components['schemas']['AdminObservationRevisitWeek'];
export type AdminObservationResultViewWeek =
  components['schemas']['AdminObservationResultViewWeek'];
/**
 * One entry of `GET /admin/link-flags/items` (#187, ADR-0083): a post or a comment a repeated-link
 * rule caught — the link as compared, the rule, when, and the item as it is now.
 */
export type AdminLinkFlag = components['schemas']['AdminLinkFlag'];
/**
 * One row of `GET /admin/link-flags` (owner decision 2026-10-22): the entries of one link and
 * rule — how many, the latest time, and in the reviewed list the operator's mark '확인함'.
 */
export type AdminLinkFlagGroup = components['schemas']['AdminLinkFlagGroup'];
/** `POST /admin/link-flags/reviews`: the mark '확인함' on a group, with what came of it. */
export type AdminLinkFlagReviewBody = components['schemas']['AdminLinkFlagReviewBody'];
/**
 * One `GET /admin/retention-purges` record (#184, ADR-0087): a retention run deleted `count` records
 * of `kind` at `ranAt`, with the period it applied — one per batch, or one of 0 for a kind the run
 * found nothing due in. Never personal content.
 */
export type RetentionPurge = components['schemas']['RetentionPurge'];
export type RetentionPurgeKind = components['schemas']['RetentionPurgeKind'];
/**
 * 테마 (#81, ADR-0088), public: a list row (`GET /themes`, the home's and a market detail's
 * links), a theme's page with its shown notices, one notice, and one row of its results list.
 */
export type ThemeSummary = components['schemas']['ThemeSummary'];
export type Theme = components['schemas']['Theme'];
export type ThemeNotice = components['schemas']['ThemeNotice'];
export type ThemeResult = components['schemas']['ThemeResult'];
/**
 * 테마 for admins (주제 on their screens since #409): a list row with its publication and its place
 * in the recommended order, one theme with who made it and every notice (hidden ones too), a notice
 * as the admin sees it, and a market of the theme with who put it in, how many themes it is in and
 * its representative theme.
 */
export type AdminThemeSummary = components['schemas']['AdminThemeSummary'];
export type AdminTheme = components['schemas']['AdminTheme'];
export type AdminThemeNotice = components['schemas']['AdminThemeNotice'];
export type AdminThemeMarket = components['schemas']['AdminThemeMarket'];
export type CreateThemeBody = components['schemas']['CreateThemeBody'];
export type UpdateThemeBody = components['schemas']['UpdateThemeBody'];
/** A theme write's fields without the admin it names, which the press adds (ADR-0092). */
export type CreateThemeFields = Omit<CreateThemeBody, 'expectedAccountId'>;
export type UpdateThemeFields = Omit<UpdateThemeBody, 'expectedAccountId'>;
export type CreateThemeNoticeBody = components['schemas']['CreateThemeNoticeBody'];
export type UpdateThemeNoticeBody = components['schemas']['UpdateThemeNoticeBody'];
/**
 * 추천 주제 순서 (#409, ADR-0230): a theme of the recommended order as the admin sees it — its
 * place and how many public markets it holds, so the screen says whether the public read shows it —
 * and the write naming the whole order and the order it was read as.
 */
export type AdminFeaturedTheme = components['schemas']['AdminFeaturedTheme'];
export type UpdateFeaturedThemesBody = components['schemas']['UpdateFeaturedThemesBody'];
export type UpdateFeaturedThemesFields = Omit<UpdateFeaturedThemesBody, 'expectedAccountId'>;
/**
 * 시장 제안 (#77, ADR-0089): one of the caller's proposals as 내 제안 shows it — no operator, no
 * internal memo, a market only once it is public.
 */
export type Proposal = components['schemas']['Proposal'];
/** `POST /me/proposals`: the form and the account on screen. */
export type CreateProposalBody = components['schemas']['CreateProposalBody'];
/** `POST /me/proposals/{id}/retract`: the account on screen. */
export type ProposalWriteBody = components['schemas']['ProposalWriteBody'];
/** A proposal on the admin screen: the proposer, who reviewed and decided it and when, the memo. */
export type AdminProposal = components['schemas']['AdminProposal'];
/** `POST /admin/proposals/{id}/adopt`: the memo and the market (a draft, an existing one, none). */
export type AdoptProposalBody = components['schemas']['AdoptProposalBody'];
/**
 * `POST /admin/proposals/{id}/market`: the market of a proposal adopted with none, linked later and
 * once (a draft or an existing one, owner decision 2026-10-19).
 */
export type LinkProposalMarketBody = components['schemas']['LinkProposalMarketBody'];
/** `POST /admin/proposals/{id}/reject`: the reason, the explanation and a duplicate's market. */
export type RejectProposalBody = components['schemas']['RejectProposalBody'];
/**
 * 판정 이의 (#175, ADR-0104): one of the caller's disputes as MY and the submission screen show it —
 * never who decided it (#173 item 13) — the caller's standing on a market's current judgement
 * version, and the submission's body (`POST /markets/{id}/disputes`; the 철회's is
 * `expectedAccountId` alone).
 */
export type MyDispute = components['schemas']['MyDispute'];
export type MyMarketDispute = components['schemas']['MyMarketDispute'];
export type SubmitDisputeBody = components['schemas']['SubmitDisputeBody'];
/**
 * A dispute on the admin screens — its submitter, how it ended and who decided it — the current
 * version's on the admin detail (`AdminMarket.disputes`), and a row of 이의 접수
 * (`GET /admin/market-disputes`) with its market.
 */
export type AdminMarketDispute = components['schemas']['AdminMarketDispute'];
export type AdminDisputeQueueItem = components['schemas']['AdminDisputeQueueItem'];
export type ErrorEnvelope = components['schemas']['ErrorEnvelope'];

/** A non-2xx API response, carrying the `{ error: { code, message, details? } }` envelope. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;
  /**
   * Whether the answer carried the API's own envelope. False for a body something between the
   * browser and the API wrote in its place: Next's `/api/*` rewrite answers a plain-text 500 when
   * the API cannot be reached (next.config.ts), a gateway in front of the API a 502, 503 or 504.
   */
  readonly enveloped: boolean;
  /**
   * When the answer reached the browser (`Date.now()`, ms): what an answer's relative wait counts
   * from. A refusal is often worded again on a later render (a comment box's refusal is read from
   * the mutation's error on every render), so the instant is stamped once, here, and a wait such
   * as WRITE_LIMITED's `retryAfterSeconds` names the same time on every render (lib/write-limits.ts).
   */
  readonly receivedAt: number;

  constructor(
    status: number,
    envelope: ErrorEnvelope['error'] | undefined,
    receivedAt: number = Date.now(),
  ) {
    super(envelope?.message ?? `API error ${String(status)}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = envelope?.code ?? (status === 401 ? 'UNAUTHENTICATED' : 'INTERNAL');
    this.details = envelope?.details;
    this.enveloped = envelope !== undefined;
    this.receivedAt = receivedAt;
  }
}

/**
 * Narrows the `{ data, error, response }` result of openapi-fetch into `data`, throwing
 * ApiError for the error envelope so TanStack Query and react-hook-form see one error type.
 */
export function unwrap<T>(result: {
  data?: T;
  error?: ErrorEnvelope | undefined;
  response: Response;
}): T {
  if (result.error !== undefined || result.data === undefined) {
    throw new ApiError(result.response.status, result.error?.error);
  }
  return result.data;
}

export function isApiError(error: unknown, code?: ErrorCode): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}

/**
 * Whether a failed request never reached the API: the fetch itself failed (offline, the web
 * origin gone — openapi-fetch rejects, so it is not an ApiError at all), or something between
 * answered for the API with a 5xx that is not the API's envelope — Next's rewrite proxy's 500
 * when the API is down, a gateway's 502–504 (`ApiError.enveloped`). An error the API answered
 * itself, a 500 included, is not this: the API was reached and said what went wrong.
 */
export function isApiUnreachable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return !error.enveloped && error.status >= 500;
}

/**
 * The field an error is about, when `details` is a `ValidationIssue[]` (`[{ path, message }]`,
 * PLAN 7): every VALIDATION_ERROR, and the few other codes that name a body field the same
 * way (the charge route's 404 for an unknown `packageId`, INSUFFICIENT_BALANCE on `amountCoin`,
 * the in-progress DUPLICATE_REQUEST on the `Idempotency-Key` header, and the FORBIDDEN on
 * `expectedAccountId` when the cookie belongs to another account — the charge, coupon,
 * verification, real-name, password and admin grant and revoke bodies alike).
 * Returns the first field name found, e.g. 'nickname'; undefined when no field is named.
 */
export function validationField(error: ApiError): string | undefined {
  if (!Array.isArray(error.details)) return undefined;
  const first = (error.details as Partial<ValidationIssue>[])[0]?.path?.[0];
  return typeof first === 'string' ? first : undefined;
}

/**
 * The first issue's whole `path`, where `validationField` keeps only its head: a nested body field
 * such as a market's fallback source (`['fallbackSources', 1, 'url']`, #23), which a form names as
 * `fallbackSources.1.url`. Undefined when no issue carries a path of strings and indexes.
 */
export function validationPath(error: ApiError): (string | number)[] | undefined {
  if (!Array.isArray(error.details)) return undefined;
  const path: unknown = (error.details as Partial<ValidationIssue>[])[0]?.path;
  if (!Array.isArray(path) || path.length === 0) return undefined;
  const parts: unknown[] = path;
  return parts.every(
    (part): part is string | number => typeof part === 'string' || typeof part === 'number',
  )
    ? parts
    : undefined;
}

/**
 * The first issue's `message`, when `details` is a `ValidationIssue[]`: how the API tells apart
 * refusals that share a code and a field — a taken market slug (`already exists`), a release
 * setting change to the current state (RELEASE_SETTING_UNCHANGED_MESSAGE). Undefined otherwise.
 */
export function validationMessage(error: ApiError): string | undefined {
  if (!Array.isArray(error.details)) return undefined;
  const first: unknown = error.details[0];
  if (typeof first !== 'object' || first === null || !('message' in first)) return undefined;
  const message: unknown = (first as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}

/**
 * The 403 that means "the cookie belongs to somebody else than the account on screen": the
 * server refused to charge, to redeem for, to text a code for, verify or rename, or to set the
 * first password of an account the user is not looking at, or to grant or revoke the admin role
 * as one (PLAN 5.3 shape — `chargeBodySchema`, `redeemCouponBodySchema`, the three 본인확인
 * bodies (ADR-0070), `setPasswordBodySchema`, `adminGrantBodySchema` and `adminRevokeBodySchema`
 * all carry `expectedAccountId`; A-PG-24 for the password and what was then the contact, #171 for
 * the admin ones). Only this FORBIDDEN names the field; the CSRF refusal names none.
 *
 * It lives beside `validationField`, which it is built on, rather than in the wallet hook it
 * started in: the keyed flows that send `expectedAccountId` (charge, coupon) must keep their
 * idempotency key on this answer (the server judged the cookie, not the key), and the 본인확인
 * hooks must not import a wallet hook — and a whole `'use client'` module — to ask a pure
 * question about an ApiError.
 */
export function isForAnotherAccount(error: unknown): boolean {
  return isApiError(error, 'FORBIDDEN') && validationField(error) === 'expectedAccountId';
}

export type AdminClassifiableFill = components['schemas']['AdminClassifiableFill'];
export type FillClassification = components['schemas']['FillClassification'];
export type FillClassificationRequest = components['schemas']['FillClassificationRequest'];
export type FillClassificationWrite = components['schemas']['FillClassificationWrite'];
