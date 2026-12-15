import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  adminMarketListQuerySchema,
  adminMarketSchema,
  adminRelatedMarketSchema,
  approveMarketReviewBodySchema,
  changeMarketAssignedAdminBodySchema,
  changePriceProtectionBodySchema,
  createMarketBodySchema,
  draftGenerationBodySchema,
  expectedAccountBodySchema,
  expectedAccountQuerySchema,
  adminMarketSummarySchema,
  linkRelatedMarketBodySchema,
  rejectMarketReviewBodySchema,
  releaseKnownResultHoldBodySchema,
  requestSemanticReviewBodySchema,
  setKnownResultHoldBodySchema,
  rescheduleMarketOpenBodySchema,
  setMarketLiquidityBodySchema,
  revertMarketBodySchema,
  updateMarketBodySchema,
  uuidParamSchema,
  type AdminMarket,
  type AdminMarketListQuery,
  type AdminRelatedMarket,
  type ApproveMarketReviewBody,
  type ChangeMarketAssignedAdminBody,
  type ChangePriceProtectionBody,
  type CreateMarketBody,
  type DraftGenerationBody,
  type ExpectedAccountBody,
  type ExpectedAccountQuery,
  type AdminMarketSummary,
  type LinkRelatedMarketBody,
  type RejectMarketReviewBody,
  type ReleaseKnownResultHoldBody,
  type RequestSemanticReviewBody,
  type SetKnownResultHoldBody,
  type RescheduleMarketOpenBody,
  type SetMarketLiquidityBody,
  type RevertMarketBody,
  type UpdateMarketBody,
} from '@buddha/shared';
import { AdminGuard } from '../auth/admin.guard.js';
import { type SessionUser } from '../auth/auth.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { assertExpectedAccount } from '../auth/expected-account.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ApiPage } from '../common/interceptors/response-envelope.interceptor.js';
import { ApiData, ApiErrors, ApiPageOf } from '../common/openapi/api-response.decorators.js';
import { OnboardedGuard } from '../onboarding/onboarded.guard.js';
import { SESSION_SECURITY_SCHEME } from '../openapi/document.js';
import { MarketAdminService } from './market-admin.service.js';
import { RelatedMarketsService } from './related-markets.service.js';

/**
 * Admin market CRUD and transitions (PLAN 7.3, 12; M3). Guards run in order: SessionGuard
 * fills `request.auth` (401 without a session, 403 for a foreign Origin on a mutation),
 * AdminGuard reads the role (403 for a member), OnboardedGuard refuses an admin that has not
 * finished the onboarding (409 ONBOARDING_REQUIRED, ADR-0072).
 *
 * Every write names the admin the screen shows (`expectedAccountId` — in the body, or the query
 * of an unlink, whose DELETE has no body; assertExpectedAccount, ADR-0092): a mismatch with the
 * cookie is refused (403 FORBIDDEN naming the field) before anything is read, locked or written,
 * so a market is never created, edited, submitted, approved, rejected, sent back, rescheduled
 * or linked as an admin the user is not looking at. The services are handed the
 * rest of the body: the account is never stored.
 *
 * 개설 검수 (#78, ADR-0099): submit (draft → review), approve (→ scheduled) and reject (→ draft) by
 * any one admin — the creator, an editor and the submitter too (ADR-0219) — revert (review or
 * scheduled → draft) by any admin with a reason, and a SCHEDULED market's scheduled open moved
 * with a reason (reschedule). An OPEN or PAUSED market's 가격 보호 폭
 * changes with a reason (price-protection, #119, ADR-0112), and a market's 담당 관리자 past its
 * draft too (assigned-admin, #401, ADR-0222). One admin holds a market in review or scheduled from
 * opening on a '결과 선공개 의심' with a reason, and any one admin releases it with a reason
 * (known-result-hold, #406, ADR-0228). The queue of pending reviews is
 * AdminMarketReviewsController's. No route opens a market directly (#21, ADR-0100): the worker
 * opens a SCHEDULED one at its scheduled open, and an approval or a reschedule that finds that
 * instant come opens it at once — the interim draft → open route is gone. After the open the
 * PATCH changes an open or paused market's category, tags and image only: its rule version's items
 * change by a supplement (#80, ADR-0101, AdminMarketSupplementsController). No route closes a
 * market directly either (#114, ADR-0102): the worker closes it at its close, and an early close is
 * a paused market's next path another admin approves (AdminMarketPausesController) — the interim
 * one-admin `POST …/close` is gone. Nor does any route judge a market at once (#152, ADR-0103): one
 * admin registers a CLOSED market's judgement and another approves it, publishing the provisional
 * result (AdminMarketJudgementsController), and the worker confirms it once its dispute deadline
 * has passed with no 판정 이의 pending or accepted holding it (#175, ADR-0104) — the interim
 * one-admin `POST …/resolve` is gone.
 */
@ApiTags('admin')
@ApiCookieAuth(SESSION_SECURITY_SCHEME)
@Controller('admin/markets')
@UseGuards(SessionGuard, AdminGuard, OnboardedGuard)
export class AdminMarketsController {
  constructor(
    private readonly markets: MarketAdminService,
    private readonly related: RelatedMarketsService,
  ) {}

  @Post(':id/liquidity-settings')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminSetMarketLiquidity',
    summary:
      'Record the next liquidity version (the bot settings and budget) with a reason, before the ' +
      'open: a draft, a market in review (the next content version; its pending review stays) ' +
      'or an approved scheduled one, whose approval it releases first (scheduled → review with ' +
      'a new review request) when `releaseApproval` is true; the open locks it',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `status` for a seed-scheduled market ('seed scheduled': nothing
  // reviewed it — revert it first), for a market in review whose pending request a seed batch's
  // prepare opened ('seed batch review': that request pins the liquidity version), and for any
  // status from the open on; `releaseApproval` 'required to release the approval' for a save on
  // an approved scheduled market without it (ADR-0226 I-10); `baseVersion` 'stale' when the
  // version changed meanwhile.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminSetMarketLiquidity(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: setMarketLiquidityBodySchema }) body: SetMarketLiquidityBody,
  ): Promise<AdminMarket> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.markets.setLiquidity(admin.id, id, body);
  }

  @Get()
  @ApiOperation({
    operationId: 'adminListMarkets',
    summary:
      'Every market, draft and in-review ones included, newest first, each with its open ' +
      'readiness (the hold reasons of a due scheduled market not open, the result-known hold, ' +
      'the warnings); q narrows it to titles holding the term (a case-insensitive partial ' +
      'match), as the related-market picker searches',
  })
  // No `@ApiQuery`: `adminMarketListQuerySchema` has no component id, so swagger expands it
  // into the cursor/limit/status/q parameters itself (see markets.controller.ts).
  @ApiPageOf(adminMarketSummarySchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  async adminListMarkets(
    @Query({ schema: adminMarketListQuerySchema }) query: AdminMarketListQuery,
  ): Promise<ApiPage<AdminMarketSummary>> {
    const { items, nextCursor } = await this.markets.list(query);
    return new ApiPage(items, { nextCursor });
  }

  /**
   * 관련 시장 (#65, ADR-0068): the market's links, every status of the market at the other end —
   * the admin keeps a link whatever either market's state, and the detail filters what it shows.
   * Unpaginated: it is the list the links are managed from, one market's, made by admins.
   */
  @Get(':id/related')
  @ApiOperation({
    operationId: 'adminListRelatedMarkets',
    summary: 'The markets linked to this one, any status, the latest link first, with who linked',
  })
  @ApiData(adminRelatedMarketSchema.array())
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminListRelatedMarkets(
    @Param('id', { schema: uuidParamSchema }) id: string,
  ): Promise<AdminRelatedMarket[]> {
    return this.related.listAdmin(id);
  }

  @Post(':id/related')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminLinkRelatedMarket',
    summary:
      'Link another market to this one, two-way, in any status of either; linking a linked ' +
      'pair changes nothing. Answers the links as they stand',
  })
  @ApiData(adminRelatedMarketSchema.array())
  // VALIDATION_ERROR names `marketId` for the market itself; NOT_FOUND names it for an unknown
  // one (an unknown market in the path is a plain NOT_FOUND). FORBIDDEN names `expectedAccountId`
  // for another account's (as on every write here).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminLinkRelatedMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: linkRelatedMarketBodySchema }) body: LinkRelatedMarketBody,
  ): Promise<AdminRelatedMarket[]> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.related.link(admin.id, id, body.marketId);
  }

  @Delete(':id/related/:relatedMarketId')
  @ApiOperation({
    operationId: 'adminUnlinkRelatedMarket',
    summary:
      'Unlink two markets; unlinking a pair that is not linked changes nothing. Answers the ' +
      "path market's links as they stand",
  })
  @ApiData(adminRelatedMarketSchema.array())
  // The link's refusals, naming the path's `relatedMarketId` where the link names the body's
  // `marketId`: VALIDATION_ERROR for the market itself, NOT_FOUND for an unknown one (an unknown
  // market in the first path segment is a plain NOT_FOUND).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminUnlinkRelatedMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Param('relatedMarketId', { schema: uuidParamSchema }) relatedMarketId: string,
    @Query({ schema: expectedAccountQuerySchema }) query: ExpectedAccountQuery,
  ): Promise<AdminRelatedMarket[]> {
    assertExpectedAccount(admin.id, query.expectedAccountId);
    return this.related.unlink(admin.id, id, relatedMarketId);
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'adminGetMarket',
    summary:
      'One market with its tags, exposure, settlement steps, event log, what the open-items ' +
      'check finds missing, its review (the pending request, the content version an approval ' +
      'names, the creator, the editors, the unfinished markets with the same conditions and the ' +
      'review log), its rule versions with ' +
      'who asked for and made each and its supplement requests (the waiting one and the log)',
  })
  @ApiData(adminMarketSchema)
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminGetMarket(@Param('id', { schema: uuidParamSchema }) id: string): Promise<AdminMarket> {
    return this.markets.get(id);
  }

  @Post()
  @ApiOperation({
    operationId: 'adminCreateMarket',
    summary:
      'Create a draft market (no price until its first fill) with up to 5 tags in order; a new ' +
      'tag name makes the tag, one differing only in case or spaces links the existing tag; ' +
      'rule items and times not sent start blank; times out of order are refused naming both ends',
  })
  @ApiData(adminMarketSchema, 201)
  // NOT_FOUND names `categoryId`; VALIDATION_ERROR names, in this order, `fallbackCondition` (a
  // switch condition with no fallback source: 'no fallback source'), `closeAt` (not in the future),
  // `categoryId` (one no new market may be filed under: the reason — inactive, parent_inactive,
  // subcategories — is the message), both ends of each broken time order rule (#22: scheduled
  // open < close ≤ scheduled judgement, event deadline ≤ scheduled judgement, in whole minutes;
  // the ends the body sent first, TIME_RULE_MESSAGES) and `slug` (taken, at the insert), besides
  // the body schema's own issues, `tags.N` among them (a duplicate ignoring case and spaces, a bad
  // name), the sources' nested paths (`primarySource.url`, `fallbackSources.N.url`; 'empty source'
  // at the source itself) and `judgementTimeZone` (not an IANA name). The lead close is never
  // refused on a draft: the open-items check names it.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminCreateMarket(
    @CurrentUser() admin: SessionUser,
    @Body({ schema: createMarketBodySchema }) body: CreateMarketBody,
  ): Promise<AdminMarket> {
    // The fields alone: the `created` event keeps them as sent.
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.create(admin.id, fields);
  }

  @Patch(':id')
  @ApiOperation({
    operationId: 'adminUpdateMarket',
    summary:
      'Edit a draft or a market in review (any field but, in review, the assigned admin: a ' +
      'content change makes the next content version and the pending review stays, and a ' +
      'content or scheduled-open change needs a reason), an approved scheduled market (its ' +
      'content with a reason and releaseApproval — the edit releases the approval first, ' +
      'scheduled → review with a new review request — and its category, tags and image, ' +
      'which release nothing; its scheduled open moves by reschedule and its slug stays), or an ' +
      'open or paused market (its category, tags and image only: slug refused naming the ' +
      'field, no tags refused naming tags, and its title, rule items and times — its rule ' +
      'version’s items — change by a supplement alone, each one changed refused naming it); ' +
      'tags and fallbackSources replace the whole ordered list; other statuses refuse naming ' +
      'status',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `categoryId` as on create unless it is the market's current one (no
  // change, not checked: a market keeps a category hidden after it was filed), and
  // `fallbackCondition` when a draft's edit of the sources or the condition leaves a switch
  // condition with no fallback source. An open or paused market's edit that changes a version
  // item (#80: the title, a rule item or a time) names each, in RULE_VERSION_ITEMS order,
  // 'supplement only while open' — the stored value again (an instant however spelled, a text
  // however padded) is no change; `POST /admin/markets/{id}/supplements` changes them. A draft's
  // times (#22): `closeAt` 'must be in the future'; a result out of order names both ends of each
  // broken rule, the ends the body sent first; the lead close is never refused on a draft. Before
  // the open (#404, ADR-0226): `status` 'seed scheduled' for a seed-scheduled market; `slug`
  // while scheduled; `assignedAdminId` 'change with a reason' past the draft; `scheduledOpenAt`
  // 'change with a reason' for a scheduled market's other open, and 'seed batch review' for a
  // market in review whose pending request a seed batch's prepare opened; `reason` 'required
  // after the submission' for a change of a content item or of the scheduled open in review
  // without one, and 'required to release the approval' for a scheduled market's content change
  // without one; `releaseApproval` 'required to release the approval' for that change without
  // releaseApproval true. Order: status, slug, the assigned admin, a version item after the open,
  // tags, the scheduled open, the reason, releaseApproval, fallbackCondition, category, closeAt
  // in the future, the order.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminUpdateMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: updateMarketBodySchema }) body: UpdateMarketBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...fields } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.update(admin.id, id, fields);
  }

  @Post(':id/draft-generation')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'adminChangeDraftGeneration',
    summary:
      'Discard the current generated draft or request a replacement after rejection or discard. The next eligible observation supplies the evidence',
  })
  @ApiResponse({ status: 204, description: 'Draft decision recorded' })
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR')
  adminChangeDraftGeneration(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: draftGenerationBodySchema }) body: DraftGenerationBody,
  ): Promise<void> {
    const { expectedAccountId, ...decision } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.changeDraftGeneration(admin.id, id, decision);
  }

  @Post(':id/semantic-review')
  @HttpCode(204)
  @ApiOperation({
    operationId: 'adminRequestSemanticReview',
    summary:
      'Request a Claude review of the saved draft or pending review after checking the text for sensitive data. Supply the current version and pending request ID (null for drafts)',
  })
  @ApiResponse({ status: 204, description: 'Semantic review queued' })
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'VALIDATION_ERROR', 'INTERNAL')
  adminRequestSemanticReview(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: requestSemanticReviewBodySchema }) body: RequestSemanticReviewBody,
  ): Promise<void> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.markets.requestSemanticReview(
      admin.id,
      id,
      body.version,
      body.requestId,
      body.retryRunId,
    );
  }

  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminSubmitMarket',
    summary:
      'draft → review (검수 제출): refused with OPEN_ITEMS_MISSING when the open-items check finds ' +
      'the title, a rule item, a time, the time order, the lead close, the category or the tags ' +
      'missing, then with a past closeAt (the scheduled open is optional); opens the review ' +
      'request any one admin decides and stores the lead-close gap it checked against; the ' +
      'content stays editable in review, each change a new content version the approval must ' +
      'name',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `status` (not a draft) or `closeAt` ('must be in the future');
  // OPEN_ITEMS_MISSING names every missing item, in OPEN_ITEMS order, and comes before the close:
  // `timeOrder`'s message the broken order rules, `leadClose`'s 'leadClose', or 'gap undecided'
  // while `market.lead_close_gap` is. The scheduled open is not asked (#404, M15-D11): the
  // approval chooses 즉시 or 예약 for a market with none.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'OPEN_ITEMS_MISSING',
  )
  adminSubmitMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: expectedAccountBodySchema }) body: ExpectedAccountBody,
  ): Promise<AdminMarket> {
    assertExpectedAccount(admin.id, body.expectedAccountId);
    return this.markets.submit(admin.id, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminApproveMarket',
    summary:
      'review → scheduled (승인) by any one admin — its creator, an editor or its submitter too ' +
      '— of the content version the screen read, which must be the current one, every ' +
      'checklist item confirmed, with a reason; the open-items check and the close are checked ' +
      'again, then the automatic validation of that version: an error refuses it whatever is ' +
      'sent, warnings require a warningReason and changing findings need acknowledgement. A ' +
      'potentially known result also requires resultUnconfirmed and resultUnconfirmedReason. ' +
      'For pending generated tags include the exact ordered tag list in generatedTags. ' +
      'openTiming chooses the open: immediate ' +
      '(the decision instant; the worker opens it next) or scheduled with a scheduledOpenAt ' +
      'ahead of the decision, before the close and before the event deadline and the ' +
      'announcement; the market becomes public as scheduled and the worker opens it. Without ' +
      'openTiming the stored scheduled open is kept (a market with none is refused), and one ' +
      'already passed opens the market at once (status open). expectedScheduledOpenAt, sent, ' +
      'must still be the stored scheduled open',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names, from the body, `requestId`, `version`, `checklist` ('every item must
  // be confirmed'; an unknown item at `checklist.N`) or `reason` (blank, over 500), before
  // anything is read; then `version` 'not the latest version' (#399: the market's 내용 버전 is
  // another — whatever its status), `status` (not in review), `requestId` 'unknown' (no request
  // of this market's review) and, after the checks below, `closeAt` ('must be in the future')
  // and `warningReason` (WARNING_REASON_REQUIRED: the version has warnings, #402). #404 (ADR-0226):
  // `scheduledOpenAt` 'required' with openTiming scheduled and 'only with a scheduled open timing'
  // otherwise (from the body); `requestId` 'seed batch review' when a seed batch's request pins a
  // liquidity version the market no longer has; `expectedScheduledOpenAt` 'moved since read'
  // when it is sent and the stored scheduled open is another (an edit in review moved it);
  // `openTiming` 'required without a scheduled open';
  // after the decision `scheduledOpenAt` 'must be in the future', the order rule ('must be before
  // closeAt') or 'at or after a date that shows the result known'.
  // APPROVAL_NOT_ALLOWED's `details[0]` is `{path: ['request'], message}`: `retracted`/`decided`
  // when `requestId` names a request no longer pending (a market sent back and submitted again).
  // The creator, an editor and the submitter are not refused (ADR-0219: the review is one
  // admin's). OPEN_ITEMS_MISSING as on submit, at the gap the submission stored.
  // MARKET_VALIDATION_FAILED (#402, ADR-0224): the 자동 검증 of the version found an error, one
  // detail per failed check (`path` [check], `message` what it names) — no reason passes it. Past
  // the checks above that is `knownResultByDate` 'eventDeadline' (passed, or at or before the
  // scheduled open): a missing source address is OPEN_ITEMS_MISSING first, and a passed
  // announcement is a passed close (`closeAt`), the lead close putting the close before it.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'APPROVAL_NOT_ALLOWED',
    'OPEN_ITEMS_MISSING',
    'MARKET_VALIDATION_FAILED',
  )
  adminApproveMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: approveMarketReviewBodySchema }) body: ApproveMarketReviewBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...approval } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.approve(admin.id, id, approval);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminRejectMarket',
    summary:
      'review → draft (반려) by any one admin, as the approval, with a reason from the list and a ' +
      'description the creator reads in the review log',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `requestId`, `rejectReason` or `reason` from the body, then `status`
  // (not in review), then `requestId` 'unknown' (no request of this market's review).
  // APPROVAL_NOT_ALLOWED as on approve: `retracted`/`decided` for a request no longer pending.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'APPROVAL_NOT_ALLOWED',
  )
  adminRejectMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: rejectMarketReviewBodySchema }) body: RejectMarketReviewBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...rejection } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.reject(admin.id, id, rejection);
  }

  @Post(':id/revert')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminRevertMarket',
    summary:
      'review or scheduled → draft (되돌리기) by any admin, with a reason, to edit and review ' +
      'again; in review the pending request is retracted when its submitter sends the market ' +
      'back and rejected with the reason when anyone else does',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `reason` from the body, then `status` (neither in review nor
  // scheduled).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminRevertMarket(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: revertMarketBodySchema }) body: RevertMarketBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...revert } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.revert(admin.id, id, revert);
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminRescheduleMarketOpen',
    summary:
      'Move a scheduled market’s scheduled open without a new review, with a reason; it stays ' +
      'before the close in whole minutes, and an instant already passed opens the market at ' +
      'once (status open: there is no early open, move the scheduled open earlier instead); ' +
      'once the close has passed it is refused (closeAt) — send the market back to a draft ' +
      '(revert) to fix its times, and so is an open the event deadline or the announcement ' +
      'comes at or before, or one asked for after either passed (scheduledOpenAt, a result ' +
      'known by date); a seed-scheduled market (ADR-0210) is refused naming status ' +
      '— revert it and review it',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `scheduledOpenAt` (not an instant, or before 1900) or `reason` from the
  // body, then `status` (not scheduled, then 'seed scheduled' — ADR-0210), then `closeAt` 'must be
  // in the future' (the close has passed), then `scheduledOpenAt` 'unchanged' (the stored instant),
  // then the order: `scheduledOpenAt` 'must be before closeAt' and `closeAt` 'must be after
  // scheduledOpenAt', as the PATCH names a broken rule (TIME_RULE_MESSAGES), then `scheduledOpenAt`
  // OPEN_AFTER_KNOWN_RESULT (#402, ADR-0224: the event deadline or the announcement has passed, or
  // comes at or before the open asked for — a result known by date). A legacy market with
  // no current liquidity version cannot open now: OPEN_ITEMS_MISSING names liquidity; revert and
  // review its settings.
  @ApiErrors(
    'UNAUTHENTICATED',
    'FORBIDDEN',
    'ONBOARDING_REQUIRED',
    'NOT_FOUND',
    'VALIDATION_ERROR',
    'OPEN_ITEMS_MISSING',
  )
  adminRescheduleMarketOpen(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: rescheduleMarketOpenBodySchema }) body: RescheduleMarketOpenBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...reschedule } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.reschedule(admin.id, id, reschedule);
  }

  @Post(':id/price-protection')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminChangeMarketPriceProtection',
    summary:
      'Change an open or paused market’s price-protection width in ticks (1..98), with a ' +
      'reason, by one admin; recorded with the value before and after, it applies to the ' +
      'immediate orders taken after it and never to resting ones',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `priceProtectionTicks` (not 1..98) or `reason` from the body, then
  // `status` (not open or paused), then `priceProtectionTicks` 'unchanged' (the stored width).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminChangeMarketPriceProtection(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: changePriceProtectionBodySchema }) body: ChangePriceProtectionBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...change } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.changePriceProtection(admin.id, id, change);
  }

  @Post(':id/assigned-admin')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminChangeMarketAssignedAdmin',
    summary:
      'Name another assigned admin (담당 관리자) of a market past its draft, with a reason, by ' +
      'one admin; recorded with the one before and after, it keeps the approval, the content ' +
      'version and the rule version as they are',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `assignedAdminId` or `reason` from the body, then `status` (a draft,
  // whose form names it), then `assignedAdminId` 'unchanged' (the one shown) or 'not an admin'.
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminChangeMarketAssignedAdmin(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: changeMarketAssignedAdminBodySchema }) body: ChangeMarketAssignedAdminBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...change } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.changeAssignedAdmin(admin.id, id, change);
  }

  @Post(':id/known-result-hold')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminSetMarketKnownResultHold',
    summary:
      'Hold a market in review or scheduled from opening on a suspicion that its result is ' +
      "known (결과 선공개 의심 보류), with a reason, by one admin; a scheduled market's due open " +
      'leaves it scheduled while the hold is active (공개 보류), and members keep seeing it as ' +
      'scheduled',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `reason` from the body, then `status` (not in review or scheduled, or
  // 'seed scheduled' — a seed 개장 예정 market, ADR-0210), then `knownResultHold` 'held' (one is
  // active already).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminSetMarketKnownResultHold(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: setKnownResultHoldBodySchema }) body: SetKnownResultHoldBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...hold } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.setKnownResultHold(admin.id, id, hold);
  }

  @Post(':id/known-result-hold/release')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'adminReleaseMarketKnownResultHold',
    summary:
      'Release the active result-known hold of a market before its open, with a reason, by any ' +
      'one admin, naming the hold the screen showed (holdId); it releases that hold alone — a ' +
      'treasury or budget shortfall and the other pre-open checks are released by no reason, and ' +
      'a due scheduled market opens once all pass',
  })
  @ApiData(adminMarketSchema)
  // VALIDATION_ERROR names `reason` or `holdId` from the body, then `status` (past the open), then
  // `knownResultHold` 'not held' (none is active), then `holdId` 'changed since read' (the active
  // hold is another, set after the screen read it).
  @ApiErrors('UNAUTHENTICATED', 'FORBIDDEN', 'ONBOARDING_REQUIRED', 'NOT_FOUND', 'VALIDATION_ERROR')
  adminReleaseMarketKnownResultHold(
    @CurrentUser() admin: SessionUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: releaseKnownResultHoldBodySchema }) body: ReleaseKnownResultHoldBody,
  ): Promise<AdminMarket> {
    const { expectedAccountId, ...release } = body;
    assertExpectedAccount(admin.id, expectedAccountId);
    return this.markets.releaseKnownResultHold(admin.id, id, release);
  }
}
