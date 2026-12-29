# E2E 실행 구성

전체 검증은 다음 네 구성을 **모두** 실행한다. 기본 7샤드 통과만으로 전체 E2E를 통과했다고 기록하지 않는다. 각 구성(일반 회귀는 각 샤드)은 별도의 새 시험 Postgres DB와 Redis DB를 쓰며, API·web·worker 포트는 한 구성씩만 소유한다. 서버는 해당 구성의 DB/Redis 환경으로 시작해야 한다. 승인된 시험 시장은 워커의 `market.open` 작업이 열고, 시드 관리자의 시작 지급도 워커가 한다. 그래서 어느 구성이든 워커가 필요하다(재시작 구성은 시험이 직접 띄운다). `WORKER_HEALTH_PORT=0`으로 워커의 응답 확인을 끈 때에도 워커는 따로 띄운다.

| 구성                | 명령 (저장소 루트)                                                 | 단계 시험값: reduce / halt / ratio | 금고 준비                                                 |
| ------------------- | ------------------------------------------------------------------ | ---------------------------------- | --------------------------------------------------------- |
| 일반 회귀 7샤드     | `pnpm --filter web test:e2e --shard=1/7`, 이어 `2/7`부터 `7/7`까지 | 0 / 0 / 0                          | 실제 금고 발행으로 시험용 가용 재원 100,000,000 Coin 준비 |
| 실제 봇 호가, 두 폭 | `pnpm --filter web test:e2e:market-maker`                          | 7000 / 9000 / 5000                 | 실제 금고 발행으로 같은 재원 준비                         |
| 부족 금고, 두 폭    | `pnpm --filter web test:e2e:treasury`                              | 0 / 0 / 0                          | 선발행 없음; 해당 시험의 재원 보충만 실행                 |
| 재시작, 두 폭       | `pnpm --filter web test:e2e:restart`                               | 7000 / 9000 / 5000                 | 실제 금고 발행으로 같은 재원 준비                         |

재시작 구성은 Mailpit만 미리 띄우고 빌드된 API·worker·web의 포트는 비워 둔다. 마이그레이션과 시드를 마친 별도 DB(로컬 5433의 `buddha_e2e_*`, CI의 일회용 DB)와 별도 Redis(로컬 6380 이상 포트의 1–15번 DB, CI의 일회용 서비스)를 쓴다. `TEST_REDIS_URL`과 `REDIS_URL`은 같아야 한다. 시험이 직접 시작한 프로세스만 종료한다. 봇 호가 유효기간은 12초, 갱신 시점은 11초인 시험값을 쓴다. 실패했으면 해당 스택을 폐기한다.

**화면 반영 지연 측정(#431)** 은 위 네 구성과 별개로 실행하며 병합을 막지 않는다. 일반 회귀와 같은 설정의 새 시험 DB와 Redis를 준비하고 같은 컴퓨터에서 빌드한 API·worker·web과 Mailpit을 실행한 뒤 `pnpm --filter web test:e2e:latency`를 실행한다. 전용 구성만 `latency.e2e.ts`를 읽는다.

375px와 1280px 각각에서 시험 계정 둘이 지정가 주문과 즉시 거래를 20번씩 한다. 로그인하지 않은 두 화면에서 호가의 등록과 소진 40건, 최근 체결 20건을 확인한다. 서버의 커밋 뒤 `confirmedAt`부터 바뀐 행이 연속 두 프레임에서 보인 두 번째 시각까지 잰다. 각 화면과 이벤트 종류별로 오름차순의 95% 위치를 올림한 값이 1,000ms 이하여야 한다. 표본이 빠지거나 시계가 역전되면 실패하며 재시도하지 않는다. CI는 성공과 실패 모두 커밋·표본 수·p95·최대·판정만 `apps/web/latency-results/summary.{json,md}`에 남겨 `latency-summary-<sha>`로 90일 보관한다.

## 구성의 규칙

- 각 구성은 375px(`mobile-375`)와 1280px(`desktop-1280`)을 모두 실행한다. 기본 config가 제외한 `@market-maker-quotes`·`@isolated-treasury`는 별도 config가 선택하며 `skip`한 시험이 아니다. CI와 전체 검사 runner도 네 구성을 모두 포함해야 한다.
- 모든 구성은 `workers: 1`로 실행한다. 거래 패턴 시험처럼 같은 DB의 전역 출시 설정을 바꿨다가 복원하는 시나리오가 있으므로 한 샤드 안의 두 화면 폭이 동시에 설정을 덮지 않게 한다. `--workers`로 이 조건을 덮지 않는다. `fullyParallel`은 시험 단위 샤드 분할을 위한 것이고, CI의 일곱 일반 샤드(ADR-0168)는 독립 DB에서 병렬로 실행한다. 스펙은 시험 단위로 샤드에 나뉘므로 새 스펙을 등록할 샤드 목록은 없다.
- CI의 E2E 작업 총 한도는 빌드·준비와 단일 워커 실행을 포함해 60분이다. 시험마다 180초, 기대 조건마다 15초가 한도이고 CI는 두 번까지 재시도한다.
- 0/0/0은 초기 보유가 없는 MM의 위험 증가 호가를 억제해 사용자 주문 회귀의 빈 호가 전제를 유지하는 **시험값**이다. 봇 실행기·시장 검수·초기 배정을 우회하지 않는다. 7000/9000/5000도 실제 호가 시나리오의 시험값이며, 어느 값도 운영 기본값이나 출시 승인값이 아니다.
- 봇은 필요한 설정이 모두 정해져야 개장하므로 `market-maker-setup.ts`가 구성마다 위험 단계·유효기간·재계산 묶음·프리셋 상한·전체 한도·보호와 시험 공급 기준을 모두 시험값으로 넣는다. 보호 기준은 시나리오가 닿지 않는 값이다. 이 설정값이 이미 다르게 입력되어 있으면 global setup은 실패한다 — 다른 구성의 설정을 덮지 않는다. 구성은 `marketMakerProfile` metadata가 가리킨다(실제 봇 호가 `quotes`, 부족 금고 `treasury`, 재시작 `restart`, 없으면 일반 회귀).
- 동시 봇 지원 시장은 3개까지인데 시험은 시장을 훨씬 많이 연다. 그래서 `market-maker-funding.mjs`가 격리한 시험 DB에서만 SQL 함수 `market_maker_funding()`이 0을 답하도록 바꾼다. 실제 한도는 DB·API·워커 통합 시험이 확인한다. 이 DB는 다른 용도로 다시 쓰지 않는다.
- 시장에 배정할 재원은 global setup이 실제 금고 발행 API로 한 번 준비한다. 시장 helper는 금고를 자동 보충하지 않으며, 승인된 시장의 예산을 금고에서 실제로 배정해야 개장한다.
- 부족 금고 시나리오는 시장을 만들지 않는다. 다른 구성의 자동 개장·자금 배정·발행과 공유하면 실패 근거가 바뀌므로 전용 DB/Redis에서 단독으로 실행한다.
- 로컬 DB는 `5433`, `buddha_e2e_*` 등 fixture가 허용하는 이름과 명시적인 app/owner URL이 필요하다. CI는 저장소의 일회용 서비스만 허용한다. 자격 증명을 로그·스크립트에 저장하지 않는다.
- `--list`는 서버·global setup·DB 연결 없이 각 구성의 시험 목록을 확인한다. 실 실행의 통과를 대신하지 않는다.

## 전역 준비 (`global-setup.ts`)

시험 전에 한 번, 시드 관리자로 돈다. 두 번 돌아도 안전하다.

- 출시 설정을 `changeReleaseSettingAs`(`helpers.ts`)로 넣는다: 이의 기간 1분, 시작 지급 1,000,000 Coin, 재지급 여섯, 주문 접수 셋, 봇 설정(`market-maker-setup.ts`). 미정인 값만 넣고 이미 있는 값은 두며, 스펙은 그 DB의 값을 읽어 쓴다. Claude 초안 생성은 끄고 관리자 알림은 켠다. 도우미는 읽은 판(`expectedUpdatedAt`)을 대어 보내고, 거절되면 다시 읽어 값이 들어 있으면 통과한다.
- 보존기간(`retention.*`)과 가격 변동 알림의 두 값(`price_alert.*`)은 넣지 않는다. 승인된 보존기간이 있으면 워커가 스펙이 쓴 기록을 지운다.
- 시드 카테고리 다섯에는 하위가 없으므로 상위 'E2E 분류'와 하위 'E2E 하위'(`E2E_TREE`)를 관리자 API로 만들어 맨 뒤에 둔다(`ensureCategoryTree`). 하위를 고르는 `proposals`·`onboarding`·`profile` 스펙이 쓰고, 하위에 시장을 두는 `home`·`seed-categories` 스펙은 `e2eTreePosition`으로 그 자리를 읽는다.
- 시드 관리자의 시작 지급이 끝나기를 기다리고, 시험 시장의 근거가 될 날짜 있는 자료 하나를 넣는다(`seedEvidence`).

전역 준비를 바꾸면 네 구성을 모두 다시 돌린다.

## 관리자와 회원

- **관리자 하나가 기본이다.** `admin` fixture는 시드 관리자이고 브라우저 로그인은 `adminAccount`를 쓴다. 요청과 승인이 나뉜 절차(검수, 판정, 정정, 규칙 보충)도 `admin`이 모두 한다. 설정부터 회원 제한까지 한 명이 화면으로 끝내는 흐름은 `one-admin.spec.ts`가 본다.
- **관리자 둘이 함께 있어야 하는 시험만** `otherAdmin`(로그인은 `otherAdminAccount`)을 받는다: 두 관리자의 동시 변경, 다른 관리자가 낸 요청의 반려와 철회, 담당 관리자 교대, 받는 관리자를 정한 알림, 탭의 계정이 바뀌는 틈, 운영자 계정, 관리자의 신고와 관리자에게 건 제한. 왜 둘이 필요한지는 그 시험에 한 줄로 적는다. 그 DB에서 처음 부를 때 `e2e-other-admin@buddha.local`로 가입하고 온보딩을 마친 뒤 시드 관리자가 API로 권한을 준다.
- `traders`는 워커 프로세스마다 한 번 가입하는 도우미 회원 둘이다. 체결 없는 시장의 마감은 취소이므로 `closeMarket`이 이 둘로 한 쌍을 체결한 뒤 조기 마감한다. 이 둘은 다른 시장에서도 거래하므로 잔고 대신 그 시장의 원장 줄(`/me/ledger?marketId=`)을 비교한다.
- 관리자 권한과 금고는 DB 전체에 하나다. 거래한 회원에게 권한을 잠시 주고 빼는 이해관계 시험(`conflicts`·`open-hold`)과 `admin-accounts` 스펙은 `admin-role-fixture.ts`의 `test`를, 금고를 바꾸는 스펙은 `treasury-fixture.ts`의 `test`를 쓴다. 같은 스택의 시험이 파일 잠금으로 차례를 기다린다.

## 한 DB를 함께 쓰는 규칙

- 다른 시험이 만든 줄이 늘 있다. 시험은 `freshTag()`로 제 것을 찾고, 전체 수는 증가(`≥`)로만 보며, 쪽으로 나뉜 대기열은 제 줄이 보일 때까지 '더 보기'를 누른다. 남긴 요청은 `finally`에서 철회한다(`leaveNoJudgement`·`leaveNoCorrection`·`leaveNoSupplement`).
- 전역 출시 설정을 바꾼 시험은 끝에서 되돌린다. `price-alerts.spec.ts`는 두 값을 '승인됨'으로 넣고 끝에서 시험값으로 내린다. `release-settings.spec.ts`의 '출시 값 한 번에 적용'은 답을 시험이 직접 만든다 — 실제로 적용하면 공유 DB의 미정 항목이 모두 정해진다.
- 가입 허용 목록은 DB 전체에 걸린다. `signup-allowlist.spec.ts`가 번호를 넣은 동안에는 다른 가입이 모두 거절되므로, 그 시험이 시작 전과 끝에 목록을 비운다.
- `topLevelCategory`의 자리 2(사회·교육)는 `home.spec.ts`의 관심 시장 시험과 `seed-categories.spec.ts`의 한 시장이, 자리 3은 `market.spec.ts`의 첫 화면 시험이 쓴다. 새 스펙은 홈에서 시장을 찾지 않고 `/search?q=<태그>`로 찾는다.
- 추천 주제 순서는 서비스 전체에 하나다. `topics.spec.ts`는 제 주제만 골라 보고 끝에 순서에서 뺀다. 주제와 카테고리는 지울 수 없어 비공개로 돌리거나 숨긴다.
- 카테고리 시험은 시드가 만든 다섯을 전제로 하므로 새 DB에 돌린다.
- 댓글은 회원마다 1분에 5개, 근거 글은 10분에 3개까지다(#187). 많이 쓰는 시험은 여러 회원이 나눠 쓴다.

## 화면으로 만들 수 없는 상태의 fixture

모두 자식 프로세스(`*-worker.mjs`, IPC, Playwright loader 플래그 없이 fork)가 만든다. DB 그래프를 불러오거나 연결하기 전에 `correctionFixtureUrls`로 시험 DB의 주소를 검증하고, 오류는 URL을 지운 문장만 돌려준다.

| fixture                                | 만드는 것                                                                                                                                  | 쓰는 곳                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `notification-fixture.ts`              | 시험 전용 유형의 알림(`notify`), 24시간 전 체결이 필요한 가격 변동 알림(`priceAlert`), 관리자 알림(`adminAlert`) — 모두 제품의 쓰기 경로로 | `notifications`·`price-alerts`·`admin-alerts` |
| `seed-opening-fixture.ts`              | 시드가 만든 것과 같은 초안(`seedDraft`), 시험 시장의 근거 자료(`seedEvidence`)                                                             | `seed-opening`, 전역 준비                     |
| `open-hold-fixture.ts`                 | 승인한 뒤 내용 버전이 달라진 개장 예정 시장(`forceVersion`) — 이 작업만 소유자 URL로                                                       | `open-hold`                                   |
| `reconciliation-correction-fixture.ts` | 원장과 어긋난 잔고(`damage`)와 금고 재원(`fund`), 원장 읽기                                                                                | `reconciliation-corrections`                  |
| `series-idempotence-worker.mjs`        | 같은 시각의 시리즈 작업 둘을 동시에 실행                                                                                                   | `series-idempotence`                          |
| `restart-fixture.ts`                   | API·worker·web을 직접 띄우고 끄는 스택과 봇 주문 읽기                                                                                      | `restart.e2e.ts`                              |

회원이 받지 않기로 한 분류의 알림은 fixture로도 생기지 않는다 — 제품의 쓰기 경로를 지난다.

## 도우미

- `helpers.ts`: 가입(`signUp`)·로그인(`signIn`), 시장(`createDraftMarket`·`submitForReview`·`approveReview`·`waitForOpen`, 이 넷을 잇는 `createOpenMarket`), 일시 중단·마감(`pauseMarket`·`decidePause`·`closeMarket`), 판정(`registerJudgement`·`approveJudgement`·`judgeMarket`), 정정·보충·이의, 글·댓글(`postThroughApi`·`commentThroughApi`), 알림 수신 설정(`setNotificationCategory`), 대사 보류 복구(`recoverMarketHold`), 시장 소식(`createMarketNews`). 각 도우미의 규칙은 그 주석에 있다.
- 지급 완료까지 기다리는 시험은 `skipUnlessResolvable`을 부른다. 이의 기간이 길거나 워커의 응답 확인이 꺼져 있으면 건너뛴다.
- 검수 칸(승인·반려·되돌리기·예정 개장 시각 변경)은 `/admin/markets/reviews/<id>`에 있고, 검수 제출·개설 항목·수정 칸은 시장 상세에 있다. 개장 예정의 안내는 두 화면에 같은 시험 id로 있으므로 `market-review-screen-card`(상세)나 `market-review`(검수 칸)로 좁힌다.
- `acceptance.ts`: 화면 인수 시험(#189)의 도우미 — `asMember`, `expectNoExcludedText`, `expectNoPrivateFigures`, `openPanel`·`fillOrder`·`openReview`·`orderOnPanel`, `expectNotCollapsed`(375만), `expectOrdersOnMy`, `openSettlementRecords`. #189의 수용 기준으로 세는 시험은 제목 끝에 `@ac189-<기준 번호>`(1\~12, 둘 이상이면 공백으로 이어 씀)를 단다. 요약 스크립트가 그 태그를 센다.

## 결과

완료 보고에는 일반 7샤드 및 전용 세 구성의 passed / failed / flaky / skipped를 각각 기록하고 중복 없는 합계를 낸다. 이 수는 실행이 남긴 결과 파일에서 요약 스크립트로 낸다(#189, ADR-0178).

- **결과 파일.** 실행마다 Playwright의 JSON 리포트가 `apps/web/e2e-results/<구성>[-shard-<i>-of-<n>].json`에 남는다(`playwright.config.ts`의 `e2eReporters`). 구성 이름은 `general`(일반 회귀)·`market-maker`(실제 봇 호가)·`treasury`(부족 금고)·`restart`(재시작)다. 실행마다 비워지는 `playwright-report/`·`test-results/` 밖에 두므로 로컬 7샤드는 파일을 하나씩 남기고, 같은 구성·샤드를 다시 돌리면 HTML 리포트처럼 그 파일을 덮는다. `--list`는 결과 파일을 쓰지 않는다. 다른 경로는 `PLAYWRIGHT_JSON_OUTPUT_FILE`로 준다(프로젝트마다 따로 돌 때, 루트 README).
- **로컬 요약.** 네 구성을 모두 돈 뒤 저장소 루트에서 `node apps/web/scripts/e2e-summary.mjs --sha "$(git rev-parse HEAD)" --expect general --expect market-maker --expect treasury --expect restart apps/web/e2e-results`를 돌리면 `e2e-summary/`에 `e2e-summary.md`와 `e2e-summary.json`을 쓴다. 구성별·결과 파일별 passed / failed / flaky / skipped / did not run / interrupted, 같은 시험을 한 번만 센 합계, `@ac189-N`·`@acM15-N` 태그 표, 통과하지 못한 시험이 들어간다. 빠진 구성·샤드·프로젝트, 시험 밖 오류(global setup·서버 기동), 중단되거나 돌지 않은 시험, 두 파일에 함께 있는 시험이 있으면 '불완전'과 그 까닭을 적는다. 앞 실행의 파일이 섞이지 않게 새로 돌기 전에 `apps/web/e2e-results/`를 비운다.
- **CI.** e2e job마다 통과한 실행에도 결과 파일을 artifact `e2e-results-<job id>`로 90일 남긴다. 실패한 job의 HTML 리포트·trace·서버 로그(`playwright-report-<job id>`)는 실패할 때만 7일 남긴다. `E2E Results Summary` job이 모든 결과를 모아 같은 요약을 job 요약 화면과 artifact `e2e-summary-<sha>`(90일)로 남긴다. 실패한 시험은 이 job을 실패시키지 않는다(그 e2e job이 이미 실패한다). e2e job이 모두 통과했는데 요약이 불완전할 때(결과가 빠짐, 시험 밖 오류, 중단되거나 돌지 않은 시험, 두 파일에 함께 있는 시험, 읽을 수 없는 파일 따위)만 실패하고, 취소된 실행에서는 돌지 않는다. 출시 점검(#149)은 배포한 sha의 main CI 요약만 인정한다(149-2a, ADR-0178).

## M15 베타 운영안 §10.3 인수 시험

격리한 시험 DB와 Redis, 시험용 출시 설정에서만 실행한다. 운영 데이터나 실제 Claude 응답이 필요하지 않다. 제목 끝의 `@acM15-번호`가 CI 결과의 수용 기준 태그 표에 들어간다. 한 시험이 서로 다른 기준을 확인해도 전체 시험 수에는 한 번만 들어간다. DB·워커 통합 시험은 별도 결과로 보고한다.

| 번호 | 확인할 동작                                                  | 관련 시험                                       |
| ---- | ------------------------------------------------------------ | ----------------------------------------------- |
| 1    | 같은 시리즈 작업을 둘이 실행해도 한 회차의 초안은 하나       | `series-idempotence.spec.ts`                    |
| 2    | 관리자 둘이 동시에 승인해도 승인과 개장이 한 번              | `approval-release.spec.ts`                      |
| 3    | 승인 뒤 YES 조건을 고치면 새 버전의 재승인 전까지 비공개     | `approval-release.spec.ts`                      |
| 4    | 예산 한도를 넘으면 공개 보류, 유동성 설정이 없으면 검수 불가 | `open-hold.spec.ts`, `market-liquidity.spec.ts` |
| 5    | 시장별 단일 전략                                             | 워커 `market-maker-m15-scenarios.test.ts`       |
| 6    | 회원의 매수·일부 체결·중도 매도·잔량 취소와 대사             | `member-trading.spec.ts`                        |
| 7    | 같은 방향의 두 가격에 걸친 수량·예약 위험 합산               | 워커 `market-maker-m15-scenarios.test.ts`       |
| 8    | 보호·시험 공급·재개 승인 뒤 누적 한도 유지                   | 워커 `market-maker-m15-scenarios.test.ts`       |
| 9    | 연결·서비스 복구 뒤 주문과 보유 복원                         | 재시작 `restart.e2e.ts`                         |
| 10   | 호가만 바뀌면 체결 차트·거래량·참여자 수 유지                | 실제 봇 호가 `market-maker-runtime.spec.ts`     |
| 11   | 마감·잠정 결과·이의·지급 보류·정산 순서                      | `judgement-notifications.spec.ts`               |
| 12   | 세 시장이 동시에 주문해도 전체 예산과 위험 한도 준수         | 워커 `market-maker-m15-scenarios.test.ts`       |

1–4·6·9–11은 Playwright 결과에, 5·7·8·12는 CI의 워커 통합 시험 요약에 표시한다. 8은 시장 손실과 전체 손실, 12는 예약 위험과 손실 예산을 각각 따로 제한해 두 번 확인한다.
