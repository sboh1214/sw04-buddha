import { errorEnvelopeSchema, realtimeEventSchema } from '@buddha/shared';
import * as z from 'zod';

/**
 * The API's public and owner-only routes, registered (#113). A public route is one with no
 * SessionGuard: anyone reaches it, signed in or not. An owner-only route has SessionGuard and
 * not AdminGuard: it answers about the session's own account and nobody else's. The admin
 * surface is checked on its own (admin-access.test.ts: SessionGuard then AdminGuard on every
 * /admin route).
 *
 * The routes come from the module graph, not from here: registry.test.ts fails on a public or
 * owner-only route missing below, on a line whose route is gone or changed class, on a field of
 * a documented public answer that PRIVATE_DATA names, on a public path or field naming an
 * excluded feature (EXCLUDED_FEATURES), and on any route's path, owner-only and admin ones too,
 * naming a transfer, an activity reward or a cash-out (EVERY_ROUTE_PATH_FEATURES);
 * private-data.test.ts calls every line for real with another account's private data in the
 * database. A route added tomorrow is refused until it is written
 * here with a reason, and the reason is what a reviewer reads. docs/GUARDS.md has the steps.
 *
 * Keys are `METHOD /path` as the controllers write them, without `/api` and the version.
 *
 * better-auth's routes under /api/auth are registered the same way (AUTH_ROUTES), found from
 * the auth instance, and so is the realtime surface: every Socket.IO gateway by namespace
 * (REALTIME_GATEWAYS) and every place the API sends on a socket with the schema of what it
 * sends (REALTIME_EMITS), both found by registry.test.ts from the module graph and the sources;
 * the event types themselves are REALTIME_EVENT_REGISTRY's (@buddha/shared).
 */

export interface RegisteredRoute {
  /** Why it may be public, or whose data it answers about. */
  readonly reason: string;
  /**
   * Kept paid-Coin code (D9, ADR-0049): PaidCoinSalesGuard runs first and answers 404 while
   * PAID_COIN_SALES_ENABLED is false. Only such a route may name paid purchase in public.
   */
  readonly preservedPaid?: true;
  /** Left out of the OpenAPI document (`@ApiExcludeController`); docs/API.md describes it. */
  readonly undocumented?: true;
  /**
   * Open to accounts that have done the onboarding only (OnboardedGuard, #58: ADR-0069 decision 1
   * #57-8 keeps writes, likes, reports, proposals and orders from the rest). registry.test.ts holds
   * this flag and the guard to each other, so a route that should carry the check says so here and
   * a reviewer sees it.
   */
  readonly onboarded?: true;
  /**
   * A public route that shows a person (ADR-0069 decision 5, owner decision 2026-10-18 on ADR-0057
   * 결과 5-1): why it must, and that it shows only the author's public id, nickname, image and
   * 운영자 mark. private-data.test.ts lets the nickname and the public id of account A through on
   * this route alone; A's account id, email and every other value of A stay forbidden on it as
   * everywhere, and every other public route may show no person at all.
   */
  readonly showsPerson?: string;
}

export const PUBLIC_ROUTES: Readonly<Record<string, RegisteredRoute>> = {
  'POST /auth/register': {
    reason:
      '이메일 가입 시작(ADR-0024): 받은 주소로 확인 메일만 보내고 상태 하나를 돌려준다. 주소가 이미 있는지도 알리지 않는다.',
  },
  'GET /markets': {
    reason:
      '시장 탐색과 검색(PLAN 7.1 공개 조회, ADR-0061 결정 1의 18 검색 공개): 초안·검수 중이 아닌 시장(사용자에게 공개하는 모든 상태, ADR-0093 결정 1 12항)의 공개 정보와 집계(시장가격과 그 체결의 서버 시각, 누적 거래량·체결 수·사용자 참여자 수 — 사람 계정만 센 수, #121, ADR-0116), 모든 공개 시장의 예정 개장 시각(#61, ADR-0136 — 개장 뒤에도 고정, #22 전 시장은 null, 공개 상세가 이미 싣는 값. 카드는 개장 예정일 때만 그린다, ADR-0098 결과 5, ADR-0135 결정 2 A3). 검색어는 부른 사람의 것이고 여기서 기록하지 않는다(ADR-0066). `ids`(#300, ADR-0147)는 이름 댄 시장(최대 50)을 같은 공개 상태와 같은 칸으로만 읽는다 — 초안·검수 중·없는 id는 똑같이 빠지고, 부른 사람이 무엇을 보유하는지는 기록하지 않는다',
  },
  'GET /markets/:idOrSlug': {
    reason:
      '시장 상세(PLAN 7.1 공개 조회): 규칙·출처·상태·시장가격과 그 체결의 서버 시각·24시간 전 시장가격(#121, ADR-0116: 변화량의 기준, 그때까지 체결이 없으면 null)과 집계(누적 거래량·체결 수·사람 계정만 센 참여자 수), 현재 규칙 버전과 보충 이력(버전마다 전문·바뀐 항목·사유·시각, 관리자 신원과 정산 영향 검토 없이 — #80, ADR-0101), 현재 판정 버전과 그 이의 기한·지금 판정 이의를 받는지·이의 검토 중인지(#175, ADR-0104: 기한과 접수 링크는 비로그인에게도 보인다, #173 6항. 제출자·본문은 싣지 않는다), 판정 지연이면 운영자의 지금 판정 지연 기록의 지연 사유·다음 검토 시각과 그 시각이 지났는지(#142, ADR-0106: 기록한 관리자·기록 시각은 싣지 않는다, #173 13항), 공개 판정 기록(#24, ADR-0107: 승인된 모든 판정 버전의 결과·출처·증거·확인 내용·무효 및 정정 사유, 중단 이력의 사유·공개 시각·검토 결과, 현재와 이전 지연 기록, 버전별 이의 수·상태와 인정/기각 사유 이력, 취소 사유·시각, 지급 지연 여부, 확인된 판정 오류 사건의 판정 정정 — 정정된 결과·원래 결과와 그 판정 버전·확인 시각·오류 내용·근거 링크·수집 시각(#144, ADR-0165, #173 13항)과 그 보상의 상태(준비 중·대상 없음·승인 대기·지급 완료)·대상 계정 수·지급한 계정 수·지급한 Coin 총액(#144, ADR-0166, 144-6·144-15: 대상이 한 계정이면 총액이 그 계정의 금액과 같다 — 144-6이 건수·총액 공개로 받아들였다). 관리자 신원·신청/승인/반려 사유·미승인 판정과 이의 제출자·본문·내부 장애 내용·대기·기각·철회된 판정 오류 사건과 그 검토 사유·보상 대상 계정·닉네임·계정별 금액·회원에게 보일 사유는 제외)',
  },
  'GET /markets/:id/fills': {
    reason:
      "최근 체결(N01 §5; ADR-0107 결정 6 '남은 것'의 #60 3·6·17·20항, #121, ADR-0116): 체결마다 계약·체결가·YES 기준 값·수량·금액·서버 시각만, 익명으로. 계정·주문 id·테이커 방향·계정 유형·봇 구분은 싣지 않는다(쌍 발행도 한 행)",
  },
  'GET /markets/:id/book': {
    reason:
      "공개 호가(#179, ADR-0114; N02 §2·§5, ADR-0107 결정 1 #177 4항·결정 5 '#179·#119'): YES·NO 계약마다 매도 쪽(직접 매도와 반대 결과 매수의 환산 공급을 가격대마다 한 수량으로 합친 것)과 매수 쪽(직접 매수만)의 모든 가격대의 가격과 합산 수량, 최우선 호가와 '호가 없음'(null)만. 원주문 하나는 한 번만 센다. 주문·계정·계정 유형·봇 구분·가격대의 주문 수는 싣지 않는다. 거래 중이 아닌 시장은 빈 호가와 그 까닭(개장 전·일시 중단·마감) — 원장 장애로 잠긴 주문을 거래할 수 있는 것처럼 보이지 않게",
  },
  'POST /markets/:id/quote': {
    reason:
      "비로그인 견적(#179, ADR-0114; ADR-0107 결정 4 #179 '비로그인 견적'·결정 3 '주문 접수'): 공개 호가와 시장의 가격 보호 폭만으로 접수와 같은 시장 확인·가격 한도·매칭을 돌린 합계 — 최대 매수 단가·최소 매도 단가, 바로 체결될 수량·Coin, 남는 수량이나 쓰지 않을 금액, 매수의 최대 지출, 수수료 0, 멈춘 까닭, 끝 상태와 사유. 체결 행·상대 주문·기준 호가·폭은 싣지 않는다. 세션·개인 데이터를 읽지 않고 주문·잠금·요청 ID를 만들지 않으며 주문 접수 설정(order.accepting)을 읽지 않는다. 주소 버킷만(주문 속도 제한 아님)",
  },
  'GET /markets/:id/ticks': {
    reason:
      '시장가격 흐름(N02 §5 차트; #121, ADR-0116): 체결마다의 YES 기준 가격과 서버 시각(개장 설정·판정은 점이 아니다). 체결한 계정·주문은 싣지 않는다. 마감 뒤 `to`를 주지 않은 창의 끝은 실제 거래 종료 시각(거래 마감 시각, 조기 마감은 공개 판정 기록의 일시 중단 종료 시각; #64, ADR-0139)이고, `asOf`는 답을 읽은 서버 시각이다(닫힌 창은 `asOf > to`). 조기 마감의 사유·승인자는 싣지 않는다',
  },
  'GET /markets/:id/suggestions': {
    reason:
      '상세의 관련 시장(#445, M15-D4)은 같은 공개 대표 주제의 다른 시장을 거래 중인 시장부터 세 개까지 보여 준다. 공개 대표 주제가 없으면 운영자 연결을 쓴다. 취소와 무효 결과를 제외하고 공개 시장 목록과 같은 항목만 싣는다.',
  },
  'GET /markets/:id/related': {
    reason:
      '상세의 관련 시장(#65, ADR-0061 결정 1의 18·19, ADR-0068): 운영자가 이 시장과 연결한 시장의 공개 정보와 집계(목록과 같은 항목), 취소를 뺀 공개 상태(개장 예정·거래 중·거래 일시 중단·거래 마감·잠정 결과·결과 확정·지급 중·지급 완료)이면서 결과(판정 오류 사건이 확인된 시장은 정정된 결과, #144 144-5)가 무효(VOID)가 아닌 것만(ADR-0093 결정 3의 #174 행). 연결한 운영자와 시각은 싣지 않는다',
  },
  'GET /markets/:id/news': {
    reason:
      '상세의 관련 소식(#82, N05 §3, ADR-0061 결정 1의 18, ADR-0184): 운영자가 이 시장에 넣은 소식마다 제목·출처 이름·원문 링크·게시 시각만, 게시 시각 최신순으로 모두. 모든 공개 상태의 시장(개장 예정·거래 중·거래 일시 중단·거래 마감·잠정 결과·결과 확정·지급 중·지급 완료·취소, 결과가 무효인 시장도 — 82-7 표시는 늘 한다). 초안·검수 중과 없는 시장은 404. 넣거나 고치거나 삭제한 운영자와 그 시각, 넣은 시각·고친 시각, 삭제한 소식과 고치기 전 내용은 싣지 않는다',
  },
  'GET /markets/:id/posts': {
    reason:
      '시장 상세의 토론(#47, N02 §2 비로그인의 공개 토론 열람, N05 §3 종료 시장도, ADR-0069 결정 4 #47): 이 시장의 근거 글을 커뮤니티 목록과 같은 카드로 최신순 페이지마다, 지우거나 숨긴 글은 빼고, 그 목록 전체의 글 수(`meta.total`). 모든 공개 상태의 시장(개장 예정·거래 일시 중단·취소 포함, ADR-0093 결정 3. 초안·검수 중과 없는 시장은 404). 작성자의 보유·주문·잔액은 싣지 않는다(N05 §2)',
    showsPerson:
      '근거 글의 작성자 표기(N05 §2, ADR-0069 결정 2 #45-9·결정 3 #37-3·#37-6·결정 5, 커뮤니티 목록과 같다): 작성자의 공개 id·지금 닉네임·이미지·운영자 표시만. 계정 id는 싣지 않는다',
  },
  'GET /posts': {
    reason:
      '커뮤니티 목록(#46, N05 §2 비로그인 열람, ADR-0069 결정 2 #45-7): 모든 시장의 근거 글을 최신순으로, 지우거나 숨긴 글은 빼고, 시장·카테고리 필터와 제목·본문 검색. 카드마다 제목·본문 앞부분·첫 이미지·작성 시각·수정 표시·시장(제목·상태·카테고리)(공개되지 않은 시장 — 개장 예정에서 초안으로 되돌린 것 — 이면 null, ADR-0099)·댓글 수(#48: 지우거나 숨기지 않은 댓글·대댓글)·좋아요 수(#49: 수만, 누른 사람과 보는 사람이 눌렀는지는 싣지 않는다)와 작성자. 작성자의 보유·주문·잔액은 싣지 않는다(N05 §2)',
    showsPerson:
      '근거 글의 작성자 표기(N05 §2, ADR-0069 결정 2 #45-9·결정 3 #37-3·#37-6·결정 5): 작성자의 공개 id·지금 닉네임·이미지·운영자 표시만. 계정 id는 싣지 않는다',
  },
  'GET /posts/:postId': {
    reason:
      '근거 글 화면(#46, N05 §2 비로그인 열람): 제목·본문(허용 목록의 서식, 이미지는 미디어 id)·작성 시각·수정 표시·시장(공개되지 않은 시장 — 개장 예정에서 초안으로 되돌린 것 — 이면 null, ADR-0099)·댓글 수(#48)·좋아요 수(#49: 수만, 누른 사람과 보는 사람이 눌렀는지는 싣지 않는다)와 작성자. 숨긴 글과 댓글이 달린 지운 글은 자리표시(시장과 댓글 수만, 좋아요 수는 없다)이고, 아래가 없는 지운 글은 없는 글처럼 404다(ADR-0069 결정 2 #45-5). 운영자만 보는 이전 내용·지운 원문은 싣지 않는다',
    showsPerson:
      '근거 글의 작성자 표기(N05 §2, ADR-0069 결정 2 #45-9·결정 3 #37-3·#37-6·결정 5): 작성자의 공개 id·지금 닉네임·이미지·운영자 표시만. 자리표시에는 작성자가 없다. 계정 id는 싣지 않는다',
  },
  'GET /posts/:postId/comments': {
    reason:
      '근거 글의 댓글·대댓글(#48, N05 §2 비로그인 열람, ADR-0069 결정 2 #45-2·#45-5): 댓글을 작성 순으로 20개까지 페이지마다, 댓글마다 그 아래 대댓글을 작성 순으로 처음 50개와 나머지의 커서(오너 결정 2026-10-21, ADR-0074). 본문(평문)·작성 시각·수정 표시·좋아요 수(#49: 수만, 누른 사람과 보는 사람이 눌렀는지는 싣지 않는다)와 작성자. 대댓글이 달린 지운 댓글과 숨긴 댓글은 자리표시(id만)이고, 그 밖의 지운 댓글은 싣지 않는다. 운영자만 보는 이전 내용·지운 원문은 싣지 않고, 작성자의 보유·주문·잔액도 싣지 않는다(N05 §2). 아래가 없는 지운 글은 404',
    showsPerson:
      '댓글·대댓글의 작성자 표기(N05 §2, ADR-0069 결정 2 #45-9·결정 3 #37-3·#37-6·결정 5, 글과 같다): 작성자의 공개 id·지금 닉네임·이미지·운영자 표시만. 자리표시에는 작성자가 없다. 계정 id는 싣지 않는다',
  },
  'GET /comments/:commentId/replies': {
    reason:
      "댓글의 대댓글 더 보기(#48, N05 §2 비로그인 열람, 오너 결정 2026-10-21 '답글 더 보기', ADR-0074): 한 댓글의 대댓글을 작성 순으로 커서 뒤 50개씩. 본문(평문)·작성 시각·수정 표시·좋아요 수(#49: 수만, 누른 사람과 보는 사람이 눌렀는지는 싣지 않는다)와 작성자. 숨긴 대댓글은 자리표시(id만)이고 지운 대댓글은 싣지 않는다. 운영자만 보는 이전 내용·지운 원문, 작성자의 보유·주문·잔액은 싣지 않는다(N05 §2). 없는 댓글·대댓글·아래가 없는 지운 댓글은 404",
    showsPerson:
      '대댓글의 작성자 표기(N05 §2, ADR-0069 결정 2 #45-9·결정 3 #37-3·#37-6·결정 5, 댓글 목록과 같다): 작성자의 공개 id·지금 닉네임·이미지·운영자 표시만. 자리표시에는 작성자가 없다. 계정 id는 싣지 않는다',
  },
  'GET /profiles/:publicId': {
    reason:
      '공개 프로필(#41, ADR-0069 결정 3 #37-1: 비로그인 열람, 검색 엔진 노출은 웹이 막는다): 공개 항목만 — 닉네임(지금 것, 이전 닉네임은 없다)·이미지·운영자 표시·소개(평문)·고른 관심 카테고리·가입 연·월(한국 시간, 그보다 자세한 시각은 없다)과 지우거나 숨기지 않은 글·댓글 수와 그것들이 받은 좋아요 합계(#37-4, 그 회원이 스스로 누른 것은 빼고, 수만이고 누른 사람은 싣지 않는다). 잔액·주문·보유·체결·손익·관심 시장·제안·본인확인·제재·연락처는 싣지 않는다(#37-8·#37-11~13). 없는 공개 id와 탈퇴한 계정은 404(#37-16)',
    showsPerson:
      '공개 프로필의 주인(ADR-0069 결정 3 #37-2·#37-3·#37-6·#37-7·결정 5): 그 사람의 공개 id·지금 닉네임·이미지·운영자 표시만, 글의 작성자 표기와 같은 얼굴로. 계정 id는 싣지 않는다',
  },
  'GET /profiles/:publicId/posts': {
    reason:
      '공개 프로필의 글 탭(#51, ADR-0069 결정 3 #37-1: 비로그인 열람, #37-14): 그 회원의 근거 글을 최신순으로, 커뮤니티 목록과 같은 카드(제목·본문 앞부분·첫 이미지·작성 시각·수정 표시·시장(제목·상태·카테고리)(공개되지 않은 시장 — 개장 예정에서 초안으로 되돌린 것 — 이면 null, ADR-0099)·댓글 수·좋아요 수 — 수만이고 누른 사람은 싣지 않는다, #49)로. 지우거나 숨긴 글은 빼고, 종료·취소·무효 시장의 글과 제재 중인 사람의 글은 넣는다(#37-14, 프로필의 글 수와 같은 규칙 — 목록은 제재를 읽지 않는다). 작성자의 보유·주문·잔액·손익은 싣지 않는다(N04 §2, N05 §2). 없는 공개 id와 탈퇴한 계정은 프로필처럼 404(#37-16)',
    showsPerson:
      '프로필의 글의 작성자 표기(ADR-0069 결정 3 #37-3·#37-6·결정 5, 커뮤니티 카드와 같다): 그 회원의 공개 id·지금 닉네임·이미지·운영자 표시만. 계정 id는 싣지 않는다',
  },
  'GET /profiles/:publicId/comments': {
    reason:
      '공개 프로필의 댓글 탭(#51, ADR-0069 결정 3 #37-1·#37-14): 그 회원의 댓글·대댓글을 최신순으로, 본문(평문)·작성 시각·수정 표시·좋아요 수(수만, #49)와 그 댓글이 달린 글(공개된 글은 제목과 본문 앞부분, 지운 글의 자리표시와 숨긴 글은 id만)과 그 글의 시장(공개되지 않은 시장 — 개장 예정에서 초안으로 되돌린 것 — 이면 null, ADR-0099). 지우거나 숨긴 댓글은 빼고, 숨긴 글이나 자리표시로 남은 지운 글 아래의 댓글, 종료·취소·무효 시장의 댓글과 제재 중인 사람의 댓글은 넣는다(#37-14, 프로필의 댓글 수와 같은 규칙). 작성자의 보유·주문·잔액·손익은 싣지 않는다(N04 §2, N05 §2). 없는 공개 id와 탈퇴한 계정은 404(#37-16)',
    showsPerson:
      '프로필의 댓글의 작성자 표기(ADR-0069 결정 3 #37-3·#37-6·결정 5, 글의 댓글과 같다): 그 회원의 공개 id·지금 닉네임·이미지·운영자 표시만. 계정 id는 싣지 않는다',
  },
  'GET /media/:mediaId': {
    reason:
      '근거 글과 운영 공지의 이미지(#46·#138, ADR-0069 결정 2 #45-3·결정 4 #138)와 프로필 이미지(#141, 결정 3 #37-6: 공개 프로필과 작성자 표기에 보인다): 지우거나 숨기지 않은 글의 지금 본문과 고정한 공지의 지금 본문에 있는 이미지와, 회원이 지금 프로필 이미지로 둔 이미지의 바이트만(서버가 EXIF를 지우고 다시 인코딩한 것). 그 밖의 이미지(어느 글·공지도 쓰지 않은 업로드, 수정으로 뺀 이미지, 지우거나 숨긴 글의 이미지, 고정하지 않았거나 고정을 푼 공지의 이미지 — 오너 결정 2026-10-21, 운영자가 내려 운영자만 보게 남긴 프로필 이미지)는 404이고, 올린 계정은 싣지 않는다',
  },
  'GET /notices': {
    reason:
      '커뮤니티 목록 위의 고정 공지(#138, ADR-0069 결정 2 #45-8, 비로그인 열람): 지금 고정한 공지(최대 3개)의 제목·작성 시각·수정 표시만, 최근에 고정한 것부터. 공지는 운영팀의 것으로 보이고(웹이 쓴다) 쓰거나 고정한 운영자와 운영 기록은 싣지 않는다',
  },
  'GET /notices/:noticeId': {
    reason:
      '운영 공지 화면(#138, 비로그인 열람): 고정한 공지의 제목·본문(근거 글과 같은 허용 목록의 서식, 이미지는 미디어 id)·작성 시각·수정 표시. 고정하지 않았거나 고정을 푼 공지는 없는 공지처럼 404다(오너 결정 2026-10-21). 쓴 운영자·운영 기록·운영자만 보는 이전 내용은 싣지 않는다',
  },
  'GET /markets/:id/themes': {
    reason:
      '상세의 소속 테마 링크(#81, ADR-0069 결정 4의 #81 들어오는 길): 이 시장을 넣은 공개 테마의 주소·이름·진행 기간·예정/진행 중/종료만. 공개하지 않은 테마와 만든·넣은 운영자는 싣지 않는다',
  },
  'GET /categories': {
    reason: '시장 탐색의 카테고리(PLAN 7.1 공개 조회)',
  },
  'GET /themes': {
    reason:
      '공개 테마 목록과 탐색 홈의 진행 중 테마(#81, ADR-0069 결정 4, 비로그인도 본다): 공개한 테마의 주소·이름·진행 기간·예정/진행 중/종료만. 만든·공개한 운영자와 시각은 싣지 않는다',
  },
  'GET /home-markets': {
    reason:
      '홈 시장 영역(#456, M15-D28). 전체의 주요 이슈, 해당 범위의 마감 임박과 최근 정산을 공개 카드로만 담는다. 개인화와 관리자 정보는 없다.',
  },
  'GET /featured-markets': {
    reason:
      '주요 이슈(#455, ADR-0260)는 거래 중인 운영 추천의 자리 순으로 공개 카드 최대 세 개를 보여 준다. 편성 관리자와 기록 식별자는 제외한다.',
  },
  'GET /featured-themes': {
    reason:
      '추천 주제(#409, ADR-0230, M15-D3 홈 추천 주제 순서는 관리자가 정함, 비로그인도 본다): 관리자가 정한 순서의 공개한 테마 가운데 공개 시장이 있는 것의 주소·이름·진행 기간(없으면 null)·예정/진행 중/종료만. 순서를 정한 운영자와 시각은 싣지 않는다',
  },
  'GET /themes/:idOrSlug': {
    reason:
      '주제 소개 페이지(#81, #445, N05 §7)는 공개한 주제의 주소·이름·소개·진행 기간·상태와 공개 시장 수, 숨기지 않은 공지의 제목·본문·시각을 보여 준다. 공지를 쓴 운영자는 싣지 않는다. 비공개 주제는 404로 답한다.',
  },
  'GET /themes/:id/markets': {
    reason:
      '테마의 연결 시장(#81, ADR-0069 결정 4의 편성 규칙): 초안·검수 중을 뺀 연결 시장(취소와 무효 결과 포함, 오너 결정 2026-10-19와 ADR-0093 결정 3)의 공개 정보와 집계(목록과 같은 항목). 넣은 운영자와 시각은 싣지 않는다',
  },
  'GET /themes/:id/results': {
    reason:
      '테마의 결과 목록(#81, ADR-0069 결정 4의 결과 목록): 결과가 확정된(결과 확정·지급 중·지급 완료, 잠정 결과는 빼고) 연결 시장의 제목과 결과(YES·NO·무효 — 판정 오류 사건이 확인된 시장은 정정된 결과와 정정 표시, #144 144-5·144-19)와 확정 시각만. 사용자별 성과·손익·순위는 없다',
  },
  'GET /charge-packages': {
    reason: '보존한 충전 상품 목록(D9, ADR-0049): 유료 Coin 판매를 끈 동안 404',
    preservedPaid: true,
  },
  'GET /payments/provider': {
    reason: '보존한 결제 수단 안내(D9, ADR-0049): 유료 Coin 판매를 끈 동안 404',
    preservedPaid: true,
  },
  'GET /health': {
    reason:
      '배포·관제의 준비 상태 확인(ADR-0015): 의존성별 ok/error와 걸린 시간·가동 시간만, 오류 문구 없이',
    undocumented: true,
  },
  'GET /health/live': {
    reason: '배포·관제의 생존 확인(ADR-0015): 가동 시간만',
    undocumented: true,
  },
};

export const OWNER_ROUTES: Readonly<Record<string, RegisteredRoute>> = {
  'GET /me': {
    reason:
      '본인 계정: 이메일·프로필·잔액·로그인 수단과 본인확인 기록(확인한 휴대전화·실명·확인 시각, ADR-0070), 시작 Coin의 지급 대기·지급(금액·시각, ADR-0071)과 그 번호로는 받을 수 없는지(#58), 온보딩의 단계와 항목마다의 가장 새 동의(항목·판·동의 여부·시각, 접속 주소와 브라우저는 싣지 않는다)·다음 닉네임 변경 가능 시각·관심 카테고리(#58), 공개 프로필의 소개(#41), 거절로 끝나지 않은 주문이 하나라도 있는지(첫 주문 안내, #59, ADR-0154)(N04 §2)',
  },
  'PATCH /me': {
    reason:
      '본인 닉네임 변경(#58, ADR-0069 결정 1 #57-6): 세션 계정의 닉네임만 규칙과 30일 간격대로 바꾸고 비운 닉네임을 다른 계정에 30일 막는다. 온보딩을 마친 계정만이다 — 첫 닉네임은 닉네임 단계가 정하고, 재동의가 남은 계정은 다시 동의한 뒤에 바꾼다(오너 결정 2026-10-22 답 1, ADR-0078). 공개 프로필 항목이라 작성 제한·계정 제한 중에는 바꾸지 않는다(#41, #37-9). 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /me/consents': {
    reason:
      '본인 약관 동의(#58, ADR-0069 결정 1 #57-5): 세션 계정의 동의 단계가 묻는 항목(재동의면 서지 않게 된 항목만)과 MY 설정의 마케팅 정보 수신 켜고 끄기를 지금 판으로 기록하고(동의 시각·접속 주소·브라우저 정보를 함께 남긴다) 본인 계정을 돌려준다. 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/onboarding/nickname': {
    reason:
      '본인 온보딩의 닉네임 설정(#58, ADR-0069 결정 1 #57-6): 약관 동의와 본인확인을 마친 세션 계정의 닉네임을 확정하고 그 계정의 시작 Coin을 지급하거나 대기시킨다(#70). 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/onboarding/interests': {
    reason:
      '본인 온보딩의 관심 카테고리 단계(#58, ADR-0069 결정 1 #57-7): 세션 계정의 고르기·건너뛰기를 받는다. 화면은 계정이 시작 Coin 안내나 관심 카테고리 화면을 답하지 않고 떠날 때도(로그아웃은 세션을 끝내기 전에) 건너뛰기를 보내고, 서버는 그것을 그 단계의 답으로 남긴다(오너 결정 2026-10-21 2차 답 2, 닿지 않는 때는 ADR-0078 7-23). 단계에 아직 답하지 않았고 닉네임 단계 뒤 24시간 안이면 그 첫 답이고 온보딩을 마친 계정만이며(서비스가 트랜잭션 안에서 묻는다, OnboardedGuard 없음), 공개 프로필 항목이지만 처음 고르는 것이라 작성 제한·계정 제한 중에도 받는다(오너 결정 2026-10-21 답 4). 24시간이 지났으면 고르기는 MY 설정의 변경과 같고(제재 중 거절) 건너뛰기는 그 단계를 건너뛴 것으로 남긴다(온보딩을 마친 계정만, 오너 결정 2026-10-21 3차 답 1). 답한 뒤에는 건너뛰기는 아무것도 바꾸지 않고 고르기는 MY 설정의 변경과 같다. 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'PUT /me/interest-categories': {
    reason:
      '본인 관심 카테고리의 MY 설정 수정(#41): 세션 계정의 관심 카테고리만 바꾼다. 온보딩 단계의 첫 답이 되지 않는다 — 온보딩 화면을 떠난 계정은 그 단계를 건너뛰었으므로 여기서 처음 고르는 것도 변경이다(오너 결정 2026-10-21 2차 답 2). 새 카테고리를 더하는 것은 온보딩을 마친 계정만이고, 고른 것을 빼기만 하는 것은 로그인만 본다(재동의만 남은 계정도, 오너 결정 2026-10-21 답 2) — 그래서 OnboardedGuard 대신 서비스가 트랜잭션 안에서 묻는다. 공개 프로필 항목이라 작성 제한·계정 제한 중에는 빼기만 받는다(#37-9, 결정 7). 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /posts': {
    reason:
      '근거 글 쓰기(#46, ADR-0069 결정 2 #45-1·#45-3·#45-6): 온보딩을 마친 세션 계정이 공개 상태(개장 예정·거래 일시 중단·취소 포함)의 시장 하나에 제목(선택)과 서식 있는 본문을 쓴다. 본문의 이미지는 세션 계정이 올린 것만 받는다. 보유·주문·확률은 받지도 붙이지도 않는다(N05 §2). 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'PUT /posts/:postId': {
    reason:
      '근거 글 고치기(#46, ADR-0069 결정 2 #45-4): 세션 계정이 쓴 글의 제목·본문만 바꾸고(시장은 못 바꾼다) 이전 내용을 운영자 전용 이력에 남긴다. 다른 계정의 글은 403, 숨긴 글은 409. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /posts/:postId/delete': {
    reason:
      '근거 글 지우기(#46, ADR-0069 결정 2 #45-5): 세션 계정이 쓴 글만 지운다(원문은 운영자만 보게 남는다). 다른 계정의 글은 403. 로그인만 보고 온보딩·재동의는 보지 않는다(오너 결정 2026-10-19, ADR-0073). 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /posts/:postId/comments': {
    reason:
      '댓글·대댓글 쓰기(#48, ADR-0069 결정 2 #45-2·#45-3·#45-5): 온보딩을 마친 세션 계정이 글에 평문 댓글을, 또는 댓글 아래 대댓글을 쓴다(대댓글에 답하면 그 대댓글의 댓글 아래). 숨기거나 지운 글·댓글에는 받지 않는다(409). 보유·주문·확률은 받지도 붙이지도 않는다(N05 §2). 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'PUT /comments/:commentId': {
    reason:
      '댓글 고치기(#48, ADR-0069 결정 2 #45-4): 세션 계정이 쓴 댓글·대댓글의 본문만 바꾸고 이전 내용을 운영자 전용 이력에 남긴다. 다른 계정의 댓글은 403, 숨긴 댓글은 409. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /comments/:commentId/delete': {
    reason:
      '댓글 지우기(#48, ADR-0069 결정 2 #45-5·#45-12): 세션 계정이 쓴 댓글·대댓글만 지운다(원문은 운영자만 보게 남는다). 로그인만 본다 — 자기 글의 삭제는 온보딩·제재와 상관없이 열려 있다. 다른 계정의 댓글은 403. 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'PUT /posts/:postId/like': {
    reason:
      '근거 글 좋아요·취소(#49, ADR-0069 결정 4): 온보딩을 마친 세션 계정의 좋아요 하나만 쓰거나 지운다(본인확인한 번호마다·계정마다 한 번, 결정 7). 자기 글도 받고, 지운 글의 자리표시와 숨긴 글은 받지 않는다(409). 답은 세션 계정이 눌렀는지와 그 글의 좋아요 수뿐이고 누른 사람은 싣지 않는다. Coin·원장·점수·알림을 만들지 않는다. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'PUT /comments/:commentId/like': {
    reason:
      '댓글·대댓글 좋아요·취소(#49, ADR-0069 결정 4): 글의 좋아요와 같다 — 온보딩을 마친 세션 계정의 좋아요 하나만, 지운 댓글의 자리표시와 숨긴 댓글은 받지 않는다(409). 답은 세션 계정이 눌렀는지와 그 댓글의 좋아요 수뿐이다. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'GET /me/likes/posts/:postId': {
    reason:
      '본인이 한 글 화면에서 누른 좋아요(#49, ADR-0069 결정 4: 본인은 자기가 눌렀는지 본다): 세션 계정(이나 그 본인확인한 번호)이 그 글과 그 아래 댓글·대댓글 가운데 무엇을 눌렀는지만. 수와 다른 사람의 좋아요는 없다',
  },
  'GET /me/posts': {
    reason:
      '본인 MY 내 글의 글 탭(#51, ADR-0069 결정 4 #51: 필터 없이 최신순, 결정 2 #45-5): 세션 계정이 쓴 근거 글을 커뮤니티 카드로. 운영자가 숨긴 글도 넣고 숨김 표시와 그 사유(#50의 숨김이 기록한 신고 사유 하나와 운영자 설명)를 붙이며, 지운 글은 넣지 않는다. 숨긴 사람·신고자는 싣지 않는다(#45-13)',
  },
  'GET /me/comments': {
    reason:
      '본인 MY 내 글의 댓글 탭(#51, ADR-0069 결정 4 #51, 결정 2 #45-5): 세션 계정이 쓴 댓글·대댓글을 최신순으로, 그 댓글이 달린 글(공개된 글은 제목과 본문 앞부분, 자리표시는 id만)과 시장(공개되지 않은 시장 — 개장 예정에서 초안으로 되돌린 것 — 이면 null, ADR-0099)과 함께. 운영자가 숨긴 댓글도 넣고 숨김 표시와 그 사유를 붙이며, 지운 댓글은 넣지 않는다. 숨긴 사람·신고자는 싣지 않는다(#45-13)',
  },
  'POST /posts/:postId/reports': {
    reason:
      '근거 글 신고(#50, ADR-0069 결정 2 #45-10·#45-15·결정 7): 온보딩을 마친 세션 계정이 다른 회원의 글 하나를 사유 하나(기타는 설명 필수)로 신고하고, 그 신고를 본인 목록의 모양으로 돌려받는다. 자기 글·지운 글의 자리표시·숨긴 글은 받지 않고(409), 같은 사람(본인확인한 번호)의 처리 전 신고가 있으면 받지 않으며(409), 같은 사람의 지난 24시간 20건을 넘으면 받지 않는다(429, 운영자 예외). 신고는 무엇도 숨기지 않는다. 신고당한 회원·신고 수는 답에 없다. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /comments/:commentId/reports': {
    reason:
      '댓글·대댓글 신고(#50, ADR-0069 결정 2 #45-10): 글의 신고와 같다 — 온보딩을 마친 세션 계정이 다른 회원의 댓글 하나를 사유 하나로 신고하고 본인 목록의 모양으로 돌려받는다. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /profiles/:publicId/reports': {
    reason:
      '프로필 신고(#50, ADR-0069 결정 3 #37-10: 글과 같은 사유 목록): 온보딩을 마친 세션 계정이 다른 회원의 공개 프로필(닉네임·이미지·소개)을 신고하고 본인 목록의 모양으로 돌려받는다. 없는 공개 id와 탈퇴한 계정은 프로필처럼 404. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'GET /me/reports': {
    reason:
      '본인이 낸 신고와 그 처리 결과(#50, ADR-0069 결정 2 #45-13, 결정 4 #50): 세션 계정이 낸 신고만 최신순으로 — 대상(공개가 지금 보는 대로: 공개된 글·댓글은 제목·앞부분, 자리표시는 id만, 프로필은 공개 얼굴), 사유·설명, 접수 시각, 결과(접수·조치함·기각)와 처리 시각. 어떤 조치였는지와 처리한 운영자는 싣지 않는다',
  },
  'GET /me/moderation/actions': {
    reason:
      '본인이 받은 운영 조치(#50, ADR-0069 결정 2 #45-13: 조치 종류·사유·기간·이의 방법, 결정 4 #50): 세션 계정에 내려진 조치만 최신순으로 — 종류, 사유(신고 사유 하나와 운영자 설명), 무엇에 대한 것인지(본인의 글·댓글은 제목·앞부분, 지운 것은 id만), 끝나는 시각(제한의 것, #185·#139)과 취소 시각. 신고·신고자와 처리한 운영자는 싣지 않는다(#45-13). 공개 응답에는 어느 조치도 싣지 않는다(내부 위험 플래그, #45-12)',
  },
  'GET /me/moderation/restriction': {
    reason:
      '본인에게 지금 서 있는 작성 제한(#185, ADR-0069 결정 4 #50: 진행 중인 제재의 안내 띠): 세션 계정의 것만 — 제한의 종류와 끝나는 시각(무기한은 null, 여럿이면 거절이 말하는 그 끝 — 무기한이 먼저, 아니면 가장 늦은 끝), 없으면 null. 사유·조치한 운영자·신고는 싣지 않는다(#45-13). 공개 응답에는 싣지 않는다(내부 위험 플래그, #45-12)',
  },
  'POST /media/images': {
    reason:
      '근거 글 이미지 올리기(#46, ADR-0069 결정 2 #45-3): 온보딩을 마친 세션 계정이 보낸 파일을 내용으로 검사하고 EXIF를 지우고 줄여 비공개 저장소에 두며, 그 이미지의 id·형식·크기만 돌려준다. 파일이 본문이라 쿼리의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'PUT /me/bio': {
    reason:
      '본인 공개 프로필의 소개(#41, ADR-0069 결정 3 #37-3, 결정 4 #41: MY 설정에서 고친다): 세션 계정의 소개만 평문 160자로 바꾸거나 비운다. 글자를 쓰는 것은 온보딩을 마친 계정만이고, 비우기는 로그인만 본다(재동의만 남은 계정도, 오너 결정 2026-10-21 답 2) — 그래서 OnboardedGuard 대신 서비스가 트랜잭션 안에서 묻는다. 작성 제한·계정 제한 중에는 비우기만 받는다(#37-9, 결정 7). 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'PUT /me/profile-image': {
    reason:
      '본인 공개 프로필의 이미지 올리기(#141, ADR-0069 결정 3 #37-6, 결정 4 #141): 온보딩을 마친 세션 계정이 보낸 파일을 내용으로 검사해(JPEG·PNG·WebP, 5MB, 긴 변이 짧은 변의 32배 이하) 가운데를 정사각형으로 잘라(512px까지 줄이고 키우지 않는다) EXIF를 지워 비공개 저장소에 두고 세션 계정의 프로필 이미지로 삼으며, 앞의 이미지는 곧바로 지운다. 작성 제한·계정 제한 중에는 받지 않는다(#37-9, 결정 7). 답은 세션 계정의 Me다. 파일이 본문이라 쿼리의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /me/profile-image/delete': {
    reason:
      '본인 공개 프로필의 이미지 지우기(#141, ADR-0069 결정 4 #141): 세션 계정의 프로필 이미지를 곧바로 지운다(행과 저장소의 바이트). 비우기라 로그인만 보고(재동의만 남은 계정도 — 오너 결정 2026-10-22, #41의 소개·관심 카테고리와 같다) 작성 제한·계정 제한 중에도 받는다(#37-9, 결정 7). 답은 세션 계정의 Me다. 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/password': {
    reason: '본인 첫 비밀번호 설정: 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/phone-verification/code': {
    reason:
      '본인확인 인증번호 발송(#183, ADR-0070): 세션 계정이 적은 실명·휴대전화 번호로 인증번호를 SMS로 보내고 남은 유효 시간과 다시 받기까지의 시간만 돌려준다. 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/phone-verification/confirm': {
    reason:
      '본인확인 완료(#183, ADR-0070): 세션 계정에 마지막으로 보낸 인증번호와 맞을 때만 세션 계정의 본인확인 기록을 쓰고 그것을 돌려준다. 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'PUT /me/real-name': {
    reason:
      '본인 실명 수정(ADR-0069 결정 1 #57-3, ADR-0070): 세션 계정의 본인확인 기록의 실명만 바꾸고(번호는 바꾸지 않는다) 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'PUT /me/time-zone': {
    reason:
      '본인 표시 시간대 저장·해제(ADR-0063): 세션 계정의 프로필만 바꾸고, 본인확인처럼 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'GET /me/ledger': {
    reason:
      '본인 Coin 원장(N04 §3 지갑, #69, ADR-0144, ADR-0135 H1~H5·G3·결과 4): 세션 계정의 원장 계정 행만 최근 순으로, 원장 한 행에 한 줄 — 화면 유형(원장 유형 × 본인 쪽: 매수 체결·매도 체결·정산 지급·시작 지급·Coin 보정·판정 오류 보상(#144)과 보존 유형, 쌍 발행 담보와 체결 대금을 가르지 않는다), 본인 쪽 부호의 증감, 그 행 직후 원장 합계, 시장(id, 공개 상태일 때만 슬러그·제목), 체결 행의 본인 쪽 주문(본인이 아니면 null), 보정 행의 효과와 사용자용 사유, 판정 오류 보상 행의 회원에게 보일 사유(#144, ADR-0166, 144-12 — 보상 기록 id만, 사건·승인 요청 id·내부 사유·관리자 신원은 싣지 않는다), 시각. kind는 화면 유형 하나로, period는 원장 행 시각의 최근 7·30·90일(N×24시간)로, marketId는 시장 하나(market_id)로 좁힌다. 다른 계정의 시장 id·커서로 불러도 호출자 본인 행만 오거나 빈 목록이다. 상대 계정·주문·계정 유형과 쌍 발행 여부, 원장 원래 유형, 내부 memo와 감사 근거는 싣지 않는다. 계정 제한 중에도, 온보딩 전에도 읽는다(N02 §9)',
  },
  'GET /me/regrant': {
    reason:
      '본인 재지급 상태(#74, ADR-0155, 오너 답 2026-11-21 9·10·12 — MY 지갑의 재지급 카드): 세션 계정이 지금 신청하면 받는지와 받지 못하는 까닭 전부(준비 중·계정 제한·원장 보류·시작 지급 없음·소진 전·대기 주문·미정산 계약·대기기간·주기 횟수·누적 상한)와 그 수치 — 출시 설정 여섯 값(1회 지급액·소진 기준액·대기기간·주기·주기 안 횟수·누적 상한), 대기기간이 끝나는 때, 최근 주기 안에 받은 횟수와 하나가 풀리는 때, 지금까지 받은 재지급 합계와 남은 누적 한도 — 만. 가용 잔액·주문·포지션 자체는 싣지 않고 다른 계정의 것은 없다. 로그인만 본다(읽기)',
  },
  'POST /me/regrant': {
    reason:
      '본인 재지급 신청(#74, ADR-0155, 오너 답 2026-11-21 1~8·12; N01 §2·§9, N02 §8): 온보딩을 마친 세션 계정에만, 조건을 모두 채우면 그 요청에서 바로 출시 설정의 1회 지급액을 세션 계정의 원장 계정에 새로 발행한다(원장 유형 REGRANT — 누구에게서 옮기는 Coin이 아니다). 계정 제한 중이면 RESTRICTED, 조건이 하나라도 맞지 않으면 REGRANT_NOT_ALLOWED와 세션 계정의 상태(까닭과 수치)로 거절하고 아무것도 쓰지 않는다. 요청 ID(Idempotency-Key)는 계정마다 한 번만 지급한다. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'GET /me/reconciliation-corrections': {
    reason:
      '본인의 승인 완료 Coin 보정 이력(#93): 종류·보정액·실제 잔고 변화·변경 뒤 잔고·사용자용 사유·시각만. 내부 요청/승인 사유·실패 근거·관리자 신원과 타인의 이력은 싣지 않는다. 실제 잔고 복원은 원장 이동 행을 만들지 않는다.',
  },
  'GET /me/payments': {
    reason: '본인의 지난 결제(보존한 결제 코드, D9)',
  },
  'GET /me/payments/:id': {
    reason: '본인의 결제 한 건(보존한 결제 코드, D9): 다른 계정의 결제는 404',
  },
  'GET /me/positions': {
    reason:
      '본인 보유 계약과 손익(N04 §2·§3). 시장가격과 그 체결 시각·체결 수·상태 키(공개 값, #67, ADR-0142)',
  },
  'GET /me/settlements': {
    reason:
      '본인 정산 기록 목록(#124, ADR-0143, N04 §3·§7, ADR-0118, ADR-0135 G1): 세션 계정의 정산 기록만 지급 완료 최근 순으로 — 시장(슬러그·제목), 계약, 결과(YES·NO·VOID), 정산 때 보유 수량, 잔여 원가, 계약당 지급, 지급액(0 포함), 정산 손익, 결과 확정 시각과 지급 완료 시각, 그 시장에 확인된 판정 오류 사건의 정정된 결과(#144, ADR-0166, 144-17: 표시만, 보상액 없음). 값은 고치지 못하는 정산 기록의 열에서만 읽고(결과 확정 시각만 시장 행, 정정된 결과만 판정 오류 사건 행), 원장과 알림 설정은 읽지 않는다. marketId는 시장 하나로, period는 지급 완료 시각의 최근 7·30·90일(N×24시간)로 좁힌다. 다른 계정·봇의 기록과 원장 id·판정·규칙 버전·관리자 신원은 싣지 않고, 다른 계정의 시장 id·커서로 불러도 빈 목록이다. 계정 제한 중에도 읽는다(N02 §9)',
  },
  'GET /me/markets/:id/sellable': {
    reason:
      "본인 보유의 매도 가능액(#179, ADR-0114; ADR-0107 결정 1 #177 15항·결정 4 #179 '비로그인 견적'의 로그인 뒤 항목): 세션 계정의 그 시장 YES·NO 보유 수량, 대기 매도에 잠긴 수량(따로), 나머지를 본인의 즉시 매도처럼 가격 보호로 견적한 합계. 다른 계정의 보유는 읽지 않는다(경로에 계정이 없다). 보유가 없으면 0",
  },
  'GET /me/orders': {
    reason:
      '본인 주문 목록(#119, ADR-0112, N04 §2·§3): 세션 계정의 주문만 최근 접수 순으로 — 거절된 주문도 그 사유와 함께 — 조건(결과·매수/매도·즉시 거래/지정가·확정한 한도와 서버가 쓴 한도·수량이나 금액), 체결된 수량과 Coin, 취소된 수량·쓰지 않은 Coin, 상태와 사유, 시각. 기준 호가·가격 보호 폭·상대방·계정 유형은 싣지 않는다. 시장의 슬러그·제목은 공개된 시장일 때만 — 초안으로 되돌려진 시장(#78)이면 둘 다 null(ADR-0099, 오너 답 2026-11-01). 살아 있는 주문의 시장이 원장 장애 복구를 기다리면 복구 대기 칸(awaitingRecovery, #123, ADR-0141)이 참. period는 접수 시각의 최근 7·30·90일(N×24시간)로 좁힌다(#124, ADR-0143 — 술어일 뿐 순서와 커서는 그대로). 다른 계정의 주문은 읽지 않는다(N04 §7)',
  },
  'GET /me/orders/:id': {
    reason:
      '본인 주문 하나(#119, ADR-0112): 세션 계정의 주문만, 목록과 같은 항목(복구 대기 칸 포함, #123). 다른 계정의 주문은 404(N04 §7)',
  },
  'GET /me/orders/request/:requestId': {
    reason:
      '본인 요청 ID의 주문(#119, ADR-0112): 세션 계정이 그 요청 ID(Idempotency-Key)로 낸 주문만 — 답을 잃은 요청이 어떻게 되었는지(목록과 같은 항목, 복구 대기 칸 포함, #123). 없으면 404이고, 다른 계정의 요청 ID는 읽지 않는다',
  },
  'GET /me/fills': {
    reason:
      '본인 체결 목록(#119, ADR-0112, ADR-0107 결정 5 «#179·#119»): 세션 계정의 주문이 맺은 체결만 최근 순으로, 그 주문 쪽에서 본 결과·매수/매도·수량·계약당 가격·Coin과 기록한 YES 가격·수수료(0). 상대방의 주문·계정·계정 유형(봇인지)과 쌍 발행인지는 싣지 않는다. orderId는 주문 하나로 좁힘(본인 소유 조건과 같은 갈래 안에서만, #123, ADR-0141) — 상대 쪽 주문 열로는 거르지 않아 다른 계정의 주문 ID는 없는 ID와 같은 빈 목록. 매도 줄에는 그 체결의 실현 손익(순매도 수령액 − 처분 원가, #124, ADR-0143)을 자기 쪽 주문이 매도일 때만 싣고, 매수 줄과 기록이 없는 매도 줄은 null이다 — 같은 체결을 매수자가 읽으면 null. period는 체결 시각의 최근 7·30·90일(N×24시간)로 좁힌다',
  },
  'POST /markets/:id/orders': {
    reason:
      '본인 주문 제출(#119, ADR-0112, ADR-0107 결정 1 #177 2·3·7·8·9항): 온보딩을 마친 세션 계정의 주문 하나를 요청 ID(Idempotency-Key, 계정마다 하나)로 받아 즉시 거래(가격 보호로 좁힌 한도)나 지정가로 대기 주문과 맞추고, 그 주문(거절된 것도 사유와 함께)을 답한다. 같은 요청 ID·같은 조건이면 그 주문의 지금 상태. 계정 제한 중(RESTRICTED, #139)·관리자(FORBIDDEN)·주문 접수를 닫은 동안(ORDER_INTAKE_CLOSED)은 주문 행 없이 거절하고, 출시 설정 order.rate_limit의 분당 제출 수를 계정마다 센다. 상대방은 답에 없다. 대기하던 다른 회원의 주문을 체결하면 그 회원에게 체결 알림(order_filled, #134, ADR-0158 — 그 주문의 계약·방향·수량·가격, 상대방 없음)을 같은 트랜잭션에 남기고 커밋 뒤 그 회원 방에 user:notification 신호를 보낸다. 체결이 시장가격을 바꿨고 두 출시 설정이 모두 승인됨이면, 그 시장의 가격 변동 알림을 켠 관심 회원에게 24시간 전보다의 변화가 임계값 이상일 때 가격 변동 알림(market_price_moved, #146, ADR-0183 — 시장가격·변화(%p)·체결 시각, 주문·계정 없음)도 같은 트랜잭션에 남긴다. 제출한 본인에게는 알림이 없다(접수 순간 결과는 답으로 본다, 52-2 — 가격 변동 알림도 그 주문 요청의 회원은 뺀다, 146-15). 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /me/orders/:id/cancel': {
    reason:
      "본인 대기 주문 취소(#178, ADR-0113, ADR-0107 결정 1 #177 7·9항): 세션 계정의 대기·부분 체결 주문 하나의 남은 수량 전부를 그 요청 안에서 '취소 완료(본인 취소)'로 끝내고 잠금을 풀어 최종 상태를 답한다(체결 수량은 그대로, 서버에 '취소 요청 중'은 없다, 본인 취소라 알림은 없다 — 52-3). 이미 끝난 주문은 그대로, 다른 계정의 주문은 404(N04 §7), 원장 장애로 멈춘 시장의 주문은 MARKET_NOT_OPEN(복구 승인이 끝낸다 — 재개·조기 마감이면 '취소 완료(일시 중단)', 복구 전에 마감·취소된 시장이면 #93의 복구가 '만료'로). 로그인만 보고 주문 속도 제한·주문 접수·온보딩·계정 제한·관리자 권한과 상관없다. 본문의 expectedAccountId가 세션 계정이어야 한다",
  },
  'GET /me/watchlist': {
    reason:
      '본인 관심 시장 목록(#89, ADR-0064·0065): 세션 계정이 지금 등록한 시장만, 최근 등록 순(기본)이나 홈의 추천·신규·마감 임박. 항목마다 그 관심 행의 가격 변동 알림 스위치(priceAlert), meta에 지금 승인된 가격 변동 알림 기준(임계값 %p·재알림 간격 시간 — 두 출시 설정이 모두 승인됨일 때만, 아니면 null, #146, ADR-0183). 관심 시장과 그 스위치는 본인 밖의 누구에게도 보이지 않는다(#37)',
  },
  'GET /me/watchlist/states': {
    reason:
      '카드 관심 등록 여부 묶음 조회(#454). 화면의 expectedAccountId와 세션 계정이 같을 때만 공개 시장 최대 50개에 대해 시장 ID와 본인 관심 등록 여부를 답한다. 비공개와 없는 시장은 모두 생략한다. 등록 수와 가격 알림 정보는 싣지 않는다.',
  },
  'GET /me/watchlist/:marketId': {
    reason:
      '본인이 한 시장을 관심 등록했는지(#89, ADR-0064): 세션 계정의 등록 여부와 그 관심 행의 가격 변동 알림 스위치, 지금 승인된 가격 변동 알림 기준(두 출시 설정이 모두 승인됨일 때만, 아니면 null, #146, ADR-0183)만. 시장의 등록 수나 스위치를 켠 수는 없다',
  },
  'PUT /me/watchlist/:marketId': {
    reason:
      '본인 관심 등록·해제(#89, ADR-0064): 세션 계정의 행과 이력만 쓰고, 시간대처럼 본문의 expectedAccountId가 세션 계정이어야 한다. 답은 관심 여부·그 행의 가격 변동 알림 스위치(새 등록은 꺼짐, 거듭한 등록은 그대로, 해제하면 행과 함께 없어진다)·지금 승인된 기준(#146, ADR-0183)',
  },
  'PUT /me/watchlist/:marketId/price-alert': {
    reason:
      '본인 관심 시장 하나의 가격 변동 알림 켜기·끄기(#146, ADR-0183; 146-2·146-8·146-12): 세션 계정의 그 관심 행의 스위치만 쓰고, 켜기는 관심 등록한 마감 전 시장(개장 예정·거래 중·일시 중단이고 거래 마감 시각 전)에서만, 끄기는 언제나. 답은 관심 여부·스위치·지금 승인된 기준(임계값 %p·재알림 간격 시간, 둘 다 승인됨이 아니면 없음)이다. 이력은 남기지 않는다. 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'GET /me/search-history': {
    reason:
      '본인 최근 검색(#15, ADR-0066): 세션 계정이 검색한 검색어 가운데 중복 없이 최근 10개와 시각만. 공개 답과 시장 채널에는 싣지 않는다(PRIVATE_DATA search-history, ADR-0066의 선택). 운영자가 볼 수 있는 범위는 #37 11항',
  },
  'POST /me/search-history': {
    reason:
      '본인 검색 기록 남기기(#15, ADR-0066): 로그인한 회원이 제출한 검색어 하나를 세션 계정의 기록에만 쓰고, 관심 등록처럼 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/search-history/:id/delete': {
    reason:
      '본인 최근 검색 하나 지우기(#15, ADR-0066): 세션 계정의 행 가운데 그 검색어의 것만 지우고, 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/search-history/clear': {
    reason:
      '본인 검색 기록 전체 지우기(#15, ADR-0066): 세션 계정의 행만 지우고, 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/market-visits': {
    reason:
      '본인 시장 상세 방문 기록(#151, ADR-0170): 계정·시장·한국 날짜만, 답에 아무것도 싣지 않는다(204). 관리자·봇은 남지 않는다(151-3). 공개 답·시장 채널·본인 답 어디에도 방문 기록은 없다(PRIVATE_DATA market-visits)',
    onboarded: true,
  },
  'GET /me/notifications': {
    reason:
      "본인 알림함(#53, ADR-0157 53-1·53-3, N05 §4·§8, N04 §2): 세션 계정의 알림만 발생 시각 최신순(묶인 알림은 마지막 사건 시각)으로 — 유형·분류·매개변수(본인 값이나 공개 값만, 다른 회원의 신원은 저장하지 않는다)·대상(종류와 그 키 — 시장 슬러그·시장 id 같은 공개 키나 본인 주문 id, #134; 공개된 글·댓글의 id, 본인 조치·본인 제안의 id, #135)·묶인 사건 수·발생 시각·처음 읽은 시각. 답글 알림(#135, ADR-0161)은 그 답글 작성자의 공개 얼굴(공개 id·지금 닉네임·이미지·운영자 표시 — 글 화면과 같은 것, 탈퇴는 '탈퇴한 사용자', 숨기거나 지운 답글은 없음)을 읽을 때 싣는다(52-15, replyAuthor) — 계정 id·답글 본문은 싣지 않는다(135-4). 목록을 여는 것만으로는 읽음이 되지 않는다(53-2). 다른 계정의 알림·커서로 불러도 호출자 본인 행만 오거나 빈 목록이다. 계정 제한 중에도 읽는다(53-6). 온보딩 전에도 읽는다(관심 시장·최근 검색과 같다, ADR-0157 구현의 선택). 공개 답과 시장 채널에는 싣지 않는다(PRIVATE_DATA notifications)",
  },
  'GET /me/notifications/unread-count': {
    reason:
      '본인 안 읽은 알림 수(#53, ADR-0157 53-1, 53-11): 세션 계정의 안 읽은 알림을 100까지만 센 수 하나(100은 100개 이상). 다른 계정의 것은 없다. 계정 제한 중에도 읽는다(53-6)',
  },
  'POST /me/notifications/:id/read': {
    reason:
      '본인 알림 하나 읽음(#53, ADR-0157 53-2): 세션 계정의 그 알림만 처음 읽은 시각을 남기고(이미 읽었으면 그대로) 그 알림과 안 읽은 수를 돌려준다 — 답글 알림이면 목록과 같이 그 답글 작성자의 공개 얼굴을 읽을 때 싣는다(#135, 52-15, replyAuthor — 다른 회원의 신원은 저장하지 않는다). 다른 계정의 알림 id는 없는 id와 같은 404이고 그 알림은 그대로다. 바뀐 것이 있을 때만 커밋 뒤 본인 방에 user:notification 신호를 보낸다. 계정 제한 중에도 된다(53-6). 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'POST /me/notifications/read-all': {
    reason:
      "본인 알림 모두 읽음(#53, ADR-0157 53-2 '모두 읽음'): 세션 계정의 지금 안 읽은 알림만 한 시각에 읽음으로 하고 안 읽은 수를 돌려준다. 바뀐 것이 있을 때만 커밋 뒤 본인 방에 user:notification 신호를 보낸다. 계정 제한 중에도 된다(53-6). 본문의 expectedAccountId가 세션 계정이어야 한다",
  },
  'GET /me/notifications/settings': {
    reason:
      '본인 알림 수신 설정(#56, ADR-0162; 52-21·56-2): 세션 계정의 분류(거래·시장·커뮤니티·가격 변동 — 유형이 있는 분류만, 가격 변동은 #146, ADR-0183 — 두 출시 설정이 승인되기 전에도 보인다, I-24)마다 켜짐 여부. 다른 계정의 것은 없다. 계정 제한 중에도 읽는다. 온보딩 전에도 읽는다(알림함과 같다, ADR-0157 12-11)',
  },
  'PUT /me/notifications/settings/:category': {
    reason:
      '본인 알림 수신 설정 바꾸기(#56, ADR-0162; 52-21·52-22·56-1): 세션 계정의 그 분류만 켜거나 끈다 — 끈 동안 생기는 그 분류의 알림은 만들지 않고 이미 받은 알림은 그대로다. 비공개 설정이라 계정 제한·작성 제한 중에도 된다(ADR-0157 결과 6, ADR-0069 #37 9항). 본문의 expectedAccountId가 세션 계정이어야 한다',
  },
  'GET /me/closure': {
    reason:
      '본인 탈퇴의 확인 화면(#140, ADR-0069 결정 4 #140 «남은 Coin의 소멸과 되돌릴 수 없음을 한 화면에»): 세션 계정이 지금 탈퇴하면 소멸할 Coin(사용 가능 잔액, availableCoin)과 탈퇴하면서 취소할 대기 주문이 잠근 Coin(lockedCoin — 소멸에 더해진다, #178)과 지금 탈퇴를 막는 것 — 관리자 권한, 정산되지 않은 계약, 진행 중인 결제·환불, 원장 장애로 멈춘 시장에서 복구를 기다리는 대기 주문의 까닭(refusals)과 서 있는 작성 제한·계정 제한의 종류와 끝(restriction) — 과 그 계정의 시작 Coin이 지급되었는지(startGrantReceived — 화면이 같은 번호의 재가입 안내를 보일지, ADR-0086의 오너 결정 2026-10-23 (3차) 답 9), 그 계정이 낸 시장 제안 가운데 접수·검토 중인 것이 있는지(pendingProposals — 화면이 제안은 운영자가 그대로 처리하고 탈퇴한 뒤에는 볼 수 없다는 줄을 보일지, #77, ADR-0089의 오너 결정 2026-10-24) 만. 다른 계정의 것은 없다',
  },
  'POST /me/closure': {
    reason:
      "본인 탈퇴(#140, ADR-0069 결정 1 #57-15~18, 결정 3 #37-15~17, 결정 4 #140): 세션 계정만 '탈퇴'를 직접 입력해 곧바로 닫는다 — 대기 주문을 '취소 완료(탈퇴)'로 끝내 잠금을 풀고(#178, 원장 장애로 멈춘 시장에서 복구를 기다리는 주문이 있으면 거절), 남은 Coin을 원장의 '탈퇴 소멸'로 소멸하고, 실명·휴대전화(본인확인 기록)·이메일·로그인 수단·세션·공개 항목·프로필 이미지·시간대·관심 시장·검색 기록을 지우며(시간대는 ADR-0086의 오너 결정 2026-10-23 (3차) 답 6), 지운 관심 등록마다 등록·해제 이력에 탈퇴한 때의 해제(unwatch)를 쓰고 그 이력은 남기며(같은 (2차) 답 2), 작성자 자리는 '탈퇴한 사용자'가 된다. 운영자의 대리 탈퇴는 없다(#57-17). 작성 제한·계정 제한 중에는 받지 않는다(결정 4 #140). 본문의 expectedAccountId가 세션 계정이어야 한다",
  },
  'GET /me/proposals': {
    reason:
      '본인 시장 제안 목록(#77, ADR-0069 결정 4): 세션 계정이 낸 제안만, 최근 순으로 상태와 운영자가 남긴 반려 사유·설명이나 채택 메모, 이어진 시장은 공개된 뒤에만 링크. 어느 운영자인지·내부 메모·번호의 해시는 싣지 않는다. 제안은 본인과 운영자만 본다(PRIVATE_DATA proposal)',
  },
  'GET /me/proposals/:id': {
    reason:
      '본인 시장 제안 하나(#77, ADR-0069 결정 4): 세션 계정의 제안만, 목록과 같은 항목. 다른 계정의 제안은 404',
  },
  'POST /me/proposals': {
    reason:
      '본인 시장 제안 내기(#77, ADR-0069 결정 4): 온보딩을 마친 세션 계정의 제안만 접수로 쓰고(계정 제한·작성 제한 중이면 RESTRICTED로 거절 — 더 늦게 끝나는 쪽, #139·#185), 회원의 처리 대기 5건·하루 3건을 본인확인한 번호의 키 있는 해시로 센다(결정 7, 운영자 계정은 예외 — 오너 결정 2026-10-19). 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'POST /me/proposals/:id/retract': {
    reason:
      '본인 시장 제안 철회(#77, ADR-0069 결정 4): 세션 계정의 접수 상태 제안만 철회로 바꾸고, 로그인만 본다 — 온보딩·재동의와 상관없고 제한 중에도 된다(오너 결정 2026-10-19, #46의 자기 글 삭제와 같다. #45-12). 본문의 expectedAccountId가 세션 계정이어야 한다. 다른 계정의 제안은 404',
  },
  'POST /markets/:id/disputes': {
    reason:
      '판정 이의 제출(#175, ADR-0104, ADR-0093 결정 1 #173 5·6·15항): 온보딩을 마친 세션 계정이 잠정 결과인 시장의 이의 기한 안에 그 시장의 현재 판정 버전에 근거 링크(1~5개)와 사유로 판정 이의를 낸다. 그 시장에 체결 이력이 있는 계정만(체결의 어느 쪽이든)이고 관리자 계정은 내지 않으며, 판정 버전마다 한 계정이 1건(철회한 것도 센다)이고 고칠 수 없다. 계정 제한·작성 제한 중에도 받는다(#173 6항, #45-12). 답은 세션 계정의 그 이의뿐이고 이의 수·다른 계정의 이의는 없다. 본문의 expectedAccountId가 세션 계정이어야 한다',
    onboarded: true,
  },
  'GET /me/disputes': {
    reason:
      '본인 판정 이의 목록(#175, ADR-0104, #173 7·13항): 세션 계정이 낸 판정 이의만 최근 순으로 — 시장(과 그 시장의 지금 판정 버전 — 공개 값이다, #176), 판정 버전, 낸 근거 링크·사유, 상태(검토 중·기각·수용·철회·정정으로 종결), 처리 사유와 시각·정정으로 종결된 시각, 지금 철회할 수 있는지. 처리한 관리자는 싣지 않는다. 이의 제출자와 본문은 본인과 운영자만 본다(PRIVATE_DATA dispute)',
  },
  'GET /me/disputes/markets/:marketId': {
    reason:
      '본인의 한 시장 판정 이의 화면(#175, ADR-0104): 세션 계정이 그 시장의 현재 판정 버전에 지금 이의를 낼 수 있는지(아니면 제출이 거절될 첫 까닭 — 잠정 결과가 아님·기한 지남·관리자·체결 이력 없음·이미 냄)와 그 버전, 세션 계정이 낸 그 버전의 이의(목록과 같은 항목)만. 다른 계정의 이의와 이의 수는 없다. 공개되지 않은 시장은 404',
  },
  'POST /me/disputes/:disputeId/retract': {
    reason:
      '본인 판정 이의 철회(#175, #173 6항 «기한 안에 철회할 수 있다»): 세션 계정의 검토 중인 이의만 그 이의 기한 안에 철회로 바꾸고, 로그인만 본다 — 온보딩·재동의와 상관없고 제한 중에도 된다(ADR-0089의 제안 철회와 같다). 철회한 이의도 그 판정 버전의 1건으로 남는다. 본문의 expectedAccountId가 세션 계정이어야 한다. 다른 계정의 이의는 404',
  },
  'POST /payments/charge': {
    reason: '보존한 Coin 충전(D9, ADR-0049): 유료 Coin 판매를 끈 동안 404',
    preservedPaid: true,
  },
  'POST /coupons/redeem': {
    reason: '보존한 쿠폰 사용(D9, ADR-0049): 유료 Coin 판매를 끈 동안 404',
    preservedPaid: true,
  },
};

export interface RegisteredAuthRoute {
  /** What it does and for whom, and why anyone may call it. */
  readonly reason: string;
  /**
   * It answers with an account's data — a user, a session, a linked account, a provider token —
   * so private-data.test.ts calls it anonymously and as B aimed at A (`AUTH_CASES`).
   */
  readonly answersAccount?: true;
}

/**
 * better-auth's routes (PLAN 10.1), relative to /api/auth: served by middie ahead of Nest routing,
 * so the module walk cannot see them, and open to anyone — each checks the session itself.
 * registry.test.ts lists what the auth instance serves (every endpoint of `auth.api` with a path,
 * plugins' included, less `disabledPaths`) and fails on one missing here or a line it no longer
 * serves (owner decision 2026-10-13 #113 (a)): a plugin (a phone-number sign-in, say; #183's SMS
 * code is the API's own, ADR-0070) or an upgrade that adds an endpoint is refused until it is
 * written here. Keys are `METHOD /path`.
 * `/sign-up/email` is disabled (ADR-0024): RegistrationService calls it on the server only.
 * `/update-user` is disabled (ADR-0072): it writes only better-auth's name and photo, which the
 * service does not keep (a social login's are not stored, 오너 결정 2026-10-19 (2차) 3). So is
 * `/account-info` (ADR-0072 7-31): its answer is the linked provider's name and photo. And
 * `/get-access-token` and `/refresh-token` (오너 결정 2026-10-19 (4차) 1, 7-31): they hand out the
 * linked provider's access and refresh tokens, which the service does not keep.
 */
export const AUTH_ROUTES: Readonly<Record<string, RegisteredAuthRoute>> = {
  'POST /sign-in/social': {
    reason:
      '소셜 로그인 시작(PLAN 10.2): 제공자의 로그인 주소를 돌려준다. 제공자의 ID 토큰으로 로그인하는 길은 모든 제공자에서 닫았다(404 ID_TOKEN_NOT_SUPPORTED, ADR-0151).',
    answersAccount: true,
  },
  'GET /callback/:id': {
    reason: 'OAuth 제공자의 콜백(PLAN 10.2): 세션 쿠키를 굽고 웹으로 돌려보낸다(리디렉트).',
  },
  'POST /callback/:id': {
    reason: '같은 콜백을 form_post로 받는 제공자용(PLAN 10.2).',
  },
  'GET /get-session': {
    reason: '세션 읽기: 요청한 세션의 계정과 세션만 돌려준다. 세션이 없으면 null.',
    answersAccount: true,
  },
  'POST /get-session': {
    reason:
      '세션 읽기(POST): 세션 갱신 미루기(session.deferSessionRefresh)를 켜지 않아서 405로 거절한다. 켜면 GET과 같다.',
    answersAccount: true,
  },
  'POST /sign-out': {
    reason: '로그아웃: 요청한 세션을 끝낸다.',
  },
  'POST /sign-in/email': {
    reason:
      '이메일 로그인(PLAN 10.2): 맞는 주소와 비밀번호에만 그 계정의 세션과 사용자를 돌려준다. 이메일 인증 전이면 403.',
    answersAccount: true,
  },
  'POST /reset-password': {
    reason: '비밀번호 재설정 완료: 메일의 토큰으로 새 비밀번호를 정한다.',
  },
  'POST /verify-password': {
    reason: '세션 계정의 비밀번호가 맞는지만 답한다.',
  },
  'GET /verify-email': {
    reason:
      '메일 링크의 확인(ADR-0023·ADR-0024): 서명된 토큰이 가리키는 주소를 인증하거나 바꾼다. 이메일 변경 확인에서는 그 계정의 사용자를 돌려준다.',
    answersAccount: true,
  },
  'POST /send-verification-email': {
    reason: '인증 메일 다시 보내기(ADR-0023): 주소마다 횟수 제한.',
  },
  'POST /change-email': {
    reason:
      '세션 계정의 이메일 변경 시작(PLAN 17 Q5): 확인 메일만 보낸다. 본문의 화면 계정(expectedAccountId)이 세션 계정이 아니면 아무것도 하지 않고 403(ADR-0092).',
  },
  'POST /change-password': {
    reason:
      '세션 계정의 비밀번호 변경: 지금 비밀번호가 맞아야 하고, 세션 계정의 사용자를 돌려준다. 본문의 화면 계정(expectedAccountId)이 세션 계정이 아니면 비밀번호를 보기 전에 403(ADR-0092).',
    answersAccount: true,
  },
  'POST /update-session': {
    reason:
      '세션의 추가 필드 고치기: 추가 필드를 두지 않아서 거절한다. 고치면 세션 계정의 그 세션을 돌려준다.',
    answersAccount: true,
  },
  'POST /delete-user': {
    reason: '계정 삭제: better-auth의 계정 삭제(user.deleteUser)를 켜지 않아서 거절한다.',
  },
  'POST /request-password-reset': {
    reason: '비밀번호 재설정 메일(PLAN 10.2): 주소가 있는지 알리지 않고 같은 답을 한다.',
  },
  'GET /reset-password/:token': {
    reason: '재설정 메일 링크: 토큰을 확인하고 웹의 재설정 화면으로 돌려보낸다(리디렉트).',
  },
  'GET /list-sessions': {
    reason: '세션 계정의 활성 세션 목록.',
    answersAccount: true,
  },
  'POST /revoke-session': {
    reason: '세션 계정의 세션 하나 끝내기: 다른 계정의 세션 토큰이면 아무것도 하지 않는다.',
  },
  'POST /revoke-sessions': {
    reason: '세션 계정의 모든 세션 끝내기.',
  },
  'POST /revoke-other-sessions': {
    reason: '세션 계정의 다른 세션 끝내기.',
  },
  'POST /link-social': {
    reason:
      '세션 계정에 소셜 로그인 연결(PLAN 10.3): 제공자의 로그인 주소를 돌려준다. 본문의 화면 계정(expectedAccountId)이 세션 계정이 아니면 연결 상태를 만들기 전에 403(ADR-0092).',
  },
  'GET /list-accounts': {
    reason: '세션 계정의 로그인 수단 목록(PLAN 10.3).',
    answersAccount: true,
  },
  'GET /delete-user/callback': {
    reason: '계정 삭제 메일 링크: 계정 삭제를 켜지 않아서 거절한다.',
  },
  'POST /unlink-account': {
    reason:
      '세션 계정의 로그인 수단 하나 끊기(PLAN 10.3, 마지막 하나는 거절): 다른 계정의 것이면 찾지 못한다.',
  },
  'GET /ok': {
    reason: 'better-auth의 생존 확인: { ok: true }.',
  },
  'GET /error': {
    reason: 'better-auth의 오류 페이지: 쿼리의 오류 코드를 보인다.',
  },
};

export interface RegisteredGateway {
  /** What a client may do on it and what it is sent, and why that may be open to anyone. */
  readonly reason: string;
  /** The messages a client may send it (`@SubscribeMessage`), sorted. */
  readonly messages: readonly string[];
}

/**
 * The Socket.IO gateways, by namespace (#113, owner decision 2026-10-13 (a)). A socket is open to
 * anyone, signed in or not, so a gateway is public surface the HTTP registry does not see: a new
 * one, a new namespace or a new message fails registry.test.ts until it is written here.
 */
export const REALTIME_GATEWAYS: Readonly<Record<string, RegisteredGateway>> = {
  '/ws': {
    reason:
      '실시간 방(PLAN 8, ADR-0017): 누구나 subscribe·unsubscribe로 시장 방 market:<id>를 듣고(소켓마다 상한), 핸드셰이크에 세션이 있으면 본인 방 user:<id>에 들어간다. 방에 오는 이벤트는 REALTIME_EVENT_REGISTRY의 유형뿐이다(REALTIME_EMITS).',
    messages: ['subscribe', 'unsubscribe'],
  },
};

export interface RegisteredEmit {
  /** The file under `src/`. */
  readonly file: string;
  /** The event as the call writes it. */
  readonly event: string;
  /**
   * What goes out: the zod schema of the payload, or `null` for a bare signal. registry.test.ts
   * reads what the call sends — the arguments after the event, an acknowledgement's arguments, a
   * reply's returned value — and fails on a property name, at any level, of its type or of an
   * object literal written in it, that the schema does not have, and on one (the schema's too)
   * that PRIVATE_DATA names or that names an excluded feature or a probability. A send whose
   * payload cannot be read where it is sent (an acknowledgement handed on) fails.
   */
  readonly payload: z.ZodType | null;
  /**
   * The payload is a realtime event that goes only into the room of the channel family whose
   * schema parsed it (REALTIME_EVENT_REGISTRY): realtime-events.test.ts holds a market-channel
   * event to the public names, and a user-channel one is the owner's own. Only that its names
   * are the schema's is checked here.
   */
  readonly roomEvent?: true;
  /** What goes out to whom, and why. */
  readonly reason: string;
}

/**
 * Every place the API sends on a socket: the file under `src/`, the event as the call writes it,
 * what goes out (its schema) and why. A send is an emit, a `send` or `write`, a message handler's
 * returned value (`reply to '<message>'`) or a call of a client's acknowledgement callback — a
 * handler's `@Ack()` parameter, a listener's last argument (`ack to '<message>'`).
 * registry.test.ts reads the sources and fails on a send not listed here and on a payload its
 * schema does not declare, so an event cannot reach a room around the channel families the
 * gateway parses with, nor an answer reach a client unreviewed or carry what the line does not say.
 */
export const REALTIME_EMITS: readonly RegisteredEmit[] = [
  {
    file: 'realtime/market.gateway.ts',
    event: 'ACCOUNT_MATCH_EVENT',
    payload: z.object({ socketId: z.string().min(1), matched: z.boolean() }).strict(),
    reason:
      '주문 전 계정 확인(ADR-0285). 연결할 때 계정 번호를 제시한 소켓에만 현재 소켓 번호와 세션 계정의 일치 여부를 답한다. 계정 번호는 보내지 않는다.',
  },
  {
    file: 'realtime/market.gateway.ts',
    event: 'event.type',
    payload: realtimeEventSchema,
    roomEvent: true,
    reason:
      '방의 이벤트: 채널의 계열 스키마(시장 방은 marketRealtimeEventSchema, 본인 방은 userRealtimeEventSchema)로 파싱한 것만 그 방에 보낸다. 유형은 REALTIME_EVENT_REGISTRY의 것이다.',
  },
  {
    file: 'realtime/market.gateway.ts',
    event: 'RESYNC_EVENT',
    payload: null,
    reason: '구독이 끊겼다 다시 이어졌을 때 연결된 모든 소켓에 다시 읽으라는 신호. 본문이 없다.',
  },
  {
    file: 'realtime/market.gateway.ts',
    event: 'REALTIME_EXCEPTION_EVENT',
    payload: errorEnvelopeSchema,
    reason:
      '메시지 속도 제한의 거절 봉투(RATE_LIMITED, PLAN 7.4): 그 소켓에만, details는 다시 보낼 수 있을 때까지의 초',
  },
  {
    file: 'realtime/realtime-exception.filter.ts',
    event: 'REALTIME_EXCEPTION_EVENT',
    payload: errorEnvelopeSchema,
    reason: '핸들러가 거절한 메시지의 오류 봉투(PLAN 7.4): 그 소켓에만',
  },
];
