// CLI entry: `node scripts/generate-api-doc.mjs`, chained onto root `pnpm api:openapi` right
// after the OpenAPI document has been re-exported. Reads apps/api/openapi.json and writes
// docs/API.md — the Korean reading copy of the contract (PLAN M6).
//
// CI runs the same `pnpm api:openapi` and then `git diff --exit-code`s apps/api/openapi.json,
// packages/api-client/src/generated AND docs/API.md, so this output is part of the contract
// check. That makes DETERMINISM the first requirement: no Date, no randomness, no ordering that
// the inputs do not already fix. The document's own order is kept everywhere it means something
// (paths in document order, error codes in PLAN 7.4 order); the one alphabetical sort is the
// schema name list, which has no meaningful order of its own.
//
// The second requirement is that it FAILS LOUDLY rather than printing something stale. Every
// table below is either read out of a source of truth or checked against one: a new error code,
// a new rate-limit bucket or a new realtime event that this file has no Korean gloss for stops
// the build here instead of quietly vanishing from the document. That is why the checks throw
// on drift in BOTH directions.
//
// No dependency but node: builtins, and no TypeScript: this runs in CI as a documentation step,
// where a build graph or an install for the doc would be one more thing that can break the
// contract check. The price is that the four TS sources it reads are parsed as TEXT — narrow
// regexes over declarations that are already prettier-formatted, each of which throws when it
// matches nothing. Parsing beats hard-coding here because a hard-coded number goes stale in
// silence, while a regex that stops matching says so on the next CI run.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OPENAPI_PATH = path.join(ROOT, 'apps', 'api', 'openapi.json');
const ERRORS_TS = path.join(ROOT, 'packages', 'shared', 'src', 'api', 'errors.ts');
const APP_ERROR_TS = path.join(ROOT, 'apps', 'api', 'src', 'common', 'errors', 'app-error.ts');
const RATE_LIMIT_TS = path.join(ROOT, 'packages', 'shared', 'src', 'rate-limit.ts');
const REALTIME_TS = path.join(ROOT, 'packages', 'shared', 'src', 'realtime.ts');
const OUTPUT_PATH = path.join(ROOT, 'docs', 'API.md');

/** Every failure carries the same prefix as the export step it runs after (`[openapi:export]`). */
function fail(message) {
  throw new Error(`[api-doc] ${message}`);
}

// =================================================================================================
// 정적 템플릿 — the prose the OpenAPI document cannot carry.
//
// Everything from here to the end of the block is hand-written Korean that is EMITTED VERBATIM.
// It is kept together, at the top, so that a future edit is obvious: the rest of this file is
// mechanical, and nothing outside this block writes a sentence into docs/API.md. Each constant
// names the source file its claims were read from, because a claim in here that nobody can trace
// back is exactly the kind that survives the code it described.
// =================================================================================================

/** Opens the file. `pnpm api:openapi` is the whole regeneration story, so it is stated first. */
const BANNER = `<!-- 이 파일은 scripts/generate-api-doc.mjs 가 생성합니다. 직접 수정하지 마세요. -->

# buddha API

\`apps/api/openapi.json\` 의 한국어 요약본이다. **직접 고치지 않는다.**
\`scripts/generate-api-doc.mjs\` 가 만들고, CI 의 \`OpenAPI contract check\` 단계가
\`pnpm api:openapi\` 를 다시 실행한 뒤 \`git diff --exit-code\` 로 검사한다 — 손으로 고친 줄은
다음 CI 에서 그대로 빨간불이 된다.

내용을 바꾸는 곳은 두 군데다.

- 오퍼레이션(경로·요약·인증·오류): 컨트롤러의 \`@ApiOperation\` / \`@ApiData\` / \`@ApiPageOf\` /
  \`@ApiErrors\` 데코레이터와 zod 스키마. 모든 오퍼레이션에 공통인 \`RATE_LIMITED\`(429) 하나만은
  \`apps/api/src/openapi/document.ts\` 의 \`addGlobalResponse\` 가 붙인다(주소 버킷은 모든 라우트에
  걸리므로). 고친 뒤 \`pnpm api:openapi\` 를 실행한다.
- 문서의 문장(개요·인증·헬스체크·better-auth·레이트 리밋·실시간 절):
  \`scripts/generate-api-doc.mjs\`
  맨 위의 템플릿 상수.`;

/**
 * 개요. Read from packages/shared/src/api/{envelope,pagination,coin-amount}.ts, the document's own
 * `info.description`, apps/api/src/main.ts's prefix/versioning (mirrored in openapi-export.ts),
 * apps/api/src/openapi/document.ts (operationIdFactory), apps/web/next.config.ts (the rewrite),
 * apps/api/src/infra/http/security-headers.ts (`X-Robots-Tag`) and apps/web/src/app/robots.ts.
 */
const OVERVIEW = `## 개요

- **기본 경로** — 이 문서에 실린 모든 오퍼레이션은 \`/api/v1\` 아래에 있다(전역 prefix \`api\` +
  URI 버저닝, 기본 버전 1). 버전 접두어가 없는 두 표면은 OpenAPI 문서 밖이라 아래에 손으로 적었다:
  헬스체크(\`/api/health\`, \`/api/health/live\`)와 \`/api/auth/*\`(better-auth).
  문서에 \`servers\` 가 없으므로 경로는 API 오리진 기준 상대 경로다. 브라우저는 Next.js
  rewrite(\`/api/:path*\` → \`NEXT_PUBLIC_API_URL\`)를 거쳐 같은 오리진으로 호출한다.
- **성공 봉투** — 단일 리소스는 \`{ "data": ... }\`, 커서 목록은
  \`{ "data": [...], "meta": { "nextCursor": ... } }\`. 화면이 목록 전체의 수를 보이는 목록은
  \`meta\` 에 그 수 \`total\` 도 싣는다(\`CountedPageMeta\` — 그 페이지와 같은 시점에 센 수, 지금은
  시장 상세의 토론 \`GET /api/v1/markets/{id}/posts\`).
- **실패 봉투** — \`{ "error": { "code": ..., "message": ..., "details"?: ... } }\`. \`details\` 는
  값이 없으면 키 자체가 없다(\`undefined\` 로 넣지 않는다). \`VALIDATION_ERROR\` 의 \`details\` 는
  \`{ path, message }\` 배열(\`ValidationIssue\`)이다. \`message\` 는 개발자용 영어 문자열이고,
  사용자에게 보여 줄 한국어 문구는 웹이 \`code\` 로 고른다.
- **커서 페이지네이션** — \`?cursor=&limit=\`. \`limit\` 은 기본 20, 최대 100. 다음 페이지는
  \`meta.nextCursor\` 를 \`cursor\` 로 다시 넘겨 요청하고, \`nextCursor\` 가 \`null\` 이면 마지막
  페이지다. 커서는 불투명한 문자열이니 클라이언트가 해석하지 않는다(내부적으로는
  \`(created_at DESC, id DESC)\` 키셋이다).
- **시각** — 모든 타임스탬프는 ISO 8601 UTC 문자열이다. 정밀도는 밀리초 — timestamptz 컬럼이
  전부 \`timestamp(3)\` 이다.
- **Coin 금액** — 10진 정수 문자열이다(\`"12500"\`, \`"-300"\`). JSON number 는 IEEE double 이라
  Postgres bigint 를 정확히 담지 못해서, Coin 금액은 요청·응답 양방향 모두 문자열로 오간다.
  요청 본문의 Coin 금액은 부호 1자 + \`MAX_COIN_AMOUNT\`(10^15)의 16자리 = 17자까지만 받는다(그보다
  긴 문자열은 파싱하기 전에 거절한다: 백만 자리 \`BigInt()\` 는 요청 스레드에서 실제로 CPU 를 쓴다).
- **본문 형식** — 요청·응답 모두 \`application/json\` 이다.
  \`application/x-www-form-urlencoded\` 파서는 꺼져 있다(HTML 폼이 바로 CSRF 의 모양이다).
- **검색 엔진** — 모든 응답(\`/api/auth/*\`·헬스체크·오류 응답까지)에 \`X-Robots-Tag: noindex\` 가
  붙는다(\`apps/api/src/infra/http/security-headers.ts\`, ADR-0075). 웹의 \`/robots.txt\` 는 검색
  로봇에게 \`/api/\` 를 막는다. API 의 답은 검색 엔진이 담을 화면이 아니다.
- **operationId** — 오퍼레이션마다 \`@ApiOperation({ operationId })\` 로 명시한다. 명시하지 않은
  오퍼레이션만 컨트롤러의 메서드 이름을 쓴다(\`openapi/document.ts\` 의 \`operationIdFactory\`).`;

/** 인증. Read from openapi/document.ts, auth/session.guard.ts and auth/admin.guard.ts. */
const AUTH_NOTES = `- 아래 표의 \`인증\` 칸이 \`🔒\` 인 오퍼레이션은 이 쿠키를 요구한다. \`—\` 는 공개 라우트다.
- 쿠키가 없거나 만료되었으면 \`401 UNAUTHENTICATED\`.
- \`/api/v1/admin/*\` 는 쿠키에 더해 \`profiles.role = 'admin'\` 을 요구한다(\`AdminGuard\`). 아니면
  \`403 FORBIDDEN\`. 역할 캐시(60초)는 거절에만 쓰고, 관리자라는 답은 요청마다 Postgres에서 읽는다.
  운영 기록(원장 감사 실패, 출시 설정 변경 기록, 관리자 권한 변경 이력)도 모두 이 아래에 있다.
  관리자 권한의 부여·회수는 다음 요청부터 적용되고, 회수는 그 계정의 세션을 모두 지운다(#171).
- 상태를 바꾸는 요청(GET·HEAD·OPTIONS 외)은 \`Origin\` 헤더가 신뢰 목록(\`WEB_ORIGIN\`,
  \`BETTER_AUTH_URL\`)에 없으면 \`403 FORBIDDEN\` 이다(\`SessionGuard\` 의 CSRF 검사). 헤더가 아예
  없는 요청은 브라우저가 보낸 것이 아니므로 통과한다(curl, 서버 간 호출, 테스트).
- 쿠키를 **만드는** 쪽(로그인·로그아웃·소셜 연결)은 이 REST 표면이 아니라 아래 \`/api/auth/*\` 다.`;

/** 헬스체크. Read from apps/api/src/health/health.controller.ts. */
const HEALTH_SECTION = `## 헬스체크 (문서 밖)

\`@ApiExcludeController()\` 라 OpenAPI 문서에 없다(클라이언트 계약이 아니라 인프라가 읽는 표면이다).
버전 접두어가 없고(\`VERSION_NEUTRAL\`), PLAN 7 봉투로 감싸지 않으며(ADR-0015 의 본문 모양),
레이트 리밋에서도 면제된다 — 자기를 방어하는 중인 인스턴스가 프로브에 429 를 답하면
오케스트레이터는 그것을 "재시작하라"로 읽는다.

| 메서드 | 경로 | 뜻 |
| --- | --- | --- |
| GET | \`/api/health\` | 레디니스: 이 API 가 요청을 처리하는 데 필요한 의존성 상태 |
| GET | \`/api/health/live\` | 라이브니스: 프로세스가 살아 있는지. 아무것도 프로브하지 않는다 |

\`GET /api/health\` 의 본문:

\`\`\`json
{
  "status": "ok",
  "db": "ok",
  "redis": "ok",
  "uptimeSeconds": 1234,
  "checks": {
    "db": { "status": "ok", "latencyMs": 3 },
    "redis": { "status": "ok", "latencyMs": 1 }
  }
}
\`\`\`

- \`db\` 와 \`redis\` 는 각각 \`"ok"\` 또는 \`"error"\`. 둘 다 \`"ok"\` 면 \`status\` 는 \`"ok"\` 이고
  HTTP 200, 하나라도 실패하면 \`status\` 는 \`"degraded"\` 이고 **HTTP 503(본문 모양은 동일)**.
- \`db\`·\`redis\` 는 M0 부터의 계약이라 평평한 자리에 그대로 두고, \`checks\` 가 프로브별 지연을
  더한다. 실패 이유는 로그에만 남는다 — 이 엔드포인트는 인증이 없고, 드라이버 오류 문구는 호스트·
  포트·롤·DB 이름을 담는다.
- 프로브 하나당 상한은 2초다(\`PROBE_TIMEOUT_MS\`). \`latencyMs\` 는 실제로 걸린 시간이므로, 타임아웃이면 그 상한에 가까운 값이 된다.
- \`GET /api/health/live\` 는 \`{ "status": "ok", "uptimeSeconds": 1234 }\` 만 답한다. 200 말고 다른
  답이 없는 것이 요점이다: 레디니스에 라이브니스 프로브를 물리면 Redis 가 한 번 흔들렸다는 이유로
  컨테이너가 재시작되고, 그 인스턴스가 들고 있던 소켓이 전부 끊긴다.`;

/**
 * /api/auth/*. Read from apps/api/src/auth/auth.ts, auth/auth.module.ts, the better-auth 1.7.26
 * route table (dist 의 `createAuthEndpoint` 선언) and the web call sites under apps/web/src.
 */
const BETTER_AUTH_SECTION = `## \`/api/auth/*\` — better-auth (문서 밖)

better-auth 인스턴스가 \`/api/auth\` 에 통째로 마운트된다(PLAN 10.1). @fastify/middie 미들웨어로
Nest 라우팅·전역 prefix·버저닝·본문 파싱보다 **먼저** 실행되므로 OpenAPI 문서에 나타나지 않고,
\`/api/v1/auth/*\` 로는 닿지 않는다(그쪽에 있는 Nest 라우트는 \`POST /api/v1/auth/register\` 하나뿐이다).

**오류 모양이 다르다.** 이 표면의 실패는 PLAN 7 봉투가 아니라 better-auth 의
\`{ "code": ..., "message": ... }\` 이다(HTTP 상태는 그대로). 웹은 \`code\` 를 문자열로 비교해
한국어 문구를 고른다(\`INVALID_EMAIL_OR_PASSWORD\`, \`EMAIL_NOT_VERIFIED\`,
\`FAILED_TO_UNLINK_LAST_ACCOUNT\` 등).

이 저장소가 실제로 쓰는 경로:

| 메서드 | 경로 | 쓰임 |
| --- | --- | --- |
| POST | \`/api/auth/sign-in/email\` | 이메일+비밀번호 로그인. 미인증 계정은 \`EMAIL_NOT_VERIFIED\` |
| POST | \`/api/auth/sign-in/social\` | google·kakao·naver OAuth 시작(브라우저 리디렉트). ID 토큰 로그인은 닫혀 있다(\`ID_TOKEN_NOT_SUPPORTED\`) |
| GET·POST | \`/api/auth/callback/:id\` | OAuth 공급자 콜백. 실패는 \`?error=\` 로 웹에 되돌아온다 |
| POST | \`/api/auth/sign-out\` | 로그아웃 |
| GET | \`/api/auth/get-session\` | 현재 세션 조회(웹의 \`useSession\`) |
| POST | \`/api/auth/send-verification-email\` | 인증 메일 재발송 |
| GET | \`/api/auth/verify-email\` | 메일 링크 → \`callbackURL\` 로 리디렉트. 가입·재발송 링크는 인증하고 자동 로그인한다. 주소 변경 링크는 로그인시키지 않는다 |
| POST | \`/api/auth/request-password-reset\` | 비밀번호 재설정 메일 요청 |
| GET | \`/api/auth/reset-password/:token\` | 재설정 메일 링크 → \`callbackURL\` 로 리디렉트 |
| POST | \`/api/auth/reset-password\` | 토큰으로 새 비밀번호 설정 |
| POST | \`/api/auth/change-password\` | 현재 비밀번호를 알고 바꾸기 |
| POST | \`/api/auth/change-email\` | 주소 변경. 인증된 주소는 확인 메일 → 새 주소 링크로 반영되고 인증된다. 미인증 주소는 새 주소 링크로 반영되고 인증은 재발송으로 한다 |
| GET | \`/api/auth/list-accounts\` | 연결된 로그인 수단 목록 |
| POST | \`/api/auth/link-social\` | 소셜 계정 연결 |
| POST | \`/api/auth/unlink-account\` | 연결 해제. 마지막 하나는 \`FAILED_TO_UNLINK_LAST_ACCOUNT\` |

**꺼져 있는 경로**

- \`POST /api/auth/sign-up/email\` — \`disabledPaths\` 로 막혀 HTTP 로는 **404** 다. 가입 표면은
  \`POST /api/v1/auth/register\` 하나뿐이어야 하기 때문이다(ADR-0024): better-auth 의 가입은 아무
  주소에나 비밀번호를 먼저 심을 수 있어서, 공격자가 피해자 주소로 가입해 두고 피해자가 우리 인증
  메일을 누르면 그 비밀번호가 피해자 계정의 것이 된다. 서버 안에서 호출하는
  \`auth.api.signUpEmail\` 은 계속 동작한다(\`disabledPaths\` 는 HTTP 라우터에서만 검사된다).
- \`POST /api/auth/update-user\` — \`disabledPaths\` 로 막혀 HTTP 로는 **404** 다. 그 경로가 쓰는 것은
  better-auth 의 이름(\`user.name\`)과 사진(\`user.image\`)뿐인데 이 서비스는 그 둘을 두지 않는다
  (회원의 이름은 닉네임, \`PATCH /api/v1/me\`). 서버 안의 \`auth.api.updateUser\` 는 남지만 데이터베이스
  훅이 두 칸을 그대로 둔다(ADR-0072 7-30·7-31, 오너 결정 2026-10-19 (2차) 3).
- \`GET /api/auth/account-info\` — \`disabledPaths\` 로 막혀 HTTP 로는 **404** 다. 그 답은 연결한 소셜
  로그인 제공자의 프로필(이름·사진)인데, 이 서비스는 제공자에게 그것을 묻지도(구글은 \`openid\`·\`email\`,
  카카오는 \`account_email\` 만) 그것을 담은 제공자의 ID 토큰을 두지도 않는다(ADR-0072 7-30·7-31·7-40).
- \`POST /api/auth/get-access-token\`·\`POST /api/auth/refresh-token\` — \`disabledPaths\` 로 막혀 HTTP
  로는 **404** 다. 둘은 세션 계정에 연결한 소셜 로그인 제공자의 접근 토큰을(뒤의 것은 저장한 갱신
  토큰으로 새로 받아) 내주는데, 이 서비스는 제공자의 접근·갱신 토큰을 두지 않는다 — 로그인과 연결은
  콜백이 받은 토큰으로 제공자에게 묻고 저장하지 않는다(ADR-0072 7-30·7-31, 오너 결정 2026-10-19 (4차) 1).
- 최초 비밀번호 설정에는 대응하는 HTTP 경로가 없다. better-auth 의 \`setPassword\` 는 서버 전용
  엔드포인트라, 이 저장소는 \`POST /api/v1/me/password\` 로 감싸 노출한다. 본문은
  \`newPassword\` 와 화면이 보는 계정 \`expectedAccountId\` 이고, 그것이 쿠키의 계정이 아니면
  아무것도 바꾸지 않고 \`403 FORBIDDEN\`(\`details\` 가 그 필드를 지목한다)이다 — 본인확인의
  \`POST /api/v1/me/phone-verification/*\` 와 실명의 \`PUT /api/v1/me/real-name\` 도 같다(ADR-0043 추기,
  ADR-0070).

**공통 규칙**

- 합성 주소(\`@noemail.buddha.local\`)는 주소를 입력받는 모든 경로에서 거절된다
  (\`INVALID_EMAIL\`). Kakao·Naver 가 이메일을 주지 않았을 때 서버가 붙이는 주소이므로, 남이 먼저
  차지할 수 있으면 안 된다.
- 레이트 리밋은 세 겹이다 — 메일을 보내는 경로는 아래 \`email\` 버킷, \`/sign-in/email\` 은
  \`signIn\` 버킷, 그리고 이 표면 **전체**가 \`/api/v1/*\` 와 같은 \`default\`(주소) 버킷에도
  들어간다. 앞의 둘이 거절할 때의 429 는 헤더가 아니라 본문에 초를 담는다:
  \`{ "code": "RATE_LIMITED", "message": ..., "retryAfterSeconds": N }\`(주소 버킷의 거절은
  \`Retry-After\` 헤더도 함께 보낸다). better-auth 내장 리미터는
  꺼져 있다(프로세스 메모리에 상태를 두고 IP 로 세는데, Next rewrite 뒤에서는 모든 방문자가 소켓
  하나다).
- CSRF 는 better-auth 자신의 \`Origin\` 검사가 담당한다(\`disableOriginCheck: false\`).
- MY 설정이 세션 계정에 쓰는 세 경로 — \`/change-password\`, \`/change-email\`, \`/link-social\` — 는
  better-auth 의 본문에 더해 화면이 보는 계정 \`expectedAccountId\` 를 받는다(\`/api/v1\` 의 본인 쓰기와
  같은 확인, ADR-0092). 로그인한 요청에서 그것이 없거나 1~255자 문자열이 아니면 \`400 VALIDATION_ERROR\`,
  쿠키의 계정이 아니면 아무것도 하지 않고(비밀번호를 보거나 메일을 보내거나 횟수를 세거나 연결 상태를
  만들기 전에) \`403 FORBIDDEN\` 이다. 둘 다 \`details\` 가 그 필드를 지목한다:
  \`{ "code": "FORBIDDEN", "message": ..., "details": [{ "path": ["expectedAccountId"], "message": ... }] }\`.
  세션이 없으면 확인하지 않고 그 경로가 401 로 답한다. 서명이 맞는 세션 쿠키인데 세션을 읽지 못하면(끝난
  세션, 읽기의 실패) 확인하는 자리에서 같은 \`401 UNAUTHORIZED\` 이고 아무것도 하지 않는다.
  \`/unlink-account\`(행 id 를 세션 계정의 행에서만 찾는다 — 다른 계정의 행은 아무것도 해제하지 않는
  400)와 \`/send-verification-email\`(로그인한 요청은 그 계정의 주소에만 보내고 다른 주소는
  \`EMAIL_MISMATCH\`)은 받지 않는다.`;

/** 레이트 리밋 산문. Read from apps/api/src/rate-limit/* and packages/shared/src/rate-limit.ts. */
const RATE_LIMIT_NOTES = `- **주문(\`POST /api/v1/markets/{id}/orders\`, #119)의 한도는 버킷이 아니라 출시 설정이다.**
  \`order.rate_limit\` 이 계정마다 1분에 받는 주문 제출의 수(모든 시장을 더해)를 정하고, 요청마다 그
  값을 읽는다. 검증에 실패한 제출과 같은 요청 ID 의 다시 보내기도 센다. 미정이면 계정의 한도 없이
  주소 버킷만 걸린다. 거절은 다른 버킷과 같은 \`RATE_LIMITED\`·\`Retry-After\` 다. 취소는 세지 않는다.
- **버킷을 지목한 라우트는 두 번 세어진다.** \`@RateLimit('<bucket>')\` 이 붙어도 기본 100/분 의
  주소 상한은 그대로 걸리고, 그 위에 그 버킷의 한도가 더해진다. 먼저 닿는 쪽이 거절한다. 지목한
  버킷이 기본값보다 언제나 엄격하므로, 한 호출자가 한 계정으로 부르는 동안은 대개 그쪽이 먼저 닿는다.
- **헤더** — 계수된 응답에는 주소 버킷의 \`X-RateLimit-Limit\`, \`X-RateLimit-Remaining\`,
  \`X-RateLimit-Reset\` 이 붙는다. 버킷을 지목한 라우트는 같은 이름에 \`-route\` 가 붙은 세 개를
  더 받는다. 거절될 때는 \`Retry-After\`(초)가 더 붙고 — 어느 버킷이 거절했든 접미사 없이 —,
  본문은 PLAN 7 봉투의 \`RATE_LIMITED\` 이며 \`details.retryAfterSeconds\` 에 같은 숫자가 들어 있다.
- **\`ip\` 스코프는 경로를 가리지 않고 주소마다 세고(이미지 읽기만 따로), 파싱과 핸들러보다 앞에서 센다.** PLAN 7.5 의 기본값은
  주소당으로 쓰여 있으므로 경로별로 나누면 한 호출자가 경로 수만큼 100번을 쓸 수 있다. 예외는 이미지
  읽기 하나다: \`GET /api/v1/media/{mediaId}\` 는 \`default\` 가 아니라 \`mediaRead\` 에만 들고(304 포함),
  그 응답의 \`X-RateLimit-*\` 은 그 버킷의 한도를 말한다. 세는 곳은
  Fastify 의 \`onRequest\` 훅이라 핸들러에 닿지 못하는 요청 — 파싱할 수 없는 본문(400), \`bodyLimit\`
  초과(413), 라우트 없는 경로(404) — 도 센다(라우터가 훅 이전에 직접 답하는 둘, 해독할 수 없는
  경로 400 과 \`maxParamLength\` 초과 414 만 예외다). 클라이언트를 지목할 수 없는 피어는 아예
  계수하지 않는다 — 거절이 아니라 무계수다: 루프백과, \`RATE_LIMIT_UNCOUNTED_PEERS\` 가 지목한
  프록시(다른 호스트의 웹 서버).
- **키는 해시로 저장한다.** 계정 id 는 사람을 지목하고 이메일은 개인정보인데, 리미터가 그것을
  \`KEYS rl:*\` 로 읽히는 자리에 둘 이유가 없다.
- **면제** — \`/api/health\`, \`/api/health/live\`(주소 리미터 훅의 \`UNCOUNTED_ROUTES\`; 지목한 버킷은 없다).
- **Redis 가 죽으면 열린다**(fail-open). 리미터 때문에 API 전체가 멈추지는 않는다.
- **Socket.IO 는 따로 센다** — 아래 실시간 절 참고.`;

/** 실시간. Read from packages/shared/src/realtime.ts and apps/api/src/realtime/market.gateway.ts. */
const REALTIME_NOTES = `연결은 Socket.IO 네임스페이스 하나다. 핸드셰이크에서 세션 쿠키를 읽어 로그인 상태면
\`user:<userId>\` 룸에 자동으로 들어간다(페이로드로 사용자 룸을 고를 수 있는 표면은 없다).
로그인하지 않은 소켓도 붙을 수 있고, 공개 이벤트만 받는다.

**룸**

- \`market:<marketId>\` — 공개. 클라이언트가 \`subscribe\` 로 직접 들어간다.
- \`user:<userId>\` — 비공개. 핸드셰이크의 세션에서만 정해진다.

**클라이언트 → 서버**

- \`subscribe\` / \`unsubscribe\`, 페이로드는 \`{ "marketIds": ["<uuid>", ...] }\`.
- 메시지 하나가 담을 수 있는 id 수와 소켓 하나가 들고 있을 수 있는 룸 수는 다르다(아래 표).
  룸 상한이 더 크므로, 그보다 많은 id 를 가진 화면은 메시지 상한 크기로 잘라서 보내야 한다.
  게이트웨이는 페이로드 전체를 검증한 뒤에 룸에 넣기 때문에, 한 번에 너무 많이 보낸 메시지는
  통째로 거절되고 룸에는 하나도 들어가지 않는다.
- 거절은 \`exception\` 이벤트로 돌아온다. 본문은 REST 와 같은
  \`{ "error": { "code", "message", "details"? } }\` 봉투다(프로토콜에 ack 이 없다).

**서버 → 클라이언트**

이벤트 이름이 곧 \`type\` 필드다.`;

/** 실시간 이벤트별 한국어 설명. Keys must cover REALTIME_EVENT_TYPES, or the generator fails. */
const REALTIME_EVENTS = {
  'market:stats': {
    room: '`market:<id>`',
    note: '공개 참가자 수와 일반 통계 최신성 키만 보낸다. 가격·누적 거래량·체결 수는 바꾸지 않으며 내부 분류·사유·관리자 신원은 포함하지 않는다.',
    key: '`statsRevision`',
  },
  'market:tick': {
    room: '`market:<id>`',
    note: '체결이 있었던 주문 접수 하나마다 커밋 뒤 한 번(#121) — 그 접수가 끝난 뒤의 시장가격(마지막 체결의 YES 기준 값)·마지막 체결의 서버 시각(`ts`)·식별자(`fillId`)·수량(`quantity`)·누적 거래량·체결 수·사용자 참여자 수(사람 계정만). 한 접수의 체결이 여럿이면 `tradeCount` 가 1보다 크게 오른다. 다른 이벤트처럼 반드시 도착하도록 보낸다(휘발이 아니다). 값이 절대값이라 늦거나 겹친 틱은 아무것도 바꾸지 않는다. `market:trade`·`market:book` 과의 도착 순서에 기대지 말고 가격·체결 통계는 `tradeCount`, 참가자 수는 `statsRevision`으로 독립 병합한다',
    key: '`tradeCount` + `statsRevision`',
  },
  'market:trade': {
    room: '`market:<id>`',
    note: '익명 체결 1건(#121) — 주문 접수가 커밋한 뒤 체결마다 체결 순서로: 계약·체결가·YES 기준 값·수량·금액·서버 시각. `GET /markets/{id}/fills` 의 행과 같은 값이다. 계정·주문 id·테이커 방향·계정 유형·봇 구분은 싣지 않는다',
    key: '`fillId`',
  },
  'market:status': {
    room: '`market:<id>`',
    note: '상태 전이(검수 승인으로 개장 예정·개장·거래 일시 중단·재개·마감·취소·잠정 결과·결과 확정·지급 시작·지급 완료). 개장은 워커가 예정 개장 시각에, 또는 그 시각이 지난 뒤의 승인·예정 개장 시각 변경이 그 자리에서 하고 `open` 을 `opened` 사건의 키로 한 번 발행한다 — 승인이 바로 연 시장은 개장 예정을 먼저 보내지 않는다(#21). 거래 일시 중단은 관리자 한 명이 하고 `paused` 를, 다른 관리자가 승인한 재개는 `open` 을, 조기 마감은 `closed` 를 저마다 그 사건의 새 키로 발행한다 — 재개는 순위로는 뒤로 가므로 순서는 키로만 정한다. 거래 마감 시각의 마감은 거래 중·일시 중단 시장 모두 워커가 하고 `closed` 를 발행한다(#114). 그 마감과 승인한 조기 마감은 체결이 한 건도 없던 시장이면 `closed` 대신 `cancelled` 를 그 사건의 키로 발행하고(#20) — 결과(`resolvedResult`)는 비어 있고 판정이 따르지 않는다 — 개장 예정 시장은 한 관리자가 요청한 시장 취소를 다른 관리자가 승인할 때 `cancelled` 를 발행한다(#20). 잠정 결과는 한 관리자가 등록한 판정을 다른 관리자가 승인할 때 `provisional` 을 그 결과(`resolvedResult`, 무효 `VOID` 포함)와 `provisional` 사건의 키로 발행하고 — 첫 판정의 등록·반려·철회는 아무것도 발행하지 않는다 — 잠정 결과 시장의 판정 정정(#176)은 다른 관리자가 승인할 때 같은 `provisional` 을 새 결과와 `judgement_corrected` 사건의 새 키로 발행한다(상태는 그대로이고, 새 판정 버전과 새 이의 기한은 다시 읽은 상세가 준다). 결과 확정은 이의 기한이 지나면 워커가 `resolved` 를 발행한다 — 검토 중이거나 수용한 판정 이의, 또는 승인을 기다리는 판정 정정이 있으면 확정하지 않고 잠정 결과에 머물며, 기한이 지난 뒤 마지막 이의가 기각되거나 정정이 반려·철회되어 잡아 두는 것이 없으면 워커가 몇 초 안에 확정한다(#175, #176). 그 뒤 지급 시작(`settling`)·지급 완료(`settled`)도 워커가 발행한다(#152). 거래 중·일시 중단 시장의 카테고리·태그·이미지를 바꾼 편집, 개장 예정 시장의 예정 개장 시각 변경, 거래 중·일시 중단 시장의 규칙 보충 승인(새 규칙 버전, #80), 잠정 결과 시장의 판정 이의 제출·철회·기각·수용(#175)과 판정 정정의 등록·반려·철회(#176 — 반려·철회는 그 정정이 답한 수용 이의를 검토 중으로 되돌린다), 판정 지연인 시장의 판정 지연 기록(#142 — 관리자 한 명이 지연 사유와 다음 검토 시각을 남기고, 상태·결과는 그대로다)도 같은 상태·같은 키로 다시 발행된다 — 받은 화면은 상세를 다시 읽어 새 글과 버전 이력, 이의 검토 중·판정 지연 표시(`disputeUnderReview`·`judgementDelayed`), 지금 지연 사유와 다음 검토 시각(`judgementDelay`)을 얻는다. 실시간 사건에는 이의 수·제출자·본문과 정정 사유, 지연을 기록한 관리자를 싣지 않는다. 다시 읽은 상세의 `judgingRecord` 는 승인된 모든 판정 근거·정정 사유, 중단·지연 이력, 버전별 이의 수·상태와 처리 사유, 취소 사유·시각과 지급 지연 여부를 공개한다(#24, ADR-0107). 관리자 신원·신청/승인/반려 사유, 미승인 판정, 이의 제출 본문과 내부 오류는 공개하지 않는다. 개장 예정에서 초안으로 되돌리면 `draft` 를 새 키로 발행한다 — 회원 화면은 공개되지 않는 상태를 적용하지 않고, 다시 읽으면 NOT_FOUND 다(#78)',
    key: '`statusEventId`',
  },
  'market:book': {
    room: '`market:<id>`',
    note: '공개 호가가 바뀌었다는 신호(#179) — 시장 id 와 시각만 싣고 호가·주문·계정·계정 유형·봇 구분은 싣지 않는다. 바뀐 대기 주문이 있는 쓰기가 커밋한 뒤에 보낸다: 대기하거나 체결된 주문 접수(거절되었거나 아무것도 체결되지 않은 즉시 거래는 보내지 않는다), 본인 취소, 일시 중단·재개나 조기 마감 승인(원장 장애 복구 포함)·계정 제한 승인·탈퇴가 대기 주문을 취소한 시장마다 하나, 거래 마감 시각의 마감(워커)이나 조기 마감 승인이 남은 대기 주문을 만료한 시장마다 하나(#120 — 그 마감이 시장을 취소해도 같다, #20). 거래 마감 시각 그 자체에는 보내지 않는다. 받은 화면은 `GET /markets/{id}/book` 을 다시 읽는다',
    key: '없음(상태를 싣지 않는 신호)',
  },
  'user:balance': {
    room: '`user:<id>`',
    note: '충전·환불·정산 지급·시작 지급(#70)·주문 체결(#119) 후의 잔고',
    key: '`ledgerEntryId`',
  },
  'user:position': { room: '`user:<id>`', note: '변경된 포지션 1행', key: '`version`' },
  'user:notification': {
    room: '`user:<id>`',
    note: '본인 알림함이 바뀌었다는 신호(#53, ADR-0157 53-1) — 시각만 싣고 알림·안 읽은 수는 싣지 않는다. 생산자의 사건이 커밋한 뒤 새 알림을 받거나 묶인 알림이 갱신된 계정마다, 그리고 `POST /api/v1/me/notifications/{id}/read`·`POST /api/v1/me/notifications/read-all` 이 실제로 읽음 처리한 뒤 본인에게 보낸다(이미 읽은 것을 다시 읽으면 보내지 않는다). 받은 화면은 안 읽은 수(`GET /api/v1/me/notifications/unread-count`)와 열려 있는 목록을 다시 읽는다. 토스트는 띄우지 않는다',
    key: '없음(상태를 싣지 않는 신호)',
  },
};

/** 실시간 절의 꼬리말. `supersedes` / `statusSupersedes` 의 계약을 그대로 옮긴 것. */
const REALTIME_ORDERING = `이벤트는 커밋 순서대로 도착하지 않을 수 있고(인스턴스 두 대, 늦게 흘러나온 Redis 큐),
밀리초 \`ts\` 는 동점이 날 수 있다. 그래서 다시 바뀔 수 있는 엔티티의 이벤트는 위 표의 **순서 키**를
싣는다. 클라이언트는 들고 있는 값보다 큰 키만 받아들이고(\`supersedes\`), 같거나 작으면 중복이거나
늦은 것이므로 버린다. 키는 같은 이벤트 종류 안에서만 비교한다 — 서로 다른 시퀀스에서 나온 숫자다.
\`market:book\` 과 \`user:notification\` 은 키가 없다: 상태를 싣지 않는 신호라 받으면 호가를, 또는
안 읽은 알림 수와 알림 목록을 다시 읽을 뿐이고, 늦거나 겹친 신호는 읽기 한 번으로 끝난다.
\`market:status\` 를 받아도 호가를 다시 읽는다 — 거래 중이 아닌 시장의 호가는 비어 있다.

그 밖에 게이트웨이만 보내는 이벤트가 둘 있다.

- \`realtime:resync\` — Redis 구독이 끊겼다가 다시 걸렸다는 신호(페이로드 없음). 그 사이의 이벤트는
  사라졌으므로 클라이언트는 REST 스냅샷을 다시 받아야 한다.
- \`exception\` — 위의 거절 봉투.

모든 이벤트를 반드시 도착하도록 보낸다(volatile 없음). \`market:tick\` 도 그렇다(#121): 휘발 패킷은 전송
계층이 쓸 수 없을 때 버려진다 — 롱 폴링에서는 앞 패킷이 기다리던 GET에 답한 뒤 다음 GET까지, 웹소켓에서는
앞 패킷을 쓰는 동안이다. 그래서 한꺼번에 온 이벤트 사이의 틱은 두 전송 모두에서 버려졌고, 시장 통계를 고치는
이벤트는 틱 하나뿐이다.`;

/** 태그 → 한국어 이름. 없는 태그는 이름 그대로 쓴다(새 태그가 빌드를 깨지는 않게). */
const TAG_LABELS = {
  auth: '가입',
  me: '내 계정',
  wallet: '지갑·결제',
  admin: '관리자',
  markets: '시장·시세',
  trades: '거래·포지션',
  orders: '주문',
  watchlist: '관심 시장',
  'search-history': '최근 검색',
  'market-visits': '방문 기록',
  notifications: '알림',
  themes: '테마',
  proposals: '시장 제안',
  disputes: '판정 이의',
};

/**
 * 오류 코드별 한국어 뜻. 코드 목록과 HTTP 상태는 소스에서 읽으므로 여기에 없고, 여기 없는 코드가
 * 소스에 생기면 생성기가 멈춘다.
 */
const ERROR_NOTES = {
  UNAUTHENTICATED: '세션 쿠키가 없거나 만료되었다. 로그인이 필요하다.',
  FORBIDDEN:
    '로그인은 했지만 권한이 없다. 관리자 전용 라우트, 교차 출처 요청 거부, 남의 계정을 지목한 본문이 여기에 들어간다.',
  NOT_FOUND: '대상이 없다. 공개에 보이지 않는 초안(draft)·검수 중(review) 시장도 여기로 답한다.',
  VALIDATION_ERROR: '요청이 스키마에 맞지 않는다. `details` 에 `{ path, message }` 배열이 붙는다.',
  MARKET_NOT_OPEN:
    '시장이 거래 중(`open`)이 아니라 그 동작을 할 수 없다(거래 일시 중단 `paused` 도 여기로 답한다). 지금은 주문 취소(`POST /api/v1/me/orders/{id}/cancel`, #178)만 이 코드로 답한다 — 그 주문의 시장이 원장 장애로 멈춰 복구를 기다리는 동안(복구 전에 마감·취소된 시장 포함 — 사람 계정이 낀 체결이 없던 시장은 마감 대신 취소된다, #20)이고, `details[0]` 이 `{ path: ["market"], message: "paused" }` 이며 아무것도 쓰지 않는다(그 주문은 복구 승인이 끝낸다 — 재개·조기 마감의 승인이면 취소 완료 `cancelled`(사유 `paused`)로, 복구 전에 마감·취소된 시장이면 마감·취소 시장의 복구(#93)가 만료 `expired`로). 주문 제출(#119)은 이 코드로 답하지 않는다 — 거래 중이 아닌 시장의 주문은 거절된 주문(개장 전·일시 중단·마감)으로 답한다. 관리자 상태 전이의 거절은 `VALIDATION_ERROR` 가 `status` 를 지목한다.',
  INSUFFICIENT_BALANCE: '잔고가 모자란다.',
  PRICE_MOVED:
    '화면이 보여 준 충전 상품의 조건(`expectedAmountCoin`·`expectedPriceKrw`)이 지금 판매하는 조건과 다르다.',
  DUPLICATE_REQUEST:
    '이미 쓴 멱등 키를 다른 조건으로 다시 썼거나(키는 소모된다 — 주문(#119)의 요청 ID 도 계정마다 한 주문을 가리키고, 같은 조건이면 그 주문의 지금 상태로 답한다), 한 번만 할 수 있는 일을 두 번 했다(쿠폰 재사용). 환불 재시도는 앞선 시도가 아직 PG 의 답을 기다리는 동안 이것으로 답한다(`details[0].message` 가 `in progress`).',
  RATE_LIMITED: '레이트 리밋 초과. `details.retryAfterSeconds` 와 `Retry-After` 헤더에 대기 초.',
  RULES_REQUIRED:
    '거래 중(`open`)·일시 중단(`paused`)인 시장의 규칙 보충(#80)이, 채워 두었던 규칙 항목(#23)이나 판정 기준 시간대(#22, 판정 항목)를 빠진 것으로 만들 수 없다 — 보충 요청과 그 승인이 저마다 따진다. `details` 가 그렇게 빠질 항목마다 하나씩 규칙 항목의 순서로, 시간대는 맨 뒤에 온다 — `path` 가 그 항목 하나(`yesCondition`·`judgementTimeZone` 처럼), `message` 가 `required while open`. 빠졌다고 보는 기준은 `OPEN_ITEMS_MISSING` 과 같고, 이미 빠져 있던 항목(#23 전에 연 시장의 규칙 항목, #22 전에 연 시장의 시간대)은 다른 보충을 막지 않으며 다시 비워 보내도 바뀐 것이 아니다. 개장 뒤의 수정(PATCH)은 규칙 버전의 항목을 받지 않고(`supplement only while open`), 초안을 여는 때의 검사는 `OPEN_ITEMS_MISSING` 이다.',
  VERIFICATION_REQUIRED:
    '본인확인(휴대전화 SMS 인증번호)을 마치지 않은 계정이다. `POST /api/v1/me/phone-verification/code` 로 인증번호를 받아 `POST /api/v1/me/phone-verification/confirm` 으로 확인한 뒤 다시 시도한다(ADR-0070).',
  REFUND_NOT_ALLOWED:
    '환불 정책 밖의 결제다. `details[0].message` 가 까닭을 말한다 — `window_closed`(승인 후 7일이 지났다), `status`(환불할 수 있는 상태가 아니다), `provider`(그 결제 수단은 취소를 지원하지 않는다). 이미 쓴 Coin 이 있으면 `INSUFFICIENT_BALANCE` 로 답한다.',
  PAYMENT_GATEWAY_REFUSED:
    'PG 가 요청을 거절했다. `details[0].message` 에 PG 의 `<결과 코드> <메시지>` 가 붙는다. 환불이면 회수했던 Coin 을 되돌려 놓았다. 단 환불 **재시도**가 거절되면 첫 시도가 이미 카드를 취소했을 수 있어 Coin 을 되돌리지 않고 `refunding` 으로 둔다 — 첫 시도라도 PG 의 답을 기다리는 사이 재시도가 결제를 넘겨받았으면 마찬가지다(그 재시도가 정한다). 거절됐어도 그사이 다른 시도가 환불을 끝냈으면 오류가 아니라 `refunded` 로 마친 결제로 답한다.',
  PAYMENT_GATEWAY_ERROR:
    'PG 에 닿지 못했거나 결과를 알 수 없다(502). 다른 5xx 처럼 본문에 내부 사정을 담지 않는다. 환불이면 `refunding` 으로 남으니 다시 시도한다. 단 그사이 다른 시도가 환불을 끝냈으면 오류가 아니라 `refunded` 로 마친 결제로 답한다.',
  MARKET_MAKER_CONTROL_NOT_ALLOWED:
    '시장 마켓메이커 운영 요청을 실행할 수 없다. `details.reason`은 stale(설정·운영 세대 변경), held(원장 보류), state(시장 상태 또는 시험 공급이 필요한 재개), insufficient_treasury(금고 부족으로 요청 대기 유지), requester(요청자의 현직 권한 없음), settings·assets·treasury·capacity 등 검증 실패를 구분한다. 시장별 봇 즉시 정지·재개는 한 관리자가 같은 사유로 요청과 승인을 함께 기록한다. 실행에 실패하면 두 기록 모두 남지 않는다. 설정 변경·증액과 기존 통제 요청은 다른 관리자가 승인한다. 전체 봇 끄기는 중단 시작 비율을 미정으로 바꾸고 원장 보류가 없는 시장의 봇 미체결분을 취소한다. 반려·철회는 자산을 바꾸지 않는다.',
  TRANSACTION_BUSY:
    '다른 작업이 필요한 자원을 사용 중이다. 변경은 적용되지 않았으며 전체 요청을 다시 시도할 수 있다.',
  ROLE_CHANGE_NOT_ALLOWED:
    '관리자 권한 부여·회수의 규칙에 맞지 않는다. `details[0].message` 가 까닭을 말한다 — 부여는 `already_admin`(이미 관리자다), `email_not_verified`(이메일 인증을 마치지 않았다), `phone_not_verified`(휴대전화 본인확인을 마치지 않았다), 회수는 `not_admin`(관리자가 아니다), `min_admins`(회수하면 관리자가 2명 미만이 된다. 자기 회수도 같다).',
  FILL_CLASSIFICATION_NOT_ALLOWED:
    '고정 체결의 분류 상태 또는 승인 요건이 바뀌어 요청을 적용할 수 없음',
  APPROVAL_NOT_ALLOWED:
    '승인 요청의 결정(승인·거절)이나 철회를 받지 않는다. `details[0].message` 가 까닭을 말한다 — `requester`(2인 통제에서는 요청자가 자기 요청을 결정할 수 없다. 요청자의 결정을 허용하는 종류는 시장 검수(#78, ADR-0219)와 시장별 봇 즉시 정지·재개(#422, ADR-0271)다), `decided`(이미 결정된 요청이다), `retracted`(요청한 운영자가 철회한 요청이다 — 아무도 결정하지 않는다), `not_requester`(요청한 운영자만 철회한다), `creator`·`editor`(시장 검수가 그 시장을 만든 운영자와 내용을 수정한 적이 있는 운영자를 거절하던 까닭 — ADR-0219부터 어느 라우트도 답하지 않는다), 규칙 보충(#80)·일시 중단의 다음 경로(#114)의 요청과 판정 등록(#152 — 판정 정정의 등록도, #176)·개장 예정 시장의 취소(#20)·가입 허용 목록 비우기(#330)·출시 설정의 2인 변경(#331)·마켓메이커의 기존 2인 통제(#130)의 요청에서 `no_decider`(요청한 운영자 말고는 결정할 관리자가 없다 — 요청을 받지 않는다). 시장 검수의 승인·반려는 관리자 누구나 — 만든·수정한·제출한 관리자도 — 하며(ADR-0219), 본문의 `requestId` 가 더는 기다리는 요청이 아니면(그 사이 초안으로 되돌려 다시 제출한 시장) 그 요청이 끝난 대로 `retracted`·`decided` 를 답한다. 규칙 보충과 일시 중단의 다음 경로, 판정, 시장 취소(#20)의 승인·반려는 경로의 요청이 더는 기다리지 않으면 `retracted`·`decided` 를, 그다음 `requester` 를 답한다 — 판정(정정 포함)을 등록한 관리자는 그 판정을 승인·반려할 수 없다(#152, #176). 이 규칙을 쓰는 라우트가 이 코드를 문서화한다 — 계정 제한(#139)의 요청 승인·거절·철회, 시장 검수(#78)의 승인·반려, 규칙 보충(#80)의 요청·승인·반려·철회, 일시 중단의 다음 경로(재개·조기 마감, #114)의 요청·승인·반려·철회, 판정(#152 — 판정 정정 #176 도 같은 라우트다)의 등록·승인·반려·철회, 개장 예정 시장의 취소(#20)의 요청·승인·반려·철회, 가입 허용 목록 비우기(#330)의 요청·승인·반려·철회, 출시 설정의 2인 변경(#331)의 요청·승인·반려·철회, 시장별 봇 정지·재개(#422)와 기존 2인 통제(#130)의 요청·승인·반려·철회.',
  PHONE_VERIFICATION_NOT_ALLOWED:
    '본인확인을 받지 않는다. `details.reason` 이 까닭을 말한다 — `already_verified`(이미 본인확인을 마쳤다), `phone_in_use`(그 번호는 다른 계정이 본인확인한 번호다. 한 번호에 한 계정, 맞는 인증번호를 확인한 뒤에만 알린다), `not_listed`(가입 허용 목록이 비어 있지 않고 그 번호가 목록에 없다 — 폐쇄 테스트 기간, #330·ADR-0174. 역시 맞는 인증번호를 확인한 뒤에만, `phone_in_use` 다음에 알린다. 발송은 목록과 상관없이 같은 답이다).',
  PHONE_VERIFICATION_LIMITED:
    '인증번호를 보내지 않았다. `details.reason` 이 걸린 한도를, `details.retryAfterSeconds` 가 같은 요청이 그 한도를 지나는 때까지의 초를 말한다(여럿이면 가장 오래 걸리는 것) — `resend_interval`(그 계정의 앞선 발송 뒤 60초가 지나지 않았다), 직전 24시간의 `account_daily`(그 계정이 10번 받았다), `account_phone_daily`(그 계정이 그 번호로 10번 받았다), `phone_accounts`(그 번호로 다른 계정 3개가 받았다), `ip_daily`(같은 접속 주소(IP)의 요청으로 50번 보냈다. 클라이언트를 가리키지 못하는 접속 — 루프백, 웹 서버의 rewrite — 은 세지 않는다), `service_daily`(서비스 전체가 500건 보냈다). 그 계정만의 한도(`resend_interval`·`account_daily`·`account_phone_daily`)는 초까지 정확하고, 다른 계정의 발송과 함께 세는 한도(`phone_accounts`·`ip_daily`·`service_daily`)는 서버 시계의 분 단위로 올려 60의 배수로 답하고 그 분까지 닫혀 있다 — 한도째 발송이 24시간이 된 뒤의 첫 정각 분에 열리므로 남의 발송 시각을 답으로도 통과로도 초까지 알리지 않는다. 기다림은 요청이 든 분의 시작부터 세므로, 답을 받은 때부터 기다리면 그 한도가 열린 때이거나 1분 안으로 뒤다.',
  VERIFICATION_CODE_REJECTED:
    '본인확인이 되지 않았다. `details.reason` 이 까닭을 말한다 — `no_code`(기다리는 인증번호가 없다: 받지 않았거나 이미 썼다), `expired`(3분이 지났다), `attempts_exceeded`(틀린 입력이 5번이 되어 그 인증번호를 버렸다. 새로 받아야 한다), `superseded`(다시 받기 전의 인증번호다. 새 인증번호를 넣어야 하고, 틀린 입력으로 세지 않는다), `mismatch`(틀렸다. `details.remainingAttempts` 가 남은 입력 수다). 계정의 가장 최근 인증번호만 확인한다.',
  SMS_SEND_FAILED:
    'SMS 사업자가 인증번호 문자를 받지 않은 것이 확실하다(502: 거절, 요청이 나가기 전의 연결 실패). 이 발송은 세지 않고 이 요청이 남긴 인증번호도 없다. 앞서 받은 인증번호는 3분 안이고 버려지지 않았으면 그대로 확인할 수 있다(그것이 다시 가장 최근 인증번호다). 다른 5xx 처럼 본문에 내부 사정을 담지 않는다.',
  SMS_SEND_UNCONFIRMED:
    'SMS 사업자의 답을 받지 못했다(502: 시간 초과, 요청이 나간 뒤 끊긴 연결, 5xx, 읽을 수 없는 답). 문자가 갔을 수 있으므로 발송으로 세고(60초 간격과 하루 한도) 그 인증번호는 확인할 수 있다. 5xx 본문은 `details` 를 싣지 않으므로 코드로 `SMS_SEND_FAILED` 와 가린다.',
  ONBOARDING_REQUIRED:
    '그 동작에 필요한 온보딩 단계를 마치지 않은 계정이다(#58). `details.steps` 가 마치지 않은 단계를 순서대로 말한다 — `consent`(약관 동의, `POST /api/v1/me/consents`), `verification`(휴대전화 본인확인), `nickname`(닉네임 설정, `POST /api/v1/me/onboarding/nickname`). 본인확인 인증번호 요청은 약관 동의만 요구하고, 닉네임 설정은 약관 동의와 본인확인을, 온보딩을 마친 계정만 하는 동작(관심 카테고리 단계의 답 `POST /api/v1/me/onboarding/interests`, MY 설정의 닉네임 변경 `PATCH /api/v1/me`, 소개·관심 카테고리의 새 값, 프로필 이미지 올리기, 모든 관리자 API, 근거 글 쓰기·수정과 이미지 올리기, 이후의 댓글·좋아요·신고·제안·판정 이의 제출 `POST /api/v1/markets/{id}/disputes`·주문)은 세 단계를 모두 요구한다 — 자기 글 삭제(ADR-0073), 소개 비우기·고른 관심 카테고리 빼기, 프로필 이미지 지우기와 판정 이의 철회(`POST /api/v1/me/disputes/{disputeId}/retract`)는 로그인만 본다. 관리자 API는 관리자 권한을 먼저 보므로 관리자가 아닌 계정에는 `FORBIDDEN` 이다. 권리를 바꾸는 약관 개정 뒤에는 다시 동의할 때까지 `consent` 가 남는다.',
  NICKNAME_NOT_ALLOWED:
    '닉네임 규칙에 맞지 않는다(#58). `details.reason` 이 까닭을 말한다 — `auto_prefix`(직접 입력한 닉네임이 자동 닉네임의 `user_` 로 시작한다. 대소문자 무관), `reserved_word`(운영자를 사칭하는 낱말이 들어 있다. 대소문자 무관, 밑줄을 빼고 견준다), `taken`(다른 계정이 대소문자만 다른 닉네임까지 포함해 쓰고 있거나, 다른 계정이 비운 지 30일이 지나지 않았거나, 운영자가 자동 닉네임으로 바꾼 옛 닉네임이라 그 회원에게도 30일 보류 중이다 — 그 조치가 취소되면 보류는 그 회원의 것이 된다, ADR-0081), `change_interval`(마지막 변경 뒤 30일이 지나지 않았다. `details.nextChangeAt` 이 다음 변경이 되는 시각. 운영자가 닉네임을 자동 닉네임으로 바꾼 조치를 취소해 그 회원에게 넘어온 옛 닉네임은 그 30일 보류가 서 있는 동안 빼앗긴 모양 그대로(대소문자까지 같음) 이 거절 없이 한 번 고른다. 되찾았다가 다시 바꾼 뒤에는 다른 닉네임처럼 이 거절을 받는다 — ADR-0081), `already_set`(온보딩의 닉네임 설정을 이미 마쳤다. 바꾸려면 `PATCH /api/v1/me`).',
  POST_NOT_EDITABLE:
    '그 글은 지금 작성자가 고칠 수 없다(#46). `details.reason` 이 까닭을 말한다 — `hidden`(운영 정책에 따라 숨긴 글이다. 숨긴 글은 지울 수는 있다).',
  IMAGE_NOT_ALLOWED:
    '올린 파일을 이미지로 받지 않는다(#46 글 이미지, #141 프로필 이미지, 422). `details.reason` 이 까닭을 말한다 — `type`(내용이 JPEG·PNG·WebP·GIF가 아니다 — 프로필 이미지는 JPEG·PNG·WebP가 아니다. 파일 이름이나 보낸 형식은 보지 않는다), `size`(5MB(5,242,880바이트)보다 크다. 본문은 읽기 전에 길이로 거른다 — 그 두 배를 넘게 밝힌 본문은 413 `VALIDATION_ERROR` 이고, 길이(`Content-Length`)를 밝히지 않은 본문은 그 두 배(10MiB)를 밝힌 것으로 셈하며 넘으면 받는 중에 413 이다. 계정마다 끝나지 않은 업로드(답이 끝나고 변환·저장도 끝날 때까지 — 클라이언트가 먼저 끊어도)가 셋일 때의 넷째나, API 프로세스가 받는 중인 업로드 본문에 이 본문의 길이를 더해 64MiB를 넘는 업로드는 — 어느 하나만으로도 — 본문을 읽지 않고 429 `RATE_LIMITED`(`Retry-After` 2초) 다. 그 안이어도 API의 메모리 — 프로세스의 상주 메모리(RSS)와 이미 내준 몫에 이 본문의 길이를 더한 것 — 가 한도(`API_MEMORY_CEILING_MIB`, 비우면 컨테이너의 메모리 한도 448MiB에서 32MiB를 뺀 416MiB) 안에 들 때까지 본문을 읽지 않고 10초까지 기다리고, 들지 않으면 같은 429 다. 받은 본문의 변환도 그 메모리에 변환 하나의 몫(144MiB)과 이미지 읽기에 남겨 두는 몫(읽기의 예산 32MiB 가운데 빈 것)이 들 때까지, 변환 대기열에 든 때부터 10초까지 기다리고, 들지 않으면 아무것도 저장하지 않고 같은 429 다(오너 결정 2026-10-22 답 3). 본문이 30초 동안 한 바이트도 오지 않거나(오너 결정 2026-10-21), 읽기 시작한 지 2분 안에 다 오지 않으면(계속 보내도 — 오너 결정 2026-10-22 (2차)) 끊고 408 `VALIDATION_ERROR` 다. 본문의 형식(`Content-Type`)이 이미지 네 형식(`image/jpeg`·`image/png`·`image/webp`·`image/gif`)이나 `application/octet-stream` 이 아니면 — JSON·텍스트도, 형식이 없어도 — 본문을 읽지 않고 415 `VALIDATION_ERROR` 다: 계정의 업로드가 셋이거나 64MiB 가 찼어도, 밝힌 길이가 10MiB 를 넘어도(413 이 아니다) 415 다. 출처·세션·온보딩의 확인(403 `FORBIDDEN`·401 `UNAUTHENTICATED`·`ONBOARDING_REQUIRED`)은 본문의 형식과 상관없이 이 모두보다 먼저이고 본문을 읽지 않는다, ADR-0073), `pixels`(한 장면이 너무 크다 — 풀 때 드는 메모리로 형식마다 정한 한도(ADR-0073 결정 9-8. PNG는 풀린 뒤의 채널·비트와 인터레이스의 종류마다 잰 한도다 — 알파가 있는 PNG와 16비트 RGB, 인터레이스 RGB는 더 작고(8비트 RGBA 1,970만, 16비트 RGBA 330만 화소) 알파가 없는 회색과 인터레이스가 아닌 8비트 RGB는 5천만(인터레이스 16비트 회색만 약 4,194만)이다. 팔레트는 RGB로, 투명(`tRNS`)이 든 팔레트·회색·RGB는 알파가 있는 것으로 센다, 오너 결정 2026-10-21 (2차). 변환 전체가 드는 메모리로 잰 한도도 있다 — 움직이는 WebP의 장면은 105만, 움직이는 GIF의 장면은 500만, 성분이 넷(CMYK)인 점진적 JPEG는 약 959만 화소까지. 알파가 있는 정지 WebP는 풀 때의 한도(약 895만 화소)까지 받고 340만 화소 안으로 줄여 저장한다(정사각이면 1,843px — 오너 결정 2026-10-22 답 1))나 5천만 화소를 넘거나, 긴 변이 짧은 변의 32배를 넘는다(아주 가는 이미지는 화소보다 훨씬 많은 메모리로 변환된다, 오너 결정 2026-10-21 (2차)). 가로로 길든 세로로 길든 같고, 움직이는 이미지는 한 장면의 두 변이다. 프로필 이미지는 같은 한도를 지나되 움직이는 WebP도 첫 장면만 읽어 정지 WebP로 세고, 파일에서 가운데 정사각형을 먼저 잘라 통째로 푸는 긴 WebP(긴 변이 2,048px을 넘고 짧은 변의 네 배 이상)는 약 790만 화소까지다 — #141, ADR-0079), `frames`(움직이는 이미지의 장면 하나하나는 괜찮지만 모든 장면을 더하면 5천만 화소(움직이는 WebP는 1,200만)를 넘는다 — 장면이 너무 많다), `unreadable`(그 형식이라면서 읽히지 않는다. 성분이 넷보다 많은 JPEG도), `empty`(내용이 없다).',
  COMMENT_NOT_ALLOWED:
    '그 자리에는 새 댓글을 받지 않는다(#48). `details.reason` 이 까닭을 말한다 — `post_hidden`(운영 정책에 따라 숨긴 글이다), `post_deleted`(작성자가 지운 글이다. 댓글이 달려 자리표시로 남은 글), `parent_hidden`(답하려는 댓글이나 대댓글이 숨긴 것이다), `parent_deleted`(답하려는 댓글이 지워져 자리표시로 남은 것이다). 화면에서 빠진 글이나 댓글(아래가 없는 지운 것)은 `NOT_FOUND` 다.',
  COMMENT_NOT_EDITABLE:
    '그 댓글은 지금 작성자가 고칠 수 없다(#48). `details.reason` 이 까닭을 말한다 — `hidden`(운영 정책에 따라 숨긴 댓글이다. 숨긴 댓글은 지울 수는 있다).',
  LIKE_NOT_ALLOWED:
    '그 글이나 댓글은 지금 좋아요를 받지 않는다(#49). 좋아요 취소도 같다. `details.reason` 이 까닭을 말한다 — `deleted`(작성자가 지워 자리표시로 남은 글이나 댓글이다), `hidden`(운영 정책에 따라 숨긴 글이나 댓글이다). 화면에서 빠진 글이나 댓글(아래가 없는 지운 것)은 `NOT_FOUND` 다.',
  NOTICE_PIN_LIMIT_REACHED:
    '이미 공지 3개가 고정되어 있어 더 고정할 수 없다(#138). `details.limit` 이 동시에 고정할 수 있는 수다. 자동으로 풀리는 공지는 없으니 하나를 풀고(`POST /api/v1/admin/notices/{noticeId}/unpin`) 다시 고정한다.',
  NOTICE_EDIT_CONFLICT:
    '공지 수정 화면을 연 뒤 그 공지가 먼저 고쳐졌다 — 누가 고쳤든(다른 운영자든 같은 운영자의 다른 탭이든) 같다(#138, 오너 결정 2026-10-21). 아무것도 바꾸지 않았다. 요청의 `expectedEditedAt` 이 공지의 지금 `editedAt` 과 다르다 — `details.editedAt` 이 지금의 판이다(한 번도 고치지 않았으면 null). 최신 공지를 다시 읽고(`GET /api/v1/admin/notices/{noticeId}`) 그 `editedAt` 으로 다시 보낸다.',
  SERIES_CONFLICT:
    '시리즈의 상태·규칙·회차 또는 연결한 일정이 바뀌었거나 같은 기간의 회차가 이미 있다. 최신 내용을 확인한 뒤 다시 요청한다.',
  ISSUE_TRIAGE_CONFLICT:
    '검토 중 이슈의 승격 조건이나 수집 출처·전송 승인 상태가 바뀌어 저장하지 않았다(#439). 목록을 다시 읽고 근거와 출처의 현재 수집 주소, 전송 허용 여부를 확인한다.',
  CALENDAR_EDIT_CONFLICT:
    '운영 캘린더에서 수정이나 취소를 시작한 뒤 그 일정이 바뀌었다(#435). 요청의 `expectedUpdatedAt`과 현재 `updatedAt`이 달라 저장하지 않았다. 목록을 다시 읽고 바뀐 일정과 담당자를 확인한 뒤 수정하거나 취소한다.',
  REPORT_NOT_ALLOWED:
    '신고를 받지 않았다(#50). `details.reason` 이 까닭을 말한다 — `own`(자기 글·댓글·프로필이다), `duplicate`(같은 사람 — 본인확인한 번호가 같은 사람 — 이 그 대상에 낸 신고가 아직 처리되지 않았다. 처리된 뒤에는 다시 신고할 수 있다), `deleted`(작성자가 지워 자리표시로 남은 글이나 댓글이다), `hidden`(운영 정책에 따라 숨긴 글이나 댓글이다). 화면에서 빠진 글이나 댓글(아래가 없는 지운 것)과 없는 프로필은 `NOT_FOUND` 다.',
  REPORT_LIMITED:
    '신고를 받지 않았다(#50, 429). 같은 사람(본인확인한 번호)이 지난 24시간에 낸 신고가 `details.limit`(20)건이다. `details.retryAfterSeconds` 는 그 가운데 가장 오래된 신고가 24시간을 넘는 때까지의 초를 분 단위로 올린 값이다. 운영자 계정에는 한도가 없다.',
  MODERATION_NOT_ALLOWED:
    '운영 조치나 신고 처리를 받지 않는다(#50). `details.reason` 이 까닭을 말한다 — `own`(처리하는 운영자 자신의 글·댓글·프로필이거나 그것에 들어온 신고다. 다른 운영자가 처리한다), `hidden`(이미 숨긴 글이나 댓글이다), `deleted`(작성자가 지운 글이나 댓글이다), `nothing_to_remove`(지울 소개나 이미지가 없거나 이미 자동 닉네임이다), `cancelled`(이미 취소한 조치다), `resolved`(이미 처리한 신고다), `not_theirs`(경고·작성 제한의 대상이나 계정 제한 요청의 대상이 그 회원의 것이 아니다 — 계정 제한은 승인 때 다시 본다), 그리고 작성 제한(#185)의 감경·조기 해제에서 `not_restriction`(작성 제한이 아닌 조치다), `ended`(이미 끝난 작성 제한이다), `not_earlier`(감경의 새 종료 시각이 지금의 종료 시각보다 앞이 아니다 — 무기한이면 어느 시각이든 앞이다), `end_passed`(감경의 새 종료 시각이 이미 지났다. 지금 끝내려면 조기 해제), `approval_required`(계정 제한(#139)은 이 경로로 감경·조기 해제·취소하지 않는다. 다른 운영자의 승인을 받는 요청으로 한다). 계정 제한의 요청과 그 승인에서는 `not_account_restriction`(계정 제한이 아닌 조치다), `own`(요청하는 운영자 자신이나 승인·거절하는 운영자 자신에 관한 계정 제한이다), 그리고 감경·조기 해제·취소를 요청할 때와, 요청 뒤 제한이 바뀌어 할 일이 없어진 요청을 승인할 때의 `cancelled`(취소된 계정 제한이다), `ended`(이미 끝난 계정 제한이다 — 취소는 끝난 것도 받는다), `not_earlier`·`end_passed`(감경만 — 위와 같다). 승인 때면 아무것도 쓰지 않고 그 요청은 거절로 닫는다(요청한 운영자는 철회할 수 있다). 계정 제한의 모든 요청에서 `no_decider`(요청하는 운영자와 대상 회원 말고는 결정할 운영자가 없다 — 요청을 받지 않는다, 오너 결정 2026-10-23). 경고·작성 제한과 계정 제한의 걸기 요청·그 승인에서 `closed`(본인이 탈퇴한 계정이다 — 새 조치를 받지 않는다, #140. 글·댓글의 숨김과 앞선 조치의 취소는 받고, 닉네임 강제 변경·소개 비우기·이미지 삭제는 `nothing_to_remove` 다).',
  RESTRICTED:
    '운영자의 제한 때문에 그 동작을 받지 않는다(#185·#139, 403). `details.kind` 가 어느 제한인지(`writing` — 작성 제한, `account` — 계정 제한), `details.endsAt` 이 그 제한이 끝나는 시각을 말한다(`null` 이면 무기한, 운영자가 풀 때까지). 계정 제한(다른 운영자가 승인해야 서는 제한) 중에는 새 주문(#119)·시장 제안(#77)·탈퇴(#140)와 공개 프로필 항목의 새 값을 받지 않고(걸려 있던 대기 주문은 제한을 승인할 때 취소되고, 본인의 주문 취소는 막지 않는다 — #178), 글·댓글 쓰기와 좋아요·신고·관심 등록, 판정 이의(#175)의 제출과 철회는 그대로 된다. 둘 다 막는 동작(공개 프로필 항목의 새 값)은 더 늦게 끝나는 제한을 말한다(같이 끝나면 계정 제한). 작성 제한 중에는 글·댓글·대댓글 쓰기, 자기 글·댓글 수정, 글 이미지 올리기와 공개 프로필 항목의 새 값(닉네임 바꾸기, 소개 쓰기, 관심 카테고리 더하기, 프로필 이미지 올리기)을 받지 않는다 — 자기 글·댓글 지우기, 좋아요, 신고, 소개 비우기·관심 카테고리 빼기·프로필 이미지 지우기, 시간대 같은 비공개 설정과 판정 이의(#175)의 제출·철회는 그대로 된다. 운영 공지(#138)의 쓰기·수정·고정과 공지 편집기의 이미지 올리기(`POST /media/images?purpose=notice` — 관리자의 올림만)는 작성 제한 중인 운영자에게도 막지 않는다(오너 결정 2026-10-23 답 13). 제한이 여럿이면 가장 늦게 끝나는 것의 시각이다(무기한이 있으면 `null`). 기간제 제한은 그 시각이 지나면 저절로 풀린다. 본인은 `GET /me/moderation/restriction` 으로 종류마다 같은 종류와 끝을 읽는다(`restriction` — 작성 제한, `accountRestriction` — 계정 제한). 웹의 거절은 끝나는 때와 조치·신고 내역(이의 안내가 있는 곳)으로 가는 링크를 보인다(글 이미지 올리기의 거절 토스트는 막힌 것과 끝의 문장뿐이고 링크가 없다 — 오너 결정 2026-10-23 답 12) — 이의 문장과 기한은 거절에 싣지 않는다.',
  WRITE_LIMITED:
    '작성 빈도 제한에 걸려 아무것도 쓰지 않았다(#187, 429). 계정이 아니라 본인확인한 번호(키 있는 해시)마다 세고, 지운 글·댓글도 센다. 운영자 계정에는 없다. `details.reason` 이 걸린 한도를, `details.limit` 이 그 수를 말한다 — `posts_10m`(근거 글 10분에 3개), `posts_24h`(근거 글 24시간에 20개), `comments_1m`(댓글·대댓글 합쳐 1분에 5개), `comments_24h`(댓글·대댓글 24시간에 200개), `edits_10m`(글·댓글 수정 합쳐 10분에 10번), `edits_24h`(수정 24시간에 50번), `uploads_24h`(글 이미지·프로필 이미지 합쳐 24시간에 50장). 아무것도 바꾸지 않는 수정은 세지 않는다. `details.retryAfterSeconds` 는 같은 쓰기가 모든 한도를 지나는 때까지의 초를 분 단위로 올린 값(60의 배수)이다 — 그 번호의 다른 계정이 쓴 것도 세므로 남의 쓰기 시각을 초까지 알리지 않는다.',
  CLOSURE_NOT_ALLOWED:
    '탈퇴(#140)를 받지 않는다. `details.reason` 이 까닭을 말한다 — `admin`(관리자 권한이 있는 계정이다. 권한을 회수받은 뒤에 탈퇴한다, ADR-0069 결정 1 #57-17), `unsettled_contracts`(정산되지 않은 계약이 있다. 모두 정산된 뒤에 탈퇴한다, #57-16), `payment_in_progress`(진행 중인 결제·환불이 있다, 결정 7), `orders_awaiting_recovery`(원장 장애로 멈춘 시장에 복구를 기다리는 대기 주문이 있다 — 그 잠금은 복구 때까지 남고 탈퇴한 계정은 잠긴 Coin을 둘 수 없다, #178). 그 밖의 대기 주문은 탈퇴하면서 취소 완료(탈퇴)로 끝나고 풀린 Coin도 함께 소멸한다. 작성 제한·계정 제한 중이면 `RESTRICTED` 다. 승인을 기다리는 계정 제한 요청은 탈퇴를 막지 않는다(탈퇴 때 거절로 닫힌다).',
  ACCOUNT_CLOSED:
    '본인이 탈퇴한 계정이다(#140). 다시 로그인하지 못하고 프로필이 바뀌지 않으므로 관리자 권한 부여를 받지 않는다. 운영자가 Coin을 주거나 거두는 경로는 없다(#116, ADR-0109) — 그 계정의 원장은 탈퇴 소멸에서 끝나고 DB가 그 뒤의 기록을 받지 않는다.',
  PROPOSAL_LIMITED:
    '시장 제안을 받지 않았다(#77). 한도는 계정이 아니라 본인확인한 번호(키 있는 해시)로 센다. 운영자 계정에는 한도가 없다. `details.reason` 이 걸린 한도를, `details.limit` 이 그 수를 말한다 — `pending`(처리 대기(접수·검토) 제안이 5건이다. 하나가 채택·반려·철회되면 다시 낼 수 있어 `details.retryAfterSeconds` 는 `null`), `daily`(직전 24시간에 3건을 냈다. 그 뒤 철회·반려된 것도 센다. `details.retryAfterSeconds` 가 가장 오래된 것이 24시간을 벗어나기까지의 초를 분 단위로 올린 값).',
  OPEN_ITEMS_MISSING:
    "시장이 개설 항목 검사를 통과하지 못해 초안을 벗어날 수 없다(#17, #23, #22 — 검수 제출과 승인(#78)). `details` 가 빠진 항목마다 하나씩 검사의 순서로 온다 — `path` 가 `['title']`(질문이 비었다), 규칙 항목인 `['description']`(배경이 비었다)·`['yesExplanation']`·`['noExplanation']`(YES·NO 쉬운 설명이 비었다, #400)·`['yesCondition']`·`['noCondition']`·`['eventDeadline']`(사건 기한이 없다)·`['primarySource']`(1차 출처가 없거나 이름·주소 가운데 하나가 비었다)·`['fallbackSources']`(적은 대체 출처의 이름·주소 가운데 하나가 비었다 — 대체 출처가 없는 것은 빠진 것이 아니다)·`['fallbackCondition']`(대체 출처가 있는데 전환 조건이 비었다)·`['judgementAsOf']`(판정 기준 시점이 비었다, #400)·`['longDelayDays']`(장기 지연 기한이 없다)·`['delayHandling']`(취소·연기·자료 미발표 처리가 비었다), 시각인 `['closeAt']`(거래 마감 시각 — 저장된 시장에는 늘 있어 빠지지 않는다)·`['scheduledJudgementAt']`(예정 판정 시각이 없다)·`['judgementTimeZone']`(판정 기준 시간대가 없다), `['timeOrder']`(시각 순서 — 예정 개장 < 거래 마감 ≤ 예정 판정, 사건 기한 ≤ 예정 판정을 분 단위로 본다. `message` 가 어긴 규칙을 `, ` 로 잇는다. DB 의 CHECK 가 같은 순서를 지키므로 저장된 시장에서는 나오지 않는다), `['leadClose']`(선행 마감 — 발표 예정 시각이 있으면 거래 마감이 그보다 출시 설정 `market.lead_close_gap` 의 분 이상 앞서야 한다. 그 설정이 미정이면 `message` 가 `gap undecided` 이고, 발표 예정 시각이 없음인 시장은 상관없다), `['category']`(새 시장을 둘 수 없는 카테고리다 — 숨겼거나, 부모를 숨겼거나, 하위 분류가 있는 상위다. `message` 가 그 까닭이다), `['tags']`(태그가 1개 이상 5개 이하가 아니다), `['priceProtection']`(가격 보호 폭이 없다 — 시장의 폭도, 검수 제출이 넣을 출시 설정 `order.price_protection_ticks` 도 미정이다, #119). 예정 개장 시각(`['scheduledOpenAt']`)은 #404 부터 초안의 선택 항목이라 빠진 항목이 아니다 — 승인이 공개 방식(`openTiming`)으로 정한다(ADR-0226, M15-D11). #400 의 세 항목(YES·NO 쉬운 설명, 판정 기준 시점)은 관리자 폼(제안 채택 포함)으로 만든 초안에만 묻고, 시드 초안과 0090 전에 있던 시장(`legacy_open_items`, M15-D40)에는 비어도 빠진 것이 아니다. 승인은 제출 때 저장한 선행 마감 간격으로 다시 본다. 개장(#21 — 워커가 예정 개장 시각에, 또는 그 시각이 지난 뒤의 승인(공개 방식이 없는 것, ADR-0226)·예정 개장 시각 변경이 그 자리에서)은 이 검사를 다시 하지 않는다.",
  MARKET_VALIDATION_FAILED:
    "개설 검수의 승인(#78)을 받지 않는다(#402, ADR-0224). 서버가 승인하는 내용 버전에 자동 검증을 다시 돌려 오류(M15-D9)를 찾았다 — 경고 무시 사유(`warningReason`)를 적어도 넘어가지 않는다. `details` 가 실패한 오류 검사마다 하나씩 검사의 순서로 온다 — `path` 가 검사 이름, `message` 가 그 검사가 가리킨 것을 `, ` 로 잇는다. 승인에서 이 거절은 `['knownResultByDate']`, `message` `eventDeadline` 이다(날짜로 결과가 이미 확인된다 — 사건 기한이 승인 시각에 이미 지났거나 예정 개장 시각과 같거나 앞선다). 그 앞의 검사가 나머지 오류를 먼저 거절한다 — 필수 항목 누락·판정 출처 주소 누락·시각 순서·선행 마감은 `OPEN_ITEMS_MISSING` 으로, 지난 발표 예정 시각은 선행 마감이 거래 마감을 그 앞에 두므로 지난 거래 마감(`VALIDATION_ERROR`, `path` `['closeAt']`)으로. 관리자 상세의 `review.validation` 과 저장된 실행은 그 검사들(`sourceUrl`, `knownResultByDate` 의 `scheduledAnnouncementAt`)도 보인다. 경고(제목 비교어와 YES 조건, 예외 칸의 취소·연기·자료 미발표, 배경 2\\~4문장)는 이 거절이 아니다 — 경고가 있는데 `warningReason` 이 없으면 `VALIDATION_ERROR`(`path` `['warningReason']`)로 거절한다.",
  DISPUTE_NOT_ALLOWED:
    '판정 이의(#175)를 받지 않는다 — 제재 이의(이메일)와 다르다. `details.reason` 이 까닭을 말한다. 제출(`POST /markets/{id}/disputes`)은 이 순서로 묻는다 — `not_provisional`(시장이 잠정 결과가 아니다: 아직 판정 전이거나 이미 확정했다), `stale_version`(본문의 `judgementVersion` 이 시장의 지금 판정 버전이 아니다 — 화면이 본 결과를 판정 정정(#176)이 바꿨다. 새 버전에는 다시 낼 수 있다), `deadline_passed`(이의 기한이 지났다 — 서버 DB 시계로 기한과 같은 밀리초부터), `admin`(관리자 계정이다 — 관리자는 거래하지 않고 이의를 처리한다), `no_fill`(그 시장에 체결 이력이 없다 — 체결의 어느 쪽이든 된다), `duplicate`(그 판정 버전에 이미 낸 이의가 있다 — 철회한 것도 센다). 계정 제한·작성 제한은 거절하지 않는다. 철회(`POST /me/disputes/{disputeId}/retract`)는 `retracted`(이미 철회했다)·`decided`(기각·수용됐거나 정정으로 종결됐다 — 정정이 반려·철회되어 수용에서 검토 중으로 돌아온 이의는 기한 안에 다시 철회할 수 있다, #176), 그다음 `deadline_passed`. 기각·수용(`POST /admin/markets/{id}/disputes/{disputeId}/dismiss`·`accept`)은 `retracted`·`decided`, 그다음 `registrant`(그 판정 버전을 등록한 관리자다 — 승인한 관리자는 처리할 수 있다)·`own`(그 이의를 낸 계정이다 — 이의를 낸 뒤 관리자 역할을 받았다). 다른 계정의 이의, 그 시장에 없는 이의, 공개되지 않은 시장은 `NOT_FOUND` 다.',
  ORDER_INTAKE_CLOSED:
    "새 주문을 받지 않는다(#119, 409) — 주문 행을 쓰지 않으므로 요청 ID 는 그대로 쓸 수 있다. 출시 설정 `order.accepting` 이 참이 아니면(미정·거짓) 누구의 주문도(운영 마켓메이커 포함) 받지 않는다. 가격 보호 폭이 없는 거래 중인 시장(#119 배포 전에 검수에 낸 것)의 즉시 거래 주문도 거래 마감 시각 전이면 이것이고 `details[0].path` 가 `['priceProtection']` 다(지정가 주문은 받는다) — 그런 시장의 즉시 거래 견적(`POST /markets/{id}/quote`, #179)도 같은 답이다. 거래 중이 아닌 시장(일시 중단·개장 예정 등)과 서버 DB 시각으로 거래 마감 시각이 지난 거래 중 시장(#120 — 워커가 마감하기 전)은 폭이 없어도 그 거절이 먼저라, 주문은 지정가까지 그 사유(마감 시각이 지난 시장은 `closed`)를 단 거절 주문으로(그 행이 요청 ID 를 쓴다), 견적은 그 사유의 거절 견적으로 답한다. 대기 주문·취소·호가와 주문 기록 조회, 견적은 막지 않는다(`order.accepting` 은 견적·호가 조회를 닫지 않는다). 시장·자산·호가 때문에 거절된 주문은 오류가 아니라 거절 사유를 단 주문으로 답한다.",
  REGRANT_NOT_ALLOWED:
    "재지급(#74, ADR-0155)을 하지 않았다 — 아무것도 쓰지 않았고 기다리는 신청도 남지 않으므로 까닭이 풀리면 같은 요청 ID 로 다시 신청한다. `details` 는 `GET /api/v1/me/regrant` 와 같은 꼴(`RegrantStatus`)로 해당하는 까닭을 모두 이 순서로 `refusals` 에 싣고 수치를 함께 싣는다 — `not_ready`(출시 설정 여섯 가운데 미정이 있다: '준비 중', 수치는 모두 null), `admin`(관리자 권한이 있는 계정이다 — 권한이 있는 동안은 받지 않고 회수되면 다시 받는다, ADR-0156), `held`(대사 차이로 계정의 원장이 보류 중이다, #93), `no_start_grant`(시작 지급을 받지 않은 계정이다: 미완료·대기·취소·같은 번호 재가입), `not_exhausted`(가용 Coin 이 소진 기준액 `thresholdCoin` 보다 많다), `live_orders`(대기·부분 체결 주문이 있다), `unsettled_positions`(정산되지 않은 시장에 보유 수량이 있다), `waiting`(마지막 재지급 — 없으면 시작 지급 — 뒤 대기기간이 지나지 않았다, `waitUntil`), `period_limit`(최근 `periodDays` 일 안 재지급이 `periodLimit` 회다, `nextPeriodAt` 에 하나가 풀린다), `total_cap`(이번 지급액 `amountCoin` 을 더하면 평생 누적 상한 `totalCapCoin` 을 넘는다 — 남은 만큼 깎아 주지 않는다, `remainingCapCoin`). 계정 제한 중이면 `RESTRICTED` 다.",
  SIGNUP_ALLOWLIST_NOT_ALLOWED:
    '가입 허용 목록(#330, ADR-0174)을 바꾸지 않았다 — 아무것도 쓰지 않았다. `details.reason` 이 까닭을 말한다 — `last_entry`(목록의 마지막 항목은 하나씩 빼기로 빼지 못한다. 목록이 비면 누구나 가입하므로 비우기는 다른 관리자의 승인으로만 한다), `empty`(빈 목록은 비우기를 요청할 수 없다), `clear_pending`(결정을 기다리는 비우기 요청이 이미 있다).',
  PRICE_ALERT_NOT_ALLOWED:
    '관심 시장의 가격 변동 알림(#146, ADR-0183)을 켜지 않았다 — 아무것도 쓰지 않았다. `details.reason` 이 까닭을 말한다 — `not_watched`(관심 등록하지 않은 시장), `market_ended`(거래 마감 시각이 지났거나 거래가 끝난 시장 — 개장 예정·거래 중·일시 중단이고 서버 DB 시각으로 거래 마감 시각 전이어야 켠다, 146-8). 끄기는 거절하지 않는다.',
  RELEASE_SETTING_NOT_ALLOWED:
    '출시 설정을 바꾸지 않았다(#331, ADR-0175) — 아무것도 쓰지 않았고, 승인이 거절되면 요청은 대기로 남는다(반려하거나 요청자가 철회한다). `details.reason` 이 까닭을 말한다 — `request_pending`(그 항목에 결정을 기다리는 2인 변경 요청이 이미 있다. 항목마다 하나), `stale`(요청 뒤 항목의 상태·값이 바뀌어 요청이 본 값과 다르다), `requester_ineligible`(요청한 관리자가 더는 관리자가 아니거나 탈퇴했다).',
  INTERNAL: '그 밖의 서버 오류. 본문에 내부 사정을 담지 않는다.',
};

/** 레이트 리밋 버킷별 적용 라우트. 버킷 목록·스코프·한도는 소스에서 읽는다. */
const RATE_LIMIT_ROUTES = {
  default:
    '이미지 읽기(`mediaRead`)를 뺀 모든 HTTP 라우트. 아래 `user`·`email` 버킷을 지목한 라우트도 여기에 함께 들어간다(주소 하나당 API 전체 합산).',
  mediaRead:
    '`GET /api/v1/media/{mediaId}`(근거 글의 이미지 읽기, 304 포함). `default` 대신 이 버킷에만 든다(오너 결정 2026-10-19, ADR-0073) — API가 이미지를 쓸 때마다 다시 확인하므로(no-cache + ETag) 이미지를 그릴 때마다 요청이 하나이고, 썸네일이 있는 목록이나 이미지가 많은 글을 읽는 것만으로 기본 100/분에 닿을 수 있어서다. PLAN 7.5 의 표에는 없다.',
  charge: '`POST /api/v1/payments/charge`',
  coupon: '`POST /api/v1/coupons/redeem`',
  searchHistory:
    '`POST /api/v1/me/search-history`(제출한 검색어 기록). 기록마다 남는 행이라(보관 기간 없음) 계정마다 센다. 웹은 거절된 기록을 버리고 검색은 그대로 간다.',
  phoneVerification:
    '`POST /api/v1/me/phone-verification/code`(본인확인 인증번호 요청). 계정마다 센다. 발송 수 자체는 이 버킷이 아니라 DB 의 고정 한도(60초 간격, 계정·번호마다 24시간 10번, `PHONE_VERIFICATION_LIMITED`)가 막고, 이 버킷은 그 한도에 거절당할 요청을 스크립트가 쏟아 내는 속도를 막는다.',
  consent:
    '`POST /api/v1/me/consents`(약관 동의와 MY 설정의 마케팅 정보 수신 켜고 끄기). 계정마다 센다. 바뀐 답마다 고치지 못하고 보존기간 동안 남는 동의 기록 행이 쌓이므로(선택 항목인 마케팅 정보 수신은 MY 설정에서 몇 번이든 켜고 끌 수 있다), 주소 버킷만으로는 한 계정이 보낼 주소가 있는 만큼 기록을 늘릴 수 있다. 동의 단계는 한 번(개정 뒤 다시 묻는 때에 한 번 더) 보내고, MY 설정의 마케팅 스위치는 바꿀 때마다 한 번 보낸다.',
  email:
    '메일을 보내는 경로 — `POST /api/v1/auth/register` 와 `/api/auth/*` 의 `/change-email`, `/send-verification-email`, `/request-password-reset`, `/forget-password`. 시도 자체를 센다(시도가 곧 피해다). `/change-email` 만은 **로그인한 요청만** 센다(세션 없는 요청은 401 이고 아무에게도 메일이 가지 않으므로): 먼저 **요청한 계정**의 버킷을, 그다음 `newEmail` 의 버킷을 — 인증된 계정의 확인 메일은 본문의 주소가 아니라 계정이 이미 가진 주소로 가고, 계정을 먼저 세야 한 계정이 1분에 다섯 주소까지만 지목할 수 있기 때문이다. `GET /verify-email` 도 링크가 메일을 보내는 종류(이메일 변경의 **확인** 링크: 누를 때마다 새 주소에 다시 보낸다)이면 그 수신 주소로 센다 — 토큰은 1시간짜리 무상태 JWT 라 누른다고 소모되지 않기 때문이다. 서명이 유효한 토큰만 세고, 변경을 적용하는 **검증** 링크는 메일을 보내지 않으므로 세지 않는다.',
  signIn:
    '`/api/auth/sign-in/email`. 시도를 세되 **성공한 로그인이 버킷을 지운다** — 비밀번호가 맞은 로그인은 공격이 아니고, 그것까지 남기면 공유 계정이 쓰이는 것만으로 스스로 잠긴다. `/api/auth/*` 전체는 이와 별도로 `default`(주소) 버킷에도 들어간다.',
};

/** 레이트 리밋 스코프의 뜻(`RateLimitScope`). */
const RATE_LIMIT_SCOPES = {
  ip: '클라이언트 주소 (라우트를 가리지 않고 버킷마다 하나. 요청 하나는 주소 버킷 하나에만 든다)',
  user: '로그인 계정 (라우트별)',
  email: '본문이 지목한 이메일 주소 (라우트별)',
};

// =================================================================================================
// 정적 템플릿 끝. 아래는 전부 기계적이다.
// =================================================================================================

/**
 * `HttpStatus.<NAME>` → 숫자. @nestjs/common 을 import 하지 않는 이유는 두 가지다: 이 스크립트는
 * 빌드 없이 저장소 루트에서 돌고, 여기 필요한 것은 Nest 의 enum 이 아니라 HTTP 의 숫자다. 목록에
 * 없는 이름이 나오면 멈춘다 — 조용히 넘기면 문서가 틀린 상태를 답하게 된다.
 */
const HTTP_STATUS_NUMBERS = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
};

function read(file) {
  return readFileSync(file, 'utf8');
}

/**
 * `export const NAME = [ 'a', 'b' ] as const;` 의 문자열 원소들. 첫 \`]\` 까지만 본다 — 이 저장소의
 * 해당 선언들은 모두 평평한 문자열 배열이라 그 이상이 필요 없고, 중첩이 생기면 결과가 이상해지는
 * 대신 아래 교차 검증에서 걸린다. 원소 사이의 주석은 지우고 읽는다(#80: 주석의 따옴표가 값이 되지
 * 않게) — 괄호는 여전히 주석에 쓰지 않는다.
 */
function stringArrayConst(source, name, file) {
  const block = new RegExp(`export const ${name}[^=]*=\\s*\\[([^\\]]*)\\]`).exec(source);
  if (!block) fail(`${name} not found in ${file}`);
  // 목록 안의 주석은 값이 아니다 — 주석의 따옴표(an open market's 처럼)를 값으로 읽지 않게 먼저 지운다.
  const listed = block[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const values = [...listed.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  if (values.length === 0) fail(`${name} in ${file} listed no values`);
  return values;
}

/** `export const NAME = 123;` / `= 16_384;` 의 숫자. */
function numberConst(source, name, file) {
  const match = new RegExp(`export const ${name}[^=]*=\\s*([\\d_]+);`).exec(source);
  if (!match) fail(`${name} not found in ${file}`);
  return Number(match[1].replaceAll('_', ''));
}

/** `export const NAME = 'value';` 의 문자열. */
function stringConst(source, name, file) {
  const match = new RegExp(`export const ${name}[^=]*=\\s*'([^']*)';`).exec(source);
  if (!match) fail(`${name} not found in ${file}`);
  return match[1];
}

/** `HTTP_STATUS_BY_CODE` 를 코드 → 숫자로 읽는다. */
function statusByCode(source) {
  const block = /export const HTTP_STATUS_BY_CODE[^{]*\{([^}]*)\}/.exec(source);
  if (!block) fail(`HTTP_STATUS_BY_CODE not found in ${APP_ERROR_TS}`);
  const statuses = {};
  for (const [, code, name] of block[1].matchAll(/(\w+):\s*HttpStatus\.(\w+)/g)) {
    const status = HTTP_STATUS_NUMBERS[name];
    if (status === undefined) {
      fail(`HttpStatus.${name} (code ${code}) is unknown; add it to HTTP_STATUS_NUMBERS`);
    }
    statuses[code] = status;
  }
  return statuses;
}

/** `RATE_LIMIT_BUCKETS` 를 선언 순서대로 읽는다. */
function rateLimitBuckets(source) {
  const block = /export const RATE_LIMIT_BUCKETS = \{([\s\S]*?)\n\} as const/.exec(source);
  if (!block) fail(`RATE_LIMIT_BUCKETS not found in ${RATE_LIMIT_TS}`);
  const buckets = [
    ...block[1].matchAll(/^\s*(\w+):\s*\{\s*scope:\s*'(\w+)',\s*limit:\s*(\d+)/gm),
  ].map(([, name, scope, limit]) => ({ name, scope, limit: Number(limit) }));
  if (buckets.length === 0) fail(`RATE_LIMIT_BUCKETS in ${RATE_LIMIT_TS} listed no buckets`);
  return buckets;
}

/** 표 한 칸: 줄바꿈을 없애고 `|` 를 이스케이프한다(요약문은 문서에서 그대로 온다). */
function cell(text) {
  return String(text).replaceAll(/\s+/g, ' ').replaceAll('|', '\\|').trim();
}

/**
 * 열 너비를 맞추지 않는 이유: `설명` 칸에는 400자가 넘는 요약도 들어 있어서, 정렬하면 모든 행이
 * 그 폭으로 늘어난다. 렌더링 결과는 어차피 같다. (docs/API.md 는 .prettierignore 에 있어 prettier
 * 가 다시 정렬하지도 않는다.)
 */
function table(headers, rows) {
  const lines = [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.map(cell).join(' | ')} |`);
  return lines.join('\n');
}

// ---- 입력 --------------------------------------------------------------------------------------

const document = JSON.parse(read(OPENAPI_PATH));
const errorCodes = stringArrayConst(read(ERRORS_TS), 'ERROR_CODES', ERRORS_TS);
const errorStatuses = statusByCode(read(APP_ERROR_TS));

const rateLimitSource = read(RATE_LIMIT_TS);
const buckets = rateLimitBuckets(rateLimitSource);
const windowSeconds = numberConst(rateLimitSource, 'RATE_LIMIT_WINDOW_SECONDS', RATE_LIMIT_TS);

const realtimeSource = read(REALTIME_TS);
const realtime = {
  namespace: stringConst(realtimeSource, 'REALTIME_NAMESPACE', REALTIME_TS),
  resyncEvent: stringConst(realtimeSource, 'RESYNC_EVENT', REALTIME_TS),
  exceptionEvent: stringConst(realtimeSource, 'REALTIME_EXCEPTION_EVENT', REALTIME_TS),
  eventTypes: stringArrayConst(realtimeSource, 'REALTIME_EVENT_TYPES', REALTIME_TS),
  subscribeMax: numberConst(realtimeSource, 'REALTIME_SUBSCRIBE_MAX', REALTIME_TS),
  roomsMax: numberConst(realtimeSource, 'REALTIME_ROOMS_MAX', REALTIME_TS),
  maxMessageBytes: numberConst(realtimeSource, 'REALTIME_MAX_MESSAGE_BYTES', REALTIME_TS),
  messagesPerWindow: numberConst(realtimeSource, 'REALTIME_MESSAGES_PER_WINDOW', REALTIME_TS),
};

// ---- 교차 검증: 정적 표가 소스보다 낡으면 여기서 멈춘다 -----------------------------------------

for (const code of errorCodes) {
  if (errorStatuses[code] === undefined) fail(`${code} has no HTTP status in ${APP_ERROR_TS}`);
  if (ERROR_NOTES[code] === undefined) fail(`${code} has no Korean note; add one to ERROR_NOTES`);
}
for (const code of Object.keys(errorStatuses)) {
  if (!errorCodes.includes(code)) fail(`${code} has an HTTP status but is not in ERROR_CODES`);
}
const documentedCodes = document.components?.schemas?.ErrorCode?.enum;
if (!Array.isArray(documentedCodes)) fail('components.schemas.ErrorCode.enum is missing');
for (const code of documentedCodes) {
  if (!errorCodes.includes(code)) fail(`the document names ${code}, which ERROR_CODES does not`);
}
for (const bucket of buckets) {
  if (RATE_LIMIT_ROUTES[bucket.name] === undefined) {
    fail(`rate-limit bucket '${bucket.name}' has no route note; add one to RATE_LIMIT_ROUTES`);
  }
  if (RATE_LIMIT_SCOPES[bucket.scope] === undefined) {
    fail(`rate-limit scope '${bucket.scope}' has no note; add one to RATE_LIMIT_SCOPES`);
  }
}
for (const type of realtime.eventTypes) {
  if (REALTIME_EVENTS[type] === undefined) {
    fail(`realtime event '${type}' has no note; add one to REALTIME_EVENTS`);
  }
}

// ---- 오퍼레이션 --------------------------------------------------------------------------------

/**
 * A path item's own keys are read in the order the document wrote them (`patch` before `delete`
 * on /admin/charge-packages/{id}, which is the order the controller declares); anything that is
 * not one of these is metadata (`parameters`, `summary`, `$ref`) and is skipped.
 */
const HTTP_METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const VERSIONED_PREFIX = '/api/v1/';

/**
 * 한 오퍼레이션이 문서화한 오류 코드들. `@ApiErrors` 가 상태 하나당 응답 하나를 만들고 그 상태를
 * 공유하는 코드들을 `description` 에 `' | '` 로 이어 두므로, 4xx·5xx 응답의 description 이 곧
 * 코드 목록이다. 429 만은 `openapi/document.ts` 의 `addGlobalResponse` 가 같은 모양으로 모든
 * 오퍼레이션에 붙인다(주소 버킷은 라우트를 가리지 않는다) — 그래서 표의 모든 행에 `RATE_LIMITED` 가
 * 있다. 코드가 아닌 문장이 그 자리에 오면(다른 데코레이터가 4xx 를 문서화했다면) 멈춘다:
 * 조용히 넘기면 표의 `오류` 칸이 문장 하나를 코드인 척 싣게 된다.
 */
function errorCodesOf(operation, where) {
  const codes = [];
  for (const [status, response] of Object.entries(operation.responses ?? {})) {
    if (Number(status) < 400) continue;
    const description = response.description ?? '';
    if (description.trim() === '') fail(`${where}: response ${status} documents no error code`);
    for (const code of description.split('|').map((part) => part.trim())) {
      if (!errorCodes.includes(code)) {
        fail(`${where}: response ${status} names '${code}', which is not an error code`);
      }
      if (errorStatuses[code] !== Number(status)) {
        fail(
          `${where}: ${code} is documented as ${status} but HTTP_STATUS_BY_CODE says ` +
            `${String(errorStatuses[code])}`,
        );
      }
      codes.push(code);
    }
  }
  // 전역 응답이 빠지면 CI 의 drift 검사는 그것을 잡지 못한다(재생성물을 함께 커밋하면 초록이다).
  // 주소 버킷이 모든 라우트에 걸리는 한 429 가 없는 오퍼레이션은 문서의 오류이므로 여기서 멈춘다.
  if (!codes.includes('RATE_LIMITED')) {
    fail(
      `${where} documents no RATE_LIMITED (429); the address bucket counts every request ahead ` +
        'of routing (rate-limit/address-limit.ts) — see openapi/document.ts addGlobalResponse',
    );
  }
  return codes;
}

/** 태그별 오퍼레이션. 태그는 문서에 처음 나온 순서, 그 안은 경로의 문서 순서 그대로다. */
const byTag = new Map();
/** 필수 헤더는 표의 다섯 칸에 들어가지 않으므로 개요 아래에 따로 모은다(오늘은 Idempotency-Key 뿐). */
const requiredHeaders = [];
let operationCount = 0;

for (const [route, item] of Object.entries(document.paths)) {
  if (!route.startsWith(VERSIONED_PREFIX)) {
    fail(`${route} is outside ${VERSIONED_PREFIX}; the 개요 section claims every path is under it`);
  }
  for (const [method, operation] of Object.entries(item)) {
    if (!HTTP_METHODS.has(method)) continue;
    const where = `${method.toUpperCase()} ${route}`;
    const tag = operation.tags?.[0];
    if (tag === undefined) fail(`${where} has no tag`);
    if (!operation.summary) fail(`${where} has no summary`);
    operationCount += 1;
    for (const parameter of operation.parameters ?? []) {
      if (parameter.in === 'header' && parameter.required === true) {
        requiredHeaders.push([
          `\`${parameter.name}\``,
          `\`${where}\``,
          parameter.description ?? '—',
        ]);
      }
    }
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push([
      method.toUpperCase(),
      `\`${route}\``,
      operation.summary,
      // A requirement naming the session scheme is the only one this API declares; anything
      // else would be a scheme the 인증 section does not describe, so it is worth stopping for.
      operationSecurity(operation, where),
      errorCodesOf(operation, where)
        .map((code) => `\`${code}\``)
        .join(', ') || '—',
    ]);
  }
}

function operationSecurity(operation, where) {
  const requirements = operation.security ?? [];
  if (requirements.length === 0) return '—';
  for (const requirement of requirements) {
    for (const scheme of Object.keys(requirement)) {
      if (document.components?.securitySchemes?.[scheme] === undefined) {
        fail(`${where} requires the undeclared security scheme '${scheme}'`);
      }
    }
  }
  return '🔒';
}

// ---- 문서 조립 ---------------------------------------------------------------------------------

const blocks = [BANNER, OVERVIEW];

if (requiredHeaders.length > 0) {
  blocks.push(
    '**필수 요청 헤더** — 없으면 요청이 거절된다.',
    table(['헤더', '오퍼레이션', '설명'], requiredHeaders),
  );
}

const securitySchemes = Object.entries(document.components?.securitySchemes ?? {});
if (securitySchemes.length === 0) fail('components.securitySchemes is empty');
blocks.push(
  '## 인증',
  '문서가 선언하는 보안 스킴은 세션 쿠키 하나다.',
  table(
    ['스킴', '종류', '위치', '쿠키 이름', '설명'],
    securitySchemes.map(([name, scheme]) => [
      `\`${name}\``,
      `\`${scheme.type}\``,
      `\`${scheme.in}\``,
      `\`${scheme.name}\``,
      scheme.description ?? '—',
    ]),
  ),
  AUTH_NOTES,
);

blocks.push(
  '## 에러 코드',
  `코드 목록과 순서는 \`packages/shared/src/api/errors.ts\` 의 \`ERROR_CODES\`, HTTP 상태는
\`apps/api/src/common/errors/app-error.ts\` 의 \`HTTP_STATUS_BY_CODE\` 에서 그대로 읽었다.
API 는 이 목록 밖의 코드를 내지 않는다.`,
  table(
    ['코드', 'HTTP', '뜻'],
    errorCodes.map((code) => [`\`${code}\``, errorStatuses[code], ERROR_NOTES[code]]),
  ),
);

blocks.push(
  `## 오퍼레이션 (${String(operationCount)}개)`,
  '태그별로 묶었고, 태그 안의 순서는 OpenAPI 문서의 경로 순서 그대로다.',
);
for (const [tag, rows] of byTag) {
  const label = TAG_LABELS[tag];
  blocks.push(
    `### \`${tag}\`${label === undefined ? '' : ` — ${label}`}`,
    table(['메서드', '경로', '설명', '인증', '오류'], rows),
  );
}

const schemaNames = Object.keys(document.components?.schemas ?? {}).sort();
if (schemaNames.length === 0) fail('components.schemas is empty');
blocks.push(
  `## 스키마 (${String(schemaNames.length)}개)`,
  `요청·응답 본문의 실제 모양은 \`apps/api/openapi.json\` 의 \`components.schemas\` 에 있다. 이름만
적어 두니 거기서 찾아 읽는다. 이름은 zod 스키마의 \`.meta({ id })\` 에서 온다.`,
  schemaNames.map((name) => `\`${name}\``).join(', '),
);

blocks.push(HEALTH_SECTION, BETTER_AUTH_SECTION);

blocks.push(
  '## 레이트 리밋',
  `PLAN 7.5 의 표는 \`packages/shared/src/rate-limit.ts\` 한 곳에 있고, 아래 표는 거기서 읽은 것이다.
모든 한도는 **${String(windowSeconds)}초 고정 창** 기준이며, 카운터는 Redis 에 있다(프로세스 메모리가 아니다).`,
  table(
    ['버킷', '기준', `한도(/${String(windowSeconds)}초)`, '적용 라우트'],
    buckets.map((bucket) => [
      `\`${bucket.name}\``,
      RATE_LIMIT_SCOPES[bucket.scope],
      bucket.limit,
      RATE_LIMIT_ROUTES[bucket.name],
    ]),
  ),
  RATE_LIMIT_NOTES,
);

blocks.push(
  '## 실시간 (Socket.IO)',
  REALTIME_NOTES,
  table(
    ['이벤트', '룸', '뜻', '순서 키'],
    realtime.eventTypes.map((type) => [
      `\`${type}\``,
      REALTIME_EVENTS[type].room,
      REALTIME_EVENTS[type].note,
      REALTIME_EVENTS[type].key,
    ]),
  ),
  REALTIME_ORDERING,
  '**한도**',
  table(
    ['항목', '값'],
    [
      [
        '네임스페이스',
        `\`${realtime.namespace}\` (\`\${NEXT_PUBLIC_API_URL}${realtime.namespace}\`)`,
      ],
      ['메시지 하나의 `marketIds` 최대', `${String(realtime.subscribeMax)}개`],
      ['소켓 하나가 들고 있을 수 있는 시장 룸', `${String(realtime.roomsMax)}개`],
      ['메시지 하나의 최대 크기', `${String(realtime.maxMessageBytes)} 바이트`],
      [
        `연결 하나가 ${String(windowSeconds)}초에 보낼 수 있는 메시지`,
        `${String(realtime.messagesPerWindow)}개 (초과분은 \`${realtime.exceptionEvent}\` 이벤트로 \`RATE_LIMITED\`)`,
      ],
      ['재동기화 신호', `\`${realtime.resyncEvent}\``],
    ],
  ),
);

writeFileSync(OUTPUT_PATH, `${blocks.join('\n\n')}\n`);
console.log(
  `[api-doc] wrote ${OUTPUT_PATH} (${String(operationCount)} operations, ` +
    `${String(byTag.size)} tags, ${String(schemaNames.length)} schemas)`,
);
