# 운영 DB 초기화

배포 환경(buddha.sboh.dev)의 Postgres 데이터베이스를 버리고 새로 만들고, Redis와 이미지 버킷을 비운 뒤, 마이그레이션과 시드로 다시 채우는 절차다. 관리자 한 명이 `deploy/reset-db.sh` 하나로 한다. **되돌릴 수 없다.** 계정까지 모두 지우므로 테스터는 다시 가입한다(ADR-0048, 오너 답 133-12).

쓰는 때는 둘이다.

- **다음 배포에서 한 번.** 지금 운영 DB는 기준 마이그레이션 전에 만든 것이라 새 릴리스를 받지 못한다. [기준 마이그레이션 전에 만든 DB](#기준-마이그레이션-전에-만든-db)의 차례를 따른다.
- **첫 시장을 열기 전.** 모두 지우고 다시 넣는다. 위의 배포를 출시 배포로 하면 그 한 번으로 끝난다. 그 앞뒤의 일은 [LAUNCH-CHECKLIST.md '차례'](LAUNCH-CHECKLIST.md#차례)에 있다.

## 지우는 것과 남는 것

| 구분      | 내용                                                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 지운다    | Postgres 데이터베이스 `buddha` 전부: 계정·세션·본인확인, 원장·금고, 시장과 모든 기록, 글·댓글·신고·제재, 알림, 출시 설정과 변경 기록, 관리자 작업 기록, 가입 허용 목록, 운영자가 만든 카테고리·태그·테마·공지·출처·프리셋·시리즈·일정 |
| 지운다    | Redis 전부: 대기 중인 작업과 예약, 요청 횟수 제한, 역할 캐시                                                                                                                                                                          |
| 지운다    | 이미지 버킷의 모든 파일: 글 이미지와 프로필 이미지. 덤프에 들지 않으므로 되돌릴 수 없다. `MEDIA_S3_BUCKET`이 비어 있으면 건너뛴다                                                                                                     |
| 남는다    | DB 롤과 비밀번호, `/data/buddha`의 배포 파일과 `.env`, Caddy 인증서, 빈 버킷                                                                                                                                                          |
| 다시 채움 | 마이그레이션 전부, 그리고 시드: 관리자 하나(`SEED_ADMIN_*`), 운영 마켓메이커 계정, 초안 작성 전용 계정, 카테고리 다섯, 꺼진 허용 출처 제안 41개, 판매 중지 충전 상품 5개, 시드 시장(모두 초안)                                        |

그래서 초기화한 뒤에는 다음과 같다.

- 모두 로그아웃된다. 테스터도 시드 관리자도 첫 로그인에서 약관 동의와 본인확인을 다시 거친다. 같은 번호도 시작 Coin을 다시 받는다(오너 답 133-12).
- 출시 설정은 Claude 생성 다섯을 빼고 모두 미정이다. 시작 Coin 지급은 값을 넣을 때까지 기다리고, 주문 접수는 닫혀 있고, 시장은 열리지 않는다. 관리자 한 명이 `/admin/settings`의 '출시 값 한 번에 적용'으로 넣는다([SETTINGS.md '출시 값'](SETTINGS.md#출시-값)).
- 가입 허용 목록이 비어 있어 누구나 가입할 수 있다. 테스터에게 알리기 전에 번호를 다시 넣는다([OPERATIONS.md '출시 운영'](OPERATIONS.md#출시-운영-133-adr-0171)의 '가입 허용 목록').
- 시드 시장은 모두 초안이라 회원에게 보이지 않는다. 관리자가 승인해야 공개된다([OPERATIONS.md '시드 초안'](OPERATIONS.md#시드-초안-adr-0227)).

## 기준 마이그레이션 전에 만든 DB

마이그레이션은 `packages/db/drizzle`의 열 파일(`0000`\~`0009`)에서 시작한다. 이 기준이 생기기 전에 만든 DB를 새 스키마로 옮기는 길은 없다. 버리고 새로 만든다. 지금 운영 DB가 그렇다.

그 DB에 새 릴리스를 배포하면 `migrate` 단계가 `already exists` 오류로 끝난다. 마이그레이션은 한 트랜잭션이라 DB는 바뀌지 않고, 이전 릴리스가 계속 돈다. 그다음 초기화 스크립트가 새 이미지로 DB를 다시 만든다. 차례는 이렇다.

1. 워크스테이션에서 `terraform.tfvars`를 고치고 `terraform apply`를 한다([terraform/README.md '배포'](../terraform/README.md#배포)). `seed_second_admin_email`·`seed_second_admin_password` 줄이 남아 있으면 지운다.
2. 아래 [준비](#준비)를 한다.
3. 배포한다. `main`에 코드를 머지하면 Deploy 워크플로가 저절로 돈다. 손으로 돌리려면 `gh workflow run deploy.yml --ref main`이다.
4. Deploy의 'Deploy over SSM' 단계가 `migrate`에서 실패하는지 본다. 이 실패는 예상한 것이다. 이때 호스트에는 새 `reset-db.sh`와 새 이미지가 있고, `.env`의 `IMAGE_TAG`는 새 sha다. 다른 까닭으로 실패했으면 원인을 고치고 3부터 다시 한다.
5. 아래 [실행](#실행)대로 스크립트를 돌린다. DB를 새로 만들고 새 릴리스의 컨테이너를 띄운다.
6. 실패한 Deploy를 다시 돌린다: `gh run rerun <run id> --failed`. 이번에는 적용할 마이그레이션이 없고 마지막 확인(`/api/health`)까지 통과한다.
7. 아래 [확인](#확인)을 한다.

새로 만든 DB에는 기준 전의 이미지를 배포하지 않는다. 옛 코드는 새 스키마에서 동작하지 않는다. 옛 릴리스로 돌아가려면 [덤프로 되돌리기](#실패하면)를 쓴다.

## 운영 호스트에서

### 준비

- 테스터에게 날짜와 함께 알린다. 모두 로그아웃되고, 계정·Coin·기록이 사라지며, 다시 가입해야 한다.
- `df -h /data`로 남은 공간을 본다. DB 크기만큼의 덤프가 `/data`에 잠시 쓰인다.
- (선택) `terraform/`에서 스냅샷을 뜬다. 스크립트의 덤프는 성공하면 지워지므로, 끝난 뒤에 되돌릴 길은 이 스냅샷뿐이다.

```bash
aws ec2 create-snapshot --profile inno-frame --volume-id "$(terraform output -raw data_volume_id)" \
  --description pre-reset \
  --tag-specifications 'ResourceType=snapshot,Tags=[{Key=Name,Value=tf-buddha-data-snapshot}]'
```

### 실행

`terraform/`에서 호스트의 셸을 열고 스크립트를 돌린다.

```bash
aws ssm start-session --profile inno-frame --target "$(terraform output -raw instance_id)"
sudo bash /data/buddha/reset-db.sh --yes
```

`--yes`가 없으면 아무것도 하지 않는다. 하는 일은 차례로 다음과 같다.

1. `/data`가 마운트되어 있는지 보고, `deploy.sh`와 같은 잠금을 잡는다. 배포와 겹치지 않는다.
2. postgres와 redis를 띄우고 두 가지를 본다. 하나라도 어긋나면 여기서 끝나고 사이트는 그대로다.
   - `.env`의 `IMAGE_TAG`가 가리키는 api 이미지가 돌고, 아래 단계에 필요한 파일이 모두 읽히고 비어 있지 않다. 버킷 비우기, 마이그레이션과 시드의 실행 파일, 그리고 목록(`_journal.json`)에 적힌 마이그레이션 SQL 전부다. 목록에 기준 마이그레이션이 있는지도 본다.
   - `migrate` 서비스가 자기 접속 정보(`DATABASE_MIGRATE_URL`·`DATABASE_URL`)로 postgres에 로그인된다.
3. 덤프를 `/data/buddha-pre-reset-<시각>.dump`로 뜬다. 덤프가 끝나지 못하면 아무것도 바꾸지 않고 끝난다. 앞 실행이 5에서 끊겨 DB가 없으면 덤프를 건너뛰고 계속한다.
4. api와 worker를 멈춘다. 이때부터 9까지 화면은 오류를 낸다.
5. 데이터베이스 `buddha`를 지우고 새로 만든 뒤 `01-roles.sql`의 권한을 준다.
6. Redis를 비운다.
7. 이미지 버킷을 비운다.
8. 마이그레이션과 시드를 돌린다.
9. 모든 서비스를 띄우고 정상이 될 때까지 기다린다.
10. 3의 덤프를 지운다. 앞서 실패한 실행의 덤프가 남아 있으면 이름만 알린다.

### 확인

- 스크립트의 마지막 줄이 `reset-db.sh: done`이고 `https://buddha.sboh.dev/api/health`가 200이다.
- 시드 로그에 다음이 있다.
  - `categories: 5 inserted into an empty tree`
  - `allowed sources: 41 of 41 suggested inserted, all turned off`
  - `market maker account: created`
  - `admin …: created`
  - `markets: 49 inserted`
  - `display markets …: D inserted, 0 already existed, K skipped (close within a day)` — D + K = 435다. 마감이 하루 안이거나 지난 것은 넣지 않는다.
- `closeAt … is already past`나 `is within 14 days` 줄에 나온 시드 시장을 적어 둔다. 마감이 지난 초안은 마감 시각을 고치기 전에는 검수에 제출할 수 없다.
- 홈에 카테고리 다섯이 있고 시장은 없다. `/admin/markets`에는 시드 시장이 모두 초안으로 있다.

### 실패하면

스크립트는 첫 오류나 끊긴 세션에서 멈추고 덤프의 경로를 알린다. 덤프는 지우지 않는다.

- **5 전에 멈췄으면** 데이터는 그대로다. 원인을 고치고 스크립트를 다시 돌린다. 초기화를 그만두려면 [그 DB를 쓰던 릴리스를 다시 배포](../terraform/README.md#롤백--같은-태그-재배포)한다. 기준 마이그레이션 전의 DB에서 `docker compose up -d`를 하지 않는다. `.env`의 `IMAGE_TAG`가 이미 새 sha라 새 코드가 옛 스키마 위에서 뜬다.
- **5부터 멈췄으면** 원인을 고치고 스크립트를 다시 돌린다. 다시 돌려도 안전하다.
- **`the api image of IMAGE_TAG`로 시작하는 오류가 나오면** 바로 위 줄에 없거나 비어 있는 파일이 나온다. 먼저 `.env`의 `IMAGE_TAG`가 아직 이전 릴리스인지 본다. 그렇다면 배포가 `migrate`까지 가지 못한 것이다. 원인을 고치고 다시 배포한 뒤 스크립트를 돌린다. 새 릴리스인데도 파일이 빠졌으면 이미지가 잘못 만들어진 것이다. 고친 커밋을 배포한 뒤 돌린다.
- **`cannot log in`이 나오면** `.env`의 비밀번호와 DB 롤의 비밀번호가 다르다. 바로 위 줄에 어느 접속 정보인지 나온다. [terraform/README.md '시크릿 교체'](../terraform/README.md#시크릿-교체)의 `ALTER ROLE`로 맞추고 다시 돌린다.
- **`there is no database buddha to dump`가 나오면** 앞 실행이 5의 가운데에서 끊긴 것이다. 할 일은 없다. 스크립트가 DB를 새로 만들며 계속하고, 앞 실행의 덤프는 그대로 둔다.
- **초기화 전으로 되돌리려면** 맨 처음 실패한 실행의 덤프를 [terraform/README.md '수동 pg_dump'](../terraform/README.md#수동-pg_dump)의 복구 절차로 넣고, 그 DB를 쓰던 릴리스를 다시 배포한다. 7이 시작된 뒤라면 지운 이미지는 돌아오지 않는다.

덤프에는 테스터의 이메일·실명·휴대전화가 들어 있다. 실패한 실행이 남긴 덤프는 일이 끝나면 손으로 지운다: `sudo rm /data/buddha-pre-reset-<시각>.dump`. 지우기 전까지는 매일 뜨는 스냅샷에도 들어간다.

`packages/db/src/reset-db.test.ts`가 스크립트의 단계 순서, 시작 전 확인과 덤프 처리를, `packages/storage/src/empty.test.ts`가 버킷 비우기를 본다.

## 로컬 개발 환경

기준 마이그레이션 전에 만든 개발 DB도 버리고 새로 만든다. `pnpm dev`를 멈추고 볼륨째 지운다. Redis도 함께 비워진다.

```bash
docker compose down -v
docker compose up -d --wait
pnpm db:migrate && pnpm db:seed
```

그 뒤에 데이터만 비울 때는 스키마를 두고 행만 지운다. `@buddha/shared`를 한 번 빌드한 뒤여야 한다.

```bash
pnpm --filter @buddha/db run db:wipe --yes   # .env의 DATABASE_MIGRATE_URL
docker compose exec redis redis-cli FLUSHALL
pnpm db:migrate && pnpm db:seed
```

로컬 이미지 폴더(`.media/`)는 둘 다 건드리지 않는다. 함께 비우려면 `rm -rf .media`를 한다.
