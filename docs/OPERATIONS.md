# 운영 절차

배포 환경(buddha.sboh.dev)에서 운영자가 앱의 화면 없이 손으로 하는 일 — DB에서 하는 일과 고객센터 이메일로 받는 일 — 과 운영 마켓메이커 계정과 원장 계정의 확인, 계약과 담보의 확인, API 컨테이너의 메모리 확인의 절차다. 앱 안에서 처리하는 판정 이의(#175)는 화면 밖에서 알아 둘 것 — 결정할 관리자가 모자랄 때 — 만 제재 이의 처리 앞에 적는다. 판정 정정(#176)과 판정 지연 기록(#142 — 언제 기록하고 공개되는 사유에 무엇을 쓰지 않는지, 다음 검토 시각과 갱신 대기, 장기 지연 경고), 결과 확정 뒤의 판정 오류 사건과 보상(#144)도 화면에서 하는 일이고 그 앞에 운영 메모만 적는다. 고객센터 메일함(Google Workspace)의 설정과 보관, 고객센터 전화의 접수와 본인 확인은 제재 이의 처리 바로 앞이다(#137, ADR-0182). 출시 운영의 역할·인원, 결정할 관리자가 없을 때, 처리 목표, 첫 개장과 시장 늘리기는 맨 끝의 [출시 운영](#출시-운영-133-adr-0171)이다(#133). 시드가 검수 없이 공개하는 개장 예정 시장(ADR-0210)은 그 바로 앞의 [시드 개장 예정 시장](#시드-개장-예정-시장-adr-0210)이다. 운영 DB 초기화는 [RESET.md](RESET.md), 셸·시크릿·덤프 같은 인프라 일은 [terraform/README.md](../terraform/README.md)에 있다.

## 회원의 휴대전화 번호 바꾸기 (#57 3항)

회원은 본인확인한 번호를 스스로 바꿀 수 없고 운영 문의로만 바꾼다. 운영자의 처리 기능은 만들지 않고 DB에서 직접 한다(ADR-0069 결정 1 #57 3항). 번호를 바꿀 때는 **새 번호도 '시작 Coin을 받은 번호'로 기록한다**(오너 결정 2026-10-18, ADR-0071). 그러지 않으면 그 회원이 탈퇴한 뒤 새 번호로 본인확인한 계정이 시작 Coin을 한 번 더 받는다. 옛 번호의 기록도 그대로 남으므로, 그 회원의 지급을 지급한 뒤에는 옛 번호도 새 번호도 다시 받지 못한다. 지급이 아직 금액을 기다리는 동안에는 다르다: 그 회원이 기다리는 동안 탈퇴하면 지급이 취소되고, 그 지급의 번호가 옛 번호와 여기서 기록한 새 번호까지 모두 풀린다. 지급된 적이 없으므로 그 번호들은 번호당 한 번을 쓰지 않은 것으로 보고, 다음에 그 번호로 본인확인한 계정은 받을 수 있다(오너 결정 2026-10-18의 답 2, ADR-0071 7-21). 다만 그 지급이 기다리는 동안에는 옛 번호도 그 지급의 번호다. 그 사이에 앱에서 옛 번호로 본인확인하고 온보딩한 다른 계정은 시작 Coin을 받지 못하고(`number_already_used`, 기록 없음), 뒤에 그 회원이 기다리다 탈퇴해 번호가 풀려도 저절로 받지 않는다 — 오너가 그대로 받아들였다(오너 결정 2026-10-19 3차의 답 4, ADR-0071). 그 계정의 지급은 이미 받은 번호와 같은 답(`number_already_used`)으로 끝나지만 그 번호로는 아직 아무도 시작 Coin을 받지 않았다 — 그래서 그 계정에 보일 안내는 '이미 받았다'가 아니라 '이 번호로는 시작 Coin을 받을 수 없습니다'이고, 그 안내는 온보딩(#58)이 그린다(오너 결정 2026-10-19 4차의 답 3, ADR-0071 결과 5).

요청한 사람이 그 회원인지와 새 번호가 그 사람의 것인지는 1단계에서 확인한다(오너 결정 2026-10-19와 그 3차·4차, ADR-0071). 요청 메일이 그 계정의 지금 이메일에서 발신 인증을 통과해 왔는지 보고, 그 주소의 계정을 찾고, 새 번호를 5단계가 거절할지 미리 본 뒤에만 새 번호로 6자리 확인 번호를 문자로 보낸다. 회원이 그 번호를 30분 안에 같은 이메일에서 답장으로 보내 맞고, 답장의 주소로 다시 찾은 계정이 처음의 계정과 같을 때까지 아무것도 바꾸지 않는다.

**거절의 문장.** 번호 변경을 거절할 때는 언제나 회원에게 까닭 없이 이 한 문장만 알린다(오너 결정 2026-10-19 4차의 답 1). 1단계에서 찾은 계정에 본인확인 기록이 없을 때, 사전 확인이 새 번호를 거를 때, 답장의 주소로 다시 찾은 계정이 처음과 다를 때(그 사이에 이메일을 바꿨다), 확인 번호를 세 번 보내도 맞는 답이 오지 않을 때, 5단계가 거절할 때(결과 표의 `ROLLBACK` 줄) 모두 같다. 받는 사람은 1단계에서 계정을 찾은 주소다. 어느 계정의 가입 이메일도 아닌 주소에서 왔거나 발신 인증을 통과하지 못한 요청에 회신할지는 정하지 않았다(ADR-0071 결과 4).

```text
지금은 그 번호로 바꿀 수 없습니다
```

**바뀌는 것.**

- `phone_verifications`에서 그 계정 행의 `phone`이 새 번호가 된다. 테이블의 UNIQUE·CHECK가 지킨다: 다른 계정이 본인확인한 번호이거나 숫자만의 휴대전화 번호(01X)가 아니면 실패하고 아무것도 바뀌지 않는다. 다른 계정이 본인확인한 번호는 1단계의 사전 확인이 확인 문자를 보내기 전에 거르고, 그 뒤에 다른 계정이 본인확인해 여기서 실패하면 회원에게 거절의 문장만 알린다(오너 결정 2026-10-19 4차의 답 1). `verified_at`(회원이 인증번호로 확인한 때)은 그대로다.
- 그 계정에 시작 Coin의 지급 기록(`start_grants`, 지급했든 금액을 기다리든)이 있으면, 새 번호의 키 있는 해시를 그 지급의 번호로 기록한다(`start_grant_numbers`, `source` `operator`). 계정의 지급은 여전히 하나이고, 그 지급의 번호가 둘이 된다. 그 지급이 금액을 기다리는 동안 그 계정이 탈퇴하면, 이 번호도 그 지급의 다른 번호와 함께 풀린다(답 2).
- 지급 기록이 없으면(온보딩 전이거나, 본인확인한 번호가 이미 받은 번호여서 받지 못한 계정) 기록할 것이 없다. 그 계정의 지급은 지급 기능이 불릴 때(#58, 온보딩을 마칠 때) 그때의 번호, 곧 새 번호로 기록된다 — 이미 받은 번호여서 받지 못한 계정은 그 단계를 지났으므로 그 기능이 다시 불릴 때만이다(ADR-0071 결과 4). 새 번호가 그때 다른 지급의 번호이면 그 계정의 지급은 기록되지 않는다(`number_already_used`). 새 번호가 이미 시작 Coin을 받은 번호(지급한 다른 지급의 번호)이면 바꾸고, 회원에게 그 번호로는 이미 시작 Coin을 받아 그 계정은 받지 못한다고 알린다(오너 결정 2026-10-19, 아래 표). 금액을 기다리는 다른 지급이 붙든 번호로는 바꾸지 않는다(다음 항목).
- 새 번호가 이미 다른 계정의 지급의 번호이면 이 계정의 지급에 기록하지 않는다 — 번호마다 붙든 행은 하나다. 그 지급을 지급했으면(그 번호로 시작 Coin을 받은 계정이 탈퇴했거나, 운영자가 그 계정의 번호를 바꿨다) 이미 받은 번호라 빠진 것이 없다. 그 지급이 아직 금액을 기다리면(운영자가 그 계정의 번호를 바꿨다) 이 계정에 지급 기록이 있든 없든 **번호를 바꾸지 않는다**(오너 결정 2026-10-19와 그 3차). 그 번호는 그 지급이 기다리는 동안만 받은 번호라, 그 계정이 기다리다 탈퇴하면 풀린다(답 2). 지급 기록이 있는 계정을 그 번호로 바꾸면 이 계정이 받은 뒤 탈퇴했을 때 그 번호로 본인확인한 다음 계정이 또 받는다. 그런 번호는 1단계의 사전 확인이 확인 문자를 보내기 전에 거르고, 그 뒤에 그렇게 되었으면 5단계의 SQL이 지급 기록이 있든 없든 오류로 거절한다 — 지급 기록이 있으면 `INSERT`가, 없으면 그 뒤의 `DO`가. 회원에게는 까닭 없이 '지금은 그 번호로 바꿀 수 없습니다'라고만 알리고, 회원이 나중에 다시 요청하면 그 요청을 1단계부터 처리한다(아래 표). 기다리다 탈퇴로 이미 취소된 지급의 번호는 풀려 있어 바꾼다(지급 기록이 있으면 기록된다, 답 2).
- 그 계정의 좋아요(`post_likes`·`comment_likes`, #49)가 새 번호의 해시로 옮겨진다(오너 결정 2026-10-20·21, ADR-0076). 좋아요는 본인확인한 번호마다 한 번이라(ADR-0069 결정 7) 그 계정의 좋아요가 새 번호의 것이 된다 — 그 계정이 누른 것과, 그 계정이 같은 번호의 탈퇴한 계정에게서 이어받아 자기 것으로 보던 것(옛 번호의 해시를 싣고 행의 계정에 본인확인 기록이 없는 좋아요, ADR-0076 결정 7-3) 모두다. 그래서 뒤에 옛 번호로 본인확인한 다른 계정은 그 글·댓글에 자유롭게 누른다. 옮기는 좋아요의 글·댓글에 새 번호로 이미 누른 좋아요(그 번호를 가졌다가 탈퇴한 계정의 것)가 있으면 하나만 남긴다 — 옮겨 오는 것이고, 다른 행은 지워져 수가 하나 준다. 새 번호로 이미 누른 좋아요가 살아 있는(본인확인 기록이 있는) 다른 계정의 것이면 — 그 계정의 번호가 이 절차 밖에서 바뀌어 좋아요가 예전 번호의 해시에 남았을 때만 생긴다(ADR-0076 결정 7-19) — 그 좋아요가 남고 옮겨 오는 것이 빠진다. 살아 있는 계정의 좋아요는 그 계정의 것이라 다른 계정의 좋아요를 옮기려고 지우지 않는다(ADR-0076 결정 7-26). 그 계정은 그 글·댓글을 누르지 않은 것으로 보고, 수가 하나 준다. 그 계정이 누르지 않은 글·댓글에 새 번호로 남은 탈퇴한 계정의 좋아요는 그대로이고, 그 계정이 자기 것으로 보고 취소할 수 있다(같은 번호로 다시 가입한 계정과 같다, ADR-0076 결정 7-3). 옮긴 좋아요는 누른 계정·글·댓글·누른 때가 그대로다(이어받은 좋아요의 누른 계정도 그 탈퇴한 계정 그대로다) — `buddha_app`에는 좋아요의 UPDATE가 없어(마이그레이션 0035) 행을 지우고 새 번호의 해시로 다시 넣는다. 5단계의 둘째 `DO`가 하고, 결과는 `DO` 한 줄이라 읽을 것이 없다. 이어받은 좋아요는 옛 번호의 해시로 찾으므로 3단계에서 옛 번호의 해시도 센다.
- 그 계정의 신고(`reports`, #50) 가운데 처리를 기다리는 것과 지난 24시간에 낸 것이 새 번호의 해시로 옮겨진다(오너 결정 2026-10-21, ADR-0081). 신고의 '같은 사람'(같은 대상의 처리 전 신고는 하나, 지난 24시간 20건)도 본인확인한 번호로 세므로(ADR-0069 결정 7), 그 두 규칙이 읽는 신고가 새 번호를 따라간다 — 그 계정이 그 뒤 탈퇴하고 새 번호로 다시 가입하면 그 신고를 이어받고, 옛 번호로 본인확인한 다음 사람은 이어받지 않는다. 옮기는 것은 번호의 해시뿐이다 — 무엇을 신고했는지(대상·사유·설명·접수 시각)와 처리(결과·처리 시각·처리한 운영자)는 그대로다. 처리된 지 24시간이 지난 신고는 어느 규칙도 다시 읽지 않아 낸 때의 해시로 남는다. 그 계정이 같은 번호의 탈퇴한 계정에게서 이어받아 자기 것으로 세던 신고(옛 번호의 해시를 싣고 신고한 계정에 본인확인 기록이 없는 신고) 가운데 처리를 기다리는 것과 지난 24시간의 것도 함께 옮긴다 — 좋아요처럼 3단계에서 센 옛 번호의 해시로 찾는다. 살아 있는(본인확인 기록이 있는) 다른 계정의 신고는 옛 번호의 해시에 있든 새 번호의 해시에 있든 옮기지도 지우지도 않는다(좋아요의 규칙과 같다, ADR-0076 결정 7-26). 신고는 번호마다 하나라는 규칙이 없어, 옮겨 오는 신고가 새 번호의 해시에 이미 있는 신고(그 번호를 가졌다가 탈퇴한 계정의 것이나, 번호가 이 절차 밖에서 바뀐 계정의 것)와 부딪히지 않으므로 지우거나 빼는 것도 없다. 신고의 기록 트리거(`reports_keep_record`)는 이 트랜잭션이 `SET LOCAL`로 넘긴 계정의 신고와 옛 번호의 해시를 실은 탈퇴한 계정의 신고를 그 새 번호의 해시로 바꾸는 것만 받는다 — 앱은 그 값을 넘기지 않으므로 앱의 어떤 쓰기도 신고의 해시를 바꾸지 못한다. 5단계의 셋째 `DO`가 하고, 결과는 `DO` 한 줄이라 읽을 것이 없다.
- 그 계정의 작성 빈도 제한(#187)이 센 쓰기(`write_limit_events`)와 반복 링크 탐지가 센 링크 사용(`link_uses`) 가운데 지난 24시간의 것이 새 번호의 해시로 옮겨진다(오너 결정 2026-10-22, ADR-0083). 둘 다 본인확인한 번호의 해시로 세는 기록이라(ADR-0069 결정 7) 그 계정의 쓰기는 바꾼 뒤에도 하던 셈을 이어 가고, 뒤에 옛 번호로 본인확인한 다른 계정은 처음부터 센다. 무엇이 그 계정의 것인지는 좋아요·신고의 규칙과 같다(ADR-0076 결정 7-26). 링크 사용은 그 링크를 받은 글·댓글의 작성자의 것이라(작성자의 쓰기와 수정이 남긴다) 그 계정이 쓴 글·댓글의 사용과, 옛 번호의 해시를 싣고 작성자에게 본인확인 기록이 없는(탈퇴한) 글·댓글의 사용 — 그 계정이 같은 번호의 탈퇴한 계정에게서 이어받은 것 — 을 옮기고, 살아 있는(본인확인 기록이 있는) 다른 계정의 사용은 옛 번호의 해시에 있든 다른 해시에 있든 옮기지 않는다. 센 쓰기에는 계정이 없어(번호의 해시·종류·시각뿐이다) 옛 번호의 해시로 남은 것을 모두 옮긴다 — 같은 번호의 탈퇴한 계정이 남긴 것도 함께 옮긴다. 살아 있는 다른 계정의 것이 옛 번호의 해시에 남는 것은 그 계정의 번호가 이 절차 밖에서 바뀌었을 때뿐이고(ADR-0076 결정 7-19) 그 계정은 지금 번호로 세므로 어느 한도도 그것을 다시 읽지 않는다 — 옮기면 이 계정의 셈이 엄격해질 뿐 누구의 셈도 느슨해지지 않는다. 두 표에는 번호마다 하나라는 규칙이 없어 옮겨 오는 기록이 새 번호의 해시에 이미 있던 기록(그 번호를 가졌다가 탈퇴한 계정의 것)과 부딪히지 않으므로 지우거나 빼는 것도 없다. 옮긴 기록은 종류·주소·글이나 댓글·시각이 그대로다 — `buddha_app`에는 두 표의 UPDATE가 없어(마이그레이션 0041) 행을 지우고 새 번호의 해시로 다시 넣는다. 24시간보다 오래된 기록은 어느 창에도 들지 않아 옮기지 않고, 24시간에 한 시간이 더 지나면 워커가 지운다(`community.records_purge`). 이어받은 사용과 센 쓰기는 옛 번호의 해시로 찾으므로 3단계에서 옛 번호의 해시도 센다. 5단계의 넷째 `DO`가 하고, 결과는 `DO` 한 줄이라 읽을 것이 없다. 운영자 검토 목록에 이미 오른 항목(`link_flags`)은 번호가 아니라 글·댓글에 붙어 있어 그대로다. 옮긴 링크 사용과 새 번호에 이미 있던 사용(그 번호를 가졌다가 탈퇴한 계정의 것)을 합쳐 같은 링크의 글·댓글이 셋 이상이 되어도 이 단계는 목록에 올리지 않는다 — 그 계정이 그 링크를 다음에 쓸 때 그 항목이 모두 오른다(ADR-0083 결정 7-10).
- 그 계정의 시장 제안(`market_proposals`, #77) 가운데 처리를 기다리는(접수·검토) 것과 지난 24시간에 낸 것이 새 번호의 해시로 옮겨진다(오너 결정 2026-10-25 «신고처럼 옮김», ADR-0089). 제안의 두 한도(처리 대기 5건, 지난 24시간 3건 — 철회·반려된 것도 센다)도 본인확인한 번호로 세므로(ADR-0069 결정 7), 그 두 한도가 읽는 제안이 새 번호를 따라간다 — 그 계정은 바꾼 뒤에도 하던 셈을 이어 가고, 옛 번호로 본인확인한 다음 사람은 그 제안들(그 사람의 내 제안에 없어 철회할 수도 없는 것)을 이어받지 않는다. 신고와 같다: 옮기는 것은 번호의 해시뿐이고 낸 양식과 상태·처리(검토·채택·반려·철회와 그 시각·운영자, 메모)는 그대로이며, 처리를 기다리지 않고 낸 지 24시간이 지난 제안은 어느 한도도 다시 읽지 않아 낸 때의 해시로 남는다. 그 계정이 같은 번호의 탈퇴한 계정에게서 이어받아 자기 한도에 세던 제안(옛 번호의 해시를 싣고 제안한 계정에 본인확인 기록이 없는 제안) 가운데 처리를 기다리는 것과 지난 24시간의 것도 함께 옮긴다 — 좋아요·신고처럼 3단계에서 센 옛 번호의 해시로 찾는다. 살아 있는(본인확인 기록이 있는) 다른 계정의 제안은 옛 번호의 해시에 있든 새 번호의 해시에 있든 옮기지 않는다(좋아요의 규칙과 같다, ADR-0076 결정 7-26). 제안은 번호마다 하나라는 규칙이 없어, 옮겨 오는 제안이 새 번호의 해시에 이미 있는 제안(그 번호를 가졌다가 탈퇴한 계정의 것)과 부딪히지 않으므로 지우거나 빼는 것도 없다. 제안의 기록 트리거(`market_proposals_keep_record`)는 이 트랜잭션이 `SET LOCAL`로 넘긴 계정의 제안과 옛 번호의 해시를 실은 탈퇴한 계정의 제안을 그 새 번호의 해시로 바꾸는 것만 받는다 — 앱은 그 값을 넘기지 않으므로 앱의 어떤 쓰기도 제안의 해시를 바꾸지 못한다. 5단계의 다섯째 `DO`가 하고, 결과는 `DO` 한 줄이라 읽을 것이 없다.
- 본인확인 발송 기록(`phone_verification_codes`)은 본인확인 기록이라 옛 번호를 그대로 담고 남는다(ADR-0070).

해시는 SQL로 셀 수 없다. 키(`PHONE_HASH_KEY`)가 있어야 하고, 키는 api 컨테이너의 환경에만 있다. 그래서 api 이미지의 해시 CLI(`apps/api/src/identity/phone-hash-cli.ts`)가 그 컨테이너 안에서 API와 같은 키·같은 함수(`phoneHash`)로 센다. CLI는 키를 찍지 않는다. 키를 컨테이너 밖으로 꺼내지 않는다.

**1. 요청 확인.** 아래를 이 순서로 모두 마친 요청만 처리한다(오너 결정 2026-10-19와 그 3차·4차, ADR-0071 7-20·7-29\~7-33).

먼저 요청 메일을 본다. 요청은 그 계정의 가입 이메일, 곧 그 계정의 지금 이메일(`user.email`)에서 보낸 것만 받고, 다른 주소에서 온 요청으로는 바꾸지 않는다. 카카오·네이버가 이메일을 주지 않아 대체 주소(`…@noemail.buddha.local`)인 계정은 그 주소로 메일을 보낼 수 없으므로, 회원이 MY 설정의 '계정'에서 실제 이메일을 먼저 등록하고(인증 메일의 링크를 누르면 그 계정의 이메일이 된다) 그 주소에서 요청해야 한다. 보낸 주소는 위조될 수 있으므로 그 메일이 발신 인증을 통과했는지 본다. 보는 것은 고객센터 메일함의 메일 서비스가 그 메일을 받으며 스스로 매긴 판정 하나다 — 메일 원본의 맨 위 `Authentication-Results` 줄(그 서비스의 받는 서버가 자기 이름, 곧 authserv-id를 맨 앞에 적어 더한 줄)이나, 그 서비스가 원본 보기 같은 곳에 따로 보여 주는 판정이다. 그 아래에 있는 다른 `Authentication-Results` 줄과 `ARC-Authentication-Results` 줄은 보낸 쪽이나 거쳐 온 서버가 써 넣을 수 있으므로 보지 않는다. 고객센터 이메일이 아직 미정이라 그 서비스의 authserv-id를 적지 못했다 — 정해지면 여기에 적는다(ADR-0071 결과 5). 그 판정이 다음 둘 가운데 하나이면 통과다(오너 결정 2026-10-19 4차의 답 2). 하나는 SPF와 DKIM이 모두 `pass`이고 통과한 도메인이 둘 다 보낸 주소(From)의 도메인과 같은 것이다: SPF는 `smtp.mailfrom`의 도메인이고(서비스에 따라 주소 전체로 적으니 `@` 뒤를 본다), DKIM은 서명한 도메인이다(`header.d=도메인`, Gmail은 `header.i=@도메인`). 다른 하나는 DMARC가 `pass`인 것이다(`dmarc=pass`, 그 판정의 `header.from`이 보낸 주소의 도메인). 어느 쪽도 아니면 여기서 그만둔다.

그다음 보낸 주소의 계정을 찾는다. 아무것도 보내기 전에 셸(2단계)에서 psql(4단계)로 붙어 요청을 보낸 주소로 찾는다 — 읽기만 한다. 계정의 이메일은 소문자로 저장되어 있다. 줄이 없으면 그 주소는 어느 계정의 가입 이메일도 아니므로 여기서 그만둔다 — 문자를 보내지 않고 아무것도 바꾸지 않는다. `verified` = `f`이면 그 계정에 바꿀 본인확인 기록이 없으므로(본인확인 전이거나 탈퇴한 계정) 거절한다 — 문자를 보내지 않고 거절의 문장만 알린다. 찾은 `id`는 적어 둔다 — 아래의 사전 확인에 넣고, 회원의 답장이 오면 같은 조회로 다시 찾아 견준다.

```sql
\set sender 'member@example.com'
SELECT u.id, pv.user_id IS NOT NULL AS verified
  FROM "user" u LEFT JOIN phone_verifications pv ON pv.user_id = u.id
  WHERE u.email = lower(:'sender');
```

그 계정(`verified` = `t`)을 찾았으면, 확인 문자를 보내기 전에 새 번호를 5단계가 거절할지 미리 본다(사전 확인, 오너 결정 2026-10-19 4차의 답 1). 3단계의 해시 CLI를 띄워 요청 메일의 새 번호를 넣고, 찍힌 두 줄(`\set new_phone`·`\set new_hash`)을 이 psql에 붙여 넣은 뒤, 찾은 `id`를 넣어 돌린다 — 읽기만 한다. CLI가 휴대전화 번호가 아니라고 하면 요청 메일의 번호를 다시 보고 넣는다. 요청의 번호가 휴대전화 번호가 아니면 거절한다.

```sql
\set user_id '<찾은 계정 id>'
SELECT EXISTS (SELECT 1 FROM phone_verifications pv
      WHERE pv.phone = :'new_phone' AND pv.user_id <> :'user_id') AS other_verified,
    EXISTS (SELECT 1 FROM start_grant_numbers n JOIN start_grants g ON g.id = n.grant_id
      WHERE n.phone_hash = :'new_hash' AND n.released_at IS NULL
        AND g.user_id <> :'user_id' AND g.granted_at IS NULL) AS other_waiting,
    EXISTS (SELECT 1 FROM signup_allowlist)
      AND NOT EXISTS (SELECT 1 FROM signup_allowlist WHERE phone_hash = :'new_hash') AS not_listed;
```

`other_verified`는 새 번호가 다른 계정이 본인확인한 번호인지(5단계의 `UPDATE` 오류), `other_waiting`은 새 번호를 금액을 기다리는 다른 계정의 지급이 붙들고 있는지(5단계의 `INSERT`·`DO` 오류), `not_listed`는 가입 허용 목록(#330)이 비어 있지 않은데 새 번호가 그 목록에 없는지(5단계의 `DO` 오류 — 폐쇄 테스트 동안 본인확인이 거르는 번호로는 운영자도 바꾸지 않는다, ADR-0174 330-7. 목록이 비어 있으면 늘 `f`다)다. 하나라도 `t`이면 거절한다 — 문자를 보내지 않고 거절의 문장만 알린다. 모두 `f`일 때만 확인 번호를 뽑는다. 이 계정 자신의 번호, 이 계정의 지급이 붙든 번호, 다른 계정이 이미 시작 Coin을 받은 번호는 거르지 않는다 — 5단계가 바꾼다(아래 결과 표).

확인 번호는 3단계의 CLI를 `--code`로 띄워 뽑은 무작위 6자리 숫자다(앞의 0도 자리다). CLI는 Node의 암호용 난수(`crypto.randomInt`)로 뽑는다 — 이 번호를 아는 것만이 새 번호의 주인이라는 확인이므로 짐작할 수 없어야 하고, PostgreSQL의 `random()`은 암호용 난수가 아니어서 쓰지 않는다(ADR-0071 7-29). 운영자가 머리로 고른 번호도 쓰지 않는다. `--code`는 입력을 받지 않고 키를 쓰지 않으므로 환경도 읽지 않으며, 번호 한 줄을 찍고 끝난다.

```bash
sudo docker compose -f /data/buddha/compose.yaml exec api node apps/api/dist/identity/phone-hash-cli.js --code
```

문자는 알리고 콘솔 같은 곳에서 손으로, 찍힌 `\set new_phone` 줄의 번호로 보낸다 — 회원이 번호를 바꾸는 화면이 없으므로 앱의 본인확인 문자는 쓸 수 없다. 손으로 보낸 문자는 앱의 발송 기록(`phone_verification_codes`)과 발송 한도, `/admin/sms`의 수에 들지 않는다. 문구는 이것으로 정해져 있고(오너 결정 2026-10-19 4차의 답 2) `NNNNNN` 자리에 확인 번호를 넣는다.

```text
[buddha] 번호 변경 확인 번호 NNNNNN
```

그리고 회원에게 메일을 보내, 새 번호로 받은 확인 번호를 30분 안에 이 메일의 답장으로 보내 달라고 알린다. 이 메일의 받는 사람은 위에서 계정을 찾은 주소(`sender`에 넣은 주소, 곧 그 계정의 `user.email`)를 손으로 적거나, 받는 사람이 정확히 그 주소인지 보고 보낸다 — 요청 메일의 답장 버튼으로 받는 사람을 정하지 않는다. 답장 버튼은 요청 메일의 `Reply-To`로 보낼 수 있어서, 위조된 요청이면 진짜 회원은 이 메일을 보지 못한다. 이 요청에서 회원에게 보내는 다른 메일(거절의 문장, 번호를 바꿨다는 회신)도 받는 사람을 같은 주소로 적는다. 확인 번호는 문자로만 보내고 메일에는 적지 않는다 — 그 번호를 아는 것이 새 번호의 문자를 받았다는 확인이다. 답과 맞춰 볼 수 있게 보낸 확인 번호와 그 번호를 보낸 휴대전화 번호(숫자만), 문자를 보낸 시각, 이 요청의 몇 번째 확인 번호인지를 함께 적어 둔다 — 3단계에서는 그 휴대전화 번호만 넣는다. 확인 번호는 문자를 보낸 때부터 30분 동안 유효하고, 새 확인 번호를 보내면 앞의 번호는 더 쓰지 않는다(오너 결정 2026-10-19 4차의 답 2).

회원의 답을 기다리는 동안 psql을 열어 두지 않는다. 답장도 요청 메일처럼 발신 인증을 본다 — 통과하지 못한 답장으로는 아무것도 하지 않는다. 인증을 통과한 답장이 오면 다시 붙어 위의 계정 찾기를 답장을 보낸 주소로 다시 돌린다(같은 SQL, `sender`에 답장의 보낸 주소). 처음에 찾은 것과 같은 `id`에 `verified` = `t`가 아니면 거절한다 — 줄이 없거나, `verified` = `f`이거나, 다른 `id`이면 그 주소가 이제 그 계정의 지금 이메일이 아니거나(회원이 그 사이에 이메일을 바꿨다) 바꿀 본인확인 기록이 없다. 같으면 답장의 번호를 마지막으로 보낸 확인 번호와 견준다. 회원이 가입 이메일(요청을 보낸 그 주소)에서 답장으로 보낸 번호가 마지막으로 보낸 확인 번호와 같고, 고객센터 메일함이 그 답장을 받은 때가 그 번호의 문자를 보낸 때부터 30분 안일 때만 다음 단계로 간다. 5단계의 `user_id`는 이 다시 찾은 `id`다.

번호가 다르거나 30분이 지났으면 바꾸지 않는다. 이 요청에 보낸 확인 번호가 셋보다 적으면 새 확인 번호를 보낼 수 있다 — 3단계의 해시 CLI에 적어 둔 휴대전화 번호를 넣어 사전 확인을 다시 돌리고, 모두 `f`이면 새 확인 번호를 뽑아 같은 번호로 보내고 같은 주소로 다시 메일을 보낸다. 한 요청에 확인 번호는 모두 세 번까지다(오너 결정 2026-10-19 4차의 답 2). 셋째 확인 번호에도 맞는 답이 오지 않으면(번호가 다르거나 30분이 지났으면) 그 요청은 거절한다. 답이 오지 않으면 아무것도 바꾸지 않는다. 회원이 그 뒤에 다른 번호로 바꿔 달라고 하면 그 번호는 확인하지 않은 번호이므로 새 요청으로 보고 1단계부터 한다(그 번호로 새 확인 번호를 보낸다).

**2. 셸.** `aws ssm start-session --profile inno-frame --target "$(terraform output -raw instance_id)"`([terraform/README.md](../terraform/README.md#셸)). 아래 명령은 모두 그 세션 안에서 한다.

**3. 새 번호와 옛 번호의 해시.** api 컨테이너에서 CLI를 띄우고 새 번호, 곧 1단계에서 확인 번호를 보내고 적어 둔 그 번호를 입력한 뒤 Enter를 누른다(하이픈·공백이 있어도 된다). 1단계의 사전 확인에서 처음 띄울 때는 요청 메일의 번호를 넣는다. 번호는 명령줄이 아니라 입력으로 받으므로 셸 기록과 프로세스 목록에 남지 않는다.

```bash
sudo docker compose -f /data/buddha/compose.yaml exec api node apps/api/dist/identity/phone-hash-cli.js --psql
```

CLI는 psql에 그대로 붙여 넣을 두 줄을 찍고 끝난다. 두 값이 입력한 하나의 번호에서 나오므로 바꿀 번호와 기록할 해시가 어긋나지 않는다.

```text
\set new_phone '01098765432'
\set new_hash '<소문자 16진 64자>'
```

붙여 넣기 전에 찍힌 `\set new_phone` 줄의 숫자가 1단계에서 적어 둔 번호(확인 번호를 보낸 번호)와 한 자리도 빠짐없이 같은지 본다(1단계의 사전 확인에서 처음 띄울 때는 요청 메일의 번호와 견준다). 다르면 붙여 넣지 않고 CLI를 다시 띄워 그 번호를 다시 입력한다 — 다른 번호를 넣으면 5단계는 표대로 `COMMIT`으로 끝나 알아챌 수 없고, 회원이 확인하지 않은 번호가 그 계정의 번호가 되며, 그 계정에 지급 기록이 있으면 그 번호가 그 지급의 번호로 기록되어 지급한 뒤에는 그 번호의 주인도 시작 Coin을 받지 못한다.

휴대전화 번호가 아니면 까닭을 알리고 다시 입력을 기다린다(그만두려면 Ctrl-D). 운영 API가 뜨지 못하는 환경(`PHONE_HASH_KEY`가 없거나 규칙에 맞지 않음)이면 CLI도 어느 변수가 무슨 규칙에 걸렸는지만 알리고 끝난다. `--psql` 없이 띄우면 한 줄에 번호 하나씩 받아 해시만 한 줄씩 찍는다. `--code`로 띄우면 1단계의 확인 번호 하나만 찍는다.

그다음 옛 번호, 곧 그 계정이 지금 가진 번호의 해시를 센다(오너 결정 2026-10-21, ADR-0076, 2026-10-22, ADR-0083, 2026-10-25, ADR-0089). 5단계는 그 계정이 같은 번호의 탈퇴한 계정에게서 이어받은 좋아요와 신고, 시장 제안도 새 번호로 옮기고(위의 '바뀌는 것', 신고는 ADR-0081, 시장 제안은 ADR-0089) 그 계정의 지난 24시간의 쓰기 셈과 링크 사용 기록도 옮기며(ADR-0083), 이어받은 것들과 쓰기 셈은 옛 번호의 해시로 찾는다. 먼저 psql(4단계)에서, 1단계에서 답장의 주소로 다시 찾은 계정의 id로 그 계정의 지금 번호를 읽는다 — 읽기만 한다. 줄이 없으면 그 계정에 본인확인 기록이 없다(그 사이에 탈퇴했다) — 아래 결과 표의 `UPDATE 0`처럼 한다.

```sql
\set user_id '<계정 id>'
SELECT phone FROM phone_verifications WHERE user_id = :'user_id';
```

그리고 CLI를 `--psql-old`로 띄워 읽은 번호를 입력한다. 새 번호처럼 psql에 붙여 넣을 두 줄을 한 번의 입력에서 찍는다.

```bash
sudo docker compose -f /data/buddha/compose.yaml exec api node apps/api/dist/identity/phone-hash-cli.js --psql-old
```

```text
\set old_phone '01012345678'
\set old_hash '<소문자 16진 64자>'
```

찍힌 `\set old_phone` 줄의 숫자가 psql이 읽은 번호와 같은지 본다. 다르게 넣었으면 5단계의 `UPDATE`가 바꾸지 않고(그 계정이 `old_phone`을 가졌을 때만 바꾼다, 아니면 `UPDATE 0`) 첫 `DO`가 트랜잭션을 거절하므로, 다른 번호의 좋아요는 옮겨지지 않는다 — `COMMIT`해도 `ROLLBACK`이 된다(다른 번호의 신고와 쓰기 셈·링크 사용 기록, 시장 제안도 같다). 5단계를 다시 할 때마다(`UPDATE 0` 뒤나, 끊긴 세션 뒤에 같은 일을 다시 할 때) 옛 번호는 다시 읽고 다시 센다 — 바꾼 뒤에는 새 번호가 읽힌다.

**4. psql.** `buddha_app`으로 붙는다 — 앱과 같은 권한이라 앱이 지울 수 없는 표(`start_grants`·`start_grant_numbers` 등)는 손으로도 지우지 못한다. `PSQL_HISTORY=/dev/null`은 입력한 번호와 SQL이 psql 기록 파일에 남지 않게 한다.

```bash
sudo docker compose -f /data/buddha/compose.yaml exec -e PSQL_HISTORY=/dev/null postgres \
  psql -U buddha_app -d buddha
```

**5. 바꾸고 기록하기.** 1단계에서 답장의 주소로 다시 찾은 계정의 id와 3단계의 네 줄(`new_phone`이 확인 번호를 보낸 번호와 같은지 본 것과, 그 계정의 지금 번호로 찍은 `old_phone`·`old_hash`)을 psql 변수로 넣는다. `ON_ERROR_ROLLBACK`은 끈다(psql의 기본값이지만 `.psqlrc`가 켰을 수 있다). 켜져 있으면 psql이 오류 난 문장만 되돌리고 트랜잭션을 이어 가서, 아래의 거절(오류) 뒤의 `COMMIT`이 기록 없이 번호만 바꾸거나 `UPDATE 0` 뒤에 다른 번호의 좋아요나 기록을 옮긴다. 꺼져 있으면 오류가 트랜잭션 전체를 깨서 `COMMIT`도 `ROLLBACK`이 된다.

```sql
\set user_id '<계정 id>'
\set new_phone '01098765432'
\set new_hash '<3단계가 찍은 값>'
\set old_phone '01012345678'
\set old_hash '<3단계가 옛 번호로 찍은 값>'
\set ON_ERROR_ROLLBACK off
```

그다음 한 트랜잭션으로 돌린다. 마지막 줄의 결과를 읽기 전에는 `COMMIT`하지 않는다.

```sql
BEGIN;
UPDATE phone_verifications SET phone = :'new_phone', updated_at = now()
  WHERE user_id = :'user_id' AND phone = :'old_phone';
INSERT INTO start_grant_numbers (phone_hash, grant_id, source)
  SELECT :'new_hash', g.id, 'operator' FROM start_grants g
  WHERE g.user_id = :'user_id' AND g.cancelled_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM start_grant_numbers n JOIN start_grants h ON h.id = n.grant_id
      WHERE n.phone_hash = :'new_hash' AND n.released_at IS NULL
        AND (h.id = g.id OR h.granted_at IS NOT NULL));
SET LOCAL phone_change.user_id = :'user_id';
SET LOCAL phone_change.new_hash = :'new_hash';
SET LOCAL phone_change.old_hash = :'old_hash';
DO $$BEGIN
  IF NOT EXISTS (SELECT 1 FROM phone_verifications
      WHERE user_id = current_setting('phone_change.user_id')
        AND updated_at = now()::timestamptz(3)) THEN
    RAISE EXCEPTION 'refused: the account does not hold old_phone';
  END IF;
  IF EXISTS (SELECT 1 FROM phone_verifications pv
      JOIN start_grant_numbers n ON n.phone_hash = current_setting('phone_change.new_hash')
        AND n.released_at IS NULL
      JOIN start_grants h ON h.id = n.grant_id
      WHERE pv.user_id = current_setting('phone_change.user_id')
        AND h.user_id <> pv.user_id AND h.granted_at IS NULL) THEN
    RAISE EXCEPTION 'refused: a waiting start grant of another account holds the new number';
  END IF;
  IF EXISTS (SELECT 1 FROM signup_allowlist)
      AND NOT EXISTS (SELECT 1 FROM signup_allowlist
        WHERE phone_hash = current_setting('phone_change.new_hash')) THEN
    RAISE EXCEPTION 'refused: the signup allowlist does not hold the new number';
  END IF;
END$$;
DO $$BEGIN
  DELETE FROM post_likes o USING post_likes a
    WHERE o.post_id = a.post_id AND o.phone_hash = current_setting('phone_change.new_hash')
      AND a.phone_hash <> o.phone_hash
      AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = o.user_id)
      AND (a.user_id = current_setting('phone_change.user_id')
        OR (a.phone_hash = current_setting('phone_change.old_hash')
          AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = a.user_id)));
  DELETE FROM comment_likes o USING comment_likes a
    WHERE o.comment_id = a.comment_id AND o.phone_hash = current_setting('phone_change.new_hash')
      AND a.phone_hash <> o.phone_hash
      AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = o.user_id)
      AND (a.user_id = current_setting('phone_change.user_id')
        OR (a.phone_hash = current_setting('phone_change.old_hash')
          AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = a.user_id)));
  WITH moved AS (DELETE FROM post_likes
      WHERE user_id = current_setting('phone_change.user_id')
        AND phone_hash <> current_setting('phone_change.new_hash')
      RETURNING post_id, user_id, created_at)
    INSERT INTO post_likes (post_id, user_id, phone_hash, created_at)
      SELECT post_id, user_id, current_setting('phone_change.new_hash'), created_at FROM moved
      ON CONFLICT DO NOTHING;
  WITH moved AS (DELETE FROM comment_likes
      WHERE user_id = current_setting('phone_change.user_id')
        AND phone_hash <> current_setting('phone_change.new_hash')
      RETURNING comment_id, user_id, created_at)
    INSERT INTO comment_likes (comment_id, user_id, phone_hash, created_at)
      SELECT comment_id, user_id, current_setting('phone_change.new_hash'), created_at FROM moved
      ON CONFLICT DO NOTHING;
  WITH moved AS (DELETE FROM post_likes l
      WHERE l.phone_hash = current_setting('phone_change.old_hash')
        AND l.phone_hash <> current_setting('phone_change.new_hash')
        AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = l.user_id)
      RETURNING post_id, user_id, created_at)
    INSERT INTO post_likes (post_id, user_id, phone_hash, created_at)
      SELECT post_id, user_id, current_setting('phone_change.new_hash'), created_at FROM moved
      ON CONFLICT DO NOTHING;
  WITH moved AS (DELETE FROM comment_likes l
      WHERE l.phone_hash = current_setting('phone_change.old_hash')
        AND l.phone_hash <> current_setting('phone_change.new_hash')
        AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = l.user_id)
      RETURNING comment_id, user_id, created_at)
    INSERT INTO comment_likes (comment_id, user_id, phone_hash, created_at)
      SELECT comment_id, user_id, current_setting('phone_change.new_hash'), created_at FROM moved
      ON CONFLICT DO NOTHING;
END$$;
DO $$BEGIN
  PERFORM 1 FROM reports r
    WHERE r.reporter_phone_hash <> current_setting('phone_change.new_hash')
      AND (r.status = 'pending' OR r.created_at > now() - interval '24 hours')
      AND (r.reporter_id = current_setting('phone_change.user_id')
        OR (r.reporter_phone_hash = current_setting('phone_change.old_hash')
          AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = r.reporter_id)))
    ORDER BY r.id FOR UPDATE;
  UPDATE reports r SET reporter_phone_hash = current_setting('phone_change.new_hash')
    WHERE r.reporter_phone_hash <> current_setting('phone_change.new_hash')
      AND (r.status = 'pending' OR r.created_at > now() - interval '24 hours')
      AND (r.reporter_id = current_setting('phone_change.user_id')
        OR (r.reporter_phone_hash = current_setting('phone_change.old_hash')
          AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = r.reporter_id)));
END$$;
DO $$BEGIN
  WITH moved AS (DELETE FROM write_limit_events
      WHERE phone_hash = current_setting('phone_change.old_hash')
        AND phone_hash <> current_setting('phone_change.new_hash')
        AND created_at > now() - interval '24 hours'
      RETURNING action, created_at)
    INSERT INTO write_limit_events (phone_hash, action, created_at)
      SELECT current_setting('phone_change.new_hash'), action, created_at FROM moved;
  WITH moved AS (DELETE FROM link_uses u
      WHERE u.phone_hash <> current_setting('phone_change.new_hash')
        AND u.used_at > now() - interval '24 hours'
        AND EXISTS (SELECT 1 FROM (SELECT author_id FROM posts WHERE id = u.post_id
            UNION ALL SELECT author_id FROM post_comments WHERE id = u.comment_id) w
          WHERE w.author_id = current_setting('phone_change.user_id')
            OR (u.phone_hash = current_setting('phone_change.old_hash')
              AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = w.author_id)))
      RETURNING url, post_id, comment_id, used_at)
    INSERT INTO link_uses (url, phone_hash, post_id, comment_id, used_at)
      SELECT url, current_setting('phone_change.new_hash'), post_id, comment_id, used_at FROM moved;
END$$;
DO $$BEGIN
  UPDATE market_proposals p SET phone_hash = current_setting('phone_change.new_hash')
    WHERE p.phone_hash <> current_setting('phone_change.new_hash')
      AND (p.status IN ('submitted', 'reviewing') OR p.created_at > now() - interval '24 hours')
      AND (p.user_id = current_setting('phone_change.user_id')
        OR (p.phone_hash = current_setting('phone_change.old_hash')
          AND NOT EXISTS (SELECT 1 FROM phone_verifications pv WHERE pv.user_id = p.user_id)));
END$$;
SELECT g.user_id = :'user_id' AS this_account, n.source, g.granted_at IS NOT NULL AS paid,
    EXISTS (SELECT 1 FROM start_grants o
      WHERE o.user_id = :'user_id' AND o.cancelled_at IS NULL) AS has_grant
  FROM start_grant_numbers n JOIN start_grants g ON g.id = n.grant_id
  WHERE n.phone_hash = :'new_hash' AND n.released_at IS NULL;
```

결과를 읽는 법(같은 SQL이 `packages/db/src/phone-change.ts`에 있고, `phone-change.test.ts`가 이 문서의 SQL이 그것과 같은지와 아래 경우마다 psql처럼 돌려 그렇게 되는지를 시험한다 — 결과마다 아래 표의 한 줄만 맞고, 그 줄의 '다음'이 말하는 `COMMIT`이나 `ROLLBACK`으로 끝낸다). `INSERT`는 새 번호를 이 계정의 지급(취소되지 않은 것)에 더한다. 새 번호를 이미 이 지급이나 지급한 지급이 붙들고 있으면 건너뛰고(`INSERT 0 0`), 금액을 기다리는 다른 지급이 붙들고 있으면 건너뛰지 않는다 — 번호마다 붙든 행은 하나라(`start_grant_numbers_phone_hash_live_idx`) 그 `INSERT`가 오류로 끝나 트랜잭션이 깨진다. 이 계정에 지급 기록이 없으면 `INSERT`에는 더할 행이 없으므로, 그 뒤의 `DO`가 같은 경우를 보고 오류로 끝낸다 — 이 계정에 본인확인 기록이 있고 새 번호를 금액을 기다리는 다른 계정의 지급이 붙들고 있으면. 그 둘이 바꾸지 않는 경우의 거절이다(오너 결정 2026-10-19와 그 3차). 첫 `DO`는 마지막으로, 가입 허용 목록(#330)이 비어 있지 않은데 새 번호의 해시가 목록에 없으면 거절한다(`refused: the signup allowlist does not hold the new number`, ADR-0174 330-7) — 본인확인이 그 번호를 거르는 것과 같은 조건이다. `UPDATE`는 그 계정이 옛 번호(`old_phone`)를 가졌을 때만 바꾼다 — 3단계에서 다른 번호를 넣었거나 바꾼 뒤에 같은 줄로 다시 돌렸으면(id를 잘못 넣었을 때도) `UPDATE 0`이다. `UPDATE 0`은 그것을 알릴 뿐 트랜잭션을 멈추지 않아 뒤의 문장도 돈다. 그래서 첫 `DO`가 먼저 이 트랜잭션의 `UPDATE`가 그 계정의 본인확인 행을 바꿨는지(`updated_at = now()::timestamptz(3)` — `now()`는 이 트랜잭션이 시작한 때이고, 그 칸처럼 밀리초까지 본다) 보고, 아니면 거절해(`refused: the account does not hold old_phone`) 트랜잭션을 깬다. 그 뒤의 `COMMIT`도 `ROLLBACK`이 되므로, `UPDATE 0`을 보지 못하고 `COMMIT`해도 `INSERT`도, 다른 번호의 해시로 옮긴 좋아요와 신고·시장 제안의 해시, 쓰기 셈과 링크 사용 기록도 남지 않는다. `DO` 앞의 `SET LOCAL` 세 줄은 계정 id와 새 번호·옛 번호의 해시를 다섯 `DO`에 넘긴다 — psql은 `$$`로 감싼 `DO` 본문에는 변수를 넣지 않는다. 그 값은 이 트랜잭션에만 있다. 마지막 줄의 칸: `this_account`는 새 번호를 붙든 지급이 이 계정의 것인지, `paid`는 그 지급을 지급했는지(`f`면 금액을 기다린다), `has_grant`는 이 계정에 취소되지 않은 지급 기록이 있는지다. 둘째 `DO`는 그 계정의 좋아요를, 셋째 `DO`는 그 계정의 처리 전 신고와 지난 24시간의 신고를(이어받은 것도), 넷째 `DO`는 그 계정의 지난 24시간의 쓰기 셈(옛 번호의 해시에 있는 것 모두)과 링크 사용 기록(그 계정의 글·댓글의 것과 이어받은 것 — 살아 있는 다른 계정의 것은 옛 번호의 해시에 있어도 그대로)을, 다섯째 `DO`는 그 계정의 처리를 기다리는(접수·검토) 시장 제안과 지난 24시간의 제안을(이어받은 것도 — 살아 있는 다른 계정의 것은 그대로) 새 번호의 해시로 옮기고(위의 '바뀌는 것') 저마다 `DO` 한 줄만 찍는다 — 표의 줄을 가르지 않으니 표는 그 줄을 빼고 읽는다. 첫 줄이 `UPDATE 0`이면 그 뒤에 무엇이 찍히든(위의 거절이나 `INSERT`의 오류도) 표의 `UPDATE 0` 줄이다. 그 밖에는, 한 문장이 오류로 끝나면 그 뒤의 문장도 `current transaction is aborted`(25P02)로 돌지 않으므로, 표에서는 첫 오류의 줄을 찾는다. 표의 `DO`에서 오류는 첫 `DO`(거절)의 것이다. `ROLLBACK`으로 끝나는 줄은 모두 거절이고 회원에게는 거절의 문장만 알린다 — `UPDATE 0`에서 id나 옛 번호를 잘못 넣은 것이 드러나 5단계를 다시 할 때만 빼고(오너 결정 2026-10-19 4차의 답 1).

| 결과                                                                                          | 뜻                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 다음                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UPDATE 0`                                                                                    | 그 id의 본인확인 기록이 없거나(id가 틀렸거나 본인확인 전·탈퇴한 계정), 그 계정의 지금 번호가 넣은 옛 번호(`old_phone`)가 아니다(3단계에서 다른 번호를 넣었거나, 바꾼 뒤에 같은 줄로 다시 돌렸다). 뒤의 문장도 돌지만 첫 `DO`가 거절해(P0001 `refused: the account does not hold old_phone` — 그 앞의 `INSERT`가 오류로 끝났으면 그 오류) 트랜잭션이 깨졌고, 아무것도 바뀌지 않았다.                                                                                                                                                                                                                                                                | `ROLLBACK;`(`COMMIT`해도 `ROLLBACK`이 된다). 1단계의 계정 찾기를 답장의 주소로 다시 돌린다: `verified` = `t`인 `id`가 넣은 id와 다르면 id를 잘못 넣은 것이니 그 `id`로 5단계를 다시 하고, 같으면 3단계의 옛 번호를 다시 읽고 세어 그 두 줄로 5단계를 다시 하며(바꾼 뒤라면 새 번호가 읽혀 표의 `COMMIT` 줄로 끝난다), 줄이 없거나 `verified` = `f`이면(그 사이에 이메일을 바꿨거나 탈퇴했다) 거절한다 — 회원에게는 까닭 없이 '지금은 그 번호로 바꿀 수 없습니다'라고만 알린다(오너 결정 2026-10-19 4차의 답 1). |
| `UPDATE`에서 오류(23505 `phone_verifications_phone_unique`)                                   | 새 번호는 다른 계정이 본인확인한 번호다 — 1단계의 사전 확인이 거르므로, 그 뒤에 그 계정이 본인확인했다. 트랜잭션이 깨졌다.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `ROLLBACK;`. 회원이 확인 문자로 확인한 번호여도 바꾸지 못한다. 회원에게는 까닭 없이 '지금은 그 번호로 바꿀 수 없습니다'라고만 알린다(오너 결정 2026-10-19 4차의 답 1). 회원이 나중에 다시 요청하면 1단계부터 처리한다.                                                                                                                                                                                                                                                                                          |
| `INSERT`에서 오류(23505 `start_grant_numbers_phone_hash_live_idx`)                            | 새 번호는 금액을 기다리는 다른 계정의 지급이 붙들고 있다(운영자가 그 계정의 번호를 바꿨다 — 1단계의 사전 확인이 거르므로, 그 뒤에 그렇게 되었다). 그 지급이 기다리는 동안만 받은 번호라, 그 계정이 기다리다 탈퇴하면 지급이 취소되어 번호가 풀린다(답 2). 바꾸면 이 계정이 시작 Coin을 받은 뒤 탈퇴했을 때 이 번호로 본인확인한 다음 계정이 또 받으므로 **바꾸지 않는다**(오너 결정 2026-10-19). SQL이 거절해 트랜잭션이 깨졌고 아무것도 바뀌지 않았다.                                                                                                                                                                                            | `ROLLBACK;`(`COMMIT`해도 `ROLLBACK`이 된다). 회원에게는 까닭 없이 '지금은 그 번호로 바꿀 수 없습니다'라고만 알린다(오너 결정 2026-10-19 3차·4차). 운영자가 먼저 다시 하지 않는다 — 회원이 나중에 다시 요청하면 1단계부터 처리한다(아래 '거절한 뒤에 다시 요청받았을 때'). 그 지급이 지급되거나(시작 지급액이 들어가면 1분 안) 취소되기(그 계정이 탈퇴하기) 전에는 같은 SQL을 다시 돌려도 같은 오류로 거절되고 아무것도 바뀌지 않는다.                                                                           |
| `DO`에서 오류(P0001 `refused: a waiting start grant of another account holds the new number`) | 이 계정에 지급 기록이 없고(온보딩 전이거나 이미 받은 번호로 본인확인한 계정), 새 번호는 금액을 기다리는 다른 계정의 지급이 붙들고 있다(운영자가 그 계정의 번호를 바꿨다 — 1단계의 사전 확인이 거르므로, 그 뒤에 그렇게 되었다). 그 번호로는 아직 아무도 시작 Coin을 받지 않았다 — 그 지급이 지급되면 받은 번호가 되고, 그 계정이 기다리다 탈퇴하면 풀린다(답 2). 지급 기록이 없는 계정도 그런 번호로는 **바꾸지 않는다**(오너 결정 2026-10-19 3차). 더할 지급이 없어 `INSERT`는 지나갔고 `DO`가 거절해 트랜잭션이 깨졌다. 아무것도 바뀌지 않았다. `DO`는 커밋된 것만 본다 — 그 지급의 지급이나 취소가 아직 끝나지 않았으면 기다리지 않고 거절한다. | `ROLLBACK;`(`COMMIT`해도 `ROLLBACK`이 된다). 위의 `INSERT` 오류와 같다: 회원에게 '지금은 그 번호로 바꿀 수 없습니다'라고만 알리고, 회원이 나중에 다시 요청하면 1단계부터 처리한다(아래 '거절한 뒤에 다시 요청받았을 때').                                                                                                                                                                                                                                                                                       |
| `DO`에서 오류(P0001 `refused: the signup allowlist does not hold the new number`)             | 가입 허용 목록(#330)이 비어 있지 않은데 새 번호가 목록에 없다 — 폐쇄 테스트 동안 본인확인이 거르는 번호라 운영자도 그 번호로 바꾸지 않는다(ADR-0174 330-7). 1단계의 사전 확인이 거르므로, 그 뒤에 목록이 바뀌었다(관리자가 그 번호를 뺐거나 빈 목록에 처음 번호를 넣었다 — 사전 확인의 `not_listed`). `DO`가 거절해 트랜잭션이 깨졌고 아무것도 바뀌지 않았다.                                                                                                                                                                                                                                                                                      | `ROLLBACK;`(`COMMIT`해도 `ROLLBACK`이 된다). 회원에게는 까닭 없이 '지금은 그 번호로 바꿀 수 없습니다'라고만 알린다(오너 결정 2026-10-19 4차의 답 1, ADR-0174 330-7). 회원이 나중에 다시 요청하면 1단계부터 처리한다(아래 '거절한 뒤에 다시 요청받았을 때').                                                                                                                                                                                                                                                     |
| `UPDATE 1`, `INSERT 0 1`, 한 줄 `this_account` = `t`                                          | 번호를 바꾸고 새 번호를 이 계정의 지급의 번호로 기록했다(`source` `operator`). `paid` = `f`이면 그 지급은 금액을 기다리고, 이 계정이 기다리는 동안 탈퇴하면 옛 번호와 함께 이 번호도 풀린다(답 2).                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `COMMIT;`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `UPDATE 1`, `INSERT 0 0`, 한 줄 `this_account` = `t`                                          | 새 번호가 이미 이 계정의 지급의 번호다(같은 일을 다시 했거나, 그 지급에 이미 기록된 예전 번호로 되돌렸다).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `COMMIT;`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `UPDATE 1`, `INSERT 0 0`, 한 줄 `this_account` = `f`, `paid` = `t`, `has_grant` = `t`         | 새 번호는 다른 계정이 시작 Coin을 받은 번호다(그 계정이 탈퇴했거나, 운영자가 그 계정의 번호를 바꿨다). 이미 받은 번호라 빠진 것이 없다. 이 계정의 지급은 그대로다. 그 다른 지급이 아직 기다리면 이 줄이 아니라 위의 `INSERT` 오류다.                                                                                                                                                                                                                                                                                                                                                                                                               | `COMMIT;`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `UPDATE 1`, `INSERT 0 0`, 한 줄 `this_account` = `f`, `paid` = `t`, `has_grant` = `f`         | 이 계정에 지급 기록이 없고(온보딩 전이거나 이미 받은 번호로 본인확인한 계정), 새 번호는 다른 계정이 시작 Coin을 받은 번호다(그 계정이 탈퇴했거나, 운영자가 그 계정의 번호를 바꿨다). 그 행이 붙들고 있는 동안 이 계정은 이 번호로 시작 Coin을 받지 못한다 — 나중의 지급(#58)이 `number_already_used`로 끝나고 아무것도 기록하지 않는다. 옛 번호로는 받았을 수 있다. 그 다른 지급이 아직 기다리면 이 줄이 아니라 위의 `DO` 오류다.                                                                                                                                                                                                                  | `COMMIT;`. 회원에게 번호를 바꿨다고 알릴 때, 이 번호로는 이미 시작 Coin을 받아 이 계정은 시작 Coin을 받지 못한다고 함께 알린다(오너 결정 2026-10-19).                                                                                                                                                                                                                                                                                                                                                           |
| `UPDATE 1`, `INSERT 0 0`, 줄 없음                                                             | 이 계정에 지급 기록이 없다(온보딩 전이거나 이미 받은 번호로 본인확인한 계정). 그 계정의 지급이 기록될 때(#58) 새 번호로 기록된다 — 이미 받은 번호로 본인확인한 계정은 지급 기능이 다시 불릴 때만이다(ADR-0071 결과 4).                                                                                                                                                                                                                                                                                                                                                                                                                             | `COMMIT;`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`COMMIT`한 뒤 그 계정의 번호 기록을 본다. 지급의 원래 번호(`grant`)와 이번에 기록한 번호(`operator`)가 보인다. `released_at`이 찬 행은 그 지급이 기다리다 취소되어 풀린 번호다(답 2).

```sql
SELECT n.source, n.created_at, n.released_at
  FROM start_grant_numbers n JOIN start_grants g ON g.id = n.grant_id
  WHERE g.user_id = :'user_id' ORDER BY n.created_at;
```

**거절한 뒤에 다시 요청받았을 때.** 거절한 뒤에는 운영자가 먼저 다시 하지 않고, 회원이 나중에 다시 요청할 때 다시 한다(오너 결정 2026-10-19 3차). 다시 온 요청은 새 요청과 같이 1단계부터 처리한다: 요청 메일의 발신 인증을 보고, 보낸 주소의 계정을 다시 찾고, 사전 확인을 돌리고, 새 확인 번호를 보내 회원의 답을 받는다. 거절 전에 받은 확인으로 다시 하지 않는다 — 다시 요청하기까지는 기한이 없어(기다리는 지급의 거절이면 시작 지급액이 들어가거나 그 계정이 탈퇴할 때까지) 그 사이에 번호의 주인이 바뀌었을 수 있다(ADR-0071 7-28). 그 번호를 붙든 다른 계정의 지급이 아직 기다리면 사전 확인의 `other_waiting`이 `t`이므로 문자를 보내지 않고 다시 '지금은 그 번호로 바꿀 수 없습니다'라고만 알린다. 그 지급이 지급됐거나 취소되어 번호가 풀렸으면 `f`이고, 1단계를 이어 간다.

**하지 않는 것.**

- `start_grants`·`start_grant_numbers`의 행을 지우거나 고치지 않는다. `UPDATE start_grants`는 손으로 돌리지 않는다. 지운 번호는 다시 시작 Coin을 받는다. `buddha_app`은 지울 수 없고, 트리거는 '기다림 → 지급'(그 지급 자신의 `START_GRANT` 원장 행으로만)과 '기다림 → 취소' 밖의 변경을 모두 거절한다. 그러나 기다리는 지급의 취소는 어느 UPDATE에서 와도 받는다: `cancelled_at`을 채우면 그 지급의 번호가 모두(운영자가 기록한 것도) 풀려 다음 계정이 다시 시작 Coin을 받고, 그 계정은 탈퇴하지 않았어도 다시는 지급 기록을 만들지 못한다(계정마다 하나, 취소된 행은 바뀌지 않는다). 취소는 탈퇴(#140, `cancelStartGrant`)만 한다. 슈퍼유저(`postgres`)로 붙으면 지울 수도 있으니 그 롤로 이 절차를 하지 않는다.
- 5단계의 문장을 나눠 돌리지 않는다. `UPDATE`만 돌리면 새 번호가 받은 번호로 기록되지 않고, `INSERT`나 `DO`가 거절할 변경(기다리는 다른 지급의 번호)도 그대로 들어간다. 다섯 `DO`는 앞의 `SET LOCAL` 세 줄이 넘긴 값으로 보므로 그 줄들과 떼어 돌리지 않는다. 좋아요를 옮기는 둘째 `DO`를 빼면 그 계정의 좋아요가 옛 번호의 해시로 남아, 뒤에 옛 번호로 본인확인한 계정이 그 글·댓글에 누르지 못한다. 신고를 옮기는 셋째 `DO`를 빼면 그 계정이 탈퇴한 뒤 새 번호로 다시 가입한 계정이 그 계정의 처리 전 신고와 24시간의 수를 잇지 않고, 옛 번호로 본인확인한 다음 사람이 잇는다. 신고의 해시는 손으로 고치지 않는다 — 기록 트리거가 이 트랜잭션 밖의 변경을 거절한다. 기록을 옮기는 넷째 `DO`를 빼면 그 계정의 지난 24시간의 쓰기 셈과 링크 사용이 옛 번호에 남아, 그 계정은 새 번호로 처음부터 세고 뒤에 옛 번호로 본인확인한 계정이 그 셈을 이어받는다. 시장 제안을 옮기는 다섯째 `DO`를 빼면 그 계정의 처리를 기다리는 제안과 지난 24시간의 제안이 옛 번호의 두 한도에 남아, 그 계정은 새 번호로 두 한도를 처음부터 받고 뒤에 옛 번호로 본인확인한 계정이 철회할 수도 없는 그 제안들을 한도에 이어받는다. 제안의 해시도 손으로 고치지 않는다 — 기록 트리거가 이 트랜잭션 밖의 변경을 거절한다. 옛 번호의 두 줄은 짐작하거나 앞서 찍은 것을 다시 쓰지 않는다 — 5단계를 할 때마다 그 계정의 지금 번호를 읽어 CLI로 센다(3단계). 그 계정의 번호가 아닌 번호의 해시는 다른 사람의 좋아요와 신고, 쓰기 셈과 링크 사용 기록, 시장 제안을 그 계정에 옮기고 새 번호에 있던 다른 좋아요를 지우게 되므로, `UPDATE`가 `old_phone`으로 보고(아니면 `UPDATE 0`) 첫 `DO`가 그 트랜잭션을 거절한다 — `UPDATE 0`은 알림일 뿐이고, 막는 것은 그 거절이다(`COMMIT`해도 `ROLLBACK`이 된다). 차례도 바꾸지 않는다 — 번호를 바꾸는 `UPDATE`가 그 계정의 본인확인 행을 쥔 뒤에 옮겨야, 그 계정이 그사이에 누른 좋아요와 낸 신고·시장 제안, 센 쓰기도 옮겨지고(좋아요와 신고, 센 쓰기는 그 행을 쥐고 쓰고, 시장 제안은 그 행을 쥐고 번호를 읽는다) 커밋 뒤의 것은 새 번호로 쓰인다. 거절된 변경은 회원이 다시 요청할 때 1단계부터 다시 한다 — 거절 전에 받은 확인으로 5단계만 다시 하지 않는다.
- 해시를 다른 곳에서 세지 않는다. 다른 키로 센 해시는 어느 번호와도 맞지 않아 기록해도 아무것도 막지 못한다.
- 번호의 기록은 번호를 바꾼 계정의 지급에만 더한다. 탈퇴로 취소된 지급(금액을 기다리다 탈퇴한 계정, ADR-0071)에는 더할 수 없다 — 트리거가 거절한다.

**로컬.** 같은 일을 개발 스택에서 해 보려면, `.env`의 `PHONE_HASH_KEY`(비워 두면 개발용 키)로 해시를 세고 개발 DB에 붙는다.

```bash
corepack pnpm --filter api build
corepack pnpm --filter api run phone-hash --psql
corepack pnpm --filter api run phone-hash --psql-old
docker compose exec -e PSQL_HISTORY=/dev/null postgres psql -U buddha_app -d buddha
```

## 초안 작성 전용 계정 (#433, ADR-0241)

시드가 자동화 계정 하나를 만든다. 검토 화면에 작성자가 ‘자동 생성’으로 나오면 수정자와 제출자를 따로 확인한다. 이 계정에는 로그인 수단·권한·지갑이 없다. 관리자 부여나 암호 재설정을 시도하지 않는다. Claude 설정과 초안 작성 절차는 별개다.

## 운영 마켓메이커 계정 (#115, ADR-0108)

운영 마켓메이커 계정은 봇(M10 #129)이 주문하는 계정 하나다(ADR-0107 결정 2 #73 11항). 계정 유형은 일반 사용자·운영 마켓메이커·자동화 세 가지다(ADR-0241). 이 계정만 운영 마켓메이커다. 운영자가 할 일은 없다 — 아래는 알아 둘 것과 읽기만 하는 확인이다.

- **누가 만드나.** 시드만 만든다. 배포의 `migrate`가 도는 시드가 그 계정이 없을 때만 하나 만들고(`[db:seed] market maker account: created`), 있으면 그대로 둔다(`… exists`). `SEED_ADMIN_*`와 상관없다. 둘째는 DB가 거절한다(`user_market_maker_uidx`). 운영 DB를 비우면(#116, [RESET.md](RESET.md)) 다음 시드가 새 id로 다시 만든다 — 그 id를 어디에 적어 두지 않는다.
- **로그인하지 않는다.** 비밀번호·소셜 로그인·세션이 없고, 주소(`market-maker@noemail.buddha.local`)는 메일이 가지 않는 서비스의 주소라 로그인·비밀번호 재설정·인증 메일이 모두 거절한다. DB도 그 계정의 세션·로그인 수단·비밀번호 재설정 행을 받지 않는다.
- **프로필이 없다.** 닉네임·소개·이미지·공개 id가 없어 공개 프로필은 없는 계정처럼 404다. 글·댓글·좋아요·신고·시장 제안을 서버가 거절하고 DB도 그 행을 받지 않는다. 그래서 `/admin/users`와 운영자 화면에도 보이지 않는다 — 관리자 화면에 '운영 마켓메이커'라는 이름으로 보이는 것은 봇 관리 화면(M10 #182)부터다.
- **관리자가 될 수 없다.** 관리자 권한(`profiles.role`)은 계정 유형과 따로 있고 프로필에 있다. 프로필이 없으니 `/admin/admins`의 부여는 그 계정을 찾지 못하고(없는 계정처럼 404), 시드도 그 주소를 관리자로 받지 않는다. 계정 제한·경고도 같은 까닭으로 404다(잔고 조정은 #116이 모든 계정에서 없앴다) — 봇을 멈추는 것은 계정 조치가 아니라 봇의 중단 스위치(M10 #130)다.
- **Coin.** 시작 Coin을 받지 않고(API와 DB가 거절한다) 사용자 원장 계정도 잔고 행도 없다 — 사용자 원장 계정은 사람 계정의 것이고 DB가 이 계정의 것을 거절한다(#116, ADR-0109). 봇이 쓸 Coin은 시장마다의 '마켓메이커 자금' 원장 계정(`ledger_accounts`의 `market_maker_funds`, 주인이 이 계정)에 두고, 그 원장 계정은 봇이 그 시장에 처음 배정받을 때(M10 #129) 생긴다. 아래 [원장 계정](#원장-계정-116-adr-0109).
- **쌍 소각.** 이 계정이 한 시장에서 잠기지 않은 YES와 NO를 함께 가지면 봇(M10 #129)이 그 수만큼 바로 소각하고, 쌍마다 100 Coin이 그 시장의 담보에서 마켓메이커 자금으로 돌아온다('쌍 소각 반환', ADR-0107 결정 2 #73 12항). 거래 중·거래 일시 중단인 시장에서 거래 마감 시각 전에만 하고, 마감 뒤와 '담보·원장 장애' 일시 중단 동안에는 하지 않는다(이미 다른 사유로 일시 중단된 시장에 기록된 원장 장애는 아직 막지 않는다 — 그 기록을 만드는 #93이 소각 거절에 더한다). 운영자가 할 일은 없다. 아래 [계약과 담보](#계약과-담보-118-adr-0110).
- **체결.** 이 계정의 주문도 회원의 주문과 같은 매칭 규칙으로 체결한다(#117, ADR-0111). 봇은 매수 호가만 내므로 회원이 봇에게서 계약을 사는 것은 늘 반대 결과 매수의 쌍 발행이고, 봇의 매수 호가에 바로 파는 것은 계약을 가진 회원의 매도다. 사람이 아닌 계정은 모두 한 자기 체결 묶음이라 봇끼리는 체결하지 않는다(봇의 YES 매수와 NO 매수도 쌍을 만들지 않는다). 운영자가 할 일은 없다.
- **사람 수에서 빠진다.** 참여자 수·'사용자 체결 0건'과 판정 이의의 자격은 사람 계정만 센다(ADR-0107 결정 1 #177 13항). 사람 계정인지는 한 규칙(`isHumanAccountType`, SQL `is_human_account`)으로만 가린다. 참여자 수(#121)는 주문 접수가 책을 읽을 때 그 규칙으로 가린 주인(`OrderOwner.human`)으로 세고, 확인 SQL은 체결에 복사한 계정 유형으로 다시 센다([시장 통계](#시장-통계-121-adr-0116)). 거래량은 사람 계정이 한쪽인 모든 체결을 센다(봇과의 체결 포함, #177 12항) — 봇끼리의 체결은 생기지 않으므로(0062 `fills_check`) 모든 체결이다.

**확인(읽기만).** [휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)의 2단계(셸)와 4단계(psql)로 붙어 돌린다. 줄이 하나이고 `profiles`·`sign_ins`·`sessions`·`user_ledger_accounts`가 0이어야 한다. `funds_accounts`는 봇이 자금을 둔 시장의 수다(#129 전에는 0). 줄이 아예 없을 때만 아직 시드가 돌지 않은 DB다 — 손으로 만들지 않고 호스트 셸에서 시드를 돌린다(`sudo docker compose -f /data/buddha/compose.yaml run --rm migrate`, 초기화가 [RESET.md](RESET.md) 8단계에서 도는 것과 같은 일).

```sql
SELECT u.id, u.created_at, u.email_verified,
  (SELECT count(*) FROM profiles p WHERE p.user_id = u.id) AS profiles,
  (SELECT count(*) FROM account a WHERE a.user_id = u.id) AS sign_ins,
  (SELECT count(*) FROM session s WHERE s.user_id = u.id) AS sessions,
  (SELECT count(*) FROM ledger_accounts l
    WHERE l.owner_id = u.id AND l.kind = 'user') AS user_ledger_accounts,
  (SELECT count(*) FROM ledger_accounts l
    WHERE l.owner_id = u.id AND l.kind = 'market_maker_funds') AS funds_accounts
FROM "user" u
WHERE NOT is_human_account_type(u.account_type);
```

계정 유형은 고치지 않는다 — 어느 롤로도 DB 트리거(`user_keep_account_type`)가 거절한다.

## 원장 계정 (#116, ADR-0109)

원장은 원장 계정 사이의 이동이다(ADR-0107 결정 2 #73 1·11항). 원장 계정은 넷이다: 사람 계정마다의 사용자 계정(`user`, 가입 트리거가 잔고 0으로 연다 — 관리자·탈퇴한 계정도 사람이다), 운영 금고 하나(`treasury`), 시장마다의 담보(`market_collateral`)와 마켓메이커 자금(`market_maker_funds`, 주인은 운영 마켓메이커). 금고·담보는 주인이 없다. 사용자 계정 밖의 셋은 처음 쓰일 때 생긴다 — 담보는 그 시장의 첫 쌍 발행(#118의 처리를 #119의 체결이 부른다), 금고와 마켓메이커 자금은 금고 발행과 봇 배정(M10 #129)이다. 그래서 #129 전에는 금고가 없다. 운영자가 할 일은 없다 — 아래는 알아 둘 것과 읽기만 하는 확인이다.

- **손으로 바꾸지 않는다.** 원장 행은 어느 롤로도 고치거나 지우지 못하고(트리거 `ledger_entries_keep_record`), 원장 계정도 그렇다(`ledger_accounts_check`). 잔고 행은 원장이 말하는 그 계정의 합을 `ledger_coin`에 옮겨 적고, 원장 이벤트마다 내거나 받는 칸(가용·잠금)과 그것이 함께 움직인다. 잔고의 합(가용 + 잠금)만 바꾸는 UPDATE는 DB가 그 자리에서 거절하고(`balances_keep_ledger_gap` — 합과 `ledger_coin`의 차이는 어느 UPDATE로도 바뀌지 않는다), 이벤트 없이 둘을 함께 바꾸면 커밋 때 거절한다(`balances_follow_ledger`). `buddha_app`은 잔고 행을 넣거나 지우지 못하고 금액 열만 바꾼다.
- **관리자의 잔고 조정은 없다**(증감 모두, ADR-0107 결정 2 #73 7항). 관리자가 회원에게 Coin을 주거나 거두는 길도, 판정 오류가 아닌 운영 사고를 보상하는 길도 없다(그 공백은 오너가 받아들였다, D4). 판정 오류 보상(#144, ADR-0166)은 조정이 아니다 — 서버가 정산 기록으로 계산한 금액을 다른 관리자의 승인으로 원장 유형 `JUDGEMENT_COMPENSATION`(받는 계정에 신규 발행)으로 주고, 금액을 고치는 칸이 없다([판정 오류 사건과 보상](#판정-오류-사건과-보상-144-adr-0165-adr-0166)). 재지급(#74)은 회원이 지갑에서 신청해 조건을 채우면 그 요청에서 받고, 관리자는 기록을 읽기만 한다([재지급](#재지급-74-adr-0155)).
- **불일치.** #93 구현분의 시장·계정·총량 대사는 불변 관측을 `reconciliation_results`에, 실패를 `audit_failures`의 `market_reconciliation_mismatch`·`account_reconciliation_mismatch`·`supply_reconciliation_mismatch`에 남긴다. 거래 중 시장은 자동 중단하고 사람 계정은 새 주문만 보류하며 총량·금고 실패는 전역 거래를 멈추지 않는다. 통과 관측만으로 보류를 풀지 않는다. [대사와 보류 복구](#대사와-보류-복구-93-adr-0119) 절에서 수동 검사와 다른 관리자의 복구 승인을 진행한다. Coin 보정은 실패 결과와 현재 장부에서 계산한 후보에 묶인 2인 승인으로만 실행한다. 금고 부족은 대기하며 본인에게 사용자용 사유만 표시한다. 일반 원장 이벤트는 기존 가용+잠금과 `ledger_coin` 사이의 차이를 보존하고, 원장 사본이 실제 체인과 같을 때만 취소·정산 등 기존 쓰기를 수행한다. 계정 보류가 그 계정이 가진 시장의 정산 전체를 막는 것은 아니다. 원장이 가진 것보다 많이 낼 수 없고, 탈퇴는 차이가 닫혀 모두 0이 되기 전 거절된다. 기존 `ledger_balance_mismatch` 실패 기록은 보존한다.
- **사본이 어긋났을 때(`ledgerCoinMismatch` 참).** `ledger_coin`마저 원장 합과 다르면 — 예컨대 트리거 없이 `balances`만 옛 백업에서 되살려 가용과 사본이 함께 옛 값일 때 — 그 원장 계정은 **어떤 원장 이벤트도 받지 못한다**(ADR-0109 결정 12-8): 이벤트의 거래 후 잔고는 원장에서 이어야 하고 커밋 때 `ledger_coin`이 그와 같아야 한다. 시작 지급과 체결이 거절되고, 그 계정이 보유한 시장은 지급 트랜잭션이 통째로 되돌아가 정산 중에 머문다(워커 로그에 `does not continue its accounts' totals`가 매 분 남는다). 이것만은 #93을 기다리지 않고 오너가 사본만 원장 합으로 되돌린다 — Coin은 움직이지 않고 원장도 그대로이며, 가용 + 잠금과 원장의 차이는 위의 차이로 남아 이벤트를 받는다. 호스트에서 postgres 롤로 붙어(`sudo docker compose -f /data/buddha/compose.yaml exec -e PSQL_HISTORY=/dev/null postgres psql -U postgres -d buddha`) 감사가 남긴 원장 계정 id를 `:id`로 넣고 한 트랜잭션으로 돌린다. 차이를 지키는 트리거를 그 트랜잭션에서만 끄므로 다른 줄을 더하지 않는다. `UPDATE 1`이 아니거나 `SET CONSTRAINTS`가 오류를 내면 `ROLLBACK`한다. 다음 감사에서 `ledgerCoinMismatch`가 거짓이 되고 차이(`differenceCoin`)만 남는다.

  ```sql
  \set id 123
  BEGIN;
  ALTER TABLE balances DISABLE TRIGGER balances_keep_ledger_gap;
  UPDATE balances SET ledger_coin = ledger_account_last_after(account_id), updated_at = now()
    WHERE account_id = :id;
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE balances ENABLE TRIGGER balances_keep_ledger_gap;
  COMMIT;
  ```

**확인(읽기만).** 위와 같이 psql로 붙어 돌린다. 첫째는 사용자 계정 밖의 원장 계정과 그 잔고(가용·잠금과 원장 합 `ledger_coin`)다(주문 접수가 열리기 전과 #129 전에는 줄이 없다). 둘째는 전체의 보존이다: `carried`(원장 합의 합)가 `minted − burned`와 같아야 하고(발행은 보내는 계정이 없는 이벤트, 소각은 받는 계정이 없는 이벤트 — 소각은 탈퇴 소멸 하나다, 16항), 잔고가 원장과 어긋난 계정이 없으면 `held`도 같다. `held`와 `carried`가 다르면 그 차이가 어긋난 계정들의 차이의 합이다.

```sql
SELECT l.id, l.kind, l.market_id, b.available_coin, b.locked_coin, b.ledger_coin
FROM ledger_accounts l LEFT JOIN balances b ON b.account_id = l.id
WHERE l.kind <> 'user'
ORDER BY l.kind, l.market_id;

SELECT
  (SELECT coalesce(sum(available_coin + locked_coin), 0) FROM balances) AS held,
  (SELECT coalesce(sum(ledger_coin), 0) FROM balances) AS carried,
  (SELECT coalesce(sum(amount_coin), 0) FROM ledger_entries WHERE from_account_id IS NULL) AS minted,
  (SELECT coalesce(sum(amount_coin), 0) FROM ledger_entries WHERE to_account_id IS NULL) AS burned;
```

## 즉시 중단 사유 알림 (#423, ADR-0274)

- 관리자 알림함에서 시장·대사 결과 번호와 사유를 확인한다. 마감 후 체결은 당시 마감과 체결 시각, 중복 지급은 수령인별 판정과 지급 내역, 중복 활성 전략은 해당 시장 봇의 주문 이력을 대조한다. 자산·담보 차이는 아래 보정 절차로 확인한다.
- [즉시 중단 자동화](SETTINGS.md#즉시-중단-자동화-423-adr-0274)가 미정·거짓이면 새 경보는 알림함에만 남는다. 기존 장부 대사가 이미 중단한 시장일 수도 있다. 참이면 새 사유로 해당 시장과 봇을 보류하고 기존 긴급 문자 경로를 사용한다. 거래 중이던 시장만 일시 중단으로 바뀐다.
- 설정 변경으로 과거 경보를 재처리하거나 보류를 해제하지 않는다. 배포 전에 있던 기록은 새 자동 중단의 근거로 쓰지 않는다. 같은 시장·사유로 새 사건이 생기면 다시 알린다. 다음 대사가 통과해도 원인을 확인한 뒤 아래 2인 절차로 복구한다. 전체 주문 접수 닫기는 관리자가 별도로 결정한다. 체결률을 이유로 위험 한도를 자동으로 높이는 기능은 없다.
- 판정 확정 때부터 정산 기록에 연결되지 않은 지급은 원장 항목 번호로 대조한다. 배포 전부터 남은 지급이 정산 중에도 그대로면 다시 경보하지 않는다. 무효 정산은 같은 수령인의 YES·NO 지급을 모두 연결한 뒤 중복 검사를 마친다. 중간에 지연 제약을 강제로 검사해 거래가 거절되면 부분 지급을 직접 넣지 말고 원래 정산 작업을 재확인한다.

## 대사와 보류 복구 (#93, ADR-0119)

대사·지속 보류·보정·2인 복구를 구분한다. 배포하면 자동 중단 잡이 켜지며 보정은 다른 관리자의 승인으로만 실행하므로 머지는 오너 승인을 기다린다. 0065는 새 결과/보류/보정/복구 표와 검사, 시스템 중단자 NULL의 조건, `ledger_hold` 주문 거절을 추가한다. 마이그레이션 자체는 기존 행을 고치거나 지우지 않는다. `order.accepting`은 #126과 완료된 #93 배포 뒤 오너가 연다.

시장은 미검사·새 시장 원장 이벤트·마지막 실패·잔고와 계약 잠금 변화·새 즉시 중단 사유를 매 분 최대 500개 검사한다. 보유 계약이나 활성 매도 잠금이 바뀐 시장은 대사 결과의 `positionRevision`과 현재 순번이 달라져 다시 검사한다. 보유 계약을 삭제했거나 변경 시각이 그대로인 경우도 포함한다. 계정·총량은 매일 04:00 KST에 검사하며 수동 검사도 같은 공통 함수를 쓴다. 시장 담보·마켓메이커 자금·계약·주문 잠금, 사람 계정의 모든 시장 매수 잠금과 원장, 발행−소각 총량을 대조한다. 지급 중·지급 완료 시장은 #126의 영구 정산 사실과 실제 지급/담보 원장도 확인한다. 이벤트 없는 모든 잠금 손상을 매 분 전수 조사하거나 통계를 자동 정정하지는 않는다.

시장 불일치는 지속 보류를 만들고 OPEN이면 `ledger_failure`로 자동 중단한다. 시스템 중단은 `paused_by=NULL`과 고정 문장 ‘담보·원장 대사에서 불일치가 확인되어 거래를 일시 중단했습니다.’로 구별한다. 다른 사유의 기존 중단은 바꾸지 않는다. SCHEDULED 보류는 검사 통과 뒤에도 복구 전 개장을 막고, 마감 뒤 보류는 판정을 허용하되 지급을 보류한다. 계정 불일치는 해당 사람의 새 주문만 막고, 취소·정산은 기존 원장 검사를 따른다. 총량·금고 실패로 전역 접수를 멈추지 않는다.

1. `/admin/audit-failures`에서 대상·최근 실패/통과·예상값/실제값을 확인한다. 최근 통과가 있어도 활성 보류는 남는다. 옛 `ledger_failure` 중단과 `closed_at_close` 기록도 복구 전까지 실효 보류이며 첫 검사에서 새 보류와 연결한다. 이때 실패 결과 id가 NULL일 수 있다.
2. 서버가 지원하는 Coin 차이는 아래 보정 절차로 요청한다. 수량·주문 잠금·원장 사본 손상 등 후보가 없는 문제는 Coin을 임의로 넣어 덮지 않는다. 위의 오너 전용 **원장 사본만** 복원하는 절차를 일반 잔고 보정이나 보류 해제로 대신 쓰지 않는다.
3. ‘다시 검사’를 실행한다. 새 결과·실패·보류를 쓸 수 있고 시장을 자동 중단할 수도 있다. 실패 관측을 영구 기록하려면 이 수동 재검사를 사용한다.
4. 통과한 활성 보류의 복구를 사유와 함께 요청하고 다른 관리자가 승인한다. PAUSED는 시장 상세의 기존 재개/조기 마감 요청을 사용한다 — 사건 선공개로 멈춘 시장은 보류가 생겨도 그 사유 그대로라 조기 마감만이다(재개는 `path` 'early close only'로 거절 — [조기 결과 제보](#조기-결과-제보-357-adr-0196)의 '조기 마감', ADR-0223). 요청의 `holdId`·`failureResultId`는 고정되므로 재실패 뒤의 낡은 요청은 반려/철회하고 다시 요청한다. 반려/철회는 보류를 풀지 않는다.
5. 승인 트랜잭션 안의 새 대사가 통과해야 보류가 끝난다. 실패하면 승인·그 검사·복구·주문 변경 전부 롤백되어 대기 요청이 남는다. 성공하면 PAUSED의 남은 주문은 ‘취소 완료(일시 중단)’, 이미 마감/취소된 시장의 주문은 ‘만료’로 끝난다. 마감/취소 상태를 되돌리지 않는다. 계정 복구는 기존 주문을 취소하지 않고 새 주문 보류만 푼다. SCHEDULED 복구도 개장 자체를 대신하지 않는다.

**Coin 보정.** 실패 결과의 ‘보정’에서 서버가 계산한 대상·금액·전후 값을 확인한다. 임의 금액은 입력하지 않는다. 원장이 올바른데 실제 잔고가 90이면 100까지 부족한 10만 복원한다. 원장·발행 누계는 바꾸지 않고 상대방 금고 이동 없이 복원 사실을 영구 기록한다. 대상 자체가 금고이면 그 금고의 실제 부족만 복원한다. 실제 잔고가 110·원장이 100이면 금고에서 대상 **원장만** 10 보충하며 대상의 실제 잔고는 110 그대로다. 시장 담보는 계약과 지급 의무가 맞을 때만 정확한 부족분을 금고에서 충당하거나 초과분을 금고로 반환한다. 사용자 실제 Coin 차감·기지급 정산 회수·과거 원장 수정은 없다.

내부 사유와 사용자용 사유를 구분해 요청하고 다른 관리자가 승인한다. 사용자용 사유는 대상 사용자 본인의 지갑 보정 이력에만 표시한다. 내부 감사 상세·요청/승인 사유·관리자 신원은 공개하지 않는다. 원장 보충은 본인 이력에서 **실제 잔고 변화 없음**으로 구분한다. 실제 잔고만 복원한 기록을 가짜 송금 원장으로 만들지 않는다.

금고가 부족하면 승인과 모든 쓰기를 되돌려 요청을 대기 상태로 유지한다. #129의 금고 발행 절차로 재원을 마련한 뒤 다른 관리자가 다시 승인한다. 금고 음수를 허용하거나 재원 마련 뒤 자동 승인하는 잡은 없다. 같은 문제의 반복 검사나 금고 잔액만 바뀐 것은 대기를 무효화하지 않지만, 대상 장부·필요 금액이 바뀌면 낡은 요청을 반려/철회하고 새 후보를 확인한다. 전역 보정 대기 목록에서 이전 검사에 연결된 요청도 찾을 수 있다. 보정 뒤 새 대사가 통과하더라도 보류는 위의 별도 복구 승인이 끝나야 해제된다.

수동 CLI는 **읽기 전용이 아니다**. 대사 결과·실패·보류·시장 자동 중단을 쓸 수 있다. 인자가 없으면 전체, selector는 아래 중 하나만 받는다. 잘못된 인자는 연결 전에 거절한다. JSON 결과를 출력하며 불일치나 실행 오류가 하나라도 있으면 종료 코드 1, 전부 통과하면 0이다. Coin 보정·보류 해제는 하지 않는다.

```sh
pnpm --filter worker run job:ledger-audit
pnpm --filter worker run job:ledger-audit --market-id <UUID>
pnpm --filter worker run job:ledger-audit --user-id <USER_ID>
pnpm --filter worker run job:ledger-audit --account-id <ACCOUNT_ID>
pnpm --filter worker run job:ledger-audit --supply
```

운영 호스트의 기존 worker 이미지 명령에도 같은 selector를 붙일 수 있다. 이 문서 작업은 아래 명령을 실행하지 않았다.

```sh
sudo docker compose -f /data/buddha/compose.yaml exec worker node apps/worker/dist/scripts/run-ledger-audit.js --supply
```

**확인(읽기만).** 다음 SELECT 4개는 2026-11-09에 전용 `buddha_m93_test`(테스트 Postgres 5433)의 `BEGIN READ ONLY` 트랜잭션에서 실행 성공을 확인한 뒤 롤백했다. 운영 실행 결과가 아니다. 아래 조회는 기록된 관측을 읽으며 상태를 고치지 않는다. 전체 실패 원인은 최신 관측의 `findings`와 `facts`를 함께 확인한다.

활성 보류와 가장 최근 관측. `latest_passed=true`여도 `recovered_at`이 비어 있으면 2인 복구를 기다리는 보류다.

```sql
SELECT h.id AS hold_id, h.target_key, h.scope, m.status AS market_status,
       h.failure_result_id, h.legacy_pause_id, h.started_at,
       r.id AS latest_result_id, r.passed AS latest_passed,
       r.checked_at, r.source, r.findings
FROM reconciliation_holds h
LEFT JOIN markets m ON m.id = h.market_id
LEFT JOIN LATERAL (
  SELECT id, passed, checked_at, source, findings
  FROM reconciliation_results
  WHERE target_key = h.target_key
  ORDER BY id DESC LIMIT 1
) r ON true
WHERE h.recovered_at IS NULL
ORDER BY h.started_at, h.id;
```

첫 검사 전의 옛 중단을 포함한 실효 시장 보류. 두 조건 중 하나라도 참이면 보류이며, `closed_at_close`도 새 복구 기록이 생기기 전에는 보류다.

```sql
SELECT m.id, m.status,
       EXISTS (
         SELECT 1 FROM reconciliation_holds h
         WHERE h.market_id = m.id AND h.recovered_at IS NULL
       ) AS persistent_hold,
       EXISTS (
         SELECT 1 FROM market_pauses p
         WHERE p.market_id = m.id AND p.reason = 'ledger_failure'
           AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
           AND NOT EXISTS (
             SELECT 1 FROM reconciliation_recoveries r WHERE r.legacy_pause_id = p.id
           )
       ) AS legacy_hold
FROM markets m
WHERE EXISTS (
  SELECT 1 FROM reconciliation_holds h
  WHERE h.market_id = m.id AND h.recovered_at IS NULL
) OR EXISTS (
  SELECT 1 FROM market_pauses p
  WHERE p.market_id = m.id AND p.reason = 'ledger_failure'
    AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
    AND NOT EXISTS (
      SELECT 1 FROM reconciliation_recoveries r WHERE r.legacy_pause_id = p.id
    )
)
ORDER BY m.id;
```

최신 총량 관측과 복구 근거의 읽기. 실제 지금 상태는 수동 검사를 수행하기 전까지 이 관측 시각의 상태와 다를 수 있다.

```sql
SELECT id, checked_at, passed, source, facts, findings
FROM reconciliation_results
WHERE target_key = 'supply'
ORDER BY id DESC LIMIT 1;

SELECT h.target_key, r.hold_id, r.result_id, r.approval_id,
       r.requested_by, r.approved_by, r.recovered_at, r.legacy_pause_id
FROM reconciliation_recoveries r
JOIN reconciliation_holds h ON h.id = r.hold_id
ORDER BY r.recovered_at DESC, r.id DESC LIMIT 100;
```

## 계약과 담보 (#118, ADR-0110)

계약은 완전 담보다(ADR-0107 결정 1 #177 1항). YES·NO 한 쌍의 담보는 계약당 정상 지급과 같은 100 Coin이고, 시장마다 정산되지 않은 YES의 수와 NO의 수가 같으며, 그 시장의 담보는 정산되지 않은 쌍 × 100 Coin이다. 계약 값(정수 1계약, 지급 100 Coin, 틱 1 Coin, 가격 1–99 Coin, 무효면 계약마다 50 Coin)은 모든 시장에 같은 코드 고정값이라 운영자가 넣거나 바꾸는 값이 아니다([SETTINGS.md](SETTINGS.md) '출시 설정이 아닌 것'). 주문 접수(`order.accepting`)가 열리기 전에는 운영에 계약도 주문 잠금도 없다 — #119가 그 설정을 닫힌 채로 등록하고, 오너가 #126·#93이 운영에 배포된 뒤 관리자 화면에서 연다(ADR-0107 결정 3). 운영자가 할 일은 없다 — 아래는 알아 둘 것과 읽기만 하는 확인이다.

- **계약이 생기고 없어지는 길.** 계약은 반대 결과의 두 매수가 맞물린 체결(쌍 발행, D17)로만 생긴다: YES 매수자의 잠금에서 YES 가격 × 수량이, NO 매수자의 잠금에서 (100 − YES 가격) × 수량이 그 시장의 담보로 간다('쌍 발행 담보' 두 줄). 같은 계약의 체결은 주인만 바꾸고(매수자의 잠금에서 매도자에게 '체결 대금', 담보는 그대로), 계약은 운영 마켓메이커의 쌍 소각과 정산으로만 없어진다. 한쪽 결과만 만들거나 없애는 길은 없다. 회원에게는 쌍 발행·상환(소각)의 화면도 API도 없어(#177 6항) YES와 NO를 함께 가진 회원은 정산까지 보유한다 — 한 쌍은 어느 결과에서나 100 Coin이다.
- **주문 잠금.** 매수는 한도가격 × 수량의 Coin을(금액으로 낸 즉시 매수는 예산 전체를, #177 3항), 매도는 그 수량의 계약을 잠근다. Coin 잠금은 같은 원장 계정의 가용 → 잠금(`balances.locked_coin`)이고, 계약 잠금은 보유 행의 `positions.locked_qty`(보유 수량을 넘지 못한다)다. 둘 다 원장 이벤트가 아니고 주문 행이 근거다(#73 1항). 운영 마켓메이커의 Coin 잠금은 그 시장의 마켓메이커 자금에서 한다. 더 나은 가격의 차액, 남은 예산, 취소·만료는 잠금을 그 계정의 가용으로 푼다. 한 계정의 여러 시장 잠금이 가용을 넘지 못한다. '잠금 = 살아 있는 주문의 남은 잠금 합'의 대사는 #93이다.
- **봇의 쌍 소각.** 위 [운영 마켓메이커 계정](#운영-마켓메이커-계정-115-adr-0108)의 '쌍 소각'. 잠긴(대기 매도에 걸린) 계약은 소각하지 않고, 회원의 보유도 소각하지 않는다. 체결이 아니라서 시장가격·거래량·차트에 들지 않는다.
- **손으로 바꾸지 않는다.** 보유(`positions`)의 수량과 잠금, 담보의 잔고를 손으로 고치지 않는다. 아래 확인에서 어긋난 줄이 보이면 오너에게 알리고 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119) 절을 따른다. 지원되는 Coin 차이는 보정 요청과 다른 관리자 승인으로만 닫고, 수량·잠금 손상을 Coin으로 덮지 않는다. 정산은 살아 있는 매수·매도, 보유 잠금, 시장 전용 마켓메이커 자금의 잠금이나 원장 장애 보류가 남으면 지급을 시작하지 않고 그 시장이 정산 중(SETTLING)에 머물며 매 분 다시 시도한다(#126, ADR-0118). 마감이 남은 대기 주문을 만료하므로(#120, [시장 마감과 주문 만료](#시장-마감과-주문-만료-120-adr-0115)) 이제는 두 경우에만 생긴다: 담보·원장 장애로 묶인 채 마감한 시장 — 그 시장의 복구(#93)가 잠금을 풀면 다음 시도가 끝낸다 — 과, #120 배포 전에 마감해 대기 매도가 남은 시장(#120은 그 주문을 쓸지 않는다, ADR-0115 10-14) — 그 주인의 취소(#178, ADR-0113 12-9)가 잠금을 풀면 다음 시도가 끝낸다. 뒤의 것은 [주문 취소](#주문-취소-178-adr-0113)의 확인 (a)가 보인다(운영에는 주문 접수가 열린 적이 없어 없다).

**확인(읽기만).** [원장 계정](#원장-계정-116-adr-0109)과 같이 psql로 붙어 돌린다. 보유나 담보 원장 계정이 있는 시장마다 한 줄이다(주문 접수가 열리기 전에는 줄이 없다). `yes`·`no`는 정산되지 않은 보유의 합, `locked_yes`·`locked_no`는 그 가운데 대기 매도가 잠근 것, `collateral`은 그 시장 담보의 원장 합(`ledger_coin`)이다. 줄마다 `balanced`가 참이어야 한다(`yes` = `no`이고 `collateral` = `yes` × 100). 정산을 마친 시장은 모두 0이다. 거짓인 줄은 차례의 맨 앞에 온다.

```sql
SELECT m.id, m.status,
  coalesce(p.yes, 0) AS yes, coalesce(p.no, 0) AS no,
  coalesce(p.locked_yes, 0) AS locked_yes, coalesce(p.locked_no, 0) AS locked_no,
  coalesce(b.ledger_coin, 0) AS collateral,
  coalesce(p.yes, 0) = coalesce(p.no, 0)
    AND coalesce(b.ledger_coin, 0) = coalesce(p.yes, 0) * 100 AS balanced
FROM markets m
LEFT JOIN (
  SELECT market_id,
    sum(qty) FILTER (WHERE outcome = 'YES') AS yes,
    sum(qty) FILTER (WHERE outcome = 'NO') AS no,
    sum(locked_qty) FILTER (WHERE outcome = 'YES') AS locked_yes,
    sum(locked_qty) FILTER (WHERE outcome = 'NO') AS locked_no
  FROM positions WHERE NOT settled GROUP BY market_id
) p ON p.market_id = m.id
LEFT JOIN ledger_accounts l ON l.market_id = m.id AND l.kind = 'market_collateral'
LEFT JOIN balances b ON b.account_id = l.id
WHERE p.market_id IS NOT NULL OR l.id IS NOT NULL
ORDER BY balanced, m.id;
```

## 완전 담보 정산 (#126, ADR-0118)

결과 확정 뒤 워커가 자동으로 정산을 시작한다. YES·NO 결과는 이긴 계약마다 100 Coin, 진 계약마다 0이고, 무효는 YES·NO 각각 50이다. 매입 원가를 돌려주는 방식이 아니며 수수료는 0이다. 무효 판정을 승인한 다른 관리자의 승인이 운영 승인이고 지급 때 다시 승인하지 않는다. 계정 제한 중에도 지급하며 봇은 해당 시장의 마켓메이커 자금으로 받는다. 봇 자금의 금고 회수는 SETTLED/CANCELLED 커밋 뒤 별도 자동 작업으로 진행한다(#181, ADR-0125). 회수 실패는 사용자 지급 완료를 되돌리지 않는다.

- **배포 효과와 승인.** 새 설정은 없다. 이미 RESOLVED/SETTLING인 시장도 다음 실행에서 새 검사와 지급을 따르고 확정된 VOID 시장도 지급을 시도하므로 머지는 오너 승인을 받는다. 마이그레이션 0064는 영구 기록 표와 방어만 더하고 기존 기록을 지우거나 채우지 않는다. 이미 SETTLED인 옛 시장은 다시 지급하지 않는다. 주문 접수는 #93까지 배포된 뒤 오너가 연다.
- **기록.** 정산 전 양수 보유마다 `position_settlements`에 수량·원가·최종 판정/규칙 버전·결과·단가·지급액·정산 손익·지급 원장·시각을 남긴다. 진 계약의 0 지급도 기록한다. 이미 전량 매도해 수량 0이면 기록을 만들지 않는다. 정산 손익은 지급액 − 남은 원가이며 기존 누적 실현 손익에 더한다. 기록은 수정·삭제하지 않는다. 개인 정산 이력은 MY 거래·정산 이력의 '정산' 목록이다(#124, ADR-0143 — 본인 전용 `GET /me/settlements`가 이 기록의 열만 읽어 지급 0인 줄까지 보이고, 결과 확정 시각만 시장 행에서 온다). 공개 판정 기록(#24, ADR-0121)은 개인 지급액·보유·손익 없이 결과 확정/지급 완료 시각과 지급 지연 여부를 보인다.
- **한 번 지급.** SETTLING 시작은 먼저 커밋하고, 모든 지급·계약 소멸·기록·최종 대사·SETTLED는 시장별 한 트랜잭션이다. 한 건이라도 실패하면 그 지급 트랜잭션 전부가 롤백된다. 숫자 판정 버전은 기존 원장 키를 유지하고 NULL인 옛 판정은 `legacy` 키로 구별한다. 실제 판정 버전이 있으면 확정된 승인 기록과 규칙이 맞아야 한다.
- **지급 실패.** 살아 있는 매수/매도, 보유 잠금, 원장 장애 복구 보류, 부족/초과 담보, 계약 수량 불일치, 닫힌 계정의 양수 보유, 판정·영구 기록·지급 원장 불일치는 실패로 남고 SETTLING에서 매 분 다시 시도한다. 다른 시장 주문이 사람 지갑에 잠근 Coin은 막지 않는다. 지급이 대기 주문을 취소하지는 않는다. 원장 장애 시장은 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)의 최신 통과·2인 승인 뒤 복구하고, 옛 비보류 주문의 본인 취소는 #178이다. 실패한 시장은 운영 대기열의 정산 실패에 시도 수·마지막 오류·대사 보류와 함께 보이고, 원인을 고친 뒤 거기서 '정산 다시 시도'를 할 수 있다(#145, ADR-0163 — 아래 [운영 대기열](#운영-대기열-145-adr-0163)). 원인을 고치지 않고 누르면 같은 검사에서 다시 실패할 뿐이다.
- **완료 뒤 대사 실패.** 관리자 시장 상세의 정산 단계에 시도 수와 마지막 오류가 보인다. 시장이 SETTLING에 남고 `coin`이 `done`이며 마지막 오류가 있으면 최종 대사 실패를 확인한다. 성공해 SETTLED로 끝난 뒤에도 마지막 오류는 이전 실패 이력으로 남을 수 있으므로 오류 문자열만으로 현재 실패라고 판단하지 않는다 — 운영 대기열의 정산 실패도 SETTLING인 시장만 싣고 SETTLED가 되면 빠진다(#145, ADR-0163). 완료 표시는 유지해 재지급을 막으며 다음 시도도 대사를 다시 한다. 단계의 완료 표시만으로 지급 완료가 되지 않는다. 원인과 원장·보유·담보를 확인하고 손으로 수정하지 않는다. 결과 확정 시각(`resolved_at`)과 지급 완료 시각(`settled_at`)은 구별한다.
- **지급 완료 알림(#188, ADR-0160).** 지급이 끝나 지급 완료가 되는 그 트랜잭션이 마지막에 그 시장의 관심 등록자와 지급 때 계약을 가졌던 회원(`position_settlements`의 회원 — 지급 0인 진 쪽 포함)에게 '<시장> 결과 확정: <결과> · 지급 완료 · 내 지급액 <n> Coin'(관심 등록만 한 회원은 지급액 없이)을 MY › 알림에 쓴다. 지급액은 그 회원의 정산 기록의 합(두 쪽을 가졌으면 한 건)이고 손익은 싣지 않으며, 무효 지급도 '지급'이다. 결과 확정과 지급 중은 알리지 않는다(#52의 오너 답 52-12). **알림 쓰기가 실패하면 지급도 함께 되돌아간다**(#188의 오너 답 188-2): 시장은 지급 중(공개 '지급 지연')에 남고, 관리자 시장 상세의 정산 단계 `coin`에 시도 수와 마지막 오류가 보인다. 알림 쓰기의 문장을 Postgres가 거절했으면 오류는 `<SQLSTATE> notification write failed: …`이다 — 앞에 그 거절의 SQLSTATE가 붙고(알림 표의 트리거(`notifications_human_account`·`notifications_kept`)가 거절하면 '23000 …', 일시적인 잠금 대기·교착·직렬화 실패면 '55P03 …'·'40P01 …'·'40001 …') 받는 계정의 자리는 `<recipient>`다. 연결이 끊겼으면 SQLSTATE 없이 'notification write failed: …'이고, 쓰기 전의 입력 검사에서 실패했으면 'notification input <n> (market_settled): …'나 'judgement notice: …'다. 어느 것도 계정을 이름 대지 않는다. 매 분의 실행이 지급과 알림을 함께 다시 하므로 일시적인 실패(55P03·40P01·40001, 끊긴 연결)는 다음 실행에서 아무것도 잃지 않는다. 같은 오류가 되풀이되면 알림의 버그라 고쳐 배포될 때까지 지급 중 시장이 매 분 되돌아간다 — 그 시각과 오류를 오너에게 알린다. 정산 기록이나 알림 행을 손으로 넣지 않는다. 몇 명에게 알렸는지는 잡 결과·로그·관리자 화면 어디에도 없다(ADR-0064).
- **지급 뒤의 판정 오류.** 지급 완료 시장의 결과가 틀렸다고 드러나도 지급을 되돌리거나 다시 하지 않는다 — 시장의 결과·판정 버전·정산 기록·지급 원장은 그대로이고, 판정 오류 사건으로 기록하고 공개하며, 덜 받은 계정에는 그 위에 별도 승인된 보상을 더한다(#144, 아래 [판정 오류 사건과 보상](#판정-오류-사건과-보상-144-adr-0165-adr-0166)). 정산 기록을 지우거나 고쳐 다시 지급하지 않는다.

**확인(읽기만).** 정산 기록과 연결된 원장 금액을 시장·계약별로 본다. 지급 0인 기록의 `ledger_entry_id`는 NULL이고 그 밖은 `SETTLEMENT_PAYOUT` 한 행이다. 위 '계약과 담보' SQL은 미정산 보유만 읽으므로 완료 행에 남은 수량·원가나 봇 자금 잠금을 확인하지 못한다. 아래 두 번째 SQL은 지급 완료 시장의 모든 보유 행과 담보의 실제 원장 잔액, 시장 자금의 잠금을 따로 확인한다. 원장 키나 기록을 지워 재실행하지 않는다.

```sql
SELECT s.market_id, s.outcome, count(*) AS positions,
       sum(s.qty) AS settled_qty, sum(s.cost_basis_coin) AS cost_coin,
       sum(s.payout_coin) AS payout_coin, sum(s.settlement_pnl_coin) AS pnl_coin,
       coalesce(sum(e.amount_coin), 0) AS ledger_paid_coin
FROM position_settlements s
LEFT JOIN ledger_entries e ON e.id = s.ledger_entry_id
GROUP BY s.market_id, s.outcome
ORDER BY s.market_id, s.outcome;
```

```sql
SELECT m.id, coalesce(p.unsettled, 0) AS unsettled_positions,
       coalesce(p.qty, 0) AS qty, coalesce(p.cost, 0) AS cost_coin,
       coalesce(p.locked, 0) AS locked_qty,
       (ca.id IS NOT NULL AND cb.account_id IS NULL) AS collateral_balance_missing,
       coalesce(cb.available_coin, 0) AS collateral_available,
       coalesce(cb.locked_coin, 0) AS collateral_locked,
       coalesce(cb.ledger_coin, 0) AS collateral_ledger_copy,
       coalesce(l.coin, 0) AS collateral_ledger_actual,
       (fa.id IS NOT NULL AND fb.account_id IS NULL) AS funds_balance_missing,
       coalesce(fb.locked_coin, 0) AS funds_locked
FROM markets m
LEFT JOIN LATERAL (
  SELECT count(*) FILTER (WHERE NOT settled) AS unsettled,
         sum(qty) AS qty, sum(cost_basis_coin) AS cost, sum(locked_qty) AS locked
  FROM positions WHERE market_id = m.id
) p ON true
LEFT JOIN ledger_accounts ca ON ca.kind = 'market_collateral' AND ca.market_id = m.id
LEFT JOIN balances cb ON cb.account_id = ca.id
LEFT JOIN LATERAL (
  SELECT sum(CASE WHEN to_account_id = ca.id THEN amount_coin ELSE -amount_coin END) AS coin
  FROM ledger_entries WHERE from_account_id = ca.id OR to_account_id = ca.id
) l ON true
LEFT JOIN ledger_accounts fa ON fa.kind = 'market_maker_funds' AND fa.market_id = m.id
LEFT JOIN balances fb ON fb.account_id = fa.id
WHERE m.status = 'settled'
ORDER BY m.id;
```

숫자 열은 모두 0, `*_missing`은 거짓이어야 한다. 이 SQL은 영구 기록과 지급 원장의 버전·키·손익 결합까지 대신 검사하지는 않는다. 그 최종 대사는 워커의 공통 정산 검사가 수행한다.

## 주문 접수 (#119, ADR-0112)

회원과 운영 마켓메이커의 주문은 한 처리가 받는다(`placeOrder`, `@buddha/db`). 접수는 출시 설정 주문 접수(`order.accepting`)가 참일 때만 열리고, 배포한 뒤에도 미정(닫힘)이다(ADR-0107 결정 3). 운영자가 할 일은 아래 넷이다.

- **배포한 뒤 넣는 값.** `/admin/settings`에서 주문 속도 제한(`order.rate_limit`)과 가격 보호 폭 표준값(`order.price_protection_ticks`)을 기록 표의 출시 값 — 20회/분(오너 답 133-40, ADR-0180)과 5틱(C5, 133-33) — 과 사유(그 ADR 번호)로 넣는다([SETTINGS.md](SETTINGS.md) '출시 값 기록 표'). 출시 값은 '승인됨'으로 넣으므로 둘 다 한 관리자가 요청하고 다른 관리자가 승인한다(묶음별 승인, [SETTINGS.md](SETTINGS.md) '변경 승인', ADR-0175). 시험 환경처럼 속도 제한을 '승인됨'이 아닌 상태(시험값 20)로 미정에서 넣는 것은 제한을 조이므로 관리자 한 명이 바로 넣는다. 가격 보호 폭이 미정이면 시장을 검수 제출할 수 없고(개설 항목 '가격 보호 폭'), 속도 제한이 미정이면 계정 제한 없이 접속 주소 제한(1분 100회)만 걸린다. 값의 뜻은 [SETTINGS.md](SETTINGS.md).
- **주문 접수를 여는 때.** 정산의 대기 주문 확인(#126)과 완료된 #93이 운영에 배포된 뒤 오너가 `order.accepting`을 참으로 바꾸는 요청을 올리고 다른 관리자가 승인한다(열기는 2인 — 오너 답 331-7, ADR-0175). 재초기화 전의 데모 기간에는 시드 시장의 일괄 승인 전에 같은 2인으로 연다([시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)의 2, ADR-0213). 그 전에는 미정이나 거짓(닫힘)으로 둔다(첫 개장 전 재초기화 뒤에는 거짓·'시험값'(1인)을 거쳐 거짓·'승인됨'(2인) — [RESET.md '#149 첫 개장 전'](RESET.md#149-첫-개장-전-adr-0179) 5단계) — 닫힌 동안 새 주문은 운영 마켓메이커의 것까지 주문 행 없이 거절되고(`ORDER_INTAKE_CLOSED`), 이미 걸린 주문과 그 잠금은 그대로 남는다 — 그 주인은 취소할 수 있고, 일시 중단·계정 제한 승인·탈퇴가 취소한다([주문 취소](#주문-취소-178-adr-0113)). 거짓으로 바꾸면(관리자 한 명, 즉시 — 닫기는 멈추기다) 다시 닫힌다. 바꾼 값은 다음 주문부터다. 공개 호가와 견적(#179, ADR-0114)은 닫힌 동안에도 답한다 — 견적에 체결이 보여도 접수는 거절한다. 시장의 마감은 이 설정과 상관없이 남은 대기 주문을 만료한다([시장 마감과 주문 만료](#시장-마감과-주문-만료-120-adr-0115)). 닫힌 동안에는 새 사용자 체결이 생기지 않으므로 한 번도 연 적이 없는 지금은 #20 배포 뒤 마감하는 시장이 모두 취소(CANCELLED)가 된다. 연 동안 사람이 거래한 시장은 거짓으로 다시 닫은 뒤에 마감해도 그 체결이 남아 마감(CLOSED)으로 가 판정·정산을 거친다 — 판단은 설정이 아니라 그 시장의 체결 기록이다([거래 없는 시장의 취소](#거래-없는-시장의-취소-20-adr-0117)).
- **가격 보호 폭이 없는 시장.** #119 배포 전에 검수 제출한 시장은 폭이 비어 있을 수 있다(초안은 검수 제출 때 그때의 표준값을 넣으므로 상관없다). 아래 확인 (b)가 그 시장을 보인다. 거래 중·일시 중단 시장은 관리자 상세의 '가격 보호 폭 변경'(사유 필수, 관리자 한 명)으로 값을 넣는다 — 그 전까지 거래 중인 그 시장의 즉시 거래 주문과 그 견적(#179)은 `ORDER_INTAKE_CLOSED`로 거절되고 지정가는 받는다. 일시 중단·개장 예정 시장은 그 상태의 거절(일시 중단·개장 전)이, 거래 마감 시각이 지난 거래 중 시장은 '마감'이(#120, 워커가 마감하기 전) 폭보다 먼저라, 폭이 없어도 지정가까지 그 사유를 단 주문 행으로 거절되고 견적도 그 사유의 거절이다(409가 아니다). 검수 대기 시장은 승인이 거절하므로 초안으로 되돌려 다시 검수 제출하고, 개장 예정 시장은 되돌리거나 열린 뒤 바꾼다. 폭은 검수부터 DB가 잠가(`markets_price_protection_fixed`) SQL로 넣지 않는다.
- **운영 마켓메이커.** 같은 처리와 같은 규칙으로 주문한다(봇의 실행은 M10 #129). 속도 제한은 세지 않고(HTTP를 거치지 않는다), 주문 접수가 닫혀 있으면 봇의 주문도 거절된다. 봇의 잠금은 그 시장의 마켓메이커 자금에서 한다.

거래 중인 시장은 거래 마감 시각부터 워커가 시장을 마감하기 전이라도 새 주문이 '마감' 사유의 주문 행으로 거절되고(그 시장의 거래 마감 시각과 DB 시각만 본다, #120), 공개 호가·견적도 같은 사유로 비어 있다. 일시 중단·개장 예정 시장은 마감 시각이 지나도 그 상태의 사유('일시 중단'·'개장 전')가 먼저다. 거래 마감 시각 전에 받은 주문도 체결하는 순간에 다시 보아, 그 순간이 마감 시각을 지났으면 체결 없이 '마감'으로 거절한다.

주문과 체결은 지우지 않는다 — 서버가 시장·자산·호가 때문에 거절한 주문도 사유와 함께 남고(보존기간 없음), 주문 행은 어느 롤로도 지우지 못하며(`orders_keep_record`) 체결 행은 고치거나 지우지 못한다(`fills_keep_record`). 관리자는 권한이 있는 동안 주문할 수 없다(서버와 DB 트리거 `orders_refuse_admin_owner`).

**확인(읽기만).** [원장 계정](#원장-계정-116-adr-0109)과 같이 psql로 붙어 돌린다. (a)는 잠금이 걸린 주문의 합인지다: 원장 계정(사람의 사용자 계정, 시장마다의 마켓메이커 자금)마다 `locked_coin`이 걸린 수량 매수의 보호 한도 × (수량 − 체결)의 합과 같고, 보유마다 `locked_qty`가 걸린 매도의 (수량 − 체결)의 합과 같아야 한다. 줄이 없어야 한다 — 줄이 있으면 그 계정(`owner_id`, `market_id`)과 두 값(`locked`, `live`)을 오너에게 알린다(대사와 정정은 #93). (b)는 가격 보호 폭이 없는 검수 대기·개장 예정·거래 중·일시 중단 시장이다.

```sql
SELECT 'coin' AS lock, a.kind::text AS holder, a.owner_id, a.market_id,
       b.locked_coin::text AS locked,
       coalesce(sum(o.protected_limit_price::bigint * (o.qty - o.filled_qty)), 0)::text AS live
FROM ledger_accounts a
JOIN balances b ON b.account_id = a.id
LEFT JOIN orders o ON o.status IN ('open', 'partially_filled') AND o.side = 'buy'
  AND o.user_id = a.owner_id AND (a.kind = 'user' OR o.market_id = a.market_id)
WHERE a.kind IN ('user', 'market_maker_funds')
GROUP BY a.id, a.kind, a.owner_id, a.market_id, b.locked_coin
HAVING b.locked_coin <> coalesce(sum(o.protected_limit_price::bigint * (o.qty - o.filled_qty)), 0)
UNION ALL
SELECT 'contracts', p.outcome::text, p.user_id, p.market_id, p.locked_qty::text,
       coalesce(sum(o.qty - o.filled_qty), 0)::text
FROM positions p
LEFT JOIN orders o ON o.status IN ('open', 'partially_filled') AND o.side = 'sell'
  AND o.user_id = p.user_id AND o.market_id = p.market_id AND o.outcome = p.outcome
GROUP BY p.user_id, p.market_id, p.outcome, p.locked_qty
HAVING p.locked_qty <> coalesce(sum(o.qty - o.filled_qty), 0)
ORDER BY 1, 3, 4, 2;
```

```sql
SELECT id, status, title, created_at
FROM markets
WHERE price_protection_ticks IS NULL AND status IN ('review', 'scheduled', 'open', 'paused')
ORDER BY created_at;
```

## 주문 취소 (#178, ADR-0113)

대기·부분 체결 주문의 취소는 한 처리가 맡는다(`order-cancel.ts`, `@buddha/db`). 취소는 남은 수량 전부를 그 요청의 트랜잭션 안에서 '취소 완료'로 끝내고 남은 잠금(매수의 한도가격 × 남은 수량 Coin, 매도의 남은 계약)을 가용으로 푼다. 체결 수량·금액은 그대로이고 원장 이벤트·체결·시장가격은 생기지 않는다. 정정과 일부 취소는 없고, 서버에 '취소 요청 중' 상태도 없다(화면의 상태, #123). 운영자가 할 일은 없다 — 아래는 어느 흐름이 어떤 사유로 취소하는지와 읽기만 하는 확인이다.

- **본인 취소.** 회원이 `POST /me/orders/:id/cancel`로 자기 주문을 취소한다(사유 '본인 취소'). 주문 속도 제한에 세지 않고, 주문 접수가 닫혀 있어도, 계정 제한 중에도 된다. 이미 끝난 주문은 그대로 답하고, 다른 계정의 주문은 없는 주문과 같이 답한다.
- **일시 중단.** 관리자가 시장을 멈추는 트랜잭션이 그 시장의 회원과 운영 마켓메이커의 대기 주문을 모두 취소한다(사유 '일시 중단'). 재개를 승인하는 트랜잭션도 상태를 바꾸기 전에 남은 대기 주문을 같은 사유로 끝내고, 조기 마감의 승인은 마감한 뒤 같은 순간에 남은 주문을 '만료'로 끝낸다(#120 — 멈출 때 모두 취소했으므로 보통 남은 주문이 없다).
- **담보·원장 장애로 멈춘 시장.** 이 시장은 복구할 때까지 주문의 잠금과 원장을 쓰지 않는다. 멈출 때 대기 주문은 잠금을 둔 채 남고, 회원의 본인 취소는 거절된다(`MARKET_NOT_OPEN`). 재개나 조기 마감의 승인이 복구이고, 그 트랜잭션이 대기 주문을 '취소 완료(일시 중단)'로 끝낸다. 복구 전에 마감 시각이 오면 시장은 예정대로 마감하고(사람 계정이 낀 체결이 없으면 취소 — [거래 없는 시장의 취소](#거래-없는-시장의-취소-20-adr-0117)) 대기 주문은 잠금과 함께 남는다 — 그 주문은 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)의 승인 트랜잭션이 '만료'로 끝낸다. 확인 (d)가 복구를 기다리는 주문을 보인다.
- **계정 제한.** 계정 제한(적용)을 승인하는 트랜잭션이 그 계정의 모든 시장의 대기 주문을 취소한다(사유 '계정 제한'). 제한이 끝나거나 풀려도 되살리지 않는다. 담보·원장 장애로 멈춘 시장의 주문은 건너뛰고 복구 때 끝난다 — 제한은 그대로 곧바로 걸린다.
- **탈퇴.** 탈퇴하는 트랜잭션이 회원의 대기 주문을 취소하고(사유 '탈퇴', 기록·운영 화면에만 보인다) 풀린 잠금까지 탈퇴 소멸로 처리한다. 담보·원장 장애로 멈춘 시장에 복구를 기다리는 주문이 있으면 탈퇴를 거절한다(`orders_awaiting_recovery`).
- **관리자 권한.** 권한 부여와 시드 승격은 같은 트랜잭션에서 대기 주문을 취소한다(사유 '관리자 권한', #143·ADR-0120). 원장 장애로 묶인 시장의 주문·잠금은 복구까지 보류하고 보유 계약은 남긴다. 부여 전 영향과 실제 취소·보류 수는 운영자 계정 화면에서 확인한다.

**확인(읽기만).** [원장 계정](#원장-계정-116-adr-0109)과 같이 psql로 붙어 돌린다. 잠금이 걸린 주문의 합인지는 [주문 접수](#주문-접수-119-adr-0112)의 확인 (a)가 본다. (a)는 거래 중이 아닌 시장에 남은 대기 주문이다(담보·원장 장애로 묶인 시장은 빼고). 마감이 남은 대기 주문을 만료하므로(#120) 줄이 없어야 한다 — 마감한 시장의 줄은 #120 배포 전에 마감한 시장의 남은 주문(그 주인이 취소할 수 있다)이다. #120 배포 뒤에 마감한 시장의 줄이면 어느 길이 만료 없이 시장을 마감한 것이니 오너에게 알린다. 실패한 마감은 트랜잭션 전체가 되돌아가 시장이 거래 중으로 남으므로 여기 보이지 않는다([시장 마감과 주문 만료](#시장-마감과-주문-만료-120-adr-0115)의 '마감이 매 분 실패할 때'). (b)는 탈퇴한 계정의 대기 주문, (c)는 계정 제한이 걸린 계정의 대기 주문(담보·원장 장애로 묶인 시장은 빼고)이고, 둘 다 줄이 없어야 한다. 줄이 있으면 그 주문과 시장을 오너에게 알린다. (d)는 새 활성 보류 또는 복구되지 않은 옛 원장 중단에 묶여 복구를 기다리는 대기 주문과 잠금이다. 활성 보류 id·실패 근거와 옛 중단을 함께 보이며, 새 보류만 있으면 중단 열은 NULL일 수 있다. (a)·(c)·(d)와 아래 취소 시장 확인은 모두 새 활성 보류와 옛 중단의 복구 연결을 같은 기준으로 읽는다. 이 네 SELECT도 2026-11-09에 전용 `buddha_m93_test`/5433의 읽기 전용 실행과 새 보류·옛 중단·복구 완료의 CTE 사례로 확인했다.

```sql
SELECT o.id, o.user_id, o.market_id, m.status AS market_status, o.status, o.created_at
FROM orders o
JOIN markets m ON m.id = o.market_id
WHERE o.status IN ('open', 'partially_filled') AND m.status <> 'open'
  AND NOT (
    EXISTS (
      SELECT 1 FROM reconciliation_holds h
      WHERE h.market_id = o.market_id AND h.recovered_at IS NULL)
    OR EXISTS (
      SELECT 1 FROM market_pauses p
      WHERE p.market_id = o.market_id AND p.reason = 'ledger_failure'
        AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
        AND NOT EXISTS (
          SELECT 1 FROM reconciliation_recoveries r WHERE r.legacy_pause_id = p.id)))
ORDER BY m.status, o.market_id, o.arrival_seq;
```

```sql
SELECT o.id, o.user_id, o.market_id, o.status, o.created_at
FROM orders o
JOIN profiles pr ON pr.user_id = o.user_id
WHERE o.status IN ('open', 'partially_filled') AND pr.nickname IS NULL
ORDER BY o.user_id, o.arrival_seq;
```

```sql
SELECT o.id, o.user_id, o.market_id, o.status, o.created_at
FROM orders o
WHERE o.status IN ('open', 'partially_filled')
  AND EXISTS (
    SELECT 1 FROM moderation_actions a
    WHERE a.user_id = o.user_id AND a.type = 'account_restriction' AND a.cancelled_at IS NULL
      AND (a.ends_at IS NULL OR a.ends_at > clock_timestamp()))
  AND NOT (
    EXISTS (
      SELECT 1 FROM reconciliation_holds h
      WHERE h.market_id = o.market_id AND h.recovered_at IS NULL)
    OR EXISTS (
      SELECT 1 FROM market_pauses p
      WHERE p.market_id = o.market_id AND p.reason = 'ledger_failure'
        AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
        AND NOT EXISTS (
          SELECT 1 FROM reconciliation_recoveries r WHERE r.legacy_pause_id = p.id)))
ORDER BY o.user_id, o.arrival_seq;
```

```sql
SELECT o.market_id, m.status AS market_status, h.id AS hold_id,
       h.failure_result_id, p.id AS pause_id, p.paused_at, p.end_kind,
       o.id AS order_id, o.user_id, o.side, o.outcome, o.status,
       o.qty - o.filled_qty AS remaining_qty,
       CASE WHEN o.side = 'buy' THEN o.protected_limit_price::bigint * (o.qty - o.filled_qty)
            ELSE 0 END AS locked_coin
FROM orders o
JOIN markets m ON m.id = o.market_id
LEFT JOIN reconciliation_holds h ON h.market_id = o.market_id AND h.recovered_at IS NULL
LEFT JOIN LATERAL (
  SELECT p.id, p.paused_at, p.end_kind
  FROM market_pauses p
  WHERE p.market_id = o.market_id AND p.reason = 'ledger_failure'
    AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
    AND NOT EXISTS (
      SELECT 1 FROM reconciliation_recoveries r WHERE r.legacy_pause_id = p.id)
  ORDER BY p.paused_at DESC, p.id DESC LIMIT 1
) p ON true
WHERE o.status IN ('open', 'partially_filled')
  AND (h.id IS NOT NULL OR p.id IS NOT NULL)
ORDER BY o.market_id, o.arrival_seq;
```

## 개장 전 유동성 설정 (#72, ADR-0122)

`/admin/settings`의 유동성 표준값 여섯 항목은 처음에 모두 미정이다. 관리자 시장 상세에서 아직 저장된 유동성 설정이 없는 초안의 폼을 열면 명시된 값과 설계 제안·시험값·승인됨 상태를 제안한다. 비어 있는 값은 직접 입력한다. 출시 설정 조회에 실패하면 다시 조회하거나 '표준값 없이 직접 입력'을 누른다. 직접 입력해도 저장하려면 프리셋 목록을 불러와 기준 버전을 확인해야 한다. 화면 조회만으로는 시장이나 버전을 저장하지 않으며, 이미 저장한 시장과 작성 중인 폼에는 변경된 표준값을 소급하지 않는다. 시험값은 운영 승인 수치가 아니다.

관리자 시장 상세의 유동성 설정에서 A·L·b·호가 단계·방향별 기본 물량·안전 간격을 입력하고 사유와 함께 저장한다. L은 A 이하여야 한다. 현재 설정·개장 버전·버전별 작업자와 시각·사유를 같은 화면에서 확인한다. 직접 LMSR의 참고 손실식이 봇 손실을 보장하지 않으며, 표준값은 오너가 정하고 시장마다 다른 값은 검수자가 판단한다(오너 답 133-17·133-19, ADR-0171). 다만 #191에서 비중 축소의 착수를 정하기 전에는 사용자 호가가 충분해 보인다는 이유로 표준값보다 봇 몫을 줄이는 쪽으로 정하지 않는다(아래 [마켓메이커 운영 통제](#마켓메이커-운영-통제-130)의 #191 문단, 오너 답 191-3 — '줄이는 쪽'은 ADR-0199 I-5). 재초기화 뒤 유동성 표준값은 A 40,000 Coin, L 10,000 Coin, b 200, 호가 단계 5, 방향별 기본 물량 20, 안전 간격 1이다(ADR-0278). 재초기화 전 데모는 C5의 A 10,000 Coin, L 4,000 Coin, b 100을 유지한다(ADR-0171 결정 1의 133-33 행, [SETTINGS.md](SETTINGS.md#출시-값-기록-표-133-adr-0171) '출시 값 기록 표'의 키마다의 행 — ADR-0180). 운영의 `/admin/settings`에 넣는 것은 #149 재초기화 뒤다([RESET.md '#149 첫 개장 전'](RESET.md#149-첫-개장-전-adr-0179)).

설정이 없으면 검수 제출과 승인이 거절된다. 설정을 입력하거나 수정한 관리자도 해당 시장의 검수를 승인할 수 있다 — 시장 공개 검수는 관리자 1인이 결정하고, 누가 설정을 넣고 고쳤는지는 기록으로 남는다(ADR-0219). 설정의 저장은 시장의 내용 버전을 하나 올리고(바뀐 항목 '봇 설정·배정 예산'), 승인은 화면이 읽은 최신 내용 버전만 받는다(#399, ADR-0220) — 검수 중인 시장의 설정을 바꾸면, 그 전에 연 승인 창의 승인은 '최신 버전이 아님'으로 거절되므로 [질문 검토 화면](#질문-검토-화면-403-adr-0225)을 다시 읽고 승인한다. 검수 중에도 설정을 바꿀 수 있고, 개장 예정(승인된) 시장의 설정을 바꾸면 승인이 해제되어 검수 중으로 돌아간다([승인 해제와 공개 방식](#승인-해제와-공개-방식-404-adr-0226)). 시드가 공개한 개장 예정 시장은 초안으로 되돌린 뒤 고친다. 실제 개장 때 사용한 버전은 고정되고, 개장 뒤의 변경은 #130의 별도 통제를 따른다. 낡은 화면의 저장이 거절되면 최신 버전을 읽고 변경 내용을 다시 검토한다.

기존 데이터에 설정을 자동으로 채우지 않는다. 설정이 없는 예약 시장은 개장하지 않으므로 관리자 상세에서 확인하고 그 시장의 질문 검토 화면에서 초안으로 되돌려 명시한 설정과 검수를 거친다. 이미 열린 시장을 이 PR이 멈추거나 다시 열지는 않는다. 설정 저장은 Coin 이동·금고 배정·봇 주문 실행을 하지 않으며, 실제 배정과 호가 실행은 #129에서 연결한다. 공개 API에는 설정이나 봇 참여 여부가 표시되지 않는다.

### 유동성 프리셋 (#427, ADR-0275)

**시장에 적용하기.** 관리자 시장 상세의 '운영 유동성 설정' → '설정 등록·변경'이나 '시드 시장 일괄 개장'의 '1단계 일괄 준비'에서 '프리셋'을 확인한다.

1. 첫 설정은 '표준'으로 시작한다. 출시 설정에 값이 있는 칸만 채워지므로 빈칸은 직접 입력한다. 기존 버전을 열면 시장에 저장한 값부터 보인다. 다른 프리셋을 선택하거나 '선택한 값 다시 채우기'를 누르면 입력하던 여섯 값이 바뀐다. 'M15 운영 규칙 적용'은 그대로이므로 별도로 확인한다. 개장 기준은 50%로 고정이고 가격을 직접 입력하는 칸은 없다.
2. 필요한 경우 여섯 값을 조정한다. 프리셋에 정해진 값과 다른 항목이 있으면 화면에 항목명이 나온다. 단일 시장의 '설정 사유'나 일괄 준비의 '사유'에 변경 이유를 적는다. '표준'에서 비어 있던 칸을 채우는 것만으로는 차이로 보지 않는다. 저장 사유는 차이가 없어도 필요하다.
3. 활성 프리셋의 최신 버전만 새 설정에 선택할 수 있다. 작업 중에 새 버전이 나오거나 해당 프리셋이 보관되면 사용할 프리셋을 다시 선택하고 값과 사유를 확인한다. 작성 중인 폼이 자동으로 최신 버전을 따라가지는 않는다. 처음으로 프리셋을 지정하거나 기준 버전만 바꿔 저장해도 시장에 새 유동성 버전이 생긴다.
4. '운영 유동성 설정'의 현재 버전과 '설정 변경 기록'에서 당시의 프리셋 이름·버전을 확인한다. 질문 검토 화면의 '운영 설정'과 '2단계 일괄 승인' 목록에서도 확인한다. '프리셋과 다르게 설정했습니다. 사유를 확인해 주세요.'가 보이면 해당 시장에 기록한 사유와 실제 값을 검토한다. 이 안내는 자동 검증과 별개다. 추가 사유를 요구하거나 일괄 준비에서 제외하지 않는다.

**프리셋 관리하기.** '프리셋 관리 열기 (새 창)'을 누르거나 '마켓메이커 지표'의 '유동성 프리셋'(`/admin/market-makers#liquidity-presets`)을 연다. 각 작업은 관리자 한 명이 '작업 사유'를 적어 처리한다.

- '프리셋 만들기'에서 '표준'과 이미 사용한 이름을 제외한 이름(64자 이내), 여섯 값과 필요한 상한을 입력한다. 위험 증가·감소 상한은 함께 입력하거나 둘 다 비운다. 시험 공급 상한은 별도로 정한다. '표준'의 값은 '출시 설정'에서만 바꾼다.
- '새 버전 만들기'로는 한 번에 한 묶음만 바꾼다. 가격 민감도 b가 한 묶음이고, A·L·호가 단계·기본 물량·안전 간격·상한 세 개가 다른 묶음이다. 보호 신호와 시간 설정은 전역 출시 설정에 둔다. 프리셋의 A 변경은 현재 배정액을 바꾸지 않는다. 열린 시장의 증액은 별도 통제에서 두 관리자가 처리한다.
- '보관하기'를 누르면 새 설정에는 선택할 수 없다. '보관됨'인 프리셋도 '버전과 변경 사유 보기'에서 이전 값과 사유를 확인할 수 있다. 새 버전을 만들거나 보관해도 이미 적용한 시장의 기준과 실제 값은 그대로 유지된다. 0125 이전에 저장한 버전에 프리셋 이름을 소급해 붙이지 않는다.

## M15 운영 규칙 표시 (#410, ADR-0232)

시장의 유동성 버전에는 'M15 운영 규칙' 표시가 있다(ADR-0232). M15 베타 운영안의 시장별·호가별 마켓메이커·실시간 규칙(#411부터)은 표시가 있는 시장에만 붙는다(ADR-0215 결정 7 '적용 범위'). 표시한 버전은 [유동성 프리셋](#유동성-프리셋-427-adr-0275)의 공급 상한과 시험 공급 상한을 저장한다. 이후 출시 설정이나 프리셋의 값이 달라져도 이미 저장한 버전은 바뀌지 않는다. 전체 한도(#413\~#415)는 표시와 상관없이 모든 봇 배정에 붙는다.

- **고르는 곳.** 새 유동성 버전을 만들 때만이다. 관리자 시장 상세의 '운영 유동성 설정' → '설정 등록·변경' 창의 'M15 운영 규칙 적용'(첫 버전은 꺼진 채 열리고, 다음 버전은 지금 버전의 표시로 열린다)과, [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)의 1단계 일괄 준비의 같은 체크 상자(꺼진 채 열린다 — 묶음의 모든 시장의 버전 1에 기록되고 확인 창이 '적용'·'적용 안 함'을 보인다)다. 표시만 바꿔도 새 버전이다. 프리셋과 그 버전, 여섯 값, 표시와 적용할 상한까지 모두 같으면 '지금의 설정과 같습니다'라고 나온다. 관리자 1인과 사유는 다른 유동성 저장과 같고(M15-Q7), 누가·언제·왜는 그 버전의 작업자·시각·사유이고, 작업 이력의 '유동성 설정' 기록(`market_update`)에도 표시가 함께 남는다.
- **열린 시장.** 개장 때의 표시를 끝까지 잇는다. 설정 변경·증액([마켓메이커 운영 통제](#마켓메이커-운영-통제-130))의 새 버전도 같은 표시이고, 표시를 바꾸는 통제 버전은 DB가 거절한다. 운영의 547개(ADR-0214)는 모두 표시 없음이고 새 규칙으로 옮기지 않는다(M15-Q6).
- **보는 곳(읽기만).** '운영 유동성 설정' 카드의 현재 버전과 변경 기록의 버전마다, '운영 설정' 카드(관리자 시장 상세와 질문 검토 화면 — 버전이 없으면 '등록 전'), 일괄 승인 목록의 줄마다.
- **재초기화 전(ADR-0215 I-13 1).** 운영에서는 표시를 고르지 않는다 — 시장별 설정에서도 일괄 준비에서도 체크 상자를 꺼진 채 둔다. ADR-0215 결정 7 표의 마켓메이커 키 열다섯(즉시 중단 자동화와 Claude 키 넷을 뺀 것 — 그 키를 등록하는 PR은 모두 #410 뒤다)은 등록되어도 미정으로 두고 시험값도 넣지 않는다. 그래서 표시 없는 데모 547개를 세지도 막지도 않고 데모의 호가도 지금과 같다 — 전역 한도(#413\~#415)에 값이 들면 데모 547개가 합계를 채워 데모의 새 개장까지 막는다. 그 키에 값을 넣거나 표시를 골라야 하면 먼저 오너에게 여쭙고 M15-Q6과 다른 것으로 기록한다(ADR-0215 I-13 1). 미정인 새 키는 지금 동작을 유지하고 개장을 보류하거나 봇을 멈추지 않는다(M15-D6 — 마켓메이커 키 가운데 미정이면 개장을 보류하고 봇 호가를 멈추는 것은 세 위험 단계 키뿐이다, [SETTINGS.md '마켓메이커 위험 단계 설정'](SETTINGS.md#마켓메이커-위험-단계-설정-129)).
- **재초기화 뒤(ADR-0215 I-13 2).** 봇 배정을 받는 시장은 모두 표시를 갖는다 — 그 시장의 유동성 설정이나 일괄 준비에서 'M15 운영 규칙 적용'을 켠다. #149의 첫 시장도 그렇다([LAUNCH-CHECKLIST.md '첫 개장 승인과 기록'](LAUNCH-CHECKLIST.md#첫-개장-승인과-기록-149-1a149-1b) 1). 일괄 승인하는 관리자는 승인 전에 목록의 줄마다 'M15 운영 규칙: 적용'인지 본다([시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213) 6). 코드는 재초기화 전후를 알지 못하므로 이 차례가 지킨다(ADR-0232 I-1).
- **공급 상한(#411, ADR-0235·0275).** 표시한 새 버전은 선택한 프리셋의 위험 증가·감소 상한을 함께 저장한다. '표준'을 선택해야 [출시 설정의 두 표준값](SETTINGS.md#마켓메이커-공급-상한-표준값-411-adr-0235)이 적용된다. 둘 중 하나라도 미정이면 '표준'에는 상한이 없다. 직접 만든 프리셋에서 상한을 비우면 출시 값으로 채우지 않는다. 상한이 없으면 호가 단계와 기본 물량을 따른다. 상한이 있으면 YES·NO 각각 위험 증가 호가는 증가 상한과 기본 물량 중 작은 값까지, 위험 감소 호가는 감소 상한까지 중립을 넘지 않게 호가 단계 제한 없이 낸다. '운영 유동성 설정'과 일괄 승인 목록의 '공급 상한'에서 확인한다. 기본 물량이 더 작으면 설정한 증가 상한을 함께 표시한다.
- **상한을 바꾸려면.** 개장 전에는 원하는 상한이 있는 프리셋의 최신 버전을 골라 실제 값을 검토하고 사유와 함께 저장한다. 개장 예정 시장은 승인이 해제되므로 다시 승인한다. 시드 일괄 준비로 검수 중인 시장은 새 버전을 받지 않는다(ADR-0226 I-9). 그 시장은 일괄 승인하지 말고 아래 '표시를 잊었으면'과 같은 절차로 고친다. 개장 뒤에는 [마켓메이커 운영 통제](#마켓메이커-운영-통제-130)에서 허용한 설정 변경만 가능하며 원래 프리셋 버전을 유지한다(#426).
- **표시를 잊었으면(재초기화 뒤).** 열기 전에만 고친다.
  - 초안, 시장 하나로 검수 제출한 검수 중 시장, 개장 예정 시장 — 표시를 켠 설정을 다시 저장한다. 개장 예정이면 승인이 풀려 검수 중으로 돌아가고 다시 승인한다([승인 해제와 공개 방식](#승인-해제와-공개-방식-404-adr-0226)).
  - 일괄 준비로 검수 중인 시장 — 새 유동성 버전을 받지 않는다(「시드 시장 일괄 개장으로 준비된 검수 중 시장은 …」, ADR-0226 I-9). 일괄 승인하지 말고 그 시장의 질문 검토 화면에서 반려하거나 되돌린다. 그 시장은 초안으로 남고 일괄 개장 화면으로 돌아오지 않으므로, 초안에서 표시를 켠 설정을 저장하고 검수 제출해 시장 하나로 승인한다. 일괄 준비 전체를 표시 없이 했으면 묶음의 모든 시장이 그렇다.
  - 연 시장 — 고칠 수 없다(통제의 새 버전도 표시를 잇는다). 예정 개장 시각이 지난 시장(일괄 준비의 처음 값 '지금'이 그렇다)과 '즉시'로 승인한 시장은 승인하는 즉시 열리므로, 표시는 승인 전에 본다.

## 금고 발행과 마켓메이커 실행 확인 (#129)

관리자 메뉴 공개·시장 운영의 **금고**(`/admin/treasury`)에서 가용·잠금·원장 Coin과 누적 발행액을 확인한다. 첫 발행 전 금고 계정이 없는 상태는 ‘금고 준비 전’으로, 장부가 맞지 않는 상태는 ‘금고 잔고 확인 필요’로 구분한다. 읽지 못한 잔액을 0으로 표시하지 않는다. 금고가 정상이어도 개장 때 필요한 A보다 가용 Coin이 적으면 ‘부족’이며, 불일치와 다른 상태다. 불일치는 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)에서 확인한다.

발행 요청에 금액과 사유를 적으면 그 내용이 고정된다. 요청자와 **다른 현재 관리자**가 사유를 남겨 승인하거나 반려하고, 요청자는 대기 요청을 철회할 수 있다. 승인 화면에서 금액을 고칠 수 없고 승인 한 번에 발행 한 번만 기록한다. 대기·처리 요청과 실제 발행 완료 이력은 구분한다. 누적 발행액에 포함된 과거 원장 행에서 승인 이력을 추측해 만들지 않는다. 운영 금고는 회원에게 재량 Coin을 주는 수단이 아니다.

관리자 시장 상세의 **운영 마켓메이커 실행**에서 현재·개장·마지막 적용 설정 버전, 현재 실행 조건, 갱신 대기와 마지막 실행 시도·성공·실패를 확인한다. 마지막 개장 처리의 필요 Coin·금고 가용 Coin은 **그 시도 당시의 관측**이다. 과거 개장 성공이나 현재 준비 조건 충족만으로 지금 호가가 게시 중이거나 금전 대사를 통과했다고 판단하지 않는다. 실행 오류는 간결한 안내로 보이며 내부 SQL·원문 오류를 화면에 표시하지 않는다.

개장에는 검수 승인, 시장별 유동성 설정, 유효한 전역 위험 단계 설정과 실제 A 배정이 필요하다. 금고가 없거나 부족해 배정하지 못하면 개장 예정에 남고 관리자 목록·상세에 '공개 보류: 담보·예산 부족'처럼 원인을 보인다 — 개장은 그 앞에 공개 직전 재확인을 하고, 사유로 풀리지 않는다([공개 직전 재확인과 공개 보류](#공개-직전-재확인과-공개-보류-406-adr-0228), ADR-0228). 자금을 새로 발행할지는 위의 별도 2인 승인으로 결정하며 개장 처리가 자동 발행하지 않는다. 실제 배정과 함께 시장별 자금 계정·실행 상태가 준비된다. 이미 거래 중인 시장에 설정·자금을 소급해서 채우지 않는다.

**봇 배정 한도(#413, ADR-0263).** `/admin/settings`의 '봇 운영'에서 동시 봇 지원 시장 수 한도(`market_maker.max_funded_markets`, 1\~3개)와 동시 시장 배정 총액 한도(`market_maker.max_allocated_coin`, 1\~120,000 Coin)을 따로 정한다. 한 관리자가 사유를 적어 값을 넣고 바꾸거나 미정으로 돌릴 수 있다. 설계 제안·시험값도 적용되며 미정인 한도만 확인을 건너뛴다. '승인됨'으로 바꾸려면 다른 관리자의 승인이 필요하다. 재초기화 전에는 둘 다 미정으로 두고, 재초기화 뒤 첫 시장 전에는 **1개와 120,000 Coin**을 각각 '승인됨'으로 둔다(#149 7행).

- **합계.** 최초 배정부터 봇 자금 회수 완료까지 시장마다 한 번 센다. 배정 총액은 금고에서 그 시장의 봇 자금으로 옮긴 최초 A와 이후 증액을 모두 더한다(원장 `BOT_ALLOCATION`). 체결로 잔고가 줄거나 거래가 일시 중단·마감돼도, 지급 완료·취소 뒤에도 회수가 끝나야 시장 수와 배정액이 함께 빠진다. 회수액이 0이어도 완료 기록(`market_maker_recalls`)이 기준이다. 'M15 운영 규칙' 표시가 없는 기존 시장도 포함한다.
- **확인.** 최초 배정·증액·회수는 같은 금고 잔고를 잠가 차례로 처리한다. 최초 배정은 배정 뒤의 시장 수, 그다음 배정 총액을 확인하고 열린 시장의 A 증액은 증액분을 더한 총액만 확인한다. 한도와 같으면 통과한다. 넘으면 금고에서 송금하지 않고 새 시장은 개장 예정에 남으며 증액 요청은 대기 상태를 유지한다. 한도를 낮춰 기존 합계가 넘어도 이미 배정한 자금은 회수하지 않고 봇 호가도 중단하지 않는다. 한도 초과로 보류되면 금고를 더 발행해도 풀리지 않는다.

**전체 예약 위험 한도(#414, ADR-0264).** 재초기화 전에는 미정으로 둔다. 이후 첫 개장 전에 '봇 운영'의 전체 예약 위험 한도(`market_maker.max_reserved_loss_coin`, 1부터 30,000 Coin)를 30,000 Coin으로 요청하고 다른 관리자가 승인한다. 사유를 적은 관리자 한 명이 값을 바꾸거나 미정으로 돌릴 수 있다. 설계 제안·시험값부터 적용된다.

- **호가가 줄었을 때.** 회수하지 않은 모든 봇 지원 시장의 예약 최악 손실을 더한다. 표시 없는 시장도 센다. M15 표시 시장은 한도를 넘기는 증가분만 줄인다. 한도를 낮춰 이미 넘었어도 예약을 늘리지 않는 교체와 감소는 가능하다. 다른 시장의 잔고·보유량·주문 잠금이 맞지 않으면 먼저 원장을 확인한다.
- **확인 방법.** `market_maker_reservations`는 주기 종료 때의 계산값이다. 자산이나 주문이 바뀌면 그 시장의 행을 지우므로 이 표의 합계만으로 여유를 판단하지 않는다. 없는 행은 호가 공급 때 원장·자산·주문에서 다시 계산한다. 소유자 권한으로 트리거를 끄거나 잔고 행을 지우는 복구를 했다면 재개 전에 해당 시장의 계산값을 비운다.

**보호 신호(#419, ADR-0268).** M15 시장의 최근 60초 봇 체결이 30계약 이상이고 실효 방향별 차이가 전체의 80% 이상이면 단기 쏠림이다. 27 대 3은 해당하고 26 대 4는 해당하지 않는다. 보유 최악 손실이 3,500 Coin 미만에서 그 이상으로 올라 3초 동안 유지되면 누적 위험이다. 두 신호의 값은 [출시 설정](SETTINGS.md#마켓메이커-보호-신호-419-adr-0268)에서 각각 확인한다. 미정으로 돌려도 이미 들어간 보호는 그대로다. 재시작 전에 찍힌 체결과 손실 관측 기록도 확인한다.

**관리자용 봇 상태(#418, ADR-0267).** `/admin/market-makers`와 시장 상세에서 M15 봇의 보호·시험 공급·수동 중지·장애·종료 여부를 확인한다. 일반 대기와 공급 여부는 기존 준비 상태와 실행 결과를 함께 본다. 장애 사유가 있으면 장부 실패·대사 보류부터 확인한다. 재시도를 소진한 뒤의 정지와 수동 중지는 재개 조건이 다르다. 장부 보류를 해제한 뒤에도 '시험 공급 필요'가 남으면 정상 공급을 재개해도 된다는 뜻이 아니다. 시장 상세의 시험 공급 절차를 따른다.

**시험 공급(#420, ADR-0269).** 보호·장애 뒤에는 장부·자산과 원인을 먼저 확인한다. 거래가 열려 있고 보류가 해제된 뒤 관리자 1인이 해당 중단에 대한 사유를 적고 승인한다. 최신 상태가 바뀌었다는 안내를 받으면 다시 조회해 새로운 중단 원인을 확인한다. 기존 재개는 사용할 수 없다.

- 새 M15 유동성 버전을 만들기 전에 선택한 프리셋의 '시험 공급 상한'을 확인한다. '표준'은 봇 운영 설정의 시험 공급 상한 표준값을 사용한다. 운영안은 5계약이다. 설정하지 않고 저장한 버전에서는 시험 공급을 승인할 수 없다.
- 사용량은 양쪽을 합친 증가 방향의 누적 체결량과 살아 있는 잔량이다. 3계약 체결 후 최대 2계약이 남는다. 승인으로 누적 손실이나 보유 계약이 사라지지 않는다. 관측 상태도 함께 확인한다.

**시험 공급 관측과 확대(#421, ADR-0270).** 관측 설정 세 항목이 정해져 있어야 한다. 첫 유효 호가에서 정한 기한과 조건을 유지한다. 출시안에서는 60초 안에 봇이 실제 체결한 양이 10계약 이상이고 순방향 편향이 40% 이하면 통과한다. 양쪽 체결 모두 세며 위험을 줄인 체결도 포함한다.

- 통과해도 자동으로 정상 공급을 시작하지 않는다. 체결량·편향과 보호 사유가 해소됐는지 확인하고 관리자 1인이 사유를 적어 확대한다. 확대 승인 시 연속 손실 초과 시간은 다시 시작할 수 있도록 비운다. 실제 손실과 편향을 계산할 때 쓰는 체결 기록은 남는다.
- 기한 안에 통과하지 못하거나 새 신호가 발생하면 보호로 돌아간다. 점검을 기다리는 동안에는 기한 만료로 표시한다. 관측 설정이 미정인 동안 한도를 모두 쓰고 재고가 중립이 된 경우에도 설정을 마치면 보호로 돌아간다. 이전 승인을 재사용하지 않는다. 장부가 보류됐으면 우선 장부를 확인한다.

**보호 상태의 주문(#417, ADR-0266).** M15 표시가 있는 거래 중 시장이 보호에 들어가면 같은 거래에서 봇의 위험 증가 주문을 취소한다. 사람의 주문은 그대로 둔다. 보호 중에는 재고가 중립에 이를 때까지만 불균형과 최악 손실을 줄이거나 최악 손실을 유지하는 호가를 낼 수 있다. 같은 방향의 매수와 반대 계약 매도를 합쳐 확인한다. 봇의 일반 갱신·재시작이나 수동 중지 뒤 재개만으로는 보호가 풀리지 않는다.

- `market_maker_protection_events`에서 시장·진입 사유·당시 유동성 버전·통제 세대를 확인한다. 마지막 상태가 보호인지 시험 공급인지 확인한다. 자동 진입 신호는 #419, 시험 공급 승인은 #420에 따른다. 이전 시장의 표시나 운영 설정을 바꾸지 않는다.

**누적 운영 손실 예산(#415, ADR-0265).** 재초기화 전에는 미정으로 둔다. 이후 첫 개장 전에 `/admin/settings`의 '봇 운영'에서 베타 누적 운영 손실 예산(`market_maker.loss_budget_coin`)을 30,000 Coin으로 요청해 다른 관리자가 승인한다. 전체 예약 위험 한도와 별도다.

1. **소진 확인.** `/admin/alerts`의 긴급 알림 `market_maker_loss_budget`에서 당시의 예산(`budgetCoin`), 종료 시장별 실현 손실 합계(`realizedCoin`), 진행 시장의 예약 위험 합계(`reservedCoin`)를 확인한다. 이익은 손실과 상쇄하지 않는다. 금고나 자금 회수로 예산이 다시 차지 않는다. `partial`이 참이면 장부를 확인할 수 없는 시장을 뺀 금액만으로도 이미 예산에 닿았다.
2. **영향 확인.** 새 배정은 `loss_budget`으로 보류된다. M15 표시 시장에서 예약 위험을 늘리지 않는 호가는 가능하다. 예산이 계약 한 건에도 모자라 호가만 줄어든 경우(`loss_budget_limit`)에도 소진 전이면 개장할 수 있다. 봇 자금 불일치나 예약 위험 계산 불가가 표시되면 장부와 잠금을 먼저 확인한다. 전역 한도가 아닌 개별 시장의 수동 중지와 원장 장애도 따로 확인한다.
3. **재개 판단.** 변경 기록을 확인한 관리자 한 명이 증액 근거를 남긴다. 현재 값과 소진 당시 금액보다 큰 예산으로 바꿔 합계가 그보다 작아야 재개된다. 값이 미정이면 확인 기능은 꺼지며 첫 입력으로는 중단이 풀리지 않는다. 위험 감소나 '승인됨' 상태로의 변경만으로도 풀리지 않는다. 새 예산을 '승인됨'으로 바꿀 때는 다른 관리자의 승인을 받는다. 마지막 중단·재개는 `market_maker_loss_budget_events`의 가장 큰 `id`와 연결된 알림·출시 설정 변경 기록으로 대조한다. 재개에 필요한 장부를 확인할 수 없으면 증액과 승인 처리가 함께 취소된다(`loss_budget_unavailable`). 불일치를 먼저 복구하고 같은 금액과 대기 요청으로 다시 시도한다. 실제 자금 이체와 시장별 재개는 해당 절차를 따른다.

**출시 때의 금고(ADR-0215 M15-D22, ADR-0263).** 재초기화 뒤 첫 발행은 50,000 Coin(동시 시장 상한 1 × 표준 A 40,000 + 예비분 10,000) 전액을 한 번에 요청하고 다른 관리자가 승인한다. 예비분은 금고의 가용 잔액에 포함되므로 열린 시장의 증액(#130)이나 Coin 보정으로 줄 수 있다. 다음 시장을 검수 승인하기 전에 부족분을 채운다. 차례와 판단은 아래 [출시 운영](#출시-운영-133-adr-0171)의 '첫 개장과 시장 늘리기'다.

재초기화 전의 데모 기간에는 이것을 따르지 않고, 열 시드 시장 수 × 표준 A 10,000 + 예비분 4,000을 일괄 승인 전에 한 번 발행하며 상한을 세지 않는다([시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)의 3, ADR-0213).

단계 세 값의 미정·잘못된 조합은 봇 호가 실행을 막는다. 출시 값은 C5의 7000/9000/5000이다(오너 답 133-33 — [위험 단계 설정](SETTINGS.md#마켓메이커-위험-단계-설정-129), [SETTINGS.md '출시 값 기록 표'](SETTINGS.md#출시-값-기록-표-133-adr-0171)). `order.accepting`과 시장 중단·원장 보류도 그대로 따른다. 봇 상태와 시장 전체 거래 상태는 구분한다. **3회 시도 소진 뒤 해당 봇만 자동 정지한다**(오너 승인 2026-11-11). 정상 대기는 실패가 아니며 사람 거래는 유지한다. 안전한 봇 주문 취소는 별도로 진행하고, 원장 보류 등으로 취소하지 못한 잠금은 보존한다. 분당 스캔은 남은 정리만 다시 시도하며 자동 재개하지 않는다. 실행의 주기(ADR-0213 결정 7): 매 분 스캔이 남은 세대(대기, 정지의 정리, 오류의 재시도)를 다시 건다. 마지막 세대를 끝낸 켜진 봇은 시도한 적이 없거나, 마지막 시도 뒤 실행 상태·출시 설정(어느 키든)·그 시장의 상태(일시 중단·재개)가 바뀌었거나, 마지막 시도 뒤 10분(`MARKET_MAKER_IDLE_REFRESH_MINUTES` — 비교에 30초 여유를 두어 열 번째 매 분 스캔에 닿는다)이 지난 때 새 세대를 받는다. 체결·개장·운영 통제는 곧바로 갱신을 건다. 그래서 위험 단계·`order.accepting`의 변경과 시장 재개는 다음 매 분 스캔에서 한가한 봇에 닿고, 출시 설정이 바뀔 때마다 한가한 봇이 모두 한 번 실행된다. 실행마다 `market_maker_runs`에 행이 남는다 — 기다리는 봇은 매 분, 새것이 없는 한가한 봇은 10분마다다. 원인을 해결한 뒤 M15 표시 시장은 위 시험 공급 절차를 따른다. 표시가 없는 시장은 관리자 한 명이 사유를 적어 봇을 재개한다([마켓메이커 운영 통제](#마켓메이커-운영-통제-130), ADR-0271). 설정·재고·자금·실행 원인과 이력은 관리자 전용이며 공개 API·SSR·실시간 이벤트에 추가하지 않는다.

## 1초 상태·만료 점검 틱 (#416, ADR-0234)

워커는 1초마다 봇 시장과 대기 주문을 함께 읽는다(N07 §6.1, ADR-0234). 임대를 쥔 워커가 봇 주문 만료(`bot-order-expiry`, #424), 보호 신호(`market-maker-protection`, #419), 시험 공급 관측(`market-maker-trial`, #421), 주문 기한 갱신(`bot-order-renewal`, #425) 순으로 점검한다. 1초 간격은 코드 상수다.

- **활성화 조건.** [봇 주문 시간 세 항목](SETTINGS.md#봇-주문-유효기간-424-adr-0236)은 모두 미정으로 시작한다. 재초기화와 #425 배포를 마치고 지연·중복·취소 경합 시험과 #431의 화면 반영 지연 측정을 모두 통과한 뒤 두 관리자가 각 항목을 승인해야 작동한다. 'M15 운영 규칙' 표시 시장에서만 쓴다. 회원 주문과 표시 없는 시장의 봇 주문은 그대로다.
- **기한 부여(#424, ADR-0236).** 유효기간(`realtime.bot_order_ttl_seconds`)을 승인하면 새 봇 지정가 주문에 DB 시각을 기준으로 기한을 붙인다. 기존 무기한 호가도 설정 적용 시 정리한다.
- **승인값 적용·변경·철회(#426).** 세 시간 항목 중 하나의 적용값이 바뀌면 대상 M15 시장의 봇 주문 잔량을 일괄 정리하고 시장별로 대사한 뒤 새 호가 계산을 요청한다. 이미 기한이 지난 주문은 만료 처리하고 나머지 잔량은 취소한다. 새 주문은 대기 순서를 다시 받는다. 대사에 실패하면 설정 변경과 주문 정리를 함께 되돌린다. 승인 대기 중인 요청만으로는 주문을 정리하지 않는다.
- **기한 갱신(#425, ADR-0272).** 갱신 시점(`realtime.bot_order_renew_seconds`)과 유효기간이 모두 '승인됨'이고 갱신 시점이 유효기간보다 짧아야 한다. 생성 또는 직전 갱신부터 승인된 초가 지난 미체결·부분 체결 주문을 찾는다. 현재 유효기간과 같은 기간을 적용한 주문만 대상이다. 부분 체결은 갱신 시점을 늦추지 않는다.
  - 시장 잠금 안에서 거래 중·마감 전·주문 접수 중인지 확인한다. 봇이 켜져 있고 현재 유동성 버전의 최신 요청까지 처리한 정상 상태(`ready`)여야 한다. 재계산 대기·실행 오류·원장 보류·자산 불일치·위험 단계 설정 미비·보호 상태이면 갱신하지 않는다. 보호 신호가 발생했거나 시험 공급 중 호가 수량이 남은 한도를 초과했거나 관측 기한이 됐을 때도 갱신하지 않는다.
  - 기한을 넘기기 전에 `orders.renewed_at`을 DB 시각으로, `expires_at`을 그때부터 유효기간만큼 뒤로 옮긴다. 커밋 때 기존 기한에 닿았거나 지났으면 갱신을 취소하고 만료 처리에 맡긴다. 주문 번호·호가·잔량·대기 순서·잠금은 유지한다. 이 갱신으로 봇 실행 기록이나 새 세대를 만들지 않고, 재계산 요청이나 호가창 변경 알림도 보내지 않는다.
- **일반 재계산 묶음(#425, ADR-0272).** `realtime.recalc_batch_ms`는 다른 두 시간 설정과 별도로 승인한다. 첫 일반 봇 체결부터 정한 밀리초 동안 시장별 재계산 요청을 모은다. 종료 시각(`market_maker_runtime.normal_due_at`)은 후속 체결이 들어와도 늦추지 않는다. 워커는 해당 시각에 최신 세대를 처리한다. 중복 작업이나 끝난 묶음의 뒤늦은 작업은 건너뛴다. 위험 증가 차단·보호 진입·안전 취소·마감은 이 시간을 기다리지 않는다.
- **끄기.** 관리자 한 명이 사유를 남기고 해당 항목을 미정으로 돌린다. 갱신 시점만 끄면 기한은 계속 붙지만 연장하지 않는다. 유효기간을 끄면 기한 부여와 갱신이 모두 멈춘다. 묶음을 끄면 대기하던 시장의 재계산을 요청하고 이후 일반 체결도 별도 지연 없이 처리한다. 큐에 요청이 전달되지 않으면 매 분 점검이 미처리 세대를 찾는다.
- **워커가 멈추면.** 만료 시각부터 서버는 그 호가를 공개 호가창과 견적, 체결에서 뺀다. 잠금은 점검이 돌아올 때까지 남을 수 있다. 워커가 다시 돌면 지난 시각도 찾아 시장 잠금 안에서 다시 확인하고, 미체결 잔량의 Coin 또는 계약을 한 번 돌려준다. 원장 장애로 보류한 시장은 복구 절차를 따른다. 커밋 뒤에 호가창 변경을 알리고 봇 갱신을 요청한다. 갱신 요청이 전달되지 않아도 매 분 스캔이 남은 세대를 찾는다.
- **하는 일.** 1초 격자(정각 초)마다 한 번, 봇이 있는 거래 중·거래 일시 중단 시장의 집합을 한 읽기 전용 스냅숏에서 집합 단위 질의로 읽고(시장마다 질의하지 않는다 — 봇의 대기 주문은 원하는 점검이 있을 때만), 등록된 점검을 차례로 한 번씩 부른다. 'M15 운영 규칙' 표시와 상관없이 모든 봇 시장이 들고, 시장별 M15 규칙의 점검은 표시로 거른다([M15 운영 규칙 표시](#m15-운영-규칙-표시-410-adr-0232)). 쓰는 점검은 시장마다 시장 잠금을 쥐고 다시 읽은 뒤 쓴다. 틱의 DB 연결은 따로다(`application_name` `buddha-worker-tick`, 많아야 2개 — 점검이 없으면 0개).
- **돌고 있는지 보기.** 워커의 `/health`는 컨테이너 안에서만 열린다. [휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)의 2단계로 셸에 들어가:

  ```sh
  sudo docker compose -f /data/buddha/compose.yaml exec worker node -e "fetch('http://127.0.0.1:4100/health').then((r) => r.text()).then(console.log)"
  ```

  본문의 `checkTick`이 틱이다 — `running`(도는지), `checks`(위 순서대로 등록한 네 점검의 이름), `leader`(이 워커가 임대를 쥐었는지 — 점검이 없으면 `null`. 거짓은 다른 워커가 쥐었거나 Redis가 답하지 않은 것이고, 뒤의 것이면 `failures`도 는다), `ticks`(시작 뒤 틱 수 — 1초에 하나씩 는다. 두 번 불러 늘었으면 돈다), `overruns`(제 초가 지난 뒤에 끝난 틱 — 오래 걸렸거나 타이머가 늦게 울린 것), `skippedTicks`(그 때문에 건너뛴 초), `failures`(실패한 집합 읽기, 임대의 Redis 오류, 실패·시간 초과한 점검), `busy`(5초를 넘긴 호출이 아직 도는 점검의 이름 — 그 호출이 끝날 때까지 틱마다 건너뛰므로 그 점검은 돌지 않는다. 비어 있어야 정상이다), `busySkips`(그렇게 건너뛴 호출의 수), `lastTickAt`·`lastDurationMs`(마지막 틱의 초와 걸린 밀리초). 셈은 워커가 시작한 뒤의 것이다. `checkTick`은 설명일 뿐 200/503을 바꾸지 않는다 — 틱이 멈추거나 실패해도 컨테이너 헬스체크는 통과하고 재시작하지 않는다(ADR-0234 I-6).

- **로그.** 시작에 'check tick started'와 점검 이름, 멈출 때 'check tick stopped'. 60틱마다 'check tick summary'(넘침·건너뜀·실패의 수 — 건너뜀은 같은 줄의 넘침이 건너뛴 초다, 가장 긴 틱 `maxMs`, 가장 늦게 시작한 틱의 늦음 `maxLateMs`) — 그 1분이 깨끗하면 debug라 보이지 않고, 넘침·건너뜀·실패가 있었거나 바쁜 점검(5초를 넘긴 호출이 아직 도는 것)이 있었으면 warn이다 — 멈춘 점검은 풀릴 때까지 1분마다 warn 요약의 `busy`·`busySkips`로 보인다. 실패는 종류마다 1분에 많아야 한 줄(error)이고 그 사이의 것은 `suppressedSinceLast`로 센다 — 'check tick market set read failed'(집합 읽기 — 그 틱의 점검은 부르지 않는다), 'check tick check failed'(점검 하나 — 다른 점검은 그대로 불린다), 'check tick check timed out; skipped until it finishes'(점검 하나가 5초를 넘겼다 — 끝날 때까지 그 점검만 건너뛰고, 그동안 `/health`의 `busy`와 1분마다의 warn 요약에 남는다), 'check tick lease unavailable'(Redis가 답하지 않는다 — 그동안 틱은 일하지 않고 실패로 센다). 멈출 때 시간 초과 뒤에도 도는 점검이 있으면 'check tick waiting for checks still running'(warn) — 그 점검이 끝나야 임대를 놓고(기다리는 동안 1초마다 갱신해 다른 워커가 넘겨받지 않는다), 끝나지 않으면 종료 감시(45초, ADR-0237)가 워커를 끝낸다. 틱 임대는 그대로 10초다. 경고·오류만 보려면:

  ```sh
  sudo docker compose -f /data/buddha/compose.yaml logs --since 15m worker | grep 'check tick' | grep -E '"level":(40|50)' | tail -n 20
  ```

- **1초를 넘기면.** 틱은 끝까지 돌고 두 틱이 함께 돌지 않는다. 제 초 안에 끝나지 못한 틱(오래 걸렸거나, 워커가 바빠 타이머가 늦게 울렸거나)이 넘침이고, 그동안 지나간 초는 늦게 돌지 않고 건너뛰며(`skippedTicks`), 다음 틱은 다음 정각 초다. 점검은 지난 호출이 아니라 DB의 시각과 상태로 판단하므로 건너뛴 초의 일은 다음 틱이 한다. `overruns`가 계속 늘면 요약의 `maxMs`(오래 걸림)·`maxLateMs`(늦게 울림)와 점검마다의 실패를 보고 오너에게 알린다 — 547개 규모의 측정은 한 틱 p95 21.5ms였다(ADR-0234 결정 9).
- **워커가 둘이면.** 점검이 등록되어 있으면 Redis 임대(`buddha:worker:check-tick:leader`, 10초)를 쥔 워커 하나만 일하고 다른 것은 `leader`가 거짓이다. 쥔 워커는 집합 읽기가 길어도 읽는 동안 1초마다 갱신해 쥔 채로 있는다. 쥔 워커가 멈추면 도는 점검이 끝날 때까지 쥐고 있다가 놓고, 죽으면 10초 안에 다른 워커가 넘겨받는다. 점검이 없으면 임대를 쓰지 않는다.

## 시장 마감과 주문 만료 (#120, ADR-0115)

거래 마감 시각에 워커가 시장을 마감한다(`market.close` — 승인 때 예약한 지연 잡, 그것을 잃으면 매 분 스캔). 거래 중과 거래 일시 중단인 시장이 예정대로, 늦추지 않고 마감한다. 마감하는 트랜잭션이 그 시장의 남은 대기 주문을 계정 유형과 상관없이(회원과 운영 마켓메이커) 모두 '만료'로 끝낸다. 운영자가 할 일은 없다 — 아래는 알아 둘 것과 실패했을 때 볼 곳이다.

- **만료가 하는 일.** 체결된 수량·금액은 그대로 두고 남은 수량만 끝내며, 남은 잠금(매수의 Coin, 매도의 계약, 운영 마켓메이커는 그 시장의 마켓메이커 자금)을 가용으로 한 번 푼다. 원장 이벤트·체결·시장가격은 생기지 않고 보유(`positions`의 수량)는 마감 때의 것으로 정해진다 — 마감한 시장에서는 정산(#126) 말고 어떤 계약도 움직이지 않는다. 만료는 취소 사유가 아니라 상태라 사유가 없다. 같은 트랜잭션의 마지막에 만료한 주문이 있는 회원마다 만료 알림 한 건('<시장> 거래 마감으로 대기 주문 N건 만료', 사람이 낀 체결이 없어 취소된 시장이면 '시장 취소로' — #134, ADR-0158)을 쓴다(운영 마켓메이커는 받지 않는다). 같은 호출에서 그 시장의 관심 등록자와 계약 보유자에게 '<시장> 거래 마감'(사람이 낀 체결이 없어 취소된 시장이면 '<시장> 시장 취소')도 한 건씩 쓴다(#54, ADR-0159 — 원장 장애로 묶인 시장도 마감한 그 순간, 아래 [알림함](#알림함-53-adr-0157)의 '시장 알림'). 커밋 뒤 시장 방에 상태 신호(`market:status`)와, 만료한 주문이 있으면 호가 신호(`market:book`)를 한 번 내고, 알린 회원(주문 주인·관심 등록자·보유자, 한 번씩)마다 알림 신호(`user:notification`)를 낸다. 워커의 잡 결과에는 만료한 수(`expiredOrders`)·묶여 남은 수(`heldOrders`) 옆에 만료 알림을 받은 회원 수(`notifiedMembers`)가 있다 — 계정 id는 없고, 관심 등록자·보유자는 세지 않는다(시장별 관심 등록 수는 누구에게도 보이지 않는다, ADR-0064).
- **거래 마감 시각과 워커 사이.** 거래 중인 시장은 거래 마감 시각이 지나면 워커가 오기 전이라도 새 주문이 '마감'으로 거절되고 체결도 없다([주문 접수](#주문-접수-119-adr-0112)). 일시 중단·개장 예정 시장은 그 상태의 사유('일시 중단'·'개장 전')가 먼저다. 그 사이 회원은 자기 대기 주문을 취소할 수 있다(본인 취소) — 마감이 오면 남은 것은 만료된다.
- **조기 마감.** 관리자의 거래 일시 중단(PAUSED) 뒤 다른 관리자가 승인한 조기 마감도 같은 마감이다: 원장 장애로 묶이지 않은 시장은 마감한 같은 순간에 남은 주문을 만료로 끝낸다(멈출 때 모두 취소했으므로 보통 없다). 원장 장애로 멈춘 시장의 조기 마감 승인은 복구를 겸해 먼저 '취소 완료(일시 중단)'로 끝낸다([주문 취소](#주문-취소-178-adr-0113)). 마감한 시장은 다시 거래 중으로 돌아가지 않는다.
- **원장 장애로 묶인 시장.** 복구 전에 거래 마감 시각이 오면 시장은 예정대로 마감하고(사람 계정이 낀 체결이 없으면 취소 — 아래 줄, 어느 쪽이든 일시 중단 기록은 '예정 마감') 대기 주문은 잠금과 함께 남는다. 그 주문을 만료로 끝내는 절차는 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)다. 잔고 행이 빠진 장애에서도 상태 마감은 진행하고 자산 잠금은 복구까지 보존한다. [주문 취소](#주문-취소-178-adr-0113)의 확인 (d)가 그 주문을 보인다.
- **거래가 전혀 없던 시장.** 사람 계정이 낀 체결이 한 건도 없는 시장은 마감 대신 같은 트랜잭션에서 취소(CANCELLED)로 간다 — 남은 주문의 만료는 같다([거래 없는 시장의 취소](#거래-없는-시장의-취소-20-adr-0117)).
- **마감이 매 분 실패할 때.** 잠금이 주문이 가리키는 것을 쥐고 있지 않으면 보류가 없는 시장의 마감 트랜잭션은 되돌아간다. 시장은 상태로 거래 중이어도 거래 마감 시각이 지나 주문·체결은 거절된다. [주문 접수](#주문-접수-119-adr-0112)의 확인 (a)와 [계약과 담보](#계약과-담보-118-adr-0110)를 읽고 오너에게 알린다. [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)의 수동 시장 검사는 거래 마감 시각이 지난 OPEN도 불일치 시 자동 중단할 수 있다. 이후 예정 마감은 주문과 잠금을 보존한 채 CLOSED 또는 CANCELLED로 전이한다. 일반 관리자의 과거 시각 중단 요청을 허용한 것은 아니며, 원인 해결과 최신 통과·다른 관리자의 복구 승인이 남는다. SQL로 주문·잠금·잔고를 덮어쓰지 않는다. Coin 보정으로 해결할 수 있는 차이만 전용 요청·승인으로 처리하며, 주문·잠금 손상은 보정 후보가 아니다.

## 거래 없는 시장의 취소 (#20, ADR-0117)

시장은 세 길로 취소(CANCELLED, 라벨 '취소')된다. 취소한 시장은 결과 유형이 비어 있고(무효가 아니다) 판정 등록·판정 이의·지급이 생기지 않으며, 다시 열거나 마감으로 돌아가지 않는다. 공개 상세는 남고(개장 예정에서 취소한 시장도), 홈에는 보이지 않으며, 검색은 '취소'로 거르고, 관련 시장에서 빠지고, 토론과 관심 등록은 그대로 받는다. 사유는 시장 사건(`cancelled`)에 남고, 공개 판정 기록에 취소 시각과 함께 보인다(#24, ADR-0121). 운영자 취소의 공개 사유와 내부 승인 사유는 구분하며 내부 승인 사유·관리자 신원은 공개하지 않는다.

- **거래 마감 시각.** 워커의 마감(`market.close`, 지연 잡과 매 분 스캔)이 거래 중·일시 중단 시장에서 사람 계정이 낀 체결을 하나도 찾지 못하면 마감 대신 취소로 보낸다. 판단은 마감과 같은 트랜잭션에서 시장 잠금 아래 체결 기록(`fills`에 복사한 두 계정 유형)으로 한다 — 참여자 수(`trader_count`)가 아니고, 비정상 표시(#132)와 상관없다. 운영 마켓메이커의 주문만 있던 시장, 걸리기만 하고 체결되지 않은 주문만 있던 시장, 봇의 쌍 준비만 있던 시장은 거래가 없던 시장이다. 쌍 발행은 체결 한 건이다. 사건의 행위자는 없고(시스템), 사유는 시스템 문장 '거래가 끝날 때까지 체결이 한 건도 없어 결과를 정하지 않고 시장을 취소했습니다.'이다.
- **조기 마감.** 일시 중단 시장의 조기 마감을 다른 관리자가 승인하는 트랜잭션도 같은 판단을 한다 — 사람이 낀 체결이 없으면 일시 중단 → 취소다(행위자는 승인한 관리자, 같은 시스템 문장, 검토 결과는 사건에 남는다). 일시 중단 기록은 그대로 '조기 마감'으로 끝난다 — 끝난 방식은 일시 중단이 어떻게 끝났는지이고, 시장이 어디로 갔는지는 사건이 말한다. 승인 창이 그렇게 된다고 미리 말한다.
- **남은 주문.** 취소하는 트랜잭션이 남은 대기 주문을 회원과 운영 마켓메이커의 것 모두 '만료'로 끝내고 잠금을 한 번 푼다(마감과 같은 처리, [시장 마감과 주문 만료](#시장-마감과-주문-만료-120-adr-0115)). 원장 장애로 묶인 시장은 취소되어도 주문을 잠근 채 두고 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)의 승인이 만료로 끝낸다 — [주문 취소](#주문-취소-178-adr-0113)의 확인 (d)가 그 주문을 보인다. 원장 장애로 멈춘 시장의 조기 마감 승인은 복구를 겸하므로 '취소 완료(일시 중단)'가 먼저다. 그 밖에 Coin은 움직이지 않는다 — 원장 이벤트·지급·보유·담보가 그대로이고, 취소한 시장의 마켓메이커 자금 회수는 #181이다.
- **개장 예정 시장의 취소(운영자).** 결과가 알려지는 등 개장 예정(SCHEDULED) 시장을 열지 않고 끝내려면 관리자 상세의 '시장 취소' 칸에서 '시장 취소 요청'을 누르고 취소 사유를 쓴다. 이 사유가 공개 판정 기록에 실릴 취소 사유다. 요청하지 않은 다른 관리자가 그 시장의 상세에서 사유와 함께 승인하면 그때 개장 예정 → 취소가 되고, 예약한 개장·마감 잡이 지워진다. 기다리는 요청은 검수 대기 화면의 '시장 취소 대기'에 오래된 것부터 보인다. 한 시장에 기다리는 요청은 하나이고, 요청한 관리자는 승인·반려하지 못하고 철회만 하며, 다른 관리자가 없으면 요청이 거절된다(`no_decider`). 기다리는 요청은 예정 개장을 붙잡지 않는다 — 그 전에 시장이 열리면 승인이 거절되고 반려나 철회로 끝낸다. 그때 끝내려면 일시 중단 뒤 조기 마감을 요청한다(체결이 없으면 위대로 취소된다). 요청한 뒤 초안으로 되돌렸다가 다시 승인한 시장은 옛 요청을 승인할 수 없다 — 반려나 철회로 끝내고 다시 요청한다. 거래 중·일시 중단·마감한 시장을 운영자가 바로 취소하는 길은 없다.
- **배포가 운영 데이터에 하는 일(#20 배포, 오너를 기다리는 머지).** 배포한 뒤부터 거래 마감 시각에 이르거나 다른 관리자가 조기 마감을 승인한 운영 시장 가운데 사람이 낀 체결이 없는 것은 모두 취소된다 — 배포 전에 요청해 기다리던 조기 마감도 승인되면 검토 결과와 상관없이 판정 없이 취소된다. 주문 접수(`order.accepting`)를 한 번도 연 적이 없는 동안(지금의 운영)에는 사람의 체결이 없으므로 마감하는 운영 시장이 모두 취소된다 — 연 뒤에는 그 시장의 체결 기록이 정한다([주문 접수](#주문-접수-119-adr-0112)). 배포 때 이미 거래 마감 시각이 지났는데 아직 거래 중·일시 중단인 시장(워커가 밀렸을 때)도 배포 뒤 첫 스캔이 취소한다. 배포 전에 이미 마감(CLOSED)한 시장은 쓸지 않는다 — 마감 → 취소 전이가 없고 그런 시장을 보는 잡도 없어 그대로 마감으로 남아 판정으로 간다. Coin은 움직이지 않는다 — 원장 이벤트·지급·보유·담보가 그대로다. 취소는 되돌릴 수 없다. 마이그레이션과 행을 고치는 쓰기는 없다.

**확인(읽기만).** [원장 계정](#원장-계정-116-adr-0109)과 같이 psql로 붙어 돌린다. 둘 다 줄이 없어야 한다. (a)는 사람이 낀 체결이 있는데 취소된 시장이고, (b)는 원장 장애로 묶이지 않았는데 대기 주문이 남은 취소 시장이다. 줄이 있으면 고치지 말고 그 시장과 줄을 오너에게 알린다. DB는 커밋 때 이것을 따로 검사하지 않는다 — 시장 잠금 아래의 판단과 시험이 지킨다([GUARDS.md](GUARDS.md)).

```sql
SELECT m.id AS market_id, count(f.id)::int AS human_fills
FROM markets m
JOIN fills f ON f.market_id = m.id
  AND (is_human_account_type(f.incoming_account_type)
       OR is_human_account_type(f.resting_account_type))
WHERE m.status = 'cancelled'
GROUP BY m.id
ORDER BY m.id;
```

```sql
SELECT o.market_id, o.id AS order_id, o.user_id, o.status
FROM orders o
JOIN markets m ON m.id = o.market_id
WHERE m.status = 'cancelled' AND o.status IN ('open', 'partially_filled')
  AND NOT (
    EXISTS (
      SELECT 1 FROM reconciliation_holds h
      WHERE h.market_id = o.market_id AND h.recovered_at IS NULL)
    OR EXISTS (
      SELECT 1 FROM market_pauses p
      WHERE p.market_id = o.market_id AND p.reason = 'ledger_failure'
        AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
        AND NOT EXISTS (
          SELECT 1 FROM reconciliation_recoveries r WHERE r.legacy_pause_id = p.id)))
ORDER BY o.market_id, o.arrival_seq;
```

## 시장 통계 (#121, ADR-0116)

시장의 시장가격(마지막 체결의 YES 기준 값, `markets.last_price`)과 그 갱신시각(`last_fill_at`), 누적 거래량(`volume_coin`), 체결 수(`trade_count`), 참여자 수(`trader_count`)는 체결이 있었던 주문 접수가 그 체결과 같은 트랜잭션에서 시장 잠금 아래 쓴다(`@buddha/db` market-stats.ts). #132의 분류·해제는 두 관리자의 승인이 완료되는 트랜잭션에서 참여자 수를 다시 세고 `stats_revision`을 갱신한다. 원체결·시장가격·갱신시각·누적 거래량·체결 수는 바꾸지 않는다. 개장·거래 일시 중단·마감과 주문 만료·취소·판정·정산·시드는 이 값을 쓰지 않는다. 운영자가 직접 고칠 값은 없다.

- **값의 뜻.** 시장가격은 마지막 체결(서버 시각, 같은 시각이면 체결 번호가 큰 것)의 YES 기준 값이다 — NO 37의 체결은 63, 쌍 발행은 체결 하나이고 100 − NO 가격이다. 첫 체결 전에는 둘 다 비어 있다('체결 없음', 개장의 50%는 가격이 아니다). 거래량은 체결마다 들어온 주문의 계약 가격 × 수량을 한 번 더한 것이라 공개 최근 체결의 금액을 모두 더한 값과 같다. 참여자는 현재 통계에서 제외되지 않은 체결의 양쪽 사람 계정(체결 당시 계정 유형 규칙, 운영 마켓메이커는 빠지고 관리자는 든다)을 중복 없이 센다. 전량 매도나 탈퇴로 줄지 않지만 마지막 정상 체결이 승인된 분류로 제외되면 줄어들 수 있다. 새 정상 체결이나 분류 해제로 정상 체결이 다시 생기면 참여자로 다시 센다. 판정 이의 자격(`hasMarketFill`)은 분류와 관계없이 원체결을 그대로 보므로 이 집계와 별개다.
- **가격 기록.** 차트와 최근 체결은 체결 행(`fills`)을 그대로 읽는다. 체결 행은 바뀌거나 지워지지 않는다. 가격·거래량·체결 수는 원체결에서, 참여자 수는 원체결과 최신 승인된 분류·해제 기록에서 다시 셀 수 있다. 옛 AMM의 `price_ticks`는 그대로 두고 아무것도 읽거나 쓰지 않는다.
- **확인.** 아래 SQL은 읽기만 하며, 행이 없으면 모든 시장의 가격·거래량·체결 수가 원체결과 같고 참여자 수가 최신 승인된 분류를 반영한 정상 체결과 같다. 이 SQL은 통합 시험의 `MARKET_STATS_CHECK_SQL`과 정확히 같다. 행이 나오면 직접 고치지 말고 오너에게 알린다. #93 대사는 통계를 재계산·정정하지 않으며, #132의 참여자 재계산은 분류·해제 승인에만 결합되어 있다.
- **배포 때.** 마이그레이션 0063은 체결이 하나라도 있거나 통계가 기본값이 아닌 시장이 있는 DB에서 아무것도 하지 않고 멈춘다(다시 세기는 UPDATE라 오너의 결정이다). 운영 DB는 0060이 비웠고 주문 접수가 닫혀 있어 지나간다. 로컬 개발 DB가 멈추면 [RESET.md](RESET.md)대로 비운다.

```sql
WITH totals AS (
  SELECT market_id, sum(amount_coin) AS volume, count(*)::int AS trades
  FROM fills GROUP BY market_id
), last AS (
  SELECT DISTINCT ON (market_id) market_id, yes_price_coin, created_at
  FROM fills ORDER BY market_id, created_at DESC, id DESC
), people AS (
  SELECT market_id, count(DISTINCT owner_id)::int AS traders
  FROM (SELECT market_id, incoming_owner_id AS owner_id FROM fills
        WHERE is_human_account_type(incoming_account_type) AND NOT coalesce((SELECT action='mark' FROM fill_classifications fc WHERE fc.fill_id=fills.id ORDER BY fc.revision DESC LIMIT 1),false)
        UNION ALL
        SELECT market_id, resting_owner_id FROM fills
        WHERE is_human_account_type(resting_account_type) AND NOT coalesce((SELECT action='mark' FROM fill_classifications fc WHERE fc.fill_id=fills.id ORDER BY fc.revision DESC LIMIT 1),false)) AS sides
  GROUP BY market_id
)
SELECT m.id AS market_id,
       m.last_price, l.yes_price_coin AS fills_last_price,
       m.last_fill_at, l.created_at AS fills_last_fill_at,
       m.volume_coin::text AS volume_coin, coalesce(t.volume, 0)::text AS fills_volume_coin,
       m.trade_count, coalesce(t.trades, 0) AS fills_trade_count,
       m.trader_count, coalesce(p.traders, 0) AS fills_trader_count
FROM markets m
LEFT JOIN totals t ON t.market_id = m.id
LEFT JOIN last l ON l.market_id = m.id
LEFT JOIN people p ON p.market_id = m.id
WHERE m.last_price IS DISTINCT FROM l.yes_price_coin
   OR m.last_fill_at IS DISTINCT FROM l.created_at
   OR m.volume_coin <> coalesce(t.volume, 0)
   OR m.trade_count <> coalesce(t.trades, 0)
   OR m.trader_count <> coalesce(p.traders, 0)
ORDER BY m.id;
```

## API 컨테이너의 메모리 확인 (#46, ADR-0073 9-46)

API는 이미지 업로드의 본문·변환·이미지 읽기를 받기 전에 자기 상주 메모리(RSS)를 본다(오너 결정 2026-10-22 답 3). 그 RSS와 이미 내준 몫에 제 몫(본문의 길이, 변환 하나의 144MiB, 이미지의 바이트)을 더해 한도를 넘으면 기다리고(업로드 10초, 변환은 대기열에 든 때부터 10초, 읽기 2초), 그래도 자리가 나지 않으면 429로 돌려보낸다. 업로드 본문과 변환은 이미지 읽기가 아직 가져갈 수 있는 몫(읽기의 예산 32MiB 가운데 빈 것)도 남겨 두고, 이미지 읽기는 그 대신 도는 변환의 몫을 세지 않는다 — 변환이 이미지 읽기를 붙잡지 않는다. 한도는 컨테이너의 메모리 한도(`deploy/compose.yaml`의 api `memory: 448m`)에서 32MiB를 뺀 416MiB다(`API_MEMORY_CEILING_MIB`로 바꾼다, docs/SETTINGS.md). 그래서 **대기 중의 API에 변환 하나(144MiB)와 읽기의 몫(32MiB)을 더해 416MiB 안이어야** 업로드가 변환된다(대기 중의 값이 240MiB 아래). 이 PR은 그 값을 운영과 같은 이미지·한도(linux arm64, 448MiB) 안에서 약 150MiB로 쟀다 — 운영의 실제 값은 오너가 확인한다(ADR-0073 결과 3).

1. 배포 뒤 요청이 없는 때에 호스트 셸에서 api 컨테이너의 메모리를 본다. `MEM USAGE`가 대기 중의 값이다(그 컨테이너가 쥔 메모리 — 페이지 캐시 가운데 비활성인 것은 빠진다).

   ```bash
   sudo docker stats --no-stream buddha-api-1   # compose 프로젝트 buddha의 api 서비스
   ```

2. API의 시작 로그에서 한도와 그때의 RSS를 본다(맥락이 `MemoryAdmission`인 `image work memory: ceiling set` 줄 — 줄의 메시지는 문장 뒤에 값들의 JSON이 붙은 것이다: `ceilingMiB`·`limitMiB`·`residentMiB`).

   ```bash
   sudo docker compose -f /data/buddha/compose.yaml logs api | grep 'image work'
   ```

3. 메모리가 모자라 기다리다 돌려보낸 요청이 있으면 `image work refused: no room under the memory ceiling in time` 줄이 남는다(값들은 그 문장 뒤의 JSON에 있다) — 첫 거절은 곧바로, 그 뒤로는 1분에 한 줄까지이고, 그 1분 안의 거절은 1분이 끝날 때 한 줄로 남는다(API가 멈출 때 남은 것도). 줄마다 `refused`는 앞 줄 뒤의 수, `kind`(`body` 업로드 본문·`conversion` 변환·`read` 이미지 읽기)·`residentMiB`·`heldMiB`·`neededMiB`·`ceilingMiB`는 그 가운데 마지막 거절의 것이다. 메모리를 기다리는 업로드가 받는 본문의 예산(64MiB)을 채운 동안 기다리지 않고 거절된 업로드(`Too many uploads are being received`의 429)는 이 줄에 세지 않는다. 요청이 몰리지 않았는데도 이 줄이 이어지면(대기 중의 값에 144와 32를 더한 것이 416에 가깝거나 넘는다) 한도(`API_MEMORY_CEILING_MIB`)나 컨테이너의 메모리를 다시 정한다.

## 관리자 메뉴 (#395, ADR-0216)

관리자 화면(`/admin/*`) 위의 메뉴는 추가 기획안 §9(N07)의 다섯 영역을 그 차례로 줄마다 보이고, 그 아래 선 밑에 보조 묶음 '기타 관리'를 작게 둔다(M15-D32). 줄마다 영역 이름, 그다음 그 영역의 화면이다. 영역 안의 차례는 예전 한 줄 메뉴의 차례 그대로다.

| 영역           | 화면(주소)                                                                                                                                                                                                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 주제·시리즈    | 주제(`/admin/themes` — #409 전의 이름은 테마), 카테고리(`/admin/categories`), 관심 키워드(`/admin/interest-keywords`), 출처(`/admin/sources` — #434, ADR-0233), 운영 캘린더(`/admin/calendar` — #435, ADR-0239), 시리즈(`/admin/series` — #447, ADR-0252)                                                                                                                              |
| 질문 검토      | 검수 대기(`/admin/markets/reviews`), 시장 제안(`/admin/proposals`)                                                                                                                                                                                                                                                                                                                     |
| 공개·시장 운영 | 시장(`/admin/markets`), 금고(`/admin/treasury`), 거래 패턴 검토(`/admin/trading-anomalies`), 체결 분류(`/admin/fill-classifications`)                                                                                                                                                                                                                                                  |
| 봇 운영        | 마켓메이커 지표(`/admin/market-makers`)                                                                                                                                                                                                                                                                                                                                                |
| 판정·정산      | 이의 접수(`/admin/disputes`), 운영 대기열(`/admin/operations`), 감사(`/admin/audit-failures`)                                                                                                                                                                                                                                                                                          |
| 기타 관리      | 공지(`/admin/notices`), 사용자(`/admin/users`), 신고·조치(`/admin/reports`), 운영자 계정(`/admin/admins`), 가입 허용 목록(`/admin/signup-allowlist`), 출시 설정(`/admin/settings`), 보존기간 처리(`/admin/retention`), SMS 발송(`/admin/sms`), 관리자 알림(`/admin/alerts`), 재지급 기록(`/admin/regrants`), 디자인 미리보기(`/admin/design`), 관측 지표(`/admin/observation-metrics`) |

- **주소와 권한은 그대로다.** 메뉴의 묶음만 바뀌었다. 모든 관리자 화면의 주소, 관리자만 여는 서버의 확인과 API의 관리자 가드, 2인 승인·1인 처리의 규칙이 예전과 같다. 메뉴에 없는 화면 — 시장 상세와 작업 이력, 질문 검토 화면(검수 대기와 시장 상세에서 — #403), 시드 시장 일괄 개장, 신고·조치 영역의 줄(처리 기록·반복 링크·계정 제한 요청)과 대상 화면, 공지 쓰기·상세, 시장 제안·주제 상세, 체결 상세 — 은 예전처럼 그 화면을 여는 목록에서 간다.
- **관리 화면.** 주제·시리즈에서 시리즈를 열어 회차 일정을 확인하고 규칙 변경안을 검토한다. 관심 키워드·출처는 #434에서 링크가 되었다(아래 [허용 출처와 관심 키워드](#허용-출처와-관심-키워드-434-adr-0233)). 다른 M15 화면(봇 운영 화면, 공개·시장 운영 화면 등)도 이 표의 영역에 들어간다 — 질문 검토 화면(#403, 아래 [질문 검토 화면](#질문-검토-화면-403-adr-0225))은 질문 검토 영역이고 메뉴의 링크 없이 검수 대기에서 간다.
- **유료 Coin.** 충전 상품·쿠폰·결제는 판매가 닫힌 동안 메뉴에 없고 주소로만 열린다(ADR-0049). 판매가 열리면 기타 관리의 가입 허용 목록 다음에 보인다.
- **디자인.** 메뉴도 모든 화면처럼 기본 디자인 클린으로 그려진다(#396, ADR-0217 — 아래 '디자인'). 기타 관리의 '디자인 미리보기'는 #395 뒤에 더한 화면이다(관측 지표 앞).

## 디자인 (#396, ADR-0217)

웹의 색·카드 모양·글꼴은 디자인 층의 디자인 셋이다(`apps/web/src/theme/designs.ts`). 정보 순서·글·동작은 디자인과 상관없다.

- **회원 화면의 기본은 클린이다(M15-Q10).** 모든 회원·방문자·관리자 화면이 클린으로 그려진다. 출시 설정이 아니다 — 바꾸려면 코드의 `DEFAULT_DESIGN`을 바꾸는 PR이다.
- **디자인 셋.** 기존 디자인(M15 전의 색·모양·글꼴, ADR-0041 — 다만 아래 '브랜드 옆의 색'의 두 자리와 로그인·가입 화면의 소셜 로그인 단추(구글은 카드의 바탕, 카카오·네이버는 제 색의 테두리 — ADR-0217 I-18)는 모든 디자인에서 바뀌었다), 클린, 돌맹. 클린과 돌맹은 디자인 예시(`docs/plan/07-beta-operations/buddha-ui.html`)의 변수를 옮기고, 대비 기준을 넘지 못하는 색은 통과하는 가장 가까운 명도로 옮긴 것이다(M15-D35, 옮긴 값은 ADR-0217 결정 7). 셋 모두 라이트·다크가 있다.
- **라이트·다크.** MY 설정의 '화면 모드'와 넓은 화면(md 이상)의 머리 버튼이 예전처럼 바꾼다. 디자인과 따로다.
- **관리자 미리보기.** 관리자 메뉴 기타 관리의 '디자인 미리보기'(`/admin/design`)에서 디자인을 고르면 그 탭의 모든 화면이 그 디자인으로 그려진다. 고른 것은 그 탭에 고른 관리자 계정과 함께 남고(탭을 닫거나 그 탭에서 로그아웃·탈퇴하면 지워진다), 다른 탭·회원에게는 보이지 않는다. 같은 탭이라도 다른 계정(다른 관리자도)으로 들어오면 그려지지 않는다. 미리보기 중에는 화면 왼쪽 아래(휴대폰 폭에서는 하단 탭과 매수 막대 위)에 '디자인 미리보기: <이름>'이 보인다. 클린이나 '기본 디자인으로'를 고르면 끝난다.
- **대비.** 세 디자인 × 두 모드의 대비 쌍을 웹의 단위 시험(`apps/web/src/theme/contrast.test.ts`)이 잰다 — 본문 글자는 페이지·층과, 그것이 놓이는 옅은 바탕(잔액 칩의 브랜드, 알림의 네 상태) 위에서. 기존 디자인의 라이트 YES 초점 링 다섯 쌍만 예전부터 3:1에 못 미치고, 시험이 그것을 알려진 미달로 고정한다.
- **브랜드 옆의 색.** 브랜드 색은 디자인마다 다르다(기존 디자인 초록, 클린 파랑, 돌맹 주황). 그래서 출시 설정의 시험값 배지는 분홍, 카테고리 경제의 타일은 초록이다 — 어느 디자인에서도 승인됨(브랜드)과 시험값이, 경제와 테크·정치가 같은 색으로 읽히지 않는다. 이 둘은 기존 디자인에서도 그렇다. 돌맹에서는 브랜드가 주황이라 브랜드와 주황·빨강을 나란히 쓰는 상태 배지(주문·시장·결제·제안 상태, 운영자 권한 기록, 출시 설정의 승인됨과 미정)가 같은 색 계열로 보인다 — 배지의 라벨이 뜻을 나르고, 돌맹을 기본으로 고를 때 그 색을 함께 정한다(ADR-0217 I-15).
- **글꼴.** 클린·돌맹은 Apple 기기에서 시스템 글꼴(라틴 글자와 숫자는 SF, 한글은 Apple SD Gothic Neo)로, 그 밖에서는 번들된 Pretendard로 그린다. 바깥 글꼴을 불러오지 않고, 숫자는 어느 브라우저에서도 고정폭이다(ADR-0217 I-7).
- **오름·내림의 색.** 시장 상세의 24시간 변화 배지, 손익의 금액, 원장의 입금·출금은 YES·NO의 색을 쓴다 — 클린에서 오름·이익·입금은 파랑, 내림·손실·출금은 빨강이다(한국 증시의 관례와 거꾸로다). 뜻은 화살표(▲/▼)와 부호(+/−)가 담는다(ADR-0217 I-17).

## 관리자 권한과 이해관계 (#143, ADR-0120)

관리자는 담당 시장 구분 없이 모든 시장에서 주문할 수 없다. 시장별 판정 담당자를 배정하지 않으며, 판정·정정·이의 처리의 자격은 실제 체결 이력과 영구 신고로 판단한다. 새로운 출시 설정이나 운영 호스트 명령은 없다.

**이해관계의 범위.** ADR-0107 결정 4의 네 범주다.

1. 그 시장에 체결 이력이 있음. 전량 매도·정산으로 현재 보유가 0이어도 자동으로 배제한다.
2. 본인이나 가족이 사건의 당사자이거나 결과로 직접 이익·손해를 봄.
3. 판정 출처 기관에 속하거나 그 발표에 관여함.
4. 그 밖에 공정성을 의심받을 관계.

**신고.** 관리자 시장 상세의 이해관계 영역에서 본인이 사유 1~500자를 적는다. 다른 사람을 대신 지정하지 않는다. 승인 없이 바로 효력이 있고 사유 수정·철회는 없다. 체결로 이미 자동 배제된 사람도 추가 사유를 신고할 수 있다. 최초 신고는 본인이 그 시장에 등록해 기다리는 판정·정정을 같은 트랜잭션에서 철회한다. 정정에 연결된 인용 이의는 검토 중으로 돌아간다. 신고나 철회 중 하나라도 실패하면 모두 되돌린다. 중복 전송은 최초 사유를 유지한다. 신고 사유·신원·이력은 관리자 전용이고 공개 판정 기록에 싣지 않는다.

**판정·정정·이의.** 등록·승인과 이의 기각·인용마다 '이 시장에 신고할 이해관계가 없다'를 확인한다. 확인란을 체크해도 실제 체결/신고 이력이 있으면 거절한다. 판정·정정 등록에는 이해관계가 없는 다른 관리자가 있어야 하고, 승인 때 등록자와 승인자를 모두 다시 확인한다. 기존의 자기 승인 금지와 판정 등록자·이의 제출자의 이의 처리 금지도 유지한다. 반려·철회는 대기를 정리할 수 있도록 남긴다. 적격 관리자가 없으면 새 관리자를 부여하고 판정 지연 절차를 따른다. 신고가 이미 승인된 결과나 지급을 자동으로 바꾸지는 않는다. 잠정 결과 중 드러난 이해관계는 지급 전 정정, 확정 뒤에는 판정 오류 사건(#144, 아래 [판정 오류 사건과 보상](#판정-오류-사건과-보상-144-adr-0165-adr-0166))의 처리 대상이다 — 사건의 등록·오류 확인·기각과 보상의 요청·승인에도 같은 확인과 배제가 걸리고(보상 반려는 정리 목적이라 걸리지 않는다), 자진 신고는 신고자 자신의 기다리는 사건과 보상 요청도 함께 철회한다.

**부여.** `/admin/admins`에서 대상의 체결 시장 수·대기 주문 수·취소 보류 수를 읽고 사유를 적는다. 이 숫자는 조회 당시의 값이고 서버는 부여 트랜잭션에서 다시 계산한다. 체결 이력이 있어도 부여할 수 있다. 보류되지 않은 대기 주문은 '관리자 권한'으로 취소하고 잠금을 돌려주며, 원장 장애 시장의 주문과 잠금은 #93 복구까지 그대로 둔다. 계약 보유는 남고 정산 지급도 유지한다. 실제 취소·보류 수는 응답과 변경 기록에 남는다. 경합으로 409 `TRANSACTION_BUSY`를 받으면 잠시 뒤 부여를 다시 시도한다. 실패한 시도의 권한·취소·감사 기록이 일부만 남지 않는다. 계정 제한 승인에서 같은 오류가 나도 승인 전체를 다시 시도한다.

**회수.** 기존 최소 관리자 2명과 모든 세션 삭제 규칙은 그대로다. 다시 로그인한 회원은 마지막 권한 회수 시각보다 엄격히 뒤에 생성된 시장에서만 새 주문을 낼 수 있다. 회수 전 초안이 나중에 열려도 기존 시장이고 같은 밀리초의 생성도 허용하지 않는다. 이름 변경·개장·재개는 생성 경계를 바꾸지 않는다. 기존 보유·본인 취소·정산 지급은 유지한다. 공개 호가·견적은 개인의 회수 이력을 보지 않으므로 견적이 보여도 주문이 `admin_role_revoked` 사유로 거절될 수 있다.

**배포와 기록.** 0066은 신고 표·회수 조회 인덱스·주문 사유와 방어를 더하며 기존 행을 비우거나 채우지 않는다. 이미 저장된 체결과 회수 이력은 배포 뒤 새 판단부터 적용한다. 기존 관리자의 주문을 배포 때 일괄 취소하지 않고 이후 권한 부여에서 취소한다. 이해관계 있는 기존 대기 판정도 일괄 철회하지 않지만 이후 승인은 거절하며, 본인 신고가 대기 요청을 함께 철회한다. 관리자 변경 기록의 옛 행에는 새 취소/보류 수가 없을 수 있다. 신고는 보존기간 작업이나 역할 회수·탈퇴로 지우지 않는 영구 기록이며, 별도 승인 없이 초기화를 신고 철회 수단으로 쓰지 않는다.

## 판정 이의 처리 (#175, ADR-0104)

회원은 시장의 잠정 결과에 앱 안에서 판정 이의를 낸다 — 받은 조치에 대한 제재 이의(아래, 이메일)와 다른 것이다. 그 시장에 체결 이력이 있는 회원만, 이의 기한(판정을 승인할 때 출시 설정 `market.dispute_window`로 고정한 시각 — 판정을 정정하면 새 기한, 아래 '판정 정정') 전에, 판정 버전마다 한 번, 근거 링크(1\~5개)와 사유로 낸다(ADR-0093 결정 1 #173 6항). 처리는 화면에서 한다: 관리자 메뉴 '이의 접수'(검토 대기·처리됨)에서 찾고, 그 시장의 관리자 상세 판정 칸의 '판정 이의'에서 사유와 함께 기각하거나 수용한다. 주문 접수(`order.accepting`)가 열리기 전에는 배포 환경에 체결이 없어 낼 수 있는 회원이 없다(#119가 닫힌 채 등록했고 오너가 #126·#93 뒤에 연다, 위 '주문 접수').

- **누가.** 그 판정 버전을 등록한 관리자가 아닌 관리자 한 명이다(#173 2항 — 승인한 관리자도 된다). 그 이의를 낸 계정도 처리하지 않는다 — 관리자는 이의를 내지 못하지만, 이의를 낸 뒤 관리자 역할을 받은 회원이면 자기 이의를 처리하지 못한다. 2인 통제의 요청이 아니다. 기각은 되돌리지 않고, 수용은 그 이의와 함께 등록한 정정이 반려되거나 철회될 때만 검토 중으로 돌아간다(오너 답 2026-11-02). 체결 이력이나 영구 자진신고가 있는 관리자는 제외하며, 가능한 관리자도 매번 이해관계가 없음을 명시 확인한다(#143·ADR-0120).
- **기한.** 검토 기한은 없다(#173 7항). 처리하지 않았거나 수용한 이의가 있으면 이의 기한이 지나도 결과가 확정되지 않고, 공개 화면에 그 시장은 기한 전에는 '이의 검토 중', 기한 뒤에는 '판정 지연'으로 보인다(오너 답 2026-11-03). 기한 뒤 늦어지면 판정 지연 기록으로 사유와 다음 검토 시각을 알린다(아래 '판정 지연 기록'). 기한 뒤 처리하지 않은 이의를 모두 기각하면(수용한 이의가 없으면) 워커가 몇 초 안에 결과를 확정한다.
- **수용은 정정이다.** 결과나 근거를 바꿀 것이 없으면 기각한다(#173 7항). 수용하면 시장은 판정 정정(아래 '판정 정정' — 다시 등록하고 다른 관리자가 승인한다)을 기다리며 잠정 결과에 머문다. 수용한 이의 줄의 '정정 등록'이 정정 양식을 연다. 수용해 두고 정정을 등록하지 않으면 시장은 확정되지 않은 채 남으니, 수용한 관리자나 다른 관리자가 곧 정정을 등록한다.
- **결정할 관리자가 없을 때.** 그 판정을 등록한 관리자 말고 처리할 관리자가 없으면 시장은 '판정 지연'으로 머문다 — 판정 지연 기록으로 그 사유를 공개하고(아래), 오너가 `/admin/admins`에서 관리자를 더 부여한다(ADR-0093 결정 4). 회원의 제출은 관리자의 수와 상관없이 받는다.
- **회원에게 알리기.** 기각하거나 수용하면 그 이의를 낸 회원에게만 MY › 알림에 '<시장> 판정 이의 기각 · 사유: <처리 사유>'(수용이면 '수용')가 온다(#188, ADR-0160 — #52의 오너 답 52-14, #188의 188-3). 관심 등록자·보유자나 다른 제출자에게는 가지 않고, 이의의 제출·철회와 정정의 반려·철회로 수용한 이의가 검토 중으로 돌아가는 것은 알리지 않는다(188-6) — 다시 처리하면 새 알림이 간다. 낸 회원은 MY '판정 이의'에서도 상태와 처리 사유를 본다 — **처리 사유는 그 회원의 알림 제목에 그대로 보이고** #24의 공개 판정 기록에도 처리한 관리자 없이 보이므로 처음부터 공개 문장으로 적는다(ADR-0121). 처리한 관리자는 회원에게 보이지 않는다(#173 13항).
- **이의 기한을 몰랐다는 문의.** 회원이 고객센터 이메일이나 전화로 이의 기한을 몰랐다고 알려 오면, 출시 값의 첫 재검토(133-25)나 공개 출시(#338)를 기다리지 않고 보류한 #97의 이메일·푸시 알림을 오너에게 다시 여쭌다 — 지금 이의 기한은 서비스 안(알림함·시장 상세·공개 판정 기록)에서만 알리고, 한 건이면 되며, 그때 물었으면 아래 [출시 운영](#출시-운영-133-adr-0171)의 '출시 값의 재검토'와 '공개 출시 때 목록 비우기'에서는 #97을 다시 여쭈지 않고 그때의 답을 따른다(오너 답 97-1, ADR-0191 결정 2 — '한 건이면'은 ADR-0191 I-8, '다시 여쭈지 않고'는 ADR-0191 I-6).
- **탈퇴한 회원.** 탈퇴한 회원이 낸 검토 중인 이의는 그대로 처리한다(관리자 화면에 '탈퇴한 사용자', ADR-0069 결정 4 #140). 기각·철회되거나 정정으로 종결된 것과 판정 버전이 바뀐 뒤의 수용된 것은 '신고·제재 기록' 보존기간이 지나면 근거 링크와 사유가 비워진다 — 행과 상태, 낸 계정(탈퇴한 계정)은 남는다. 지금 판정 버전의 수용된 이의(정정을 기다린다)는 비우지 않는다([SETTINGS.md](SETTINGS.md)).

## 판정 정정 (#176, ADR-0105)

잠정 결과로 공개한 판정이 틀렸으면 결과가 확정되기 전에 정정한다(ADR-0093 결정 1 #173 8항). 정정은 판정 등록과 같은 2인 통제다 — 한 관리자가 등록하고 등록하지 않은 다른 관리자가 승인한다(#173 2항). 결과가 확정된 뒤(결과 확정·지급 중·지급 완료)에는 정정하지 못하고, 그 뒤의 오류는 판정 오류 사건(#144, 아래 [판정 오류 사건과 보상](#판정-오류-사건과-보상-144-adr-0165-adr-0166))으로 다룬다. 주문 접수(`order.accepting`)가 열리기 전에는 배포 환경에 체결이 없어 판정 이의에서 시작하는 정정은 없지만, 운영자가 찾은 오류의 정정은 된다.

- **언제.** 잠정 결과인 동안, 기다리는 판정(첫 판정이든 정정이든)이 없을 때만. 판정 이의를 수용했으면 그 이의가 정정으로 이어지고(#173 7항), 이의가 없어도 운영자가 오류나 이해관계를 찾으면 정정한다(#173 15항). 이의 기한이 지나면 워커가 곧 결과를 확정하므로 잡아 둔 것이 없는 시장의 정정은 기한 전에 등록한다 — 등록한 정정은 기다리는 동안 기한이 지나도 확정을 잡아 둔다.
- **등록.** 관리자 상세 판정 칸의 '판정 정정'(수용한 판정 이의 줄의 '정정 등록'도 같다)이 지금 판정으로 채운 등록 양식을 연다. 고칠 결과나 근거(판정 출처·대체 출처의 사유·무효 사유·증거 링크·수집 시각·확인한 내용)를 바꾸고 정정 사유(1\~500자)를 적는다 — 정정 사유는 판정 버전 이력에 남고 승인되면 #24의 공개 판정 기록에 보이므로 처음부터 공개 문장으로 적는다(ADR-0121). 아무것도 바꾸지 않은 정정은 받지 않는다. 바꿀 것이 없으면 정정하지 않고 그 이의를 기각한다(#173 7항). 판정 불가로 조기 마감한 시장(#114)은 정정도 무효로만 한다. 등록만으로는 판정과 결과가 바뀌지 않지만 그 정정이 결정되기 전에는 이의 기한이 지나도 결과가 확정되지 않고, 그 판정 버전에서 수용한 이의가 모두 그 정정과 함께 등록된다.
- **누가.** 어느 관리자나 등록한다 — 그 판정을 등록하거나 승인한 관리자와 이의를 수용한 관리자도. 승인·반려는 그 정정을 등록하지 않은 관리자 한 명이 한다. 기다리는 정정은 메뉴 '검수 대기'의 '판정 승인 대기'에 '판정 정정 v1 → v2'로 보인다. 결정할 다른 관리자가 없으면 등록부터 거절한다 — 오너가 `/admin/admins`에서 관리자를 더 부여한다(ADR-0093 결정 4). 체결 이력이나 영구 자진신고가 있는 관리자는 제외하며, 가능한 관리자도 매번 이해관계가 없음을 명시 확인한다(#143·ADR-0120).
- **승인하면.** 판정 버전이 하나 올라가고 새 결과가 잠정 결과로 바로 공개된다. 새 이의 기한은 첫 이의 기한과 같은 길이로 승인한 때부터 흐른다(#173 5항 — 출시 설정 `market.dispute_window`를 다시 읽지 않으니 설정을 바꾸었어도 그 시장의 첫 길이다). 바뀐 판정 버전의 검토 중인 이의는 '정정으로 종결'로 닫히고, 낸 회원은 새 기한 안에 새 판정에 다시 낸다(#173 8항). 수용한 이의는 수용으로 남는다. 예정 판정 시각 전이면 승인 창이 NO 조건과 그 사건 기한을 보이고 확인하게 한다. 공개 화면은 바뀐 결과와 새 이의 기한을 따르고, 공개 판정 기록은 승인된 새 근거·정정 사유와 이전 판정 버전을 함께 보인다(#24, ADR-0121). 반려·철회·승인 전의 등록과 내부 승인 사유는 공개하지 않는다. 승인하면 그 시장의 관심 등록자와 계약 보유자에게 '<시장> 판정 정정 · 잠정 결과: <새 결과> · 새 이의 기한 <시각>'이, 정정으로 종결된 이의를 낸 회원에게 '<시장> 판정 이의 정정으로 종결 · 새 이의 기한 <시각>'이 MY › 알림에 온다 — 결과가 같고 근거만 바꾼 정정도 알리고, 이전 결과는 싣지 않는다(#188, ADR-0160 — #52의 오너 답 52-14, #188의 188-1). 등록은 알리지 않는다.
- **반려·철회하면.** 지금 판정 버전과 그 이의 기한·이의 처리 결과가 그대로 이어진다(결정 3 '#176 정정 대기'). 정정과 함께 등록된 수용한 이의는 검토 중으로 돌아가고(오너 답 2026-11-02 — 등록한 관리자의 철회도 같다, ADR-0105), 그 판정을 등록하지 않은 관리자가 그 이의를 다시 기각하거나 새 정정과 함께 다시 수용한다. 반려·철회와 그 되돌림은 회원에게 알리지 않는다(#188의 오너 답 188-6). 이의 기한이 이미 지났고 시장을 잡아 둔 것이 남지 않으면 워커가 몇 초 안에 원래 판정대로 확정한다.
- **기다리는 동안.** 기다리는 정정이 있으면 이의 기한이 지나도 확정하지 않는다. 공개 화면은 기한 뒤에 '판정 지연'으로 판정을 다시 검토하고 있다고만 말하고, 관리자 상세의 '판정 지연' 줄은 기다리는 정정을 말한다. 검토 기한은 없으니 오래 두지 말고 승인하거나 반려한다. 늦어지면 판정 지연 기록으로 사유와 다음 검토 시각을 알린다 — 그 사유에 '정정'을 쓰지 않는다(아래 '판정 지연 기록').
- **기록.** 바뀐 판정 버전은 지우거나 고칠 수 없고 판정 칸의 '판정 버전 이력'에 남는다(결과·출처·증거·수집 시각·공개 시각·이의 기한·등록하고 승인한 관리자·정정 사유). 등록·승인·반려·철회는 관리자 작업 기록에, 승인은 이벤트 로그의 '판정 정정'(이전 → 새 판정 버전과 결과, 새 이의 기한, 정정으로 종결한 이의의 수)으로도 남는다. 지급은 확정한 마지막 판정 버전으로 한 번이다(#126, ADR-0118). NULL인 옛 판정은 별도의 legacy 키로 한 번 지급한다.

## 판정 지연 기록 (#142, ADR-0106)

판정이 늦어지는 시장에 지연 사유와 다음 검토 시각을 남긴다(ADR-0093 결정 1 #173 11항, 결정 3 '#142 지연 사유'). 관리자 상세 판정 칸의 '판정 지연 기록'에서 '지연 기록 등록'으로 한다. 기록은 시장의 상태·결과·예정 판정 시각을 바꾸지 않는다 — 결과는 여전히 판정 등록과 다른 관리자의 승인으로만 생긴다(#152).

- **언제.** 시장이 '판정 지연'으로 보이는 동안만 기록한다: 예정 판정 시각이 지난 거래 마감 시장, 그리고 이의 기한이 지나도 처리하지 않았거나 수용한 판정 이의나 승인을 기다리는 판정 정정이 결과 확정을 잡아 둔 잠정 결과 시장이다(#173 7·11항 — 이의 검토에는 기한이 없으니 늦어지면 이 기록으로 알린다). 예정 판정 시각 전의 거래 마감 시장, 예정 판정 시각이 없는 시장(#22 전에 연 시장), 이의 기한 전이거나 잡아 둔 것이 없는 잠정 결과 시장은 받지 않는다 — 단추가 꺼지고 까닭이 보인다. 기록이 없어도 그 시각이 지나면 공개 화면에 '판정 지연'으로 보이니 곧 사유를 남긴다. 판정할 관리자가 모자라 기다리는 시장도 이 기록으로 사유를 공개하고, 오너가 `/admin/admins`에서 관리자를 더 부여한다(ADR-0093 결정 4).
- **누가.** 관리자 한 명이 승인 없이 바로 한다(#173 2항 — 거래 일시 중단과 같다). 그 시장의 판정을 등록한 관리자도 되고, 승인을 기다리는 판정이 있어도 된다.
- **지연 사유.** 공개 상세에 그대로 보이고 **관심 등록자·보유자의 알림 제목에도 그대로 실리는** 한 문장이다(1\~500자, 분류 없음 — 분류는 필요하면 M13이 더한다, 아래 '기록'). 관리자의 이름을 적지 않는다 — 기록한 관리자와 기록 시각은 관리자 화면에만 남는다(#173 13항). 결과를 예상하거나 'NO'라고 적지 않는다 — 발표가 늦은 것만으로는 NO가 아니다(#172 8항). 승인을 기다리는 판정 정정이 있어도 '정정'이라고 쓰지 않는다 — 기다리는 정정은 공개하지 않는다(ADR-0105). 예: '1차 출처의 발표가 늦어지고 있습니다. 발표를 확인하는 대로 판정을 등록합니다.'
- **다음 검토 시각.** 한국 시간으로 적고 UTC로 저장한다. 공개 상세에는 보는 사람의 시간대와 판정 기준 시간대로 보인다. 지금보다 뒤이고 기록한 때부터 7일(7×24시간) 안이어야 한다 — 거래 마감과 잠정 결과 모두이고 출시 설정이 아닌 고정값이다(오너 답 2026-11-03, [SETTINGS.md](SETTINGS.md)). 서버가 DB 시계로 다시 보므로 창을 연 채 그 시각이 지나면 거절된다. 예정 판정 시각은 고치지 않는다 — 늦어지면 이 시각으로 알린다(#172 14항).
- **그 시각이 지나면.** 저절로 일어나는 것은 없다 — 결과도 판정도 무효도 생기지 않는다(#173 11항). 새 기록이 없으면 공개 상세는 사유를 그대로 두고 그 시각을 '갱신 대기'로 보이며, 판정 칸은 늦은 갱신 경고를 보인다(오너 답 2026-11-03). 다시 검토하고 새로 기록한다.
- **다시 기록하기.** 사유나 시각을 바꾸려면 새로 기록한다 — 고치거나 철회하는 길은 없다(오너 답 2026-11-03). 창은 지금의 사유로 채워 열린다. 새 기록이 지금의 기록이 되어 공개되고, 이전 기록은 '지연 기록 이력'에 기록 당시의 상태('거래 마감'이나 '잠정 결과 v1')와 함께 남는다. 잘못 적은 사유도 새 기록으로 바로잡는다 — 이전 것은 지울 수 없고 #24의 공개 기록에도 보이므로 처음부터 공개 문장으로 적는다(ADR-0121). 사유와 다음 검토 시각을 그대로 두고 다시 기록하면 기록은 남지만 알림은 다시 가지 않는다(아래 '기록').
- **기록이 끝나는 때.** 판정이 승인되거나(잠정 결과), 정정이 승인되거나(새 판정 버전), 결과가 확정되면 그 전의 기록은 이력이 되고 공개 상세에서 빠진다. 다시 판정 지연이 되면 새로 기록한다 — 그때 판정 칸은 지금의 판정 버전에 지연 기록이 없다고 말하고, 공개 상세는 사유 없이 '판정 지연'이다. 정정이 반려되거나 철회되면 그 판정 버전의 기록이 그대로 지금의 기록이다.
- **장기 지연.** 장기 지연 기한(예정 판정 시각에서 규칙의 장기 지연 기한 날 수 뒤)이 지난 거래 마감 시장은 판정 칸 맨 위에 그 기한과 규칙의 '취소·연기·자료 미발표 처리'(#400 전의 '지연·취소·무효 처리')를 보이며 경고한다(오너 답 2026-11-03). 그 처리 — 대체 출처나 무효로 판정하는 것 — 는 판정 등록으로 적용하고 다른 관리자가 승인한다(#152). 자동으로 처리되는 것은 없다. 그런 시장은 운영 대기열의 판정 대기·지연에 '장기 지연 기한 도달'로 보인다(#145, ADR-0163 — 거래 마감 줄만, 오너 답 145-17).
- **기록.** 기록마다 관리자 작업 기록(`market_delay_record`)과 이벤트 로그의 '판정 지연 기록'(지연 사유, 다음 검토 시각, 기록 당시)이 남는다. 그 판정 단계(거래 마감, 또는 잠정 결과의 그 판정 버전)의 첫 기록이거나 지금의 기록과 사유나 다음 검토 시각이 다른 기록이면 그 시장의 관심 등록자와 계약 보유자에게 '<시장> 판정 지연 · 다음 검토 <시각> · 사유: <지연 사유>'가 MY › 알림에 온다(#188, ADR-0160 — #52의 오너 답 52-11, #188의 188-5). 판정이 승인·정정된 뒤의 첫 기록은 앞 단계와 같은 사유·시각이어도 알린다. 그 시각이 지나는 것만으로는 아무 알림도 없다.

## 공개 판정 기록 (#24, ADR-0121)

이전 중단 양식에서 관리자만 본다고 안내한 설명은 계속 비공개다. 새 중단 설명은 공개 안내를 읽고 확인란을 선택한 뒤 제출하며, 배포 전에 열어 둔 양식은 새로고침한다. 공개 근거가 없는 옛 메모를 일괄 공개하거나 다시 공개하는 절차는 없다. 중단 사유 라벨·시각·검토 결과는 공개 기록에서 계속 확인할 수 있다.

시장 상세의 공개 판정 기록은 로그인 여부와 관계없이 같은 사실을 보인다. 머리의 원칙은 ‘판정은 규칙의 출처와 증거로 하며 시장가격이나 다수 의견으로 정하지 않습니다.’다. 머리의 원칙 줄 옆 '판정과 이의 자세히 보기'가 서비스 안내의 판정과 이의(`/guide#judgement`)를 연다(#136, ADR-0177). 최신 승인 판정은 펼쳐 있고 이전 판정은 접어 읽는다. 기록 머리의 현재 상태는 상세 머리와 같아 ‘판정 지연’·‘이의 검토 중’도 구분한다. 옛 즉시 판정 시장처럼 판정 버전이 없으면 남아 있는 결과·시각만 보이고 근거를 만들어 넣지 않는다. VOID는 무효, CANCELLED는 취소이며 취소에는 판정·지급을 만들어 표시하지 않는다.

- **공개되는 입력.** 승인된 판정의 출처·대체 출처 사유·증거 링크·확인한 내용·수집 시각·무효/정정 사유, 중단 설명·결과 공개 시각·검토 결과, 현재와 이전 판정 지연 사유·다음 검토 시각, 이의 기각/수용 사유, 취소 사유, 오류 확인된 판정 오류 사건의 오류 내용·근거 링크·수집 시각과 보상의 상태·대상 계정 수·총액(#144, 아래 '판정 오류 사건과 보상')이다. 보상의 회원에게 보일 사유는 공개 기록이 아니라 받은 회원의 지갑에만 보인다. 해당 관리자 양식의 공개 안내를 읽고 개인정보나 내부 조사 메모를 적지 않는다. 중단 설명은 중단 이력에 남아 재개 뒤에도 공개된다. 지연 기록도 새 기록이 이전 것을 지우지 않는다.
- **공개하지 않는 기록.** 판정자·검토자·처리자 신원, 이의 제출자·제출 본문/링크, 승인 전·반려·철회된 판정/정정, 검토를 기다리거나 기각·철회된 판정 오류 사건, 재개·조기 마감·판정·정정의 내부 요청/승인/반려 사유와 판정 오류 사건의 검토 사유, 보상의 요청·결정 사유와 대상 계정·계정마다의 금액이다. 담당자 표기는 ‘운영자’다. 판정의 공개 ‘확인한 내용’과 요청/승인의 내부 결정 사유를 혼동하지 않는다.
- **이의 상태와 처리 이력.** 건수와 상태는 모든 판정 버전의 현재 행을 센다. 수용했던 이의를 정정 반려/철회로 다시 검토 중으로 돌려도 그때 공개한 수용 사유는 처리 이력에 남는다. 같은 과거 결정이 현재 행과 감사 이력에 모두 있으면 한 번만 보인다. 제출자가 탈퇴해 본문/링크가 보존기간 뒤 비워져도 건수·상태·처리 사유는 남는 기존 정책을 따른다.
- **결과와 지급.** 결과 확정 시각과 지급 완료 시각은 구분한다. SETTLING에서 정산 단계 실패, 완료한 Coin 단계의 최종 대사 오류(`last_error`), 원장 보류가 있으면 첫 실패부터 ‘지급 지연’으로 보인다. 오류 원문·SQL·스택·지급액은 공개하지 않는다. 결과 확정·지급 중에는 보이는 탭에서 5초마다 다시 읽어 상태 전이 없이 생긴 실패도 표시하고, 지급 완료가 되면 이 재조회를 멈추고 지연 표시를 내린다. 이 화면은 정산을 시작·중단·재시도하거나 Coin을 고치는 기능이 아니다.
- **시각과 이의 접수.** 회원 설정 시간대, 설정이 없거나 비로그인이면 브라우저 시간대를 쓰며, 판정 기준 시간대가 다르면 둘 다 보인다. 서버 HTML의 초기 시각은 기존 `DateTimeText` 규칙을 따른다. 잠정 결과의 이의 기한과 접수 링크도 방문자에게 보이고, 접수 자격은 기존 제출 화면이 검사한다.
- **새 상태의 기록을 기다릴 때.** 상태 변경을 먼저 받으면 새 기록을 읽을 때까지 이전 기록 전체와 확정/지급 시각을 숨기고 미갱신 안내를 보인다. 기록이 삭제됐다는 뜻이 아니다. 조회에 실패하거나 안내가 남아 있으면 요약의 ‘다시 시도’로 상세를 다시 읽는다. 읽는 중에는 단추가 비활성화된다. 가격만 갱신되어도 기록의 안내와 재시도는 유지하며, 같은 상태 또는 더 새로운 상태의 기록을 받은 뒤 없어진다. 이 단추는 조회만 다시 하고 정산·승인·Coin 이동을 실행하지 않는다.

새 마이그레이션·출시 설정·운영 수동 실행은 없다. 저장된 공개 대상 문장이 배포 후 상세에서 보이므로 배포 검토에서는 기존 문장의 공개 범위를 확인한다. 이 기능이 과거 근거나 사유를 고치거나 지우지는 않는다.

## 관련 소식 (#82, ADR-0184)

시장 상세의 '관련 소식'은 운영자가 관리자 시장 상세의 '관련 소식' 칸에서 소식마다 하나씩 넣는다 — 바깥에서 모아 오지 않는다(오너 답 82-2). 소식은 시장의 상태·가격·차트·판정을 바꾸지 않고 알림도 보내지 않는다(82-9). 상세는 그 시장의 소식을 게시 시각 최신순으로, 목록 위의 고정된 한 줄('소식은 참고용이며, 시장가격의 움직임이나 결과의 원인을 뜻하지 않습니다. 판정은 규칙의 출처로 합니다.', 82-8) 아래에 보이고, 비로그인 방문자에게도 같다. 넣은 운영자와 넣은 시각은 회원에게 보이지 않는다.

- **언제.** 개장 예정·거래 중·거래 일시 중단이고 거래 마감 시각 전인 시장에만 넣고 고치고 삭제한다(82-7). 초안·검수 중에는 할 수 없다 — 개장 예정이 된 뒤에 한다. 거래 마감 시각이 지나면 워커가 아직 마감하지 않았어도 넣기·고치기·삭제가 모두 거절되고, 넣은 소식은 그대로 보이기만 한다. 판정 중에 소식이 판정 근거처럼 보이지 않게 하려는 것이다. 그래서 링크와 시각은 마감 전에 확인한다.
- **누가.** 관리자 한 명이다. 사유와 다른 관리자의 승인은 받지 않는다(82-6 — 관련 시장 연결과 같다).
- **한 시장.** 소식은 넣은 시장에만 보인다. 같은 소식을 다른 시장에도 보이려면 그 시장에서 따로 넣는다(82-3).
- **항목**(82-5). 요약과 '보도/공식' 구분은 없다.
  - 제목: 100자까지, 한 줄.
  - 출처 이름: 보도한 매체나 발표한 기관의 이름, 500자까지.
  - 원문 링크: http·https로 시작하는 500자까지의 주소(규칙 출처와 같은 규칙). 서버는 이 주소를 열지 않으므로 넣기 전에 직접 열어 확인한다.
  - 게시 시각 (KST): 원문의 게시 시각. 미래로 적을 수 없다 — 아직 오지 않은 분을 적으면 그 분이 올 때까지 오류가 보인다.
- **중립으로.** 원문의 제목을 그대로 옮긴다. 시장가격·YES/NO·전망이나 원인을 말하는 말을 덧붙이지 않는다(N05 §3 '사건의 인과관계를 임의 확정하지 않는다').
- **쓸 수 없는 낱말**(82-10). 제목에 도박 어휘(D21)나 장르명 밖의 '예측'(D22)이 있으면 서버가 거절하고, 화면이 걸린 낱말을 보인다. 뜻을 지키며 그 낱말 없이 고쳐 적는다. 낱말의 목록은 [TERMS.md](TERMS.md)의 대응표에 있다(여기에 옮겨 적지 않는다). 장르명은 띄어 써도 받지만 '예측시장'으로 붙여 쓴다(#14-1). 출처 이름은 검사하지 않으므로 매체의 실제 이름을 그대로 적는다.
- **판정과의 관계.** 소식은 판정의 출처가 아니다(ADR-0061 #60-19) — 판정은 규칙의 1차·대체 출처로 한다. 결과가 일찍 알려진 소식을 보면 소식을 넣는 것으로 끝내지 않고 거래 일시 중단(#114)으로 다룬다(N03 §4).
- **개인정보.** 사사로운 개인을 알아볼 수 있는 제목·링크를 넣지 않는다. 지운 소식의 값도 관리자 작업 기록에 기간 없이 남는다.
- **기록.** 넣기·고치기·삭제마다 관리자 작업 기록(`market_news_create`·`market_news_update`·`market_news_delete`)이 한 줄씩 남는다 — 고치기는 바뀐 칸의 이전·이후만, 삭제는 지운 값. 바꾼 것이 없는 고치기는 아무것도 남기지 않는다. 시장별 작업 이력의 '그 밖'에 '관련 소식 등록'·'관련 소식 수정'·'관련 소식 삭제'로 나오고 사유 칸은 '사유를 받지 않는 작업 — 담당자와 시각만 남깁니다'다(아래 '시장별 작업 이력과 카테고리 변경 기록').
- **삭제.** 확인 창 뒤 곧바로 상세의 목록에서 없어지고 되살릴 수 없다. 같은 내용을 다시 넣으면 새 소식이다.
- **마감 뒤에 지워야 하면.** 앱에는 길이 없다(82-7). 권리 침해나 해로운 링크라면 오너에게 올린다 — 오너의 결정과 새 코드나 DB 작업이 필요하다.

**확인(읽기만).** 한 시장의 소식 기록(넣은 값·고친 칸·지운 값):

```sql
SELECT a.created_at, p.nickname AS admin, a.type, a.payload
FROM admin_actions a LEFT JOIN profiles p ON p.user_id = a.admin_id
WHERE a.target_type = 'market' AND a.target_id = '<market id>'
  AND a.type IN ('market_news_create', 'market_news_update', 'market_news_delete')
ORDER BY a.created_at, a.id;
```

## 조기 결과 제보 (#357, ADR-0196)

회원이 조기 결과 소식(판정할 사건의 결과가 예정보다 먼저 알려졌다는 소식)을 알리는 전용 경로는 없다. 고객센터 이메일·전화와, 소식이 글에 있으면 그 글의 신고('기타')로 받는다(오너 답 357-3). 거래 중(`open`) 시장의 공개 판정 기록에 '판정할 사건의 결과가 예정보다 먼저 알려진 것을 보면 고객센터 이메일(<주소>)로 알려 주세요.'가 보인다(357-4, ADR-0200 결정 4·I-5) — 주소는 사업자 정보의 고객센터 이메일(`apps/web/src/legal/business-info.ts`의 `email`)이고, 정해지기 전에는 '미정'으로 보인다. 거래 일시 중단·마감 뒤의 시장에는 보이지 않는다. 화면 밖 알림은 없다(133-29). 고객센터 메일함과 전화번호는 사업자 정보 PR이 넣는다(137-9).

- **언제 보나.** 매일 확인([출시 운영](#출시-운영-133-adr-0171)의 '처리 목표') 때 신고 목록과 함께 고객센터 메일함을 본다(357-3). 전화로 받으면 받은 관리자가 그 자리에서 이 절차대로 한다([고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)).
- **확인.** 제보는 판정의 출처가 아니다. 제보가 가리키는 출처를 운영자가 직접 열어, 결과가 공개되었는지와 공개 시각을 확인한다(N03 §4). 위 '관련 소식'에서 결과가 일찍 알려진 소식을 볼 때와 같다.
- **멈추기.** 확인하면 거래를 일시 중단한다(#114, ADR-0102 — 관리자 한 명, 사유 '사건 선공개(조기 결과)', 확인한 공개 시각). 확인하지 못하면 멈추지 않는다 — 이 사유로 멈춘 시장은 다시 열 수 없다(아래 '조기 마감', ADR-0223). 다음 확인 때 한 번 더 보고, 그때도 확인하지 못하면 확인하지 못했다고 회신한다. 거래 중이 아닌 시장은 멈출 것이 없어 확인 결과만 회신한다(ADR-0196 I-6).
- **조기 마감.** 멈춘 뒤 다음 경로는 조기 마감뿐이다 — 관리자 상세의 '재개·조기 마감 요청'에서 조기 마감을 요청하고, 요청하지 않은 다른 관리자가 승인한다(ADR-0102). 모든 시장의 전체 규칙에 보이는 '조기 결과 공개' 줄이 회원에게 '일시 중단하고 조기 마감한 뒤 이 규칙대로 판정'한다고 말하므로 사유가 '사건 선공개(조기 결과)'인 일시 중단은 재개하지 않는다 — 요청 창의 재개는 처음부터 꺼져 있고 그 까닭이 한 줄로 보이며, 서버도 재개 요청을 거절한다(`path` 'early close only' — 오너 답 2026-12-12 '코드에서 막기', ADR-0223). ADR-0223이 배포되기 전에 만든 그런 시장의 재개 요청이 기다리고 있으면 '일시 중단 결정 대기'(검수 대기 화면)에는 그대로 보이지만 관리자 상세의 승인은 꺼져 있고 그 까닭이 보이며, 서버도 승인을 같은 'early close only'로 거절한다 — 저절로 끝나지 않으므로, 다른 관리자가 이 줄을 사유로 적어 반려하거나 요청한 관리자가 철회하고, 그 뒤 조기 마감을 요청한다(반려·철회는 시장을 멈춘 채 둔다). 확인이 틀렸던 것(결과가 공개되지 않았다)으로 드러나도 시장을 다시 열 길은 없다 — 일시 중단의 사유는 고칠 수 없고 재개는 거절된다(ADR-0223 I-2 — 오너 답 2026-12-12 '지금처럼 두기': 그런 길을 두지 않고 사유를 고를 때 확인한다). 그때는 조기 마감도 요청·승인하지 않고 오너에게 묻는다 — 그동안 시장은 멈춘 채이고 예정 거래 마감에 워커가 닫는다. 사람이 낀 체결이 없는 시장은 승인된 조기 마감이 취소가 된다(ADR-0117). 승인할 다른 관리자가 없으면 [출시 운영](#출시-운영-133-adr-0171)의 '결정할 관리자가 없을 때'다.
- **신고로 온 제보.** 글이 금지 행위가 아니면 숨기지 않고 신고를 기각한다. 운영자만 보는 기각 사유에 '조기 결과 제보 — 일시 중단함'이나 '조기 결과 제보 — 확인 못 함'을 적는다. 신고자에게는 '기각'으로 보인다(#45 13항 — 357-3 '신고는 지금 표시대로').
- **회신.** 메일 제보에는 확인 결과를 고객센터 이메일로 회신하고, 전화 제보는 그 통화에서 답한다(144-9와 같다). 회원이 아닌 사람의 메일에도 같게 회신한다 — 받은 메일에 답하는 회신이다(아래 [고객센터 메일함](#고객센터-메일함-google-workspace-adr-0182)의 '이 메일함은 회신만 보낸다', ADR-0196 I-9).
- **적지 않는 것.** 제보한 사람을 일시 중단의 설명·시장 기록·기각 사유에 적지 않는다(ADR-0196 I-6).
- **메일함.** 제보 메일은 처음 읽을 때 '처리 중' 라벨을 달고, 확인 결과를 회신하면 뗀다(아래 고객센터 메일함의 '보관').

## 판정 오류 사건과 보상 (#144, ADR-0165, ADR-0166)

결과가 확정된 뒤(결과 확정·지급 중·지급 완료) 판정이 틀렸다고 드러나면 판정 정정(#176 — 잠정 결과에서만)이 아니라 **판정 오류 사건**으로 다룬다(ADR-0093 결정 1 #173 8·15항). 처리는 관리자 상세 판정 칸 아래의 '판정 오류 사건' 칸에서 한다. 사건은 시장의 결과·판정 버전·정산 기록·지급한 Coin을 바꾸지 않는다 — 확인된 사건은 공개 판정 기록에 '판정 정정'으로 남고, 결과를 보이는 곳이 정정된 결과를 따른다. 오류가 확인되면 같은 칸 아래 '판정 오류 보상' 칸에서 덜 받은 계정에 Coin을 더하는 보상을 요청·승인한다(#144 2부, ADR-0166 — 아래 '보상').

- **회원의 제보.** 앱 안 양식은 없다(오너 답 144-9). 결과 확정·지급 중·지급 완료 시장의 공개 판정 기록에 '결과 확정 뒤의 판정 오류는 고객센터 이메일(<주소>)로 알려 주세요.'가 보인다 — 주소는 사업자 정보의 고객센터 이메일(`apps/web/src/legal/business-info.ts`의 `email`, 출시 설정이 아니다 — ADR-0069 결과 3)이고, 정해지기 전에는 '미정'으로 보인다. 제재 이의(아래)와 같은 메일함이다. 이메일로 받은 제보는 운영자가 읽고 근거를 확인해 사건으로 등록한다. 답장은 고객센터 이메일로 한다. 처리방침의 국외 이전을 거부해 메일을 보내지 않는 사람은 고객센터 전화로도 알릴 수 있다(137-13) — 받은 관리자가 같은 방식으로 근거를 확인해 등록하고 답은 그 통화에서 한다([고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)).
- **등록**(144-3·144-8). 결과 확정부터 언제든(기한 없음) 어느 관리자나 '사건 등록'에서 올바른 결과(지급한 결과와 달라야 한다), 오류 내용(1\~500자), 근거 링크(1\~5개)와 수집 시각(KST, 지금보다 뒤일 수 없다)을 적고 이해관계가 없음을 확인한다. **오류 내용·근거 링크·수집 시각은 오류 확인되면 모든 방문자에게 그대로 보인다**(#173 13항) — 처음부터 공개 문장으로 쓰고, 회원의 이름·연락처·내부 조사 메모를 적지 않는다(제보한 회원을 적지 않는다). 지급한 판정을 등록한 관리자도 등록할 수 있다(144-4). 등록만으로는 아무것도 바뀌지 않고 공개되지 않는다. 한 시장에 기다리는 사건은 하나, 확인된 사건도 하나다(144-14) — 기각·철회 뒤에는 다시 등록할 수 있고, 확인된 사건이 있으면 새 사건을 받지 않는다. 결정할 다른 관리자(등록자도 지급한 판정의 등록자도 아니고 이해관계가 없는 관리자)가 없으면 등록부터 거절한다('이 사건을 검토할 다른 관리자가 없습니다. …') — 관리자가 둘뿐이면 지급한 판정을 등록한 관리자가 사건을 등록해야 다른 관리자가 검토할 수 있고, 그래도 없으면 오너가 `/admin/admins`에서 관리자를 더 부여한다(ADR-0093 결정 4). 판정 버전이 없는 옛 시장은 받지 않는다(D4).
- **검토**(144-3·144-4·144-13). 기다리는 사건은 메뉴 '검수 대기'의 '판정 오류 사건 검토 대기'에 오래된 것부터 보인다. 등록하지 않았고 지급한 판정 버전을 등록하지도 않았으며 그 시장에 이해관계가 없는 관리자 한 명이 사유(1\~500자, 관리자에게만 보인다)와 함께 **오류 확인**하거나 **기각**한다. 오류 확인은 **지급 완료 뒤에만** 된다 — 결과 확정·지급 중에는 단추가 '지급이 끝난 뒤 확인할 수 있습니다.'로 꺼져 있고 기각·철회만 된다. 등록한 관리자는 결정 전에 '철회'한다(어느 상태에서든). 자진 신고(#143)는 신고자 자신의 기다리는 사건을 함께 철회한다.
- **오류 확인하면.** 되돌릴 수 없다. 공개 판정 기록의 판정 버전 목록 위에 '판정 정정'(정정된 결과, 원래 결과와 그 판정 버전, '원래 결과로 지급했고, 지급한 Coin은 회수하지 않습니다.', 오류 내용·근거·수집 시각, 오류 확인 시각)이 올라가고, 시장 상세의 결과 줄(판정 이의 화면의 시장 카드도 같다)은 정정된 결과와 '판정 정정' 표시를, 그 아래 지급 완료 안내는 '원래 결과(<지급한 결과>)로 지급했고, 지급한 Coin은 회수하지 않습니다. 판정 정정은 판정 기록에서 볼 수 있습니다.'를 보인다(144-5). 테마의 결과 목록도 정정된 결과와 '판정 정정' 표시를, 관련 시장은 정정된 결과로 무효를 뺀다 — YES·NO에서 무효로 정정된 시장은 다른 시장의 관련 시장에서 빠지고, 무효에서 YES·NO로 정정된 시장은 다시 보인다. 열린 화면은 새로 고침 없이 따라온다. 알림은 가지 않는다(144-18). 등록·검토한 관리자와 검토 사유는 공개되지 않는다.
- **바뀌지 않는 것.** 시장의 상태(지급 완료)·결과·판정 버전과 판정 버전 이력(지급한 버전이 '현재 판정 vN'으로 남는다, 144-19), 각 계정의 정산 기록·지급액·정산 손익·내 보유. MY 거래·정산 이력과 복기의 원래 정산 내역도 그대로이고 정정 표시만 붙는다(아래 '보상'의 '회원에게 보이는 것'). 오류 확인은 지갑과 잔고를 바꾸지 않는다 — 바꾸는 것은 승인된 보상(아래)뿐이다. 더 받은 계정에서 Coin을 거두는 길은 없고(N03 §7) 앞으로도 없다.
- **기록.** 등록·오류 확인·기각·철회는 승인 요청과 관리자 작업 기록에 남고 시장별 작업 이력의 '판정'에 '판정 오류 사건 등록'·'판정 오류 확인'·'판정 오류 사건 기각'·'판정 오류 사건 철회'로 나온다(등록의 사유 칸은 그 오류 내용). 확인된 사건은 `market_judgement_incidents`의 한 행이고 고치거나 지울 수 없다. 관리자 상세의 결과 줄은 '<지급한 결과> → 판정 정정 <정정된 결과>'로 보인다.

**보상**(#144 2부, ADR-0166). 오류가 확인된 지급 완료 시장의 관리자 상세에서 '판정 오류 사건' 칸 아래의 '판정 오류 보상' 칸에서 한다.

- **금액은 서버가 계산하고 아무도 고치지 않는다**(오너 답 144-1). 계정마다 그 시장의 정산 기록(정산 때 보유 수량·계약당 지급)으로 '정정된 결과였다면 받았을 지급 합계 − 실제로 받은 지급 합계'를 YES·NO를 합쳐 계산하고, 0보다 큰 사람 계정만 대상이다(운영 마켓메이커는 아니다, 관리자 계정은 회원처럼 받는다). 예: YES로 지급한 뒤 NO로 정정되면 NO 계약 하나에 100 Coin, 무효로 정정되면 NO 계약 하나에 50 Coin을 받는다. 두 쪽을 가진 계정은 합쳐 본다. 정산 전에 전량 매도한 계정은 정산 기록이 없어 대상이 아니다. 더 받은 계정은 그대로 둔다. 다른 시장과 섞지 않는다. 칸의 '지금 계산한 대상'이 대상 계정 수·총액과 탈퇴·원장 확인 필요의 수를, '대상 계정 보기'가 계정마다의 금액과 상태를 보인다(관리자만).
- **보상 요청**(144-2·144-12). 이해관계가 없는 관리자 누구나(지급한 판정을 등록한 관리자도) '보상 요청'에서 요청 사유(관리자에게만 보인다)와 **회원에게 보일 사유**(1\~500자)를 적고 이해관계가 없음을 확인한다. **회원에게 보일 사유는 보상받은 회원의 지갑 이용 내역에 그대로 보인다** — 공개 문장처럼 쓰고 관리자 이름·내부 검토 내용·다른 회원을 적지 않는다. 요청하는 순간의 대상 목록(계정과 금액)이 요청에 고정된다. 요청만으로는 아무것도 지급하지 않고, 공개 판정 정정은 '승인 대기 · 대상 계정 <n>개'가 된다. 한 사건에 기다리는 요청은 하나이고, 승인된 요청이 있으면 더 받지 않는다(사건마다 한 번). 더 받을 계정이 없으면 요청을 받지 않는다(공개 '보상 대상 없음'). 승인할 다른 관리자(요청자도 지급한 판정의 등록자도 아니고 이해관계가 없는 관리자)가 없으면 요청부터 거절한다 — 오너가 `/admin/admins`에서 관리자를 더 부여한다.
- **보상 승인이 곧 지급이다**(144-2·144-4). 기다리는 요청은 메뉴 '검수 대기'의 '판정 오류 사건 검토 대기'에도 종류 '보상 승인'으로 보인다. 요청하지 않았고 지급한 판정 버전을 등록하지도 않았으며 이해관계가 없는 관리자 한 명이 사유와 함께 '보상 승인'하면 **그 자리에서** 고정된 목록의 계정마다 한 번 지급하고 받은 회원에게 알림을 보낸다. 되돌릴 수 없다. 하나라도 실패하면 아무도 받지 않고 요청은 기다리는 채로 남는다(일부만 지급되는 일은 없다). 같은 요청을 다시 승인해도 두 번 지급하지 않는다.
- **보상 반려·철회.** 요청자가 아닌 관리자는 사유만으로 '보상 반려'한다 — 정리 목적의 반려라 지급한 판정의 등록자나 이해관계가 있는 관리자도 할 수 있다(ADR-0120 결정 5). 회원에게 보일 사유를 고치려면 반려하고 다시 요청한다. 요청한 관리자는 결정 전에 '철회'한다. 자진 신고는 신고자 자신의 기다리는 보상 요청도 함께 철회한다. 반려·철회 뒤에는 새로 요청할 수 있다.
- **탈퇴·계정 제한**(144-7). 탈퇴한 계정은 지급할 수 없어 '탈퇴로 지급 못 함'으로 기록만 남는다(알림도 없다). 계정 제한 중인 계정과 #93 계정 보류 중인 계정은 그대로 받는다.
- **원장 확인이 필요한 계정이 있으면**(144-16). 대상 계정 가운데 잔고의 `ledger_coin` 사본이 원장 합과 어긋난 계정(위 [원장 계정](#원장-계정-116-adr-0109)의 '사본이 어긋났을 때')이 있으면 그 계정에 원장 기록을 쓸 수 없어 **승인 전체를 거절**한다 — 칸이 '원장 확인 필요 계정 <n>개'로 승인 단추를 끄고 '대상 계정 보기'가 그 계정을 '원장 확인 필요'로 보인다. 그 절의 방법으로 고친 뒤 **같은 요청을** 다시 승인한다. 그 시장이 #93 원장 보류(대사 보류·원장 장애 중단) 중이면 요청도 승인도 받지 않는다 — [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)를 먼저 한다.
- **회원에게 보이는 것.** 공개 판정 정정의 '보상' 줄: '보상 준비 중'(요청 전·반려·철회 뒤), '보상 대상 없음', '승인 대기 · 대상 계정 <n>개', '지급 완료 · 대상 계정 <n>개 · 총 <n> Coin'(탈퇴로 지급하지 못한 대상이 있으면 '… <n>개 중 <m>개 지급 …') — 계정·닉네임·개별 금액은 없다(144-6·144-15. 대상이 한 계정이면 총액이 그 계정의 금액과 같은데, 오너 답이 건수·총액의 공개로 받아들였다). 받은 회원: 지갑 이용 내역의 '판정 오류 보상' 줄(유형 필터의 일곱째, '사유: <회원에게 보일 사유>', 시장 링크와 '판정 기록'), 시장 상세 복기의 '판정 정정' 줄('정정된 결과 …', '내 보상 <n> Coin'), MY › 알림(아래 [알림함](#알림함-53-adr-0157)의 '판정·정산 알림'). 받지 않은 보유자의 복기는 지급 뒤 '보상 없음'이다. 그 시장 보유자의 MY 거래·정산 이력 정산 줄에는 '판정 정정 · 결과 <정정된 결과>' 표시만 붙고 금액은 원래 지급 그대로다(144-17). 보상은 손익(정산 손익·총 실현 손익·MY 요약)에 들어가지 않는다(144-10).
- **일어나지 않는 일.** 더 받은 계정에서 거두기·상계·음수 잔액, 시장 행·판정 버전·정산 기록·보유·지급 원장의 변경, 금액이나 계정을 고치기, 한 사건의 두 번째 보상, 오류 확인 때의 알림. 판정 오류가 아닌 운영 사고의 보상도 없다(ADR-0107 결정 2 #73 7항).
- **기록.** 요청·승인·반려·철회는 승인 요청과 관리자 작업 기록에 남고 시장별 작업 이력의 '지급'에 '판정 오류 보상 요청'·'판정 오류 보상 승인'·'판정 오류 보상 반려'·'판정 오류 보상 요청 철회'로 나온다 — 기록에는 대상 계정 수·총액·탈퇴 수와 사유만 있고 계정은 없다. 지급은 계정마다 원장 유형 `JUDGEMENT_COMPENSATION`의 한 행과 `judgement_compensations`의 한 행(탈퇴는 원장 행 없이 기록만)이고, 둘은 서로의 것이어야 커밋되며 어느 롤로도 고치거나 지우지 못한다. 손으로 `judgement_compensations` 행이나 `JUDGEMENT_COMPENSATION` 원장 행을 넣지 않는다 — DB가 승인된 요청·그 목록·정산 기록으로 다시 계산한 금액과 맞지 않는 것을 거절한다.

**확인(읽기만).** 확인된 사건과 그 시장의 지급한 결과:

```sql
SELECT i.market_id, m.status, m.resolved_result AS paid_result, i.judgement_version,
       i.original_result, i.corrected_result, i.confirmed_at, i.description, i.evidence_links
FROM market_judgement_incidents i JOIN markets m ON m.id = i.market_id
ORDER BY i.confirmed_at DESC;
```

`paid_result`와 `original_result`는 늘 같다(시장 행은 움직이지 않는다). 기다리는·기각된·철회된 사건은 `approval_requests`의 `kind = 'market_judgement_incident'` 행이다.

보상의 기록(계정은 세지 않고 수만 본다):

```sql
SELECT c.market_id, c.approval_id, c.outcome, count(*) AS accounts, sum(c.amount_coin) AS coin,
       min(c.created_at) AS paid_at
FROM judgement_compensations c
GROUP BY c.market_id, c.approval_id, c.outcome
ORDER BY paid_at DESC;
```

`outcome = 'paid'`의 `coin`은 그 승인의 `JUDGEMENT_COMPENSATION` 원장 행의 합과 같다. 기다리는·반려된·철회된 보상 요청은 `approval_requests`의 `kind = 'market_judgement_compensation'` 행이다.

## 운영 대기열 (#145, ADR-0163)

관리자 메뉴 판정·정산의 '운영 대기열'(`/admin/operations`, '이의 접수' 다음 — ADR-0216)에서 마감 예정·판정 대기·지연·정산 실패 시장을 목록으로 보고, 시장을 눌러 그 시장의 처리 화면(관리자 상세)으로 간다. 모든 관리자가 본다(ADR-0056 결정 1-2). 한 화면에 한 목록이고 위의 탭으로 바꾼다. 개설 검수와 이의 접수 목록은 따로 만들지 않았다 — 소개 아래의 '검수 대기'·'이의 접수' 링크로 간다. 시장별 작업 이력과 카테고리 변경 기록은 #145의 2부(ADR-0164)다 — 아래 [시장별 작업 이력과 카테고리 변경 기록](#시장별-작업-이력과-카테고리-변경-기록-145-adr-0164).

- **화면은 아무것도 바꾸지 않는다.** 목록은 읽기만 하고(목록마다 읽기 전용 트랜잭션 하나), 예정 판정·다음 검토·장기 지연 기한·거래 마감 시각이 지나도 목록이 시장의 상태나 결과를 바꾸지 않는다 — 늦었다는 이유만으로 NO가 되지 않는다(N03 §4). 이 화면에서 시장을 바꾸는 것은 '정산 다시 시도' 하나다(아래). 목록은 저절로 다시 읽지 않는다 — 탭을 바꾸거나 30초가 지난 뒤 창으로 돌아오면 다시 읽고, 관리자 화면의 시장 쓰기와 정산 다시 시도가 열린 목록을 다시 읽게 한다.
- **마감 예정**(오너 답 145-1). 거래 중이거나 일시 중단된 시장 가운데 거래 마감 시각이 '마감까지' 24시간·3일·7일 안인 것을 마감 시각이 가까운 순으로 보인다(처음 값 24시간 — 코드의 값이고 출시 설정이 아니다, [SETTINGS.md](SETTINGS.md)). 마감 시각이 지났는데 아직 마감되지 않은 시장은 맨 위에 '마감 시각 지남'으로 남고, 30분이 지나면 정산 실패의 '처리 멈춤 · 거래 마감'에도 나온다(145-18). 일시 중단 시장의 목록은 따로 없다 — 관리자 시장 목록의 '일시 중단' 거르기, 검수 대기의 '일시 중단 결정 대기', 이 목록, 원장 장애면 `/admin/audit-failures`에서 본다(145-3).
- **판정 대기·지연**(145-2, 145-11). 거래 마감 시장 모두와, 이의 기한이 지났는데 처리하지 않았거나 수용한 이의나 승인을 기다리는 정정이 남은 잠정 결과 시장('판정 지연')을 예정 판정 시각 순(없는 시장은 끝)으로 보이고, '지연만'은 '판정 지연'으로 보이는 줄만 남긴다. 줄마다 단계 — '판정 등록 전', '판정 승인 대기'(다른 관리자의 승인을 기다리는 판정 등록), '이의·정정 대기'(그 판정 버전의 남은 이의 수) — 와 지금 단계의 지연 사유·다음 검토 시각('갱신 대기'), 거래 마감 줄의 장기 지연 기한과 '장기 지연 기한 도달'(145-17)이 보인다. 지연 기록이 없으면 '지연 기록 없음'이다(잠정 결과 줄은 '이 판정 버전의 지연 기록 없음' — 거래 마감 때의 기록은 잠정 결과 줄에 보이지 않는다). 지연 기록과 판정 등록은 시장 상세의 판정 칸에서, 승인은 지금처럼 검수 대기의 '판정 승인 대기'에서 한다('판정 승인 대기로' 링크). 남은 이의는 '이의 접수로'.
- **정산 실패**(145-4, 145-6, 145-8). 오래된 문제부터 세 종류가 한 목록에 있다.
  - '정산 실패' — 지급 중(SETTLING)이고 공개 상세가 '지급 지연'으로 보이는 시장과 같은 조건(단계 실패, 완료 단계의 마지막 오류, 원장 보류 — ADR-0121): 시도 수, 마지막 시도, 저장된 마지막 오류(두 줄까지, 펼쳐 본다 — 145-18), '대사 보류'와 '대사 보류 보기'(`/admin/audit-failures`). SETTLED가 되면 빠진다.
  - '처리 멈춤 · <단계>' — 자동 전이가 일어났어야 할 때에서 30분이 지나도 그대로인 시장(145-4, 30분은 코드의 값): 거래 마감(거래 마감 시각부터), 결과 확정(이의 기한부터 — 그 뒤에 이의·정정이 풀렸으면 마지막으로 풀린 때부터, 아무것도 잡아 두지 않은 잠정 결과), 지급 시작(결과 확정 시각부터), 지급 완료(지급 시작부터 — 지급 지연이 아닌 지급 중). 실패 기록이 없으니 워커가 도는지(`/health`, 로그, 매 분 스캔)부터 본다. 목록이 그 전이를 일으키지 않는다.
  - '봇 자금 회수 실패' — 지급 완료·취소된 시장의 봇 자금 회수가 실패한 것만(145-15): 시도 수와 사유, '회수 칸 보기'로 그 시장의 마켓메이커 회수 영역에 간다. 다시 시도 단추는 없다 — 잡 3회와 매 분 스캔이 자동으로 한다(145-8, 아래 [종료 시장의 마켓메이커 자금 회수](#종료-시장의-마켓메이커-자금-회수-181-adr-0125)).
- **정산 다시 시도**(145-7, 145-14). '정산 실패' 줄과 '처리 멈춤 · 지급 완료' 줄(지급 중인 시장)에만 단추가 있다 — 지급 시작은 워커의 자동 전이로 남는다. 관리자 한 명이 사유(1\~500자)를 적고 바로 실행하고, 다른 관리자의 승인은 없다. 워커의 매 분 재시도와 **같은 함수**(같은 잠금·확인·지급·최종 대사)를 한 번 돌리고, 지급액·검사·결과를 바꾸는 칸은 없다.
  - **언제.** 실패의 원인을 고친 뒤 — 예: 원장 장애 시장의 [보류 복구](#대사와-보류-복구-93-adr-0119) 승인 뒤, 지급을 막던 대기 주문이 끝난 뒤 — 다음 매 분 실행을 기다리지 않고 지금 지급할 때. 원인이 남아 있으면 같은 검사에서 다시 실패할 뿐이다(그 시도도 기록된다). 잔고·원장·보유를 손으로 고치는 길이 아니다(N01 §9).
  - **결과.** 지급을 마치면 '지급을 마쳤습니다.'이고 시장이 지급 완료가 되어 목록에서 빠지며, 지급 완료 알림과 봇 자금 회수가 워커의 지급 때와 같이 따른다. 지급하지 못하면 창에 '다시 시도했지만 지급하지 못했습니다.'와 새 시도 수·오류가 보이고, 그 시도는 시장의 정산 단계에 워커의 실패와 같은 방식으로 더해진다(시도 수 + 1, 마지막 오류). 시장이 이미 지급 중이 아니면(워커나 다른 관리자가 먼저 끝냈으면) '이 시장은 이미 지급 중이 아닙니다.'이고 아무것도 기록되지 않는다. 워커의 지급이 그 시장을 잡고 있어 차례가 오지 않으면(30초) 창에 '처리 중입니다. 잠시 뒤 다시 시도해 주세요.'가 보이고 아무것도 기록되지 않는다 — 잠시 뒤 목록을 다시 본다.
  - **기록.** 실행된 누름마다 관리자 작업 기록 `market_settlement_retry`(관리자·시각·사유·결과 `settled`나 `failed`와 그 오류)가 남는다 — 성공은 지급과 같은 트랜잭션, 실패는 그 시도의 실패 기록과 같은 트랜잭션이다. 거절된 누름(지급 중이 아님, 처리 중, 다른 계정, 권한 없음)은 남지 않는다. 지급 완료 사건(`finalized`)의 행위자는 워커의 지급과 같이 비어 있고 누가 했는지는 이 작업 기록이 말한다. 그 시장의 [작업 이력](#시장별-작업-이력과-카테고리-변경-기록-145-adr-0164)에 '정산 다시 시도'와 결과로 보인다. 실패 기록 자체를 쓰지 못하면(드묾) 500이고 그 시도는 아무 데도 남지 않는다 — API 로그의 'settlement retry ran and could not be recorded (market <id>)' 한 줄만 있다.
  - **워커와 함께.** 워커의 지급과 정산 다시 시도는 같은 시장 잠금 아래 차례로 돌고, 둘째는 이미 지급 완료를 보고 아무것도 하지 않는다 — 두 번 지급되지 않는다. 두 관리자가 함께 눌러도 같다.
- **바깥 알림**(145-9 → M15-Q5). 판정 지연·정산 실패·대사 보류는 이 화면과 `/admin/audit-failures`에서 본다. 화면 밖 관리자 알림의 발송함과 발송기는 있지만(아래 [관리자 알림](#관리자-알림-397-adr-0218)), 이 화면의 일을 알림으로 올리는 생산자는 아직 없고(P30·P51·P57), 운영에서는 처리방침·수집·이용 동의에 대한 오너 답 전까지 문자·메일이 나가지 않는다(ADR-0218 결정 7). 운영 담당과 처리 목표는 아래 [출시 운영](#출시-운영-133-adr-0171)이다.
- **목록에 없는 것.** 예정 개장 시각이 지났는데 열리지 않은 개장 예정 시장은 145-4의 네 전이가 아니어서 싣지 않는다 — 관리자 시장 목록에서 본다(ADR-0163 결과 7의 남은 것 — #133도 넣지 않기로 했다, 오너 답 133-32). 일시 중단 시장의 목록(145-3), 지연 사유의 분류(145-11), 봇 회수의 다시 시도(145-8)도 없다.

**확인(읽기만).** 한 시장의 정산 다시 시도 기록:

```sql
SELECT a.created_at, p.nickname AS admin, a.payload->>'outcome' AS outcome,
       a.payload->>'reason' AS reason, a.payload->>'error' AS error
FROM admin_actions a LEFT JOIN profiles p ON p.user_id = a.admin_id
WHERE a.type = 'market_settlement_retry' AND a.target_type = 'market'
  AND a.target_id = '<market id>'
ORDER BY a.created_at;
```

## 시장별 작업 이력과 카테고리 변경 기록 (#145, ADR-0164)

관리자 시장 상세 머리의 '작업 이력' 링크(`/admin/markets/<id>/work-history`)에서 그 시장에 묶인 운영 작업을 오래된 것부터 한 표(시각·분류·작업·담당자·사유)로 보고, 위의 링크로 전체·수정·중단·판정·지급·그 밖을 거른다(오너 답 145-5·145-12). 모든 관리자가 보고(ADR-0056 결정 1-2) 회원과 공개 응답에는 없다. 화면은 읽기만 한다 — 저장된 기록을 모아 보일 뿐 고치거나 지우지 않고, 새 사유를 받지도 않는다(145-16). 저절로 다시 읽지 않는다 — 분류를 바꾸거나 30초가 지난 뒤 창으로 돌아오면, 그리고 관리자 화면에서 시장을 쓰면 다시 읽는다.

- **무엇이 나오나**(145-5·145-13). 그 시장이 대상인 관리자 작업과 승인 요청·결정(초안 만들기·수정, 개설 검수, 규칙 보충, 가격 보호 폭, 유동성 설정, 일시 중단과 재개·조기 마감, 판정 등록·승인·반려·철회·정정, 이의 기각·수용, 판정 지연 기록, 이해충돌 신고, 판정 오류 사건의 등록·오류 확인·기각·철회(#144 — 판정), 판정 오류 보상의 요청·승인·반려·철회(#144 — 지급, 대상 계정 수·총액만), 취소, 관련 시장, 관련 소식의 등록·수정·삭제(#82 — 그 밖), 정산 다시 시도), 그리고 그 시장에 걸린 기록 — 다른 시장에서 만든 관련 시장 연결(두 시장의 이력에 같은 한 줄로, 줄은 반대쪽 시장을 이름 댄다), 그 시장의 대사 실행과 대사 보류 복구(#93의 기록을 보이기만 한다), 그 시장 체결의 비정상 체결 분류(#132), 그 시장에 연결된 시장 제안. 봇 통제는 그 시장의 마켓메이커 화면에만, 테마 기록은 어디에도(쓰기만, ADR-0088), 게시글·댓글·회원의 운영 조치는 `/admin/moderation`에만 있다. 회원의 이의 제출·주문·글은 운영 작업이 아니라 나오지 않는다.
- **시스템**(145-6). 워커의 처리 — 예약 개장, 거래 마감, 체결 없는 자동 취소, 결과 확정, 지급 시작·완료, 원장 불일치에 따른 자동 중단 — 는 담당자가 '시스템'이고 사유 칸에 그 규칙이 보인다(예: '거래 마감 시각', '이의 기한이 지나고 남은 이의·정정이 없음'). 승인이나 예정 개장 변경이 이미 지난 예정 개장을 만나 곧바로 연 개장은 그 관리자가 담당자이고 사유 칸은 '예정 개장 시각이 지남'이다(승인의 사유는 그 승인 줄에 있다). 관리자가 한 상태 변경은 그 작업 기록 한 줄로만 나온다 — 같은 일의 시장 이벤트는 상세의 이벤트 로그에 있다.
- **정산 실패 기록**(145-6). 지급 단계에 마지막 오류가 있으면 '정산 실패 기록' 한 줄이 그 단계의 마지막 갱신 시각에 '지급'으로 나오고, 시도 횟수(워커와 운영자의 시도를 모두 센다)와 저장된 마지막 오류(두 줄까지, 펼쳐 본다)를 보인다. 시도마다의 줄은 없다(시도마다 기록하지 않는다, ADR-0118 결정 8). 지급을 마친 뒤에도 과거 실패 이력으로 남는다 — 그 시장이 지급 완료인지는 '지급 완료' 줄과 상태로 본다. 그 줄의 시각은 시도마다 움직이므로, 더 보기 사이에 새 시도가 있으면 그 줄이 한 번 더 보이거나 빠질 수 있다 — 처음부터 다시 읽으면 맞다.
- **정산 다시 시도**(145-7). [운영 대기열](#운영-대기열-145-adr-0163)의 정산 다시 시도는 누른 관리자·시각·사유와 '결과: 지급 완료'나 '결과: 실패'(실패면 그 오류)로 나온다. 거절된 누름(지급 중이 아님, 처리 중)은 기록되지 않으므로 나오지 않는다.
- **사유 칸**(145-16). 사유를 받는 작업은 저장된 사유(판정 등록은 그 설명 — 판정 정정의 등록도 같다, 일시 중단은 그 메모)다. 사유를 받지 않는 작업은 그 근거를 말한다: 초안 만들기·수정·검수 제출과 개장 뒤 카테고리·태그·이미지 수정은 '사유를 받지 않는 작업 — 바뀐 항목을 남깁니다'와 '항목: 이전 → 새'(카테고리는 지금 이름으로 보인다 — 항목이 셋보다 많으면, 예컨대 초안 만들기는 정한 필드를 모두 남기므로, 앞의 셋 아래 '바뀐 항목 {n}개 더 보기'를 펼쳐 나머지를 본다), 관련 시장·관련 소식(#82 — 자세히에 등록·삭제는 네 칸, 수정은 바뀐 칸마다 '이전 → 새')·시장 제안 채택·연결·대사 실행은 '… 담당자와 시각만 남깁니다', 요청 철회는 '요청 철회 — 사유는 그 요청에 있습니다'(같은 이력의 그 요청 줄을 본다). 사유가 '—'인 사유를 받는 작업은 사유를 저장하기 전의 옛 기록이다. '자세히'를 펼치면 그 기록의 저장된 내용(시장 스냅숏은 빼고)이 보인다. 판정 정정은 '판정 정정 등록'·'판정 정정 승인'·'판정 정정 반려'·'판정 정정 철회'로 나오고, 자세히에 정정 대상 판정 버전과 정정 사유·함께 등록된 수용한 이의 수(등록), 정정 사유(승인), 검토 중으로 돌아간 이의 수(반려·철회)가 보인다.
- **카테고리 변경 기록**(145-10). `/admin/categories`의 트리 아래 '변경 기록'에 카테고리의 추가·이름 바꾸기·순서 바꾸기·숨기기·다시 보이기와 자동 생성 켜기·끄기·범위 설명 바꾸기(#407, ADR-0229 — 전후 값은 '꺼짐 → 허용'·'허용 → 꺼짐'과 '없음 → …'처럼)가 최신순으로 담당자·시각·전후 값과 함께 나오고, 카테고리를 쓰면 곧바로 맨 위에 더해진다. 순서 바꾸기의 목록과 추가의 상위처럼 번호로 저장된 카테고리는 **지금 이름**으로 보인다 — 그 뒤 이름을 바꿨으면 새 이름이다. 그때의 이름은 이름 바꾸기 줄의 '앞 → 뒤'에서 본다. 시장에 붙은 카테고리·태그의 변경은 이 목록이 아니라 그 시장의 작업 이력에 나온다.

**확인(읽기만).** 작업 이력이 시스템 줄로 읽는 것 — 한 시장의 행위자 없는 시장 이벤트:

```sql
SELECT e.id, e.type, e.created_at, e.payload->>'source' AS source
FROM market_events e
WHERE e.market_id = '<market id>'
  AND (e.actor_id IS NULL
       OR (e.type = 'opened' AND e.payload->>'source' IN ('approval', 'reschedule')))
ORDER BY e.created_at, e.id;
```

카테고리 변경 기록의 원본:

```sql
SELECT a.created_at, p.nickname AS admin, a.type, a.target_id, a.payload
FROM admin_actions a LEFT JOIN profiles p ON p.user_id = a.admin_id
WHERE a.type IN ('category_create', 'category_rename', 'category_reorder',
                 'category_hide', 'category_show',
                 'category_auto_generation_allow', 'category_auto_generation_disallow',
                 'category_scope_update')
ORDER BY a.created_at DESC, a.id DESC
LIMIT 50;
```

## 관측 지표 (#96·#151, ADR-0169·ADR-0170)

관리자 메뉴의 맨 끝 '관측 지표'(`/admin/observation-metrics`, 기타 관리의 끝 — 오너 답 96-7, ADR-0216)에서 N05 §8의 여섯 지표를 한국 시간 주(월요일 0시 시작)마다 서비스 전체 값으로 본다 — #96의 네 표 뒤에 #151의 두 표(관심 등록 후 재방문, 결과 조회)가 있다(96-7). 표마다 이번 주를 넣은 최근 12주가 최근 것부터 한 줄씩 있다. 모든 관리자가 보고(ADR-0056 결정 1-2) 회원 화면과 공개 응답에는 없다. 시장·카테고리별로 나누지 않고 계정별 줄·들어가 보기·내보내기가 없으며(95-6·95-10), 목표치·경보·좋고 나쁨의 색도 없다 — 관찰만 한다(95-11). 지표의 정의는 ADR-0167 결정 4·5다.

- **첫 체결 전환**(96-1). 온보딩을 처음 마친 때(닉네임 단계, `profiles.nickname_confirmed_at`)가 그 주인 계정(대상 계정)과, 그 가운데 그때부터 7×24시간 안에 셀 수 있는 체결을 한 계정(체결한 계정). 비율 옆에 '체결한 계정 / 대상 계정'.
- **정산 후 재참여**(96-2). 지급 완료(`markets.settled_at`)가 그 주인 시장의 정산 기록이 있는 계정·시장 쌍(지급 0·VOID 포함, 결과별로 나누지 않음)과, 그 가운데 지급 완료부터 7×24시간 안에 어느 시장에서든 셀 수 있는 체결을 한 쌍. 그 시장의 체결이 모두 비정상 표시된 계정의 쌍은 빠진다(95-3). 0064가 배포된 2026-11-09 23:34:45 KST 전에 시작한 주는 이 표에서만 '자료 없음'이다 — 그 전에 지급 완료된 시장은 정산 기록이 없다(96-11).
- **유효 토론**(96-3, 96-8). 지우지도 숨기지도 않은 근거 글·댓글·대댓글을 쓴 주로: '글·댓글 12 (글 3 · 댓글 9)', 쓴 계정 수, 토론이 있는 시장 수. 숨긴 글 아래의 보이는 댓글도 세고, 운영 공지와 좋아요는 세지 않는다.
- **신고 처리 시간**(96-4). 조치·기각·계정 제한 승인 한 번이 닫은 같은 대상의 신고를 한 건으로(기각 하나가 두 대상을 닫으면 두 건), 가장 먼저 들어온 신고부터 닫힌 때까지의 실제 경과 시간(운영 시간과 상관없음). 그 신고가 접수된 주마다 처리 건수·중앙값·90번째 백분위(nearest-rank)와, 아직 대기 중인 신고가 있는 대상의 수(대기 — 그 대상의 가장 먼저 들어온 대기 신고의 주에). 보이는 주보다 앞서 접수된 대기 대상은 표 아래 한 줄로 보인다. 반복 링크 검토 목록·제재 이의·판정 이의·판정 오류 사건은 신고가 아니어서 넣지 않는다.
- **누구를 빼나**(95-1·95-2, 96-10). 봇(운영 마켓메이커)의 체결 쪽·정산 기록은 계정 유형(#115)으로 빼고, 봇과 체결한 사람 쪽은 센다. 관리자는 **그 활동 때** 관리자였던 것만 뺀다 — 체결·온보딩 완료·지급 완료·글·신고·첫 관심 등록·잠정 결과 첫 공개의 그 순간이 관리자 권한 부여(`admin_grant`)부터 그 계정의 다음 회수(`admin_revoke`) 전 사이인지를 **기록으로만** 본다. 지금의 역할은 읽지 않으므로 기록 없이 관리자가 된 계정의 기록 전 활동은 회원으로 센다(96-10). 계정 제한·탈퇴 계정의 지난 활동은 센다. 셀 수 있는 체결은 두 관리자가 표시한 비정상 체결(#132)이 아닌 것이다.
- **'진행 중'·'자료 없음'·'—'.** 두 코호트 표(첫 체결 전환·정산 후 재참여)는 관찰 기간이 끝나지 않은 최근 두 주가, 유효 토론·신고 처리 시간은 이번 주가 '진행 중'이다. 원천을 모으기 전의 주(가장 이른 계정보다 앞서 끝난 주 — 새로 초기화한 DB에서는 지난주도 그렇다)와 정산 후 재참여의 0064 전 주는 모든 칸이 '자료 없음'이다. 분모가 0이면 비율 대신 '—'(대상 없음), 처리 건이 없는 주의 중앙값·백분위도 '—'다. 유효 토론의 0은 값이다.
- **값은 볼 때마다 다시 센다**(95-8). 저장한 집계가 없어서 나중의 비정상 표시·해제, 글·댓글의 숨김·숨김 해제·삭제, 처리된 신고의 보존기간 삭제가 지난 주의 값을 바꾼다. 지난 신고 처리 값은 대기 신고가 닫히면서도 바뀐다(그 건은 신고가 들어온 주에 든다). '기준 시각'은 그 값을 센 순간이다.
- **화면은 아무것도 바꾸지 않는다.** 읽기 전용 트랜잭션 하나에서 읽고, 링크·단추가 없다. 저절로 다시 읽지 않는다 — 30초가 지난 뒤 창으로 돌아오면 다시 읽고, 읽지 못하면 앞의 값을 두고 경고를 보인다.
- **관심 등록 후 재방문**(151-1, #151). 계정·시장 쌍의 **첫** 관심 등록(`market_watch_events`의 그 쌍의 첫 `watch` — 해제 뒤 다시 등록해도 새 출발이 아니다)이 그 주인 쌍(대상 쌍)과, 그 가운데 등록한 한국 날짜 D의 다음 날부터 D+7까지 그 시장 상세의 방문 기록이 있는 쌍(재방문 쌍). 등록한 날의 조회는 세지 않고(95-12), 알림 링크로 연 것도 세며, 그 사이에 해제해도 센다. 첫 등록 때 관리자였던 쌍은 빠진다. 관심 등록은 로그인만 확인하므로 온보딩 전 계정의 등록도 대상 쌍에 들지만, 방문은 온보딩 뒤에만 남는다.
- **결과 조회**(151-2, #151). 잠정 결과가 처음 공개된(판정 버전 1의 `published_at`) 주의 시장에서 체결한 적이 있는 사람 계정의 계정·시장 쌍(대상 쌍 — 다 판 계정 포함, 그 시장의 체결이 모두 비정상 표시된 계정은 빠지고 공개 때 관리자였던 계정도 빠진다)과, 그 가운데 공개한 한국 날짜 D부터 D+7까지 그 시장 상세의 방문 기록이 있는 쌍(조회한 쌍). 잠정·최종을 나누지 않고 VOID도 넣는다. 정정·판정 오류 사건·보상은 새 출발이 아니고, 그 알림 링크로 연 상세는 기간 안이면 센다.
- **방문 기록**(151-3·151-4, ADR-0167 결정 6). 로그인하고 온보딩을 마친 회원이 공개 시장의 **상세**를 열면 웹이 `POST /api/v1/me/market-visits`를 한 번 보내고, 서버가 계정·시장·한국 날짜(DB 시계)의 한 행을 남긴다(같은 날 같은 시장은 한 행). 관리자(부여·회수 기록상 그때 관리자)와 운영 마켓메이커는 남지 않고 답은 똑같이 204다. 비로그인, 분쟁 화면·MY 이력·알림 목록·보유는 남지 않는다. 처리방침 고지가 근거이고 동의나 끄기가 없다 — 배포하면 바로 켜진다. 방문 행을 보이는 화면·답·내보내기는 관리자에게도 없다.
- **두 방문 표의 '진행 중'·'자료 없음'.** 관찰 기간이 한국 날짜라(재방문 D+1\~D+7, 결과 조회 D\~D+7) 마지막 창 날짜가 끝날 때까지 — 역시 최근 두 주가 '진행 중'이다. 방문 기록을 모으기 시작한 때(`market_visit_collection.started_at` — 마이그레이션 0082가 적용될 때 남긴 시각)가 가장 이른 계정보다 늦으면 그보다 앞서 시작한 주(배포한 주 포함)는 두 표에서 '자료 없음'이다. '방문 기록 보존기간'의 처리가 방문을 지운 날짜(처리 기록의 실행 시각 − 기간의 한국 날짜)가 관찰 기간에 걸린 주도 '자료 없음'이다 — 재방문은 그 주의 월요일 다음 날, 결과 조회는 그 주의 월요일이 그 날짜 이전이면.
- **보존기간.** `retention.market_visits`(방문 기록 보존기간, docs/SETTINGS.md)는 값 없이 등록되어 있고, 출시 값은 84일이다(#137 오너 답 2, ADR-0176 — SETTINGS.md '출시 값 기록 표'). 관리자 둘이 `/admin/settings`에서 그 값을 '승인됨'으로 넣기 전에는 워커가 지우지 않는다. 승인되면 매일 04:30 KST의 처리가 모든 계정의 방문 기록을 조회한 한국 날짜의 0시부터 그 기간이 지난 것을 지우고(날짜 X의 방문은 X + 기간 날의 실행이), 그 기록(종류 '방문 기록', `market_visits`)을 `/admin/retention`에 남긴다. 탈퇴는 방문 기록을 지우지 않는다(151-5). 기간이 짧으면 지난 주들이 '자료 없음'이 된다: 12주가 어느 요일에나 모두 보이려면 재방문 83일·결과 조회 84일 이상, 13일·14일 이하면 가장 최근의 끝난 주도 늘 '자료 없음'이다(20일·21일 이상이면 늘 보인다).

**수집 항목(#137이 처리방침에 쓸 목록, ADR-0170 결과 6).**

- 표 `market_visits`: 계정(회원 식별자 `user_id`), 시장(`market_id`), 조회한 한국 날짜(`visit_date`). 이것뿐이다.
- 언제: 시장 상세 화면을 열었을 때만, 로그인하고 온보딩을 마친 지표 대상 계정만(관리자 — 부여·회수 기록 기준 — 와 운영 마켓메이커 제외). 같은 날 같은 시장은 한 행.
- 남기지 않는 것: 조회 시각, IP, 기기·브라우저 정보, 유입 경로, 쿠키·익명 식별자, 외부 분석 서비스, 비로그인 방문, 다른 화면(분쟁 화면·MY 이력·알림 목록·보유).
- 근거: 처리방침 고지(별도 동의·끄기 없음, 151-4). #151 배포와 함께 켜진다.
- 보존: '방문 기록 보존기간'(조회한 한국 날짜의 0시부터, 모든 계정 — 탈퇴 뒤에도 그 기간까지 계정에 이어 남는다, 151-5). 값을 넣고 승인하기 전에는 지우지 않는다.
- 쓰임: 관측 지표(관심 등록 후 재방문·결과 조회)의 주별 수만. 개인화·점수·순위·Coin 보상에 쓰지 않는다.
- 표 `market_visit_collection`: 기록을 모으기 시작한 시각 한 행. 개인정보가 아니다.
- 요청 기록: API 요청 기록은 모든 요청에 방법·경로·IP·시각을 남긴다 — 방문 기록 쓰기(`POST /me/market-visits`)도 같고, 시장은 본문에 실어 기록에 남지 않는다.

**확인(읽기만).** 권한 기록 없이 관리자인 계정과 첫 기록이 회수인 계정 — 그 계정의 기록 전 활동은 지표에 회원으로 들어간다(96-10):

```sql
SELECT count(*) FROM profiles p
WHERE p.role = 'admin' AND NOT EXISTS (
  SELECT 1 FROM admin_actions a
  WHERE a.target_type = 'user' AND a.target_id = p.user_id
    AND a.type IN ('admin_grant', 'admin_revoke'));

SELECT count(DISTINCT a.target_id) FROM admin_actions a
WHERE a.type = 'admin_revoke' AND a.target_type = 'user' AND NOT EXISTS (
  SELECT 1 FROM admin_actions g
  WHERE g.type = 'admin_grant' AND g.target_type = 'user'
    AND g.target_id = a.target_id AND g.created_at < a.created_at);
```

방문 기록을 모으기 시작한 때 — 배포 직후 한 번, Deploy 실행의 'Deploy over SSM' 단계 안의 시각인지 본다(그 시각이 든 주까지가 두 방문 표에서 '자료 없음'이다). 행이 없으면(DB를 비운 뒤) 수집 시작의 자르기가 없다:

```sql
SELECT started_at FROM market_visit_collection;
```

날짜마다의 방문 행 수(수만 — 계정·시장을 보지 않는다):

```sql
SELECT visit_date, count(*) FROM market_visits GROUP BY 1 ORDER BY 1 DESC LIMIT 14;
```

정산 기록 없이 지급 완료된 체결 있는 시장(0064 전 — 그 주들은 이미 '자료 없음'이다, 96-11. 정산 전에 모두 다 판 시장도 여기에 나온다):

```sql
SELECT m.id, m.settled_at FROM markets m
WHERE m.status = 'settled'
  AND EXISTS (SELECT 1 FROM fills f WHERE f.market_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM position_settlements ps WHERE ps.market_id = m.id)
ORDER BY m.settled_at;
```

## 고객센터 메일함 (Google Workspace, ADR-0182)

고객센터 주소(사업자 정보의 `email` — 개인정보 보호책임자와 같은 한 주소, 133-5)의 메일은 Google Workspace가 직접 받고, 운영자는 그 메일함에서 회신을 보낸다(오너 답 137-11). Cloudflare에 Google의 MX(`smtp.google.com`)·SPF·DKIM을 넣고 다른 메일함으로 전달만 하지 않는다 — 번호 변경과 제재 이의가 받은 메일함 맨 위의 `Authentication-Results`를 본다(133-47, 위 [회원의 휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)). Google Workspace는 메일을 대한민국 밖에서 보관·처리하므로 처리방침이 위탁(제6조)과 국외 이전(제7조 — 근거·항목·국가·시기와 방법·이전받는 자·목적·기간·거부)을 적는다. 이 절의 설정이 방침의 문장을 참으로 만든다. 다르게 두려면 방침을 먼저 개정한다(새 판 — 아래 [출시 운영](#출시-운영-133-adr-0171)의 '개정과 판').

**메일함을 만들 때(사업자 정보 PR — MX를 바꾸기 전, 137-9).** 아래를 모두 마친 뒤 MX를 바꾸고, 고른 값은 이 절의 '고른 값'에 적는다(ADR-0182 결과 5).

1. **계약 주체.** 청구지(리셀러를 거치면 리셀러의 청구지)가 대한민국이고, 청구서나 Admin 콘솔에 나오는 계약 주체가 Google Asia Pacific Pte. Ltd. — 방침 제6조·제7조의 수탁자이자 이전받는 자 — 인지 본다. 다르면 MX를 바꾸기 전에 그 이름으로 방침의 새 판을 먼저 낸다. 리셀러에게 계정 접근을 허용하지 않는다 — 허용하면 리셀러가 수탁자로 하나 더 생기므로, 열기 전에 방침의 새 판을 먼저 낸다.
2. **계약.** Admin 콘솔의 Account › Account settings › Legal and compliance에서 Cloud Data Processing Addendum(CDPA)을 받아들인다 — 방침 위탁 조의 '「개인정보 보호법」 제26조에 따라 … 문서로 정하고' 문단이 말하는 문서다.
3. **버전과 데이터 리전.** Business Starter에는 데이터 리전이 없다. 리전은 저장된 데이터에만 적용되므로 무엇을 골라도 방침의 국가 목록은 그대로다.
4. **자동 삭제.** Gmail의 자동 삭제를 1,095일로 켜고 '영구 삭제'(휴지통을 거치지 않는다)를 고른다. '처리 중' 라벨을 만들어 자동 삭제에서 뺀다. Google의 안내에 없는 둘을 시험 메일로 확인한다. (1) 보낸 메일(회신)에도 적용되는가 — 적용되지 않으면 보낸 메일을 지우는 차례(Vault — 버전에 따라 없다 — 나 손으로 매달 한 번)를 이 절에 더한다. (2) 운영자가 단 라벨(제재 이의의 `user_id`·`action_id`, 아래 [제재 이의 처리](#제재-이의-처리-45-14항)의 3)이 메일을 지운 뒤에도 남는가 — 남으면 빈 라벨을 지우는 차례를 더한다.
5. **지원 접근.** Google 지원 건에서 메일함 접근을 허용하지 않는다(ADR-0182 I-2). 방침 제7조가 '회사는 Google의 기술 지원에 메일함 접근을 허용하지 않으므로, 기술 지원만 맡는 재수탁자의 국가는 적지 않습니다'라고 적는다 — 기술 지원 재수탁자는 고객이 고를 때만 메일에 닿는다.
6. **`noreply` 주소로 온 답장.** 서비스가 Amazon SES로 보내는 `noreply@` 주소(`terraform/variables.tf`)로 온 답장을 Google이 어떻게 다루는지 본다 — 없는 받는 사람으로 거절하는지, 메일함에 넣는지. 메일함에 들어오면 그 메일도 방침 제2조의 고객센터 메일 행에 든다.
7. **메일함의 모양.** 위임한 사용자 메일함(보내는 이 이름 '고객센터' — 제재 이의 처리 6)이나 그룹의 공동 받은편지함 가운데 고르고, 제재 이의의 표시와 메모(3·7)를 남길 곳을 정한다 — Gmail에는 메일마다 메모를 다는 기능이 없다.
8. **발신 인증의 이름과 시각.** 받은 메일 한 통의 원본에서 맨 위 `Authentication-Results`의 authserv-id를 확인해 [회원의 휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항) 1단계의 자리에 적는다(ADR-0071 결과 5). Gmail 화면이 받은 시각을 어느 시간대로 보이는지도 본다(제재 이의 처리 3 — 한국 시간으로 견준다).

**고른 값.** 버전, 데이터 리전, 메일함의 모양, 재수탁자 알림을 받는 연락처 — 메일함을 만들 때 적는다.

**보관(오너 답 137-14).**

- **기간.** 같은 대화의 마지막 메일을 받거나 보낸 때부터 1,095일이다(방침 제2조의 고객센터 메일 행). 탈퇴한 회원의 메일과 그 보낸 주소도 이 기간까지 남는다 — 탈퇴로 지우지 않는다. 매일 처리(`retention.purge`)가 아니라 메일함의 자동 삭제가 지운다.
- **자동 삭제는 대화 단위다.** 메일의 나이는 Gmail이 받은 시각으로 세고, 대화 안에 남는 메일이 하나라도 있으면 그 대화의 메일은 모두 남는다. 지우는 일은 정해진 때에 돌아, 기간이 끝난 메일은 바로 지워지지 않고 다음에 돌 때 지워진다(Google은 그 간격을 적지 않는다). 설정을 바꾸면 반영까지 최대 24시간 걸린다. 정할 수 있는 가장 짧은 기간은 30일이다.
- **'처리 중' 라벨(ADR-0182 I-3).** 처리할 메일 — 문의, 개인정보 권리 요구, 휴대전화 번호 변경, 제재 이의, 판정 오류 제보, 조기 결과 제보, 권리침해 글의 숨김 요청 — 은 처음 읽을 때 그 대화에 '처리 중' 라벨을 단다. 처리가 끝나면 뗀다: 마지막 회신을 보낸 때이고, 회신 없이 그만두는 메일은 그만둔 때다(번호 변경 요청이 발신 인증을 통과하지 못했거나 보낸 주소가 어느 계정의 이메일도 아니어서 1단계에서 '여기서 그만둔다'인 때). 번호 변경은 바꿨거나 거절했다고 알린 때, 또는 마지막으로 보낸 확인 번호의 30분이 맞는 답 없이 지나 새 확인 번호를 보내지 않는 때다 — 셋째 번호면 거절이고, 그 전이라도 답이 없으면 그때 뗀다. 제재 이의는 6의 회신이나 2·3의 회신(확인되지 않은 메일의 한 문장이나 글, 받지 않는 것의 한 문장)을 보낸 때다. 조기 결과 제보는 확인 결과를 회신한 때다([조기 결과 제보](#조기-결과-제보-357-adr-0196)). 권리침해 글의 숨김 요청은 숨겼는지, 또는 찾지 못했거나 근거가 모자란 점을 회신한 때다(아래 [권리침해 글의 숨김 요청](#권리침해-글의-숨김-요청-357-adr-0196-adr-0200)의 2·4). 되물은 이의는 되묻는 글이 말한 때가 다시 온 메일 없이 지난 때다: 첫째 글이면 그 메일이 기한 안에 온 조치의 `deadline_kst` 가운데 가장 늦은 것이고, 늦은 되묻기(둘째 글)면 되묻는 메일을 보낸 때부터 3×24시간이다. 검토 중에 탈퇴한 회원의 이의는 결과를 반영하고 기록한 때다 — 그 회원에게는 답하지 않는다. 뗀 뒤에 그 대화에 다시 온 메일은 처음 읽을 때 다시 단다. 자동 삭제에서 빠진 라벨에는 끝이 없으므로, 처리가 멈추는 경로마다 떼는 때를 둔다(ADR-0182 I-3). 라벨이 붙은 동안은 기간이 지나도 지우지 않는다 — 방침의 '처리 중인 문의·요구와 제재 이의의 메일은 처리가 끝날 때까지 보관합니다'다. 뗀 대화는 마지막 메일부터 1,095일이 지나면 자동 삭제가 지운다.
- **손으로 지울 때**(이미 보낸 메일의 삭제 요구 — 아래 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)). 그 대화를 지우고 휴지통까지 비운다 — 휴지통에 두면 30일 더 남는다.
- **Google 쪽.** 메일함에서 지운 메일은 회사가 되살릴 수 없게 된 때부터 최대 180일 안에 Google의 시스템에서도 지워진다(CDPA §6.1 — 법령이 보관을 요구하면 예외). 방침 제7조와 파기 조가 그렇게 적는다.

**방침이 먼저다.**

- 자동 삭제의 기간이나 방식을 바꾸려면 방침을 먼저 개정한다(새 판 — 아래 '개정과 판').
- **이 메일함은 회신만 보낸다.** 보내는 것은 받은 메일에 답하는 메일과 그 처리에 딸린 메일 — 번호 변경의 확인 요청과 결과, 제재 이의의 되묻기와 회신, 전화로 받은 메일 삭제 요구의 확인 번호(아래 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)) — 뿐이다. 회사가 먼저 회원에게 보내는 메일 — 약관 제3조의 불리한 변경 안내, 제16조의 서비스 종료 안내, 마케팅 정보 — 은 이 메일함에서 보내지 않는다. 방침 제7조의 이전 시기는 받은 메일, 회신, 운영자의 표시·메모이고 거부 방법은 메일을 보내지 않고 답장하지 않는 것이라, 이 메일함에서 그런 메일을 보내면 회원이 거부할 수 없는 국외 이전이 된다. 그런 메일은 서비스의 발송(Amazon SES — 방침 위탁 표의 `{{hostingProvider}}` 행, 서울 리전)으로 보내며, 그 템플릿을 더하는 코드 PR이 필요하다(`apps/api/src/mail/templates.ts`). 이 메일함에서 보내려면 방침을 먼저 개정한다 — 제2조 고객센터 메일 행의 항목과 목적, 제7조의 이전하는 개인정보와 거부 문단이 그런 메일을 담지 않는다.
- **받는 메일의 TLS 준수 설정.** Gmail의 TLS 준수(Secure transport compliance) 설정을 받는 메일에 쓰지 않는다. 켜면 그 설정의 목록에 넣은 보낸 사람·도메인의 TLS가 아닌 연결을 거절하므로, 켜기 전에 방침 제7조의 '받는 메일의 암호화 여부는 보낸 사람의 메일 서버에 따릅니다'를 먼저 다시 본다(ADR-0182).
- **재수탁자 알림(CDPA §11.4).** Google은 새 재수탁자를 쓰기 30일 전에 그 이름·위치·업무를 알린다. 알림이 오면 국가와 업무를 본다: 방침 제7조의 국가 목록에 없는 나라에서 데이터센터 운영·서비스 유지보수·계정 침해와 남용의 검토처럼 회사가 고르지 않아도 메일에 닿는 업무를 맡으면, 그 재수탁자가 일을 시작하기 전에 방침의 새 판을 낸다 — 새 판의 7일 공지('변경' 조)가 알림의 30일 안에 들어간다. 목록 안의 나라이거나 기술 지원만 맡으면 새 판이 필요 없다 — 방침이 재수탁자를 유형으로 적고 수탁자 목록의 주소를 둔다.
- **데이터센터 목록.** 운영을 시작하는 데이터센터는 그 알림 밖일 수 있다. 건설 중인 데이터센터(인도·태국·오스트리아·노르웨이·스웨덴) 가운데 태국·오스트리아·노르웨이는 방침의 목록에 없다. 재수탁자 알림을 볼 때와 #149 점검 때 Google의 데이터센터 목록도 다시 본다.
- **계약 주체와 리셀러.** 계약 주체가 바뀌거나 리셀러에게 접근을 열려면 위 '메일함을 만들 때'의 1대로 새 판을 먼저 낸다.

## 고객센터 전화의 접수와 본인 확인 (ADR-0182)

처리방침은 국외 이전을 거부한 사람 — 고객센터 주소로 메일을 보내지 않는 사람 — 에게 고객센터 전화(바닥글의 사업자 정보 `phone`, 137-9의 값)를 창구로 둔다: 그 밖의 문의와 개인정보에 관한 권리 요구(이미 보낸 메일의 삭제 요구 포함)를 받는다(제7조, 오너 답 137-13). 권리 조(제9조)도 MY 설정 밖의 요구를 개인정보 보호책임자에게 이메일로 하거나 고객센터 전화로 할 수 있다고 적고, 휴대전화 번호는 고객센터 이메일로 요청해야만 바꿀 수 있다고 적는다. 전화는 관리자가 받는다([출시 운영](#출시-운영-133-adr-0171)의 운영 담당). 아래의 본인 확인과 기록의 방법은 이 PR이 고른 것이고 오너가 바꿀 수 있다(ADR-0182 I-9).

**받는 것과 받지 않는 것.**

- **전화로 받지 않는 것.** 휴대전화 번호 변경, 제재 이의, 위임장 제출은 메일로만 받는다 — 메일의 발신 인증이 본인 확인이다(137-13). 권리침해 글의 숨김 요청도 메일로만 받는다 — 약관 제14조 제7항이 고객센터 이메일로 받는다(357-6, 363-2, 아래 [권리침해 글의 숨김 요청](#권리침해-글의-숨김-요청-357-adr-0196-adr-0200)). 전화로 이 요청들을 받으면 고객센터 메일로만 받는다고 알린다.
- **그 자리에서 답하는 것.** 서비스와 정책에 관한 문의(환불정책 문의 포함)는 계정의 정보를 말하지 않는 한 본인 확인 없이 답한다. 거래 중 시장의 조기 결과 제보는 어느 시장인지와 출처를 듣고, 위 [조기 결과 제보](#조기-결과-제보-357-adr-0196)대로 출처를 확인하며 답은 그 통화에서 한다 — 제보한 사람은 적지 않는다. 결과 확정 뒤의 판정 오류 제보는 어느 시장인지와 근거를 듣고, 위 [판정 오류 사건과 보상](#판정-오류-사건과-보상-144-adr-0165-adr-0166)대로 근거를 확인해 사건으로 등록한다 — 제보한 사람은 적지 않는다.
- **본인 확인 뒤에 하는 것.** 그 계정에 관한 요구 — 개인정보의 열람, 정정·삭제, 처리정지, 동의 철회, 그 계정의 보상 문의, 그 회원이 보낸 메일의 삭제. MY 설정에서 할 수 있는 것(닉네임·이메일 주소·실명의 확인과 수정, 마케팅 수신, 탈퇴)은 그 화면을 안내한다.

**본인 확인 — 계정의 번호로 다시 걸기.** 걸려 온 전화의 발신 번호만으로는 본인으로 보지 않는다 — 발신 번호는 바꿔 보일 수 있다.

1. 요청과, 그 계정에서 본인확인한 휴대전화 번호를 듣고 통화를 끝낸다.
2. 셸(위 '회원의 휴대전화 번호 바꾸기'의 2단계)에서 psql(4단계)로 붙어 그 번호의 계정을 찾는다 — 읽기만 한다. 번호는 숫자만(하이픈 없이) 넣는다.

   ```sql
   \set caller_phone '01012345678'
   SELECT u.id, u.email
     FROM phone_verifications pv JOIN "user" u ON u.id = pv.user_id
     WHERE pv.phone = :'caller_phone';
   ```

3. 줄이 있으면 고객센터 전화에서 그 번호로 다시 건다. 그 전화를 받은 사람이 같은 요청을 말하면 그 계정(`id`)의 회원 본인의 요구로 본다. 받지 않으면 다시 걸 뿐, 요청의 내용을 음성 메시지나 문자로 남기지 않는다. 줄이 없으면 그 번호로 지금 본인확인한 계정이 없다. 탈퇴한 사람이면 남아 있는 본인확인 발송 기록(`phone_verification_codes` — 방침 제2조대로 탈퇴한 뒤에도 보존기간 동안 남는다)에서 그 번호로 확인을 마친 탈퇴한 계정을 찾는다 — 읽기만 한다.

   ```sql
   SELECT DISTINCT c.user_id, p.closed_at
     FROM phone_verification_codes c JOIN profiles p ON p.user_id = c.user_id
     WHERE c.phone = :'caller_phone' AND c.consumed_at IS NOT NULL AND p.closed_at IS NOT NULL;
   ```

   줄이 하나면 같은 방법으로 그 번호로 다시 걸어 확인하고, 확인되면 그 계정(`user_id`)에 남은 기록 — 본인확인 발송 기록, 동의 기록, 주문·원장처럼 방침 제2조가 탈퇴한 뒤에도 보관한다고 적은 것 — 의 열람·정정·삭제·처리정지 요구를 처리한다. 줄이 없거나 둘 이상이면 계정에 관한 요구는 처리하지 않고 그 까닭을 알린다. 어느 경우든 메일의 삭제는 아래 '이미 보낸 메일의 삭제'대로 한다.

4. 처리하고, 결과는 요구를 받은 날(첫 통화)부터 10일 안에 같은 번호로 다시 걸어 알린다 — 메일로 보내지 않는다(그 사람은 메일의 국외 이전을 거부했다). 알릴 것은 시행령이 정한 통지서의 내용이다: 열람은 열람할 개인정보(일부만이면 그 사유와 이의제기방법), 정정·삭제·처리정지는 조치한 사실이나 따르지 않은 사실과 그 이유·이의제기방법(시행령 제41조④⑤·제42조②·제43조③·제44조②). 연기하거나 거절할 때도 10일 안에 그 사유와 이의제기방법을 알린다. 그 자리에서 끝내지 못하면 10일 안의 다시 걸 때를 말해 두고 그때 다시 건다. 시행령은 이 알림을 보호위원회가 고시한 통지서로 하라고 적는다 — 메일을 거부한 사람에게는 이 다시 건 전화로만 통지서의 내용을 말로 알린다. 통지서 문서는 만들지도 보내지도 않고(우편·문자도 없다), 메일로도 보내지 않는다(오너 답 137-15, 아래 '결과를 전하는 방법').

**결과를 전하는 방법(137-15, ADR-0204).** 메일의 국외 이전을 거부한 사람에게 권리 요구의 결과를 전하는 길은 지금 절차의 전화뿐이다 — 계정에 관한 요구는 위 4처럼 본인확인한 번호로 다시 건 전화이고, 계정이 없는 사람의 메일 삭제는 아래 '이미 보낸 메일의 삭제'처럼 그 사람이 확인 번호를 말하러 다시 건 전화다(오너 답 137-15, ADR-0204 결정 2 — 두 전화는 ADR-0204 I-1). 이것이 시행령의 통지서 요건을 채우는지는 법률 검토를 하지 않아 확인되지 않았다(D11).

- **서면 통지를 바라는 요청.** 전화로 요구한 사람이 결과를 서면(통지서 문서)으로 받기를 바라면, 공개 출시(#338)를 기다리지 않고 결과를 전하는 방법을 오너에게 다시 여쭌다 — 한 건이면 된다. 그 질문에는 공개 출시 전에 다시 물을지도 함께 넣는다 — 그렇게 다시 여쭈었으면 아래 '공개 출시 때 목록 비우기'는 그때의 답을 따른다(ADR-0204 I-3). 여쭐 때 그 사람을 알아볼 것(이름·번호·요구의 내용)은 적지 않는다(아래 '적어 두지 않는다'). 다시 여쭌 답이 오기 전에도 10일의 기한은 그대로라, 그 사람에게도 결과는 이 절차의 전화로 알린다(오너 답 137-15, ADR-0204 결정 3 — 그동안의 전화와 적지 않는 것은 ADR-0204 I-2).
- **공개 출시 전.** 공개 출시(#338)를 정하거나 목록 비우기를 요청하기 전에도 다시 여쭌다 — 아래 [출시 운영](#출시-운영-133-adr-0171)의 '공개 출시 때 목록 비우기'(오너 답 137-15, ADR-0204 결정 3).
- **받지 않을 때(정해지지 않음).** 결과를 알리려고 다시 건 전화를 받지 않으면 다시 걸 뿐, 3처럼 음성 메시지나 문자를 남기지 않는다. 10일 안에 끝내 받지 않으면 이 방법으로는 기한 안에 결과를 전하지 못하고, 그때 할 일은 정해지지 않았다 — 오너 결정이 아니다(ADR-0204 결정 5). 그렇게 될 것 같으면 그때 오너에게 올린다(ADR-0204 I-4).

**이미 보낸 메일의 삭제.**

- **회원.** 메일함에서 보낸 주소나 받는 사람이 그 계정의 지금 이메일(2의 `email`)인 대화와, 그 회원의 `user_id`로 단 표시가 있는 대화(제재 이의 처리 3)를 찾아 지우고 휴지통까지 비운다(위 [고객센터 메일함](#고객센터-메일함-google-workspace-adr-0182)). 이전 이메일은 DB에 남지 않아(ADR-0023) 그 계정의 것인지 확인할 수 없다 — 이전 주소에서 보낸 메일은 아래 '계정이 없는 사람'대로 한다. 3에서 확인을 마친 탈퇴한 사람은 그 `user_id`로 단 표시가 있는 대화를 이렇게 지우고, 탈퇴 전의 주소에서 보낸 대화는 아래대로 한다(탈퇴한 계정의 이메일은 지워졌다).
- **계정이 없는 사람**(가입 전에 문의한 사람, 탈퇴한 사람)과 회원의 이전 주소. 전화만으로는 그 주소의 주인임을 확인할 수 없다 — 확인하지 않고는 지우지 않는다(「개인정보 보호법 시행령」 제46조①). 그 사람이 원하면, 그 사람이 말한 보낸 주소에서 온 대화가 메일함에 있을 때 그 대화의 회신으로 확인 번호만 적은 메일을 한 번 보낸다고 알린다 — 이 메일도 Google Workspace로 나간다고 먼저 알린다. 확인 번호는 보낸 그 메일에만 남고 다른 곳에 적지 않는다. 그 사람이 첫 통화부터 10일 안에 고객센터에 다시 전화해 그 번호를 말하면 그 주소에서 보낸 대화를 지우고 휴지통까지 비운 뒤 지웠다고 알린다. 10일 안에 말하지 않으면 보낸 확인 메일만 지우고 휴지통까지 비운다 — 그 메일이 대화의 보관 기간을 늘리지 않게 한다. 메일이 있는지와 그 내용은 전화로 알리지 않는다.
- **'처리 중'인 대화.** 처리를 기다리는 문의나 제재 이의의 대화를 지우면 그 처리도 끝난다 — 지우기 전에 그렇게 알린다. 받은 이의의 표시도 함께 사라지므로, 같은 조치에 다시 보낸 이의를 '이미 이의를 받았다'로 거르지 못한다.
- 지운 메일은 Google의 시스템에서도 최대 180일 안에 지워진다고 알린다(방침 제7조) — 삭제의 결과도 4처럼 10일 안에 알린다.

**적어 두지 않는다.** 전화로 받은 요구와 건 사람의 번호는 메일함·DB·다른 곳에 적지 않는다(위의 확인 번호 메일은 그 사람이 원해 보내는 회신이다) — 방침 제2조의 고객센터 전화 행대로 요구의 내용은 적지 않고, 메일함에 적으면 그것이 국외 이전이다. 처리가 끝나면 고객센터 전화기의 통화 기록에서 그 통화를 지운다 — 그 행의 '통화 기록은 … 처리가 끝나면 지웁니다'다. 전화 서비스(통신사나 인터넷 전화)가 회사를 위해 남기는 기록과, 그 서비스가 방침에 적을 수탁자인지는 번호를 받을 때(137-9) 본다 — 수탁자이면 `{{phone}}`을 채우기 전에 방침의 새 판으로 제6조에 더한다. `business-info.ts`를 채우는 것은 판을 만들지 않는다(ADR-0182 '확인하지 않은 것').

## 제재 이의 처리 (#45 14항)

회원은 운영자의 조치에 고객센터 이메일로만 이의를 낸다. 처리방침이 국외 이전을 거부한 사람에게 둔 고객센터 전화로도 받지 않는다 — 메일의 발신 인증이 본인 확인이다(오너 답 137-13, 위 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)). 앱에는 제재 이의를 받거나 기록하는 화면이 없다(ADR-0069 결정 2 #45 14항, 결정 4의 #186 행 — 시장 결과에 대한 판정 이의는 앱 안에서 받는다, 위 '판정 이의 처리'). 회원이 보는 안내는 조치·신고 내역(`/my/moderation`)의 '받은 조치' 맨 위에 한 번 있고 — 고객센터 이메일로 받는다, 어느 조치인지(조치의 종류, 조치한 때, 글이나 댓글이면 그 제목이나 첫 줄)를 적어 가입한 이메일로 보낸다, 조치마다 한 번·조치한 때부터 14일 안, 검토하는 동안 조치는 그대로, 결과는 이메일 — 취소되지 않은 조치의 카드마다 그 조치의 '이의 기한'(분까지 보이고, 그 분이 끝나면 '이의 기한이 지났습니다.'와 그 기한)이 있다. 카카오·네이버의 대체 주소 계정에게만 그 안내 아래에 '이의를 보내려면 MY 설정에서 이메일을 먼저 등록해 주세요.'와 MY 설정으로 가는 링크가 있다(오너 결정 2026-10-22 (2차) 3). MY 요약의 경고 띠, MY 요약·글쓰기 화면·MY 설정의 작성 제한 띠와 MY 요약·MY 설정의 계정 제한 띠(한 띠에 제한마다 제목·끝나는 때, 그 아래 링크 하나 — 계정 제한은 글쓰기 화면에 없다), 작성 제한·계정 제한 중의 거절(막힌 것과 끝나는 때·링크)과 MY '내 글'의 숨김 줄은 조치·신고 내역으로 잇기만 한다(ADR-0084, 오너 결정 2026-10-22·2026-10-23 답 6; ADR-0082; ADR-0085 7-10·7-11). 이메일 주소는 사업자 정보(`apps/web/src/legal/business-info.ts`의 `email`)이고 오너가 정할 때까지 회원에게 '미정'으로 보인다. 받기·검토·회신은 모두 앱 밖에서 한다. 보낸 사람의 계정과 그 회원이 받은 조치는 psql에서 읽기만 하고(2), 결과를 반영할 때만 관리자 화면(`/admin/moderation/…`)을 쓴다.

1. **대상.** 운영자의 모든 조치다 — 숨김·경고·닉네임 강제 변경·소개 비우기·프로필 이미지 삭제·작성 제한(#185)·계정 제한(#139). 계정 제한 중에도 받는다(#57 14항). 취소된 조치에는 이의할 것이 없다(회원의 카드에도 이의 기한이 없다). 작성 제한과 계정 제한은 기간이 지났거나 조기 해제·감경했어도 취소한 것이 아니라 그대로 조치다 — 조기 해제와 감경은 끝나는 때만 앞당기므로 이의 기한(조치한 때부터)은 그대로이고 회원의 카드에도 남는다(ADR-0082 7-3; 계정 제한은 다른 운영자가 승인한 변경으로, ADR-0085). 계정 제한의 '조치한 때'는 다른 운영자가 승인해 효력이 생긴 때다(ADR-0085 7-1) — 요청한 때가 아니고, 이의 기한도 그때부터다. 그래서 끝난 작성 제한·계정 제한에도 기한 안이면 이의를 받는다.
2. **보낸 사람.** 이의는 그 조치를 받은 회원 본인만 낸다 — 다른 회원이 받은 조치에는 이의를 낼 수 없다(#186의 수용 기준, N05 §5). 앱이 제재 이의를 받지 않으므로 이것은 이 절차로 지킨다(오너 결정 2026-10-22 답 5, ADR-0084).
   - 받는 메일: 그 계정의 지금 이메일(`user.email`)에서 보냈고 발신 인증을 통과한 메일만 이의로 받는다. 발신 인증은 [휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)의 1단계와 같은 판정이다 — 고객센터 메일함의 메일 서비스가 그 메일을 받으며 스스로 매긴 판정 하나(메일 원본 맨 위의 `Authentication-Results` 줄이나 그 서비스가 따로 보여 주는 판정)만 보고, 그 아래의 다른 `Authentication-Results`·`ARC-Authentication-Results` 줄은 보지 않는다. SPF와 DKIM이 모두 `pass`이고 그 도메인이 둘 다 보낸 주소(From)의 도메인과 같거나, DMARC가 `pass`(그 판정의 `header.from`이 보낸 주소의 도메인)이면 통과다. 어느 쪽도 아니면 확인되지 않은 메일이다.
   - 계정 찾기: 보낸 주소의 계정과 그 회원이 받은 조치를 psql에서 찾는다 — 읽기만 한다. [휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)의 2단계(셸)와 4단계(psql)로 붙어, 그 1단계의 계정 찾기처럼 보낸 주소를 `sender`에 넣고 아래를 돌린다. 계정의 이메일이 보낸 주소와 정확히 같은 계정만 나온다(계정의 이메일은 소문자로 저장되어 있어 보낸 주소를 소문자로 견준다). 줄이 없으면 그 주소는 어느 계정의 지금 이메일도 아니므로 확인되지 않은 메일이다. 줄이 있으면 `user_id`가 그 회원이고, 그 회원의 운영자 화면은 `/admin/moderation/users/<user_id>`다 — 결과를 반영할 조치가 거기에 있다. 줄마다 그 회원이 받은 조치 하나다(최신부터, 받은 조치가 없으면 `action_id`가 빈 줄 하나). `type`은 조치의 종류(`hide` 숨김, `warning` 경고, `nickname_reset` 닉네임 강제 변경, `bio_clear` 소개 비우기, `image_remove` 프로필 이미지 삭제, `writing_restriction` 작성 제한, `account_restriction` 계정 제한), `acted_kst`는 조치한 때(한국 시간, 초까지 — 계정 제한은 승인한 때), `deadline_kst`는 그 조치의 이의가 기한 안인 마지막 초 — 이의 기한(조치한 때 + 14×24시간)이 화면에 보이는 그 분의 끝(…:59, 한국 시간)이다(3). `cancelled`는 취소된 조치인지다 — 조기 해제하거나 감경한 작성 제한·계정 제한은 취소가 아니라 `f`다(1). `/admin/users`의 찾기로는 계정을 정하지 않는다 — 이메일·닉네임의 부분 일치라 다른 계정도 나오고, 한 번에 20개씩 최신 계정부터라 그 회원의 카드가 '더 보기' 뒤에 있을 수 있으며, 찾는 말은 100자까지라 그보다 긴 주소로는 찾지 못한다(ADR-0084 6-8).

     ```sql
     \set sender 'member@example.com'
     SELECT u.id AS user_id, a.id AS action_id, a.type,
         to_char(a.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI:SS') AS acted_kst,
         to_char((a.created_at + interval '336 hours') AT TIME ZONE 'Asia/Seoul',
           'YYYY-MM-DD HH24:MI') || ':59' AS deadline_kst,
         a.cancelled_at IS NOT NULL AS cancelled
       FROM "user" u LEFT JOIN moderation_actions a ON a.user_id = u.id
       WHERE u.email = lower(:'sender')
       ORDER BY a.created_at DESC, a.id DESC;
     ```

   - 카카오·네이버의 대체 주소: 카카오·네이버가 이메일을 주지 않은 계정의 `user.email`은 대체 주소(`…@noemail.buddha.local`)라 그 주소로는 메일을 보낼 수 없다. 그 회원은 MY 설정의 '계정'에서 실제 이메일을 먼저 등록하고(인증 메일의 링크를 누르면 그 계정의 이메일이 된다) 그 주소에서 보내야 한다 — 그 계정의 조치·신고 내역에만 안내 아래에 그렇게 하라는 줄('이의를 보내려면 MY 설정에서 이메일을 먼저 등록해 주세요.')과 MY 설정 링크가 있다(오너 결정 2026-10-22 (2차) 3). 그 전에 다른 주소에서 온 메일은 확인되지 않은 메일이다.
   - 탈퇴한 계정(#140): 탈퇴한 계정은 더 이의를 낼 수 없다 — 로그인하지 못하고, 그 계정의 이메일은 탈퇴 때 지워져 자리표시 주소(`closed_<계정 id>@noemail.buddha.local`)가 되었다(ADR-0086 결과 5). 그래서 탈퇴 전의 이메일로 온 메일에는 위의 계정 찾기에 탈퇴한 계정의 줄이 나오지 않고, 이 절차의 다른 경우처럼 다룬다: 줄이 없으면 아래의 확인되지 않은 메일이고, 같은 이메일로 다시 가입한 계정의 줄이 나오면 그 줄들은 새 계정이 받은 조치뿐이다 — 탈퇴한 계정이 받은 조치는 이의의 대상이 아니다. 탈퇴 전에 받아 검토하던 이의는 그대로 검토해 결과를 반영하고 기록하되(3의 메일함 표시, 취소면 5의 운영 기록의 사유 — ADR-0069 결정 4 #140 «처리 중인 신고·이의·제안 → 그대로 검토하고 기록 (본인은 볼 수 없음)»), 회신은 하지 않는다 — 이의 메일함에 그 메일의 보낸 주소가 남아 있어도 그 주소로 보내지 않는다(오너 결정 2026-10-24 «검토 중에 탈퇴한 회원의 이의 → 그대로 검토하고 기록하되 답하지 않음(이의 메일함에 주소가 남아도)», ADR-0086). 6의 받는 사람인 그 계정의 지금 이메일도 이제 자리표시 주소다.
   - 확인되지 않은 메일: 어느 계정의 지금 이메일도 아닌 주소에서 왔거나 발신 인증을 통과하지 못한 메일은 검토하지 않고, 어느 조치의 한 번도 쓰지 않는다 — 남이 먼저 보낸 메일이 회원의 하나뿐인 이의를 쓰지 않게 하고, 그 뒤에 본인이 지금 이메일에서 보낸 이의는 받는다. 회신은 계정이 있는지(그리고 조치가 있는지) 드러내지 않는 아래의 한 문장만이고, 계정이 있든 없든 어느 경우든 같다. 받는 사람은 그 메일의 보낸 주소(From)를 손으로 적은 것이다(답장 버튼의 `Reply-To`가 아니다). 글은 오너가 정한 것이다(오너 결정 2026-10-22 (2차) 1). 이 문장은 가입한 이메일이 아닌 주소에서 보낸 회원에게 무엇을 할지 알린다. 예외는 하나, 아래의 발신 인증에 계속 실패하는 가입한 이메일이다 — 그 글은 그 계정의 주소로만 간다.

     ```text
     이의는 가입한 이메일로 보낸 메일만 받습니다.
     ```

   - 가입한 이메일인데 발신 인증에 계속 실패하는 메일: 그 계정의 지금 이메일(2의 조회에 줄이 있는 주소)에서 왔는데 발신 인증을 통과하지 못한 메일도 확인되지 않은 메일이다. 위조일 수도 있고, 회원 본인의 메일이 그 메일 서비스나 도메인의 설정 탓에(예: DKIM·DMARC 없이 SPF만 있는 도메인, 전달 주소를 거친 메일) 통과하지 못한 것일 수도 있다 — 본인이라면 다시 보내도 같은 판정이다. 처음 온 그런 메일은 위의 한 문장을 받는다. 같은 주소에서 온 메일이 위의 한 문장을 받은 뒤에도 다시 발신 인증을 통과하지 못하면 — 계속 실패하면 — 그 메일에는 위의 한 문장 대신 아래의 글을 보낸다(글과 받는 사람은 오너 결정 2026-10-23 답 3, '계속'을 두 번째부터로 읽은 것은 이 절차의 선택이다 — ADR-0084 6-8). 받는 사람은 2의 조회로 정한 그 계정의 지금 이메일을 손으로 적은 것이다(6의 받는 사람과 같다 — 답장 버튼으로 정하지 않는다). 그 계정의 주소로만 가므로 보낸 사람이 남이어도 그 사람에게는 계정이 있는지 드러나지 않는다. 이 메일도 검토하지 않고 어느 조치의 한 번도 쓰지 않는다. 그 뒤 회원이 MY 설정에서 바꾼 이메일로 다시 보낸 메일은 새 이의로 2의 확인부터 보고, 기한 안인지는 3대로 그 메일이 메일함에 도착한 시각으로 본다. 처음 메일이 기한 안에 왔어도 위의 두 회신을 거치는 동안 기한이 지날 수 있다 — 그런 드문 경우에 그 메일을 되묻기의 3일(3)처럼 처음 메일의 도착 시각으로 볼지는 7대로 판단한다(오너 결정 2026-10-23 (3차)). 같은 주소에서 앞서 온 메일이 위의 한 문장을 받았는지는 메일함에서 그 보낸 주소로 찾는다 — 그 주소의 발신 인증에 관한 것이라서다(받은 이의는 보낸 주소로 찾지 않는다, 3). 글은 오너가 정한 것이다.

     ```text
     이 주소에서 온 메일은 보낸 사람을 확인할 수 없습니다. MY 설정에서 다른 이메일로 바꾼 뒤 그 주소로 보내 주세요.
     ```

3. **기한과 횟수.** 조치마다 한 번, 조치한 때부터 14×24시간 안이다(`APPEAL_WINDOW_DAYS`). 이의가 기한 안인지는 고객센터 메일함이 그 메일을 받은 시각으로 본다(오너 결정 2026-10-22 답 10) — 메일 서비스가 받은 때로 보여 주는 시각이고, 보낸 쪽이 적는 `Date` 머리가 아니다. 메일함의 시각이 한국 시간이 아니면 한국 시간으로 바꿔 견준다.
   - 어느 조치인지: 회원이 적은 종류와 조치한 때, 글이나 댓글이면 그 제목이나 첫 줄로 찾는다(회원의 안내가 그렇게 적으라고 한다, 오너 결정 2026-10-22 답 6·2026-10-23 답 1). 종류와 조치한 때는 2의 조회에서 보고, 제목이나 첫 줄은 그 회원의 운영자 화면에서 그 조치의 카드의 '글'·'댓글' 링크로 가는 화면에서 본다 — 회원의 카드는 글의 제목(없으면 본문의 첫 줄)이나 댓글의 첫 줄을 보이고, 그 뒤 회원이 지운 글·댓글이면 '삭제한 글'·'삭제한 댓글'이라 제목이나 첫 줄이 없다. 회원이 적는 조치한 때는 회원의 카드에 보인 것이라 회원이 MY 설정에서 고른 시간대(고르지 않았으면 그 브라우저의 시간대)의 시각이고, 그 시간대가 한국 시간(Asia/Seoul)이 아니면 시각 뒤에 그 순간의 UTC와의 차이가 '(GMT-4)'처럼 붙는다. 2의 조회와 관리자 화면은 한국 시간이고 회원의 시간대를 보이지 않으므로, 차이가 붙은 시각은 한국 시간으로 바꿔 견준다 — '2026. 10. 21. 오전 2:00 (GMT-4)'는 한국 시간 2026-10-21 15:00이다. 차이가 붙지 않은 시각은 한국 시간으로 본 회원의 것이거나 회원이 차이를 빼고 옮긴 것이다. 한 메일이 조치 여럿을 따로 적었으면 회원이 적은 것을 조치마다 따로 보고, 그 하나하나가 따로 된 이의다 — 조치마다 한 번이라서다(ADR-0084 6-8 — 드문 경우는 7). 맞는 조치는 회원이 그 이의에 적은 것 — 종류, 조치한 때, 글이나 댓글이면 그 제목이나 첫 줄 — 에 모두 맞는 조치다(종류와 제목이나 첫 줄이 맞아도 조치한 때가 맞지 않으면 맞지 않는다, ADR-0084 6-8 — 드문 경우는 7). 회원이 적은 것에 맞는 조치가 하나가 아니면 어느 조치인지 정할 수 없는 이의다(아래의 되묻기 — 되물은 뒤 다시 온 이의가 되묻는 글이 적으라고 한 것을 모두 적고도 여러 조치에 맞으면 함께 받는다). 한 메일의 이의 가운데 일부만 정해지면 정해진 이의는 아래대로 받거나 받지 않고, 정할 수 없는 이의만 되묻는다. 화면의 시각은 분까지라, 그 회원의 운영자 화면에서는 같은 종류와 `acted_kst`의 분까지의 시각('조치한 운영자' 줄의 운영자 닉네임 뒤)으로 그 조치의 카드를 찾는다.
   - 되묻기: 어느 조치인지 정할 수 없는 이의는 검토하지 않고 아래의 두 글 가운데 하나로 되묻는다(오너 결정 2026-10-22 (2차) 2, 글은 오너 결정 2026-10-23 답 1과 2026-10-23 (2차) 답 1). 되묻는 것은 그 조치의 한 번을 쓰지 않는다 — 회원은 글이 말하는 때(그 조치의 기한이나 3일) 안에 다시 보내야 하고, 다시 온 메일은 새 이의로 2의 확인부터 본다. 받는 사람은 6의 받는 사람과 같다. 되물을 때 그 메일에 2의 조회의 `user_id`와 '되물음'을 함께 적은 표시(받은 이의의 표시처럼 메일함에서 찾을 수 있는 것)를 단다 — 다시 온 메일이 그 회원에게 되물은 것에 대한 것인지를 보낸 주소가 아니라 `user_id`로 찾게 하는 것이다(아래 '받지 않는 것'의 표시와 같은 까닭, ADR-0084 6-8). 이 표시에는 `action_id`가 없어 받은 이의로 세지 않는다.

     글은 보통 첫째 것이다. 늦은 되묻기 — 되묻는 메일을 보내는 때에 기한까지 3×24시간보다 적게 남았거나 기한이 지난 되묻기 — 에는 끝이 '3일 안에'인 둘째 것이다(오너 결정 2026-10-23 (2차) 답 1). 어느 조치인지 모르므로 그 기한은 되묻기를 받은 메일이 기한 안에 온 그 회원의 조치 — 2의 조회에서 취소되지 않았고, 그 메일이 온 때까지 받았으며(`acted_kst`가 그 메일이 도착한 시각과 같거나 앞), `deadline_kst`가 그 메일이 그 조치에 기한을 보는 시각(첫 메일이면 그 메일이 도착한 시각, 아래)과 같거나 뒤인 조치 — 마다의 기한이고, 그 가운데 하나라도 `deadline_kst`가 되묻는 메일을 보내는 때부터 3×24시간 뒤보다 앞이면 늦은 되묻기다(ADR-0084 6-8 — 드문 경우는 7). 그 메일이 온 뒤에 받은 조치는 그 메일이 말할 수 없었으므로 넣지 않는다. 그런 조치가 없으면 — 그 메일이 모든 조치에 이미 늦었거나, 기한 안에 온 조치마다 3×24시간 이상 남았으면 — 첫째 글이다.

     ```text
     어느 조치인지(조치의 종류, 조치한 때, 글이나 댓글이면 그 제목이나 첫 줄)를 적어 그 조치의 이의 기한 안에 다시 보내 주세요.
     ```

     ```text
     어느 조치인지(조치의 종류, 조치한 때, 글이나 댓글이면 그 제목이나 첫 줄)를 적어 3일 안에 다시 보내 주세요.
     ```

     다시 온 메일이 기한 안인지는 그 메일이 메일함에 도착한 시각으로 본다. 다만 늦은 되묻기를 보낸 때부터 3×24시간 안에 도착한 메일은 첫 메일 — 그 되묻기를 받은 메일 — 이 메일함에 도착한 시각으로 본다(3일은 오너 결정 2026-10-23 답 2, 3×24시간과 늦은 되묻기는 오너 결정 2026-10-23 (2차) 답 1). 둘째 글의 '3일'이 이것이다 — 운영자가 기한 무렵이나 기한이 지난 뒤에 되물어도 회원이 제때 보낸 이의를 잃지 않게 하는 것이다. 첫째 글로 되물었으면 그 메일이 기한 안에 온 조치마다 3×24시간 이상 남았으므로, 3×24시간 안에 다시 온 메일은 그 메일이 도착한 시각으로도 기한 안이다. 되묻는 메일을 보낸 때는 보낸 메일함에 남은 그 메일의 시각이고, 한국 시간으로 바꿔 `deadline_kst`와 다시 온 메일의 도착 시각에 견준다. 첫 메일의 도착 시각으로 보는 것은 되묻기 하나에 다시 온 이의 하나다 — 그 3×24시간 안에 다시 온 메일 가운데 2의 확인을 마치고 맞는 조치가 정해진 첫 이의(한 메일이 조치 여럿을 따로 적었으면 그 가운데 먼저 적은 것)의 그 조치(그 이의가 여러 조치에 맞으면 그 모두, 아래)뿐이고, 한 번 더 되물은 것(아래)도 같은 첫 메일의 되묻기로 센다. 그 조치도 첫 메일이 온 때까지 받은 것(`acted_kst`가 첫 메일의 도착 시각과 같거나 앞)이어야 한다 — 그 뒤에 받은 조치는 첫 메일이 말할 수 없었으므로 첫 메일의 도착 시각을 받지 않고 그 조치를 말한 메일이 도착한 시각으로 본다(한 번 더 되물은 뒤는 아래, ADR-0084 6-8 — 드문 경우는 7). 2의 확인을 마치지 못한 메일(확인되지 않은 메일)은 그것을 쓰지 않으므로, 회원은 3×24시간 안에 지금 이메일에서 다시 보낼 수 있다. 같은 메일이나 그 뒤의 메일이 말하는 다른 조치는 그 메일이 도착한 시각으로 본다. 늦은 되묻기로 — 첫 메일의 도착 시각이나, 한 번 더 되물었으면 그 메일이 기한을 보는 시각(아래)으로 — 다시 온 메일을 보았으면 첫 메일의 '되물음'의 표시에 '3일 씀'을 더해 다른 운영자도 알게 한다 — `action_id`는 적지 않는다. 처음 되묻기는 늦지 않았고 한 번 더 되묻기만 늦어 한 번 더 되물은 메일이 도착한 시각으로 본 것도 그렇다 — 그 시각도 다시 온 메일의 것이 아니라 늦은 되묻기가 준 것이다. 되묻기 하나에 다시 온 이의가 여럿인 것 — 한 메일이 따로 적은 조치 여럿이나 메일 여럿 — 은 드문 경우라 7대로 판단한다(이 절차의 읽기로는 위대로 이의 하나, 곧 먼저 적은 조치 하나이고 그 이의가 여러 조치에 맞을 때만 그 모두다, ADR-0084 6-8). 되묻는 두 글은 기한을 적지 않는다 — 어느 조치인지 모르니 어느 기한인지도 모르고, 회원은 그 조치의 카드에서 본다.

     되물은 뒤 다시 온 이의가 되묻는 글이 적으라고 한 것 — 종류, 조치한 때, 글이나 댓글이면 그 제목이나 첫 줄(회원의 카드에 '삭제한 글'·'삭제한 댓글'뿐이면 그것) — 을 모두 적고도 여러 조치에 맞으면 — 같은 종류의 조치를 같은 분에 여럿 받았고 그 제목이나 첫 줄도 같은 경우(다른 글이어도 제목이 같을 수 있다)처럼 — 맞는 조치 모두를 한 이의로 함께 받아 검토하고, 맞는 조치마다 그 한 번을 쓴다(오너 결정 2026-10-23 (2차) 답 2). 적으라고 한 것 가운데 무엇을 빼고 적어 여러 조치에 맞으면 — '숨김 조치에 이의합니다'처럼 — 함께 받지 않고 하나도 맞지 않는 것처럼 한 번 더 되묻는다 — 함께 받으면 회원이 말하지 않은 조치의 한 번까지 쓰고, 되묻는 것은 어느 조치의 한 번도 쓰지 않는다(ADR-0084 6-8 — 드문 경우는 7). 아래 '받지 않는 것'은 맞는 조치마다 보고, 받는 조치마다 받은 이의의 표시를 단다. 모두 받지 않는 것이고 그 까닭이 같으면 그 까닭의 한 문장만 회신한다. 까닭이 조치마다 다르면 — 하나는 취소되었고 다른 하나는 기한이 지난 것처럼 — 어느 까닭을 회신할지는 드문 경우라 7대로 판단한다(이 절차의 읽기로는 아래 차례의 앞의 것 하나다 — 그 차례는 오너가 한 조치의 까닭 여럿에 정한 것이라, 함께 맞은 다른 조치의 카드와는 다를 수 있다). 서 있는 조치와 함께 맞은 취소된 조치를 맞는 조치로 셀지도 7대로 판단한다(이 절차의 읽기로는 센다). 일부만 받지 않는 것이면 받는 조치만 검토하고, 6의 회신은 그 이의에 하나로 받은 조치마다 결과를 적는다 — 받지 않은 조치의 까닭을 그 회신에 함께 적을지도 7대로 판단한다(이 절차의 읽기로는 적지 않는다). 다시 온 메일에 맞는 조치가 하나도 없으면 — 회원이 차이('(GMT…)')를 빼고 옮긴 시각이 어느 조치와도 맞지 않는 경우처럼 — 한 번 더 되묻는다(같은 답 2). 그 글도 그때 늦은 되묻기인지로 고르고, 그 되묻기 뒤 3×24시간 안에 다시 온 메일도 위대로 본다 — 한 번 더 되물은 메일이 그 조치에 기한을 보는 시각은, 그 메일이 앞의 늦은 되묻기 뒤 3×24시간 안에 왔고 그 조치가 첫 메일이 온 때까지 받은 것이면 첫 메일의 도착 시각이고, 아니면 그 메일이 도착한 시각이다(ADR-0084 6-8 — 드문 경우는 7). 한 번 더 되물은 뒤에도 맞는 조치가 없으면 다시 되묻지 않고 7대로 판단한다.

   - 기한: 회원에게 보인 기한의 그 분이 끝날 때(…:59)까지 메일함에 도착한 메일은 기한 안이다(오너 결정 2026-10-23 답 5). 그 마지막 초가 2의 조회에서 그 조치의 `deadline_kst`(한국 시간)다 — 받은 시각이 `deadline_kst`와 같거나 앞이면 기한 안이고, 뒤면 지났다(늦은 되묻기 뒤 3×24시간 안에 다시 온 메일은 위의 되묻기대로 첫 메일의 도착 시각으로 본다 — 되묻기 하나에 다시 온 이의 하나이고, 첫 메일이 온 때까지 받은 조치에만이다. 2의 발신 인증에 계속 실패한 가입한 이메일의 회원이 바꾼 이메일로 다시 보낸 메일은 그 메일의 도착 시각으로 보고, 두 회신을 거치는 동안 기한이 지났으면 7대로 판단한다). 메일함이 받은 시각을 분까지만 보이면 그 분이 `deadline_kst`의 분과 같거나 앞이면 기한 안이다(초까지 볼 것이 없다). 관리자 화면의 시각('조치한 운영자' 줄의 운영자 닉네임 뒤 시각, '조치 취소' 창 맨 위의 조치 줄 — 종류 · 닉네임 · 시각 — 의 시각)과 회원의 카드('조치한 때'·'이의 기한')는 분까지만 보이고 초를 버리므로, 기한은 화면의 시각에 손으로 14일을 더하지 않고 `deadline_kst`로 본다. 회원의 카드도 그 분이 끝날 때 '이의 기한이 지났습니다.'로 바뀐다.
   - 받지 않는 것: 어느 조치인지 정해진 이의라도 취소된 조치(`cancelled` = `t`)이거나, 기한이 지났거나, 그 조치에 이미 이의를 받았으면 받지 않고, 그 까닭을 아래의 한 문장으로 회신한다(오너 결정 2026-10-22 (2차) 2). 한 조치가 여럿에 해당하면 이 차례에서 앞의 것 하나다 — 그 조치의 카드가 보이는 것(취소된 조치에는 '취소됨'이 있고 이의 기한이 없다, 기한이 지난 조치에는 '이의 기한이 지났습니다.')과 맞춘 차례다(함께 맞은 조치마다 까닭이 다른 것은 위의 되묻기와 7). 세 문장과 이 차례는 오너가 정한 것이다(오너 결정 2026-10-23 답 1). 앱은 이의를 세지 않으므로 그 조치에 이미 이의를 받았는지는 고객센터 메일함에서 본다 — 받은 이의, 곧 2의 확인을 마치고 어느 조치인지 정해졌으며 그 조치가 취소되지 않았고 기한 안이라 4의 검토로 넘긴 이의만 센다. 되물은 뒤 다시 온 이의를 여러 조치에 함께 받았으면 받은 조치마다 센다(위의 되묻기). 확인되지 않은 메일(2), 되물은 메일(위), 여기서 받지 않은 메일은 세지 않는다. 받은 이의는 메일함에 표시해 둔다. 이의를 받아 4의 검토로 넘길 때, 검토를 시작하기 전에 그 메일에 2의 조회의 `user_id`와 `action_id`를 함께 적은 표시(메일 서비스의 라벨이나 메모처럼 메일함에서 찾을 수 있는 것)를 단다 — 여러 조치에 함께 받았으면 조치마다 단다. 새 이의를 받기 전에는 그 메일의 2의 조회로 정한 `user_id`와 `action_id`로 메일함에서 그 표시를 찾는다 — 보낸 주소로 찾지 않는다. 계정의 이메일은 MY 설정에서 바뀌고(ADR-0023) DB에 이전 주소가 남지 않아서, 같은 회원이 다른 주소에서 같은 조치에 다시 보낼 수 있다. 표시가 있으면 6의 회신이 아직 없어도 받은 이의다 — 다른 운영자가 검토하고 있는 이의도 그렇게 보인다. 이 표시와 찾기는 오너가 정한 것이다(오너 결정 2026-10-23 답 4). 받는 사람은 6의 받는 사람과 같다. 기한이 지난 것의 글은 회원의 카드의 문장 그대로다.

     ```text
     이 조치는 이미 취소되었습니다.
     ```

     ```text
     이의 기한이 지났습니다.
     ```

     ```text
     이 조치에는 이미 이의를 받았습니다.
     ```

4. **검토.** 원 조치를 한 운영자도 검토할 수 있다(«같은 운영자도 가능»). 검토하는 동안 조치는 그대로 둔다 — 멈추거나 미리 취소하지 않는다. 운영자 자신에 관한 조치는 다른 운영자가 처리한다(앱도 자기에 관한 조치의 취소를 거절한다, ADR-0081). 검토하며 보는 것 가운데 신고자와 신고의 설명(`/admin/reports`), 운영 기록의 사유는 회원에게 보이지 않는 것이다 — 6의 회신에 옮기지 않는다.
5. **결과와 반영.** 결과는 유지·취소·감경이다.
   - 유지: 앱에서 바꾸는 것이 없다.
   - 취소: 그 조치의 '조치 취소'(대상 화면·회원 화면·조치 기록)를 쓰고, 운영 기록의 사유(회원에게는 보이지 않는다)에 이의를 받아들였음을 적는다. 숨긴 글·댓글은 다시 보이고 경고의 띠는 사라진다. 프로필 항목은 되살리지 않는다(#37 10항 — 회원이 다시 설정한다). 작성 제한을 취소하면 곧바로 풀리고 회원의 카드에는 끝나는 때 없이 '취소됨'과 취소한 때만 남는다 — 이미 끝난(기간이 지났거나 조기 해제한) 작성 제한도 취소할 수 있다(ADR-0082 7-15). 계정 제한(`account_restriction`)은 '조치 취소'가 받지 않으므로(`approval_required`) 회원 화면(`/admin/moderation/users/<user_id>`)의 그 조치 줄의 '취소 요청'을 쓰고, 요청의 사유(운영 기록, 회원에게는 보이지 않는다)에 이의를 받아들였음을 적는다. 다른 운영자가 '계정 제한 요청'(`/admin/moderation/account-restriction-requests`)이나 그 회원 화면에서 승인하면 그때 곧바로 풀리고 회원의 카드는 작성 제한의 취소와 같다 — 승인 전에는 바뀐 것이 없다. 이미 끝난 계정 제한도 취소를 요청할 수 있다(ADR-0056 결정 1-7, ADR-0085 7-4). 계정 제한을 승인할 때 취소된 대기 주문은 그 제한을 취소·감경·조기 해제해도 되살리지 않는다(위 '주문 취소').
   - 감경: 제한의 끝나는 시각을 앞당기는 것(무기한을 기간제로 바꾸는 것 포함)이라 작성 제한·계정 제한에만 있다. 작성 제한(`writing_restriction`)은 그 회원의 운영자 화면(`/admin/moderation/users/<user_id>`)의 그 조치 줄에서 서 있는 동안 '감경'(지금 끝보다 앞이고 아직 오지 않은 때로)이나, 지금 끝내려면 '조기 해제'를 쓴다 — 둘 다 운영 기록의 사유(회원에게는 보이지 않는다)에 이의를 받아들였음을 적는다. 회원의 조치·신고 내역에는 '감경됨'·'조기 해제됨'과 바뀐 끝, '원래 끝나는 때'가 보이고 이의 기한 줄은 그대로다(ADR-0082). 계정 제한(`account_restriction`)은 그 줄의 '감경 요청'(서 있는 동안, 지금 끝보다 앞이고 아직 오지 않은 때로)이나 '조기 해제 요청'을 쓰고 요청의 사유에 이의를 받아들였음을 적는다 — 다른 운영자가 승인해야 적용되고(ADR-0056 결정 1-7, ADR-0085), 그 뒤 회원의 카드는 작성 제한과 같다(승인 전에는 바뀐 것이 없다). 운영자에 관한 계정 제한이면 요청한 운영자도 그 운영자도 아닌 셋째 운영자가 승인하고, 그런 운영자가 없으면 요청을 받지 않는다(`no_decider`, ADR-0085 7-15). 조기 해제는 끝을 지금으로 앞당긴 감경이라 6의 회신에는 감경과 그 끝(해제한 때 — 계정 제한은 승인한 때)을 적는다. 경고로 낮추려면 취소한 뒤 경고를 건다(ADR-0069 결정 2 #45 14항).
6. **회신.** 결과는 이메일로 답한다. 이의의 결과 자체의 앱 알림은 없다 — 받아들여 5의 취소·감경·조기 해제를 하면 그 변경이 회원의 MY › 알림에 간다(#135, ADR-0161 — 종류와 감경의 새 끝만이고 사유는 가지 않는다). 아래 '적지 않는 것'은 그 알림에도 그대로다 — 알림은 신고자·운영자·사유를 싣지 않는다. 검토하는 사이 회원이 탈퇴한 이의에는 답하지 않는다(2의 '탈퇴한 계정', 오너 결정 2026-10-24).
   - 받는 사람: 그 계정의 지금 이메일(`user.email`)이다. 손으로 적거나 받는 사람이 정확히 그 주소인지 보고 보내고, 이의 메일의 답장 버튼으로 정하지 않는다 — 답장 버튼은 그 메일의 `Reply-To`로 보낼 수 있다. 제재 상태와 이의는 본인 전용이라(ADR-0069 결정 2 #45 12항, 결정 3 #37 11항) 결과를 그 계정의 주소 밖으로 보내지 않는다.
   - 적는 것(오너 결정 2026-10-22 답 7): 결과 — 유지·취소·감경, 감경이면 새로 끝나는 시각(한국 시간이라고 함께 적는다) — 와 그 설명이다. 설명은 회원이 조치·신고 내역에서 이미 보는 사유, 곧 운영자가 고른 신고 사유와 회원에게 보이는 운영자 설명 안에서만 한다.
   - 적지 않는 것: 회신은 앱 안의 안내와 같은 규칙을 따른다(ADR-0069 결정 2 #45 13항 '신고자와 처리한 운영자는 보이지 않는다'·10항, 결정 3 #37 11항). 누가 신고했는지와 몇 명이 신고했는지를 적지 않고, 신고의 설명을 옮기거나 풀어 쓰지 않으며, 조치하거나 취소하거나 검토한 운영자를 — 같은 운영자여도 — 밝히지 않고, 5의 운영 기록의 사유와 그 밖의 내부 사유를 옮기지 않는다. 회원의 조치·신고 내역도 이것들을 보이지 않는다(ADR-0081).
   - 보내는 이: 고객센터 주소에서 '고객센터'의 이름으로 보내고 운영자 개인의 이름을 쓰지 않는다 — 4대로 원 조치의 운영자가 검토할 수 있으므로 개인의 이름은 처리한 운영자를 드러낸다.
7. **절차가 정하지 않은 경우.** 이 절차의 규칙이 정하지 않은 드문 경우에는 운영자가 회원에게 유리하게 판단해 처리하고, 그 판단과 까닭을 그 메일의 메일함 메모(3의 표시를 다는 곳)에 적는다(오너 결정 2026-10-23 (3차)) — 예: 발신 인증에 계속 실패해 바꾼 이메일로 다시 보낸 메일이 두 회신 동안 기한을 넘긴 것(2), 늦은 되묻기 하나에 다시 온 이의가 여럿인 것, 한 번 더 되물은 뒤에도 맞는 조치가 없거나 함께 맞은 조치 가운데 받지 않는 것이 있는 것, 기한이 모두 지난 뒤의 되묻기나 첫 메일 뒤에 받은 조치처럼 늦은 되묻기인지가 갈리는 것, 다시 온 메일이 적으라고 한 것을 빼고 적었거나 조치한 때만 맞지 않아 어느 조치인지 분명하지 않은 것(3 — 그 자리에 적은 'ADR-0084 6-8'의 읽기는 이 판단의 출발점이다).

## 권리침해 글의 숨김 요청 (#357, ADR-0196, ADR-0200)

누구나 — 회원이 아니어도 — 자신의 권리를 침해한 글·댓글의 숨김을 고객센터 이메일로 요청한다(약관 제14조 제7항, 오너 답 357-6). 운영자는 지금 규칙으로 판단한다 — 위반 판단 없는 숨김(임시 숨김)은 없고, 저작권 주장도 이 절차로 판단한다(ADR-0196 결정 6). 앱의 신고는 그대로다(#45 10항). 메일의 국외 이전을 거부한 사람은 이 요청을 할 수 없다 — 처리방침 제7조의 '메일로만 할 수 있는 일'이다(오너 답 363-2).

1. **받는 것.** 요청하는 사람, 대상 글·댓글, 침해의 내용과 그 근거다(약관 제14조 제7항). 대상은 지금 토론의 글(근거 글)·댓글·대댓글이다 — 공개 프로필 항목과 운영자가 쓴 글은 이 절차가 아니다(ADR-0196 결정 8). 처음 읽을 때 그 대화에 '처리 중' 라벨을 단다(위 [고객센터 메일함](#고객센터-메일함-google-workspace-adr-0182)).
2. **판단.** 요청에 적은 침해의 내용과 그 근거(ADR-0196의 '소명', ADR-0200 I-1)를 읽고, 그 글·댓글이 금지 행위 '다른 사람의 권리를 침해하는 글'(약관 제13조 7호)인지 건마다 본다(제14조 제2항). 대상 글을 찾지 못하거나 판단할 근거가 모자라면 그 점을 적어 회신한다(ADR-0200 I-9).
3. **숨김.** 금지 행위이면 관리자 화면에서 신고 없는 조치로 그 글·댓글을 숨긴다(ADR-0069 결정 4 #50). 사유는 '권리 침해'다. 그 밖의 조치를 함께 고를지는 지금 규칙대로 위반 정도에 맞춰 본다(#45 11항). 회원이 읽는 운영자 설명에 요청자를 적지 않는다 — 신고자를 보이지 않는 것(#45 13항)과 같은 까닭이다.
4. **회신.** 요청한 사람에게 숨겼는지를 고객센터 이메일로 알린다(약관 제14조 제7항). 작성자의 계정 정보는 적지 않는다(ADR-0196 I-9). 회신을 보내면 '처리 중' 라벨을 뗀다.
5. **작성자.** 지금처럼 조치 알림이 가고, 작성자는 위 [제재 이의 처리](#제재-이의-처리-45-14항)로 다툰다. 받아들이면 '조치 취소'로 되돌린다. 이의의 회신에도 요청자와 요청의 글을 적지 않는다(3과 같은 까닭, ADR-0200 I-11).
6. **철회.** 운영자가 금지 행위로 판단해 숨긴 글은 요청자가 철회해도 되돌리지 않는다 — 위반 판단이기 때문이다(ADR-0196 결정 9의 읽기, ADR-0200 I-7). 철회를 받으면 받았다고만 회신한다. 판단 전에 온 철회는 그 요청을 그만둔다(ADR-0200 I-7).
7. **전화로 받으면.** 고객센터 메일로만 받는다고 알린다 — 메일로만 할 수 있는 일이다(357-6, 363-2, 위 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)의 '전화로 받지 않는 것'). 들은 요구의 말과 건 사람의 번호는 적지 않는다.
8. **적어 두는 곳.** 고객센터 메일함(1,095일)과 지금의 조치 기록뿐이다. 요청자의 이름·연락처와 대상 글은 이슈·ADR·이 문서에 적지 않는다 — 이 저장소와 이슈는 공개다(ADR-0200 I-12).

## 종료 시장의 마켓메이커 자금 회수 (#181, ADR-0125)

`market_maker.recall`은 종료 커밋 뒤 별도 트랜잭션으로 실행한다. 등록 누락·실행 오류는 매분 `market-maker-recall-scan`이 보완하며, 배포 전 이미 SETTLED/CANCELLED인 미완료 시장도 대상이다. 정상 실제 잔여 Coin 전액을 금고로 이전하고 완료를 한 번 기록한다. 0 Coin은 원장 없이 완료하며, 미배정 취소를 위해 자금 계정을 만들지 않는다. 회수는 발행·소각이나 사용자 지급 회수가 아니다.

시장별 MM 운영 화면의 회수 영역에서 미시도(NULL), 조건 대기, 시도 실패, 영구 완료를 구분한다. 최근 시도 시각·횟수와 최근 실패 시각을 확인할 수 있다. 원장 보류는 #93의 별도 두 관리자 복구 승인 전까지 유지하며, 금고 상한이면 일부 이전하지 않고 기다린다. 장부 불일치나 실행 오류를 원장 수정·잠금 해제로 숨기지 않는다. 원시 SQL 오류·계정 내부 식별자는 화면에 보내지 않는다. 이미 완료한 회수는 과거 사실이고 현재 보류/장부 정상의 보증은 아니다.

잡의 일시 오류는 3회 지수 백오프로 재시도하고 미완료 시장은 이후 스캔이 다시 확인한다. 스캔은 최대 500개를 오래 미시도한 순서로 처리해 한 실패 시장이 뒤의 시장을 막지 않게 한다. 수동 실행 버튼이나 운영 재시도 API는 없다(#145의 오너 답 145-8 '자동만, 연결'). 운영 대기열의 정산 실패가 회수에 실패한 시장(장부 불일치·회수 불일치·실행 예외 — 원장 보류·금고 상한으로 기다리는 회수는 싣지 않는다, 145-15)을 '봇 자금 회수 실패'로 싣고, '회수 칸 보기'로 이 시장별 회수 영역에 온다(#145, ADR-0163). 운영 머지·배포는 별도 오너 승인 뒤 진행한다.

## 현재·누적 MM 지표 확인 (#182, ADR-0126)

`/admin/market-makers`의 전체 합계·금고와 시장 상세의 현재 자산·위험·깊이·집중도를 읽는다. 시장 상세의 누적 비율은 개장부터 마감/종료 또는 조회 시각까지다. 게시 수량 체결률은 즉시 체결을 뺀 실제 봇 GTC 게시 수량 대비 resting 체결 수량이며 재게시 수량을 다시 센다. 사람 IOC 완료 비율은 저장된 IOC 요청(거절 포함) 중 filled 비율이다. 분모가 없으면 해당 없음이고 예전 기록이 불완전하면 부분 관측이다.

게시 호가 공백은 OPEN·마감 전 중 양쪽 봇 매수 호가 또는 양쪽 사람·봇 환산 매도 호가가 없는 시간이다. 최초 관측 전은 세지 않고 자료 없음/부분 관측으로 보인다. 정지·원장 보류 뒤 아직 남은 주문도 게시 예약이므로 실행 가능 공급률·가동률로 해석하지 않는다. 현재 runtime·보류를 함께 확인한다. 지표 조회는 거래·보정·회수·재개를 실행하지 않으며 자동 경보나 임의 합격 수치가 없다. 개인정보 없는 구간은 정산 후에도 보존한다.

### 봇 운영 목록 (#428, ADR-0276)

1. 관리자 → 마켓메이커(`/admin/market-makers`)에서 ‘전체 봇 운영 한도’를 확인한다. 동시 지원 시장 수·배정 총액·전체 예약 위험·누적 운영 손실 예산은 페이지 전체를 합산한다. 누적 운영 손실의 두 구성 항목을 확인하고 전체 예약 위험을 다시 더하지 않는다.
2. ‘미정’은 설정한 한도가 없다는 뜻이다. 누락 경고가 있으면 합계는 확인된 최소치다. 시장 상세에서 자산·원장 상태부터 확인한다. 예산이 미정이 되거나 사용액이 낮아져도 이미 기록된 중단은 유지된다.
3. 시장 행에서 미체결 봇 주문과 잔량, 재고·현금·보유 위험, 예약 위험 비율을 확인한다. 미터의 70%와 90%는 기준선이다. 실제 운영 단계는 공급 계획을 반영하므로 미터와 다를 수 있다. 만료 후 해제를 기다리는 주문도 잔량에 포함한다.
4. 해당 행에서 정지 또는 재개를 누르고 시장명과 새로 조회한 상태를 확인한 뒤 사유를 입력한다. 보호 사유가 해소되면 시험 공급을 요청한다. 관측을 통과한 뒤에도 확대를 따로 승인해야 한다. 설정이나 상태가 바뀌었다는 안내가 나오면 목록을 갱신하고 해당 시장을 다시 확인한다.
5. 목록과 상세 중 한 곳만 일시적으로 응답하지 않아도 확인을 보류한다. 다른 조회에서 상태 변경을 확인하면 사유를 폐기한다. 조회 또는 실행 중 권한을 거절당하면 관리자 권한을 다시 확인한 뒤 시장을 새로 선택하고 사유를 입력한다.

### 마켓메이커 운영 통제 (#130)

배포 순서(#425·#426, ADR-0272)를 확인한다. 0122를 포함하는 API는 기존 2인 설정 변경과 금고 증액 시 이전 주문을 취소하고 대사를 마친 뒤 새 버전을 적용한다. 이 API가 배포된 뒤 0123을 적용한다. 0123 이후에는 새 이력을 읽고 대사를 기록할 수 있는 0122 배포 이미지까지 되돌릴 수 있다.

0122 호환 이미지로 되돌리면 #426에서 요청한 봇 주문 유효기간·갱신 시점·일반 재계산 묶음의 변경 요청과 처리 이력을 읽을 수 있다. 이 이미지에서는 설정 변경 시각(`expectedUpdatedAt`)이 포함된 대기 요청을 승인할 수 없다. 다른 관리자가 거절하거나 요청자가 철회한다. 해당 변경이 필요하면 #426을 다시 배포한 뒤 현재 값과 주문 취소 영향을 확인하고 새로 요청한다.

**시장별 봇 정지·재개(#422, ADR-0271).** 관리자 시장 상세의 '마켓메이커 운영'에서 현직 관리자 한 명이 '봇 정지' 또는 '봇 재개'를 고르고 실행 사유를 적어 확인한다. M15 표시 유무와 관계없이 적용한다. 시장 거래 상태와 회원 주문·보유·지급은 그대로 둔다.

- '봇 정지'는 해당 시장의 봇 미체결분을 취소하고 자동 게시를 끈다. 거래 일시 중단 중에도 정지할 수 있다. 원장 보류가 있으면 먼저 [대사와 복구](#대사와-보류-복구-93-adr-0119)를 마친다.
- '봇 재개'는 거래 중인 시장에서 자동 게시 갱신을 요청한다. 위험 단계 세 값이 유효해야 한다. 실제 게시 여부는 실행 상태·마지막 성공 시각·호가창에서 확인한다. 시험 공급이 필요하면 관리자 한 명이 사유와 함께 시험 공급을 별도로 승인한다(#420). 관측 통과 뒤에도 관리자 한 명이 정상 확대를 따로 승인한다(#421). 정지와 재개로 시험 공급 사용량이나 과거 실행 기록을 지우지 않는다.
- 실행 시 로그인 계정·현직 권한과 확인한 설정 버전·운영 세대를 다시 검사한다. 상태가 달라졌으면 창을 닫고 최신 상태와 사유를 확인한다. 성공하면 요청과 승인을 같은 관리자와 같은 사유로 기록하고 실행까지 함께 확정한다. 응답을 받지 못했으면 운영 이력과 현재 상태를 먼저 확인한다.

**전체 봇 끄기(#422, ADR-0271).** `/admin/market-makers`에서 관리자 한 명이 '전체 봇 끄기'를 누르고 사유를 적어 확인한다.

1. '마켓메이커 중단 시작 비율'(`market_maker.halt_at_bp`)을 미정으로 바꾸고 모든 시장에서 새 봇 호가 게시와 신규 개장을 막는다. 같은 트랜잭션에서 원장 보류가 없는 시장의 봇 미체결분을 취소한다. 회원 주문·시장 거래와 시장별 봇 정지·재개 상태는 유지한다.
2. 주문을 정리한 시장 수와 취소한 봇 주문 수, 원장 보류로 주문이 남은 시장 수를 확인한다. 첫 수는 실제 취소가 있었던 시장만 센다. 보류 중인 주문과 잠금은 유지된다. [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)를 마친 뒤 '전체 봇 끄기'를 다시 실행해 남은 주문을 정리한다. 비율이 이미 미정이어도 실행할 수 있다.
3. 원인을 해소하고 다시 공급하려면 `/admin/settings`에서 중단 시작 비율의 복원을 요청하고 다른 관리자가 승인한다. [위험 단계 세 값](SETTINGS.md#마켓메이커-위험-단계-설정-129)의 조합과 시장별 실행 상태를 확인한다. 수동 정지한 봇은 별도로 재개하고, 보호·장애 뒤 시험 공급이 필요한 시장은 해당 승인 절차를 따른다.

**시장별 설정 변경(#426, ADR-0273).** 관리자 한 명이 시장 상세에서 기준 버전과 운영 세대를 확인하고 변경 사유를 적은 뒤 '설정 즉시 적용'을 누른다. [시장별 마켓메이커 운영 요청](SETTINGS.md#개장-후-시장별-마켓메이커-운영-요청-130)에 따라 한 번에 한 묶음만 바꾼다.

1. 물량 변경은 기존 봇 주문 취소, 시장 대사, 새 유동성 버전 저장까지 함께 성공해야 한다. 시스템은 대사 기록에서 봇의 대기·부분 체결 주문 수와 잠긴 Coin이 모두 0인지 확인한다. 회원의 주문은 건드리지 않는다. 적용 후 실행 상태와 새 주문을 확인한다. 수동 정지는 유지된다.
2. 가격 민감도 `b`의 예외 변경은 시장 거래를 먼저 일시 중지해야 한다. 봇만 정지하면 거래는 열려 있으므로 변경할 수 없다. 바뀐 버전과 대사 결과를 확인하고 거래 재개를 별도로 요청한다.
3. 보호 기준과 시간 설정은 출시 설정에서 별도로 바꾼다. 주문 유효기간·갱신 시점·재계산 묶음의 승인값을 바꾸거나 철회하면 대상 M15 시장의 봇 잔량을 일괄 취소하고 시장별로 대사한다. 만료 시각이 지난 주문은 만료로 처리한다. 새 주문은 기존 대기 순서를 잃는다. 거절되면 대상 시장의 보류·대사 상태를 확인한다. 일부 시장만 바뀌지 않는다.

**예산 증액(#130, ADR-0127).** 요청 내용을 고정하고 다른 현직 관리자가 승인한다. 기존 2인 통제 경로의 정지·재개·설정 변경도 다른 관리자가 승인해야 한다. 즉시 실행은 기존 대기 요청을 처리하지 않는다. 증액도 봇 주문 취소와 대사를 마친 뒤 이체한다. 대사 시각과 이체 시각이 같은 밀리초라면 대사가 읽은 마지막 원장 항목 번호가 증액 이체 번호보다 앞서야 한다.

승인 실패 시 요청 상태가 대기인지 다시 조회한다. '배정 총액 한도를 초과해 예산을 늘릴 수 없습니다.'가 보이면 미회수 배정액과 증액분의 합을 확인한다. 다른 시장의 회수로 여유가 생기면 대기 중인 증액 요청을 다시 검토한다. 증액분을 바꾸려면 기존 요청을 반려·철회하고 새 금액으로 다시 요청한다. 금고 부족은 발행/충당 절차를 별도로 마친 뒤 같은 고정 금액을 검토하며, 설정/운영 세대가 바뀐 요청은 반려·철회 후 재등록한다. 자산 불일치·원장 보류는 #93 대사·복구를 우선한다. 시장 종료 후 자금 회수는 #181 절차이며 증액/재개가 이를 우회하지 않는다. 이 기능의 배포만으로 기존 시장에 정지·재개·증액을 적용하지 않는다.

**사용자 호가를 이유로 한 줄이기(#191, ADR-0199 결정 3).** 봇 비중 축소(#191)는 보류다(오너 답 191-1). #191에서 비중 축소의 착수를 정할 때까지 '사용자 호가가 충분해 보인다'는 이유로는 — '사람끼리의 체결이 많다'도 같은 이유다 — 열린 시장의 봇 설정을 줄이는 쪽으로 바꾸는 요청(L·호가 단계·기본 물량 낮추기, 안전 간격 넓히기)이나 봇 정지, 새 시장의 유동성 값을 표준값보다 봇 몫을 줄이는 쪽으로 넣거나 그렇게 검수 승인하는 것(133-19), 유동성 표준값 여섯이나 위험 단계 세 값(축소 시작·중단 시작·축소 비율)을 낮추는 출시 설정 변경(331-1 — 133-25의 값 재검토에서도), 331-2의 전체 봇 멈추기를 하지 않는다(오너 답 191-3 — '사람끼리의 체결이 많다'·'줄이는 쪽'·331-2는 ADR-0199 I-5). 그러려면 먼저 오너에게 #191의 단계를 다시 여쭙고 그 답(ADR이나 #191 댓글)을 따른다(오너 답 191-3). 오너도 관리자라 오너가 승인하거나 직접 하는 것만으로는 여쭌 것이 아니다(ADR-0199 I-5). 그 답이 비중 축소를 설계하거나 착수하는 것이면 그 첫 설계 질문이나 착수 전에 보류한 #355(교차 매도·회원용 쌍 변환)를 먼저 여쭌다(오너 답 355-1·355-2 — 착수 전은 ADR-0199 I-8). 사용자 호가가 사유의 하나로 적힌 요청은 승인하는 관리자가 반려한다(오너 답 191-3 — '사유의 하나로'는 ADR-0199 I-5). 위험·장애·이상 거래 때문의 줄이기·정지 — 133-24·331-1의 관리자 한 명의 줄이기, 331-2의 전체 봇 멈추기, 이 절의 1인 설정 변경과 봇 정지, 아래 '첫 개장 뒤 문제가 생길 때'(149-4)의 차례 — 와 L 사용률에 따른 자동 축소·중단(N01 §7, ADR-0058 결정 1의 11·12)은 그대로이고, 권한과 절차도 그대로다(오너 답 191-3).

## 거래 패턴 검토 (#98, ADR-0130)

관리자 메뉴 공개·시장 운영의 **거래 패턴 검토**에서 기준 시각과 신호별 설정을 먼저 확인한다. 여섯 `trading_anomaly.*` 값은 초기 미정이다. 출시 값은 사람 쌍 반복 2건·604,800초·604,800초, 단기 왕복 2쌍·600초·604,800초다(오너 답 133-44·133-45, ADR-0180 — [SETTINGS.md](SETTINGS.md#출시-값-기록-표-133-adr-0171) '출시 값 기록 표'). 재초기화 뒤 관리자가 넣는다. 값을 넣은 뒤 다시 계산해야 그 신호가 계산 가능해진다. 두 사람의 반복 체결과 같은 계약의 FIFO 왕복은 검토 근거일 뿐 공모·비정상 거래의 확정이 아니다. MM 상대 반복만으로 사람 쌍 신호를 만들지 않으며 사람의 MM 상대 왕복은 포함한다.

조회는 설정된 최대 기간을 SQL에서 제한한 뒤 시간/ID 내림차순 체결 최대 10,000행을 본다. 시장 ID를 넣으면 그 시장으로 범위를 좁힌다. 소스·후보·근거 잘림은 각각 표시한다. 특히 이전 체결을 놓친 일부 결과가 비어 있다는 사실로 거래가 없다고 결론내리지 않는다. 같은 결과에서 더 보기는 새 조회가 아니며 기준 시각은 고정된다. 새 체결이나 설정을 반영하려면 **다시 계산**한다. 실패하면 기존 기준 시각의 결과와 오류를 함께 보여 준다.

계정 링크는 기존 관리자 검토 화면이고, 이 보고서에는 조치 기능이 없다. 비정상 표시(#132)와 계정 제한(#139)은 각각 별도 검토·승인을 따라야 한다. 후보를 위해 새 접속 정보·인증 정보·잔고를 수집하거나 원장·체결·보유를 고치지 않는다. 전역 `fills(created_at,id)` index 생성은 일반 CREATE INDEX이므로 기존 큰 체결 표에서 쓰기를 기다리거나 차단할 수 있다. 운영 적용 시 트래픽과 잠금 영향을 검토한다. 이 작업에서 운영 DB에 직접 명령을 실행하지 않는다.

## 개별 체결 분류 (#132, ADR-0131)

거래 패턴 검토의 개별 체결 링크 또는 관리자 **체결 분류** 화면에서 원래 체결 ID와 현재 분류를 확인한다. 인위적 거래량·참여를 확인한 운영 근거를 적어 표시/해제를 요청하고, 다른 현직 관리자가 고정 체결·기존 분류·근거를 독립 검토해 승인한다. 반복·이익·MM 상대라는 사실만으로 표시하지 않는다. 개인정보·원문 사본은 사유에 넣지 않는다. 분류 상태가 바뀐 요청은 반려·철회 후 새로 요청한다.

승인은 추천·거래량 순서·사람 참가자 수만 바꾼다. 공개 누적 거래량·가격·체결·회원 잔고·원장·지급·이의 자격은 보존되며 회원에게 비정상 표식이나 알림을 보내지 않는다. 이미 지급한 시장에도 같은 통계 변경만 적용한다. 해제도 별도 두 관리자 승인이다. 원 체결이나 분류 이력을 삭제하여 되돌리지 않는다. 공개 순위는 다음 조회에서 새 기준을 사용하고, 진행 중인 페이지의 분류 기준은 고정된다.

## 체결별 손익 기록 (#124, ADR-0143)

사람 계정이 매도한 거래 체결마다 그 체결의 순매도 수령액·처분 원가·실현 손익을 `fill_realizations`에 한 행 남긴다. 주문 접수가 매도자의 보유를 고치는 그 계산의 전후 차이를 그대로 쓰므로 따로 다시 계산하지 않는다. 쌍 발행, 매수, 운영 마켓메이커의 매도와 쌍 소각에는 행이 없다. 행은 고치거나 지우지 않는다(앱 권한과 `fill_realizations_keep_record` 트리거). MY 이력의 체결 줄은 이 행에서 실현 손익을 읽고, 행이 없는 매도 줄은 '—'로 보인다.

- **배포 때.** 마이그레이션 0076은 새 표와 `position_settlements`의 사용자 기준 인덱스를 더하고, 그때 있던 체결을 체결 번호 순으로 되짚어 새 표만 채운다. 주문·체결·보유·정산 기록·원장의 기존 행은 바꾸지 않는다. 되짚은 수량·원가·실현 손익이 보유(정산된 포지션은 정산 기록)와 모두 같은 포지션의 매도만 채운다. 어긋난 포지션, 사람이 아닌 매도자, 체결이 20,000건을 넘는 DB는 채우지 않을 뿐 오류를 내지 않아 그 때문에 배포가 멈추지는 않는다. 다만 0076의 한 문장이 migrator의 문장당 30초 제한(`statement_timeout`)을 넘으면 — 백필이 오래 걸리거나 외래 키·인덱스 생성이 잠금을 그만큼 기다리면 — 0076이 실패한다. drizzle은 남은 마이그레이션을 한 트랜잭션에서 적용하므로 아무것도 남지 않고, `deploy.sh`가 `migrate` 실패에서 멈춰 이전 릴리스가 계속 돈다([RESET.md](RESET.md)의 0017·0048·0060 줄과 같다). 규모 가드는 그 시간을 짧게 두려는 상한이다. 건너뛰거나 비운 것은 배포 로그에 남지 않으므로 배포 뒤 아래 확인을 돌린다.
- **배포하는 동안.** 0076이 끝날 때까지 체결이 생기는 주문 접수는 새 표의 외래 키 잠금을 기다린다. 오래 걸리면 그 주문은 30초 제한으로 실패한다. 주문 접수가 닫혀 있거나 거래가 없을 때 배포한다.
- **배포 틈.** 마이그레이션이 끝난 뒤 새 컨테이너로 바뀌기 전에 옛 코드가 받은 매도 체결에는 행이 없다.
- **확인(읽기만).** [원장 계정](#원장-계정-116-adr-0109)과 같이 psql로 붙어 돌린다. (a)는 사람 계정이 매도한 거래 체결의 수와 그 가운데 기록이 없는 수다. `without_record`가 0이면 모든 매도 줄에 실현 손익이 보인다.

```sql
SELECT count(*) AS human_sells, count(*) FILTER (WHERE fr.fill_id IS NULL) AS without_record
FROM fills f LEFT JOIN fill_realizations fr ON fr.fill_id = f.id
WHERE f.kind = 'trade'
  AND CASE WHEN f.side = 'sell' THEN f.incoming_account_type ELSE f.resting_account_type END = 'member';
```

(b)는 기록이 없는 매도 체결을 포지션(계정·시장·계약)마다 센 것이다. 0이 아니면 이 목록을 남긴다.

```sql
SELECT CASE WHEN f.side = 'sell' THEN f.incoming_owner_id ELSE f.resting_owner_id END AS user_id,
       f.market_id, f.outcome, count(*) AS sells_without_record
FROM fills f LEFT JOIN fill_realizations fr ON fr.fill_id = f.id
WHERE f.kind = 'trade' AND fr.fill_id IS NULL
  AND CASE WHEN f.side = 'sell' THEN f.incoming_account_type ELSE f.resting_account_type END = 'member'
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;
```

- **비어 있거나 건너뛰었을 때.** 값을 손으로 넣지 않는다. 같은 본문을 새 마이그레이션으로 다시 돌릴 수 있게 되어 있지만(이미 있는 행은 그대로 둔다) 그 마이그레이션은 따로 승인받는다. 그 전까지 그 매도 줄은 '—'다.

## 재지급 (#74, ADR-0155)

회원이 MY 지갑에서 신청하고, 조건을 모두 채우면 그 요청에서 바로 출시 설정의 1회 지급액을 받는다(원장 유형 `REGRANT` — 받는 계정에 신규 발행, 지갑에는 '재지급'). 기다리는 신청이 없어 운영자가 처리할 것이 없다. 아래는 알아 둘 것이다.

- **열기.** 여섯 출시 설정(`grant.regrant_*` — 소진 기준액·1회 지급액·대기기간·횟수 주기·주기 안 횟수·누적 상한, docs/SETTINGS.md)이 모두 값을 가져야 열린다. 하나라도 미정이면 누구에게도 주지 않고 지갑의 카드가 '준비 중'이다. 마이그레이션·시드가 값을 쓰지 않으므로 배포 뒤와 재초기화 뒤에는 모두 미정이다. 값은 상태와 상관없이 쓰므로(승인되지 않은 값도 쓴다), 승인되지 않은 값은 출시 전 #149 점검이 잡는다. 바꾼 값은 다음 신청부터이고 이미 준 재지급은 그대로다.
- **조건.** 가용 Coin이 소진 기준액 이하, 대기·부분 체결 주문 없음, 정산되지 않은 시장의 보유 계약 없음, 마지막 재지급(없으면 시작 지급) 뒤 대기기간이 지남, 최근 주기 안 재지급이 주기 안 횟수보다 적음, 이번 지급액을 더해도 누적 상한 이하, 계정 제한 없음, 관리자 권한 없음(ADR-0156 — 권한이 있는 동안은 받지 않는다(주문과 같다). 회수하면 회원의 조건으로 다시 받는다 — 주문의 회수 경계(회수 뒤 생성된 시장만)는 없다), #93 보류 없음, 시작 지급을 받은 계정. 받지 못하면 지갑의 카드가 까닭마다 한 줄과 그 수치(대기기간이 끝나는 때, 주기에서 하나가 풀리는 때, 남은 누적 한도)를 보인다 — 회원이 문의하면 그 화면을 보게 한다. 회원이 한 시장의 YES와 NO를 함께 가져 막혔다고 하면 아래 [회원용 쌍 변환·교차 매도](#회원용-쌍-변환교차-매도-355-adr-0195)대로 오너에게도 올린다. 까닭이 풀린 뒤 회원이 다시 신청한다.
- **주거나 거두지 않는다.** 관리자가 재지급을 주거나, 조건을 건너뛰거나, 준 재지급을 거두는 길은 없다(ADR-0107 결정 2 #73 7항). `regrants`의 행과 그 원장 행은 어느 롤로도 고치거나 지우지 못한다(트리거 `regrants_keep_record`·`ledger_entries_keep_record`). 손으로 `regrants` 행이나 `REGRANT` 원장 행을 넣지 않는다 — 둘은 서로의 것이어야 커밋된다(`regrants_own_entry`, 지연 트리거 `ledger_entries_regrant_record`).
- **기록 보기.** `/admin/regrants`(메뉴 '재지급 기록')가 모든 계정의 재지급을 최근 것부터 보인다 — 계정(그 회원의 신고·조치 화면으로), 지급 시각, 지급액, 신청 때 가용 코인. 모든 관리자가 읽고 운영 기록(`admin_actions`)을 남기지 않는다. 회원별 합계나 필터는 없다.
- **배포 때.** 마이그레이션 0077은 원장 유형 값 하나와 표 하나를 더하고 기존 행을 바꾸지 않는다. 초기화하지 않는다(docs/RESET.md).

## 알림함 (#53, ADR-0157)

회원의 앱 내 알림은 MY › 알림에 모이고, 안 읽은 수가 헤더·하단 탭의 MY와 MY의 알림 탭에 보인다. #53은 기반만 만들었고(#53에는 알림 유형이 없었다 — #52의 오너 답 52-20), #134가 거래 알림을(ADR-0158, 아래 '거래 알림'), #54가 시장 상태 알림을(ADR-0159, 아래 '시장 알림'), #188이 판정·정산 알림을(ADR-0160, 아래 '판정·정산 알림'), #135가 커뮤니티 알림을 더했다(ADR-0161, 아래 '커뮤니티 알림'). #56이 회원의 수신 설정을 더했다(ADR-0162, 아래 '수신 설정') — 회원이 끈 분류의 알림은 생기지 않는다. #144가 판정 오류 보상의 알림을 더했다(ADR-0166, 아래 '판정·정산 알림'). #146이 관심 시장의 가격 변동 알림과 수신 설정의 넷째 분류 '가격 변동'을 더했다(ADR-0183, 아래 '가격 변동 알림'). 운영자가 처리할 것은 없다. 아래는 알아 둘 것과 읽기만 하는 확인이다.

- **만드는 곳은 하나다.** 알림은 그 사건(체결·마감·판정 …)의 트랜잭션 안에서 `@buddha/db`의 `createNotifications`만 쓴다. 같은 사건을 다시 처리해도 같은 회원에게 같은 유형은 한 번이고(중복 방지 키, 오너 답 53-4), 알림 쓰기가 실패하면 그 사건도 함께 롤백한다 — 다시 시도하는 큐는 없다(예외 하나: 대사의 자동 원장 장애 중단은 중단을 지키고 그 알림만 버린다, 아래 '시장 알림'. 지급 완료의 알림은 예외가 아니다 — 지급과 함께 되돌아간다, 아래 '판정·정산 알림'). 읽지 않은 동안 같은 주문의 체결이나 같은 글(대댓글이면 같은 댓글)의 답글은 한 알림에 묶이고, 그 알림은 목록 맨 위로 오른다(52-6·52-7·134-2). 커뮤니티 알림의 쓰기가 실패하면 그 댓글·조치·승인·제안의 결정도 함께 되돌아간다(아래 '커뮤니티 알림').
- **손으로 넣지 않는다.** psql로 `notifications`·`notification_keys` 행을 넣거나 고치지 않는다 — 유형의 목록(DB는 이름의 모양만 본다)과 중복 방지 키, 묶기의 규칙을 그 쓰기 경로가 지키고, 손으로 넣은 행은 회원의 화면에 알리는 신호(`user:notification`)도 내지 않는다. 처음 읽은 시각·묶인 사건 수·발생 시각을 되돌리는 고치기는 트리거 `notifications_kept`가 어느 롤의 것이든 거절한다.
- **거래 알림(#134, ADR-0158).** 무엇을 알리나: 대기하던 주문이 나중에 체결되면 그 주인에게 — 같은 주문의 체결은 읽기 전까지 한 알림에 묶여 '체결 N회 · 누적 N계약 · 평균 가격'이 되고 목록 맨 위로 오르며, 남은 것이 없으면 '전량 체결'로 바뀐다. 읽은 뒤의 체결은 새 알림이고 '이번' 수량과 주문 전체('주문 3계약 중 3계약 체결')를 함께 보인다. 일시 중단(원장 장애 복구 때의 취소 포함)·관리자 권한 부여·계정 제한 승인이 대기 주문을 일괄 취소하면 그 회원에게 사건마다 한 건('<시장> 일시 중단으로 대기 주문 N건 취소', '계정 제한으로 대기 주문 N건 취소(시장 M곳)'). 거래 마감·시장 취소로 대기 주문이 만료되면(예정 마감, 조기 마감, 복구 전에 마감한 묶인 시장의 복구) 회원·시장마다 한 건. 끝난 주문이 하나면 그 주문 상세로, 여럿이면 거래·정산 이력으로 간다. 알리지 않는 것: 본인 취소, 접수 순간의 결과(즉시 거래의 체결·잔량, 접수 때의 체결, 자기 체결 방지, 거절), 탈퇴의 취소, 개장 예정 시장의 취소(살아 있는 주문이 없다), 운영 마켓메이커. 마감·일시 중단·승인의 트랜잭션은 끝난 주문이 있는 회원마다 알림 한 건을 그 안에서 쓰고 커밋 뒤 그 회원에게 신호를 낸다. 운영자가 할 일은 없다. 알림 쓰기가 실패하면 그 사건(체결·마감·중단·승인)이 함께 되돌아가지만 알림 입력은 정의를 지키게 만들어져 있어 일어나지 않아야 한다 — 일어나면 버그라 그 오류를 오너에게 알린다.
- **시장 알림(#54, ADR-0159).** 누구에게: 그 시장의 관심 등록자와, 사건 때 그 시장의 계약(YES·NO)을 1개 이상 가진 회원 — 관리자·계정 제한 회원·그 사건을 일으킨 관리자(중단한 관리자, 승인한 관리자)도 받고, 운영 마켓메이커와 탈퇴한 계정은 받지 않는다. 대기 주문만 있는 회원과 모두 판 회원은 받지 않고 자기 주문 알림(거래 알림)으로 안다. 관심을 해제한 회원은 보유가 없으면 그 뒤의 사건을 받지 않는다. 관심 등록자이면서 보유자도 한 건이다. 무엇을: 거래 마감('<시장> 거래 마감' — 예정 마감과 일시 중단 중에 맞은 예정 마감, 원장 장애로 묶인 시장도 그 순간. '<시장> 거래 조기 마감' — 승인된 조기 마감), 거래 일시 중단('<시장> 거래 일시 중단 · 사유: <공개 판정 기록의 사유 라벨>' — 대사의 자동 원장 장애 중단 포함), 재개('<시장> 거래 재개 · 중단 사유: <끝난 중단의 라벨>'), 시장 취소('<시장> 시장 취소' — 사람이 낀 체결 없이 취소된 시장과 운영자가 취소한 개장 예정 시장), 판정 항목이나 거래 마감이 바뀐 승인된 규칙 보충('<시장> 규칙 보충 v3 · 사유: <보충 사유>' — YES·NO 조건과 쉬운 설명, 사건 기한, 출처와 전환 조건, 판정 기준 시점, 기준 시간대, 취소·연기·자료 미발표 처리와 장기 지연 기한, 발표 예정 시각, 거래 마감 연장; 일시 중단 중의 보충도 — 쉬운 설명과 판정 기준 시점은 #400, ADR-0221). 모두 그 사건의 순간에 한 건이고 누르면 그 시장 상세 맨 위로 간다(마감·취소된 시장도 열린다). 대기 주문도 있던 회원은 거래 알림(취소·만료)을 따로 받는다. 알리지 않는 것: 운영 마켓메이커만 정지(시장은 거래 중 그대로), 개장과 개장 전의 검수·되돌리기, 제목·배경만 고친 보충(버전 이력에는 남는다), 중단 결정·보충·취소의 요청·반려·철회, 마감 전 예고. 판정·정산은 아래 '판정·정산 알림'이다. 운영자가 알아 둘 것: 판정 항목을 바꾸는 보충의 **사유는 그 시장의 관심 등록자·보유자 모두에게 알림 제목으로 보인다** — 이미 상세의 버전 이력에 공개되는 글이니 공개 글로 쓴다. 몇 명에게 알렸는지는 관리자 화면·관리자 작업 기록·잡 결과·로그 어디에도 없다(시장별 관심 등록 수는 누구에게도 보이지 않는다, ADR-0064). 실패의 기록에도 없다. 알림 쓰기의 문장이 실패한 사건의 오류는 `notification write failed: <까닭>`(Postgres가 거절했으면 그 짧은 메시지)이고 받는 사람의 id 자리에는 `<recipient>`가 있다(워커 마감 스캔의 잡 결과 `failures[].message`는 앞에 SQLSTATE를 붙인다 — 예: 알림 표의 트리거가 거절하면 '23000 notification write failed: …'). 쓰기 전의 입력 검사에서 실패하면 오류는 `notification input <n> (<유형>): …`이다(SQLSTATE 없음 — 아래 '배포 전 확인'의 규칙 밖 주소가 이 꼴이다). Redis가 멈춰 회원 신호(`user:<id>`)를 내지 못하면 경고는 채널의 종류만 적고(API 'publish to user failed (user:notification): …', 워커 'realtime publish failed'의 `channel: 'user'`) 오류의 id는 `<member>`로 바뀌며, 한 사건의 회원 신호가 잇따라 실패하면 첫 줄만 남는다. 운영자가 할 일은 없다. 다만 대사의 자동 중단이 경고 'reconciliation pause kept; its market notices were not written'을 남기면 그 중단은 섰고 그 중단의 알림만 쓰이지 않은 것이다(#54의 오너 답 54-6 — 알림의 버그가 안전 중단을 막지 않게 알림만 되돌린다. 다시 보내지 않으므로 회원은 나중에 재개만 받을 수 있다). 버그이므로 그 시각과 함께 오너에게 알린다. 다른 시장 알림의 쓰기가 실패하면 그 사건(마감·중단·승인·보충·취소)이 함께 되돌아간다 — 입력은 정의를 지키게 만들어져 있어 일어나지 않아야 하고, 일어나면 버그라 오너에게 알린다.
- **판정·정산 알림(#188, ADR-0160).** 누구에게: 판정 지연·잠정 결과·판정 정정·최종 정산은 시장 알림과 같은 대상 — 그 시장의 관심 등록자와 계약(YES·NO)을 1개 이상 가진 회원(지급 0이 될 보유 포함, #52의 오너 답 52-1)이고, 최종 정산은 지급 때 계약을 가졌던 회원(정산 기록)과 관심 등록자다. 관리자·계정 제한 회원·그 사건을 일으킨 관리자(판정·정정을 등록하거나 승인한 관리자, 지연을 기록한 관리자)도 받고, 운영 마켓메이커와 탈퇴한 계정은 받지 않는다. 판정 이의의 처리 결과는 그 이의를 낸 회원에게만 간다 — 관심 등록도 보유도 없는 제출자는 판정 정정과 최종 정산을 받지 않는다(52-14). 무엇을: 판정 지연 기록('<시장> 판정 지연 · 다음 검토 <시각> · 사유: <지연 사유>' — 그 판정 단계의 첫 기록이거나 사유·다음 검토 시각이 바뀐 기록만, 52-11·188-5), 잠정 결과('<시장> 잠정 결과: YES · 이의 기한 <시각>' — YES·NO·무효), 판정 정정('<시장> 판정 정정 · 잠정 결과: NO · 새 이의 기한 <시각>' — 결과가 같고 근거만 바꾼 정정도), 판정 이의의 기각·수용('<시장> 판정 이의 기각 · 사유: <처리 사유>', 188-3), 정정으로 종결('<시장> 판정 이의 정정으로 종결 · 새 이의 기한 <시각>'), 지급 완료 때의 최종 정산('<시장> 결과 확정: 무효 · 지급 완료 · 내 지급액 100 Coin', 관심 등록만 한 회원은 '<시장> 결과 확정: YES · 지급 완료'). 시각은 회원의 시간대이고, 시장의 판정 기준 시간대가 다르면 제목 아래 한 줄('판정 기준 시간대 …')에 그 시각도 보인다. 모두 그 사건에 한 건이고 누르면 그 시장 상세 맨 위로 간다(지급 완료 시장도 열린다, 188-4). 같은 정정의 승인에서 정정과 정정으로 종결을 함께 받는 회원도 있다. 알리지 않는 것: 결과 확정, 지급 중, 이의 기한 임박, 지급 보류(이의·정정이 확정을 잡아 둔 동안 — 늦어지면 판정 지연 기록이 알린다, 52-13), 예정 판정 시각·다음 검토 시각·장기 지연 기한이 지나는 것, 판정·정정의 등록·반려·철회, 수용한 이의가 검토 중으로 돌아가는 것(188-6), 회원의 이의 제출·철회, 같은 사유·시각으로 다시 한 지연 기록, 지급 뒤 판정 오류의 오류 확인(#144 — 144-18). **판정 오류 보상(#144, ADR-0166)**: 보상을 승인해 지급할 때 받은 회원마다 한 건 '<시장> 판정 정정 · 결과를 <정정된 결과>로 바로잡고 <n> Coin을 보상했습니다.'(시장 분류, 그 시장 상세로) — 탈퇴 계정·보상 없는 보유자·더 받은 보유자·관심 등록자에게는 없다(144-18). 이 알림 쓰기가 실패하면 보상 승인 전체가 되돌아가 요청이 기다리는 채로 남고(관리자 화면에 오류) 다시 승인하면 된다. 운영자가 알아 둘 것: **판정 지연 사유와 판정 이의의 처리 사유는 회원의 알림 제목에 그대로 보인다** — 둘 다 이미 공개 상세·공개 판정 기록에 보이는 글이니 공개 문장으로 쓴다. 같은 지연 기록을 다시 해도 알림은 다시 가지 않는다. 몇 명에게 알렸는지는 관리자 화면·관리자 작업 기록·잡 결과·로그 어디에도 없다(ADR-0064). 판정 승인·정정 승인·이의 처리·지연 기록의 알림 쓰기가 실패하면 그 작업이 함께 되돌아가(관리자 화면에 오류) 다시 하면 되고, 지급 완료의 알림 쓰기가 실패하면 지급도 함께 되돌아가 시장이 지급 중(공개 '지급 지연')에 남으며 매 분의 실행이 지급과 알림을 함께 다시 한다(#188의 오너 답 188-2, 위 '완전 담보 정산'). 입력이 정의를 지키게 만들어져 있어 입력 검사의 실패('notification input …'·'judgement notice: …')나 되풀이되는 같은 쓰기 오류는 일어나지 않아야 하고, 일어나면 버그라 그 오류(받는 계정 없음)와 시각을 오너에게 알린다. 한 번의 잠금 대기·교착·직렬화 실패('55P03 …'·'40P01 …'·'40001 …')나 끊긴 연결(SQLSTATE 없는 'notification write failed: …')은 일시적이라 관리자가 다시 하거나 다음 분의 실행이 지급과 알림을 함께 다시 해 아무것도 잃지 않는다.
- **커뮤니티 알림(#135, ADR-0161).** 누구에게: 답글은 바로 위 작성자 — 글에 단 댓글은 글 작성자, 대댓글(대댓글에 단 답 포함)은 그 댓글 작성자이고(#52의 오너 답 52-18) 자기 글·자기 스레드에 스스로 단 것은 알리지 않는다(135-3). 운영 조치는 조치를 받은 회원 — 관리자와 계정 제한 회원도 받는다. 시장 제안은 제안자 — 결정한 관리자가 그 제안자여도 받는다. 운영 마켓메이커와 탈퇴한 계정은 받지 않는다. 무엇을: 내 글의 댓글('내 글에 새 댓글 · <닉네임>', 읽기 전까지 같은 글의 댓글을 합쳐 '내 글에 새 댓글 3개 · 마지막: <닉네임>')과 내 댓글의 답글('내 댓글에 새 답글 · …') — 닉네임은 목록을 읽을 때 그 답글에서 읽어 지금의 닉네임이고 관리자면 '닉네임(운영자)', 탈퇴한 회원이면 '탈퇴한 사용자', 그 답글을 숨기거나 지웠으면 이름 없이('내 글에 새 댓글 3개') 남는다(135-4 — 본문은 옮기지 않는다). 나에게 내린 운영 조치('운영 조치: 숨김'·'경고'·'닉네임 강제 변경'·'소개 비우기'·'프로필 이미지 삭제', '운영 조치: 작성 제한 · <끝>까지'·'운영 조치: 계정 제한 · 무기한' — 끝은 그 조치의 것, 135-6), 그 취소('운영 조치 취소: 숨김' — 이미 끝난 제한의 취소도), 감경('운영 조치 감경: 작성 제한 · <새 끝>까지')과 조기 해제('운영 조치 조기 해제: 계정 제한'). 계정 제한은 다른 관리자가 승인할 때 그 네 변경이 저마다 알린다. 시장 제안의 채택·반려('시장 제안 채택 · <질문>'). 누르면 답글은 그 글의 맨 위, 운영 조치는 MY 조치·신고 내역, 제안은 MY 내 제안으로 간다(135-7). 알리지 않는 것: 신고의 기각(135-1), 신고자에게는 어느 결과도(52-17 — 조치·신고 내역에서 본다), 신고 접수, 제한이 기간이 끝나 저절로 풀리는 것(52-16), 계정 제한의 요청·거절·철회, 제안의 검토 시작·시장 연결·내부 메모·제안자의 철회, 댓글·글의 수정·삭제, 좋아요, 빈도 제한·링크 표시. 운영자가 알아 둘 것: **숨김·경고·프로필 항목 조치·작성 제한·계정 제한과 그 취소·감경·조기 해제는 이제 그 회원의 MY › 알림에 곧바로 간다** — 조치의 종류와 (제한이면) 그 조치의 끝만이고, 처리한 운영자·승인한 관리자·신고자·신고 수·사유·메모는 가지 않는다(ADR-0069 #45 13항, 135-2). 감경·조기 해제는 할 때마다 한 건이라 MY 조치·신고 내역이 보이지 않는 사이의 끝과 바뀐 횟수가 회원의 알림함에 남는다(135-5). 기각은 누구에게도 가지 않는다. 같은 회원에게 두 번째 경고나 제한을 하면 그것도 새 알림이다. 알림 쓰기가 실패하면 그 작업(조치·취소·감경·조기 해제·승인·제안의 결정, 회원의 댓글)이 함께 되돌아가 관리자 화면에 오류(500)로 보이고 다시 하면 된다. 입력은 정의를 지키게 만들어져 있어 되풀이되는 실패('community notice: …'·'notification input …'·같은 쓰기 오류)는 버그라 그 오류(받는 계정 없음)와 시각을 오너에게 알린다. 몇 명에게 알렸는지는 어디에도 남지 않는다.
- **수신 설정(#56, ADR-0162).** 회원이 MY › 설정의 '알림 수신' 카드에서 거래·시장·커뮤니티·가격 변동 알림을 저마다 켜고 끈다(#52의 오너 답 52-21 — 분류는 처음엔 모두 켜짐, 잠그는 알림은 없다 — 보유자의 잠정 결과·이의 기한과 제재 통지도 끌 수 있다. 넷째 '가격 변동'은 #146이 더했다 — 아래 '가격 변동 알림'). MY › 알림 머리의 '수신 설정' 링크가 그 카드로 간다. 무엇이 일어나나: 끈 분류의 알림은 그 사건 때 만들어지지도 안 읽은 알림에 묶이지도 않는다(쓰기 경로의 관문이 그 입력을 `skipped`·`category_off`로 뺀다, 52-22). 같은 사건의 다른 회원과 같은 회원의 다른 분류 알림은 그대로 간다(일시 중단에서 거래를 끈 회원도 시장 알림은 받는다). 이미 받은 알림은 그대로 목록과 안 읽은 수에 남는다(56-1). 다시 켜면 다음 사건부터 알리고, 꺼 둔 동안의 사건은 나중에도 보이지 않는다 — 안 읽은 체결·답글 알림이 남아 있으면 다시 켠 뒤의 사건이 거기에 합쳐지되 꺼 둔 동안의 것은 세지 않는다. 사건 자체(체결·지급·조치·답글)와 그 기록은 설정과 상관없다 — 모두 꺼도 정산 기록은 MY 거래·정산 이력의 정산 목록(지급 0·무효 지급 포함)에 있고 카드가 그리로 잇는다(52-23·56-3). 계정 제한·작성 제한 중에도 바꾼다(비공개 설정). 운영자가 할 것은 없고 할 수도 없다: 관리자 화면이 없고, 회원의 비공개 설정이라 psql로 `notification_inboxes.categories_off`를 고치지 않는다 — '알림이 안 온다'는 문의에는 먼저 그 회원에게 MY › 설정의 '알림 수신'을 확인하게 한다. 바꾼 이력·시각은 남지 않는다(동의 기록이 아니다 — 이메일의 '마케팅 정보 수신'과 다른 설정이다). 잡 결과의 수(마감과 봇 주기의 `notifiedMembers` — 알림이 닿은 주문 주인)는 거래를 끈 회원을 세지 않고, 가격 변동 알림을 받은 회원도 세지 않는다(그 수는 알림을 켠 관심 등록자의 수를 드러낸다, ADR-0064). 설정의 저장은 신호(`user:notification`)도 로그 줄도 내지 않는다.
- **가격 변동 알림(#146, ADR-0183).** 누구에게: 그 시장에 관심 등록하고 시장 상세나 MY 관심 시장에서 그 시장의 '가격 변동 알림'을 켠 회원 — 관리자·계정 제한 회원도 받고, 운영 마켓메이커와 탈퇴한 계정은 받지 않는다. 보유했지만 관심 등록하지 않은 회원은 받지 않는다. 스위치는 관심마다 처음엔 꺼져 있고, 해제하면 사라지며 다시 등록하면 다시 꺼짐이다. **자기 주문 요청으로 생긴 체결이 시장가격을 바꾼 때에는 그 회원에게 알리지 않는다**(146-7·146-15) — 그 뒤 다른 사람의 체결이 시장가격을 바꾸면 그때의 24시간 변화로 그 회원도 받는다. 다른 사람의 주문이 내 대기 주문에 체결되어 시장가격이 바뀌었으면 받는다(체결 알림과 함께). 봇의 주기가 낸 체결이면 아무도 빼지 않는다. 무엇을: '<시장> 시장가격 62% — 24시간 전보다 +12%p · 체결 <시각>'(시각은 회원의 시간대, 분류는 '가격 변동', 누르면 그 시장 상세). 언제: 체결로 시장가격(마지막 체결의 YES 값)이 바뀐 주문 접수 때, 그 시장가격이 체결 시각 24시간 전의 시장가격(상세의 24시간 배지와 같은 계산)보다 임계값 이상 위나 아래로 차이 날 때, 같은 회원·같은 시장은 재알림 간격에 한 번까지다. 24시간 전까지 체결이 없던 시장, 체결 없이 호가만 바뀐 것, 봇의 주문 변경, 시장가격을 그대로 둔 체결로는 알리지 않는다. 임계값과 간격은 출시 설정 둘(`price_alert.threshold_pp`·`price_alert.interval_hours`)이고 **둘 다 '승인됨'일 때만 알린다** — 그 전에는 켜는 곳이 '가격 변동 알림은 준비 중입니다.'이고 아무에게도 가지 않는다(146-4·146-16, 아래 '출시 운영'의 '가격 변동 알림 켜기·멈추기'). 거래 마감 시각이 지난 시장의 켜는 곳은 보이지 않는다(켜 둔 값은 남지만 체결이 없어 쓰이지 않는다). '알림이 안 온다'는 문의에는 차례로 본다: 그 시장의 스위치를 켰는지(회원의 화면 — 운영자 화면은 없다), MY › 설정 '알림 수신'의 '가격 변동'이 켜져 있는지, `/admin/settings`의 두 항목이 모두 '승인됨'인지, 그 시장에 24시간 전까지의 체결이 있었는지, 그 체결이 시장가격을 바꿨는지, 그 체결이 그 회원 자신의 주문 요청이었는지, 그 회원이 재알림 간격 안에 같은 시장의 알림을 이미 받았는지. 운영자가 알아 둘 것: **어느 시장에서 누가, 몇 명이 알림을 켰는지는 세지도 보이지도 않는다** — 관리자 화면·잡 결과·로그 어디에도 없고(ADR-0064), `market_watches.price_alert`를 psql로 세거나 고치지 않는다(회원의 비공개 설정이다). 시장마다 몇 건을 보냈는지도 세지 않는다. 알림 쓰기가 실패하면 그 주문(봇의 주기)이 함께 되돌아간다 — 입력은 정의를 지키게 만들어져 있어 일어나지 않아야 하고, 저장된 두 값이 스키마에 맞지 않는 것 말고는 버그라 그 오류(받는 계정 없음)와 시각을 오너에게 알린다.
- **받는 계정.** 사람 계정(회원·관리자)만 받는다 — 운영 마켓메이커에는 알림함이 없고 DB가 그 행을 거절한다(53-5). 계정 제한 중에도 받는다(53-6).
- **탈퇴.** 탈퇴가 그 계정의 알림함과 모든 알림을 한 번에 지운다(53-7). 탈퇴가 진행 중인 계정에 갈 알림은 건너뛰고, 그 탈퇴가 실패해도 다시 보내지 않는다(53-8).
- **보존기간.** `retention.notifications`(알림 보존기간, docs/SETTINGS.md)는 값 없이 등록되어 있고, 출시 값은 30일이다(#137 오너 답 2, ADR-0176 — SETTINGS.md '출시 값 기록 표'). 관리자 둘이 `/admin/settings`에서 그 값을 '승인됨'으로 넣기 전에는 워커가 지우지 않는다. 승인되면 매일 04:30 KST의 처리가 모든 계정의 알림을 읽음 여부와 상관없이 발생 시각(묶인 알림은 가장 늦은 사건의 시각)부터 그 기간이 지난 것을 지우고, 그 기록(종류 '알림', `notifications`)을 `/admin/retention`에 남긴다. 지운 알림의 사건이 그 뒤 다시 처리되면 다시 알릴 수 있다.
- **안 읽은 수.** 사건이 커밋된 뒤의 신호 `user:notification`과 재연결이 갱신한다 — 폴링하지 않고 토스트도 없다. 신호가 이어지면 30초에 한 번 다시 읽는다(53-9). 보존기간의 처리는 신호를 내지 않으므로, 열린 탭의 수는 그 탭이 다시 읽을 때(다음 신호·재연결·새로 고침)까지 지운 안 읽은 알림을 셀 수 있다.
- **배포 때.** 마이그레이션 0078은 표 셋(`notification_inboxes`·`notifications`·`notification_keys`)과 그 트리거·권한을 더하고, 그때 열린 사람 계정마다 알림함 한 행을 채운다. 가입 트리거(`create_profile_for_user` — 사람 계정이 알림함과 함께 생긴다)와 탈퇴의 완전성 검사(`profiles_closed_completely` — 알림함이 남으면 탈퇴를 거절한다)를 다시 만들고, 보존기간 처리 기록의 종류에 `notifications`를 더한다. 기존 행은 바꾸지 않고 초기화하지 않는다(docs/RESET.md). 마이그레이션 0079(#56, ADR-0162)는 알림함에 수신 설정의 열 `categories_off`(기본 `'{}'` — 행을 다시 쓰지 않고, 배포 전의 회원도 모두 켜진 채로 시작한다)와 그 CHECK를 더하고 `buddha_app`의 알림함 UPDATE를 그 열로 좁힌다 — 초기화하지 않는다. 두 ALTER가 알림함에 배타 잠금을 잡으므로 진행 중인 알림 쓰기(여러 회원에게 알리는 마감·지급 같은 사건)가 끝나기를 기다리고, 그동안 오는 알림 쓰기와 탈퇴는 그 뒤에 잠깐 줄 선다 — 짧은 멈춤이다(배포 환경에 실제 회원이 아직 없어 받아들였다, ADR-0162 12-15). 그 기다림도 migrator의 문장당 30초 제한(`statement_timeout`, createDb의 기본값 — 잠금을 기다린 시간도 센다) 안이다. 진행 중인 알림 쓰기가 30초를 넘게 열려 있으면 30초 제한에 걸려 마이그레이션이 실패하고(배포 기록에는 pg 클라이언트의 'Query read timeout'이 보이고, 서버는 그 ALTER를 취소한다), drizzle이 한 트랜잭션을 되돌려 아무것도 남지 않으며 `deploy.sh`가 `migrate` 실패에서 멈춰 이전 릴리스가 계속 돈다(0076과 같다) — 마감·지급이 끝난 뒤 배포를 다시 한다. 새 컨테이너가 뜨기 전의 옛 API도 그대로 알리고 탈퇴한다.
- **배포 때(0085, #146).** 마이그레이션 0085는 관심 행에 가격 변동 알림 스위치 `price_alert`(기본 거짓 — 행을 다시 쓰지 않고 배포 전의 관심은 모두 꺼진 채다)와 켠 행의 인덱스를 더하고, 알림의 분류 CHECK 둘을 '가격 변동'(`price`)을 더해 다시 만들며(기존 알림함은 고치지 않아 모든 회원에게 '가격 변동'이 켜진 채로 시작한다), `buddha_app`의 관심 행 UPDATE를 그 열로 좁힌다 — 초기화하지 않는다(docs/RESET.md). 출시 뒤라 실제 회원이 있다: `market_watches`·`notification_inboxes`·`notifications`의 차례로 배타 잠금을 잡고 마이그레이션의 커밋까지 쥐므로(drizzle은 남은 마이그레이션을 한 트랜잭션에서 적용한다) 대기 주문을 체결하는 주문 접수, 알림 쓰기, 관심 등록·해제, 탈퇴가 그 뒤에 잠깐 줄 선다 — 저마다 문장당 30초 제한(`statement_timeout`) 안이다. 그래서 열린 시장의 거래 마감·판정·정산 처리를 피해 한가한 때 배포한다. 진행 중인 알림 쓰기가 30초를 넘게 열려 있으면 0079와 같이 마이그레이션이 아무것도 남기지 않고 실패하고 `deploy.sh`가 멈춘다 — 그 처리가 끝난 뒤 다시 배포한다. 진행 중인 탈퇴와는 Postgres가 교착으로 한쪽을 멈출 수 있다: 마이그레이션이 멈췄으면 배포가 실패한 것이라 다시 하고, 탈퇴가 멈췄으면 아무것도 바뀌지 않아 회원이 오류를 보고 다시 한다(그 탈퇴가 알림함을 쥔 동안 건너뛴 알림은 다시 보내지 않는다, 53-8). 배포 뒤 MY › 설정 '알림 수신'에 넷째 스위치가 곧 보이고, 관심 시장의 켜는 곳은 두 출시 설정이 '승인됨'이 될 때까지 '준비 중'이다(146-16).
- **배포 틈.** 마이그레이션이 끝난 뒤 새 컨테이너로 바뀌기 전에 옛 API가 받은 탈퇴는 알림함을 지우지 않아 커밋 때 완전성 검사에 거절된다 — 오류로 끝나고 탈퇴는 일어나지 않는다. 새 컨테이너가 뜬 뒤 회원이 다시 하면 된다.
- **확인(읽기만).** [원장 계정](#원장-계정-116-adr-0109)과 같이 psql로 붙어 돌린다. 열린 사람 계정 가운데 알림함이 없는 것의 수다. 0이면 모든 열린 사람 계정이 알림을 받을 수 있다.

```sql
SELECT count(*) AS open_people_without_inbox
FROM profiles p JOIN "user" u ON u.id = p.user_id
LEFT JOIN notification_inboxes i ON i.user_id = p.user_id
WHERE p.closed_at IS NULL AND is_human_account_type(u.account_type) AND i.user_id IS NULL;
```

- **0이 아닐 때.** 그 계정에는 알림이 가지 않는다(`skipped`). 행을 손으로 넣지 않는다. 0078의 채우기 문장은 다시 돌릴 수 있게 되어 있지만(이미 있는 행은 그대로 둔다) 그 마이그레이션은 따로 승인받는다.
- **배포 전 확인(읽기만, #54).** 시장 알림은 대상의 시장 주소(`slug`)를 검증하는데 DB에는 그 검사가 없다. 규칙 밖의 주소를 가진 시장(초안·검수 밖)이 있으면 그 시장의 마감이 매 분 실패하고(잡 결과 `failures[].message`는 `notification input <n> (market_closed): …`) 그 중단·승인·보충·취소는 오류로 끝난다. 모든 쓰기 경로가 주소를 검증하고 시드의 주소도 지나므로 없을 것이지만, #54를 배포하기 전에 위와 같이 psql로 붙어 행이 없음을 본다.

```sql
SELECT id, status, slug FROM markets
WHERE status NOT IN ('draft', 'review')
  AND (slug !~ '^[a-z0-9가-힣-]{3,80}$'
       OR slug ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
```

- **행이 나오면.** 배포하지 않고 그 행을 오너에게 알린다 — 주소를 psql로 고치지 않는다.

## 관리자 알림 (#397, ADR-0218)

운영 중 생긴 일을 관리자에게 알리는 발송함이다. M15-Q5 '긴급 SMS·정기 이메일 — 모두 관리자 화면 목록에도 남김'. 관리자 메뉴 기타 관리의 '관리자 알림'(`/admin/alerts`)이 목록이다.

- **넣는 곳은 하나다.** 생산자(API·워커)는 알리는 사건의 트랜잭션 안에서 `@buddha/db`의 `enqueueAdminAlert`만 쓴다. (종류, 사건 키)가 알림 하나이고, 같은 사건 키를 다시 넣어도 관리자마다 전달은 하나다. 이 묶음에는 기간이 없어 몇 주 뒤에 같은 키를 넣어도 새 알림이 없다 — 그래서 사건 키는 다시 생길 수 있는 상태(`market:<id>:stale`)가 아니라 그 한 번(`market:<id>:stale:<감지 시각>`, 실행의 id)을 이름 짓고, 같은 관리자에게 다시 알리는 것(#444의 10분 재알림)은 회차마다 새 사건 키다(ADR-0218 결정 1). 받는 사람은 관리자 역할을 가진 열린 계정 전부(기본) 또는 지정한 관리자(그중 관리자 역할을 가진 계정만 — 야간 당직, M15-D7)다. 빈 목록이면 알림만 남고 전달은 없다(목록에만 남는 알림, ADR-0218 I-12). psql로 `admin_alerts`·`admin_alert_deliveries`에 행을 넣거나 고치지 않는다(buddha_app은 알림을 바꾸거나 지우지 못하고, 전달 기록은 지우지 못하며 진행 — 결과·까닭·시도·때 — 만 고친다).
- **비용 한도 알림.** Claude 생성을 켠 뒤 일·월 비용 한도에 닿거나 다음 요청의 예약액이 잔여 한도를 넘으면 `claude_budget_limit`을 기록한다([생성 워커](#claude-생성-워커-432-adr-0237)). 생성 실패·거부는 실행별로 기록한다. 긴급 표시가 있으면 해당 이슈의 수집·초안 상태를 먼저 확인한다. 원문이나 API 키를 알림 사유로 복사하지 않는다.
- **자료 갱신(#450).** 15분마다 수집 대상의 갱신 지연과 연속 3회 실패를 검사한다. 출처 번호로 예상 간격, 마지막 변경 자료, 최근 실행 결과를 확인한다. 같은 장애 중에는 다시 알리지 않는다. 본문에 변화가 없으면 수집에 성공해도 오래된 상태가 이어진다.
- **봇 보호·장애(#450).** 시장과 실행·사건 번호를 보고 해당 시장의 체결과 보유 위험, 공급 상태를 확인한다. 손실 예산은 #415, 대사 문제는 [즉시 중단 사유 알림](#즉시-중단-사유-알림-423-adr-0274)의 절차를 따른다.
- **검토 현황(#450).** 매일 한국 시각 09시와 18시의 요약에서 검토를 시작하지 않은 이슈 초안과 아직 검수를 요청한 적이 없는 시리즈 초안의 합계, 시장 검수 승인 대기 수를 확인한다. 집계는 실행 시점 기준이다. 워커가 여러 회차 동안 중단됐다가 복구되면 가장 최근 회차에만 현재 건수를 기록한다.
- **보내는 곳은 하나다.** API의 발송기(`AdminAlertDispatcher`)가 5초마다 기한이 된 전달을 하나씩 잡아 긴급은 SMS(본인확인한 번호로, 알리고), 정기는 이메일(확인된 로그인 주소로, SES)로 보낸다. 워커가 넣은 알림도 API가 보낸다. 알림·전달 기록을 넣는 곳은 쓰기 길 하나, 전달 기록을 고치고 관리자 문자·메일을 보내는 곳은 발송기 하나라는 것을 정적 검사가 지킨다(docs/GUARDS.md '관리자 알림을 쓰고 보내는 곳의 고정'). 보내기 바로 앞에 하나만 잡으므로 배포·멈춤 때 아직 잡지 않은 전달은 '대기'로 남아 다음 API가 보낸다. 문자는 고정 문구 '[buddha] 긴급 관리자 알림이 있습니다. 관리자 화면에서 확인해 주세요.'이고, 메일은 관리자 알림 목록으로 가는 단추가 있는 고정 문구다 — 무엇이 일어났는지는 목록에서 본다.
- **운영에서는 보내지 않는다(ADR-0218 결정 7).** 관리자 번호·주소로 보내는 것이 지금 개인정보 처리방침과 관리자가 동의한 개인정보 수집·이용 동의(필수)의 목적·위탁에 분명히 들지 않아 오너께 여쭈었다(ADR-0218 결과 5). 답 전까지 `ADMIN_ALERT_OUTBOUND_IN_PRODUCTION`이 거짓이라 운영의 모든 전달은 '보내지 않음 · 발송 꺼짐'(`channel_off`)으로 남고, 알림은 목록에 그대로 있다. 이 판정은 연락처를 읽기 전에 하므로 운영의 발송기는 관리자의 번호·주소를 읽지도 않는다. 켜는 것은 코드를 바꾸는 PR이고 환경 값으로는 켜지지 않는다. 켠 뒤에도 알리고 키가 없으면(운영 compose는 빈 키로도 API를 띄운다) 문자 전달은 '보내지 않음 · 발송 꺼짐'이다. 또 켠 뒤에도 필수 동의(개인정보 수집·이용 포함)가 지금 서 있는 관리자에게만 보낸다 — 온보딩의 동의 단계를 마치지 않은 관리자(시드의 부트스트랩 관리자, 지금 운영의 관리자 계정 — ADR-0214)와 다시 동의를 묻는 새 판에 아직 동의하지 않은 관리자의 전달은 번호·주소를 읽지 않고 '보내지 않음 · 필수 동의 없음'(`no_consent`)이다(ADR-0218 I-13). 개발과 e2e는 개발용 SMS 발송기와 Mailpit으로 보낸다.
- **전달 기록.** 관리자마다 한 줄 — 경로(SMS·이메일), 결과, 보내지 않은 까닭, 시도 횟수, 끝난 때. 번호·주소는 기록에도 로그에도 남지 않는다. 결과는 대기·보내는 중·보냄·보내지 않음(발송 꺼짐·관리자 아님·필수 동의 없음·확인된 연락처 없음·하루 SMS 한도)·실패(세 번 거절)·확인 안 됨(갔을 수 있음 — 다시 보내지 않는다)이다.
- **하루 SMS 한도.** 관리자 문자도 서비스의 하루 한도(500) 안에서만 보낸다 — 지난 24시간의 본인확인 코드와 관리자 문자를 합쳐 센다. 본인확인은 지금처럼 코드만 세므로 관리자 알림이 회원의 본인확인을 막지 않고, 그래서 둘을 합친 수는 500을 조금 넘을 수 있다(ADR-0218 I-4). `/admin/sms`의 수는 본인확인 문자만이다.
- **다시 시도.** 거절은 1분·5분 뒤 다시, 세 번째도 거절이면 '실패'. 답을 잃은 문자(까닭을 말하지 않는 거절 포함)와 5분 넘게 '보내는 중'인 전달(그 하나를 보내다 API가 멈춘 것)은 '확인 안 됨'이고 다시 보내지 않는다. 시간 값은 코드 상수다(`ADMIN_ALERT_TIMING`, M15-D6).
- **보존.** 알림과 전달 기록은 운영 기록으로 기간 없이 둔다(ADR-0218 I-6).
- **배포 때(0087).** 마이그레이션 0087이 빈 표 둘과 권한 좁힘(buddha_app은 알림을 INSERT·SELECT만, 전달 기록은 DELETE 없이 진행 열만 UPDATE)을 더한다. 기존 행은 바뀌지 않는다.
- **확인(읽기만).** 지난 하루의 전달을 결과별로 센다. 운영에서는 오너 답 전까지 `not_sent`·`channel_off`만 나와야 한다.

```sql
SELECT a.urgency, d.channel, d.status, d.reason, count(*)
FROM admin_alert_deliveries d JOIN admin_alerts a ON a.id = d.alert_id
WHERE d.created_at > now() - interval '1 day'
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
```

## 팀·기관 대회 요청 (#150, ADR-0192)

팀·기관·비공개 대회는 보류다 — 지금 설계·구현하지 않는다(오너 답 150-1). 팀이나 기관이 실제로 대회를 요청하면 운영자는 약속하지 않고 오너에게 올리며, 오너에게 #150의 단계를 다시 여쭌다. 아래는 그 요청을 받는 차례다(ADR-0192 결정 2).

- **요청인 것.** 팀이나 기관(또는 그쪽을 대신한 사람)이 그 구성원을 위한 대회를 바라는 것 — 참가 등록, 팀, 초대, 참가자만 보는 페이지, 그 팀·기관을 위해 시장을 묶는 테마 가운데 하나라도 바라면 요청이다. '대회'라고 부르지 않아도 같다. 회원 한 사람이 그런 기능을 바라는 의견은 요청이 아니고 평소의 문의로 다룬다(ADR-0192 I-6).
- **약속하지 않는다.** 열 수 있다거나 언제 열린다고 답하지 않는다. 회신은 받았다는 것과, 지금은 대회 기능이 없어 열지는 오너가 정한다는 것까지다. 오너의 답이 나오면 그 답을 회신한다.
- **받는 곳.** 고객센터 메일로 받는다. 전화나 그 밖의 곳(운영자에게 직접)으로 온 요청에는 지금은 대회 기능이 없다고 답하고, 오너에게 올릴 요청은 고객센터 메일로 보내 달라고 안내한다 — 들은 것은 적지 않는다(위 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)의 '적어 두지 않는다'). 메일로 다시 오지 않은 요청은 오너에게 올리지 않는다 — 국외 이전을 거부해 문의를 전화로 하는 사람의 요청도 그렇다. 대회 요청은 그 절의 '전화로 받지 않는 것'이 아니다 — 그 자리에서 답하는 서비스 문의다(ADR-0192 I-7).
- **오너에게 올린다.** 메일은 처음 읽을 때 '처리 중' 라벨을 달고(위 [고객센터 메일함](#고객센터-메일함-google-workspace-adr-0182)의 '처리 중' 라벨 — 문의다), 오너의 답을 회신한 때 뗀다. 오너에게 올릴 때는 요청의 종류 — 팀인지 기관인지와 바라는 것(위 다섯 가운데 무엇인지, 순위나 상품·보상을 서비스 안이나 밖에서 둘 계획이 있는지) — 와 그쪽이 밝힌 대략의 크기(인원과 시장 수)를 전하고, 그쪽이 구성원의 대략의 연령대(만 14세 미만이나 미성년자가 많은지)를 밝혔으면 그것도 전한다 — 연령대는 아래의 공개 기록에 적지 않는다(ADR-0192 I-8). 이름·연락처·메일의 원문은 아래대로 메일함 밖에 적지 않는다.
- **이름은 적지 않는다.** 요청한 사람과 팀·기관의 이름, 연락처, 메일의 원문은 메일함 밖 — #150과 그 밖의 이슈·댓글, ADR, 이 문서 — 에 적지 않는다. 이 저장소와 이슈는 공개다. 오너에게 #150의 단계를 다시 여쭌 기록에도 요청의 종류와 대략의 크기만 적는다(ADR-0192 I-8).
- **기관에 알려 주지 않는 것.** 요청한 팀·기관에 회원의 가입 여부, 참여한 시장, 거래와 기록을 알려 주지 않는다 — 처리방침의 '개인정보의 제3자 제공'대로 회원의 동의나 법률의 근거 없이는 제3자에게 제공하지 않는다.
- **#110을 시작할 때.** 스코어링 재검토(#110)를 시작할 때도 그 평가 질문보다 먼저 #150의 단계를 오너에게 다시 여쭌다(오너 답 150-1, ADR-0192 I-9). 평가와 무관한 대회 형식(팀을 짜는 규칙·초대·공개 범위 등)은 #110을 기다리지 않고, 팀 성과 표시(#150 9항 (c))만 #110 결정 뒤에 정한다(오너 답 150-2). #150 5항(소속 규칙)이 그때까지 정해지지 않았으면, 그것과 #110 12항(팀 성과 집계) 가운데 어느 쪽부터 정할지도 그때 #150의 단계와 함께 본다(ADR-0192 결정 3).
- **#110을 묻는 때.** 요청한 대회가 순위(우승자 포함)나 팀 성과를 겨루는 것이고 — 서비스 안이든 밖이든, 위 '오너에게 올린다'의 계획으로 가린다 — 오너가 그 요청으로 #150을 설계하거나 착수하기로 하면, 그다음 번에 보류한 #110(스코어링·평판·순위·실력 배지)의 단계를 오너에게 여쭌다(오너 답 110-1, ADR-0197 결정 2 — 읽은 것은 ADR-0197 I-4). #150을 다시 보류하거나 제외하면 #110은 묻지 않는다. 그 답이 #110을 시작하는 것이면 #150의 단계를 앞 번에 물었으므로 위 '#110을 시작할 때'의 차례는 지켜진 것이다. #150 5항은 그 설계에서 #110을 기다리지 않고 정하므로(150-2) 5항과 #110 12항의 차례는 따로 묻지 않는다(ADR-0197 결정 3, ADR-0192 결정 3).
- **다시 묻지 않는 때.** 출시 값의 첫 재검토(133-25)와 공개 출시(#338)에는 #150을 묻지 않는다 — 아래 [출시 운영](#출시-운영-133-adr-0171)의 '출시 값의 재검토(133-25)'와 '공개 출시 때 목록 비우기'에 #150은 없다(오너 답 150-1).

## 회원용 쌍 변환·교차 매도 (#355, ADR-0195)

회원용 YES·NO 쌍 변환과 서로 다른 회원의 교차 매도 소각은 보류다 — 지금 설계·구현하지 않는다(오너 답 355-1·355-2). 회원에게는 쌍을 만들거나 돌려받는 화면도 API도 없다(ADR-0107 결정 1 #177 6항). 출시 값의 첫 재검토(133-25)와 공개 출시(#338)의 목록에는 #355가 없다.

- **문의인 것.** 회원이 한 시장의 YES와 NO를 함께 가져 Coin이 묶였다고 알려 오는 것이다 — 그 보유 때문에 재지급이나 탈퇴가 막혔다고 하거나, 한 쌍을 Coin으로 돌려 달라고 하는 것. 회원이 스스로 그렇게 말한 때만 문의로 본다. 확인하려고 그 계정을 보지 않는다. 매도할 상대가 없었다는 문의는 아니다(ADR-0195 I-7·I-8).
- **답하는 것.** 사실만 답한다(ADR-0195 I-7). 가진 YES와 NO는 저마다, 같은 계약의 매수 호가가 있으면 그 가격에 팔 수 있다. 정산까지 가지면 한 쌍은 YES·NO 어느 결과에서나 100 Coin이고, 무효면 50 + 50 Coin이다. 정산 전 보유 계약이 있으면 재지급을 받을 수 없고 탈퇴할 수 없다(서비스 안내의 재지급 문장과 탈퇴 화면의 문장대로). 쌍을 돌려받는 길이 생긴다거나 언제 생긴다고 답하지 않는다. 계정의 정보를 말하지 않는 서비스 문의라 본인 확인 없이 답한다 — 전화는 위 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)의 '그 자리에서 답하는 것'이고, 메일도 같다. 메일의 '처리 중' 라벨은 오너의 답을 기다리지 않고 이 회신을 보낸 때 뗀다(위 [고객센터 메일함](#고객센터-메일함-google-workspace-adr-0182)의 '처리 중' 라벨).
- **오너에게 올린다.** 오너에게 #355 2항(쌍 변환)의 단계를 다시 여쭌다. 메일·전화·운영자에게 직접, 어느 길로 왔든 같다. 한 건이면 된다. 한 번 다시 여쭈었으면 그 뒤의 문의는 그때의 답이 정한 때를 따른다(오너 답 355-2 — 받는 길·'한 건이면'·그 뒤의 문의는 ADR-0195 I-7). 오너에게는 문의의 종류만 전한다. 종류는 '쌍에 Coin이 묶였다'와 '한 쌍을 Coin으로 돌려 달라' 가운데 어느 것인지다(ADR-0195 I-7). 받은 길·날짜·그 시장과 회원의 닉네임·계정·연락처는 메일함 밖 — 이슈·ADR·이 문서 — 에 적지 않는다. 이 저장소와 이슈는 공개다. 전화로 들은 요구의 말과 건 사람의 번호는 적지 않는다(위 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)의 '적어 두지 않는다'). 전화로 온 문의도 오너에게 전하는 것은 종류 하나뿐이다.
- **봇 비중을 줄일 때.** 사용자 호가가 충분해 운영 마켓메이커의 호가를 줄이거나 거두는 설계(N01 §11, 지금은 #191 2\~6항)를 시작하면, 그 첫 설계 질문 전에 교차 매도와 쌍 변환을 한 번에 다시 여쭌다. 설계 질문 없이 그런 줄이기를 하게 되어도 그 전에 여쭌다. #191의 단계만 다시 묻거나 다시 보류하는 것, 시장가격 추종만 설계하는 것은 시작이 아니다(오너 답 355-1·355-2 — 한 번에 묻는 것은 ADR-0195 결정 2, '시작'의 뜻은 ADR-0195 I-6).

## 규칙 항목의 쉬운 설명과 판정 기준 시점 (#400, ADR-0221)

관리자 시장 폼의 규칙 항목에 'YES 쉬운 설명'·'NO 쉬운 설명'(배경 다음)과 '판정 기준 시점'(대체 출처로 넘어가는 조건 다음)이 있고, 마지막 칸의 이름은 '취소·연기·자료 미발표 처리'다(예전의 '지연·취소·무효 처리' — 글은 그대로다). 그 아래의 '조기 결과 공개'는 모든 시장에 같은 고정 문장이라 적는 칸이 아니다.

- **누구에게 묻나.** 마이그레이션 0090 뒤에 관리자 폼으로 만든 초안(시장 제안의 채택 포함)은 세 항목을 채워야 검수 제출된다 — 비면 '검수 제출 전에 채우거나 고칠 항목'에 나오고 서버도 `OPEN_ITEMS_MISSING`으로 거절한다. 0090 때 있던 시장(데모 547개, 그때의 초안 포함)과 시드가 넣는 시장(재초기화 뒤의 시드 초안, 개장 예정 목록)은 비어도 된다(M15-D40, `markets.legacy_open_items`). 그런 시장도 채울 수 있고, 시드 일괄 개장(아래)은 그대로다.
- **어디에 보이나.** 판정 기준 시점은 채운 시장의 시장 상세 '규칙'에 한 줄로 보이고, 빈 시장에는 줄이 없다. 회원 화면 상단 요약은 YES·NO의 쉬운 설명을 입력한 쪽만 보여 준다. 개장 뒤 ‘규칙 버전’에서도 입력했던 설명을 확인할 수 있다. ‘판정 예정’은 지급 시각을 약속하지 않는다. 요약 아래의 핵심 규칙에서 YES 조건 전체와 거래 마감, 판정 출처, 계약당 지급액을 확인한다(#457, ADR-0240). '조기 결과 공개' 줄은 모든 시장의 '규칙'에 있다 — 그 줄대로 사건 선공개로 멈춘 시장은 재개하지 않고 조기 마감한다(위 [조기 결과 제보](#조기-결과-제보-357-adr-0196)의 '조기 마감', ADR-0221 I-11 — 화면과 서버가 재개를 막는다, ADR-0223).
- **개장 뒤.** 세 항목도 규칙 버전의 항목이라 보충으로만 바뀌고, 채운 항목을 비우는 보충은 거절된다. 0090 전에 연 시장은 세 항목이 빈 채로 다른 항목을 보충할 수 있다. 세 항목을 바꾼 보충은 회원에게 알린다(위 '알림함'의 시장 알림).
- **예외 칸의 세 경우.** 취소·연기·자료 미발표가 모두 적혔는지는 자동 검증의 경고다(아래 [자동 검증](#자동-검증-402-adr-0224)). 경고는 낱말만 보므로 검수할 때 칸의 글이 세 경우를 실제로 다루는지 읽는다.

## 배경 근거 링크와 담당 관리자 (#401, ADR-0222)

관리자 시장 폼의 배경 다음에 '배경 근거 링크' 칸이 있다 — 배경의 근거가 되는 기사·발표의 주소를 한 줄에 하나씩, `http://` 또는 `https://`로 시작하는 것만 다섯 개까지 적는다. 주소 안에 공백(한글 입력기의 전각 공백도)이 있으면 폼이 거절한다 — 공백은 `%20`으로 적는다. 초안의 폼에는 '담당 관리자' 선택이 있고, 관리자 상세의 '운영 설정' 카드가 봇 설정 버전·배정 예산과 담당 관리자를 함께 보인다(N07 §4.1 '운영 설정'). 질문 검토 화면에도 같은 카드가 있다(#403).

- **누구에게 묻나.** 관리자 폼으로 만든 초안(시장 제안의 채택 포함 — 위 절의 세 항목과 같은 초안)은 근거 링크 하나 이상과 담당 관리자를 정해야 검수 제출된다 — 없으면 '검수 제출 전에 채우거나 고칠 항목'에 나오고 서버도 `OPEN_ITEMS_MISSING`으로 거절한다. 0090 때 있던 시장과 시드가 넣는 시장은 둘 없이도 된다(M15-D40, `markets.legacy_open_items`).
- **담당 관리자.** 지금 관리자인 계정만 고를 수 있다. 초안은 폼에서 고른다. 검수 제출 뒤(검수 중·개장 예정·거래 중과 그 뒤)에는 관리자 상세의 '운영 설정' → '담당 관리자 변경'에서 새 담당 관리자와 사유를 적어 바꾼다 — 한 관리자로 되고, 승인·내용 버전·규칙 버전은 그대로이며 회원에게 보이거나 알리지 않는다(M15-D14·D10). 사유와 이전·이후 담당 관리자는 작업 이력과 감사 기록에 남는다. 담당 관리자가 없는 시장을 승인하면 승인한 관리자가 담당 관리자가 된다(시드 초안 — M15-D40). 0091 전에 승인된 시장(데모 547개 포함)은 저장된 담당 관리자가 없고, 마지막으로 승인한 관리자가 '승인한 관리자' 표시와 함께 보인다 — 바꾸면 그때 저장된다(ADR-0222 I-3). 담당 관리자가 관리자 권한을 잃어도 값은 남는다 — 초안의 폼에서는 그 계정이 '관리자 권한을 잃은 계정'으로 보이고 다른 관리자를 고르면 바뀐다. 개장 전 시장(초안·검수 중·개장 예정)이면 관리자 목록·상세·질문 검토 화면에 '공개 준비 경고'가 보인다(M15-D14, 승인한 관리자로 읽는 시장도 같다). 경고는 개장을 막지 않는다 — '담당 관리자 변경'으로 지금 관리자를 고르면 사라진다([공개 직전 재확인과 공개 보류](#공개-직전-재확인과-공개-보류-406-adr-0228)).
- **근거 링크가 보이는 곳.** 공개 상세의 '배경' 아래 '근거 링크'에 주소 그대로 보이고 새 탭으로 열린다. 근거 링크가 없는 시장은 전처럼 보인다. 서버는 그 주소를 열어 보지 않으므로, 적기 전에 주소가 맞는지와 확인된 사실의 근거인지를 운영자가 본다. 근거 링크는 판정의 1차·대체 출처가 아니고 링크 검수의 목록에 들지 않는다(ADR-0222 I-9).
- **개장 뒤.** 근거 링크도 배경처럼 규칙 버전의 항목이라 보충으로만 바뀌고, 채운 목록을 비우는 보충은 거절된다. 근거 링크만 바꾼 보충은 회원에게 알리지 않는다(제목·배경만 고친 보충처럼 — ADR-0222 I-2).

## 자동 검증 (#402, ADR-0224)

[질문 검토 화면](#질문-검토-화면-403-adr-0225)의 '자동 검증' 카드 맨 위에 한 줄이 있다 — 초안과 검수 중인 시장의 지금 내용 버전을 서버가 그 자리에서 검사한 결과다: '통과', '경고(사유를 남기면 승인할 수 있음) — 검사 이름', '오류(승인할 수 없음) — 검사 이름'. 승인은 승인하는 버전을 그 결정 시각에 다시 검사한다(N07 §4.2 '기계적으로 확인 가능한 날짜·필수 필드 검사는 서버가 수행한다', M15-D9). 카드는 그 아래에 검사마다 통과·오류·경고와 걸린 것을 보인다(#403, ADR-0225).

- **오류 — 승인할 수 없다.** 필수 항목 누락, 시각 순서 위반, 선행 마감 위반, 판정 출처 URL 누락, 날짜로 확인되는 결과 선공개(사건 기한이나 발표 예정 시각이 이미 지났거나 예정 개장 시각과 같은 분이거나 앞섬 — 그 시장은 날짜가 결과를 알린 뒤에 열린다)다. 승인 단추가 꺼지고(아래 예외), 서버도 어떤 사유를 보내도 거절한다 — 사건 기한은 `MARKET_VALIDATION_FAILED`, 필수 항목·시각 순서·선행 마감·판정 출처 주소 누락은 전처럼 `OPEN_ITEMS_MISSING`, 지난 발표 예정 시각은 선행 마감 때문에 거래 마감도 지나 '거래 마감 시각이 지났습니다'(`closeAt`)로 거절된다. 예외(#404, ADR-0226 I-11) — 오류가 저장된 예정 개장 시각에 견준 날짜로 확인되는 결과 선공개뿐이고 그 날짜(사건 기한·발표 예정 시각)가 아직 지나지 않았으면 승인 단추는 켜진 채이고, 승인 창의 공개 방식(즉시 공개나 그 날짜보다 이른 예약 시각)이 그것을 푼다 — 서버는 고른 공개 방식으로 다시 검증한다([승인 해제와 공개 방식](#승인-해제와-공개-방식-404-adr-0226)). 고치려면 검수 중인 시장을 그 자리에서 고친다(#404부터 — 새 내용 버전이 되고 기다리는 검수 요청은 그대로다). 초안으로 되돌려 고쳐도 된다. 사건 기한이 지나 결과가 이미 알려졌을 시장은 고칠 수 없으면 반려한다.
- **경고.** 제목의 비교어와 YES 조건, 예외 칸의 취소·연기·자료 미발표, 배경의 문장 수를 확인한다. 자동 검증 경고가 맞으면 내용을 고친다. 그대로 승인할 때는 승인 창에 '경고 무시 사유'(1~500자)를 적는다. 한 사유에 그 버전의 모든 경고를 다룬다.
- **출처와 자료 시각(#437, ADR-0242).** 접근을 확인할 수 없으면 표시된 1차 출처, 대체 출처 또는 근거 링크 번호를 본다. 검토 화면을 열면 마지막 검사의 결과가 보인다. 검사 전의 옛 버전에는 이 줄이 없을 수 있다. 승인할 때 서버가 주소를 다시 열어 본다. 근거가 수집 기록과 연결되지 않거나 발행 시각이 없으면 발행처에서 직접 확인한다. 수집 시각은 발행 시각으로 쓰지 않는다.
- **유사 질문과 일정.** 후보 링크에서 다른 초안이나 시장의 판정 조건과 관측 기간을 비교한다. 발표 예정 시각이 없는데 사건 기한이 지난 뒤까지 거래하거나 발표 예정 시각보다 먼저 판정하는 일정도 확인한다. 경기 시작이나 투표 종료처럼 별도 칸이 없는 시각은 검수자가 확인한다.
- **다시 확인할 때.** 승인하는 사이 새로운 링크 실패나 근거 시각 누락, 다른 후보가 발견되면 승인 창에 이번 경고가 표시된다. 새 목록을 읽고 사유를 다시 쓴다. 일괄 준비 전 조회는 외부 주소에 접속하지 않아 준비 가능 건수와 실제 준비 건수가 다를 수 있다. 준비와 승인 때 확인을 마치지 못한 주소도 경고로 처리한다. 준비에서 빠진 시장은 그 결과 줄에서 확인이 필요한 출처와 경고 내용을 본다.
- **기록.** 내용 버전이 오르는 초안과 검수 중의 쓰기(만들기, 내용 항목 고치기, 유동성 설정 — 검수 중의 쓰기도 `draft`로 남는다, #404·ADR-0226 I-3), 검수 제출, 승인은 그 버전의 검사 결과를 남긴다(`market_validation_runs`의 `occasion` — `draft`·`submission`·`approval`). 그 쓰기는 무엇을 찾든 받고 그 결과를 남긴다. 검수 제출은 전처럼 필수 항목이나 출처 주소가 빠졌거나 시각 순서·선행 마감을 어기면 '개설 항목'으로 거절되고(`OPEN_ITEMS_MISSING` — 아무것도 남지 않는다), 날짜의 오류(사건 기한·발표 예정 시각)만 제출을 지나 그 결과가 남은 뒤 승인에서 막힌다(저장된 예정 개장 시각에 견준 것뿐이면 승인 창의 공개 방식이 풀 수 있다 — 위 예외). 거절된 승인도 아무것도 남기지 않는다. 시드가 넣은 초안은 검수 제출 전까지 남은 결과가 없다 — 질문 검토 화면의 한 줄은 늘 그 자리에서 검사한 것이다. 검수 기록의 승인 줄에 '넘긴 경고'와 '경고 무시 사유'가 보인다. 읽기만 하는 확인:

  ```sql
  BEGIN READ ONLY;
  SELECT m.slug, r.content_version, r.occasion, r.result, r.warning_reason, r.ran_at
  FROM market_validation_runs r JOIN markets m ON m.id = r.market_id
  ORDER BY r.ran_at DESC LIMIT 20;
  ROLLBACK;
  ```

- **체크리스트.** 승인의 체크리스트는 의미 판단의 세 항목('결과가 이미 알려진 질문'·'모호한 기준'·'독립 판정')이다(M15-D9). 필수 항목·시각 순서·선행 마감은 서버가 검사하고, 유동성은 설정이 있는지만 서버가 본다 — 값이 알맞은지는 체크리스트에서 빠졌다(담보·예산 부족은 승인을 막지 않고 개장 때 공개 보류가 된다 — [공개 직전 재확인과 공개 보류](#공개-직전-재확인과-공개-보류-406-adr-0228)). 옛 '시각 순서'·'선행 마감' 항목이 맡던 판단 — 발표 일정이 없으면 '없음'이 맞는지, 경기는 시작 전·선거는 투표 종료 전에 마감하는지, 거래 기간과 시각 사이의 간격이 알맞은지 — 은 '결과가 이미 알려진 질문'을 확인할 때 본다(ADR-0224 I-14). '동일 조건의 중복'은 체크리스트에서 빠졌고 유사 중복의 경고는 P44(#437)이다 — 그때까지 검수 칸의 '같은 조건의 진행 중인 시장' 목록을 보고 승인한다(ADR-0224 I-9). 반려 사유 목록은 전처럼 여덟 항목과 기타다.
- **이미 있는 시장.** 0092 전에 승인된 시장과 개장 예정·거래 중·그 뒤의 시장(데모 547개 포함)은 다시 검사하지 않는다. 0092 전에 검수 제출해 기다리는 시장은 검사 기록이 없어도 승인이 그때 검사한다. 0090 때 있던 시장과 시드 시장의 필수 항목은 전처럼 `legacy_open_items`대로다(M15-D40) — 경고는 모든 시장에 같다.
- **예정 개장 시각 변경.** 개장 예정 시장은 다시 검사하지 않지만, 예정 개장 시각을 사건 기한(또는 발표 예정 시각)과 같은 분이거나 뒤로 옮기거나 그 날짜가 이미 지났으면 날짜로 확인되는 결과 선공개라 거절된다. 그런 시장은 초안으로 되돌려 날짜를 고친다(ADR-0224 I-15).
- **늦어진 개장.** 승인은 사건 기한이 예정 개장 시각(지났으면 승인 시각)보다 뒤인지만 본다. 승인한 시장이 금고 부족·위험 단계 미정·원장 보류 등으로 개장 예정으로 기다리는 사이 사건 기한이나 발표 예정 시각이 지나면, 개장이 열기 전에 날짜를 다시 보고 열지 않는다 — 관리자 목록·상세에 '공개 보류: 결과 선공개(사건 기한·발표 시각 경과)'가 보인다(#406, ADR-0228). 그 시장은 시간이 지나도 풀리지 않으므로 초안으로 되돌려 시각을 고치거나 열지 않고 끝낸다([공개 직전 재확인과 공개 보류](#공개-직전-재확인과-공개-보류-406-adr-0228)).

- **시드 일괄 개장.** 일괄 승인은 경고 무시 사유를 받지 않는다. 그래서 일괄 준비는 날짜로 확인되는 결과 선공개가 있거나(준비의 예정 개장 시각으로 본다) 경고가 있는 시장을 준비하지 않고 그대로 둔다 — 시드 초안은 초안으로, ADR-0227 전의 시드가 만든 시드 개장 예정 시장은 공개된 개장 예정으로 남는다. 화면의 '날짜로 확인되는 결과 선공개라 제외'·'자동 검증 경고가 있어 제외'다(ADR-0224 결정 6(a)). 준비 뒤 사건 기한이 지났거나 #402 전에 준비한 묶음이라 경고가 있는 시장은 일괄 승인에서 그 줄이 거절되어 검수 중으로 남는다 — 그 시장의 질문 검토 화면에서 하나씩 승인(경고는 사유와 함께)하거나 반려한다(아래 [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)의 5·6). 오너 답(2026-12-12 '시드 문안 고치기', ADR-0224 I-7)대로 일괄 승인은 경고 무시 사유를 받지 않는 채로 두고, #405(ADR-0227)가 시드 데이터(`SEED_MARKETS`, 시드 목록)의 문안을 경고가 나지 않게 고친다 — 제목·예외 칸·배경만이고, 새 DB와 재초기화의 시드에만 들어간다. 이미 있는 시장(운영의 547개 포함)의 문안은 바뀌지 않는다([시드 초안](#시드-초안-adr-0227)).

## 질문 검토 화면 (#403, ADR-0225)

검수 대기(`/admin/markets/reviews`)에서 질문을 누르면 그 시장의 질문 검토 화면(`/admin/markets/reviews/<시장 id>`)이 열린다. 시장 상세의 '질문 검토' 카드의 '질문 검토 화면 열기'로도 간다. 승인·반려·초안으로 되돌리기·예정 개장 시각 변경과 검수 기록은 이 화면의 검수 칸에 있다 — 시장 상세에는 없다. 개장 예정 시장의 안내 — 예정 개장 시각에 자동으로 열린다는 것, 거래 마감 시각이 지나 열리지 않는다는 노란 경고(초안으로 되돌리는 곳은 이 화면이다), 시드 개장 예정 시장의 안내와 시드 시장 일괄 개장 링크 — 는 이 화면의 검수 칸과 시장 상세의 '질문 검토' 카드 둘 다에 보인다(ADR-0100). 초안의 '검수 제출'과 '검수 제출 전에 채우거나 고칠 항목', 내용을 고치는 수정 칸은 시장 상세에 남는다(N07 §9 '질문 검토 화면은 왼쪽에 사용자 노출 미리보기, 오른쪽에 근거·검증 오류·설정·승인 버튼을 둔다').

- **왼쪽 — 사용자 노출 미리보기.** 회원 화면의 카드·배경(근거 링크 포함)·규칙을 회원 화면의 구성요소 그대로 보인다. 개장 전 시장의 카드는 관리자 폼의 미리보기처럼 거래가 열린 때의 모양(거래 중, 체결 없음, 참여자 0)이고, 공개된 시장은 그 값이다. 승인 뒤 회원이 먼저 보는 개장 예정 배지의 카드는 아니다. 규칙은 시장의 지금 상태로 그려 개장 전 시장에는 예정 개장 시각 줄이 있다(ADR-0225 I-4). 머리의 배지는 지금 내용 버전이다. 카드 아래에 회원 상세와 같은 핵심 규칙이 보인다(#457, ADR-0240). 승인 전에 조건과 마감, 판정 출처를 대조한다.
- **오른쪽 — 근거.** 질문마다 모은 근거 자료가 들어갈 자리다. 지금은 '이 질문에 모은 근거 자료가 없습니다.'다 — 배경 근거 링크는 미리보기의 배경에 있다.
- **오른쪽 — 자동 검증.** [자동 검증](#자동-검증-402-adr-0224)의 한 줄과 검사한 버전·시각, 그 아래 검사마다 한 줄 — 통과·오류·경고, 검사 이름, 걸린 것(빠진 항목, 어긴 시각 순서, 선행 마감 간격, 주소가 빈 출처, 지난 날짜, 제목과 YES 조건의 비교어, 빠진 예외 경우, 배경의 문장 수, 확인할 링크, 유사 시장 후보, 일정 모순). 초안과 검수 중인 시장에만 있고, 개장 예정과 그 뒤에는 '자동 검증은 초안과 검수 중인 시장만 합니다.'다.
- **오른쪽 — 운영 설정.** 시장 상세의 '운영 설정' 카드와 같다 — 봇 설정 버전, 배정 예산(유동성 설정의 지금 버전의 예산 A), 담당 관리자와 '담당 관리자 변경'([배경 근거 링크와 담당 관리자](#배경-근거-링크와-담당-관리자-401-adr-0222)). 이 카드가 검수 칸 바로 위(좁은 화면에서는 바로 앞)에 있어 승인하기 전에 담당자와 배정 예산을 본다 — 검수 칸과 승인 창은 그것을 다시 적지 않는다(ADR-0225 I-6). 프리셋으로 저장한 설정은 이 화면에서 프리셋 이름과 버전도 확인한다. 프리셋과 다른 값이 있으면 경고와 설정 사유가 함께 나온다. 이 화면에서는 예정 개장 시각·카테고리·태그도 보인다(읽기만 — 바꾸는 곳은 그대로다. 카테고리는 미리보기의 카드에, 예정 개장 시각은 미리보기의 규칙에도 있다).
- **오른쪽 — 검수 칸.** 승인('승인하고 공개 준비' — #404)은 체크리스트 세 항목과 사유, 경고가 있으면 경고 무시 사유, 그리고 공개 방식(즉시 공개·예약 공개 — [승인 해제와 공개 방식](#승인-해제와-공개-방식-404-adr-0226))이다. 자동 검증에 오류가 있으면 승인 단추가 꺼진다 — 저장된 예정 개장 시각에 견준 결과 선공개만이고 그 날짜가 아직 지나지 않았으면 켜진 채이고 공개 방식이 푼다([자동 검증](#자동-검증-402-adr-0224)의 예외). 반려·되돌리기·예정 개장 시각 변경, 같은 조건의 시장, 시드 개장 예정 시장의 안내, 검수 기록은 예전 시장 상세의 검수 칸 그대로다.
- **화면 폭.** 넓은 화면(1024px 이상)에서는 두 칸, 좁은 화면에서는 미리보기 다음에 오른쪽 칸들이 위에서 아래로 온다. 관리자 화면의 폭은 그대로다.
- **이 화면이 바꾸지 않는 것.** 승인·반려·되돌리기·예정 개장 시각 변경의 서버 규칙과 기록, 시장의 읽기(같은 관리자 시장 상세 API), 회원 화면. 열린 시장 547개(ADR-0214)는 검수 대기에 없고, 그 화면에서는 검수 기록과 운영 설정만 볼 수 있다.

## 승인 해제와 공개 방식 (#404, ADR-0226)

검수 제출 뒤에도 시장을 고칠 수 있다(N07 §4.3, M15-D10). 고칠 때마다 새 내용 버전이 되고, 승인은 화면이 읽은 최신 버전만 받는다.

- **검수 중.** 시장 상세의 수정 칸과 유동성 설정이 초안처럼 열린다('고칠 때마다 새 내용 버전이 되고, 승인은 최신 버전으로 합니다. …'). 다만 검수 제출 뒤의 변경이라 내용(질문·배경·규칙 항목·시각)이나 예정 개장 시각을 바꾸는 저장은 확인 창에서 수정 사유를 받는다(ADR-0226 I-10, ADR-0093 결정 3 '#78'·M15-D10) — 사유는 수정 기록(관리자 작업 기록)에 남는다. 유동성 설정은 원래 사유를 받는다. 카테고리·태그·이미지·주소만 바꾸면 묻지 않는다. 초안으로 연 수정 화면을 그사이 다른 관리자가 검수 제출했으면 저장이 「이 화면을 연 뒤 시장이 검수 제출되었습니다 …」로 거절된다. 담당 관리자는 '운영 설정'의 '담당 관리자 변경'으로 바꾼다. 기다리는 검수 요청은 그대로이고, 고치기 전에 연 승인 창은 '최신 버전이 아님'으로 거절된다 — 질문 검토 화면을 다시 읽고 승인한다.
- **시드 시장 일괄 개장으로 준비된 검수 중 시장(ADR-0226 I-9).** 준비가 정한 봇 설정 버전과 예정 개장 시각은 일괄 승인과 개장이 그대로 쓰므로 바꾸지 못한다 — 유동성 저장과 다른 예정 개장 시각은 「시드 시장 일괄 개장으로 준비된 검수 중 시장은 …」으로 거절된다. 바꾸려면 초안으로 되돌려 고친 뒤 다시 검수 제출한다(그 시장은 묶음에서 빠지고 하나씩 승인한다). 다른 항목은 고칠 수 있고, 고친 시장은 새 버전이라 일괄 승인에서 '최신 버전이 아님'으로 거절되므로 그 시장의 질문 검토 화면에서 하나씩 승인한다.
- **개장 예정(승인된 시장).** 질문·배경·규칙 항목·시각(거래 마감·발표 예정·예정 판정·판정 기준 시간대)이나 유동성 설정(봇 설정·배정 예산)을 바꾸면 저장 전에 확인 창이 묻고 수정 사유를 받는다(유동성 설정은 그 사유 — ADR-0226 I-10). 저장하면 승인이 해제되어 검수 중으로 돌아간다 — 공개 화면에서 내려가고, 예약한 개장·마감 잡이 지워지며, 바꾼 관리자를 요청자로 검수 대기에 다시 온다. 검수 기록과 이벤트 로그에 '승인 해제'(새 버전, 해제된 승인 버전, 바뀐 항목, 사유)가 남는다. 검수 중에 연 수정 화면이나 유동성 설정 창을 그사이 다른 관리자가 승인했으면 저장이 거절된다 — 해제를 안다는 표시(`releaseApproval`)는 개장 예정에서 연 확인 창만 보내므로 검수 중에 적은 사유만으로는 승인이 해제되지 않는다(유동성 설정 창은 상태가 바뀌면 저장 전에 「설정 버전이나 시장 상태가 바뀌었습니다 …」로 멈춘다). 화면을 새로 고친 뒤 해제 안내를 보고 사유와 함께 저장한다. 검수 중에 수정 칸의 예정 개장 시각을 고쳐 두었더라도 화면이 승인된 시장을 읽으면 그 칸은 저장된 시각으로 돌아가고, 그 전에 보낸 저장은 예정 개장 시각 칸 아래에서 「이 시장은 승인되었습니다 …」로 거절된다. 카테고리·태그·이미지만 바꾸면 승인은 그대로이고 사유도 묻지 않는다(태그를 모두 빼지는 못한다). 예정 개장 시각은 질문 검토 화면의 '예정 개장 시각 변경'으로, 담당 관리자는 '담당 관리자 변경'으로 사유와 함께 바꾸고 승인은 그대로다 — 수정 칸의 예정 개장 시각은 꺼져 있다. 금고·봇 배정·원장은 움직이지 않는다(배정은 개장 때만 한다). 기다리던 시장 취소 요청은 해제된 뒤에는 승인되지 않는다.
- **시드 개장 예정 시장(ADR-0227 전의 시드가 공개한 것).** 검수를 거치지 않아 해제할 승인이 없다 — 수정·유동성 저장이 거절되고, 초안으로 되돌린 뒤 고친다([시드 개장 예정 시장](#시드-개장-예정-시장-adr-0210)).
- **개장 뒤.** 그대로다 — 규칙은 2인 보충, 거래는 일시 중단·조기 마감·취소로 다룬다. 열린 시장은 검수로 돌아가지 않는다.

**공개 방식(M15-D11).** 예정 개장 시각은 초안의 선택 항목이다 — 비워도 검수 제출된다. 승인 창의 '공개 방식'에서 고른다.

- **즉시 공개.** 승인한 시각이 예정 개장 시각이 되고, 승인한 뒤 워커가 곧(개장 잡, 늦어도 매 분 확인에서) 연다. 이벤트 로그의 열림은 시스템이다.
- **예약 공개.** 고른 시각(KST, 분 단위)에 워커가 연다. 지금보다 뒤, 거래 마감 시각보다 앞, 사건 기한·발표 예정 시각보다 앞이어야 한다 — 어기면 예약 시각 칸 아래에서 거절된다.
- 창은 저장된 예정 개장 시각이 앞이면 '예약'에 그 시각을, 지났으면 '즉시'를 미리 고르고, 없으면 고를 때까지 승인이 꺼져 있다. 창을 연 뒤 다른 관리자가 예정 개장 시각을 바꾸면(검수 중의 그 변경은 내용 버전을 올리지 않는다) 창이 「이 창을 연 뒤 예정 개장 시각이 바뀌었습니다 …」로 멈춘다 — 닫고 다시 연다. 화면이 그 변경을 아직 읽지 못했어도 승인은 창이 읽은 예정 개장 시각을 함께 보내고, 서버가 시장 잠금 아래에서 견주어 같은 말로 거절한다(ADR-0226 I-6). 고른 공개 방식은 검수 기록의 승인 줄에 남는다. 승인한 시장은 어느 쪽이든 '개장 예정'으로 공개된다.
- 자동 검증은 저장된 예정 개장 시각으로 본다. 그 시각이 사건 기한·발표 예정 시각과 같거나 뒤라서 '결과 선공개(날짜)' 오류만 있고 그 날짜가 아직 지나지 않았으면, 자동 검증 줄이 「오류(지금의 예정 개장 시각 기준 — …)」로 보이고 승인은 꺼지지 않는다 — 즉시 공개나 그 날짜보다 이른 예약 시각을 고르면 승인되고, 늦은 예약 시각은 창이 거절한다(ADR-0226 I-11).
- 시드 시장 일괄 개장(아래)은 공개 방식을 고르지 않는다 — 준비가 넣은 예정 개장 시각으로 전처럼 연다.

## 공개 직전 재확인과 공개 보류 (#406, ADR-0228)

개장 예정 시장은 예정 개장 시각이 되면 워커가 연다(개장 잡과 매 분 개장 스캔, ADR-0100). 열기 전에 서버가 시장을 다시 확인하고(N07 §4.4, M15-D12), 하나라도 걸리면 열지 않고 개장 예정으로 둔다. 승인할 때 예정 개장 시각이 이미 지났거나 '즉시'로 승인한 시장, 예정 개장 시각을 지난 시각으로 옮긴 시장도 같은 확인을 지난다.

**공개 보류는 표시다.** 새 상태가 아니다. 예정 개장 시각이 됐는데 열리지 않은 개장 예정 시장에 관리자에게만 '공개 보류: <사유>'가 보인다 — 회원에게는 '개장 예정' 그대로다.

- **어디서 보나.** 관리자 시장 목록(`/admin/markets`, '개장 예정'으로 거르면 편하다)의 줄에 주황 배지 '공개 보류: 사유 · 사유'. 시장 상세의 '질문 검토' 카드와 질문 검토 화면의 검수 칸에 같은 줄과 안내, 마지막 확인 시각, 재확인 규칙(`v1` — 0094 전의 시도는 '재확인 도입 전 기록'), 금고 사유면 필요 금액·금고 잔액. 안내는 아래 표에서 할 일이 '초안으로 되돌려'인 사유(거래 마감 시각 지남·승인 버전 불일치·결과 선공개(날짜)·선행 마감 부족·유동성 설정 없음·봇 배정 승인 확인 안 됨)가 하나라도 있으면 되돌려 고친 뒤 다시 검수 제출하라고 하고, 아니면 사유가 풀리면 다음 스캔에 열린다고 한다. 봇 칸의 '마지막 개장 처리'는 첫 사유다.
- **언제 바뀌나.** 매 분 개장 스캔이 다시 확인해 사유를 덮어쓴다. 사유가 모두 풀리면 다음 스캔에 자동으로 열린다. 예정 개장 시각이 막 지났거나('즉시' 승인 포함) 보류를 막 풀어 다음 확인을 기다리는 시장은 공개 보류가 아니다 — 개장 예정 안내 그대로이고 곧 열린다. 막는 사유 없이 예정 개장 시각(또는 마지막 확인)에서 5분이 넘도록 확인되지도 열리지도 않으면 '공개 보류: 확인 대기'다(ADR-0228 I-12).

**사유와 할 일.** 어떤 사유도 관리자의 사유로 넘기지 못한다 — 아래의 '결과 선공개 의심' 보류만 관리자가 걸고 푼다.

| 공개 보류의 사유                                  | 뜻                                                                    | 할 일                                                                                                                                                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 담보·예산 부족                                    | 금고의 가용 Coin이 이 시장의 배정 예산보다 적다(M15-D9)               | 금고 발행을 요청하고 다른 관리자가 승인한다([금고 발행과 마켓메이커 실행 확인](#금고-발행과-마켓메이커-실행-확인-129)). 다음 스캔에 한도도 확인한다. 예산을 줄이려면 초안으로 되돌려 고친 뒤 다시 검수 |
| 시장 수 한도                                      | 새로 배정하면 동시 봇 지원 시장 수 한도를 넘는다                      | 지급 완료·취소된 시장의 봇 자금 회수 완료를 확인한다. 1개에서 3개로 늘리는 절차는 아래 '첫 개장과 시장 늘리기'를 따른다                                                                                |
| 배정 총액 한도                                    | 미회수 시장의 배정 총액에 새 시장의 A를 더하면 한도를 넘는다          | 회수 완료를 확인한다. A를 줄여야 하면 초안으로 되돌려 고친 뒤 다시 검수한다                                                                                                                            |
| 금고 준비 안 됨·금고 불일치·봇 자금 불일치        | 금고 계정이 없거나 장부가 맞지 않는다                                 | 첫 발행 전이면 발행. 불일치면 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)                                                                                                                        |
| 원장 보류                                         | 대사 보류 복구가 승인을 기다린다                                      | [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)의 복구 승인                                                                                                                                          |
| 유동성 설정 없음                                  | 봇 설정·배정 예산이 없다(옛 시장)                                     | 초안으로 되돌려 유동성 설정을 넣고 다시 검수 제출([개장 전 유동성 설정](#개장-전-유동성-설정-72-adr-0122))                                                                                             |
| 봇 위험 단계 설정 미정·오류                       | 전역 위험 단계 세 값이 없거나 맞지 않는다                             | 출시 설정의 위험 단계 세 값([SETTINGS.md](SETTINGS.md#마켓메이커-위험-단계-설정-129))                                                                                                                  |
| 봇 배정 승인 확인 안 됨·운영 마켓메이커 계정 없음 | 승인이 고정한 유동성 버전이 지금 버전과 다르거나, 봇 계정이 없다      | 초안으로 되돌려 다시 검수. 봇 계정은 [운영 마켓메이커 계정](#운영-마켓메이커-계정-115-adr-0108)                                                                                                        |
| 승인 버전 불일치                                  | 지금 내용 버전이 승인한 버전이 아니다(지금의 길로는 생기지 않는 방어) | 초안으로 되돌려 확인하고 다시 검수                                                                                                                                                                     |
| 결과 선공개(사건 기한·발표 시각 경과)             | 사건 기한이나 발표 예정 시각이 지났다                                 | 풀리지 않는다. 초안으로 되돌려 시각을 고치거나, 결과가 이미 알려졌으면 열지 않고 끝낸다([거래 없는 시장의 취소](#거래-없는-시장의-취소-20-adr-0117)의 개장 예정 시장 취소)                             |
| 선행 마감 부족                                    | 거래 마감이 발표 예정 시각보다 저장한 간격만큼 앞서지 않는다          | 초안으로 되돌려 거래 마감이나 발표 예정 시각을 고친다                                                                                                                                                  |
| 결과 선공개 의심                                  | 관리자가 건 보류(아래)                                                | 확인한 뒤 관리자 한 명이 사유와 함께 푼다                                                                                                                                                              |
| 거래 마감 시각 지남                               | 열기 전에 거래 마감이 왔다 — 열리지 않는다                            | 초안으로 되돌려 시각을 고친다(질문 검토 화면의 노란 경고)                                                                                                                                              |
| 개장 처리 실패                                    | 개장 트랜잭션이 실패해 되돌렸다                                       | 다음 스캔이 다시 한다. 되풀이되면 워커 로그를 본다                                                                                                                                                     |
| 확인 대기                                         | 막는 사유 없이 5분이 넘도록 개장 처리가 확인하지 않았다               | 워커가 도는지 본다(헬스 체크·로그). 돌면 다음 스캔이 확인한다                                                                                                                                          |

**'결과 선공개 의심' 보류(M15-D12).** 결과가 이미 알려졌을 수 있다는 제보나 기사를 보면 질문 검토 화면의 검수 칸 '결과 선공개 의심 보류'로 사유와 함께 건다 — 검수 중·개장 예정 시장, 관리자 한 명. 걸린 동안 예정 개장 시각이 와도 열리지 않는다(목록·상세에 '결과 선공개 의심 보류 중', 기한이 되면 '공개 보류: 결과 선공개 의심'). 확인을 마치면 같은 칸의 '보류 해제'로 사유와 함께 푼다 — 관리자 한 명, 건 관리자도 된다. 해제 창은 열 때 보던 보류(창에 그 사유가 보인다)만 푼다 — 그 사이 다른 관리자가 풀고 새로 걸었으면 거절되고 화면이 새 보류를 다시 읽는다. 그러면(또는 창을 연 뒤 보류가 풀렸거나 바뀌었으면) 창의 확인 단추가 꺼지니 창을 닫고 지금의 보류를 확인한 뒤 다시 연다. 시드가 검수 없이 공개한 개장 예정 시장(ADR-0210)에는 걸 수 없다 — 그 시장은 그대로는 열리지 않는다. 푼 시장은 다른 사유가 없으면 곧(개장 잡, 늦어도 다음 스캔) 열린다. 초안으로 되돌려도 보류는 남고(ADR-0228 I-4) 초안에서도 풀 수 있다. 걸고 푼 일은 검수 기록·시장별 작업 이력·감사 기록에 사유와 함께 남는다. 결과가 정말 알려졌으면 풀지 말고 열지 않고 끝낸다(개장 예정 시장의 취소).

**공개 준비 경고(M15-D14).** 개장 전 시장의 담당 관리자(또는 0091 전에 승인된 시장의 '승인한 관리자')가 관리자 권한을 잃었거나 계정을 닫았으면 목록·상세·질문 검토 화면에 '공개 준비 경고'가 보인다. 개장을 막지 않는다(ADR-0228 I-5). 관리자 상세의 '운영 설정' → '담당 관리자 변경'에서 지금 관리자를 사유와 함께 고르면 사라진다.

**읽기만 하는 확인.** 공개 보류인 시장과 그 사유(개장 시도 기록 — 시도마다 덮어쓴다):

```sql
BEGIN READ ONLY;
SELECT m.slug, m.scheduled_open_at, a.last_attempt_at, a.hold_reasons, a.reason,
       a.recheck_version, a.required_coin, a.available_coin
FROM markets m
LEFT JOIN market_maker_open_attempts a ON a.market_id = m.id
WHERE m.status = 'scheduled' AND m.scheduled_open_at <= now()
ORDER BY m.scheduled_open_at;
ROLLBACK;
```

`hold_reasons`가 NULL인 행은 0094 전의 시도(사유는 `reason` 하나)다. 유동성 설정이 없는 시장은 스캔이 고르지 않아 행이 없을 수 있다 — 화면은 그것을 지금 읽어 '유동성 설정 없음'으로 보인다.

## Claude 생성 워커 (#432, ADR-0237)

1. **배포 직후.** 워커가 거래 봇과 분리된 `generation` 큐를 받는다. 일반 수집 후 승인한 피드의 자료로만 분류와 초안 작성을 시도한다. 질문별 검토는 관리자의 요청으로만 실행한다. 키·결제 계정·출시 설정을 넣지 않아도 배포된다. 재초기화 전의 데모에서는 생성 설정과 수집을 켜지 않는다.
2. **실제 사용 전.** 오너가 계정·결제와 하루 및 한 달의 USD 상한을 정한다. [공급자 인증 안내](https://platform.claude.com/docs/en/api/overview)에 따라 해당 워크스페이스 전용 키를 쓴다. 조직 범위 키에 필요한 워크스페이스 헤더는 보내지 않는다. [비밀값 절차](../terraform/README.md)에 따라 `anthropic_api_key`를 SSM에 반영하고 워커를 재배포한다. 키를 이슈·기록·로그에 적지 않는다. `/admin/settings`에서 관리자 한 명이 사유를 적고 모델과 두 상한을 각각 승인한 뒤 'Claude 생성 켜기'를 마지막에 참으로 승인한다. 표시가 '승인됨'인 값만 쓴다. 중단할 때는 켜기를 거짓 또는 미정으로 바꾼다. 이미 시작한 요청은 취소되지 않는다.
3. **실행 확인.** `claude_runs`에서 실행 ID·종류·계기·모델·프롬프트 버전·상태·토큰 수와 비용을 확인한다. `disabled`면 네 설정과 키 유무를, `no_categories`면 자동 생성 허용 카테고리를, `invalid_input`이면 입력 길이와 형식을 확인한다. `invalid_response`는 응답 검증 실패로 비용은 발생할 수 있다. `provider_error`나 오래 남은 `running`은 과금이 불확실하므로 같은 일을 새 ID로 다시 보내기 전에 공급자 사용량과 대조한다. 응답 원문을 남기지 않는다.
4. **비용 확인.** 실행을 시작한 한국 날짜와 달을 기준으로 계산한다. `cost_usd_e_7`이 없으면 `reserved_usd_e_7`를 대신 더하고, 합을 10,000,000으로 나누면 USD다. 한도를 바꾼 뒤에는 새 한도로 알림을 판단한다. 다음 한 건의 최대 예상액까지 담을 수 없으면 `budget_blocked`로 남기고 관리자 → 알림에 `claude_budget_limit`을 남긴다. 잔여 한도가 Haiku 0.50256 USD 또는 Opus 4.02048 USD보다 작으면 해당 모델을 부르지 않는다. 가격·문맥 길이·출력 한도가 바뀌면 켜기 전에 계산과 시험을 갱신한다.
5. **개발과 CI.** 로컬에서 키가 필요하면 워커만 읽는 `apps/worker/.env`에 `ANTHROPIC_API_KEY`를 둔다. 공용 `.env`에는 넣지 않는다. 가짜 응답 모드(`CLAUDE_FAKE_RESPONSES=true`)는 키 없이 같은 검증을 거친다. 운영 환경에서는 가짜 모드로 시작할 수 없다. 가짜 실행은 `fake=true`로 분리하고 실제 한도에 더하지 않는다. 외부에 알림을 보내지 않는다.
6. **되돌리기.** 먼저 생성을 끈다. 이미 시작한 실행과 큐의 대기 작업을 확인한다. 이전 워커는 이 큐를 소비하지 않으므로 같은 ID로 중복 등록하지 않는다. 마이그레이션 0101의 실행 기록은 유지한다. 배포 시 워커는 종료 요청부터 최대 45초, Compose는 최대 50초를 기다린다. 처리 중이던 요청이 끊기면 위 3에 따라 확인한다.

## 카테고리 자동 생성 허용과 범위 설명 (#407, ADR-0229)

관리자 메뉴 주제·시리즈의 '카테고리'(`/admin/categories`)에서 카테고리마다 '자동 생성 허용'과 '범위 설명'(N07 §2.1의 '주요 대상')을 보고 바꾼다. 줄마다 '자동 생성 허용'·'자동 생성 꺼짐'·'자동 생성 제외(스포츠)' 배지와 '범위 설명: …'(없으면 '없음')이 보인다. 회원 화면과 공개 카테고리 목록에는 없다.

- **뜻.** 자동 생성 허용은 자동 생성(생성기, #432부터)이 질문의 카테고리로 그 카테고리를 고를 수 있는지다. 켜 두어도 숨긴 카테고리, 숨긴 상위 아래의 카테고리, 보이는 하위 카테고리가 있는 상위는 쓰이지 않는다 — 새 시장을 둘 수 있는 카테고리만 쓰인다(`readAutoGenerationCategories`). 생성기 전체의 켜기·끄기는 따로 출시 설정이다('Claude 생성 켜기', #432 — ADR-0215 결정 7). 자동 생성이 만든 질문은 초안이고 질문 검토에서 승인해야 공개된다. 범위 설명은 그 카테고리가 다루는 주요 대상(예: 정치·정책 — 선거, 정책 발표, 법안 처리, 공공기관 결정)이고 생성기의 분류 입력(#441)이 쓴다. 스포츠는 이번 초기 자동 생성 범위에서 뺀다(M15-D1) — 스포츠(주소 `sports` — 재초기화 전 운영의 트리에 시드가 넣었던 것, ADR-0209. 새 시드 트리에는 없다)와 그 하위 카테고리는 켤 수 없고(줄에 '자동 생성 제외(스포츠)', 켜기 단추 없음, API도 거절), 생성기가 쓸 읽기도 뺀다. 이름을 바꿔도 주소로 안다. 다른 주소로 만든 스포츠 카테고리는 여기서 알 수 없으니 켜지 않는다 — 그 거부는 #441의 서버 검사다(ADR-0229 I-4).
- **처음 값.** 마이그레이션 0095 전에 있던 카테고리(운영의 지금 트리)와 새로 만든 카테고리는 모두 꺼짐·범위 설명 없음이다. 재초기화 전에는 운영의 카테고리를 꺼진 채 둔다(M15-Q6) — 화면은 막지 않으니 이 지침과 생성기 전체의 켜기('Claude 생성 켜기', 미정이면 생성 없음)가 지킨다(ADR-0229 I-10). 초안을 받으려면 별도로 피드의 전송과 하루 초안 상한 등 생성 설정을 승인해야 한다. 재초기화 뒤에는 새 시드 트리의 다섯이 모두 켜짐과 N07 §2.1의 '주요 대상'을 범위 설명으로 들어간다([시드 카테고리 트리](#시드-카테고리-트리-408-adr-0231) — 시드의 첫 값이라 변경 기록에는 없다).
- **켜기·끄기.** 줄의 '자동 생성 켜기'를 누르고 확인 창에서 확인한다. '자동 생성 끄기'는 확인 없이 바로 끈다. 관리자 한 명으로 되고 사유는 받지 않는다(다른 카테고리 쓰기와 같다 — ADR-0229 I-2). 숨긴 카테고리도 켜고 끌 수 있고, 숨겨도 값은 그대로다.
- **범위 설명 바꾸기.** 줄의 '범위 설명 바꾸기'를 눌러 칸에 주요 대상을 쉼표로 나눠 적고 저장한다. 한 줄로 200자까지이고(줄바꿈과 겹친 공백은 공백 하나로 저장되고, 200자는 그렇게 접은 뒤에 센다), 비우고 저장하면 범위 설명이 없어진다.
- **기록.** 켜기·끄기·범위 설명 바꾸기는 바뀐 것이 있을 때만 관리자 작업 기록(`category_auto_generation_allow`·`category_auto_generation_disallow`·`category_scope_update`)에 담당자·시각·전후 값을 남기고, 트리 아래 '변경 기록'에 곧바로 보인다([카테고리 변경 기록](#시장별-작업-이력과-카테고리-변경-기록-145-adr-0164)).

**확인(읽기만).** 켜져 있거나 범위 설명이 있는 카테고리:

```sql
SELECT id, slug, name_ko, parent_id, is_active, auto_generation_allowed, scope_description
FROM categories
WHERE auto_generation_allowed OR scope_description IS NOT NULL
ORDER BY parent_id NULLS FIRST, sort_order, id;
```

## 시드 카테고리 트리 (#408, ADR-0231)

빈 DB와 재초기화의 시드는 카테고리를 N07 §2.1의 다섯 대분류만으로 넣는다(M15-D1) — 정치·정책(`politics`), 경제·기업(`economy`), 사회·교육(`society`), 과학·IT(`tech`), 문화·엔터(`culture`) 그 차례로, 하위 분류·스포츠·날씨 카테고리 없이. 다섯 모두 자동 생성 허용이 켜져 있고 범위 설명은 §2.1의 '주요 대상'이다(예: 사회·교육 — 수능, 입시, 교통, 주요 사회 일정). 시드가 넣은 첫 값이라 변경 기록에는 없다. 켜져 있어도 생성기와 'Claude 생성 켜기'가 없거나 미정이면 아무것도 생성하지 않는다(M15-D6).

- **언제 넣는가.** 카테고리 표가 비었을 때만이다(새 DB, [재초기화](RESET.md)). 그러면 `[db:seed] categories: 5 inserted into an empty tree …`가 찍힌다. 카테고리가 하나라도 있으면 — 재초기화 전의 운영(일곱과 세부 30개, ADR-0209)처럼 — 시드는 아무것도 넣지도 바꾸지도 않고 `[db:seed] categories: the database has its tree already — none inserted, none changed; …`를 찍는다. 그래서 배포가 운영의 카테고리와 시장의 분류를 바꾸지 않고 새 최상위(사회·교육)도 생기지 않는다(M15-Q6 '재초기화 뒤부터'). 쓰는 중인 DB에 다섯을 들이려면 아래 카테고리 화면에서 만든다.
- **그 뒤의 트리는 운영자의 것.** 다섯의 이름·순서·숨김·자동 생성 허용·범위 설명과 하위 분류는 관리자 → 카테고리(`/admin/categories`)에서 바꾸고 더한다(위 절, #17). 다시 도는 시드는 되돌리지 않는다. 하위를 더한 카테고리에는 새 시장을 넣지 못한다(ADR-0093 #172 1항). 이 규칙은 그 카테고리에 이미 있는 초안에도 걸린다 — 재초기화 뒤의 시드 초안은 모두 다섯 아래에 있으므로, 다섯 가운데 하나에 **보이는** 하위를 더하면 그 카테고리의 시드 초안은 하위로 옮기거나 하위를 숨길 때까지 검수 제출이 '카테고리' 개설 항목으로 막히고 시드 시장 일괄 개장에서도 개설 항목이 빠진 시장으로 세어진다(예: 사회·교육 아래 '날씨' 하위를 보이게 만들면 날씨 시드 초안 65개). 그러니 하위를 더하기 전에 그 카테고리의 시드 초안을 승인하거나 하위로 옮기고, 아니면 하위를 숨긴 채 만들어 시드 초안을 옮긴 뒤 보인다(숨긴 하위는 막지 않는다, ADR-0231 I-16).
- **시드 시장의 자리.** 시드 시장과 시드 목록은 다섯 아래의 초안이다([시드 초안](#시드-초안-adr-0227)) — 날씨 시장은 사회·교육에 두고 첫 태그가 '날씨'다(N07 §2.1 '날씨는 사회·교육 내 생활 태그로 시작한다'). 스포츠 시장은 시드에 없다. 시드는 시장을 하위가 없는 최상위 카테고리에만 두므로, 그 주소의 카테고리가 없거나 하위가 있으면 그 시장을 경고하고 건너뛴다(`market <slug>: not seeded — its category "<slug>" is not in the tree as a top-level category with no sub-category; …`).
- **옛 주소.** 재초기화 전의 운영에서는 트리가 그대로라 옛 `?category=` 주소와 시장 상세의 경로 표시(예: '날씨 › 기온')가 전처럼 열린다. 재초기화 뒤에는 주소를 잇는 넷(`politics`·`economy`·`tech`·`culture`)이 새 카테고리를 열고, 시드가 만들지 않는 주소(`weather`·`sports`·`entertainment`와 옛 세부)는 오류 없이 홈의 빈 목록(제목 '예측시장')을 연다(ADR-0231 I-8). 홈의 '날씨' 칩은 #456이 정한다.
- **개발 DB.** 이미 시드한 개발 DB는 옛 트리 그대로다. 새 트리를 보려면 개발 DB를 비우고 다시 시드한다([RESET.md '로컬 개발 환경'](RESET.md#로컬-개발-환경)).

## 허용 출처와 관심 키워드 (#434, ADR-0233)

관리자 메뉴 주제·시리즈의 '출처'(`/admin/sources`)와 '관심 키워드'(`/admin/interest-keywords`)에서 수집(#438)이 읽을 출처와 찾을 키워드를 둔다. 조건을 갖춘 출처를 켜면 워커가 다음 수집 시각부터 접속한다. 주소를 저장하는 순간에는 접속하지 않는다. 관리자 한 명이 사유 없이 쓰고, 바뀐 것이 있을 때만 관리자 작업 기록(`allowed_source_*`·`interest_keyword_*`)에 담당자·시각·전후 값이 남는다. 지우기는 없다 — 끄고, 다시 켠다.

- **출처.** 출처 하나는 한 호스트(`www.`는 빼고, 하위 도메인은 따로)에서 읽는 수집 주소 하나다. 한 호스트에 출처를 여럿 둘 수 있다 — 여러 기관의 API를 내는 게이트웨이(`apis.data.go.kr`)나 피드가 여럿인 사이트. 같은 수집 주소는 한 출처에만 있고(꺼진 것·제안 포함), 수집 주소가 없는 출처는 호스트마다 하나다 — 같은 도메인을 주소 없이 또 더하면 '이 도메인에는 수집 주소가 없는 출처가 이미 있습니다'로 거절되니 그 출처를 고쳐 주소를 넣거나 새 출처에 주소를 넣는다(ADR-0233 I-4). 줄마다 종류(공식 기관·언론·통신사 — 언론과 API로 읽는 통신사는 수집하지 않는다, 아래 'M15-Q3의 범위'), 읽는 방식(RSS·API — 페이지 긁기는 없다), 수집 주소, 카테고리(없으면 모든 카테고리), 예상 갱신 간격(15분\~366일 — 오래된 출처 알림 #450의 기준, M15-D36), 야간 수집(공식 기관만 00시부터 07시까지 매시 정각에 읽어 보관, M15-D7)이 있다. 도메인은 더한 뒤 바꾸지 않는다 — 잘못 넣었으면 끄고 새로 더한다. 새로 더한 출처는 켜진 채 시작한다. 켜기는 확인 창을 거치고 끄기는 바로 한다.
- **수집 상태.** 줄의 배지 — '수집 대상'(켜져 있고, 공식 기관이거나 RSS로 읽는 통신사이며, 수집 주소가 있고, 카테고리가 없거나 자동 생성에 쓰는 카테고리), '꺼짐', '허용 범위 밖(M15-Q3)'(언론, API로 읽는 통신사), '수집 주소 없음', '쓸 수 없는 수집 주소'(도메인 밖이거나 인증 키를 담은 주소 — 화면과 API는 이런 주소를 받지 않으니 SQL 등 화면 밖에서 쓴 줄에만 나온다. 수집은 이 줄을 읽지 않는다), '자동 생성에 쓰지 않는 카테고리'(자동 생성 허용이 꺼진 카테고리뿐 아니라 숨긴 카테고리, 부모가 숨겨진 카테고리, 보이는 하위 카테고리가 있는 카테고리, 스포츠 — [카테고리 자동 생성 허용](#카테고리-자동-생성-허용과-범위-설명-407-adr-0229). 재초기화 전 운영의 옛 트리는 최상위마다 하위가 있어 최상위에 둔 출처는 자동 생성 허용을 켜도 이 배지다). 수집은 '수집 대상'만 읽는다. 카테고리를 고치면 두 목록이 다시 읽혀 배지가 따라온다.
- **수집 주소.** RSS 피드나 API의 http(s) 주소다. 그 출처의 도메인이나 그 아래 호스트의 주소만 받는다 — `korea.kr` 출처에 `news.korea.kr`의 피드는 되고 다른 호스트는 안 된다. 다른 호스트에서 읽는 API는 그 호스트를 도메인으로 하는 공식 기관 출처를 API마다 새로 더한다(ADR-0233 I-4·I-8) — 기상청 단기예보·기상청 지상관측·에어코리아는 모두 `apis.data.go.kr` 출처 셋(각자의 수집 주소·카테고리·간격), DART의 오픈 API는 `opendart.fss.or.kr`, 서울 열린데이터는 `openapi.seoul.go.kr` 출처다. 그러면 제안 목록의 그 기관 줄(`weather.go.kr`·`data.kma.go.kr`·`airkorea.or.kr`·`dart.fss.or.kr`·`cleanair.seoul.go.kr`)에는 API 주소를 넣을 수 없다 — 그 줄은 꺼 둔 채 두거나, 그 사이트에 RSS가 있으면 읽는 방식을 RSS로 고쳐 쓴다(ADR-0233 결과 5의 표 아래). **인증 키나 비밀번호는 주소에 넣지 않는다** — 주소는 모든 관리자에게 보이고 고칠 때마다 관리자 작업 기록에 그대로 남아 지울 수 없다. 키가 들어갈 자리에는 `{key}`라고 쓴다 — 경로의 한 칸(ECOS의 `https://ecos.bok.or.kr/api/StatisticSearch/{key}/json/kr/1/10/…`)이든 키 칸의 값(`?serviceKey={key}&pageNo=1`)이든, 워커가 출처 번호와 수집 주소에 맞는 비밀값을 요청할 때만 채운다. 키가 있는 수집 주소는 HTTPS여야 하고 다른 주소로 넘겨주면 실패한다. `serviceKey`·`apiKey`·`crtfc_key`·`key`·`service`·`OC`·`appid` 같은 키 칸, 이름이 `key`·`token`·`secret`으로 끝나거나 `passw`가 든 칸(`access_key`·`api_token` 등, 대소문자·`_`·`-` 무시)에 `{key}` 밖의 값이 있거나 `사용자:비밀번호@`가 있는 주소는 화면과 API가 거절한다. 경로에 키를 그대로 넣은 것은 가려내지 못하니 꼭 `{key}`로 쓴다. 저장할 때 접속하지 않는다 — 주소가 안전한지(사설 주소 등)는 수집기가 읽기 전에 본다(#436). 비워 두면 켜져 있어도 수집하지 않는다.
- **제안 목록.** 시드가 시드 시장이 인용한 공식 기관 40개와 연합뉴스를 '제안'으로, 꺼진 채, 수집 주소 없이 넣는다 — 출처가 하나도 없고 관리자가 출처를 쓴 적 없는 DB에만(새 DB, 재초기화, 0098 뒤의 첫 운영 배포). 목록은 ADR-0233 결과 5, 규칙은 결정 4(I-12)다. 운영의 옛 트리에서는 카테고리가 모두 없음이고, 재초기화 뒤에는 다섯에 나뉜다. 읽는 방식과 간격은 제안값이다.
- **켜기 전에(M15-Q3).** 오너가 이 목록을 확인한다(LAUNCH-CHECKLIST '허용 출처 초기 목록 확인'). 그다음 출처마다 사이트에서 RSS·API 주소와 실제 갱신 빈도를 확인해 '고치기'로 넣고 켠다. 통신사 RSS의 이용 조건은 오너가 확인한다.
- **M15-Q3의 범위.** 허용 출처는 공식 기관(RSS·API)과 통신사 한 곳(RSS)이다(ADR-0233 I-16). 언론과 API로 읽는 통신사는 목록에 둘 수 있지만 켜져 있어도 '허용 범위 밖(M15-Q3)'이고 수집하지 않는다 — 오너가 언론 수집을 정하기 전까지다. 통신사 출처는 한 번에 하나(피드 하나)만 켜진다: 다른 통신사 출처가 켜져 있으면 통신사를 더하거나 켜거나 종류를 통신사로 바꾸는 것이 '켜진 통신사 출처가 이미 있습니다'로 거절된다 — 바꾸려면 켜진 것을 먼저 끈다. 같은 통신사의 피드를 여럿 읽는 것은 오너가 정한다.
- **관심 키워드.** 키워드와 카테고리(없으면 모든 카테고리)를 넣어 더한다. 대소문자만 다른 것은 같은 키워드다. 글자는 바꾸지 않고 카테고리만 바꾼다 — 잘못 넣은 것은 끄고 새로 더한다. 켜기·끄기는 바로 한다. 수집 상태는 출처와 같다(수집 주소 칸은 없다).

**확인(읽기만).** 수집 대상인 출처(카테고리의 자동 생성 조건은 빼고 본 것):

```sql
SELECT id, domain, name, kind, method, feed_url, category_id, expected_interval_minutes,
       night_collection, suggested, updated_by, updated_at
FROM allowed_sources
WHERE enabled AND feed_url IS NOT NULL
  AND (kind = 'official' OR (kind = 'wire' AND method = 'rss'))
ORDER BY id;
```

(주소의 호스트와 인증 키 칸은 이 SQL이 보지 않는다 — 화면의 배지 '쓸 수 없는 수집 주소'가 본다.)

기록 — 화면은 줄마다 마지막 변경만 보이므로(ADR-0233 I-17) 지난 변경과 전후 값은 이것으로 본다:

```sql
SELECT a.created_at, p.nickname AS admin, a.type, a.target_type, a.target_id, a.payload
FROM admin_actions a LEFT JOIN profiles p ON p.user_id = a.admin_id
WHERE a.target_type IN ('allowed_source', 'interest_keyword')
ORDER BY a.created_at DESC
LIMIT 50;
```

## 근거 수집 확인 (#436, ADR-0238)

오너가 제안 목록과 이용 조건을 확인하기 전에는 제안 출처를 켜지 않는다. 자동 수집은 다음 일정에 따라 동작한다(#438, ADR-0243). 긴급 입력 화면은 #443에서 연결한다.

- 일반 수집은 매일 한국 시각 08시부터 23시 정각까지 15분마다 총 61회다. 23시 15분에는 실행하지 않는다. 관심 키워드는 제목·본문에서 찾는다. 맞는 키워드가 없어도 근거는 보관한다.
- 야간에는 00시부터 07시까지 매시 정각에 야간 수집을 켠 공식 기관만 읽는다. 통신사는 야간 수집 표시와 관계없이 제외한다. 관리자에게 알리지 않는다.
- 키가 필요한 주소에는 운영자가 `terraform.tfvars`의 `collection_keys`에 출처 번호 `sourceId`, `{key}`가 들어간 정확한 주소 `feedUrl`, 인증 값 `key`를 한 항목으로 등록한다. 출처마다 한 항목만 둔다. 실제 값은 작업 기록·저장소·로그에 적지 않는다. [배포 절차](../terraform/README.md)에 따라 반영한다. 수집 주소를 고치면 이 연결도 갱신해야 한다.
- 끄려면 ‘출처’에서 해당 출처를 끈다. 진행 중인 요청은 끝날 수 있으나 저장 전에 다시 확인한다. 비상 시 모든 출처를 끄고 필요하면 워커를 이전 버전으로 되돌린다. 알림이나 초안 생성을 켜고 끄는 설정과 독립적이다.

- `collection_runs`의 `disabled`는 대상 없음(`source_id IS NULL`), 수집 조건이나 시간대가 바뀐 출처, 키가 없거나 연결할 수 없는 출처(`missing_key`)를 뜻한다. `failed`이면 주소·목적지(`unsafe_url`), 응답 여부와 시간(`unavailable`, `timeout`), 응답 크기와 형식(`too_large`, `invalid_content`), 저장 여부(`persistence_error`)를 확인한다. 인증 값을 주소에 넣거나 내부 주소로 우회하지 않는다.
- 성공 건수는 해당 응답의 고유 주소 수다. 이전에도 읽은 주소를 포함한다. `collection_observations`에서 실행별로 항목과 그때의 지문을 볼 수 있다. 같은 정규 주소에서 내용이 바뀌어 지문이 달라지면 최초 기록과 새 본문을 한 근거로 쓰지 않는다.
- 수집기는 본문을 저장하지 않는다. 출처 이름, 원문 주소, 제목, 발행·수집 시각, 짧은 발췌, 제목과 본문의 지문, 최초 출처 카테고리와 확인된 통신사 식별자만 항목에 남는다. 수집기의 오류를 보고할 때는 실행 번호와 코드만 쓴다. 이전 이미지로 되돌려도 세 표의 기록은 유지한다.

## 이슈 검토와 전송 승인 (#439, ADR-0244)

1. 관리자의 ‘이슈 검토’(`/admin/issues`)에서 근거 원문과 발행·수집 시각, 독립 출처 수를 확인한다. 같은 통신 기사를 옮긴 매체 수만으로는 출처 수가 늘지 않는다. 분류가 생략된 항목도 확인할 수 있다. 최근 기사 기준 30개 이슈씩 열고 각 화면에서 등급순으로 확인한다. 근거는 최근 20건과 최초 기사를 표시한다. 검토 중 근거가 추가되면 다시 열어 확인한다.
2. 거래 중인 시장, 운영 일정, 독립 출처 두 곳 이상의 순서로 살핀다. ‘확인 필요’는 추가 근거를 기다린다. 직접 확인해 초안 대상으로 정할 때는 사유를 남긴다. 승격하면 다음 일반 수집에서 자동 생성 초안의 후보가 된다. 시장을 열려면 별도의 검수가 필요하다.
3. ‘피드별 Claude 전송 승인’에서 주소와 제공 범위를 따로 심사한다. 공개 자료만 다루고 일반인의 개인정보, 회원·관리자 정보와 비공개 자료가 없음을 확인한 HTTPS 피드에 한해 확인란에 표시하고 사유를 적어 승인한다. 불확실하면 미승인으로 둔다. 사유에도 개인정보나 키를 쓰지 않는다.
4. 제공 범위가 바뀌면 즉시 ‘승인 철회’를 누른다. 출처를 수정해도 승인이 풀린다. 승인 철회 전에 비용이 예약된 호출은 끝날 수 있다. 전송 전체를 멈추려면 Claude 생성을 끈다. 수집 자체를 멈추려면 ‘출처’에서 해당 출처를 끈다.
5. 관리자 작업 기록에서 `source_article_approve`, `source_article_revoke`, `issue_promote`를 확인한다. Claude 실행 기록에는 입력 본문이 없다. 야간 자료가 다음 일반 수집에서 빠졌다면 본문 없이 묶고 Claude 분류를 생략한다.

## 질문별 Claude 검토 (#440, ADR-0245)

1. 질문 검토 화면에서 ‘Claude 검토 요청’을 누른다. 열린 창의 저장된 여덟 항목을 모두 확인한다. 공개된 사실만 다루고 일반인의 개인정보, 회원·관리자 정보, 비공개 자료, 연락처, 주소와 키가 없을 때만 확인란에 표시하고 ‘확인한 버전 전송’을 누른다. 해당 버전 하나에만 적용된다. 출처나 피드의 승인과 별개다.
2. 검토 중에는 승인을 기다린다. 화면은 5초마다 최대 1분간 결과를 확인한다. 이후에는 ‘검토 상태 새로고침’을 누른다. 큐에 들어가지 못한 경우에는 ‘대기 작업 다시 요청’에서 같은 버전을 다시 확인한다. 15분 동안 시작하지 못한 요청은 만료된다. 이미 비용을 예약한 실행은 시작 후 15분까지 기다린다.
3. ‘Claude 검토 없음’이면 서버 검사만 적용된다. 생성이 꺼져 있거나 상한이 부족해도 이 표시가 나온다. 관리자 작업 기록의 `market_semantic_review`와 실행 번호로 확인한다. 검토 성공 후에는 같은 버전으로 다시 요청할 수 없다.
4. 경고가 있다면 원자료와 판정 규칙을 확인한다. 잘못 쓴 내용은 수정하고 새 버전에서 검토한다. 그대로 승인할 경우 각 경고를 확인하고 경고 무시 사유를 쓴다. 결과를 이미 알 수 있다는 지적에는 공식 발표처를 직접 확인한 뒤 ‘결과 미확정’ 확인과 근거를 별도로 남긴다. 이미 결과가 나왔거나 확인할 수 없으면 승인하지 않는다.

## 이슈에서 만든 자동 생성 초안 (#441, ADR-0246)

1. 먼저 피드별 전송 심사와 생성 설정을 마친다. 출시 설정의 ‘일반 이슈 하루 초안 상한’은 비용 상한 두 개와 별개다. 처음 상태는 미정이며 기획안의 권장값은 하루 10개다. 관리자 한 명이 사유를 남기고 양의 정수를 승인한 뒤에만 적용된다. 초안 생성만 중단할 때는 이 값을 미정으로 바꾼다.
2. 일반 수집 뒤 이슈 검토 화면에서 생성한 질문을 연다. 자료가 한 곳뿐인 4등급은 승격이 필요하다. 승격해도 승인된 피드에서 같은 기사의 본문을 다시 받지 못하면 다음 수집을 기다린다. 하루 건수를 다 쓴 경우에도 한국 시각 다음 날 새로 수집한 본문으로 시도한다. 야간 보관 자료와 발췌는 초안 작성에 쓰지 않는다.
3. 질문 검토 화면의 ‘자동 생성 초안’에서 발행·수집 시각과 각각의 경과 시간, 생성 당시 검사 결과, 주제와 새 태그 제안을 확인한다. 원문으로 내용과 판정 기준을 대조한다. 주제는 관리자가 직접 연결한다. 태그를 수정할 수 있으며 승인 창에 표시된 순서와 이름대로 승인할 때 새 태그가 생긴다.
4. 담당 관리자와 유동성 등 빠진 개장 항목을 입력한다. 필요한 경우 해당 버전의 전송 범위를 직접 확인하고 Claude 검토를 요청한다. 관리자가 검수 제출과 승인을 하기 전에는 시장이 공개되지 않는다.
5. 쓰지 않을 초안은 ‘초안 폐기’를 선택하고 사유를 남긴다. 반려한 초안은 수정해 제출할 수도 있다. 반려·폐기 후 ‘새 초안 요청’을 선택하면 기존 초안의 수정과 제출이 중지된다. 요청 뒤에 자격을 갖춘 근거를 수집하면 새 초안을 한 번 시도한다. 15분 이상 응답을 받지 못한 실행은 다음 일반 수집에서 실패로 처리한다. 사용료는 예약액으로 계산한다. 다시 요청하려면 최신 상태와 근거를 확인하고 새로 사유를 적는다. 이미 생성된 시장과 이전 검증 이력은 유지된다.

## 이슈 단계와 같은 질문 확인 (#442, ADR-0247)

1. `GET /admin/issues`의 `stageReview`에서 단계, 결과 확정 여부, 최신 확인 여부와 같은 질문의 시장 번호를 확인한다. 보도·검토·발표·효력 발생 시점을 구분한다. 이미 발표된 일을 앞으로 일어날지 묻지 않는다. 같은 질문이 거래 중이면 먼저 기존 시장을 검토한다.
2. 관리자 한 명이 `PUT /admin/issues/:id/stage`에 본인 계정 번호(`expectedAccountId`), 확인한 전체 보도 수(`expectedReports`), 직전 판단 번호(`expectedDecisionId`, 최초에는 `null`), 단계(`stage`), 결과 확정 여부(`resultKnown`), 사유(`reason`)를 보낸다. 409 응답이면 변경된 근거나 다른 관리자의 판단을 확인한 뒤 다시 결정한다. 이슈 상세 화면에서의 처리는 #443에서 연결한다.
3. 검토 중이면 제목과 YES 조건 모두 한국 시간의 사건 기한과 공식 발표 여부를 적는다. 제출과 승인 전에 단계 판단이 최신인지 확인한다. 개장 보류 사유가 `issue_review_required`이면 추가 근거, 이미 알려진 결과, 열린 같은 질문, 제목과 판정 조건을 확인한다. 같은 질문의 자동 생성 시장이 먼저 열린 경우 수동 작성 질문도 보류된다. 수정이 필요하면 승인을 되돌린 뒤 새로 검수한다. 단계가 확정된 기존 사건을 새로 공개하지 않는다.

## 긴급 이슈 입력과 기존 시장 검토 (#443, ADR-0248)

1. 관리자 이슈 목록(`/admin/issues`)에서 ‘긴급 이슈 입력’을 연다. 공개 기사 링크 또는 키워드를 하나 입력하고 ‘수집 요청’을 누른다. 개인정보, 비공개 정보, 인증 정보가 든 링크는 넣지 않는다.
2. ‘내 최근 수집 요청’에서 최근 열 건의 진행 상태와 결과를 확인한다. ‘일부 완료’인 요청도 처리한 결과를 먼저 본다. 아직 분류하지 않은 보관 기사라면 다음 정기 수집 후 내역을 다시 확인한다. 수집한 이슈나 초안을 열고, 실패 사유가 나오면 출처와 전송 승인, 예산, 등급과 단계를 확인한다. 야간에는 새 초안을 만들지 않는다. 목록 밖의 링크는 ‘관리자 입력’ 한 곳으로 표시한다. 긴급 입력만으로는 4등급도, Claude 전송 권한도 바뀌지 않는다.
3. 이슈 상세의 ‘기존 시장 검토’에서 같은 질문의 진행 상태와 판정 기준을 먼저 확인한다. 거래 중단과 판정은 시장 화면에서 별도로 진행한다. 다른 질문일 때만 사유를 적어 일치를 기각한다. 같은 질문 때문에 초안을 만들 수 없었던 경우 기각 뒤 새로 수집한 근거가 필요하다.
4. 단계와 결과 확정 여부를 직접 확인한다. 근거가 추가됐거나 다른 관리자가 변경했다면 최신 내용을 다시 확인한다. 처리 중 요청이 15분을 넘긴 경우 이미 생성한 질문이 있는지 이슈에서 확인한 뒤 필요한 경우 다시 요청한다.

## 자동 생성 초안 검토 (#444, ADR-0249)

1. 질문 검토(`/admin/markets/reviews`)의 긴급·일반 대기함을 확인한다. 기사가 들어와도 초안 생성과 자동 검증을 마쳐야 이곳에 보인다. 긴급 초안은 한국 시각 매일 08시부터 23시 사이에 15분 안에 검토를 시작하는 것이 목표다. 남은 시간은 다음 날 운영을 시작할 때부터 다시 센다. 화면을 열어 두면 약 15초마다 상태를 갱신한다.
2. 질문을 열고 ‘검토 시작’을 누른다. 다른 관리자가 먼저 시작했다면 최신 담당 표시를 확인한다. 담당을 바꿀 때는 ‘검토 담당 이관’에서 관리자를 고르거나 ‘검토 담당 해제’를 누르고 사유를 적는다. 공개 담당자는 따로 지정한다.
3. 관리자 알림함에서 ‘긴급 초안 검토하기’로 해당 질문을 연다. 운영 시간에는 전원, 야간에는 배정된 당직자에게만 알린다. 당직이 없으면 08시에 전원에게 알린다. 최초 알림을 기록하고 10분 동안 시작하지 않으면 한 번 더 알린다. 이미 시작한 초안은 담당을 해제해도 다시 알리지 않는다.
4. 근거와 단계, 자동 검증 결과를 확인하고 보완한 뒤 검수 절차를 진행한다. 긴급 초안도 같은 관리자 한 명의 승인이 필요하다. 목표 초과나 미응답으로 질문이 공개되는 일은 없다.

## 시리즈와 회차 (#446·#447, ADR-0251·0252)

주제·시리즈 → 시리즈(`/admin/series`)에서 양식을 만들고 목록의 이름을 눌러 상세로 간다. ‘회차 추가’에서 캘린더와 대상 기간을 확인한다. ‘초안 만들기’ 후에는 회차에서 시장을 열어 남은 칸을 채우고 개별 검수를 진행한다. 공개한 회차는 소속 주제도 공개되어 있고 연결이 유지되는 동안 카드와 상세에 시리즈 이름이 보인다. 누르면 주제 페이지의 해당 시리즈로 이동한다.

- 관리자 API `/api/v1/admin/series`에서 주제·카테고리·출처와 제목·YES·NO 규칙을 등록한다. 제목에 `{start}` 또는 `{end}`를 넣는다. 주요 출처는 공개 주소를 사용한다. 수집이나 외부 전송 권한을 따로 켜지 않는다.
- 운영 캘린더 일정을 고르고 한국 날짜 기준 대상 기간과 시장의 주요 시각을 확인한다. 같은 시리즈의 같은 기간은 한 번만 등록한다. 캘린더가 바뀌면 초안을 만들기 전에 일정을 다시 열어 변경된 시각과 출처를 확인하고 저장한다.
- 한 명이 반복 가능성·출처·일정을 확인해 활성화한다. 일시정지 뒤 재개할 때도 같은 확인이 필요하다. 종료는 되돌릴 수 없다. 회차마다 초안을 작성하고 개별 검수·승인을 거친다.
- 규칙을 바꾸거나 시리즈를 종료할 때는 기존 회차의 변경 제안을 먼저 처리한다. 검수 중에는 제안을 적용할 수 없다. 제안과 수동 수정이 충돌하면 기존 초안을 보존한다. 변경 내용을 대조해 제안 기각 사유를 기록하고 필요한 칸은 초안에서 직접 고친다.

### 매일 08시 회차 작성과 변경 검토 (#448, ADR-0253)

- 워커의 `stats` 큐에서 매일 한국 시각 08:00에 활성 시리즈를 확인한다. 오늘 08시부터 7일 뒤 08시 직전까지 개장 예정인 회차를 작성한다. 양식에 날짜를 채우며 Claude나 기사 원문을 요청하지 않는다. 수동 작성한 시장, 반려·폐기한 시장은 다시 만들지 않는다.
- 시리즈 상세에서 자동 작성 표시와 시장을 확인하고 빈 칸을 채운다. 실제 출처와 개설 조건을 확인한 뒤 검수를 요청한다. 처음 제출하면 시리즈의 주제가 연결된다. 이미 해제한 연결은 유지하지 않는다.
- ‘회차 변경’이 보이면 캘린더의 최신 일정과 취소 여부, 기존 개장·마감·판정 시각을 대조한다. 초안 작성 전에는 ‘회차 수정’으로 일정을 다시 확인한다. 시장이 있으면 해당 시장에서 변경 절차를 거친 뒤 시리즈에서 검토 사유를 적는다. ‘검토 완료’만 눌러서는 시장 시각이 바뀌거나 오래된 일정으로 초안이 만들어지지 않는다.
- 실행 내역은 `series_schedule_runs`의 예정 시각, 종료 시각과 실패 수로 확인한다. `series_schedule_results`에서 같은 실행 번호의 시장 번호가 있는 행은 작성한 초안, 나머지는 일정 변경 제안이다. 실패한 실행을 재시도할 때도 이미 만든 시장을 삭제하지 않는다.

## 주간 편성안과 주제별 제안 (#449, ADR-0254)

1. 주제·시리즈 → 시리즈에서 ‘주간 편성안’을 연다(`/admin/series/plans`). 월요일 09시 기준 14일 일정과 활성 시리즈의 개장 예정 회차를 확인한다. 이 목록은 작성 당시의 기록이다. 일정 변경은 운영 캘린더와 회차 상세에서 확인한다.
2. 전송할 주제 이름이나 일정 제목·기간을 각각 읽고 공개 사실이며 사인의 정보가 없을 때만 승인한다. 승인은 주간·개별 요청에 모두 적용된다. 편집 뒤에는 다시 승인한다. 승인을 취소해도 이미 전송한 내용을 회수할 수 없다. 메모·담당자·회원 정보는 보내지 않는다.
3. 승인한 주제와 자동 생성이 가능한 카테고리를 골라 제안을 요청한다. 큐 등록이 실패했다면 기존 요청을 다시 보낸다. 생성이 꺼졌거나 한도에 걸리면 설정과 사용 내역을 확인한다. 전송 승인이 없어졌다면 현재 내용을 다시 검토한다.
4. 제안을 검토한 뒤 기각하거나 출처와 판정 규칙을 직접 채워 시리즈로 저장한다. 처음에는 준비 중이다. 운영 캘린더의 실제 일정과 대상 기간을 확인해 회차를 추가하고 시리즈를 활성화한다.

## 운영 캘린더 (#435, ADR-0239)

1. 관리자 메뉴에서 주제·시리즈 → 운영 캘린더를 연다(`/admin/calendar`). 일정 제목과 카테고리를 고르고 시작·종료를 한국 시각으로 입력한다. 자정을 지나면 종료 날짜도 다음 날로 입력한다. 메모와 키워드는 필요한 경우 넣는다.
2. 관련 출처를 연결한다. 출처의 켜기·끄기는 ‘출처’에서 관리한다. 꺼진 출처를 일정에 넣어도 수집하지 않는다. 오너 확인 전에는 제안 출처를 켜지 않는다.
3. 담당 관리자를 한 명 이상 선택한다. 그 일정의 담당자가 운영 시간(매일 08:00부터 23:00까지) 밖의 야간 당직이다. 담당자가 권한을 잃으면 일정에서 현재 관리자로 교체한다. 긴급 알림과 재알림은 위의 자동 생성 초안 검토 절을 따른다.
4. 바뀐 내용은 일정에서 수정한다. 수정이나 취소를 시작한 뒤 누군가 먼저 저장했으면 최신 일정과 담당자를 확인하고 다시 시도한다. 없어진 일정은 ‘일정 취소’를 확인하면 목록에서 빠진다. 취소는 되돌릴 수 없다. 등록·수정·취소 기록은 관리자 작업 기록에서 대상 종류 `calendar_event`와 일정 번호로 찾는다.

## 주제 — 기간 없는 주제, 대표 주제, 추천 주제 순서 (#409, ADR-0230)

관리자 메뉴 주제·시리즈의 '주제'(`/admin/themes` — #409 전의 이름은 '테마'이고 주소는 그대로)에서 주제를 만들고 고친다(만들기·수정·시장 넣기와 빼기·공개·공지는 ADR-0088 그대로). 회원도 같은 이름으로 본다. 기존 `/themes`와 `/themes/<slug>` 주소는 그대로다(ADR-0250).

- **기간 없는 주제.** 'AI'·'엔비디아'처럼 끝이 없는 주제는 만들기·수정 양식의 시작일과 종료일을 모두 비운다. 한 날짜만 넣을 수는 없다(빈 칸이 다른 날짜를 묻는다). 반쯤 넣은 날짜 칸(해만 넣은 것 등)도 빈 칸으로 읽지 않고 '날짜를 끝까지 입력하거나 그 칸을 모두 지워 주세요.'로 막는다. 기간 없는 주제는 늘 진행 중이고 공개 목록과 시장 상세의 소속 링크에서는 날짜 있는 진행 중 주제 뒤에 온다. 홈의 추천 순서는 기간에 영향을 받지 않는다. 관리자 화면의 기간은 '기간 없음'이고, 공개 페이지와 카드에는 기간 줄 없이 상태 배지만 있다. 날짜 있는 주제의 기간을 지우려면 수정에서 두 칸을 비우고 저장한다(ADR-0230 I-1·I-2).
- **대표 주제.** 주제 둘 이상에 든 시장은 대표 주제 하나를 둔다. 주제 상세의 시장 줄에 '주제 N개에 들어 있음'과 '대표 주제: 이름 · 정한 시각 · 관리자'(정하지 않았으면 '대표 주제를 정하지 않았습니다.')가 보이고, '이 주제를 대표로'를 누르면 그 주제가 대표가 된다 — 확인 창은 없고, 다른 주제의 상세에서 누르면 그쪽으로 바뀐다. 잘못 정했으면 맞는 주제의 상세에서 누른다 — '정하지 않음'으로 돌리는 단추는 없다(ADR-0230 I-3). 주제 하나에만 든 시장은 정하지 않아도 그 주제가 대표로 읽힌다. 그래서 그런 시장을 둘째 주제에 넣으면 정하기 전까지 대표가 없다 — 넣은 뒤 그 줄의 '대표 주제를 정하지 않았습니다.'를 보고 정한다. 대표 주제에서 시장을 빼면 대표도 없어진다(빼기의 확인 창이 그렇게 말한다) — 남은 주제가 하나면 그 주제가 대표로 읽히고, 둘 이상이면 다시 정한다(ADR-0230 I-4). 공개하지 않은 주제도 '주제 N개'에 들고 대표가 될 수 있다 — 주제 하나에 든 시장을 준비 중인 비공개 주제에 넣으면, 정해 둔 대표가 없는 한 그 시장도 대표를 정해야 하는 시장이 된다(ADR-0230 I-10). 대표가 공개 상태이면 시장 카드와 상세 경로에 보인다. 대표가 비공개이거나 아직 없으면 대표 링크가 보이지 않는다.
- **추천 주제 순서.** 주제 목록 위의 '추천 주제 순서' 카드다. 목록 행의 '추천에 넣기'가 그 주제를 순서의 끝에 넣고, 카드의 '위로'·'아래로'·'추천에서 빼기'가 고친다. 공개하지 않았거나 공개 시장(초안·검수 중이 아닌 시장)이 없는 주제도 넣을 수 있지만 공개 읽기에서는 빠지고, 카드가 그 까닭('비공개라 보이지 않음'·'공개 시장이 없어 보이지 않음')을 보인다. 홈의 전체 목록 위에서 `GET /api/v1/featured-themes`가 돌려준 순서대로 보인다. 추천이 없을 때도 ‘모든 주제’로 공개 목록을 열 수 있다. 다른 관리자가 그 사이 순서를 바꿨으면 누른 것은 거절되고('다른 관리자가 추천 주제 순서를 바꿨습니다.') 카드가 순서를 다시 읽는다 — 다시 보고 누른다.
- **기록.** 관리자 한 명으로 되고 사유는 받지 않는다(다른 주제 쓰기와 같다 — ADR-0230 I-3). 바뀐 것이 있을 때만 관리자 작업 기록에 담당자·시각·전후 값을 남긴다 — 대표 주제는 `theme_market_representative`(대상 그 주제, payload `{marketId, before, after}` — 주제 id 또는 null), 추천 순서는 `theme_featured_order`(대상 없음, payload `{before, after}` — 주제 id의 목록). 대표 주제에서 시장을 빼면 `theme_market_unlink`와 `theme_market_representative`(`after`가 null) 둘이 남는다. `theme_market_representative`의 전후는 관리자가 정한 대표의 것이다 — 시장을 넣거나 빼서 읽히는 대표가 바뀌는 것(주제 하나의 시장을 둘째 주제에 넣기, 대표를 빼서 주제 하나가 남기)은 따로 기록하지 않고 그 `theme_market_link`·`theme_market_unlink` 기록과 정한 대표로 다시 셈한다(ADR-0230 I-4). 한 주제·시장의 넣기·빼기 기록끼리와 한 시장의 대표 기록끼리는 시각 순이 바뀐 순서다 — 두 관리자가 같은 시장을 함께 고쳐도 뒤의 쓰기가 앞의 것을 기다려 그 기록보다 늦은 시각을 받는다(ADR-0230 결정 3·4). 시장별 작업 이력에는 나오지 않는다(다른 주제 기록처럼).
- **관련 시장(#445).** 주제 페이지에는 공개 시장 수와 각 질문이 독립이라는 안내가 있다. 시장 상세 아래에는 같은 공개 대표 주제의 다른 시장을 거래 중인 것부터 최대 세 개까지 보인다. 결과가 없으면 영역을 숨긴다. 공개 대표가 없을 때만 관리자가 직접 연결한 시장을 쓴다. 대표를 바꿔도 기존 연결은 남는다. 취소했거나 판정이 무효인 시장은 이 영역에 나오지 않는다.
- **롤백(ADR-0230 결과 4).** 이 PR 전의 태그로 되돌아가기 전에, 새 코드가 아직 떠 있는 동안 기간 없는 주제 모두에 — 공개했든 안 했든 — 수정 양식으로 두 날짜를 넣는다. 비공개로 돌리는 것으로는 모자란다: 옛 관리자 화면이 공개하지 않은 주제까지 목록(`/admin/themes`)과 상세에 기간을 그리다 기간이 없으면 깨져, 롤백 뒤에는 화면에서 날짜를 넣을 수 없고 운영 DB를 직접 고쳐야 한다(옛 공개 목록·페이지·홈의 테마 줄·시장 상세의 링크도 같다). 아래 확인의 넷째 쿼리가 행을 하나도 답하지 않을 때 되돌린다. 대표 주제와 추천 순서의 열은 남아도 옛 코드가 읽지 않는다.

**확인(읽기만).** 추천 순서, 정한 대표 주제, 그 기록, 그리고 롤백 전에 비어 있어야 하는 기간 없는 주제:

```sql
SELECT featured_position, id, slug, name, published_at IS NOT NULL AS published
FROM themes WHERE featured_position IS NOT NULL ORDER BY featured_position;

SELECT l.market_id, l.theme_id, t.name, l.representative_at, l.representative_by
FROM theme_markets l JOIN themes t ON t.id = l.theme_id
WHERE l.representative_at IS NOT NULL ORDER BY l.representative_at DESC;

SELECT created_at, admin_id, type, target_id, payload
FROM admin_actions
WHERE type IN ('theme_market_representative', 'theme_featured_order')
ORDER BY created_at DESC LIMIT 50;

SELECT id, slug, name, published_at IS NOT NULL AS published
FROM themes WHERE start_date IS NULL ORDER BY created_at;
```

## 시드 초안 (ADR-0227)

시드와 재초기화는 시드 시장 — `SEED_MARKETS` 49개와 시드 목록 `SEED_DISPLAY_MARKETS` 435개(ADR-0211·ADR-0231 — 다섯 카테고리 아래, 날씨 시장은 사회·교육에 '날씨' 태그로, 스포츠 시장은 없다) — 을 모두 초안으로 넣는다(M15-D15 '앞으로의 시드·재초기화는 시드 시장을 초안으로 넣고 1인 승인(일괄 준비·승인 도구를 초안까지 확장)을 거쳐야 보이게 함'). 초안은 회원 화면(홈과 그 '개장 예정' 칸, 카테고리, 검색, 태그, 관심 시장, 상세)에 없고 봇도 없다 — 관리자가 승인해야 개장 예정으로 공개된다(N07 §1 '승인을 받지 않은 질문은 사용자에게 노출하거나 봇을 가동하지 않는다'). 시드는 시장을 개장 예정으로 만들지 않고, 초안이 개장 예정으로 가는 길은 검수 승인뿐이다.

- **언제 넣는가.** 시드는 시장 단계 전에 DB의 시장이 모두 시드 초안(상태 사건이 시드의 `created`인 초안)인지 한 번 본다. 그렇거나 시장이 없으면 — 빈 DB, 재초기화([RESET.md](RESET.md)), 중간에 멈춘 시드 — 없는 slug를 넣는다(목록의 시장은 거래 마감이 하루보다 더 남은 것만). 그 밖의 시장이 하나라도 있으면 — 운영의 547개(ADR-0214)처럼 — 시드 시장을 하나도 넣지 않고, 있는 시장의 상태·문안·내용 버전·유동성·배정도 바꾸지 않는다(규칙 항목이나 시각이 모두 빈 시드 초안을 채우고 태그가 없는 시드 초안에 태그를 다는 것만 전처럼 한다 — #23·#22 전의 환경의 것이다). 그래서 고친 시드 문안이나 늘린 목록은 재초기화 뒤에만 운영에 들어간다(M15-Q6 '재초기화 뒤부터').
- **배포 로그.** 넣는 DB에서는 `[db:seed] markets: 49 inserted …`와 `[db:seed] display markets (ADR-0227, drafts): D inserted, 0 already existed, K skipped (close within a day), 0 skipped (category not in the tree), 0 not inserted (…)`다(D + K = 435). 쓰는 중인 DB에서는 `[db:seed] markets: the database holds markets past the seed's drafts — no seed market is inserted, and none is changed but a draft's blank items (ADR-0227)`가 찍히고, `SEED_MARKETS`의 없는 slug는 `[db:seed] market <slug>: not inserted — …`로, 목록의 없는 slug는 요약 줄의 `not inserted`로 센다. 재초기화 전의 운영은 목록의 시드 시장이 모두 있어(ADR-0214의 기록 — 운영 DB는 읽지 않았다) `markets: 0 inserted, 49 already existed …`와 `display markets (ADR-0227, drafts): 0 inserted, 435 already existed, 0 skipped (close within a day), 0 skipped (category not in the tree), 0 not inserted …`다. ADR-0231이 목록에서 뺀 스포츠 시장(`SEED_MARKETS` 6개, 목록 64개)은 시드가 더는 보지 않을 뿐 운영에 그대로다(ADR-0231 전의 배포 로그는 55개와 499개).
- **여는 길.** [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)이다 — 관리자 한 명이 손대지 않은 시드 초안(내용 버전 1이고 유동성 설정이 없으며 관리자가 내용을 고치거나 예정 개장 시각을 옮긴 기록이 없는 것)을 일괄 준비(예정 개장 시각·유동성 설정 버전 1(재초기화 뒤에는 'M15 운영 규칙 적용'을 켠다)·검수 제출)하고 그 묶음을 일괄 승인한다. 준비한 관리자도, 시드 시장을 만든 시드 관리자도 승인한다(ADR-0219). 시드 초안은 기존 개설 항목만으로 승인하고(M15-D40 — 새 경로 초안의 필수 항목은 묻지 않는다), 담당 관리자가 없으면 승인한 관리자가 담당 관리자가 된다(M15-D40, ADR-0222). 승인은 시장마다의 검수 기록을 남긴다. 시장 하나만 열려면 그 시장 상세에서 예정 개장 시각과 유동성 설정(재초기화 뒤에는 'M15 운영 규칙 적용'을 켠다)을 넣고 검수 제출해 질문 검토 화면에서 승인한다. 표시는 연 뒤에 더하거나 뺄 수 없다([M15 운영 규칙 표시](#m15-운영-규칙-표시-410-adr-0232)).
- **고친 시드 초안.** 질문·규칙 항목·시각(거래 마감·발표 예정 시각·예정 판정 시각·판정 기준 시간대)·유동성을 고쳐 내용 버전이 오른 시드 초안과, 관리자가 예정 개장 시각을 옮긴 시드 초안은 일괄 개장의 대상이 아니다('시드가 넣은 그대로의 초안도, 시드의 개장 예정도 아닙니다') — 시장 하나의 검수로 연다(기존 항목만으로 승인하는 것은 같다). 예정 개장 시각은 내용 버전 항목이 아니지만(ADR-0220), 일괄 준비가 묶음의 예정 개장 시각으로 관리자가 고른 시각을 덮어쓰지 않도록 그 시각을 바꾼 수정 기록(`market_update`의 앞뒤가 다른 것)이 있으면 대상에서 뺀다(ADR-0227 I-2). 카테고리·태그·이미지·slug·담당 관리자만 고친 초안은 그대로 대상이다.
- **시드 마감과 판정(#437, ADR-0242).** 2026년 12월 15일 오너 결정에 따라 새 시드와 재초기화에서 48개 질문의 거래 마감을 사건 기한에 맞춘다. 발표일을 모르는 통계도 관측이 끝나는 시각에 거래를 닫고, 판정은 원래 계획대로 발표를 확인한 뒤 진행한다. 이미 저장된 시장의 시각은 바꾸지 않는다. 기한이 지난 질문은 여전히 제외한다.
- **자동 검증.** 일괄 승인은 경고 무시 사유를 받지 않으므로(ADR-0224 I-7) 경고가 나는 시드 초안은 일괄 준비가 '자동 검증 경고가 있어 제외'로 건너뛴다 — 초안으로 남고, 고치거나 질문 검토 화면에서 사유와 함께 하나씩 승인한다. 시드 문안은 경고가 나지 않게 고쳤다(오너 답 2026-12-12 '시드 문안 고치기' — 고친 수는 ADR-0227 결과 1). db 시험 `seed-validation.test.ts`가 시드 데이터의 모든 시장에 경고가 없고 마감 전에는 오류도 없음을, 그리고 기한까지 일어나는지를 묻는 시장의 예외 칸에 사건 자체가 없는 것 — 사건의 소식이 게시되지 않은 것, 발표가 없는 것, 사건의 결과(대표·출전 팀 등)가 게시되지 않은 것 — 을 무효로 읽히게 하는 낱말이 없음(ADR-0227 I-11)을 고정한다. 낱말을 볼 뿐 뜻은 읽지 않는다. 고치기 전의 시드로 넣은 DB의 시드 초안은 옛 문안 그대로라 건너뛴다 — 이미 있는 시장의 문안은 바꾸지 않는다.
- **재초기화 뒤의 차례(ADR-0227 I-6).** #149의 첫 시장은 그대로 오너가 아닌 관리자가 새로 만든 초안이다 — 시드 초안을 쓰지 않는다(ADR-0179 I-5). 시드 초안은 그 뒤에 연다 — 일괄 준비든 시장 하나든 'M15 운영 규칙 적용'을 켜서 연다([M15 운영 규칙 표시](#m15-운영-규칙-표시-410-adr-0232)의 '재초기화 뒤', ADR-0215 I-13 2). 일괄 도구는 출시 운영의 규칙을 비켜 가지 않는다 — 몇 개를 언제 승인하는지는 [출시 운영](#출시-운영-133-adr-0171)의 '첫 개장과 시장 늘리기'(늘리는 조건과 두 관리자의 판단, 다음 시장의 검수 승인은 그 판단 뒤, 동시 시장 상한)가 정한다. 운영에서 시드 초안을 승인하는 관리자 한 명은 오너다 — 관리자 권한은 하나라 코드는 모르고, 이 차례로 지킨다(ADR-0210 결정 9의 '오너의 승인'을 시드 초안에 이어 읽은 것, ADR-0227 I-6).
- **ADR-0227 전의 시드가 만든 시장.** 시드 개장 예정 시장(아래)과 `seed_scheduled` 사건은 그 DB에 남고, 그 길(마감의 내림, 되돌리기, 일괄 개장)은 그대로다. 시드는 그것을 다시 만들지 않는다.
- **롤백(ADR-0227 결과 4).** 재초기화(#149) 전에는 ADR-0227 전의 태그로 되돌아가도 바뀌는 것이 없다 — 운영에는 넣지 않은 목록 slug도, 거래 마감이 하루보다 더 남은 손대지 않은 시드 초안도 없다. **재초기화 뒤에는 다르다.** 그 뒤의 DB에는 시드가 넣은 손대지 않은 시드 초안이 있고, ADR-0227 전의 시드는 배포마다 돌며(배포의 `migrate` 단계) 쓰는 중인 DB인지 보지 않고 그 가운데 `SEED_MARKETS`의 초안으로 거래 마감이 하루보다 더 남은 것을 검수 없이 개장 예정으로 공개한다(`promoteSeedDrafts`, 사건 `seed_scheduled` — 유동성 설정과 예정 개장 시각이 없어 열리지는 않는다). 그러니 재초기화 뒤에는 되돌아가지 말고 고쳐서 앞으로 배포한다. 꼭 되돌아가야 하면 그 배포 뒤 공개된 시드 개장 예정 시장을 관리자 한 명이 사유와 함께 되돌리기로 거둔다(ADR-0210 결과 4와 같다 — [LAUNCH-CHECKLIST.md '시드 개장 예정 시장 조회'](LAUNCH-CHECKLIST.md#시드-개장-예정-시장-조회-adr-0210)로 센다).

## 공개 일정과 긴급 패널 (#429, ADR-0277)

1. 관리자 → 시장(`/admin/markets`)의 공개 일정에서 제목으로 찾거나 보류·예산 필터를 선택한다. 일반 시장 목록의 필터와 별개로 작동한다. 조회 시각이 오래됐거나 앞선 개장으로 가용액이 바뀌었으면 새로 읽는다.
2. 시장별 필요 금액과 가용액은 그 시장 하나를 지금 열 경우의 비교다. 여러 행에 같은 금고 잔액이 표시된다. 예산 준비와 공개 보류 사유를 각각 확인하고, 시장 제목을 눌러 상세에서 필요한 조치를 한다. 확인 대기만 표시되면 개장 예정 시각과 최근 개장 시도 및 워커 상태를 점검한다.
3. 긴급 패널에서 필요한 동작을 고른다. 주문 접수 닫기는 관리자 한 명이 최신 값·상태와 변경 결과를 확인하고 사유를 입력해 신규 주문 접수를 닫는다. 승인됨이면 시험값·거짓으로 바뀐다. 재개는 출시 설정에서 기존 2인 절차를 따른다.
4. 전체 봇 끄기는 봇 주문 정리와 신규 공급 중단 절차다. 거래 중인 시장과 회원 주문은 유지된다. 원장 보류로 남은 수량을 확인한다. 두 조치가 모두 필요하면 각각 실행하고 결과를 확인한다.
5. 접수 설정 조회가 취소되거나 확인 중에 설정이 바뀌면 이번 요청은 적용되지 않는다. 주문 접수 닫기를 다시 눌러 최신 상태를 확인한다. 이미 닫혀 있으면 추가 조치가 필요 없다. 관리자 접근이 거절되면 열어 둔 확인 창과 사유가 사라진다. 계정과 권한을 확인한 뒤 다시 조회한다.

## 시드 개장 예정 시장 (ADR-0210)

**ADR-0227부터 시드는 이런 시장을 만들지 않는다**([시드 초안](#시드-초안-adr-0227)). 이 절은 ADR-0227 전의 시드가 만든 시드 개장 예정 시장이 남은 DB — 재초기화 전의 운영과 그때 시드한 개발·시험 DB — 의 것이다. 재초기화 전의 운영에서는 547개가 2026-12-10에 열렸다(ADR-0214).

ADR-0227 전의 배포와 재초기화의 시드는 검수 없이 개장 예정 시장을 공개했다(오너 답 2026-12-05 "Seed them already approved", 오너 요청 2026-12-06 "I can't see any market. Upload all" — 손대지 않은 시드 초안의 공개는 이 요청의 해석이다, ADR-0210 결정 2). 홈의 전체·카테고리 화면의 '개장 예정' 칸과 검색·태그·관심 시장·상세에 보이고, 주문 영역이 없어 거래할 수 없다.

- **무엇이 시드 개장 예정 시장인가.** 상태 사건이 시드의 것인 개장 예정 시장이다. 두 꼴이 있다 — ADR-0227 전의 시드 목록(`SEED_DISPLAY_MARKETS`, 499개, ADR-0211)이 곧바로 개장 예정으로 넣은 시장과, 그 시드가 아무도 손대지 않은 제 초안(`SEED_MARKETS`) 가운데 거래 마감이 하루보다 더 남은 것을 옮긴 시장(사건 `seed_scheduled`)이다. 관리자가 고치거나 제출하거나 유동성 설정을 넣은 초안은 옮기지 않았다. 질문 검토 화면의 검수 칸이 「시드가 검수 없이 공개한 개장 예정 시장입니다(…)」를 보인다. 모두 몇 개인지는 [LAUNCH-CHECKLIST.md '시드 개장 예정 시장 조회'](LAUNCH-CHECKLIST.md#시드-개장-예정-시장-조회-adr-0210)로 센다.
- **열리지 않는다.** 유동성 설정과 예정 개장 시각이 없다. DB가 유동성 버전을 초안·검수 중에만 받고(ADR-0226) API가 시드 개장 예정 시장의 유동성 저장과 수정을 'seed scheduled'로 거절하므로 개장 예정인 동안은 누구도 유동성을 넣지 못하고, 워커는 예정 개장 시각이 없는 시장을 열지 않는다. 금고를 채워도 열리지 않는다. 그래서 아래 '출시 운영'의 '검수를 통과한 개장 예정 시장은 금고가 채워지면 워커가 매 분 저절로 연다'에 들지 않고, 동시 시장 상한에도 세지 않는다. 아래 [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)의 일괄 준비는 시장을 초안으로 되돌린 뒤 예정 개장 시각과 유동성 설정을 넣어 검수 제출하므로, 준비하고 승인한 시장은 열린다(ADR-0213).
- **거래 마감에 내려간다.** 매 분 마감 스캔이 거래 마감이 지난 시드 개장 예정 시장을 먼저 초안으로 내린다(`seed_withdrawn` — 작업 이력의 '시드 개장 예정 내림', 시스템, 알림 없음, 워커 로그 'seed scheduled withdraw scan' — 실패는 'seed scheduled withdraw failed in scan'이나 'seed scheduled withdraw scan failed', 어느 쪽이든 마감은 그대로 돈다). 내린 시장은 공개 상세가 없어지고 관리자 시장 목록에 초안으로 남는다. 시드는 그것을 다시 공개하지 않는다 — 재초기화가 지우면 시드가 시드 초안으로 다시 넣는다(ADR-0227).
- **관리자가 할 수 있는 것.**
  - **되돌리기**(관리자 한 명, 사유): 공개를 바로 거둔다. 같은 사건의 실제 시장을 승인하기 전, 결과가 알려졌을 때, 문안에 문제가 있을 때 쓴다. 승인한 검수 요청이 없어 되돌리기 기록의 `approvalId`는 null이다.
  - **시장 취소**(두 관리자, #20): 공개 사유와 함께 끝낼 때 쓴다.
  - **예정 개장 시각 변경**은 거절된다(`VALIDATION_ERROR`). 관리자 화면에 그 단추가 없다.
  - **담당 관리자 변경**(관리자 한 명, 사유)은 된다 — 관리자 상세의 '운영 설정'에서([배경 근거 링크와 담당 관리자](#배경-근거-링크와-담당-관리자-401-adr-0222)). 승인 기록이 없어 바꾸기 전에는 '정하지 않음'으로 보인다. 저장한 담당 관리자는 되돌리기·일괄 준비·승인 뒤에도 남는다 — 승인은 담당 관리자가 없을 때만 승인한 관리자로 채우므로, 저장한 시장의 승인은 승인한 관리자를 담당 관리자로 적지 않는다(ADR-0222 I-4).
- **여는 차례(ADR-0213, ADR-0227 — 재초기화 전의 데모 기간).** [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)의 화면에서 관리자 한 명이 일괄 준비하고 일괄 승인한다 — 준비한 관리자와 만든 관리자(첫째 시드 관리자)도 승인한다(ADR-0219, ADR-0227). 시장 하나만 열 때는 되돌린 뒤 예정 개장 시각과 유동성 설정을 넣어 검수 제출하고, 관리자 한 명이 승인한다. 데모 기간에는 승인자가 오너일 필요가 없다(ADR-0213 결정 2). 재초기화 뒤에는 이런 시장이 없다 — 시드가 넣은 시드 초안은 [시드 초안](#시드-초안-adr-0227)의 차례로 연다. ADR-0210 결정 9의 차례(되돌린다 → 오너가 아닌 관리자가 예정 개장 시각과 유동성 설정을 넣고 검수 제출한다 → 오너가 승인하고 사유에 ADR-0210을 적는다, 오너가 첫째 시드 관리자이면 새 slug)는 재초기화 없이 데모 뒤에 남은 시드 개장 예정 시장에만 남는다(ADR-0219 I-6, ADR-0227 I-6). #149의 첫 시장에는 시드 시장을 쓰지 않는다(ADR-0179 I-5).
- **배포 로그(ADR-0227 전).** 그때의 시드는 두 줄을 찍었다 — `[db:seed] display markets (ADR-0210, 개장 예정): N inserted, M already existed, K skipped (close within a day), J skipped (category not in the tree)`와 `[db:seed] seed drafts shown as 개장 예정 (ADR-0210): N promoted, M not promoted (touched by an admin, close within a day, or not a draft)`. 장치의 첫 배포(ADR-0210)는 `0 inserted …`와 `48 promoted, 7 not promoted …`였고, 목록을 채운 배포(ADR-0211)는 `499 inserted …`였다. ADR-0227부터는 둘째 줄이 없고 첫 줄은 `display markets (ADR-0227, drafts): …`다([시드 초안](#시드-초안-adr-0227)의 '배포 로그').
- **롤백.** 이 장치(ADR-0210)가 배포된 뒤 그 전의 태그를 다시 배포하면 옮긴 시드 시장이 개장 예정으로 남고, 그 코드에서는 되돌리기가 500(`INTERNAL`)으로 답하며 워커가 마감에 내리지 않는다(열리지는 않는다). 앞으로 고쳐 배포하는 것이 먼저다. 되돌아가야 하면 먼저 새 코드에서 되돌리거나, 되돌아간 뒤에는 두 관리자의 시장 취소로 내린다(ADR-0210 결과 4).
- **목록을 늘릴 때.** 시드 목록은 넣기만 한다 — slug가 이미 있으면 상태와 상관없이 건드리지 않고, 마감이 하루 안인 시장은 넣지 않는다. 새 slug의 시장을 목록에 더하는 PR(Q-M3-4)은 ADR-0227부터 쓰는 중인 DB에 넣지 않으므로, 더한 시장은 재초기화 뒤에 초안으로 들어간다.

## 시드 시장 일괄 개장 (ADR-0213)

**2026-12-10의 개장은 이 절로 하지 않았다(ADR-0214).** 운영의 시드 개장 예정 시장 547개는 오너 요청("Not the automation, just modify database yourself")으로 Claude Code가 운영 DB에 직접 SQL로 열었다 — 출시 설정 15개(시험값), 금고 발행, 시장마다의 되돌리기·준비·검수 제출·승인을 두 관리자 검수 없이 오너의 관리자 계정으로 기록했고, 개장은 워커가 했다. 공지는 쓰지도 고정하지도 않았다(오너 답 "Don't pin") — 가입하는 사람은 데모이고 재초기화가 지운다는 것을 듣지 못한다. 온보딩을 마친 관리자가 없어, 그런 관리자가 생길 때까지 앱의 비상 정지([출시 운영](#출시-운영-133-adr-0171)의 '첫 개장 뒤 문제가 생길 때')를 쓸 수 없고, 사람 체결이 있는 시장의 판정·정산은 온보딩을 마친 관리자가 둘 생길 때까지 할 수 없다 — 그때까지의 정지는 SSM으로 보내는 정지 SQL뿐이고, 그 SQL은 저장소에 없다(ADR-0214 결과 5). 아래 차례는 그 실행에 쓰이지 않았고, 그 실행의 차례·기록·남은 일은 ADR-0214다.

오너가 2026-12-08 시드 개장 예정 시장을 #149를 기다리지 않고 열 수 있는 만큼 열라고 했다(오너 요청 "Make feasible markets be opened"·"Open them without following #149"·"Open as many as possible", 답 "Bulk admin tool"·"Anyone who signs up"·"Reset later anyway"·"Standard" — ADR-0213 결정 1). 관리자 화면 `/admin/markets/seed-opening`(시드 시장 일괄 개장 — 메뉴에 없고 관리자 시장 목록의 링크와 시드 개장 예정 시장의 검수 칸에서 들어간다)에서 관리자가 열 수 있는 시드 시장을 일괄 준비하고 그 묶음을 일괄 승인한다. ADR-0227부터 대상은 손대지 않은 시드 초안([시드 초안](#시드-초안-adr-0227) — 재초기화 뒤의 길이다)과 ADR-0227 전의 시드가 만든 시드 개장 예정 시장이고, 준비와 승인은 관리자 한 명이 해도 된다(M15-D15 '1인 승인', ADR-0219 — 이 화면의 두 관리자 차례는 없어졌다). 시장마다 (개장 예정 시장의 되돌리기)·수정·유동성 설정·검수 제출과 검수 결정이 따로 기록되고, 승인은 시장 하나의 승인과 같은 길이다 — 예정 개장 시각이 지난 시장은 승인하는 즉시 열려 봇이 곧바로 호가를 내고, 담당 관리자가 없는 시장은 승인한 관리자가 담당 관리자가 된다(ADR-0222). 아래 절차는 재초기화 전 데모용이다. 재초기화 뒤에는 [시드 초안](#시드-초안-adr-0227)의 '재초기화 뒤의 차례'를 따르며, 5·6의 일괄 도구를 사용할 때는 재초기화 뒤 기준을 적용한다.

- **데모다.** 지금부터 #149의 재초기화까지가 데모 기간이다. 재초기화가 데모의 시장·검수 기록·주문·체결·Coin·계정·출시 설정·금고를 모두 지우고, 시드가 시드 시장을 처음처럼 다시 넣는다([RESET.md](RESET.md)). 그 뒤에는 #149의 차례 그대로다 — 첫 시장은 오너가 아닌 관리자가 새로 만든 초안 하나이고 이 화면을 쓰지 않는다. 재초기화가 넣은 시드 초안은 그 뒤 이 화면으로 열되 출시 운영의 규칙 안에서 한다([시드 초안](#시드-초안-adr-0227)의 '재초기화 뒤의 차례', ADR-0227 I-6).
- **따르지 않는 것(재초기화 전의 DB에서만, ADR-0213 결정 2).** 149-3·149-11·149-13, ADR-0179 I-5·I-6·I-7과 점검표 18행의 '시드나 데이터 직접 수정으로 시장을 열지 않는다', 동시 시장 상한 1과 첫 발행·예비분의 차례(133-36\~133-39), 첫 개장은 시장 하나이고 늘리기는 두 관리자의 판단인 것(133-11·133-13·133-14), 주문 접수를 첫 개장을 확인한 뒤에 여는 때(331-7의 때), 폐쇄 테스트와 가입 허용 목록(133-1·133-7), 위 [시드 개장 예정 시장](#시드-개장-예정-시장-adr-0210)의 여는 차례(ADR-0210 결정 9 — 재초기화 뒤에는 그대로다). 목록을 비우기 전과 상한을 올리기 전에 다시 여쭈기로 한 것(#338·#148·#87·#190·#97·137-15·#110·#90·#83)도 데모 기간에는 묻지 않는다. 데모의 개장·설정·금고 기록은 점검표(#149)의 근거가 아니다.
- **대상과 상태.** 대상은 손대지 않은 시드 초안(상태 사건이 시드의 `created`이고 내용 버전 1이며, 유동성 설정이 없고 관리자의 수정 기록이 내용 버전 항목도 예정 개장 시각도 바꾸지 않은 것 — 마이그레이션 0089 전에 고친 것은 내용 버전이 1로 남아 기록과 유동성 설정으로 가린다, ADR-0227 I-2)과 시드 개장 예정 시장이다. 시장마다 처음 맞는 상태 하나다 — 처리를 기다리는 요청이 있어 제외(`touched` — 종류와 상관없이 결정을 기다리는 승인 요청, 시장 취소 등), 거래 마감이 48시간 안이라 제외(`close_soon`), 개설 항목이 모자라 제외(`open_items_missing` — 준비가 넣을 것 말고, 예컨대 미정인 선행 마감 최소 간격이나 가격 보호 폭 표준값), 날짜로 확인되는 결과 선공개라 제외(`known_result`), 자동 검증 경고가 있어 제외(`validation_warnings`), 열 수 있는 시장(`eligible`). 준비는 열 수 있는 시장만 받는다. 상태는 보는 관리자와 상관없고(ADR-0227 — 계약에 남은 `no_approver`는 서버가 쓰지 않는다), 카테고리를 고르면 그 카테고리와 세부 카테고리만 센다.
- **한 방향.** 준비한 시장은 검수 중이라 승인될 때까지 공개 화면에서 빠진다(시드 초안은 처음부터 보이지 않는다). 반려하거나 되돌리면 내용 버전이 오른 초안이라 이 화면으로 돌아오지 않고 시장 하나의 검수로 연다. 시드는 그것을 다시 개장 예정으로 올리지 않는다. 그러니 준비한 묶음은 곧 승인한다.
- **역할.** O는 오너, B는 온보딩을 마친 다른 관리자다. 출시 설정·금고·가입 허용 목록은 그대로 두 사람(요청과 다른 관리자의 승인)이다. 일괄 준비와 일괄 승인은 ADR-0227부터 한 관리자가 해도 된다 — 아래 5·6의 O·B는 ADR-0213 때의 나눔이다. ADR-0213 때에는 준비한 관리자의 승인 단추가 꺼지고, 준비하지도 만들지도 고치지도 않은 관리자가 없으면 시장마다 '이 화면에서 승인할 다른 관리자가 없어 제외'(`no_approver`)였다(ADR-0213 I-12) — ADR-0227이 없앴다.

**차례(ADR-0213 결정 9, I-14).** 출시 설정과 주문 접수는 일괄 승인 전에 둔다 — 열린 시장의 봇이 설정이나 주문 접수를 기다리는 동안은 매 분 실행 기록을 남긴다(8).

0. **배포.** ADR-0213의 PR을 머지해 평소처럼 배포한다. 한가한 봇의 10분 재평가(ADR-0213 결정 7, [금고 발행과 마켓메이커 실행 확인](#금고-발행과-마켓메이커-실행-확인-129))가 일괄 승인 전에 돌아야 한다.
1. **읽기만 하는 확인(O).** `/admin/markets/seed-opening`의 '열기 전에 확인할 것'(출시 설정과 쓸 수 있는 금고), '시드 개장 예정 시장'의 상태별 수, '열 수 있는 시장을 만든 관리자'(열 수 있는 시장만 센다 — 가격 보호 폭 표준값이나 선행 마감 최소 간격이 미정이면 시장이 '개설 항목이 모자라 제외'라 2 뒤에야 보일 수 있다. 역할은 위 '역할'로 가린다). `/admin/admins`에 B가 관리자이고 온보딩을 마쳤는지, `/admin/settings`의 결정을 기다리는 요청, `/admin/signup-allowlist`의 항목 수, 셸의 `df -h /data`(8).
2. **출시 설정(O가 요청, B가 승인 — 키마다).** `/admin/settings`에서 키마다 아래 값, 상태 '승인됨', 사유 `<사유의 ADR> — ADR-0213 시드 일괄 개장`으로 요청하고 B가 승인한다. 아래 유동성 표준값 여섯은 재초기화 전 데모용 C5다. 재초기화 뒤에는 [SETTINGS.md '출시 값 기록 표'](SETTINGS.md#출시-값-기록-표-133-adr-0171)의 A 40,000 Coin·L 10,000 Coin·b 200을 쓴다(ADR-0278). 이미 그 값이고 '승인됨'이면 건너뛴다. 설정에는 묶음 승인이 없다(ADR-0175 I12).

   | 키                                                                                                  | 값                      | 사유의 ADR                                                         | 언제까지                                                                                     |
   | --------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
   | `order.price_protection_ticks`                                                                      | 5틱                     | ADR-0171                                                           | 준비 전 — 미정이면 시장마다 '개설 항목이 모자라 제외'다                                      |
   | `market.lead_close_gap`                                                                             | 60분                    | ADR-0180                                                           | 준비 전 — 같다                                                                               |
   | `market_maker.default_*` 여섯(`budget_coin`·`max_loss_coin`·`b`·`levels`·`quantity`·`safety_ticks`) | 10,000·4,000·100·5·20·1 | ADR-0171                                                           | 준비 전(권함) — 화면의 유동성 칸을 미리 채운다. 없으면 칸에 손으로 넣는다(ADR-0213 I-6)      |
   | `market_maker.reduce_at_bp`·`halt_at_bp`·`reduce_ratio_bp`                                          | 7,000·9,000·5,000       | ADR-0171                                                           | 승인 전 — 미정이면 승인한 시장이 열리지 않고 개장 예정으로 기다린다(`risk_settings_missing`) |
   | `order.accepting`                                                                                   | 참                      | ADR-0175(그 '첫 시장의 개장을 확인한 뒤'의 때는 ADR-0213이 바꾼다) | 승인 전 — 첫 열기는 오너가 요청한다(331-7). 닫혀 있으면 봇과 회원의 주문이 거절된다          |
   | `grant.start_coin`                                                                                  | 1,000 Coin              | ADR-0171                                                           | 회원이 거래하기 전                                                                           |
   | `market.dispute_window`                                                                             | 1,440분                 | ADR-0093                                                           | 첫 판정 전                                                                                   |
   | `order.rate_limit`                                                                                  | 20회/분                 | ADR-0180                                                           | 권함                                                                                         |

   재지급 여섯(`grant.regrant_*`, R2, 사유의 ADR은 ADR-0172)은 회원이 시작 Coin을 다 쓴 뒤의 것이라 데모에서는 골라 넣는다 — 넣으면 같은 차례다.

3. **재초기화 전 데모 금고(O가 요청, B가 승인).** 필요한 금고 = N × 10,000 + 4,000이다 — N은 2 뒤 화면의 '열 수 있는 시장'(나누어 열 때는 모든 카테고리의 수), 10,000은 표준 A, 4,000은 예비분(C5의 L)이다. 화면의 '필요한 금고'가 같은 식이다. `/admin/treasury`에서 필요한 금고에서 쓸 수 있는 금고를 뺀 만큼의 발행을 사유 `ADR-0213 시드 일괄 개장: 시장 N × 표준 A 10,000 + 예비분 4,000`으로 요청하고 B가 승인한다. 547개 모두면 5,474,000 Coin이다. 동시 시장 상한은 세지 않는다.
4. **가입 허용 목록.** `/admin/signup-allowlist`의 목록이 비어 있지 않으면 O가 '목록 비우기(공개 출시)'를 사유 `ADR-0213 데모 기간 — 오너 답 2026-12-08 "Anyone who signs up"`과 확인 문구로 요청하고 B가 승인한다. 공개 출시(#338)가 아니다(ADR-0213 결정 2). 비어 있으면 할 것이 없다.
5. **일괄 준비(O).** 처음에는 화면의 '카테고리'로 세부 카테고리 하나(재초기화 뒤에는 하위가 없으니 다섯 가운데 최상위 카테고리 하나 — ADR-0231)를 골라 준비하고 6에서 그 묶음을 본 뒤 나머지를 준비한다(카테고리를 '모든 카테고리'로 돌리거나 최상위 카테고리마다). 예정 개장 시각은 처음 값(지금)으로 두고 '프리셋'에서 '표준'의 최신 버전과 여섯 값을 확인한다. 재초기화 전에는 C5, 그 뒤에는 ADR-0278의 출시 값을 기준으로 삼는다. 모든 시장에 확인한 프리셋 버전을 적용한다. 'M15 운영 규칙 적용'은 재초기화 전에는 꺼진 채 두고 재초기화 뒤에는 켜며([M15 운영 규칙 표시](#m15-운영-규칙-표시-410-adr-0232)), 사유(예: `ADR-0213 시드 일괄 개장 — 오너 요청 2026-12-08`)를 넣고 'N개 일괄 준비' → 확인 문구 '일괄 준비' → '준비하기'. 25개씩 보낸다 — 547개면 22번이다. 요청이 많다고 거절되면(429) 화면이 기다렸다가 이어서 보낸다. 끝나면 '준비하지 않은 시장'에 실패가 없는지 본다. 멈추었으면 '이어서 보내기'. 보내는 동안은 카테고리를 바꿀 수 없고, 화면을 떠나지 않는다 — 떠나려 하면 화면이 먼저 묻고, 그래도 떠나면 보내던 요청까지만 처리하고 멈춘다. '이어서 보내기'는 그 화면 안에만 있으므로 남은 시장은 다시 일괄 준비한다(새 묶음, ADR-0213 결정 8). 준비한 시장은 공개 화면에서 빠지므로 B가 곧 승인한다. 자동 검증(위 [자동 검증](#자동-검증-402-adr-0224))이 날짜로 확인되는 결과 선공개(사건 기한이나 발표 예정 시각이 이미 지났거나 이 예정 개장 시각과 같거나 앞섬)나 경고를 찾는 시장은 준비하지 않고 그대로 둔다 — '준비하지 않은 시장'의 이유가 그것이고, 그대로 남는다 — 시드 개장 예정 시장은 공개된 개장 예정으로, 시드 초안은 초안으로(ADR-0224 결정 6(a), ADR-0227). ADR-0227 전의 시드 문안은 거의 모두 예외 칸 경고가 나서 대부분의 시장이 '자동 검증 경고가 있어 제외'다 — 오너 답(2026-12-12 '시드 문안 고치기', ADR-0224 I-7)대로 일괄 승인은 경고 무시 사유를 받지 않고, 고친 문안은 재초기화의 시드에만 들어간다(ADR-0227). 데모 DB의 시장은 질문 검토 화면에서 하나씩 연다.
6. **일괄 승인(B).** 같은 화면의 '2단계 일괄 승인'에서 묶음을 고른다. 거래 마감이 가까운 시장부터 결과가 이미 알려졌는지와 '같은 조건'의 시장을 훑고, 문제가 있는 시장은 먼저 그 시장의 질문 검토 화면에서 반려한다(그 시장은 초안으로 남는다). 표의 '유동성 설정'에서 프리셋 이름·버전, 여섯 값과 그 버전의 사유를 확인한다. 여섯 값이 해당 시점의 표준값(재초기화 전 데모는 C5, 이후 ADR-0278)과 같은지 보고, 프리셋과 다른 값이 있다는 경고가 있으면 사유를 검토한다. 프리셋 기록이 없는 예전 버전만 현재 표준값과 비교해 '표준값과 다른 값'으로 표시한다. 그 칸의 'M15 운영 규칙'도 본다 — 재초기화 전에는 줄마다 '적용 안 함', 재초기화 뒤에는 줄마다 '적용'이어야 한다(ADR-0215 I-13). 맞지 않는 줄의 시장은 일괄 승인하지 말고 그 시장의 질문 검토 화면에서 반려한다 — 준비한 시장은 검수 중에 새 유동성 버전을 받지 않으므로, 초안에서 설정을 다시 저장해 시장 하나로 연다([M15 운영 규칙 표시](#m15-운영-규칙-표시-410-adr-0232)의 '표시를 잊었으면'). 체크리스트와 사유는 묶음마다, 실행이 끝날 때마다 빈 채로 시작하므로 묶음마다 체크리스트를 확인하고 사유(예: `ADR-0213 시드 일괄 개장 승인`)를 넣어 'N개 일괄 승인' → '승인하기'. 일괄 승인은 시장마다 자동 검증(위 [자동 검증](#자동-검증-402-adr-0224))을 다시 한다 — 준비 뒤 사건 기한이 지난 시장은 그 오류로, #402 전에 준비한 묶음이라 경고가 있는 시장은 '자동 검증 경고가 있어 일괄 승인하지 않았습니다'로 거절되어 검수 중으로 남는다(일괄 승인은 경고 무시 사유를 받지 않는다, ADR-0224 I-7). 그 시장의 질문 검토 화면에서 하나씩 승인하거나 반려한다. 일괄 승인은 시장마다 검수 제출 때의 내용 버전을 승인한다(ADR-0220 결정 5). #404부터 검수 중에도 고칠 수 있어(ADR-0226), 준비 뒤 검수 중인 채로 버전 항목(질문, 규칙 항목, 예정 개장 시각 밖의 시각)을 고친 시장도 '최신 버전이 아님'으로 거절된다 — 준비가 정한 유동성 설정과 예정 개장 시각은 검수 중에 바꿀 수 없다(ADR-0226 I-9). 준비 뒤 누가 되돌려 버전 항목(질문, 규칙 항목, 예정 개장 시각 밖의 시각, 유동성)을 고치고 다시 제출한 시장은 그 줄이 '최신 버전이 아님'으로 거절된다 — 그 시장의 질문 검토 화면에서 바뀐 내용(미리보기와 검수 칸의 내용 버전 줄)을 보고 승인한다. 고치지 않고, 또는 예정 개장 시각·카테고리·태그처럼 버전 항목이 아닌 것만 고치고 다시 제출한 시장은 전처럼 준비 때의 요청으로 거절된다 — 준비한 O가 되돌렸으면 철회된 요청(`retracted`), 다른 관리자가 되돌렸으면 이미 결정된 요청(`decided`)이다. 이 시장도 그 시장의 질문 검토 화면에서 승인한다. 보내는 동안은 5와 같고 묶음도 바꿀 수 없다 — 떠나서 멈추었으면 같은 묶음을 다시 일괄 승인한다. 묶음마다 '열림' 수와 '승인했지만 개장 예정으로 기다리는 시장'의 보류 사유를 본다. 열린 시장의 관리자 상세에서 '운영 마켓메이커 실행'이 '실행 가능'이고 공개 상세에 호가가 보이는지 확인한다. `/admin/treasury`에서 실제로 열린 시장의 개장 버전별 A 합계만큼 금고가 줄었는지 배정 기록과 대조한다.

   - **재초기화 전 데모**의 표준 배정액은 열린 시장 수 × 10,000 Coin이다. 금고 부족(`treasury_insufficient`)이면 3의 데모 금고 절차로 채우고, 위험 단계 미정(`risk_settings_missing`)이면 2의 설정을 확인한다.
   - **재초기화 뒤**의 표준 배정액은 열린 시장 수 × 40,000 Coin이다(ADR-0278). 금고 목표는 동시 시장 상한 × 40,000 Coin + 예비분 10,000 Coin이다. 금고가 부족하면 [출시 운영](#출시-운영-133-adr-0171)의 '첫 개장과 시장 늘리기'에 따라 다음 검수 승인 전에 미배정 시장들의 A 합계와 예비분을 확보하도록 두 관리자가 발행을 요청·승인한다. 위험 단계는 [출시 값 기록 표](SETTINGS.md#출시-값-기록-표-133-adr-0171)로 확인한다. 시장 수·배정 총액·손실 예산에 따른 보류는 금고 발행으로 풀리지 않는다. 상한과 확대 조건을 확인한 뒤 다음 묶음을 준비한다.

7. **공지(O).** `/admin/notices`에 공지를 쓰고 고정한다(ADR-0213 I-15). 문안의 제안: 「지금 열린 시장은 시험 운영입니다. 첫 정식 개장 전에 모든 계정과 기록 — 시장, 주문과 거래, Coin — 을 지우고 다시 시작합니다(이용약관 부칙). 그때 다시 가입해야 하며, 같은 휴대전화 번호에도 시작 Coin을 다시 드립니다. 지우는 날은 미리 알립니다.」
8. **지켜보기.** 화면 — 이 화면의 묶음별 수(검수 대기·승인·반려·철회·열림), `/admin/treasury`, 운영 대기열, `/admin/audit-failures`. 셸([휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)의 2단계)에서:

   ```sh
   df -h /data
   sudo docker stats --no-stream
   sudo docker compose -f /data/buddha/compose.yaml logs --since 15m worker | grep -E '"level":(40|50)' | grep -E 'market maker|"queue":"maker"' | tail -n 20
   ```

   워커는 봇 스캔이 잡을 넣었거나 실패한 분에 그 수('market maker scan')를 info로 찍으므로(넣은 잡도 실패도 없는 분은 debug), 이 명령은 경고·오류(pino의 `level` 40·50) 가운데 봇의 것만 고른다 — 실행 실패('market maker failed in scan', 그리고 모든 대기열이 함께 쓰는 실패 경고 'job failed' 가운데 봇 대기열의 것 — 그 줄의 `"queue"` 필드가 `"maker"`다), 잡을 넣지 못한 것('market maker not enqueued …'), 정지의 정리가 남은 것('stopped market maker cleanup is pending'), 실패 기록을 쓰지 못한 것('market maker failure record could not commit'). 남는 줄이 없으면 좋다. psql(같은 절의 4단계)로 붙어 읽기만 한다. 아래 SELECT 다섯은 2026-12-08에 테스트 Postgres(5433)의 e2e DB에서 `BEGIN READ ONLY`로 실행 성공을 확인했다(묶음의 줄은 묶음이 없는 DB라 빈 결과만 봤다).

   ```sql
   BEGIN READ ONLY;
   SELECT status, count(*) AS markets FROM markets GROUP BY status ORDER BY status;
   SELECT a.payload ->> 'bulkBatchId' AS batch, a.status AS review, m.status AS market, count(*) AS markets
   FROM approval_requests a JOIN markets m ON m.id::text = a.target_id
   WHERE a.kind = 'market_review' AND a.target_type = 'market' AND a.payload ? 'bulkBatchId'
   GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
   SELECT r.state, r.reason, count(*) AS bots
   FROM market_maker_runtime r JOIN markets m ON m.id = r.market_id
   WHERE m.status IN ('open', 'paused')
   GROUP BY r.state, r.reason ORDER BY bots DESC;
   SELECT pg_size_pretty(pg_total_relation_size('market_maker_runs')) AS runs_size,
          count(*) FILTER (WHERE finished_at > now() - interval '1 day') AS runs_last_day
   FROM market_maker_runs;
   SELECT pg_size_pretty(pg_database_size(current_database())) AS db_size;
   ROLLBACK;
   ```

   봇이 모두 '실행 가능'(`ready`)으로 한가하면 `runs_last_day`는 열린 시장 × 144쯤이다(10분마다 — 체결이 있거나 출시 설정·시장 상태가 바뀌면 그만큼 더, ADR-0213 결정 7). 기다리는 봇(위험 단계 미정·무효, 주문 접수 닫힘, 시장 일시 중단, 원장 보류 등)은 하루 1,440행을 쓴다 — 547개가 모두 기다리면 하루 약 0.2 GB이고, 시장 하나를 오래 일시 중단해도 그 시장의 봇이 하루 1,440행이다. 금고가 모자라 열리지 못한 시장은 봇이 없어 실행 기록을 쓰지 않는다(시장마다 `market_maker_open_attempts`의 한 행만 고친다). `/data`(10 GiB, `data_volume_gb`)가 80%를 넘으면 오너에게 알린다(I-15). CPU는 t4g.small의 크레딧(standard, [terraform/README.md](../terraform/README.md))을 `terraform/`에서 본다(macOS의 `date`):

   ```sh
   aws cloudwatch get-metric-statistics --profile inno-frame --namespace AWS/EC2 --metric-name CPUCreditBalance \
     --dimensions Name=InstanceId,Value="$(terraform output -raw instance_id)" \
     --start-time "$(date -u -v-6H +%Y-%m-%dT%H:%M:%SZ)" --end-time "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
     --period 300 --statistics Minimum --query 'sort_by(Datapoints,&Timestamp)[-5:].Minimum'
   ```

   0으로 내려가면 오너에게 알린다(크레딧이 바닥나면 기준 성능으로 느려진다).

9. **그 뒤.** 열린 시장은 평소의 시장이다 — 거래 마감에 사람 계정이 낀 체결이 없으면 취소되고, 있으면 마감되어 한 관리자가 판정을 등록하고 다른 관리자가 확정한다([거래 없는 시장의 취소](#거래-없는-시장의-취소-20-adr-0117)). 일괄 개장한 시드 시장 가운데 105개까지가 2026-12-31 23:59:59 KST에 함께 닫힌다. 주문 접수나 위험 단계의 설정 변경은 다음 매 분 스캔에서 한가한 봇에도 닿는다(ADR-0213 결정 7). '전체 봇 끄기'는 즉시 취소 가능한 봇 주문을 정리한다(#422). 봇은 기다리는 동안 열린 시장마다 매 분 기록을 쓴다. 시장 하나를 일시 중단해도 그 봇이 중단 동안 매 분 기록을 쓰고(오래 두면 시장마다 하루 1,440행), 재개하면 다음 스캔에서 다시 호가를 낸다. 끝은 #149의 재초기화다([RESET.md](RESET.md)).

## 출시 운영 (#133, ADR-0171)

#133에서 오너가 정한 출시 운영의 규칙이다(오너 답 2026-11-25, ADR-0171). 출시 값(출시 설정)의 기록 표와 변경 승인은 [SETTINGS.md](SETTINGS.md)의 '출시 값 기록 표'와 '바꾸기와 변경 기록', 재초기화는 [RESET.md](RESET.md)다. 출시 값 묶음은 C5(오너 답 133-33)에서 A·L·b를 M15 값으로 바꾼 것(ADR-0278)이고, 재지급 여섯은 R2다(332-4, ADR-0172). 그 밖의 값 — 책임자, 처리 목표, 오너가 직접 정하는 운영 값(133-21), 금고와 동시 시장 상한, 관리자 서약 문구 — 은 #133의 남은 값이었고 출시 승인 ADR인 ADR-0180이 묶었다(오너 답 133-34\~133-49, 2026-11-29, 133-9). 출시 설정 37개의 값은 모두 SETTINGS.md '출시 값 기록 표'에 있다(37번째 '만료 세션 보존기간'은 #339의 ADR-0181). 가격 변동 알림 둘(#146, ADR-0183)과 M15 키 25개를 더한 전체는 64개다. 재초기화 뒤 첫 개장에는 기록 표 37개와 M15 필수 16개, 총 53개가 '승인됨'이어야 한다. 금고와 동시 시장 상한은 ADR-0215 M15-D22·ADR-0263을 따른다. 첫 개장 전의 점검과 그 기록은 [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)다(#149, ADR-0179). 이 절은 내부 문서이고 서비스 안내(#136)에 싣지 않는다.

**운영 담당(133-4).** 관리자 권한은 하나라(ADR-0056 결정 1-1) 모든 업무의 역할은 관리자다. 업무마다의 인원은 그 업무의 규칙이다 — 아래 표. 명단은 `/admin/admins`에 있고, 밖에는 문의 창구만 공개한다 — 고객센터 이메일, 고객센터 전화(바닥글의 사업자 정보. 처리방침은 메일의 국외 이전을 거부한 사람의 문의·권리 요구와 MY 설정 밖의 권리 요구의 창구로도 적는다 — 오너 답 137-13), 개인정보 보호책임자(직책과 이메일, 고객센터와 같은 주소, 133-5). 보호책임자의 직책은 '대표'다(오너 답 133-46). 고객센터 이메일은 서비스 도메인의 역할 주소를 메일 서비스가 직접 받는다 — 메일 서비스는 Google Workspace이고(오너 답 137-11, 위 [고객센터 메일함](#고객센터-메일함-google-workspace-adr-0182)), Cloudflare에 그 서비스의 MX·SPF·DKIM을 넣고, 다른 메일함으로 전달만 하지 않는다(133-47 — 받은 메일함 맨 위의 `Authentication-Results`를 보는 절차 때문이다, 위 [회원의 휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)). 값은 `apps/web/src/legal/business-info.ts`의 `privacyOfficer`·`email` 한곳에 사업자 정보 여섯과 한 코드 PR로 넣는다 — 실제 주소와 전화번호는 오너가 나중에 주고(137-9) 그 PR에서 받으며, 출시 전에는 #149 점검의 '고지'가 확인한다(ADR-0180 결정 7). 전화는 관리자가 받는다([고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)).

- **책임자.** 한 명 — 오너다(오너 답 133-35). 이 저장소는 공개라 이름 없이 '오너'로 적는다. 운영 승인·첫 개장 승인도 오너다(133-9·133-10) — 승인과 책임이 한 사람에게 모인다. 책임자가 맡는 일은 운영 승인, 첫 개장 승인(첫 시장의 검수 승인자, 149-1a), 주문 접수 첫 열기의 요청(331-7)과 아래 처리 목표의 확인 시각을 정하는 일이다(ADR-0180 I-6).
- **인원.** 관리자 3명 이상(ADR-0093 결정 4 — 판정에서 이해관계로 한 명이 빠져도 등록과 승인에 둘이 남는다). #149 점검이 '본인확인을 마친 관리자 3명 이상'을 확인한다(133-15). `/admin/admins`는 명단과 수만 보이고 본인확인 여부는 보이지 않는다. 그래서 코드 없이 둘을 함께 본다(ADR-0179 I-4): `/admin/admins`의 수가 3 이상이고(권한 부여는 본인확인을 마친 계정만 받는다), 시드 관리자 둘이 각각 `/admin/settings`의 변경 기록에 요청자나 승인자로 보인다(설정 변경은 본인확인을 포함한 온보딩을 마친 관리자만 한다). 수만 세는 읽기 전용 확인과 기록할 것은 [LAUNCH-CHECKLIST.md '관리자 셋 확인'](LAUNCH-CHECKLIST.md#관리자-셋-확인-133-15-i-4)이다. 시드 관리자는 재초기화마다 본인확인을 다시 한다([RESET.md](RESET.md)). 코드 하한은 그대로 2명(`MIN_ADMINS` — 회수는 2명 아래로 내려가지 않는다, ADR-0056 결정 1-9)이고, 셋은 이 절차로 지킨다.

| 업무                        | 인원                                                                                                                                                          | 절·근거                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 시장 개설과 검수            | 한 명 — 만들거나 고치거나 제출한 관리자도 검수를 승인·반려한다(그들은 기록으로 남는다)                                                                        | #78, ADR-0099·ADR-0219                                                        |
| 규칙 보충                   | 둘 — 요청과 다른 관리자의 승인                                                                                                                                | #80, ADR-0101                                                                 |
| 거래 일시 중단              | 한 명                                                                                                                                                         | #114, ADR-0102                                                                |
| 재개·조기 마감              | 둘                                                                                                                                                            | #114, ADR-0102                                                                |
| 판정 등록·승인, 판정 정정   | 둘 — 이해관계 없는 서로 다른 관리자                                                                                                                           | [관리자 권한과 이해관계](#관리자-권한과-이해관계-143-adr-0120), ADR-0103·0105 |
| 판정 이의 처리              | 한 명 — 그 판정의 등록자가 아닌 관리자                                                                                                                        | [판정 이의 처리](#판정-이의-처리-175-adr-0104)                                |
| 판정 지연 기록              | 한 명                                                                                                                                                         | [판정 지연 기록](#판정-지연-기록-142-adr-0106)                                |
| 판정 오류 사건과 보상       | 둘                                                                                                                                                            | [판정 오류 사건과 보상](#판정-오류-사건과-보상-144-adr-0165-adr-0166)         |
| 정산 다시 시도              | 한 명                                                                                                                                                         | [운영 대기열](#운영-대기열-145-adr-0163)                                      |
| 대사 보류 복구              | 둘                                                                                                                                                            | [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)                             |
| 금고 발행                   | 둘                                                                                                                                                            | [금고 발행과 마켓메이커 실행 확인](#금고-발행과-마켓메이커-실행-확인-129)     |
| 시장별 봇 정지·재개         | 한 명, 사유                                                                                                                                                   | [마켓메이커 운영 통제](#마켓메이커-운영-통제-130), ADR-0271                   |
| 전체 봇 끄기                | 한 명, 사유. 중단 시작 비율 복원은 둘                                                                                                                         | [마켓메이커 운영 통제](#마켓메이커-운영-통제-130), ADR-0271                   |
| 시험 공급 승인·정상 확대    | 각각 한 명, 사유. 확대는 관측 통과 뒤에만 가능                                                                                                                | ADR-0269·0270                                                                 |
| 봇 설정 변경·배정 예산 증액 | 설정은 한 명과 사유, 배정 예산 증액은 둘                                                                                                                      | [마켓메이커 운영 통제](#마켓메이커-운영-통제-130)                             |
| 비정상 체결 분류            | 둘                                                                                                                                                            | [개별 체결 분류](#개별-체결-분류-132-adr-0131)                                |
| 계정 제한·해제              | 둘                                                                                                                                                            | ADR-0056 결정 1-7                                                             |
| 출시 설정 변경              | 묶음별 — 늘리기·열기·'승인됨' 전환·보존기간과 방향 없는 경제 값의 변경은 둘, 줄이기·멈추기와 관측 값은 한 명(이의 기간·주문 속도 제한을 미정으로 돌리기는 둘) | [SETTINGS.md](SETTINGS.md) '변경 승인'(133-23·133-24, ADR-0175)               |
| 관리자 권한 부여            | 한 명(승인 없음) — 아래 서약                                                                                                                                  | ADR-0056 결정 1-3                                                             |
| 그 밖의 관리자 화면 작업    | 그 화면의 규칙                                                                                                                                                | README '화면'의 관리자 행                                                     |

**관리자 권한을 줄 때의 서약(133-28).** 운영자는 거래용 개인 계정을 따로 두지 않는다 — 관리자는 권한이 있는 동안 모든 시장에서 주문하지 못하는데(위 [관리자 권한과 이해관계](#관리자-권한과-이해관계-143-adr-0120)), 코드는 다른 번호로 만든 같은 사람의 계정을 알아보지 못한다(번호 하나에 계정 하나, ADR-0069 결정 1 #57 1항). 그래서 `/admin/admins`에서 부여하기 전에 대상에게서 다른 번호의 거래용 계정을 두지도 쓰지도 않는다는 서약을 받는다. 받았다는 기록은 그 관리자의 `/admin/admins` 권한 부여 사유에 남긴다(오너 답 149-7, ADR-0179). 관리자 작업 기록은 기간 없이 남고, 셋째 관리자는 재초기화 뒤에 부여하므로 그 기록은 첫 개장 뒤에도 남는다. 문구는 사람 이름 없이 아래에 둔다. 어긴 것은 거래 패턴 검토(#98)나 신고로만 드러난다.

> **서약 문구(149-7, 오너 답 133-48).** 「저는 관리자 권한이 있는 동안 다른 휴대전화 번호로 만든 거래용 계정을 두지도 쓰지도 않겠습니다.」

**부여 사유(ADR-0180 I-2).** 서약을 받은 관리자의 부여 사유에 받았다는 사실과 문구 전문을 함께 적는다: `서약 받음(ADR-0180): 「저는 관리자 권한이 있는 동안 다른 휴대전화 번호로 만든 거래용 계정을 두지도 쓰지도 않겠습니다.」`. 받는 방법(대면이든 글이든)은 정하지 않고, 연락처나 원문 메시지는 어디에도 남기지 않는다.

**시드 관리자 A·B(오너 답 133-49).** 시드가 만드는 두 관리자는 부여를 거치지 않아 부여 기록의 사유가 '시드'로 남고 고칠 수 없다. 그래서 A·B도 같은 문구로 서약하고, #149의 '관리자 셋 확인' 댓글에 '관리자 A·B 서약'과 시각(KST)을 남긴다 — 시드 관리자의 본인확인을 같은 댓글로 보이는 방식과 같다. 재초기화 뒤 시드 관리자 온보딩부터 셋째 관리자를 부여하기 전까지 받는다([RESET.md '#149 첫 개장 전'](RESET.md#149-첫-개장-전-adr-0179) 6단계, ADR-0180 I-3).

**결정할 관리자가 없을 때(133-27).** 판정에는 ADR-0093 결정 4(판정 지연으로 두고 관리자 권한을 새로 부여한다), 판정 밖의 2인 작업(시장 재개·조기 마감, 보충, 시장별 봇 예산 증액과 기존 2인 요청, 금고, 대사 보류 복구, 체결 분류, 판정 오류 사건·보상, 계정 제한, 출시 설정의 2인 변경)에도 같은 길을 쓴다.

1. 급한 위험은 관리자 한 명이 사유를 적고 먼저 막는다. 거래를 멈추려면 시장을 일시 중단한다(#114, ADR-0102). 봇만 멈추려면 관리자 시장 상세에서 '봇 정지'를 실행한다. 모든 시장의 봇을 멈추려면 `/admin/market-makers`에서 '전체 봇 끄기'를 실행하고 원장 보류로 남은 주문을 확인한다([마켓메이커 운영 통제](#마켓메이커-운영-통제-130), ADR-0271). 시장별 봇 재개는 한 명이 할 수 있다. 전체 봇을 끈 뒤 위험 단계 설정을 복원하려면 두 명이 필요하다. 그 밖에 출시 설정의 줄이기·멈추기(시작 지급액·재지급 소진 기준액·1회 지급액·주기 안 횟수·누적 상한 낮추기, 재지급 대기기간·횟수 주기 높이기, 주문 접수 닫기 등)도 관리자 한 명이 바로 한다([SETTINGS.md](SETTINGS.md) '변경 승인').
2. 요청은 결정할 관리자가 돌아올 때까지 기다리거나, `/admin/admins`에서 새 관리자 권한을 부여해(승인 없음, 위 서약) 그 관리자가 결정한다. 2인 통제를 건너뛰는 길은 없다(ADR-0056 결정 1-4).
3. 요청 단계에서 결정할 사람이 없다고 거절되는 작업(`no_decider` — 출시 설정의 2인 변경 요청도)은 관리자를 더 둔 뒤 다시 요청한다. 개설 검수는 2인 작업이 아니다 — 제출한 관리자도 승인·반려하므로(ADR-0219) 혼자 남은 관리자도 시장을 검수해 공개한다.

**처리 목표(133-6, 오너 답 133-43).** 내부 목표만 정해 여기에 적고 서비스 안내(#136)에는 싣지 않는다 — 저장소는 공개라 수치는 누구나 볼 수 있다. 판정 이의에는 검토 기한이 없고(ADR-0093 결정 1 #173 7항, 늦어지면 판정 지연 기록) 제재 이의의 14×24시간은 회원 쪽 기한이다(ADR-0084) — 이 목표와 다르다.

| 업무                             | 내부 목표                                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 운영 시간(관리자 화면을 보는 때) | 매일 정해진 때 1회(KST). 긴급 초안은 아래의 별도 목표를 따른다. 첫 시장의 판정 예정·이의 기한·지급 무렵에는 추가로 확인한다       |
| 판정 대기·지연 대응              | 예정 판정 시각(이의·정정이 잡아 둔 잠정 결과는 이의 기한)부터 24시간 안에 판정 등록이나 [지연 기록](#판정-지연-기록-142-adr-0106) |
| 정산 실패·처리 멈춤 대응         | [운영 대기열](#운영-대기열-145-adr-0163)에 보인 때부터 24시간 안에 조치(정산 다시 시도·보류 복구 요청)하거나 원인 확인            |
| 신고 처리                        | 주별 90번째 백분위 72시간 이하([관측 지표](#관측-지표-96151-adr-0169adr-0170)의 '신고 처리 시간')                                 |

- **확인 시각.** '매일 정해진 때'의 시각은 책임자(오너)가 정해 관리자에게 알리고 여기에 적지 않는다(ADR-0180 I-5). 목표는 실제 경과 시간으로 본다.
- **고객센터 메일함.** 매일 확인 때 고객센터 메일함도 본다 — 조기 결과 제보만이 아니라 새로 온 메일과 '처리 중' 라벨이 붙은 메일 모두다(오너 답 357-3, ADR-0196 I-7). 위 표의 네 행(133-43)은 그대로이고 메일 처리의 목표 시간은 정하지 않았다. 메일함은 사업자 정보 PR이 만든다(위 [고객센터 메일함](#고객센터-메일함-google-workspace-adr-0182)).
- **판정.** 목표는 관리자 한 명이 하는 판정 등록이나 지연 기록까지이고, 다른 관리자의 승인은 다음 확인 때일 수 있다. 이의·정정이 잡아 둔 시장은 지연 기록으로 목표를 채운다 — 판정 이의의 검토 기한이 아니다. 지연 기록의 다음 검토 시각은 7일 안이다(코드 고정값).
- **정산.** 처리 멈춤은 자동 전이가 30분 늦으면 목록에 나타난다(코드 고정값). 원인 확인을 따로 남길 곳은 두지 않는다 — 정산 다시 시도는 그 사유가 기록이다(ADR-0180 I-5).
- **신고.** 대상별 첫 신고부터 닫힌 때까지의 실제 경과 시간이고 90번째 백분위는 nearest-rank라, 그 주에 접수된(가장 먼저 들어온 신고의 주) 처리 건이 9건 이하면 가장 늦은 건이다.
- **확인 사이.** 최대 약 24시간이다. 그동안 시장이 사유 없이 '판정 지연'이나 '지급 지연'으로 보일 수 있다 — 화면 밖 알림은 아직 이 일을 알리지 않는다(아래 133-29).

**화면 밖 알림(133-29 → M15-Q5, ADR-0218).** 관리자 알림의 발송함·발송기·전달 기록과 `/admin/alerts`가 있다 — 긴급은 SMS, 정기는 이메일, 모든 알림은 목록에도([관리자 알림](#관리자-알림-397-adr-0218)). 판정 지연·정산 실패·대사 보류를 알림으로 올리는 생산자는 아직 없어(P30·P51·P57, 야간 당직은 #444) 그 일은 [운영 대기열](#운영-대기열-145-adr-0163)과 `/admin/audit-failures`에서 본다. 운영에서는 처리방침·수집·이용 동의에 대한 오너 답 전까지 문자·메일이 나가지 않는다. 예정 개장 시각이 지났는데 열리지 않은 시장도 대기열에 넣지 않고 관리자 시장 목록에서 본다(133-32).

**첫 개장과 시장 늘리기(133-11·133-13·133-14).**

- **재초기화 전의 데모(ADR-0213).** 재초기화 전의 DB에서는 이 절을 따르지 않고 시드 개장 예정 시장을 일괄로 연다(오너 요청 2026-12-08 "Open them without following #149", 읽은 것은 ADR-0213 결정 2 — [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)). 재초기화가 데모를 모두 지운 뒤에는 이 절 그대로다(ADR-0213 I-10).
- **첫 개장은 시장 하나.** 마감이 짧은 시장 하나로 개장 → 판정 → 정산 → 봇 자금 회수([종료 시장의 마켓메이커 자금 회수](#종료-시장의-마켓메이커-자금-회수-181-adr-0125))를 한 바퀴 돈 뒤 늘린다. 첫 개장의 승인은 오너다(133-10).
- **첫 개장 승인(오너 답 149-1a·149-1b, ADR-0179).** 오너가 첫 시장의 검수를 승인하는 사람이 된다. 오너가 아닌 관리자가 새 초안을 만들고 유동성 설정을 넣고 검수에 제출하며, 예정 개장 시각은 오너가 승인할 시각보다 뒤로 둔다. 시장 공개 검수는 관리자 1인이 결정해 코드는 만든 관리자의 승인을 막지 않으므로(ADR-0219), 오너가 그 시장을 만들거나 고치거나 제출하지 않는 것은 이 절차가 지킨다. 오너는 승인 사유에 출시 승인 ADR 번호, 점검표 커밋, 배포 sha를 적는다. 검수 승인이 시장을 여는 단계라 새 코드는 없다. 기록은 문서와 화면 둘 다다 — 출시 승인 ADR과 #149 댓글에 남기고, 관리자 화면의 검수 승인 사유가 그 ADR 번호를 가리킨다. 차례와 댓글 형식은 [LAUNCH-CHECKLIST.md '첫 개장 승인과 기록'](LAUNCH-CHECKLIST.md#첫-개장-승인과-기록-149-1a149-1b)이다.
- **늘리는 조건.** 첫 시장의 지급 완료(SETTLED)과 봇 자금 회수가 끝나고 [대사](#대사와-보류-복구-93-adr-0119) 불일치와 판정 지연이 없는지 확인한다. 두 관리자가 첫 시장의 통합 검증 결과와 #130 증액 근거 항목을 보고 시장을 늘릴지 판단한다(133-14·133-38). 판단은 출시 승인 ADR(ADR-0180)의 상태 줄과 #149 댓글에 남기고, 다음 시장의 검수 승인 사유에 그 ADR 번호를 적는다(149-1b). 첫 바퀴 뒤 한 번 판단하고 이후 상한을 올릴 때마다 같은 절차를 거친다. 상한 안에서 회수가 끝난 시장을 새 시장으로 바꿀 때는 예비분과 한도를 확인한 뒤 검수 승인한다.
- **상한을 1개에서 3개로 올릴 때.** 두 관리자의 판단 뒤 기록 표와 ADR을 갱신하고, `/admin/settings`에서 동시 봇 지원 시장 수 3개를 사유와 함께 '승인됨'으로 요청해 다른 관리자가 승인한다. 배정 총액 한도는 120,000 Coin 그대로다. 금고 추가 발행은 별도로 요청해 다른 관리자가 승인한다. 상한 인상 전에 다시 묻기로 한 #83과 #90에는 M15-D22로 답을 받았다. 이진 시장을 유지하고 자동 개인화를 제외하므로 다중 선택·수치형·조건부 시장과 홈 개인화는 계속 보류한다(N07 §7.4·§7.1).
- **다음 시장의 검수 승인은 그 판단 뒤에 한다.** 검수를 통과한 개장 예정 시장은 워커가 매 분 확인해 금고 잔액·배정 한도 등 공개 조건을 충족하면 자동으로 연다(위 '금고 발행과 마켓메이커 실행 확인'). 그래서 조건이 채워지기 전에는 다음 시장을 검수 승인하지 않는다.
- **시드 초안과 시드 개장 예정 시장(ADR-0210, ADR-0213, ADR-0227).** 시드 초안은 초안이고, ADR-0227 전의 시드 개장 예정 시장은 열리지 않으며, 둘 다 봇 예산을 묶지 않으므로 동시 시장 상한과 '다음 시장의 검수 승인'에 세지 않는다. 첫 시장에는 쓰지 않는다(ADR-0179 I-5). 재초기화 전의 데모 기간에는 [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)으로 연다 — 승인자가 오너일 필요는 없다(ADR-0213). 재초기화 뒤의 시드 초안은 같은 화면에서 관리자 한 명(운영에서는 오너)이 준비하고 승인하되, 그 승인은 위 '늘리는 조건'과 '다음 시장의 검수 승인은 그 판단 뒤에 한다'와 동시 시장 상한을 따른다 — 승인한 시장은 공개 조건을 충족하면 자동으로 열리기 때문이다([시드 초안](#시드-초안-adr-0227), ADR-0227 I-6).
- **검수 — 전제 조항을 둔 이진 시장(오너 답 83-4, ADR-0186 결정 3).** 조건부 시장을 유형으로 따로 두기 전까지, '취소·연기·자료 미발표 처리'(#400 전의 '지연·취소·무효 처리') 칸에 '전제 사건이 일어나지 않으면 무효'를 적은 시장(예: 'A가 후보로 확정되면 A가 당선될까')은 반려 사유 '기타'로 반려하고 설명에 ADR-0186을 적는다. 질문한 사건 자체가 취소·연기될 때의 처리를 그 칸에 적는 것은 그대로다(#172 10항).
- **동시 시장 상한.** 첫 개장은 1개, 통합 검증 뒤 두 관리자가 확대하기로 하면 최대 3개다. 위 [금고 발행과 마켓메이커 실행 확인](#금고-발행과-마켓메이커-실행-확인-129)의 '봇 배정 한도'대로 미회수 시장 수와 배정 총액을 함께 확인한다. 한꺼번에 승인할 때는 먼저 승인해 아직 배정하지 않은 시장까지 더해 두 한도 안에 드는지 본다.
- **금고 첫 발행과 예비분(ADR-0263).** 발행 목표는 동시 시장 상한 × 40,000 Coin + 예비분 10,000 Coin이다. 첫 발행 50,000 Coin은 재초기화 뒤 한 번에 요청한다(사유 `ADR-0263 첫 발행 1 × 40,000 + 예비분 10,000`). 상한을 3개로 올리면 80,000 Coin을 추가 발행해 목표 130,000 Coin을 맞춘다. 첫 시장부터 검수 승인 전에 `/admin/treasury`의 가용 Coin이 아직 배정하지 않은 시장들의 A 합계(이번에 승인할 시장 포함) + 10,000 이상인지 본다. 모자라면 별도의 2인 발행으로 먼저 채운다. 예비분을 지키는 일은 운영자의 몫이다.
- **공개 출시 뒤 처음 정산된 시장과 스코어링(#110).** 가입 허용 목록을 비운 뒤(아래 '공개 출시 때 목록 비우기'의 승인) 개장한 시장 가운데 하나가 처음으로 지급 완료(SETTLED)되고 그 봇 자금 회수가 끝나면(관리자 시장 상세의 '시장 자금 회수'가 '회수 완료 기록'이고 처리 근거가 '정산 완료'), 다음 시장을 검수 승인하기 전에 — 위 예비분 점검과 같은 때 — 보류한 #110(스코어링·평판·순위·실력 배지)의 단계를 오너에게 다시 여쭌다. 비우기 승인 전에 개장한 시장('연 시각'이 승인 전)과 취소(CANCELLED)된 시장은 세지 않고, 다음 시장의 검수 승인은 그 답을 기다리지 않는다(오너 답 110-1, ADR-0197 결정 2 — 읽은 것은 ADR-0197 I-3). 단계만 묻는 것이라 #110의 시작이 아니고, 시작하기로 하면 그다음은 위 [팀·기관 대회 요청](#팀기관-대회-요청-150-adr-0192)의 '#110을 시작할 때'대로다.

**첫 개장 뒤 문제가 생길 때(오너 답 149-4).** 급한 위험은 관리자 한 명이 바로 하는 작업으로 먼저 막는다(133-27). 이미 있는 통제를 이 순서로 쓴다. 거래 재개·조기 마감, 주문 접수 열기, 위험 단계 설정 복원에는 두 명이 필요하다. 시장별 봇 재개는 관리자 한 명이 사유를 남긴다.

1. 시장 일시 중단 — 관리자 한 명, 사유, 즉시(#114, ADR-0102). 그 시장의 대기 주문은 봇의 것까지 취소된다(ADR-0113).
2. 주문 접수 닫기 — `order.accepting`을 거짓·'시험값'(또는 미정)으로. 관리자 한 명, 즉시([주문 접수](#주문-접수-119-adr-0112)). 변경 창은 지금 상태로 열리는데 '승인됨'으로 두면 2인 요청이 되어 접수가 열린 채다(SETTINGS.md '변경 승인'의 (2), 331-6).
3. 전체 봇 멈추기 — 관리자 한 명이 `/admin/market-makers`에서 사유를 적고 '전체 봇 끄기'를 실행한다. 중단 시작 비율은 미정이 된다. 원장 보류로 남은 주문은 대사·복구 후 다시 정리한다.
4. 시장별 봇 정지 — 관리자 한 명이 시장 상세에서 사유를 적고 '봇 정지'를 실행한다([마켓메이커 운영 통제](#마켓메이커-운영-통제-130), ADR-0271).

원인마다의 절차는 [대사와 보류 복구](#대사와-보류-복구-93-adr-0119)(시장 불일치는 지속 보류를 만들고 거래 중이면 자동으로 일시 중단한다), [판정 지연 기록](#판정-지연-기록-142-adr-0106), [판정 오류 사건과 보상](#판정-오류-사건과-보상-144-adr-0165-adr-0166)이다. 점검표에도 같은 순서가 있다([LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md#첫-개장-뒤-문제가-생길-때-149-4)).

### 베타 운영 점검과 정책 검토 (#473, ADR-0294)

**매일(KST).** 담당 관리자는 `/admin/operations`에서 현재 미해결 건과 오늘 발생한 건을 나누어 보고 대사 보류와 실패, 정산 재시도, 즉시 중단 사유, 봇 장애·보호를 먼저 확인한다. 즉시 중단 사유는 경보 건수다. [즉시 중단 사유 알림](#즉시-중단-사유-알림-423-adr-0274)에 따라 해당 시장의 거래 상태와 봇 보류 여부를 확인하고 수동 중단이 필요한지, 이미 중단되어 원인 확인과 복구 절차가 필요한지 판단한다. 이어서 생성 실패, 미검토 초안, 검수 대기와 공개 보류를 확인한다. `/admin/alerts`의 해당 사건과 시장 상세에서 원인을 대조한다. 조치가 남으면 담당자와 다음 확인 시각을 인계하고, 점검을 마치면 오늘 확인을 기록한다. 이 표시는 관리자 전체가 공유하며 미해결 건은 그대로 남는다. 확인 뒤에 들어온 경보와 처리 실패도 살핀다. 즉시 중단·복구와 판정 기한은 주간 회의까지 미루지 않는다.

긴급 초안은 매일 한 번만 보는 대상에서 제외한다. 08시부터 23시 전까지의 운영 시간으로 15분 안에 검토를 시작하는 것이 목표다. 야간에는 연결된 일정의 당직과 08시 재확인 절차를 따른다([자동 생성 초안 검토](#자동-생성-초안-검토-444-adr-0249)). 외부 알림을 꺼 둔 동안에도 관리자 알림함을 확인한다.

**개장 전.** 같은 선거·선발 결과에 후보가 여럿이면 후보마다 비슷한 시장을 일괄 개장하지 않는다. 이미 열린 시장과 개장 예정 시장의 판단 조건을 대조하고, 수요와 공급이 한 곳에 모이도록 대표 질문을 우선한다. 다른 후보 시장이 필요하면 별도의 판단 가치와 예상 수요, 기존 호가 깊이, 남은 시장 수와 배정·위험 한도를 검토하고 승인 사유에 남긴다. 근거가 부족하면 초안으로 둔다.

**주 1회.** 관리자는 `/admin/beta-metrics`에서 직전 월요일 00시부터 이번 월요일 00시 전까지의 한국 시각 한 주를 선택한다. 그 전 주의 기록과 비교하고 변경한 묶음이 있으면 적용 전후의 같은 길이 구간을 대조한다.

1. 검수 소요 시간, 생성 성공과 중복, 양방향 호가 가용성·체결·만료, 예약 위험과 보유 손실의 관측 최댓값, 보호 진입과 재개 성공, 대사 차이와 지연을 살핀다. 일별 비율을 평균하지 않고 주간 분자와 분모를 확인한다. 분모 없음, 관측 누락, 설정 미정, 진행 중인 기간은 구분해 적는다. #431의 화면 지연은 CI의 시험값이므로 측정한 커밋과 시각을 확인한다.
2. 운영 대기열·알림과 해당 시장의 기록으로 원인을 확인한다. 근거가 부족하면 유지하고 다음에 확인할 지표를 정한다. 바꿀 때는 민감도(`b`), 물량(수량·단계 수·증가 및 감소 상한·시험 상한·L·A·안전 간격), 보호(단계 임계·신호·시간 창) 중 **한 번에 한 묶음**만 고른다. 다음 묶음까지의 간격은 관측 결과를 보고 주간 검토에서 정한다(ADR-0215 M15-D33).
3. 현재 시장 설정이나 프리셋의 전체 값을 먼저 불러온다. 한 묶음 안의 필요한 값만 고치고 변경하지 않을 필수값과 상한은 그대로 넣는다. 특히 프리셋의 상한 칸을 비우면 새 버전에서 그 상한이 사라진다. 저장 전에 이전 버전과 대조한다. 전역 출시 설정은 한 항목씩 변경한다. 적용 전의 버전을 다시 읽고 변경 사유를 남긴다. 예산 증액·거래 재개·출시 설정 승인에 필요한 별도 절차는 그대로 따른다. 적용 뒤에는 버전과 대사 결과를 확인하고 필요하면 원복도 새 변경으로 기록한다(ADR-0273·0275).

서버의 체결 전송과 주문 취소 지연은 각각 해당 주의 표본 수와 95백분위(ms)를 주간 기록에 남긴다. 시간별 자료는 해당 시간이 끝난 뒤 14일간 보관한다. 월요일 01시(KST)부터는 그 전 주의 첫 시간 자료가 만료되어 두 주를 모두 조회할 수 없으므로 지난번에 남긴 주간 기록으로 비교한다. 기록이 없거나 조회할 수 없는 값은 누락으로 표시한다.

주간 기록은 유지 결정도 포함한다. 운영 기록에 아래 한 줄을 남기고 실제 변경이 있으면 해당 설정의 변경 이력과 연결한다.

| 검토일·대상 기간(KST) | 근거 지표와 누락                             | 대상과 묶음         | 유지·변경 사유 | 적용 전 → 적용 후 버전과 값   | 승인·대사 기록 | 다음 확인 시각과 지표   |
| --------------------- | -------------------------------------------- | ------------------- | -------------- | ----------------------------- | -------------- | ----------------------- |
| 날짜·시작과 끝        | 건수·분모·비율·지연별 표본 수와 95백분위(ms) | 시장·프리셋·설정 키 | 결정과 이유    | 버전 번호 또는 설정 변경 시각 | 이력 참조      | 확인할 효과와 원복 조건 |

**출시 값의 재검토(133-25).** 첫 시장이 정산되고 봇 자금 회수가 끝난 뒤 한 번 다시 본다. 그 뒤에는 값·규칙이 바뀔 때(ADR-0129 결정 6의 계기 — 최종 수치, 재지급, 유료·수수료, 실제 수요·지연, 매칭·위험·정산 규칙) 다시 본다. 주간 검토와 별개로 이때의 재검토를 유지한다. #71 모형과 #131의 재실행 규칙 중 M15의 A·L·b는 [기존 실험과 변경 검증](research/430-market-maker-policy/README.md)을 검토한다. 세 값은 이전 모형에 넣어 다시 돌리지 않는다(M15-Q9, ADR-0278). 다른 값과 규칙에는 기존 검증을 적용한다. 지표 문턱은 첫 재검토에서 정한다. 첫 재검토 때 보류한 #147의 예약·조건부 주문을 다시 여쭌다(ADR-0185 결정 2). 같은 때 보류한 #83의 다중 선택·수치형·조건부 시장도 운영 지표와 회원 제안을 보고 다시 여쭌다 — 먼저 값의 재검토와 지표 문턱, 그다음 보류한 유형·기능마다 단계만 묻는 질문(#147의 둘·#83의 셋·#148의 둘·#87의 둘·#190의 하나·#97의 하나·#91의 하나·#191의 하나, 모두 열셋이라 네 번(#83과 #91, #148과 #87, #147·#190·#97, #191)에 나눔 — ADR-0199 결정 2), 채택한 유형의 설계 질문은 그 뒤에 따로 한다(ADR-0186 결정 2). 같은 때 보류한 #148의 자유 게시판·실시간 채팅도 다시 여쭌다 — 공개 출시(#338)를 먼저 정하게 되면 그 전에 묻고(아래 '공개 출시 때 목록 비우기'), 자유 게시판은 관측 지표의 값을, 실시간 채팅은 그 값과 위 '처리 목표'(133-43)를 지켰는지를 보며, 관측 지표에는 목표치가 없어(95-11) 그 값은 판단 자료일 뿐이고 이 문단의 지표 문턱은 출시 값의 문턱이라 이 판단의 기준이 아니다(오너 답 148-1·148-2, ADR-0187 결정 2). 같은 때 보류한 #87의 사용자 Follow와 좋아요 외 반응도 #148과 함께 다시 여쭌다 — 공개 출시(#338)를 먼저 정하게 되면 그 전에 묻고, 사용자 Follow는 관측 지표의 값을 보며 그 값도 판단 자료일 뿐이다(오너 답 87-1·87-2, ADR-0188 결정 2). 같은 때 보류한 #190의 통합 사용자 검색도 #148·#87 다음 번에 다시 여쭌다 — 공개 출시(#338)를 먼저 정하게 되면 그 전에 묻고, 사람 찾기를 보는 관측 지표가 없어(96-5) 따로 볼 값은 없다(오너 답 190-1, ADR-0189 결정 2 — '#148·#87 다음 번에'는 ADR-0189 I-6). 같은 때 보류한 #97의 이메일·푸시 알림도 #190과 같은 번에 다시 여쭌다 — 공개 출시(#338)를 먼저 정하게 되면 그 전에, 회원이 이의 기한을 몰랐다고 알려 오면 그보다도 먼저 묻고(위 [판정 이의 처리](#판정-이의-처리-175-adr-0104)), 관측 지표의 결과 조회(151-2)는 한국 날짜 D\~D+7로 세어 24시간의 이의 기간 안에 결과를 보았는지를 보이지 못해 따로 볼 값은 없다(오너 답 97-1, ADR-0191 결정 2 — '#190과 같은 번에'는 ADR-0191 I-6). 같은 때 보류한 #91의 0이 아닌 거래 수수료도 #83과 같은 번에 다시 여쭌다 — 유료 Coin 판매(#111)의 질문을 먼저 여쭙게 되면 그 전에 묻고(그때 물었으면 여기서는 그때의 답을 따른다), 공개 출시(#338)와는 묶지 않으며, 그동안 거래·정산 수수료는 코드의 0 그대로다(오너 답 91-1·91-2, ADR-0193 결정 2·ADR-0198 결정 3 — '#83과 같은 번에'는 ADR-0193 I-5, '먼저 여쭙게 되면'은 ADR-0193 I-9·ADR-0198 I-3). 들이기로 정해도 요율 값은 그 자리에서 정하지 않고, #71 모형과 #332 driver가 수수료를 입력으로 받게 고쳐 후보를 비교하고 #131과 함께 돌린 뒤에 정한다(ADR-0193 결정 2). 보류한 #147의 Post-only는 #91에서 수수료를 0으로 확정하면 다음 번에 따로, 들이기(설계 포함)로 정하면 #91 2항의 답 다음에 여쭙고, #91을 다시 보류하면 여쭈지 않는다(오너 답 147-8, ADR-0193 결정 3 — 차례는 ADR-0193 I-10). 같은 때 보류한 #191의 봇 비중 축소(사용자 호가가 충분할 때 운영 봇의 비중을 줄이는 일)도 넷째 번에 단계만 다시 여쭌다 — 공개 출시(#338)·동시 시장 상한과는 묶지 않고, 첫 시장의 기록(주문·체결 행을 읽기만 하는 조회로 다시 센 사람끼리 체결한 몫과, 봇을 뺀 사람 호가만으로 YES·NO 양쪽이 있던 시간 — 대략)과 [현재·누적 MM 지표](#현재누적-mm-지표-확인-182-adr-0126)의 게시 호가 공백, 그때 열린 시장이 있으면 그 시장의 봇·사람 호가 깊이를 보며, 그 값은 판단 자료일 뿐 '충분하다'를 재는 지표·기준(#191 2·3항)이 아니고 이 문단의 지표 문턱도 그 기준이 아니다(오너 답 191-1, ADR-0199 결정 2 — '넷째 번에'는 ADR-0199 I-4, 볼 것은 I-6·I-7). 값의 재검토에서 사용자 호가를 근거로 유동성 표준값이나 위험 단계 값을 낮추려 하면 이 질문을 그보다 먼저 한다(오너 답 191-3, 위 [마켓메이커 운영 통제](#마켓메이커-운영-통제-130)). 그때 비중 축소를 설계하거나 착수하기로 정하면 그다음 질문 전에 보류한 #355의 교차 매도·회원용 쌍 변환을 다시 여쭙고(오너 답 355-1·355-2 — 착수는 ADR-0199 I-8), #191의 시장가격 추종은 비중 축소의 설계 질문 뒤에 여쭌다 — 여기서는 여쭈지 않고, 비중 축소를 다시 보류하면 여쭈지 않는다(오너 답 191-2, ADR-0199 결정 2). 같은 때 보류한 공개 출시(#338)의 두 칸(넘어가는 조건과 시기, 절차와 사용자에게 알리는 방식)도 다시 여쭌다. 두 칸은 단계 질문과 그 답에 이어서 묻는 질문을 마친 다음 번에 따로 묻고, 단계 질문의 수에는 넣지 않는다. 아래 '공개 출시 때 목록 비우기'가 #338 전에 묻는 것은 그보다 먼저 묻는다(오너 답 338-1, ADR-0194 결정 2 — 차례와 설계 질문과의 관계는 ADR-0194 I-4). 이 시점은 점검표에도 적었다(#149, [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md#재검토-시점-133-25)). 볼 지표는 ADR-0129 결정 6의 목록(작은 예산 무체결, 보호가격 제한·체결가격 폭, OPEN 공백·단계 체류, 독립 참여·양방향 수요·사람간 거래, 전체 위험 합·금고 재원·회수·취소/재게시 빈도)과 [현재·누적 MM 지표](#현재누적-mm-지표-확인-182-adr-0126), [관측 지표](#관측-지표-96151-adr-0169adr-0170)다.

**가격 변동 알림 켜기·멈추기(#146, ADR-0183).** 두 출시 설정 — 임계값 `price_alert.threshold_pp`(%p, 정수 1\~98)와 재알림 간격 `price_alert.interval_hours`(시간, 정수 1\~24) — 이 **둘 다 '승인됨'일 때만** 알림이 간다(146-4). 승인 묶음은 경제 값의 방향 없는 줄이다(146-14 — 선행 마감 최소 간격과 같다).

1. **배포 뒤.** 두 항목은 미정이다(146-13). 회원의 켜는 곳은 '가격 변동 알림은 준비 중입니다.'이고 아무에게도 알리지 않는다. 회원이 그동안 보낸 켜기 요청은 저장되지만 쓰이지 않는다.
2. **켜기.** 값을 정한 ADR이 먼저다 — 오너가 정한 값을 그 ADR이 [SETTINGS.md](SETTINGS.md) '출시 값 기록 표'의 둘째 표(출시 점검 밖의 출시 설정)에 적고 머지한다(133-23 — 기록 표는 ADR이다). 그 뒤 `/admin/settings`에서 키마다 한 관리자가 그 값과 상태 '승인됨', 사유 '그 ADR 번호'로 요청하고 다른 관리자가 승인한다(2인, ADR-0175). 둘 다 승인되면 그 뒤에 시장가격을 바꾼 체결부터 알리고, 켜는 곳은 '24시간 전보다 N%p 이상 움직이면, 같은 시장은 M시간에 한 번까지'를 보인다.
3. **곧바로 멈추기.** 관리자 한 명이 어느 한 항목을 '승인됨'에서 내린다 — 같은 값의 시험값으로 바꾸거나 미정으로 돌린다(1인 즉시, 331-5·146-14). 그 뒤의 접수부터 아무에게도 알리지 않고 켜는 곳은 '준비 중'으로 돌아간다. 회원이 켜 둔 스위치는 그대로 남아, 다시 두 관리자가 '승인됨'으로 넣으면 그때의 값으로 다시 알린다. 회원 한 명의 알림을 운영자가 끄는 길은 없다(회원이 스위치나 수신 설정으로 끈다).
4. **값 바꾸기.** 새 값 ADR이 기록 표를 고친 뒤 2인으로 바꾼다(값→값은 방향과 상관없이 2인). 바꾼 값은 다음 체결부터 쓰이고, 간격은 이미 받은 알림을 새 값으로 센다.

**약관·처리방침과 출시 값(#137, ADR-0176).** 세 문서(`/terms`·`/privacy`·`/refund`)는 출시 설정의 값을 숫자로 싣지 않는다 — 관리자가 바꾸는 값은 '화면에 표시한 값을 따릅니다'다(133-2). 숫자로 싣는 운영 값은 보존기간 아홉과 매일 자동 백업 수 둘뿐이라, 이 둘은 문서가 먼저다.

- **보존기간을 넣거나 바꿀 때(133-8).** 처리방침과 개인정보 수집·이용 동의문의 일수는 코드의 `POLICY_RETENTION_DAYS`(`packages/shared/src/retention.ts`)다. 오너가 일수를 승인하면 ① 그 값을 넣은 방침 개정(새 판 — 아래)을 먼저 배포하고 ② 그 뒤 한 관리자가 `/admin/settings`에서 같은 값을 '승인됨'으로 요청하고 다른 관리자가 승인한다(2인, [SETTINGS.md](SETTINGS.md) '변경 승인'). 처음 넣을 때도 같은 차례다. 승인하면 워커의 다음 매일 처리(04:30 KST)가 기간이 지난 기록을 지운다. 방침과 다른 값을 DB에 넣지 않는다 — 지우는 것은 DB 값이고 회원에게 알린 것은 방침이다.
- **'승인됨'에서 내리면(#137 오너 답 2, 2026-11-27).** 보존기간 항목을 '승인됨'에서 미정이나 다른 상태로 내리는 것은 관리자 한 명이 바로 한다 — 그 종류의 삭제가 멈춘다([SETTINGS.md](SETTINGS.md) '변경 승인'). 방침은 기록마다 보류를 거는 문장('수사·조사가 끝날 때까지 보유')을 두지 않으므로(기록 하나를 붙잡는 방법이 없다), 내린 채로 두지 않는다: 내린 관리자는 곧바로 ① 방침의 값을 다시 '승인됨'으로 요청해 다른 관리자의 승인을 받거나 ② 그 기간을 바꾸는 방침 개정(위 차례)으로 이어 간다.
- **#149 점검.** `retention.*` 아홉이 모두 '승인됨'이고, 그 값이 `/privacy`가 보이는 일수와 같은지(방침에 '미정'이 남지 않았는지) 본다. 재초기화가 `release_settings`를 비우므로 재초기화 뒤 기록 표대로 다시 넣은 다음에 본다(133-12).
- **개정과 판.** 약관이나 방침을 고치면 그 문서의 판을 더한다(`apps/web/src/legal/versions.ts` — 시행 중인 판을 시행일 이름의 모듈에 글자 그대로의 문서로 얼려 목록에 두고 새 판을 더하며, 시행한 판은 고쳐 쓰지 않는다). 얼린 판은 공통 사실 문장·상수·보존 일수를 읽지 않고 그때의 문자열을 그대로 담는다(사업자 정보 `{{…}}`만 남긴다) — 읽으면 그 값이 바뀔 때 지난 판도 바뀐다. 판마다의 문구는 `legal.test.ts`의 `VERSION_FINGERPRINTS`가 고정한다. 약관이나 방침을 고치면 그 동의 항목(`CONSENT_DOCUMENTS`의 `terms`·`privacy`)의 판도 늘 더한다 — 판 목록의 시행일과 동의 판이 같아야 한다(`legal.test.ts`, ADR-0181 결정 6). 권리에 달린 것은 그 판의 `requiresReconsent`뿐이다: 회원의 권리를 바꾸는 개정이면 참으로 두어 다음 로그인 때 다시 묻고(#57-5), 아니면 거짓으로 두어 묻지 않는다. 앞으로의 개정은 시행 7일 전부터 서비스 화면에 공지한다. 약관은 회원에게 불리한 변경을 30일 전부터 공지하고 이메일로도 알리며(제3조), 방침은 회원의 권리에 중요한 변경을 30일 전부터 공지한다 — 방침의 문장에는 이메일이 없다. 두 문장은 137-2b가 그대로 두었다. #137의 첫 판, #339의 방침 판(ADR-0181), #137의 메일 서비스 판(ADR-0182 — 고객센터 메일의 위탁과 국외 이전)과 #357의 약관·방침 판(ADR-0200 — 권리침해 글의 숨김 요청과 조기 결과 제보)은 게시와 함께 시행한다(137-2a·339-3·137-12·357-2 — 첫 개장 전 재초기화가 모든 계정을 지워 알릴 회원이 없다). #339의 판, 메일 서비스 판과 #357의 두 판은 재동의를 묻지 않는다(339-3·137-12·363-1).
- **백업(137-7, #137 오너 답 2).** 방침은 '매일 자동 백업은 지금 설정으로 최근 7개까지'라고 적는다(`terraform/variables.tf`의 `snapshot_retention_count`). 그 설정을 바꾸려면 방침을 먼저 개정한다. 수동 백업 — 손으로 뜬 `pg_dump`(`terraform/README.md` 「수동 pg_dump」), 실패한 재초기화가 남긴 덤프([RESET.md](RESET.md) '덤프 정리'), 재초기화 전 수동 스냅샷(RESET.md) — 은 저절로 지워지지 않는다. **목적이 끝나면 지운다**(오너 답 2 — 방침의 파기 조가 '운영자가 작업을 위해 따로 만든 백업(…)은 그 목적이 끝나면 지웁니다'로 적는다): 손으로 뜬 덤프는 그 작업(복구 리허설·이관 등)의 확인이 끝나면, 실패한 재초기화의 덤프는 복구나 재실행의 성공을 확인하면, 재초기화 전 스냅샷은 재초기화 뒤의 확인이 끝나면 지운다. `/data`에 두었던 덤프는 지운 뒤에도 매일 자동 백업에 최근 7개 동안 남는다 — 방침의 '데이터베이스에서 지운 정보도 … 자동 백업에는 남아 있습니다'와 같은 범위다.
- **세션(#339, ADR-0181).** 로그아웃·탈퇴·관리자 권한 회수는 세션을 그때 지우고, 쿠키가 다시 온 만료 세션은 better-auth가 그 요청에서 지운다. 쿠키가 다시 오지 않은 만료 세션(IP·브라우저)은 '만료 세션 보존기간'(`retention.expired_sessions`)이 '승인됨'이면 매일 처리가 만료 시각부터 그 기간이 지난 것을 지운다 — 방침은 30일로 적는다(339-1). '승인됨' 전에는 지우지 않으므로 방침 새 판을 배포한 뒤 위 '보존기간을 넣거나 바꿀 때'의 차례로 넣는다(사유 ADR-0181).

**첫 개장 전 재초기화(133-12).** 모두 지우고 다시 넣는다 — [RESET.md](RESET.md)의 절차 그대로다. 계정과 출시 설정의 값·변경 기록도 지워지므로, 다시 연 뒤 관리자 둘이 출시 설정을 기록 표대로 사유(그 ADR 번호)와 함께 다시 넣는다 — 키마다 한 명이 요청하고 다른 한 명이 승인한다(ADR-0171 결정 9, ADR-0175). 주문 접수의 첫 열기는 오너가 요청하고 다른 관리자가 승인한다(331-7). 시작 Coin은 같은 번호에도 다시 준다. 호스트 `.env`의 `SEED_SECOND_ADMIN_*`를 먼저 확인하고(없으면 시드 관리자가 한 명뿐이다), 셋째 관리자는 `/admin/admins`에서 다시 부여하고, 시드 관리자 A·B도 서약한다(위 서약). 가입 허용 목록(133-7 — #330, ADR-0174)도 지워지므로 재초기화 뒤에 아래 차례대로 넣는다. 이 모두를 한 차례로 묶은 것이 [RESET.md '#149 첫 개장 전'](RESET.md#149-첫-개장-전-adr-0179)이다.

**가입 허용 목록(133-7 — #330, ADR-0174).** 폐쇄 테스트 동안에는 `/admin/signup-allowlist`에 넣은 휴대전화 번호로만 본인확인을 마치고 가입한다 — 이메일 가입과 소셜 가입 모두 같은 확인 단계에서 거른다. 목록이 비어 있지 않으면 적용하고, 새 설정은 없다(오너 답 330-3 — 배포 등급 설정이 아니다, ADR-0055 결과 4). 목록 밖 번호는 인증번호가 맞은 뒤에 '이 번호로는 지금 가입할 수 없습니다. 지금은 미리 등록된 번호로만 가입할 수 있는 폐쇄 테스트 기간입니다.'로 거절한다(330-5). 번호는 키 있는 해시로만 두어 화면에는 항목 id와 넣은 시각만 보인다(330-8). 넣기·빼기는 관리자 한 명이 사유를 남기고(330-1), 마지막 번호는 빼기로 뺄 수 없다. 이미 가입한 회원은 번호를 빼도 그대로다(330-6). 운영자가 회원의 번호를 바꿀 때도 목록이 비어 있지 않으면 새 번호가 목록에 있어야 한다(330-7, 위 [회원의 휴대전화 번호 바꾸기](#회원의-휴대전화-번호-바꾸기-57-3항)의 `not_listed`).

재초기화 뒤의 차례(330-9). 재초기화 직후 목록은 비어 있어 누구나 가입할 수 있으므로, 테스터에게 주소를 알리기 전에 이 차례를 마친다.

1. 두 시드 관리자가 로그인해 온보딩(본인확인 포함)을 마친다 — 목록이 빈 동안이라 어느 번호로든 마친다.
2. `/admin/signup-allowlist`에 참여자의 번호와 셋째 이후 관리자의 번호를 한 줄에 하나씩 넣는다(사유: 폐쇄 테스트 참여자). 셋째 관리자는 그 번호로 가입·온보딩한 뒤 `/admin/admins`에서 부여한다(133-15의 3명).
3. 같은 화면의 '목록 밖 번호로 본인확인한 계정'이 회원 0인지 본다. 관리자 수는 1단계의 두 시드 관리자다(그 번호를 목록에 넣었으면 0).
4. 0이면 테스터에게 주소를 알린다. 0이 아니면(목록을 넣기 전에 누가 가입했다) 재초기화를 다시 돌리고 1단계부터 한다 — 본인확인을 마친 계정은 다시 보지 않고(330-6) 계정 제한은 참여자 고르기에 쓰지 않으므로 다른 길이 없다.

#149의 점검은 같은 화면에서 '적용 중'(목록의 번호 > 0)과 위 3단계의 회원 0을 본다.

**공개 출시 때 목록 비우기(330-2·330-4).** 재초기화 전의 데모 기간에 목록을 비우는 것(오너 답 2026-12-08 "Anyone who signs up", [시드 시장 일괄 개장](#시드-시장-일괄-개장-adr-0213)의 4)은 공개 출시(#338)가 아니고, 목록을 비우기 전과 비운 뒤에 다시 여쭈기로 한 것(이 단락의 것과 #110)을 데모 기간에는 묻지 않는다(ADR-0213 결정 2 — 오너가 PR에서 확인한다). 재초기화 뒤에는 위 '재초기화 뒤의 차례(330-9)'와 이 단락 그대로다. 공개 출시(#338)는 보류이고 출시 값의 첫 재검토(133-25) 때 여쭌다 — 차례는 위 '출시 값의 재검토(133-25)'(오너 답 338-1, ADR-0194 결정 2). 공개 출시(#338)를 정하거나 목록 비우기를 요청하기 전에는, 첫 재검토(133-25)에서 아직 다시 여쭈지 않았으면 보류한 #148의 자유 게시판·실시간 채팅과 #87의 사용자 Follow·좋아요 외 반응, #190의 통합 사용자 검색, #97의 이메일·푸시 알림을 오너에게 먼저 다시 여쭌다 — #148과 #87의 넷을 한 번에 묻고 #190과 #97은 그다음 번에 묻는다(오너 답 148-1·148-2·87-1·87-2·190-1·97-1, ADR-0187·ADR-0188·ADR-0189·ADR-0191 결정 2 — '목록 비우기를 요청하기 전'은 ADR-0187 I-2, '#190과 #97은 그다음 번에'는 ADR-0189 I-6·ADR-0191 I-6). 공개 출시(#338)를 정하거나 목록 비우기를 요청하기 전에는 메일의 국외 이전을 거부한 사람에게 권리 요구의 결과를 전하는 방법(지금은 전화로만 — 위 [고객센터 전화의 접수와 본인 확인](#고객센터-전화의-접수와-본인-확인-adr-0182)의 '결과를 전하는 방법')도 오너에게 다시 여쭌다. 133-25의 단계 질문이 아니고, 서면 통지를 바라는 요청으로 그 전에 다시 여쭈었으면 그때의 답을 따른다(오너 답 137-15, ADR-0204 결정 3 — '그때의 답'은 ADR-0204 I-3). 한 관리자가 같은 화면의 '목록 비우기(공개 출시)'에 사유와 확인 문구('목록 비우기')를 넣어 요청하고, 다른 관리자가 같은 화면에서 승인한다. 승인하는 순간 모든 번호가 지워지고 누구나 가입한다 — 미리 넣은 번호의 보존기간은 이 사건까지다(숫자 기간이 없다, 오너가 133-8의 '숫자'를 이 사건 기준으로 갈음했다. 처리방침이 그렇게 적는다 — #137, ADR-0176). 요청한 관리자는 결정하지 못하고 승인 전에 철회할 수 있으며, 결정을 기다리는 요청은 하나뿐이다. 승인할 다른 관리자가 없으면 요청이 거절된다(`no_decider`). 거절된 사람의 계정과 발송 기록은 지금 규칙대로 남는다(330-11 — 발송 제한이 그 행을 센다. 계정이 있는 동안은 기한 없이, 탈퇴한 뒤에도 탈퇴 시각부터 '본인확인 기록 보존기간'(`retention.phone_verification_records`)이 지날 때까지 남는 것은 알려진 약점이다). 목록 밖 사람의 발송도 서비스 하루 500·IP 50의 같은 한도를 쓴다(330-12).

**공개 출시와 스코어링(#110).** 보류한 #110(스코어링·평판·순위·실력 배지)은 공개 출시(#338)를 정하거나 목록 비우기를 요청하기 전에 묻지 않고, 첫 재검토(133-25)에도 묻지 않는다 — 공개 출시는 순위·점수 없이 하고, 목록을 비운 뒤 개장한 시장이 처음으로 정산·봇 자금 회수를 마치면 위 '첫 개장과 시장 늘리기'대로 다시 여쭌다(오너 답 110-1, ADR-0197 결정 2 — '목록 비우기를 요청하기 전'은 ADR-0187 I-2). 공개 출시를 하지 않기로 정하면 그 결정 다음 번에 #110을 다시 묻는 때를 오너에게 여쭌다(110-1 — '다음 번'은 ADR-0197 I-10). 목록 비우기가 아닌 방식(예: 재초기화 뒤 목록을 다시 채우지 않는 것)으로 가입을 열기로 정해도 같다(ADR-0197 I-10).
