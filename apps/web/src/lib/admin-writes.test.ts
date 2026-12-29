import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0092: the admin writes — 반복 링크 '확인함', 시장 (만들기·고치기·관련 시장), 주제 (and its markets and notices),
 * 운영 공지 (쓰기·수정·고정·고정 해제), 시장 제안 처리, 출시 설정, 쿠폰, 충전 상품 and 환불 (Q-PG-8 ①) — name the admin on screen
 * (`expectedAccountId`), which the API compares with the cookie's account. In the render between
 * the session naming B and SessionCacheGuard's reset the admin screens are still A's; a write from
 * one would go with B's cookie and be recorded as B. No component renders under node (vitest's
 * `environment: 'node'`), so the wiring is pinned in the sources, as ADR-0091 pins the operator
 * writes (admin-accounts.test.ts): each screen's admin is `useOperatorId` (`GET /me`'s — never the
 * session's), its writes name it, its buttons wait for it, and the refusal asks for the session
 * again (`useSessionChanged`). e2e admin-writes.spec.ts drives the screens.
 */
const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** Each screen, with the writes it must send as the admin on screen. */
const SCREENS: Readonly<Record<string, readonly string[]>> = {
  // #404 (ADR-0226 I-10): the body spans lines since it may carry `releaseApproval`.
  '../app/admin/markets/[id]/market-liquidity-panel.tsx': [
    '...(releases ? { releaseApproval: true } : {}),\n              expectedAccountId: by,',
  ],
  '../app/admin/audit-failures/reconciliation-correction-dialogs.tsx': [
    'expectedAccountId: by,',
    'body: { expectedAccountId: by, reason: draft.reason }',
    'body: { expectedAccountId: by }',
  ],
  '../app/admin/moderation/link-flags/admin-link-flags.tsx': [
    'toLinkFlagReviewBody(group, chosen, note, by)',
  ],
  '../app/admin/markets/admin-markets.tsx': [
    '.mutateAsync({ ...toCreateMarketBody(values), expectedAccountId: operatorId })',
  ],
  '../app/admin/markets/[id]/admin-market-detail.tsx': [
    // A market opens from 개장 예정 by itself, or by the approval or the reschedule below (ADR-0100);
    // its early close is a paused market's (ADR-0102) and its 판정 a registration and its approval
    // (ADR-0103), both below. 수정, at once and after the open market's confirmation
    '.mutateAsync({ ...body, expectedAccountId: operatorId })',
    // with its reason after the submission, and an approved market's saying it releases the
    // approval (#404, ADR-0226 I-10)
    'update.mutate({\n              ...pending.body,\n              ...(asksReason ? { reason: reason.reason } : {}),\n              ...(releasing ? { releaseApproval: true } : {}),\n              expectedAccountId: operatorId,\n            });',
    // 관련 시장: the link's body, the unlink's query
    'body: { marketId: relatedId, expectedAccountId: by },',
    'query: { expectedAccountId: by },',
  ],
  // 관련 소식 (#82, ADR-0184), new since and written the same way: 넣기 and 고치기 (the changed
  // fields) in the body, 삭제 in the query
  '../app/admin/markets/[id]/market-news-panel.tsx': [
    'body: { ...toCreateMarketNewsBody(values), expectedAccountId: by },',
    'body: { ...fields, expectedAccountId: by },',
    'query: { expectedAccountId: by },',
  ],
  // 개설 검수 (#78, ADR-0099), new since and written the same way: 검수 제출, then 승인 · 반려 ·
  // 초안으로 되돌리기 · 예정 개장 시각 변경 from their dialogs
  '../app/admin/markets/[id]/market-review-panel.tsx': [
    "await api.POST('/api/v1/admin/markets/{id}/submit', {\n          params: { path: { id: market.id } },\n          body: { expectedAccountId },",
  ],
  '../app/admin/markets/reviews/[id]/market-semantic-review.tsx': [
    'body: semanticRequestBody(target),',
  ],
  '../app/admin/markets/reviews/[id]/draft-review-marker.tsx': [
    "await api.PUT('/api/v1/admin/draft-reviews/{id}', {",
    "reviewerChange(review, operatorId, 'start')",
    'reviewerChange(review, operatorId, action, reason, picked)',
  ],
  '../app/admin/markets/reviews/[id]/generated-draft-card.tsx': [
    'const request = draftDecision(held, current, reason);',
    'mutationFn: (body: DraftGenerationBody) => sendDraftDecision(held.id, body),',
  ],
  '../app/admin/markets/[id]/market-review-dialogs.tsx': [
    // 승인's 경고 무시 사유 only when the version warns (#402, ADR-0224); its 공개 방식, the 예약
    // time with 예약 alone (#404, M15-D11) and the stored scheduled open it read (ADR-0226 I-6)
    'body: {\n            requestId,\n            version,\n            checklist,\n            reason,\n            ...override,\n            ...(approvedTags === undefined ? {} : { generatedTags: approvedTags }),\n            openTiming,\n            ...(scheduledOpenAt === null ? {} : { scheduledOpenAt }),\n            expectedScheduledOpenAt,\n            expectedAccountId: by,\n          },',
    'override: { ...approvalOverride(draft.warningReason, warnings), ...result },',
    'body: { requestId, rejectReason, reason, expectedAccountId: by },',
    'body: { reason, expectedAccountId: by },',
    'body: { scheduledOpenAt, reason, expectedAccountId: by },',
  ],
  // 규칙 보충 (#80, ADR-0101), new since and written the same way: 보충 요청 from its form, then
  // 승인 · 반려 · 철회 from their dialogs (each naming the request in its path)
  '../app/admin/markets/[id]/market-supplement-panel.tsx': [
    'body: { baseVersion, changes, reason, settlementImpact, expectedAccountId: by },',
  ],
  '../app/admin/markets/[id]/market-supplement-dialogs.tsx': [
    'body: { reason, expectedAccountId: by },',
    'body: { rejectReason, reason, expectedAccountId: by },',
    'body: { expectedAccountId: by },',
  ],
  // 거래 일시 중단 (#114, ADR-0102), new since and written the same way: 거래 일시 중단, 공개 안내 추가
  // and 재개·조기 마감 (both naming the pause their dialog opened on) from their dialogs
  '../app/admin/markets/[id]/market-pause-dialogs.tsx': [
    'body: {\n            reason,\n            note,\n            publicNoticeConfirmed: true,\n            nextNoticeAt,\n            resultPublishedAt,\n            expectedAccountId: by,\n          },',
    'body: {\n            pauseId,\n            expectedRevision,\n            note,\n            publicNoticeConfirmed: true,\n            nextNoticeAt,\n            expectedAccountId: by,\n          },',
    'body: { pauseId, path, reviewResult, reason, expectedAccountId: by },',
  ],
  // 시장 취소 (#20, ADR-0117), naming the SCHEDULED state its dialog opened on
  '../app/admin/markets/[id]/market-cancel-dialog.tsx': [
    'body: { statusEventId, reason, expectedAccountId: by },',
  ],
  // 판정 (#152, ADR-0103), new since and written the same way: 판정 등록 from its form, then 승인 (with
  // the event-deadline confirmation) · 반려 · 철회 from their dialogs (each naming the registration
  // in its path)
  '../app/admin/markets/[id]/market-judgement-panel.tsx': [
    'body: { ...registration, expectedAccountId: by, noConflictConfirmed: true },',
  ],
  '../app/admin/markets/[id]/market-judgement-dialogs.tsx': [
    'expectedAccountId: by,\n            noConflictConfirmed: true,',
    'body: { reason, expectedAccountId: by },',
    'body: { expectedAccountId: by },',
  ],
  // 판정 지연 기록 (#142, ADR-0106), new since and written the same way: one admin's 지연 기록 등록
  // from its dialog, the 판정 panel's section holding it for the admin who opened it
  '../app/admin/markets/[id]/market-judgement-delay-dialogs.tsx': [
    "await api.POST('/api/v1/admin/markets/{id}/judgement-delays', {\n          params: { path: { id: market.id } },\n          body: { reason, nextReviewAt, expectedAccountId: by },",
  ],
  // 판정 이의 (#175, ADR-0104), new since and written the same way: 기각 · 수용 from their dialog
  // (each naming the dispute in its path), the block holding it for the admin who opened it
  '../app/admin/markets/[id]/market-dispute-dialogs.tsx': [
    "await api.POST('/api/v1/admin/markets/{id}/disputes/{disputeId}/dismiss', {\n            params: { path: { id: market.id, disputeId } },\n            body: { reason, expectedAccountId: by, noConflictConfirmed: true },",
    "await api.POST('/api/v1/admin/markets/{id}/disputes/{disputeId}/accept', {\n            params: { path: { id: market.id, disputeId } },\n            body: { reason, expectedAccountId: by, noConflictConfirmed: true },",
  ],
  // 판정 오류 사건 (#144, ADR-0165), new since and written the same way: 사건 등록, then 오류 확인 · 기각
  // · 철회 from their dialogs (each naming the incident in its path), the panel holding them for the
  // admin who opened them
  '../app/admin/markets/[id]/market-judgement-incident-dialogs.tsx': [
    "await api.POST('/api/v1/admin/markets/{id}/judgement-incidents', {\n          params: { path: { id: market.id } },\n          body: { ...registration, noConflictConfirmed: true, expectedAccountId: by },",
    "await api.POST('/api/v1/admin/markets/{id}/judgement-incidents/{requestId}/confirm', {\n            params: { path: { id: market.id, requestId } },\n            body: { reason, noConflictConfirmed: true, expectedAccountId: by },",
    "await api.POST('/api/v1/admin/markets/{id}/judgement-incidents/{requestId}/dismiss', {\n            params: { path: { id: market.id, requestId } },\n            body: { reason, noConflictConfirmed: true, expectedAccountId: by },",
    "await api.POST('/api/v1/admin/markets/{id}/judgement-incidents/{requestId}/retract', {\n          params: { path: { id: market.id, requestId } },\n          body: { expectedAccountId: by },",
  ],
  // 판정 오류 보상 (#144 part 2, ADR-0166), new since and written the same way: 보상 요청, then 보상
  // 승인 · 보상 반려 · 철회 from their dialogs (each naming the request in its path) — 반려 with no
  // conflict confirmation (ADR-0120 decision 5) —, the panel holding them for the admin who opened
  // them
  '../app/admin/markets/[id]/market-judgement-compensation-dialogs.tsx': [
    "await api.POST('/api/v1/admin/markets/{id}/judgement-compensations', {\n          params: { path: { id: market.id } },\n          body: { ...request, noConflictConfirmed: true, expectedAccountId: by },",
    "await api.POST('/api/v1/admin/markets/{id}/judgement-compensations/{requestId}/approve', {\n          params: { path: { id: market.id, requestId } },\n          body: { reason, noConflictConfirmed: true, expectedAccountId: by },",
    "await api.POST('/api/v1/admin/markets/{id}/judgement-compensations/{requestId}/reject', {\n          params: { path: { id: market.id, requestId } },\n          body: { reason, expectedAccountId: by },",
    "await api.POST('/api/v1/admin/markets/{id}/judgement-compensations/{requestId}/retract', {\n          params: { path: { id: market.id, requestId } },\n          body: { expectedAccountId: by },",
  ],
  // 정산 다시 시도 (#145, ADR-0163; 145-7), new since and written the same way: one admin's attempt
  // from its dialog, the reason and the admin on screen alone, the 정산 실패 list holding it for the
  // admin who opened it
  '../app/admin/operations/settlement-retry-dialog.tsx': [
    "await api.POST('/api/v1/admin/markets/{id}/settlement-retries', {\n      params: { path: { id: marketId } },\n      body: { reason, expectedAccountId: by },",
  ],
  // 시드 시장 일괄 개장 (ADR-0213), new since and written the same way: 일괄 준비 and 일괄 승인, each
  // chunk of a run naming the admin on screen when it was confirmed
  '../app/admin/markets/seed-opening/seed-opening-prepare.tsx': [
    "await api.POST('/api/v1/admin/seed-opening/prepare', {\n            body: {\n              batchId,\n              marketIds,\n              preset: from.input.preset,\n              scheduledOpenAt,\n              settings,\n              reason,\n              expectedAccountId: by,\n            },",
  ],
  '../app/admin/markets/seed-opening/seed-opening-approve.tsx': [
    "await api.POST('/api/v1/admin/seed-opening/batches/{batchId}/approve', {\n            params: { path: { batchId: sent } },\n            body: { items, checklist, reason, expectedAccountId: by },",
  ],
  '../app/admin/themes/admin-themes.tsx': [
    '.mutateAsync({ ...toCreateThemeBody(values), expectedAccountId: operatorId })',
    // 추천에 넣기 (#409, ADR-0230): the order read on screen, this theme last
    'themeIds: [...ids, theme.id],\n          expectedThemeIds: ids,\n          expectedAccountId: operatorId,',
  ],
  // 추천 주제 순서 (#409, ADR-0230): 위로 · 아래로 · 추천에서 빼기, each the whole order
  '../app/admin/themes/featured-themes-card.tsx': [
    'write.mutate({ themeIds, expectedThemeIds: ids, expectedAccountId: operatorId });',
  ],
  '../app/admin/themes/[id]/admin-theme-detail.tsx': [
    // 공개 · 비공개로 돌리기
    "await api.POST('/api/v1/admin/themes/{id}/publish', {\n              params: { path: { id: theme.id } },\n              body: { expectedAccountId: by },",
    "await api.POST('/api/v1/admin/themes/{id}/unpublish', {\n              params: { path: { id: theme.id } },\n              body: { expectedAccountId: by },",
    // 수정
    '.mutateAsync({ ...body, expectedAccountId: operatorId })',
    // the theme's markets: in, out (a DELETE's query), and 이 주제를 대표로 (#409)
    'body: { marketId, expectedAccountId: by },',
    'params: { path: { id: themeId, marketId }, query: { expectedAccountId: by } },',
    "await api.PUT('/api/v1/admin/themes/{id}/markets/{marketId}/representative', {\n          params: { path: { id: themeId, marketId } },\n          body: { expectedAccountId: by },",
    // its notices: written, edited, hidden, shown
    'body: { ...toThemeNoticeBody(values), expectedAccountId: by },',
    'body: { ...fields, expectedAccountId: by },',
    "await api.POST('/api/v1/admin/themes/{id}/notices/{noticeId}/hide', {\n              params: { path: { id: theme.id, noticeId } },\n              body: { expectedAccountId: by },",
    "await api.POST('/api/v1/admin/themes/{id}/notices/{noticeId}/show', {\n              params: { path: { id: theme.id, noticeId } },\n              body: { expectedAccountId: by },",
  ],
  // 카테고리 (#17, ADR-0093), new since and written the same way: 추가, 이름 바꾸기, 위로 · 아래로,
  // 숨기기 and 다시 보이기; and 자동 생성 켜기·끄기 and 범위 설명 바꾸기 (#407)
  '../app/admin/categories/admin-categories.tsx': [
    'body: { ...toCreateCategoryFields(values, parent?.id ?? null), expectedAccountId: by },',
    'body: { nameKo, expectedAccountId: by },',
    'body: { parentId, ids, expectedAccountId: by },',
    "await api.POST('/api/v1/admin/categories/{id}/hide', {\n              params: { path: { id: String(id) } },\n              body: { expectedAccountId: by },",
    "await api.POST('/api/v1/admin/categories/{id}/show', {\n              params: { path: { id: String(id) } },\n              body: { expectedAccountId: by },",
    "await api.PUT('/api/v1/admin/categories/{id}/auto-generation', {\n          params: { path: { id: String(id) } },\n          body: { allowed, expectedAccountId: by },",
    'body: { scopeDescription, expectedAccountId: by },',
  ],
  // #439, #443: promotions, feed permissions, stages and duplicate decisions.
  '../app/admin/issues/admin-issues.tsx': [
    'const request = issueRequest(action, operatorId, reason, vetted, { stage, known });',
    "await api.POST('/api/v1/admin/issues/{id}/promote', {",
    "await api.PUT('/api/v1/admin/issues/feeds/{sourceId}', {",
    "await api.PUT('/api/v1/admin/issues/{id}/stage', {",
    "await api.POST('/api/v1/admin/issues/{id}/dismiss', {",
  ],
  '../app/admin/issues/urgent-issues.tsx': [
    'createUrgentIssueBodySchema.safeParse({\n    expectedAccountId: operatorId,\n    kind,\n    input,',
    "await api.POST('/api/v1/admin/issues/urgent', { body })",
  ],
  // #435: edits and cancellations must name the revision the operator opened.
  '../app/admin/calendar/admin-calendar.tsx': [
    'const result = calendarSubmission(values, operatorId, assignees);',
    'event={editing}',
    'assignees={event.admins}',
    'body: { ...body, expectedUpdatedAt: event.updatedAt }',
    'cancel.mutate({ event: cancelling, by: operatorId })',
    'query: { expectedAccountId: by, expectedUpdatedAt: event.updatedAt }',
  ],
  // 허용 출처 and 관심 키워드 (#434, ADR-0233): add, edit, turn on and off; a keyword's category.
  '../app/admin/sources/admin-sources.tsx': [
    'body: { enabled, expectedAccountId: by },',
    'body: { ...toCreateSourceFields(values), expectedAccountId: by },',
    'body: { ...fields, expectedAccountId: by },',
  ],
  '../app/admin/interest-keywords/admin-interest-keywords.tsx': [
    'body: { categoryId, expectedAccountId: by },',
    'body: { enabled, expectedAccountId: by },',
    'expectedAccountId: by,',
  ],
  '../app/admin/proposals/[id]/admin-proposal-detail.tsx': [
    'body: { expectedAccountId },',
    'body: toAdoptProposalBody(values, by),',
    'body: toLinkProposalMarketBody(values, by),',
    'body: toRejectProposalBody(values, by),',
    "body: { memo: memo.trim() === '' ? null : memo.trim(), expectedAccountId: by },",
  ],
  '../app/admin/settings/admin-release-settings.tsx': [
    'body: toReleaseSettingChangeBody(values, item, operatorId)',
    'toApplyLaunchValuesBody(applied, reason, operatorId)',
  ],
  '../app/admin/coupons/admin-coupons.tsx': [
    'expectedAccountId: by,',
    'body: { isActive: !coupon.isActive, expectedAccountId: by },',
  ],
  '../app/admin/charge-packages/admin-charge-packages.tsx': [
    'expectedAccountId: by,',
    'body: { isActive: !pack.isActive, expectedAccountId: by },',
    'params: { path: { id }, query: { expectedAccountId: by } },',
  ],
  '../app/admin/notices/notice-forms.tsx': [
    '{ noticeId: notice.id, expectedAccountId: operatorId },',
  ],
  '../app/admin/notices/admin-notices.tsx': ['{ noticeId: id, expectedAccountId: operatorId },'],
  // Q-PG-8 ① (owner decision 2026-10-26 17:21 answer 4)
  '../app/admin/payments/admin-payments.tsx': [
    '{ id: payment.id, body: { reason: values.reason, expectedAccountId: operatorId } },',
  ],
};

describe('the admin the admin writes name (ADR-0092)', () => {
  it('pins all four monetary correction writes to the operator on screen', () => {
    const text = source('../app/admin/audit-failures/reconciliation-correction-dialogs.tsx');
    expect(text.match(/api\.POST\(/g)).toHaveLength(4);
    expect(text.match(/expectedAccountId: by/g)).toHaveLength(4);
    expect(text.match(/body: \{ expectedAccountId: by, reason: draft.reason \}/g)).toHaveLength(2);
  });
  it('pins the treasury issue, its key and its dialog to the operator on screen', () => {
    // The dialog is drawn only for the operator it is held for, so it is given that account.
    expect(source('../app/admin/treasury/admin-treasury.tsx')).toMatch(
      /\{issuing && operatorId !== undefined && \(\s*<TreasuryIssueDialog operatorId=\{operatorId\}/,
    );
    const dialog = source('../app/admin/treasury/treasury-dialogs.tsx');
    expect(dialog).toContain("new IdempotencyKeys(operatorId, undefined, 'treasury-issue-key')");
    // The id a dialog waits on lives as long as the dialog, not as the tab's stored copy.
    expect(dialog).toContain(
      'const [sent] = useState<{ key: string | null }>(() => ({ key: null }));',
    );
    expect(dialog).toContain('(by) => issueTreasury(by, draft, keys, sent)');
    expect(dialog).toContain('mutation.mutate(operatorId)');
    expect(dialog).toContain('const sessionChanged = useSessionChanged();');
    expect(dialog).not.toMatch(/useSession\b|session\.user|user\.id/);
    expect(source('../hooks/use-treasury.ts')).toContain(
      'body: { expectedAccountId: by, amountCoin: draft.amountCoin, reason: draft.reason },',
    );
  });
  it('is the admin of the `Me` the screen is drawn from, never the session’s', () => {
    for (const [file, sends] of Object.entries(SCREENS)) {
      const text = source(file);
      expect(text, file).toMatch(
        /import \{ (?:useHeldForOperator, )?useOperatorId \} from '@\/hooks\/use-operator';/,
      );
      expect(text, file).toContain('const operatorId = useOperatorId();');
      // Nothing on these screens reads the session's account; the session is only asked again.
      expect(text, file).not.toMatch(/useSession\b|session\.user|user\.id/);
      for (const send of sends) expect(text, `${file}: ${send}`).toContain(send);
    }
  });

  it('leaves 사용자 with no write: no admin adjusts a balance (#116, ADR-0109)', () => {
    // ADR-0107 결정 2 #73 7항: the adjustment is gone in both directions — the route, the form and
    // the type — so the screen only lists accounts, and names no admin.
    const users = source('../app/admin/users/admin-users.tsx');
    expect(users).not.toMatch(/api\.(?:POST|PUT|PATCH|DELETE)\(|useMutation|balance-adjust/);
    expect(users).not.toMatch(/AdjustForm|adjust-submit|admin-user-closed|useOperatorId/);
  });

  it('waits for `GET /me` before any of them can be pressed', () => {
    // A write before the admin on screen is known would name nobody; the API needs the field.
    // By owner decision 2026-10-26 17:21 answer 1 the buttons that open a dialog held for the admin
    // and the fields of a form drawn for it wait too (the describe below).
    const waits: Readonly<Record<string, number>> = {
      '../app/admin/issues/admin-issues.tsx': 1,
      '../app/admin/issues/urgent-issues.tsx': 2,
      // #435: the editor, its submit, edit, cancel and the cancel confirmation.
      '../app/admin/calendar/admin-calendar.tsx': 5,
      '../app/admin/treasury/admin-treasury.tsx': 1,
      // 저장, opening the dialog, fields, preset and manual recovery (#427)
      '../app/admin/markets/[id]/market-liquidity-panel.tsx': 5,
      '../app/admin/audit-failures/reconciliation-correction-dialogs.tsx': 3,
      // 확인함, and the button that opens its dialog
      '../app/admin/moderation/link-flags/admin-link-flags.tsx': 2,
      // 만들기, and the form's fields
      '../app/admin/markets/admin-markets.tsx': 2,
      // 저장 and its confirm, 연결, 해제's confirm; the button opening 해제, and the edit form's fields
      '../app/admin/markets/[id]/admin-market-detail.tsx': 6,
      // 관련 소식 (#82): 넣기 and an item's 저장 (their forms' fields), the buttons opening 고치기 and
      // 삭제, and 삭제's confirm
      '../app/admin/markets/[id]/market-news-panel.tsx': 5,
      // 검수 제출, and the buttons opening 승인, 반려, 예정 개장 시각 변경 and 초안으로 되돌리기 (#78),
      // and the '결과 선공개 의심' 보류 and its 해제 (#406, ADR-0228)
      '../app/admin/markets/[id]/market-review-panel.tsx': 7,
      // the confirms of 승인, 반려, 초안으로 되돌리기 and 예정 개장 시각 변경, and the one of the
      // '결과 선공개 의심' 보류 and its 해제 (#406, ADR-0228)
      '../app/admin/markets/[id]/market-review-dialogs.tsx': 5,
      '../app/admin/markets/reviews/[id]/market-semantic-review.tsx': 2,
      '../app/admin/markets/reviews/[id]/generated-draft-card.tsx': 2,
      '../app/admin/markets/reviews/[id]/draft-review-marker.tsx': 4,
      // the buttons opening 보충 요청, 승인, 반려 and 철회, the form's fields and its 보충 요청 (#80)
      '../app/admin/markets/[id]/market-supplement-panel.tsx': 6,
      // the confirms of 승인, 반려 and 철회 (#80)
      '../app/admin/markets/[id]/market-supplement-dialogs.tsx': 3,
      // the buttons opening 거래 일시 중단 (and the 의미 변경 반려's offer of it), 재개·조기 마감 (#114)
      // and 공개 안내 추가 (#462)
      '../app/admin/markets/[id]/market-pause-panel.tsx': 4,
      // the confirms of 거래 일시 중단, 재개·조기 마감 and 공개 안내 추가
      '../app/admin/markets/[id]/market-pause-dialogs.tsx': 3,
      // the button opening 시장 취소, and its confirm (#20)
      '../app/admin/markets/[id]/market-cancel-panel.tsx': 1,
      '../app/admin/markets/[id]/market-cancel-dialog.tsx': 1,
      // the buttons opening 판정 등록, 판정 정정 (#176), 승인, 반려 and 철회, the form's fields and its
      // 판정 등록 (#152)
      '../app/admin/markets/[id]/market-judgement-panel.tsx': 7,
      // the confirms of 승인, 반려 and 철회 (#152)
      '../app/admin/markets/[id]/market-judgement-dialogs.tsx': 3,
      // the button opening 지연 기록 등록 (#142)
      '../app/admin/markets/[id]/market-judgement-delay-panel.tsx': 1,
      // the confirm of 지연 기록 등록 (#142)
      '../app/admin/markets/[id]/market-judgement-delay-dialogs.tsx': 1,
      // the buttons opening 기각 and 수용 (#175), and an accepted one's 정정 등록 (#176)
      '../app/admin/markets/[id]/market-dispute-panel.tsx': 3,
      // the confirm of 기각 or 수용 (#175: one dialog, its kind's route)
      '../app/admin/markets/[id]/market-dispute-dialogs.tsx': 1,
      // the buttons opening 사건 등록, 오류 확인, 기각 and 철회 (#144)
      '../app/admin/markets/[id]/market-judgement-incident-panel.tsx': 4,
      // the confirms of 사건 등록, 오류 확인 or 기각 (one dialog, its kind's route) and 철회 (#144)
      '../app/admin/markets/[id]/market-judgement-incident-dialogs.tsx': 3,
      // the buttons opening 보상 요청, 보상 승인, 보상 반려 and 철회 (#144 part 2)
      '../app/admin/markets/[id]/market-judgement-compensation-panel.tsx': 4,
      // the confirms of 보상 요청, 보상 승인, 보상 반려 and 철회 (#144 part 2)
      '../app/admin/markets/[id]/market-judgement-compensation-dialogs.tsx': 4,
      // the buttons opening 정산 다시 시도 on the 지급 중 rows (#145, 145-14)
      '../app/admin/operations/operations-failures.tsx': 1,
      // the confirm of 정산 다시 시도, and its reason's fieldset (#145, 145-7)
      '../app/admin/operations/settlement-retry-dialog.tsx': 2,
      // 일괄 준비 (the button opening its confirmation) and the confirmation, and the form's fields
      // (ADR-0213)
      '../app/admin/markets/seed-opening/seed-opening-prepare.tsx': 3,
      // 일괄 승인 (the button opening its confirmation) and the confirmation, and the checklist's
      // fields (ADR-0213)
      '../app/admin/markets/seed-opening/seed-opening-approve.tsx': 3,
      // 만들기, and the form's fields; 추천에 넣기 (#409)
      '../app/admin/themes/admin-themes.tsx': 3,
      // 공개, 비공개의 confirm, 저장, 넣기, 빼기의 confirm, 공지 쓰기·고치기, 보이기, 숨기기의 confirm;
      // the buttons opening 비공개, 빼기, 공지 고치기 and 숨기기, and the edit form's fields; 이 주제를
      // 대표로 (#409)
      '../app/admin/themes/[id]/admin-theme-detail.tsx': 15,
      // 위로, 아래로, 숨기기의 confirm, 다시 보이기, 이름 바꾸기의 저장, 추가, 자동 생성 켜기의 confirm,
      // 자동 생성 끄기, 범위 설명의 저장; the buttons opening 이름 바꾸기, 숨기기, 하위 카테고리 추가,
      // 자동 생성 켜기 and 범위 설명 바꾸기, and the fields of the rename, scope and add forms (#407)
      '../app/admin/categories/admin-categories.tsx': 17,
      // 검토 시작, 채택·연결·반려의 confirm, 메모 저장; the fields of 채택, 연결, 반려 and the memo
      '../app/admin/proposals/[id]/admin-proposal-detail.tsx': 9,
      // 다음 and 변경 적용, and the buttons that open the change and the launch values
      '../app/admin/settings/admin-release-settings.tsx': 4,
      // 발급, 중지·재개, and the form's fields
      '../app/admin/coupons/admin-coupons.tsx': 3,
      // 추가, 판매 중지·재개, 삭제, and the form's fields
      '../app/admin/charge-packages/admin-charge-packages.tsx': 4,
      // 환불 (and 다시 시도) and its confirm
      '../app/admin/payments/admin-payments.tsx': 2,
    };
    for (const [file, count] of Object.entries(waits)) {
      const off =
        source(file).match(
          /(?:disabled|confirmDisabled|submitDisabled)=\{[^}]*operatorId === undefined[^}]*\}/g,
        ) ?? [];
      expect(off, file).toHaveLength(count);
    }
    // The notices' 고정 and 고정 해제, and 추천 주제 순서's 위로 · 아래로 · 추천에서 빼기 (#409), are
    // off through `busy`.
    for (const file of [
      '../app/admin/notices/notice-forms.tsx',
      '../app/admin/notices/admin-notices.tsx',
      '../app/admin/themes/featured-themes-card.tsx',
    ]) {
      expect(source(file), file).toMatch(/const busy = [^;]*\|\| operatorId === undefined;/);
    }
  });

  it('asks for the session again on the refusal that the cookie is another account’s', () => {
    const hook = source('../hooks/use-session-changed.ts');
    expect(hook).toContain('if (!isForAnotherAccount(error)) return false;');
    expect(hook).toContain('void refetchSession();');
    for (const file of Object.keys(SCREENS)) {
      if (['/notices/', '/settings/', '/payments/'].some((dir) => file.includes(dir))) continue;
      expect(source(file), file).toContain('const sessionChanged = useSessionChanged();');
    }
    // The refund's hook asks it itself, and its toast says so (Q-PG-8 ①).
    expect(source('../hooks/use-admin-payments.ts')).toContain(
      'if (isForAnotherAccount(error)) {\n        void refetchSession();\n        return;\n      }',
    );
    expect(source('./payments.ts')).toContain(
      'if (isForAnotherAccount(error)) return { title: copy.sessionChanged };',
    );
    // The notices' and the release settings' hooks ask it themselves.
    expect(source('../hooks/use-notices.ts')).toContain(
      'if (isForAnotherAccount(error)) {\n    onSessionChanged();\n    return;\n  }',
    );
    expect(source('../hooks/use-admin-release-settings.ts')).toContain(
      'if (isForAnotherAccount(error)) {\n        void refetchSession();\n        return;\n      }',
    );
    // A notice's write and edit name the admin the form is drawn for — its landing's too.
    const notices = source('../hooks/use-notices.ts');
    expect(notices.match(/body: \{ \.\.\.fields, expectedAccountId: accountId \},/g)).toHaveLength(
      2,
    );
    expect(notices).toContain('body: { expectedAccountId },');
  });
});

describe('what an admin screen opened or typed is the admin on screen’s (owner decision 2026-10-26 17:21 answer 1)', () => {
  /**
   * The reverse order (ADR-0090 결정 4-2): `['me']` turns from A to B in place, before the session
   * does — a window-focus refetch of `GET /me` answered with B's cookie, a realtime resnapshot — so
   * SessionCacheGuard resets nothing, and a write naming the admin on screen names B with B's
   * cookie: what A picked and typed, taken as B's. The owner chose «적용함»: every screen ADR-0092
   * changed takes ADR-0091 결정 3·5-5's way — an open dialog is held for the admin who opened it
   * (`useHeldForOperator`) and closes with what was typed in it, and a form on the screen is drawn
   * again for each admin (`key`), its fields off until that admin is known (`OperatorFieldset`),
   * as the wallet's coupon field is keyed by its account. Pinned in the sources, as ADR-0091 pinned
   * its own (admin-accounts.test.ts); e2e admin-writes.spec.ts ('탭의 세션이 아직 …') drives one of
   * each per area.
   */
  const HELD: Readonly<Record<string, readonly string[]>> = {
    '../app/admin/markets/reviews/[id]/draft-review-marker.tsx': [
      'const [dialog, setDialog] = useHeldForOperator<ReviewerDialog>();',
    ],
    '../app/admin/markets/reviews/[id]/generated-draft-card.tsx': [
      'const [held, hold] = useHeldForOperator<DraftTarget>();',
    ],
    '../app/admin/treasury/admin-treasury.tsx': [
      'const [issuing, setIssuing] = useHeldForOperator<true>();',
    ],
    '../app/admin/markets/[id]/market-liquidity-panel.tsx': [
      'const [editing, setEditing] = useHeldForOperator<true>();',
    ],
    '../app/admin/audit-failures/admin-reconciliation-corrections.tsx': [
      'const [dialog, setDialog] = useHeldForOperator<CorrectionDialogTarget>();',
    ],
    '../app/admin/audit-failures/admin-reconciliation.tsx': [
      'const [dialog, setDialog] = useHeldForOperator<DialogState>();',
    ],
    // A related market's 해제
    '../app/admin/markets/[id]/admin-market-detail.tsx': [
      'const [unlinking, setUnlinking] = useHeldForOperator<AdminRelatedMarket>();',
    ],
    // 관련 소식 (#82): the item opened for editing, with what was typed in it, and 삭제's confirmation
    '../app/admin/markets/[id]/market-news-panel.tsx': [
      'const [editing, setEditing] = useHeldForOperator<string>();',
      'const [deleting, setDeleting] = useHeldForOperator<AdminMarketNewsItem>();',
    ],
    // 개설 검수's four dialogs (#78), with what was checked, picked and typed in them
    '../app/admin/markets/[id]/market-review-panel.tsx': [
      'const [dialog, setDialog] = useHeldForOperator<ReviewDialogKind>();',
    ],
    // 규칙 보충 (#80): the request form and the three dialogs, with what was typed and picked
    '../app/admin/markets/[id]/market-supplement-panel.tsx': [
      'const [action, setAction] = useHeldForOperator<SupplementAction>();',
    ],
    // 거래 일시 중단 (#114): its dialogs, with the reason, the note, the instant, the path and the
    // review result picked and typed
    '../app/admin/markets/[id]/market-pause-panel.tsx': [
      'const [action, setAction] = useHeldForOperator<PauseAction>();',
    ],
    // 시장 취소 (#20): its dialog, with the reason typed
    '../app/admin/markets/[id]/market-cancel-panel.tsx': [
      "const [action, setAction] = useHeldForOperator<'cancel'>();",
    ],
    // 판정 (#152): the registration form — a first judgement's or a correction's (#176) — and the
    // three dialogs, with the result, the source, the reasons, the links, the instant, the
    // description and a correction's reason picked and typed, and the approval's event-deadline
    // confirmation
    '../app/admin/markets/[id]/market-judgement-panel.tsx': [
      'const [action, setAction] = useHeldForOperator<JudgementAction>();',
    ],
    // 판정 이의 (#175): the 기각 or 수용 dialog, with the dispute it was opened on and the reason
    '../app/admin/markets/[id]/market-dispute-panel.tsx': [
      'const [action, setAction] = useHeldForOperator<DisputeAction>();',
    ],
    // 판정 지연 기록 (#142): the 지연 기록 등록 dialog, with the reason and the time typed
    '../app/admin/markets/[id]/market-judgement-delay-panel.tsx': [
      'const [action, setAction] = useHeldForOperator<JudgementDelayAction>();',
    ],
    // 판정 오류 사건 (#144): the registration's dialog — with the result picked, the description, the
    // links and the instant typed — and the waiting incident's 오류 확인, 기각 and 철회
    '../app/admin/markets/[id]/market-judgement-incident-panel.tsx': [
      'const [action, setAction] = useHeldForOperator<IncidentAction>();',
    ],
    // 판정 오류 보상 (#144 part 2): the request's dialog — with the two reasons typed — and the
    // waiting request's 보상 승인, 보상 반려 and 철회
    '../app/admin/markets/[id]/market-judgement-compensation-panel.tsx': [
      'const [action, setAction] = useHeldForOperator<CompensationAction>();',
    ],
    // 시드 시장 일괄 개장 (ADR-0213): 일괄 준비's confirmation, with the phrase typed, and 일괄 승인's,
    // with the batch it was opened on
    '../app/admin/markets/seed-opening/seed-opening-prepare.tsx': [
      'const [confirming, setConfirming] = useHeldForOperator<true>();',
    ],
    '../app/admin/markets/seed-opening/seed-opening-approve.tsx': [
      'const [confirming, setConfirming] = useHeldForOperator<string>();',
    ],
    // 정산 다시 시도 (#145, 145-7): the dialog, with the market it was opened on and the reason typed
    '../app/admin/operations/operations-failures.tsx': [
      'const [retrying, setRetrying] = useHeldForOperator<SettlementRetryTarget>();',
    ],
    // 비공개로 돌리기, a market's 빼기, the notice opened for editing and a notice's 숨기기
    '../app/admin/themes/[id]/admin-theme-detail.tsx': [
      "const [confirming, setConfirming] = useHeldForOperator<'unpublish'>();",
      'const [removing, setRemoving] = useHeldForOperator<AdminThemeMarket>();',
      'const [editing, setEditing] = useHeldForOperator<string>();',
      'const [hiding, setHiding] = useHeldForOperator<AdminThemeNotice>();',
    ],
    '../app/admin/issues/admin-issues.tsx': [
      'const [action, setAction] = useHeldForOperator<IssueAction>();',
    ],
    '../app/admin/calendar/admin-calendar.tsx': [
      'const [editing, setEditing] = useHeldForOperator<AdminCalendarEvent>();',
      'const [cancelling, setCancelling] = useHeldForOperator<AdminCalendarEvent>();',
      'const [accessFailure, setAccessFailure] = useHeldForOperator<string>();',
    ],
    // 고치기 (with the fields typed) and 켜기's confirmation (#434)
    '../app/admin/sources/admin-sources.tsx': [
      'const [editing, setEditing] = useHeldForOperator<number>();',
      'const [enabling, setEnabling] = useHeldForOperator<AdminAllowedSource>();',
    ],
    // 이름 바꾸기 (with the name typed), 숨기기's confirmation and 하위 카테고리 추가 (#17); 범위 설명
    // 바꾸기 (with the text typed) and 자동 생성 켜기's confirmation (#407)
    '../app/admin/categories/admin-categories.tsx': [
      'const [renaming, setRenaming] = useHeldForOperator<number>();',
      'const [hiding, setHiding] = useHeldForOperator<AdminCategory>();',
      'const [addingTo, setAddingTo] = useHeldForOperator<number>();',
      'const [scoping, setScoping] = useHeldForOperator<number>();',
      'const [allowing, setAllowing] = useHeldForOperator<AdminCategory>();',
    ],
    // the change dialog, with its status and reason, and the launch values' over the list it opened on
    '../app/admin/settings/admin-release-settings.tsx': [
      'const [editing, setEditing] = useHeldForOperator<ReleaseSetting>();',
      'const [held, hold] = useHeldForOperator<readonly ReleaseSetting[]>();',
    ],
    // 확인함으로 표시, with its outcome and note
    '../app/admin/moderation/link-flags/admin-link-flags.tsx': [
      'const [marking, setMarking] = useHeldForOperator<true>();',
    ],
    // 환불 (or 다시 시도), with its reason (Q-PG-8 ①, answer 4)
    '../app/admin/payments/admin-payments.tsx': [
      'const [refunding, setRefunding] = useHeldForOperator<RefundAction>();',
    ],
  };

  /** Each form drawn for the admin on screen: where it is keyed, and how many fieldsets wait. */
  const KEYED: Readonly<Record<string, { keys: readonly string[]; fieldsets: number }>> = {
    '../app/admin/issues/urgent-issues.tsx': {
      keys: ['<UrgentInput key={operatorId} submitting={submitting} />'],
      fieldsets: 1,
    },
    '../app/admin/markets/admin-markets.tsx': {
      keys: [
        '<MarketEmergency key={`emergency-${operatorId}`}',
        '<CreateMarketCard key={operatorId} onAccessDenied={denyAccess} />',
      ],
      fieldsets: 1,
    },
    // The edit form, and with it the open market's confirmation
    '../app/admin/markets/[id]/admin-market-detail.tsx': {
      keys: [
        "<EditMarketForm key={operatorId ?? ''} market={market} categories={categories.data} />",
      ],
      fieldsets: 1,
    },
    // 관련 소식's add form and an item's edit form (#82): their fieldsets are NewsForm's
    // `submitDisabled` (below), so none waits on `operatorId` itself
    '../app/admin/markets/[id]/market-news-panel.tsx': {
      keys: [
        '<NewsForm\n              key={operatorId ?? \'\'}\n              testId="admin-market-news-new"',
        "<NewsForm\n                        key={`${item.id}:${operatorId ?? ''}`}\n",
      ],
      fieldsets: 0,
    },
    // 보충 요청's form (#80), with the reason and the 정산 영향 검토 typed in it
    '../app/admin/markets/[id]/market-supplement-panel.tsx': {
      keys: ["<SupplementRequestForm\n              key={operatorId ?? ''}\n"],
      fieldsets: 1,
    },
    // 판정 등록's form (#152), with everything picked and typed in it — and 판정 정정's (#176), the
    // same form drawn again when the action turns from one to the other
    '../app/admin/markets/[id]/market-judgement-panel.tsx': {
      keys: ["<JudgementRegisterForm\n              key={`${action}:${operatorId ?? ''}`}\n"],
      fieldsets: 1,
    },
    // 시드 시장 일괄 개장 (ADR-0213): 일괄 준비's form, with the open time, the liquidity and the
    // reason typed — and the run it started — and 일괄 승인's, with the batch picked, the checklist
    // checked and the reason typed
    '../app/admin/markets/seed-opening/seed-opening-prepare.tsx': {
      keys: ["<PrepareCard key={operatorId ?? ''} {...props} />"],
      fieldsets: 1,
    },
    '../app/admin/markets/seed-opening/seed-opening-approve.tsx': {
      keys: ["<ApproveCard key={operatorId ?? ''} {...props} />"],
      fieldsets: 1,
    },
    '../app/admin/themes/admin-themes.tsx': {
      keys: ["<CreateThemeCard key={operatorId ?? ''} />"],
      fieldsets: 1,
    },
    // The edit form and the new notice's form (its fieldset is NoticeForm's `submitDisabled`)
    '../app/admin/themes/[id]/admin-theme-detail.tsx': {
      keys: [
        "<EditThemeCard key={operatorId ?? ''} theme={data} />",
        '<NoticeForm\n            key={operatorId ?? \'\'}\n            testId="theme-notice-new"',
      ],
      fieldsets: 1,
    },
    '../app/admin/calendar/admin-calendar.tsx': {
      keys: [
        "<CalendarForm\n            key={operatorId ?? ''}\n",
        "<CalendarForm\n                key={operatorId ?? ''}\n",
      ],
      fieldsets: 1,
    },
    // 상위 카테고리 추가 and each 하위 카테고리 추가 (#17); 이름 바꾸기 and 범위 설명 바꾸기 (#407)
    // are held instead (HELD), and their fieldsets are the second and the third
    '../app/admin/categories/admin-categories.tsx': {
      keys: [
        "<CreateCategoryForm key={operatorId ?? ''} parent={null} testId={topFormTestId} />",
        "<CreateCategoryForm\n                    key={operatorId ?? ''}\n                    parent={top}",
      ],
      fieldsets: 3,
    },
    // 채택, 반려 and 연결 — each with its confirmation — and the internal memo
    '../app/admin/proposals/[id]/admin-proposal-detail.tsx': {
      keys: [
        "<AdoptForm key={`adopt-${data.status}-${operatorId ?? ''}`} proposal={data} />",
        "<RejectForm key={`reject-${data.status}-${operatorId ?? ''}`} proposal={data} />",
        "<LinkMarketForm key={`link-${operatorId ?? ''}`} proposal={data} />",
        "<InternalMemoCard key={operatorId ?? ''} proposal={data} />",
      ],
      fieldsets: 4,
    },
    '../app/admin/coupons/admin-coupons.tsx': {
      keys: ["<CreateCouponCard key={operatorId ?? ''} />"],
      fieldsets: 1,
    },
    '../app/admin/charge-packages/admin-charge-packages.tsx': {
      keys: ["<CreatePackageCard key={operatorId ?? ''} />"],
      fieldsets: 1,
    },
  };

  it('holds every dialog for the admin who opened it', () => {
    for (const [file, holds] of Object.entries(HELD)) {
      const text = source(file);
      expect(text, file).toContain('useHeldForOperator, useOperatorId }');
      for (const hold of holds) expect(text, `${file}: ${hold}`).toContain(hold);
      expect(text.match(/= useHeldForOperator</g), file).toHaveLength(holds.length);
      // No dialog of these is opened in plain state.
      expect(text, file).not.toMatch(
        /useState<(?:'close' \| 'resolve'|'resolve'|AdminRelatedMarket|AdminMarketNewsItem|PauseAction|JudgementAction|AdminThemeMarket|AdminThemeNotice|ReleaseSetting|RefundAction) \| null>|const \[(?:confirming|marking), set\w+\] = useState\(false\)|const \[editing, setEditing\] = useState<string/,
      );
    }
    // No one-step 판정 dialog (ADR-0103): a judgement is registered and approved in its own panel.
    const detail = source('../app/admin/markets/[id]/admin-market-detail.tsx');
    expect(detail).not.toContain('ResolveDialog');
    expect(detail).not.toContain("'/api/v1/admin/markets/{id}/resolve'");
    // So is each review dialog (#78), with its checklist, reason and time.
    expect(source('../app/admin/markets/[id]/market-review-panel.tsx')).toContain(
      '{dialog !== null && (\n        <ReviewDialog kind={dialog} market={market} onClose={() => setDialog(null)} />',
    );
    // And each supplement dialog (#80), and the request form only while held for its admin.
    const supplement = source('../app/admin/markets/[id]/market-supplement-panel.tsx');
    expect(supplement).toContain(
      "{action !== null && action !== 'request' && (\n        <SupplementDialog kind={action} market={market} onClose={close} />",
    );
    expect(supplement).toContain("action === 'request' ? (");
    // And each pause dialog (#114).
    expect(source('../app/admin/markets/[id]/market-pause-panel.tsx')).toContain(
      '{action !== null && (\n        <PauseDialog kind={action} market={market} readAt={readAt} onClose={close} />',
    );
    // And the 시장 취소 dialog (#20).
    expect(source('../app/admin/markets/[id]/market-cancel-panel.tsx')).toContain(
      '{action !== null && <CancelMarketDialog market={market} onClose={close} />}',
    );
    // And each judgement dialog (#152), and the registration form — a correction's too (#176) —
    // only while held for its admin.
    const judgement = source('../app/admin/markets/[id]/market-judgement-panel.tsx');
    expect(judgement).toContain(
      '{action !== null && !isFormAction(action) && (\n        <JudgementDialog kind={action} market={market} readAt={readAt} onClose={close} />',
    );
    expect(judgement).toContain('isFormAction(action) ? (');
    // And the 판정 이의 block's 기각 or 수용 dialog (#175), drawn in the judgement panel.
    expect(source('../app/admin/markets/[id]/market-dispute-panel.tsx')).toContain(
      '{action !== null && (\n        <DisputeDecisionDialog\n          action={action}\n          market={market}',
    );
    // And the 판정 오류 사건 panel's dialogs (#144), only while held for their admin.
    expect(source('../app/admin/markets/[id]/market-judgement-incident-panel.tsx')).toContain(
      '{action !== null && (\n        <JudgementIncidentDialog\n          kind={action}\n          market={market}',
    );
    // And the 판정 오류 보상 panel's dialogs (#144 part 2), only while held for their admin.
    expect(source('../app/admin/markets/[id]/market-judgement-compensation-panel.tsx')).toContain(
      '{action !== null && (\n        <JudgementCompensationDialog\n          kind={action}\n          market={market}',
    );
    // And the 판정 지연 기록 section's dialog (#142), drawn in the judgement panel.
    expect(source('../app/admin/markets/[id]/market-judgement-delay-panel.tsx')).toContain(
      '{action !== null && (\n        <JudgementDelayDialog\n          market={market}',
    );
    expect(judgement).toContain(
      'delays={<MarketJudgementDelays market={market} readAt={readAt} />}',
    );
    // An accepted dispute's 정정 등록 opens the panel's correction form, held as the panel's (#176):
    // every action opens through `open`, which holds it (and notes what opened a form, for focus).
    expect(judgement).toContain(
      "<MarketDisputes\n            market={market}\n            blocked={blocked}\n            formOpen={isFormAction(action)}\n            onCorrect={() => open('correct')}\n          />",
    );
    expect(judgement).toContain(
      'const open = (next: JudgementAction) => {\n    if (isFormAction(next)) refocus.opened();\n    setAction(next);\n  };',
    );
    expect(source('../app/admin/settings/admin-release-settings.tsx')).toContain(
      '{editing !== null && <ChangeDialog item={editing} onClose={() => setEditing(null)} />}',
    );
    expect(source('../app/admin/moderation/link-flags/admin-link-flags.tsx')).toContain(
      '{marking !== null && (',
    );
    // And the 정산 다시 시도 dialog (#145), drawn below the 정산 실패 list.
    expect(source('../app/admin/operations/operations-failures.tsx')).toContain(
      '{retrying !== null && (\n        <SettlementRetryDialog market={retrying} onClose={() => setRetrying(null)} />',
    );
    // The refund dialog too, with the reason typed in it.
    expect(source('../app/admin/payments/admin-payments.tsx')).toContain(
      '{refunding !== null && (\n        <RefundDialog payment={payment} action={refunding} onClose={() => setRefunding(null)} />',
    );
  });

  it('draws every form again for each admin, its fields off until that admin is known', () => {
    for (const [file, { keys, fieldsets }] of Object.entries(KEYED)) {
      const text = source(file);
      for (const key of keys) expect(text, `${file}: ${key}`).toContain(key);
      expect(text, file).toContain(
        "import { OperatorFieldset } from '@/components/ui/operator-fieldset';",
      );
      expect(
        text.match(/<OperatorFieldset disabled=\{operatorId === undefined\}>/g) ?? [],
        file,
      ).toHaveLength(fieldsets);
    }
    // A theme notice's form, the new one and the one opened for editing, waits through
    // `submitDisabled` — `operatorId === undefined` at both.
    const theme = source('../app/admin/themes/[id]/admin-theme-detail.tsx');
    expect(theme).toContain('<OperatorFieldset disabled={submitDisabled}>');
    expect(theme.match(/submitDisabled=\{operatorId === undefined\}/g)).toHaveLength(2);
    // 관련 소식's forms (#82) likewise: the add form and the one opened for editing.
    const news = source('../app/admin/markets/[id]/market-news-panel.tsx');
    expect(news).toContain('<OperatorFieldset disabled={submitDisabled}>');
    expect(news.match(/submitDisabled=\{operatorId === undefined\}/g)).toHaveLength(2);
    // The fieldset is a native one: what it holds off is every control inside, the radio items'
    // hidden inputs too, not only the buttons.
    expect(source('../components/ui/operator-fieldset.tsx')).toContain(
      "export const OperatorFieldset = chakra('fieldset', {",
    );
  });

  it('offers to open a held dialog only once `GET /me` has said which admin is on screen', () => {
    // Nothing is held for nobody (`operatorHold`): a button pressed then would open nothing.
    const opens: Readonly<Record<string, readonly string[]>> = {
      '../app/admin/markets/[id]/admin-market-detail.tsx': [
        'disabled={operatorId === undefined}\n                      onClick={() => setUnlinking(row)}',
      ],
      '../app/admin/themes/[id]/admin-theme-detail.tsx': [
        "disabled={operatorId === undefined}\n            onClick={() => setConfirming('unpublish')}",
        'disabled={operatorId === undefined}\n                        onClick={() => setRemoving(row)}',
        'disabled={operatorId === undefined}\n                          onClick={() => setEditing(notice.id)}',
        'disabled={operatorId === undefined}\n                            onClick={() => setHiding(notice)}',
      ],
      '../app/admin/settings/admin-release-settings.tsx': [
        'disabled={operatorId === undefined}\n          onClick={onEdit}',
      ],
      // 관련 소식 (#82): 고치기 and 삭제, off too once the market takes no write (82-7)
      '../app/admin/markets/[id]/market-news-panel.tsx': [
        'disabled={operatorId === undefined || unavailable !== null}\n                            onClick={() => setEditing(item.id)}',
        'disabled={operatorId === undefined || unavailable !== null}\n                            onClick={() => setDeleting(item)}',
      ],
      '../app/admin/categories/admin-categories.tsx': [
        'disabled={operatorId === undefined}\n                  onClick={() => setAddingTo(top.id)}',
        'disabled={operatorId === undefined}\n            onClick={onRename}',
        'disabled={operatorId === undefined}\n              onClick={onHide}',
        'disabled={operatorId === undefined}\n              onClick={onAllow}',
        'disabled={operatorId === undefined}\n            onClick={onScope}',
      ],
      '../app/admin/moderation/link-flags/admin-link-flags.tsx': [
        'disabled={operatorId === undefined}\n            onClick={() => setMarking(true)}',
      ],
      '../app/admin/payments/admin-payments.tsx': [
        'disabled={operatorId === undefined}\n            onClick={() => setRefunding(action)}',
      ],
      // 정산 다시 시도 on each 지급 중 row of 정산 실패 (#145, 145-14)
      '../app/admin/operations/operations-failures.tsx': [
        'disabled={operatorId === undefined}\n                    onClick={() => setRetrying({ id: row.id, title: row.title })}',
      ],
      // 시드 시장 일괄 개장 (ADR-0213): 일괄 준비, and 일괄 승인 — on for the batch's preparer too,
      // one admin preparing and approving (ADR-0227)
      '../app/admin/markets/seed-opening/seed-opening-prepare.tsx': [
        "disabled={\n                operatorId === undefined ||\n                !selected ||\n                !draft.ready ||\n                !settled ||\n                eligible === 0 ||\n                running\n              }\n              onClick={() => {\n                setConfirmation('');\n                setConfirming(true);",
      ],
      '../app/admin/markets/seed-opening/seed-opening-approve.tsx': [
        'disabled={\n                    operatorId === undefined || !draft.ready || rows.length === 0 || running\n                  }\n                  onClick={() => {\n                    if (batchId === null) return;\n                    setPicked(batchId);\n                    setConfirming(batchId);',
      ],
      // The panel is drawn for the admin `MarketReviewPanel` passes in (`useOperatorId`).
      '../app/admin/markets/[id]/market-review-panel.tsx': [
        // 승인 is off too while the version's 자동 검증 has an error (#402, ADR-0224)
        "disabled={\n                      operatorId === undefined ||\n                      waitingForReview ||\n                      validationBlocksApproval(review.validation, market)\n                    }\n                    onClick={() => onOpen('approve')}",
        "disabled={operatorId === undefined}\n                    onClick={() => onOpen('reject')}",
        "disabled={operatorId === undefined}\n                  onClick={() => onOpen('reschedule')}",
        "disabled={operatorId === undefined}\n                onClick={() => onOpen('revert')}",
        '<ReviewPanelBody market={market} readAt={readAt} operatorId={operatorId} onOpen={setDialog} />',
      ],
      // The supplement panel likewise (#80): 승인 and 반려 for any admin, 철회 the requester's alone.
      '../app/admin/markets/[id]/market-supplement-panel.tsx': [
        "disabled={operatorId === undefined}\n                onClick={() => onOpen('request')}",
        "disabled={operatorId === undefined || !approvable}\n          onClick={() => onOpen('approve')}",
        "disabled={operatorId === undefined}\n          onClick={() => onOpen('reject')}",
        "disabled={operatorId === undefined}\n            onClick={() => onOpen('retract')}",
        '<SupplementPanelBody\n        market={market}\n        readAt={readAt}\n        operatorId={operatorId}\n        onOpen={setAction}',
      ],
      // The pause panel likewise (#114).
      '../app/admin/markets/[id]/market-pause-panel.tsx': [
        "disabled={operatorId === undefined}\n          onClick={() => onOpen('offer')}",
        "disabled={operatorId === undefined}\n      onClick={() => onOpen('pause')}",
        "disabled={operatorId === undefined}\n        onClick={() => onOpen('notice')}",
        "disabled={operatorId === undefined}\n        onClick={() => onOpen('decide')}",
        '<PausePanelBody\n          market={market}\n          readAt={readAt}\n          operatorId={operatorId}\n          onOpen={setAction}',
      ],
      // The cancel panel likewise (#20).
      '../app/admin/markets/[id]/market-cancel-panel.tsx': [
        'disabled={operatorId === undefined}\n            onClick={onOpen}',
        "<CancelPanelBody\n          market={market}\n          operatorId={operatorId}\n          onOpen={() => setAction('cancel')}",
      ],
      // The judgement panel likewise (#152): 판정 등록, 판정 정정 (#176) and 승인 off for an admin
      // with an interest in the market (#143), 판정 등록 while the dispute window is undecided too.
      '../app/admin/markets/[id]/market-judgement-panel.tsx': [
        "disabled={operatorId === undefined || blocked || unavailable !== null}\n                  onClick={() => onOpen('register')}",
        "disabled={operatorId === undefined || blocked}\n                onClick={() => onOpen('correct')}",
        "disabled={operatorId === undefined || blocked || !approvable}\n          onClick={() => onOpen('approve')}",
        "disabled={operatorId === undefined}\n            onClick={() => onOpen('reject')}",
        "disabled={operatorId === undefined}\n            onClick={() => onOpen('retract')}",
        '<JudgementPanelBody\n        market={market}\n        readAt={readAt}\n        operatorId={operatorId}\n        blocked={blocked}\n        onOpen={open}',
      ],
      // The 판정 지연 기록 section likewise (#142): 지연 기록 등록 for any admin while the market reads
      // 판정 지연 — the registrant of a waiting judgement included (#173 item 2).
      '../app/admin/markets/[id]/market-judgement-delay-panel.tsx': [
        "disabled={operatorId === undefined || unavailable !== null}\n            onClick={() => onOpen('record')}",
        '<JudgementDelaysBody\n        market={market}\n        readAt={readAt}\n        operatorId={operatorId}\n        onOpen={setAction}',
      ],
    };
    for (const [file, buttons] of Object.entries(opens)) {
      const text = source(file);
      for (const button of buttons) expect(text, `${file}: ${button}`).toContain(button);
    }
  });
});

describe('a notice’s form is drawn for the admin on screen, and what A typed is kept as A’s (owner decision 2026-10-26 17:21 answer 2)', () => {
  /**
   * The reverse order (ADR-0090 결정 4-2): `['me']` turns from A to B in place, before the session
   * does. A notice's write and edit forms are drawn for the admin on screen — keyed by it, with
   * what they send and were refused — so B never gets the form A typed into, its button on; and
   * A's form, going, keeps what A typed in this tab as A's draft for the hour, as the onboarding
   * gate's move keeps it (ADR-0077 decision 8-20), which A opening the screen again takes back:
   * «A의 것으로 1시간 보관». The keep and the store are driven in hooks/use-notices.test.ts and
   * lib/post-drafts.test.ts; e2e admin-writes.spec.ts drives the screen.
   */
  const forms = source('../app/admin/notices/notice-forms.tsx');

  it('draws the new notice’s form, its write and its refusal for each admin', () => {
    expect(forms).toContain(
      '{(accountId) => <NewNoticeForm key={accountId} accountId={accountId} />}',
    );
    // The write, its refusal and its move to the list are the form's, not the screen's.
    expect(forms).toContain(
      'function NewNoticeForm({ accountId }: { accountId: string }) {\n  const router = useRouter();\n  const create = useCreateNotice();\n  const [refusal, setRefusal] = useState<string | undefined>(undefined);',
    );
    expect(forms.match(/= useCreateNotice\(\);/g)).toHaveLength(1);
  });

  it('draws a notice’s edit form for each admin as well as each notice and opening', () => {
    expect(forms).toContain('key={`${notice.data.id}:${String(generation)}:${accountId}`}');
    // The save, its refusal and its conflict are the form's (EditForm's own state).
    expect(forms).toContain(
      'const update = useUpdateNotice();\n  // The notice as the form opened',
    );
  });

  it('keeps what both forms hold as their admin’s when another admin is drawn', () => {
    expect(forms.match(/\n\s+accountId=\{accountId\}\n\s+keepOnAccountTurn\n/g)).toHaveLength(2);
    // The form hands it to the hook that keeps it, and takes back and clears only its account's.
    const form = source('../components/post/post-form.tsx');
    expect(form).toContain('      key: draftKey,\n      accountId,\n      keepOnAccountTurn,\n');
    expect(form).toContain('readSessionPostDraft(draftKey, accountId)');
    expect(form.match(/clearSessionPostDraft\(kept\.key, kept\.accountId\);/g)).toHaveLength(2);
    // The hook keeps it as the form goes with a turn of the tab's account: `['me']` naming
    // another, or — `['me']` emptied by SessionCacheGuard's reset — the session naming another, or
    // the writer after `['me']` did (ADR-0092 결정 10, 8-36, 오너 결정 2026-10-26 21:00 답 1).
    const hook = source('../hooks/use-post-draft.ts');
    expect(hook).toContain('const accountTurned = goesWithAccountTurn(last.accountId, me?.id);');
    expect(hook).toContain('if (accountTurned && last.keepOnAccountTurn !== true) return false;');
  });
});
