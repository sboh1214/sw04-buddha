/**
 * User-facing copy (Korean). Keep every UI string here. Terms follow docs/TERMS.md (#14,
 * ADR-0052): trading is 거래·매수·매도, the price is 시장가격, deciding a result is 판정 and paying
 * Coin out is 정산, and 예측 only names the genre (예측시장).
 */

/**
 * How a market gets into the watchlist, the sentence both empty watchlists end on: MY's 관심 시장
 * tab and the home's 관심 시장 view (owner decision 2026-10-16, ADR-0065). Held once, so the two
 * cannot drift apart.
 */
const WATCHLIST_HOW_TO_ADD = '시장 카드의 별이나 시장 상세의 관심 등록을 누르면 여기에 모입니다.';

export const copy = {
  makerControlsBefore: '요청 당시 설정',
  makerControlsBudget: '예산 A (Coin)',
  makerControlsCurve: '곡선 b',
  makerControlsTitle: '마켓메이커 운영',
  makerControlsHelp:
    '관리자 한 명이 사유를 적고 봇 정지·재개, 시험 공급, 관측 통과 후 정상 확대와 설정 변경을 실행합니다. 예산 A를 늘리려면 다른 관리자의 승인이 필요합니다.',
  makerSwitchImmediate: '확인하면 다른 관리자의 승인 없이 이 시장의 봇에 즉시 적용됩니다.',
  makerSwitchReason: '실행 사유',
  makerControlOffline:
    '인터넷 연결이 끊겨 요청을 보내지 않았습니다. 다시 연결한 뒤 내용을 확인하고 실행해 주세요.',
  makerActionReasonHint: '관리자와 사유가 기록됩니다. 500자 이내로 적어 주세요.',
  makerSwitchChanged: '설정 또는 운영 상태가 바뀌었습니다. 이 창을 닫고 최신 상태를 확인해 주세요.',
  makerStopped: '이 시장의 봇을 정지했습니다.',
  makerResumed: '이 시장의 봇을 재개했습니다. 실제 게시 여부는 실행 상태에서 확인해 주세요.',
  makerStopAll: '전체 봇 끄기',
  makerStopAllConfirm: '전체 봇을 끄시겠습니까?',
  makerStopAllEffect:
    '모든 시장에서 새 봇 호가 게시를 즉시 중단하고 봇의 미체결 주문을 취소합니다. 원장 보류 중인 시장에는 주문이 남을 수 있습니다. 이미 개장한 시장의 거래와 회원 주문은 그대로 유지됩니다.',
  makerStopAllPolicy:
    '관리자 한 명이 실행하면 출시 설정의 ‘마켓메이커 중단 시작 비율’이 미정으로 바뀝니다. 시장별 정지·재개 상태는 유지됩니다. 비율을 다시 정하고 다른 관리자의 승인을 받을 때까지 예정된 시장은 개장할 수 없고 봇도 호가를 게시할 수 없습니다.',
  makerStopAllReason: '전체 봇 정지 사유',
  makerStopAllDone: '모든 시장에서 새 봇 호가 게시를 중단했습니다.',
  makerStopAllCounts:
    '주문을 정리한 시장 {stopped}개 · 취소·만료된 봇 주문 {cancelled}건 · 원장 보류로 주문이 남은 시장 {held}개',
  makerStopAllHeld:
    '원장 대사와 복구를 마친 뒤 전체 봇 끄기를 다시 실행해 남은 주문을 취소해 주세요.',
  makerStopAllFailed:
    '전체 봇 정지 결과를 확인하지 못했습니다. 출시 설정과 시장별 주문을 확인해 주세요.',
  makerTrialApprove: '시험 공급 승인',
  makerTrialReason: '시험 공급 승인 사유',
  makerTrialEffect:
    '기존 봇 주문의 미체결분을 취소합니다. 이후 위험을 늘리는 누적 체결 수량과 미체결 잔량을 합쳐 상한까지 공급합니다. 체결된 수량은 계속 한도에 포함됩니다. 손실과 재고는 그대로 유지됩니다.',
  makerTrialLimit: '시험 공급 상한',
  makerTrialFilled: '누적 체결',
  makerTrialLive: '미체결 잔량',
  makerTrialRemaining: '추가 가능',
  makerTrialChanged:
    '보호 사유 또는 설정이 바뀌었습니다. 현재 상태를 확인한 뒤 다시 승인해 주세요.',
  makerTrialSaved: '시험 공급을 승인했습니다.',
  makerTrialWaiting: '첫 시험 호가 대기 중',
  makerTrialObserving: '시험 공급 관측 중',
  makerTrialExpired: '시험 공급 관측 기한 만료',
  makerTrialExpiredHint: '위험을 늘리는 주문을 추가하거나 정상 확대를 승인할 수 없습니다.',
  makerTrialPassed: '시험 공급 관측 통과',
  makerTrialDisabled: '시험 공급의 관측 기준이 정해지지 않았습니다.',
  makerTrialCriteria:
    '첫 호가부터 {seconds}초 이내에 {qty}계약 이상 체결되고 방향 편향이 {bias} 이하여야 합니다.',
  makerTrialObserved: '전체 체결',
  makerTrialNet: 'YES 순매수',
  makerTrialObservationHelp:
    '위험을 줄인 체결도 포함합니다. 방향 편향은 YES 순매수 수량의 절댓값을 전체 체결 수량으로 나눈 비율입니다.',
  makerTrialStarted: '관측 시작',
  makerTrialDeadline: '관측 기한',
  makerTrialPassedHint: '관리자가 정상 확대를 승인할 때까지 시험 공급 상한이 유지됩니다.',
  makerTrialExpand: '정상 확대 승인',
  makerTrialExpandReason: '정상 확대 승인 사유',
  makerTrialExpandEffect:
    '시험 공급 상한을 해제하고 현재 설정에 따라 호가를 갱신합니다. 기존 손실과 재고, 위험 한도는 그대로 유지됩니다.',
  makerTrialExpandChanged:
    '시험 공급 상태 또는 설정이 바뀌었습니다. 이 창을 닫고 최신 관측 결과를 확인해 주세요.',
  makerTrialExpandSaved: '정상 확대를 승인했습니다.',
  makerControlsStop: '봇 정지',
  makerControlsResume: '봇 재개',
  makerControlsSettings: '설정 변경',
  makerControlsIncrease: '예산 증액',
  makerSettingsApply: '설정 즉시 적용',
  makerSettingsSaved: '새 설정을 적용했습니다. 실제 게시 여부는 실행 상태에서 확인해 주세요.',
  makerSettingsGlobal: '전체 시장의 보호 기준과 처리 시간은 출시 설정에서 변경합니다.',
  makerSettingsGlobalLink: '출시 설정 보기',
  makerSettingsVolume: '공급량과 손실 한도',
  makerSettingsSensitivity: '가격 민감도',
  makerSettingsSensitivityHint:
    '거래를 일시 중지한 시장에서 b만 따로 변경할 수 있습니다. 설정을 적용해도 거래는 자동으로 재개되지 않습니다.',
  makerSettingsIncreaseCap: '위험 증가 상한 (계약)',
  makerSettingsDecreaseCap: '위험 감소 상한 (계약)',
  makerSettingsCapsHint:
    '증가·감소 상한을 함께 정하면 호가 단계 제한이 사라지고 기본 물량은 위험 증가 쪽에만 적용됩니다. 시험 공급 상한은 별도입니다. 각 상한은 1~1,000,000계약이며 정한 뒤에는 지울 수 없습니다.',
  makerSettingsPair: '위험 증가·감소 상한을 모두 입력해 주세요.',
  makerSettingsNoClear: '기존 상한을 지울 수 없습니다. 현재 값이나 새 값을 입력해 주세요.',
  makerSettingsInvalidCap: '상한은 1~1,000,000 사이의 정수로 입력해 주세요.',
  makerSettingsUnchanged: '변경할 값을 입력해 주세요.',
  makerSettingsMixed:
    '가격 민감도 b와 공급량·손실 한도는 한 번에 변경할 수 없습니다. 한쪽을 원래 값으로 되돌려 주세요.',
  makerSettingsPauseRequired: '가격 민감도 b를 변경하려면 먼저 시장 거래를 일시 중지해 주세요.',
  makerSettingsTrialLocked:
    '시험 공급 승인 후 정상 확대 전까지는 보호로 돌아가더라도 시험 공급 상한을 변경할 수 없습니다.',
  makerSettingsReconciliation:
    '대사에 실패해 변경을 적용하지 않았습니다. 원장과 보유량을 확인해 주세요.',
  makerControlsRequest: '요청 등록',
  makerControlsApprove: '승인·실행',
  makerControlsReject: '반려',
  makerControlsRetract: '철회',
  makerControlsPending: '대기 중',
  makerControlsAll: '전체 요청',
  makerControlsHistory: '실행 이력',
  makerControlsEmpty: '해당 운영 요청이 없습니다.',
  makerControlsHistoryEmpty: '실행된 운영 요청이 없습니다.',
  makerControlsReason: '요청 사유',
  makerControlsDecisionReason: '결정 사유',
  makerControlsReadFailed: '운영 요청을 불러오지 못했습니다. 다시 조회한 뒤 진행해 주세요.',
  makerControlsUnavailable: '개장 배정과 현재 설정이 있어야 운영 요청을 등록할 수 있습니다.',
  makerControlsChanged:
    '설정 또는 운영 상태가 바뀌었습니다. 새 상태를 확인하고 요청을 다시 등록해 주세요.',
  makerControlsNotFound: '운영 요청을 찾을 수 없습니다.',
  makerControlsSaved: '운영 요청을 저장했습니다.',
  makerControlsFixed:
    '요청할 때의 설정과 운영 상태가 고정됩니다. 승인할 때 현재 상태와 다시 대조합니다.',
  makerControlsEffectStop:
    '봇의 미체결 주문을 취소하고 자동 게시를 정지합니다. 회원 주문·보유·지급은 바꾸지 않습니다.',
  makerControlsEffectResume:
    '자동 게시를 다시 요청합니다. 실제 게시 여부와 실패 관측은 실행 상태에서 확인하세요.',
  makerControlsEffectSettings:
    '이 시장의 봇 미체결 주문을 모두 취소하고 자금과 계약 보유량을 대사한 뒤 새 설정을 적용합니다. 기존 주문은 대기 순서를 잃고 봇이 다시 게시할 때까지 호가가 비어 있을 수 있습니다. 대사에 실패하면 주문과 설정은 그대로입니다.',
  makerControlsEffectIncrease:
    '다른 관리자가 승인하면 이 시장의 봇 미체결 주문을 모두 취소하고 대사를 거쳐 입력한 Coin을 금고에서 시장 봇 자금으로 옮깁니다. 기존 주문은 대기 순서를 잃고 봇이 다시 게시할 때까지 호가가 비어 있을 수 있습니다. 금고가 부족하면 요청은 대기합니다.',
  makerControlsUnsupported:
    '이 버전에서는 이 설정 변경 요청을 승인할 수 없습니다. 요청자는 철회할 수 있고 다른 관리자는 반려할 수 있습니다.',
  makerControlsMaxLoss: '최대 손실 한도 L (Coin)',
  makerControlsLevels: '호가 단계 수',
  makerControlsQuantity: '기본 물량 (계약)',
  makerControlsSafety: '안전 틱',
  makerControlsAdditional: '추가 예산 (Coin)',
  makerControlsFrom: '근거 기간 시작 (KST)',
  makerControlsTo: '근거 기간 종료 (KST, 미포함)',
  makerControlsIndependent: '독립적인 사람 참여 근거',
  makerControlsBidirectional: '양방향 거래 근거',
  makerControlsDemand: '실제 수요 근거',
  makerControlsEvidence: '요청 당시 서버 집계',
  makerControlsEvidenceHelp:
    '고정한 기간의 집계입니다. 숫자만으로 승인 여부를 자동 결정하지 않습니다.',
  makerControlsHumanAccounts: '참여 계정 수',
  makerControlsHumanFills: '사람 참여 체결 수',
  makerControlsBuy: '사람 매수 수량 / Coin',
  makerControlsSell: '사람 매도 수량 / Coin',
  makerControlsVersion: '설정 버전',
  makerControlsGeneration: '운영 세대',
  makerControlsRequester: '요청한 관리자',
  makerControlsCompleted: '실행 완료',
  makerControlsTreasuryWait:
    '금고 잔액이 부족합니다. 요청은 대기하며 실제 금고 충당 뒤 같은 요청을 승인할 수 있습니다.',
  makerControlsAllocationLimit: '배정 총액 한도를 초과해 예산을 늘릴 수 없습니다.',
  makerControlsHeld: '원장이 보류 중입니다. 대사·복구를 마친 뒤 다시 진행해 주세요.',
  makerControlsInvalid:
    '요청 상태나 자산·설정이 현재 실행 조건에 맞지 않습니다. 최신 내용을 확인해 주세요.',
  makerControlsRequesterGone:
    '요청한 계정이 현재 관리자가 아닙니다. 이 요청은 반려한 뒤 새로 등록해 주세요.',
  makerControlsApproved: '승인됨',
  makerControlsRejected: '반려됨',
  makerControlsRetracted: '철회됨',
  classificationsTitle: '체결 분류',
  classificationsPolicy:
    '확인된 인위적 거래량·참여 근거가 있는 개별 체결만 분류합니다. 반복 거래·이익·마켓메이커 상대라는 사실만으로 판단하지 않습니다.',
  classificationsEffect:
    '승인한 체결은 거래량 순·추천·참가자 수에서만 제외하며 해제하면 복원합니다. 원체결·가격·잔고·지급·이의 자격은 바뀌지 않습니다.',
  classificationsPrivacy:
    '전화번호·IP·개인 설명 사본 등 개인정보를 적지 마세요. 이 내부 분류는 회원에게 별도로 표시하거나 알리지 않습니다.',
  classificationsFillId: '체결 ID',
  classificationsFind: '체결 조회',
  classificationsMark: '비정상 표시 요청',
  classificationsClear: '표시 해제 요청',
  classificationsMarkAction: '비정상 표시',
  classificationsClearAction: '표시 해제',
  classificationsExcluded: '통계 제외 중',
  classificationsNormal: '통계에 포함',
  classificationsReason: '확인한 운영 근거',
  classificationsDecisionReason: '독립 검토 사유',
  classificationsRequest: '요청 기록',
  classificationsApprove: '승인',
  classificationsReject: '반려',
  classificationsRetract: '철회',
  classificationsPending: '승인 대기',
  classificationsApproved: '승인됨',
  classificationsRejected: '반려됨',
  classificationsRetracted: '철회됨',
  classificationsAll: '전체 요청',
  classificationsHistory: '승인된 변경 이력',
  classificationsEmpty: '기록이 없습니다.',
  classificationsFixed:
    '체결 ID와 요청 시점의 분류를 고정합니다. 다른 현직 관리자의 승인 후 적용됩니다.',
  classificationsStale: '현재 분류가 바뀌었습니다. 이 요청은 반려·철회한 뒤 새로 요청하세요.',
  classificationsReadFailed: '현재 상태를 확인하지 못했습니다. 다시 조회한 뒤 진행하세요.',
  classificationsNotFound: '요청한 체결 또는 기록을 찾을 수 없습니다.',
  classificationsSaved: '처리 결과를 기록했습니다.',
  classificationsFailure: '현재 권한 또는 요청 상태로 처리할 수 없습니다. 다시 조회해 주세요.',
  classificationsRequester: '요청자',
  classificationsApprover: '승인자',

  appName: 'buddha',
  appDescription: '가상 Coin으로 YES/NO 계약을 호가창에서 거래하는 예측시장',
  tradeCta: '거래하기',
  // 계약의 이름(N02 §1·§4, 오너 결정 #14): 의견이나 투표의 선택이 아니라 거래할 계약이다.
  yes: 'YES',
  no: 'NO',
  lightMode: '라이트 모드',
  darkMode: '다크 모드',
  comingSoon: '준비 중입니다.',
  // 지갑의 고정 안내(N01 §2). 유료 충전을 닫아(ADR-0049) 충전은 말하지 않는다. 약관·환불정책
  // 본문은 같은 문장을 공통 사실 문장(legal/service-facts.ts의 S28 `noCashOut`)으로 인용하고,
  // 판매가 없다는 문장은 legal/cash-notice.ts의 LEGAL_NO_SALES_NOTICE다(#137, ADR-0176).
  walletNotice: 'Coin의 현금 환전·출금은 제공하지 않습니다.',

  // --- navigation / auth buttons (M1) ---
  navAdmin: '관리자',
  // 헤더 잔고 칩(ADR-0135 H6): 지갑과 같은 '가용 코인'. 바꾼 것은 #66(ADR-0140)이다.
  balance: '가용 코인',
  login: '로그인',
  signup: '가입하기',
  logout: '로그아웃',
  // Deliberately does not claim the session survived: when the response is lost the sign-out
  // may well have happened server-side. Retrying is safe either way.
  logoutFailed: '로그아웃하지 못했습니다. 다시 시도해 주세요.',
  loading: '불러오는 중',

  // --- forms ---
  email: '이메일',
  emailPlaceholder: 'you@example.com',
  password: '비밀번호',
  passwordConfirm: '비밀번호 확인',
  passwordHint: '8자 이상',
  showPassword: '비밀번호 보기',
  hidePassword: '비밀번호 숨기기',
  currentPassword: '현재 비밀번호',
  newPassword: '새 비밀번호',
  newPasswordConfirm: '새 비밀번호 확인',
  submit: '확인',
  save: '저장',
  cancel: '취소',
  // 시트·대화상자를 닫는 단추의 이름(Chakra의 CloseButton은 영어 'Close'를 단다).
  close: '닫기',

  // --- validation ---
  errEmailInvalid: '올바른 이메일 주소를 입력해 주세요.',
  errPasswordTooShort: '비밀번호는 8자 이상이어야 합니다.',
  errPasswordTooLong: '비밀번호는 128자 이하여야 합니다.',
  errPasswordMismatch: '비밀번호가 일치하지 않습니다.',
  errNicknameFormat: '닉네임은 2~20자의 한글·영문·숫자·밑줄(_)만 쓸 수 있습니다.',
  // 닉네임 규칙(#58, ADR-0069 결정 1 #57-6). 대소문자를 구분하지 않고 겹치는 닉네임과, 다른 계정이 바꾸거나
  // 탈퇴로 비운 지 30일이 안 된 닉네임은 같은 답이다 — 어느 쪽인지 말하면 누가 최근에 닉네임을 바꿨는지
  // 알려 주게 된다(#37-3). 운영자가 강제로 바꾼 옛 닉네임은 그 회원 자신에게서도 30일 보류되므로(#50, 오너 결정
  // 2026-10-21 답 4(나), ADR-0081 7-27) 그 회원도 이 답을 받는다 — 그래서 누가 쓰던 것인지 말하지 않는다.
  // 문장은 오너가 승인했다(오너 결정 2026-10-22 답 3).
  // 30은 NICKNAME_HOLD_DAYS, 간격의 30은 NICKNAME_CHANGE_INTERVAL_DAYS, 예약어 목록은
  // NICKNAME_RESERVED_WORDS와 같아야 한다(lib/nickname.test.ts가 확인한다).
  errNicknameTaken: '이미 사용 중이거나 최근 30일 안에 쓰인 닉네임이라 지금은 쓸 수 없습니다.',
  // 온보딩의 닉네임 단계와 MY 설정이 같이 보인다. MY 설정에는 그대로 쓸 자동 닉네임이 남아 있지 않을 수 있어
  // 규칙만 말한다(자동 닉네임을 그대로 써도 된다는 것은 닉네임 단계의 안내 nicknameStepIntro가 말한다).
  errNicknameAutoPrefix:
    "'user_'로 시작하는 닉네임은 직접 정할 수 없습니다. 다른 닉네임을 입력해 주세요.",
  errNicknameReservedWord:
    '운영자로 오해할 수 있는 낱말(운영자·관리자·운영팀·공식·admin·buddha)이 들어간 닉네임은 쓸 수 없습니다.',
  // 바꾼 지 30일이 안 됐다. 뒤에 다음에 바꿀 수 있는 시각과 nicknameChangeAgainFrom이 붙는다.
  errNicknameChangeInterval: '닉네임은 30일에 한 번 바꿀 수 있습니다.',
  nicknameChangeAgainFrom: '부터 다시 바꿀 수 있습니다.',
  // 온보딩의 닉네임 단계를 다른 탭에서 이미 마쳤다. 화면은 서버를 다시 읽어 다음 단계로 간다.
  errNicknameAlreadySet: '닉네임은 이미 정했습니다.',
  errRequired: '필수 항목입니다.',

  // --- login ---
  loginTitle: '로그인',
  loginSubtitle: '거래를 시작하려면 로그인하세요.',
  loginWithEmail: '이메일로 로그인',
  loginFailed: '이메일 또는 비밀번호가 올바르지 않습니다.',
  emailNotVerified:
    '이메일 인증이 필요합니다. 인증 메일을 다시 보냈으니 받은 편지함을 확인해 주세요.',
  emailNotVerifiedResendFailed:
    '이메일 인증이 필요합니다. 인증 메일을 보내지 못했으니 잠시 후 다시 시도해 주세요.',
  verifyLinkInvalid: '인증 링크가 만료되었거나 올바르지 않습니다. 다시 요청해 주세요.',
  orContinueWith: '또는 다른 방법으로',
  continueWithGoogle: 'Google로 계속하기',
  continueWithKakao: '카카오로 계속하기',
  continueWithNaver: '네이버로 계속하기',
  socialUnavailable: '이 로그인 방법은 현재 사용할 수 없습니다.',
  noAccountYet: '아직 계정이 없나요?',
  forgotPassword: '비밀번호를 잊으셨나요?',

  // --- signup ---
  signupTitle: '가입하기',
  signupSubtitle: '이메일로 가입하거나 소셜 계정으로 시작하세요.',
  signupWithEmail: '이메일로 가입',
  signupEmailHint: '인증 메일을 보낼 주소입니다. 비밀번호는 인증 후에 설정합니다.',
  signupFailed: '가입에 실패했습니다. 잠시 후 다시 시도해 주세요.',
  emailAlreadyUsed: '이미 가입된 이메일입니다.',
  alreadyHaveAccount: '이미 계정이 있나요?',
  signupCheckMailTitle: '받은 편지함을 확인해 주세요',
  signupCheckMailBefore: '다음 주소로 인증 메일을 보냈습니다.',
  signupCheckMailAfter:
    '메일의 링크를 누르면 로그인되고 비밀번호를 설정하는 화면으로 이동합니다. 링크는 1시간 동안 유효합니다.',
  signupCheckMailHint:
    '메일이 오지 않으면 스팸함을 확인해 주세요. 이미 인증을 마친 주소로는 다시 보내지 않으니, 로그인하거나 비밀번호 재설정으로 진행해 주세요.',
  loginResendHint:
    '인증 메일의 링크를 아직 누르지 않았다면, 같은 주소로 다시 가입해 메일을 받으세요.',
  // 인증은 마쳤지만 비밀번호를 정하기 전에 세션이 끊긴 사용자의 유일한 복구 경로다(ADR-0024).
  // 재가입도 재발송도 이미 인증된 주소에는 메일을 보내지 않으므로(열거 방지) 안내가 필요하다.
  loginSetPasswordHint:
    '인증 링크는 눌렀지만 비밀번호를 정하지 못했다면, 아래 「비밀번호를 잊으셨나요?」에서 비밀번호를 설정해 주세요.',
  verificationResent: '인증 메일을 다시 보냈습니다.',
  // 약관 동의는 가입 화면이 아니라 온보딩의 첫 단계에서 항목마다 받는다(#58, ADR-0069 결정 1 #57-5). 가입만으로
  // 동의한 것으로 보지 않는다.
  signupNotice: '약관 동의는 가입한 뒤 첫 단계에서 항목마다 받습니다.',

  // --- reset password ---
  resetTitle: '비밀번호 재설정',
  resetSubtitle: '가입한 이메일로 재설정 링크를 보내 드립니다.',
  resetRequest: '재설정 링크 보내기',
  resetRequested: '이메일이 등록되어 있다면 재설정 링크를 보냈습니다.',
  resetNewTitle: '새 비밀번호 설정',
  resetSubmit: '비밀번호 변경',
  resetDone: '비밀번호가 변경되었습니다. 다시 로그인해 주세요.',
  resetTokenInvalid: '링크가 만료되었거나 올바르지 않습니다. 다시 요청해 주세요.',
  backToLogin: '로그인으로 돌아가기',

  // --- settings ---
  settingsTitle: '설정',
  settingsProfile: '프로필',
  nickname: '닉네임',
  nicknameHint: '2~20자 한글·영문·숫자·밑줄(_)',
  // 직접 입력한 닉네임의 규칙(#57-6). 온보딩의 닉네임 단계와 MY 설정의 닉네임 카드가 같이 보인다.
  nicknameRulesHint:
    "'user_'로 시작하거나 운영자로 오해할 수 있는 낱말이 들어간 닉네임은 쓸 수 없습니다.",
  // 가입 뒤의 변경 간격(#57-6). 온보딩에서 정한 것은 변경으로 세지 않는다.
  nicknameChangeRule: '닉네임은 30일에 한 번 바꿀 수 있습니다.',
  nicknameSaved: '닉네임을 변경했습니다.',
  settingsLinkedAccounts: '연결된 로그인 수단',
  settingsLinkedHint: '로그인 수단이 하나뿐이면 해제할 수 없습니다.',
  providerCredential: '이메일·비밀번호',
  providerGoogle: 'Google',
  providerKakao: '카카오',
  providerNaver: '네이버',
  link: '연결',
  unlink: '해제',
  linked: '연결됨',
  notLinked: '연결 안 됨',
  unlinkDone: '연결을 해제했습니다.',
  unlinkRefused: '마지막 남은 로그인 수단은 해제할 수 없습니다.',
  linkFailed: '로그인 수단을 연결하지 못했습니다. 다시 시도해 주세요.',
  linkAlreadyUsed: '이미 다른 계정에 연결된 로그인 수단입니다.',
  setPasswordTitle: '비밀번호 설정',
  setPasswordSubtitle: '이메일 인증이 끝났습니다. 로그인에 사용할 비밀번호를 정해 주세요.',
  setPasswordSubmit: '비밀번호 저장',
  passwordSet: '비밀번호를 설정했습니다.',
  // Shown to a visitor who already has a session: the link they just clicked is stale, but
  // their address is verified either way, so this must NOT tell them to request another one
  // (re-registering a verified address mails nothing).
  setPasswordLinkStale:
    '이 링크는 이미 사용되었거나 만료되었습니다. 이메일 인증은 끝났으니 그대로 진행하셔도 됩니다.',
  passwordAlreadySet: '비밀번호가 이미 설정되어 있습니다.',
  goHome: '홈으로 가기',
  // 가입하기 전에 보던 화면으로 가는 링크(#58, #57-9). 홈이면 goHome이다.
  continueOn: '계속하기',
  settingsPassword: '비밀번호 변경',
  passwordChanged: '비밀번호를 변경했습니다.',
  passwordWrong: '현재 비밀번호가 올바르지 않습니다.',
  passwordNotSet: '아직 비밀번호가 없습니다. 설정하면 이메일로도 로그인할 수 있습니다.',
  // 라이트/다크 전환 칸.
  settingsTheme: '화면 모드',
  settingsThemeHint: '라이트/다크 모드를 전환합니다.',
  // 알림 수신 설정(#56, ADR-0162; 52-21·52-22·56-1~56-5): 분류(거래·시장·커뮤니티)마다 켜고 끈다. 처음엔 모두
  // 켜짐이고 잠그는 알림은 없다. 끈 동안의 알림은 만들지 않고 다시 켜도 보이지 않으며, 이미 받은 알림은 그대로다.
  // 정산 기록은 MY 거래·정산 이력이 그 기록이다(52-23). 카드는 화면 모드 다음, 조치·신고 내역 앞이고 MY › 알림
  // 머리에 이리로 오는 '수신 설정' 링크가 있다(56-4). 문구는 오너가 승인한 그대로다(56-5). 분류마다 이름과 그
  // 분류가 담는 것 한 줄이고, 누를 때마다 바로 저장한다. {label}은 분류의 이름('거래 알림')이다. #146(ADR-0183)이
  // 넷째 분류 가격 변동을 더했다 — 그 이름과 설명은 56-5의 승인 문구가 아니라 PR의 문구다(ADR-0183 I-16). 유형이
  // 생긴 분류라 두 출시 설정이 승인되기 전에도 보이고, 설명이 '켠 시장'을 말한다(I-24).
  settingsNotifications: '알림 수신',
  settingsNotificationsHint:
    '분류마다 새 알림을 받을지 정합니다. 끈 동안 생긴 일은 다시 켜도 알림으로 오지 않고, 이미 받은 알림은 그대로 남습니다.',
  notificationSettingTrade: '거래 알림',
  notificationSettingTradeHint: '대기 주문의 체결과 만료, 내가 하지 않은 대기 주문의 일괄 취소',
  notificationSettingMarket: '시장 알림',
  notificationSettingMarketHint:
    '관심·보유 시장의 마감·일시 중단·재개·취소·규칙 보충, 판정 지연·잠정 결과·판정 정정·최종 정산, 내 판정 이의의 처리 결과',
  notificationSettingCommunity: '커뮤니티 알림',
  notificationSettingCommunityHint:
    '내 글의 댓글과 내 댓글의 답글, 나에게 내린 운영 조치와 그 취소·감경·조기 해제, 내 시장 제안의 채택·반려',
  notificationSettingPrice: '가격 변동 알림',
  notificationSettingPriceHint:
    '관심 시장 가운데 시장 상세나 MY 관심 시장에서 켠 시장의 시장가격 변동',
  // 56-3: 오너의 문장에 마침표만 더했다. 링크는 거래·정산 이력의 정산 목록으로 간다(52-23, 56-5).
  notificationSettingsHistoryNote: '알림을 꺼도 정산 기록은 MY 거래·정산 이력에서 볼 수 있습니다.',
  notificationSettingsHistoryLink: '정산 기록 보기',
  notificationSettingOn: '{label}을 켰습니다.',
  notificationSettingOff: '{label}을 껐습니다.',
  errNotificationSetting: '알림 수신 설정을 저장하지 못했습니다. 다시 시도해 주세요.',
  // MY › 알림 머리의 '모두 읽음' 옆, MY › 설정의 '알림 수신' 카드로 가는 링크(56-4).
  notificationsSettingsLink: '수신 설정',
  // 시간대 (ADR-0061 #60-8, ADR-0063). 고르지 않으면 브라우저 시간대를 따르고, 그 선택지 뒤에
  // 지금 브라우저의 시간대를 괄호로 붙인다. 시간대는 선택지마다 IANA 이름과 브라우저가 주는
  // 한국어 이름이다('America/New_York — 미 동부 시간', 오너 결정 2026-10-16, lib/time-zone.ts).
  settingsTimeZone: '시간대',
  // 관리자 화면은 고른 시간대와 상관없이 한국 시간이고 표시가 없다(ADR-0061 #60-8), 그래서 힌트가
  // 회원 화면으로 범위를 좁힌다. 표시는 UTC와의 차이다(`(GMT-4)`, ADR-0063).
  settingsTimeZoneHint:
    '회원 화면의 시각을 이 시간대로 보여 줍니다. Asia/Seoul이 아니면 시각 옆에 UTC와의 차이를 적습니다. 관리자 화면은 한국 시간입니다.',
  timeZoneFollowBrowser: '브라우저 시간대 따르기',
  timeZoneSaved: '시간대를 저장했습니다.',
  errTimeZoneInvalid: '이 시간대는 저장할 수 없습니다. 다른 시간대를 골라 주세요.',
  // 마케팅 정보 수신(#58, 오너 결정 2026-10-19 (2차) 4, ADR-0072): 이메일로만 받고 MY 설정에서 언제든 켜고
  // 끈다. 바꿀 때마다 동의 기록이 하나씩 남는다(동의 단계와 같은 시각·IP·브라우저). 켜는 줄은 동의 단계의
  // consentMarketing이고, 동의문(legal/consent-texts.ts)은 '내용 보기'로 펼친다. 지금은 보내는 기능이 없다.
  settingsMarketing: '마케팅 정보 수신',
  settingsMarketingHint:
    '새 기능과 서비스 소식을 이메일로 받을지 정합니다. 언제든 켜고 끌 수 있습니다.',
  // 바꾼 뒤의 알림과, 마지막으로 바꾼 시각(회원의 시간대) 앞에 붙는 말.
  marketingConsentOn: '마케팅 정보 수신에 동의했습니다.',
  marketingConsentOff: '마케팅 정보 수신 동의를 철회했습니다.',
  marketingConsentChangedAt: '마지막으로 바꾼 때:',
  settingsAccount: '계정',
  settingsAccountHint: '이메일은 새 이메일로 받은 링크를 눌러야 변경됩니다.',
  settingsEmailUnverified: '이메일 인증이 완료되지 않았습니다.',
  resendVerification: '인증 메일 다시 보내기',
  emailVerifiedBadge: '인증됨',
  emailUnverifiedBadge: '미인증',
  noEmail: '이메일 없음',
  noEmailNotice:
    '카카오·네이버에서 이메일을 받지 못했습니다. 아래에서 이메일을 등록하고 인증해 주세요.',
  newEmail: '새 이메일',
  changeEmail: '이메일 변경',
  changeEmailHintVerified:
    '현재 이메일로 확인 메일이 가고, 확인하면 새 이메일로 인증 메일이 갑니다.',
  // 현재 이메일이 미인증이면 새 이메일의 링크가 주소만 바꾸고, 인증은 그다음 '인증 메일 다시 보내기'로 한다
  // (better-auth 1.7.16, ADR-0151).
  changeEmailHintUnverified:
    "새 이메일로 메일이 갑니다. 링크를 누르면 이메일이 바뀌고, 그다음 여기서 '인증 메일 다시 보내기'로 받은 메일의 링크를 눌러 인증합니다.",
  changeEmailSentCurrent: '현재 이메일로 확인 메일을 보냈습니다.',
  changeEmailSentNew: '새 이메일로 메일을 보냈습니다. 링크를 누르면 이메일이 바뀝니다.',
  errEmailSame: '현재 이메일과 같습니다.',

  // --- 탈퇴 (#140, ADR-0086) ---
  // ADR-0069 결정 1 #57-15~#57-18, 결정 3 #37-15~#37-17, 결정 4 #140 행. 본인만 하고 확인하는 즉시 처리하며
  // 되돌리지 않는다(대리 탈퇴·복구 없음, #57-17). 마지막 확인은 한 화면이다: 남은 Coin의 소멸과 되돌릴 수
  // 없음을 보이고 '탈퇴'를 직접 입력해 한 번 확인한다(결정 4 #140 «마지막 확인»). MY 설정 맨 끝의 카드에서
  // 연다 — 온보딩을 마치지 않은 계정(재동의만 남은 계정 포함)도 연다(온보딩 게이트의 예외, 오너 결정 2026-10-23
  // (2차) 3). 지우는 것과 남는 것의 두 줄과 그 사이의 본인확인 기록의 줄은 오너가 정했다(오너 결정 2026-10-23
  // (3차) 7) — 지우는 것은 #57-18의 '곧바로 지운다', 남는 것은 #37-16·#37-17의 '본문을 남기고 작성자만
  // 익명화, 좋아요는 수에 남는다'이다. 지우는 것의 줄에는 시간대((3차) 6)와 관심 시장·검색
  // 기록(#57-18)·알림(53-7)을 더했고, 줄 목록의 맨 끝(제안·시작 Coin의 줄 뒤)에 탈퇴한 뒤에도 남는 기록과
  // 그 보관 기간은 개인정보처리방침에서 확인한다는 줄을 더했다(오너 답 2026-12-02 '보강 + 안내 줄',
  // ADR-0203 — 약관 제15조의 끝 문장과 같은 뜻, 링크 없는 글). 기다리던 주문이 취소된다는 줄은
  // 없다(ADR-0113 12-10, 그 답 밖). 실명·휴대전화 번호는 '곧바로 지워지는' 줄에 없고 바로 아래 줄이 말한다:
  // 본인확인 발송 기록이 번호·실명을 보존기간 동안 남긴다(ADR-0070 2차 답 1 — #57-18 즉시 삭제의 예외). 시작
  // Coin을 받은 계정에만 같은 번호로 다시 가입해도 다시 받지 못한다는 줄이 있다(#57-1, 오너 결정 2026-10-23
  // (3차) 9 — 기다리던 지급은 탈퇴 때 취소되어 그 번호가 다시 받을 수 있으므로 보이지 않고, 번호로 이어 세는
  // 다른 한도는 말하지 않는다). 제목·힌트·단추·401 문장은 이대로다(같은 답 7). 접수·검토 중인 시장 제안이
  // 있는 계정에만 남는 것의 줄 바로 아래에 그 제안의 줄이 있다(#77, ADR-0089의 오너 결정 2026-10-24 —
  // 시작 Coin의 줄처럼. ADR-0069 결정 4 #140 «처리 중인 … 제안: 그대로 검토하고 결과를 기록한다. 탈퇴한
  // 본인은 볼 수 없다»).
  closureTitle: '탈퇴',
  closureHint: '계정을 닫습니다. 탈퇴는 되돌릴 수 없습니다.',
  closureOpen: '탈퇴하기',
  closureCoinLabel: '남은 Coin',
  closureForfeit: '탈퇴하면 남은 Coin은 모두 사라지고 돌려받을 수 없습니다.',
  closureIrreversible:
    '탈퇴는 확인하는 즉시 처리되며 되돌릴 수 없습니다. 탈퇴한 계정으로는 다시 로그인할 수 없습니다.',
  closureDeleted:
    '닉네임·프로필 이미지·소개·관심 카테고리·시간대, 관심 시장·검색 기록·알림과 이메일·로그인 수단은 곧바로 지워집니다.',
  closurePhoneRecords: '휴대전화 본인확인 기록(번호·실명)은 보존기간 동안 보관된 뒤 지워집니다.',
  closureKept: "작성한 글·댓글과 누른 좋아요는 남고, 작성자는 '탈퇴한 사용자'로 보입니다.",
  closureProposals: '낸 시장 제안은 운영자가 그대로 처리하며, 탈퇴한 뒤에는 볼 수 없습니다.',
  closureStartGrant: '같은 휴대전화 번호로 다시 가입해도 시작 Coin은 다시 받을 수 없습니다.',
  closurePrivacyPointer:
    '탈퇴한 뒤에도 남는 기록과 그 보관 기간은 개인정보처리방침에서 확인할 수 있습니다.',
  closureConfirmLabel: "확인을 위해 '탈퇴'를 입력해 주세요.",
  closureSubmit: '탈퇴하기',
  closureBack: 'MY 설정으로 돌아가기',
  closureDone: '탈퇴했습니다.',
  closureCheckFailed: '남은 Coin과 지금 탈퇴할 수 있는지를 불러오지 못했습니다.',
  // 지금 막는 것(GET /me/closure)과 탈퇴의 거절(CLOSURE_NOT_ALLOWED)의 까닭. 관리자 권한은 회수받은 뒤에
  // (#57-17), 미정산 계약은 모두 정산될 때까지(#57-16), 진행 중인 결제·환불은 끝날 때까지(ADR-0069 결정 7 —
  // 유료 충전이 닫힌 동안은 생기지 않는다), 거래가 멈춘 시장에서 복구를 기다리는 대기 주문은 그 시장이 복구될
  // 때까지(#178, 오너 답 2026-11-06 — 원장 장애로 멈춘 시장의 주문은 복구 승인까지 잠금을 둔 채 남고, 닫힌
  // 계정은 잠긴 Coin을 둘 수 없다. 회원에게는 원장 장애를 말하지 않는다, ADR-0113). 다른 대기 주문은 탈퇴가
  // 먼저 취소하므로(탈퇴) 거절하지 않는다. 작성 제한·계정 제한은 위의
  // errRestrictedClosure·errRestrictedAccountClosure다.
  closureBlocked: '지금은 탈퇴할 수 없습니다.',
  closureRefusalAdmin: '관리자 권한이 있는 계정은 권한을 회수받은 뒤에 탈퇴할 수 있습니다.',
  closureRefusalUnsettled:
    '정산되지 않은 계약이 있는 동안에는 탈퇴할 수 없습니다. 모두 정산된 뒤에 탈퇴할 수 있습니다.',
  closureRefusalPayment: '진행 중인 결제나 환불이 끝난 뒤에 탈퇴할 수 있습니다.',
  closureRefusalOrdersAwaitingRecovery:
    '거래가 멈춘 시장에 복구를 기다리는 대기 주문이 있어 지금은 탈퇴할 수 없습니다. 그 시장이 복구되어 주문이 정리된 뒤에 탈퇴할 수 있습니다.',
  errClosureConfirmation: "'탈퇴'를 정확히 입력해 주세요.",
  // 탈퇴는 그 계정의 세션을 모두 끝내므로, 답을 받지 못한 탈퇴를 다시 보내면 이 거절(401)을 만난다. 앞은 앱의
  // 다른 로그아웃 문장(portfolioSignedOut·onboardingSignedOut)과 같은 말이다.
  errClosureSignedOut:
    '로그인이 풀렸습니다. 이미 탈퇴한 계정이면 그 계정으로는 다시 로그인할 수 없습니다.',

  // --- wallet (M2) ---
  walletTitle: '지갑',
  // 잔고 두 이름(ADR-0135 H6, N02 §8): 헤더 칩·MY 요약·지갑·주문 패널이 같은 낱말을 쓴다(#66, ADR-0140).
  walletBalance: '가용 코인',
  walletLocked: '주문 잠금 코인',
  // ADR-0069 decision 4 #70, the owner's words: the start Coin waits for its amount (the release
  // setting 시작 지급액 is undecided) and is paid once an admin enters it (ADR-0071).
  walletStartGrantPending: '시작 Coin은 준비되는 대로 지급됩니다.',
  // --- 재지급 (#74, ADR-0155; N01 §2, 오너 답 2026-11-21) ---
  // 지갑의 재지급 카드(lib/regrant.ts): 늘 보인다(답 10). 여섯 출시 설정 가운데 하나라도 미정이면 '준비 중'(답
  // 12), 조건을 모두 채우면 '재지급 신청'이 켜지고 그 요청에서 바로 받는다(답 3). 아니면 버튼이 꺼지고 이유마다
  // 한 줄 — 남은 대기 시간·횟수·누적 한도의 수와 함께(답 9). 대기 중 신청 상태는 없다(답 2). 주문 화면의 잔액
  // 부족 안내와 잇지 않는다(답 11). '가용 코인'은 지갑의 잔고 이름(walletBalance)이다. 문장은 조각으로 나뉘어
  // 있고 수·시각은 lib/regrant.ts가 사이에 넣는다(Coin 뒤의 조사는 '이/을'로 같다).
  regrantTitle: '재지급',
  regrantIntro:
    '가용 코인이 신청 기준 이하로 줄면 정해진 한도 안에서 Coin을 다시 받을 수 있습니다.',
  regrantNotReady: '재지급은 준비 중입니다.',
  regrantStatusFailed: '재지급 정보를 불러오지 못했습니다.',
  regrantAmount: '1회 지급액',
  regrantThreshold: '신청 기준',
  // '가용 코인 990,000 Coin 이하'
  regrantAtOrBelow: '이하',
  regrantPeriod: '남은 횟수',
  // '최근 30일 3회 중 2회'
  regrantPeriodRecent: '최근',
  regrantDayUnit: '일',
  regrantTimesOf: '회 중',
  regrantTimesUnit: '회',
  regrantRemainingCap: '남은 누적 한도',
  // '450,000 Coin (누적 상한 500,000 Coin)'
  regrantTotalCap: '누적 상한',
  regrantConditions: '대기 주문이나 정산되지 않은 시장의 보유 계약이 있으면 받을 수 없습니다.',
  // '마지막 재지급(처음이면 시작 Coin을 받은 때) 뒤 24시간이 지나야 받을 수 있습니다.'
  regrantWaitLead: '마지막 재지급(처음이면 시작 Coin을 받은 때) 뒤',
  regrantWaitTail: '시간이 지나야 받을 수 있습니다.',
  regrantApply: '재지급 신청',
  // 받은 뒤의 한 줄(role="status"): '재지급 50,000 Coin을 받았습니다.'
  regrantGrantedLead: '재지급',
  regrantGrantedTail: '을 받았습니다.',
  // 같은 요청 ID가 이미 준 재지급으로 답을 받았을 때(replayed, N01 §9 — 답을 잃은 요청의 ID를 다시 보낸
  // 경우, 며칠 뒤의 신청 포함): 새로 받은 것이 없으니 받은 때를 밝힌다(regrantGrantedLead로 시작).
  // '재지급 50,000 Coin은 2026. 11. 21. 오후 12:00에 이미 받았습니다. 이번 신청으로 더 받은 Coin은 없습니다.'
  regrantReplayedMiddle: '은',
  regrantReplayedTail: '에 이미 받았습니다. 이번 신청으로 더 받은 Coin은 없습니다.',
  regrantBlocked: '지금은 재지급을 받을 수 없습니다.',
  // 거절 이유(REGRANT_REFUSALS)마다 한 문장. 계정 제한은 조치·신고 내역으로 가는 링크가 아래에 붙고, 신청이
  // RESTRICTED로 거절되면 끝나는 때를 뒤에 붙인다('…(2026. 12. 1. 오전 9:00까지).' — errRestricted*와 같은 꼴이라
  // 마침표가 없다).
  regrantRefusalRestricted: '계정 제한 중에는 재지급을 받을 수 없습니다',
  // 관리자 권한이 있는 동안은 받지 않는다 — 주문과 같다(ADR-0156, 오너 답 2026-11-21). 권한이 회수되면 다시 받는다.
  regrantRefusalAdmin: '관리자 권한이 있는 동안에는 재지급을 받을 수 없습니다.',
  regrantRefusalHeld: '계정을 확인하고 있어 지금은 재지급을 받을 수 없습니다.',
  regrantRefusalNoStartGrant: '시작 Coin을 받은 계정만 재지급을 받을 수 있습니다.',
  // '가용 코인이 990,000 Coin 이하일 때 받을 수 있습니다.'
  regrantRefusalNotExhaustedLead: '가용 코인이',
  regrantRefusalNotExhaustedTail: '이하일 때 받을 수 있습니다.',
  regrantRefusalLiveOrders: '대기 중인 주문이 있습니다. 주문이 모두 끝난 뒤 다시 신청해 주세요.',
  regrantRefusalUnsettled:
    '정산되지 않은 시장의 계약을 보유하고 있습니다. 모두 매도하거나 정산이 끝난 뒤 다시 신청해 주세요.',
  // '대기기간이 지나지 않았습니다. 2026. 11. 22. 오후 3:00부터 받을 수 있습니다.'
  regrantRefusalWaiting: '대기기간이 지나지 않았습니다.',
  regrantFrom: '부터 받을 수 있습니다.',
  // '최근 30일 동안 받을 수 있는 3회를 모두 받았습니다. 2026. 12. 1. 오전 9:00부터 다시 받을 수 있습니다.'
  regrantRefusalPeriodLimitMiddle: '동안 받을 수 있는',
  regrantRefusalPeriodLimitTail: '를 모두 받았습니다.',
  regrantAgainFrom: '부터 다시 받을 수 있습니다.',
  // '남은 누적 한도 40,000 Coin이 1회 지급액 50,000 Coin보다 적어 받을 수 없습니다.' — 남은 만큼 깎아 주지
  // 않는다(답 6).
  regrantRefusalTotalCapMiddle: '이 1회 지급액',
  regrantRefusalTotalCapTail: '보다 적어 받을 수 없습니다.',
  chargeTitle: '코인 충전',
  chargeHint: '금액이 클수록 할인율이 높습니다.',
  chargeDiscount: '할인',
  chargeSubmit: '충전하기',
  chargeDone: '충전이 완료되었습니다.',
  chargeFailed: '충전에 실패했습니다. 잠시 후 다시 시도해 주세요.',
  chargeUnavailable: '지금은 선택할 수 없는 상품입니다.',
  chargePriceMoved: '상품 내용이 바뀌었습니다. 바뀐 가격을 확인하고 다시 시도해 주세요.',
  chargeDuplicate: '이미 처리된 충전 요청입니다. 잔고와 이용 내역을 확인해 주세요.',
  chargeInProgress: '충전이 아직 처리 중입니다. 잠시 후 다시 눌러 결과를 확인해 주세요.',
  sessionChanged: '로그인한 계정이 바뀌었습니다. 화면을 확인한 뒤 다시 시도해 주세요.',
  chargeNoPackages: '판매 중인 충전 상품이 없습니다.',
  // 공개 /charge에서 고르고 온 상품(`/my/wallet?package=`, ADR-0044).
  chargePackageSelected: '선택한 상품',

  // --- coupons (M2) ---
  couponTitle: '쿠폰 등록',
  couponCode: '쿠폰 코드',
  couponPlaceholder: 'ABCD-1234',
  couponHint: '영문 대문자·숫자·하이픈으로 된 코드를 입력해 주세요.',
  couponSubmit: '등록',
  couponRedeemed: '쿠폰을 사용했습니다.',
  errCouponCode: '쿠폰 코드를 입력해 주세요.',
  errCouponInvalid: '사용할 수 없는 쿠폰입니다.',
  errCouponAlreadyUsed: '이미 사용한 쿠폰입니다.',
  errCouponAmount: '1 Coin 이상 1,000,000 Coin 이하의 정수로 입력해 주세요.',
  errAdminCouponCode: '영문·숫자·하이픈 4~32자로 입력하거나 비워 두세요.',
  loadMore: '더 보기',
  ledgerTitle: '이용 내역',
  ledgerEmpty: '아직 내역이 없습니다.',
  // '반영 후 코인 합계'(#69, ADR-0144; ADR-0135 H4): 그 내역이 반영된 직후 원장이 기록한 가용 코인과
  // 주문 잠금 코인의 합계다. 무엇의 합계인지는 목록 머리의 설명 한 줄이 말하고(줄의 폭 때문에), 걸러 볼
  // 때는 사이 내역이 빠져 합계가 이어지지 않는다는 한 줄을 더한다.
  ledgerBalanceAfter: '반영 후 코인 합계',
  ledgerBalanceAfterNote:
    '반영 후 코인 합계는 그 내역이 반영된 직후의 가용 코인과 주문 잠금 코인을 더한 값입니다.',
  ledgerBalanceAfterFilteredNote: '걸러 볼 때는 사이 내역이 빠져 합계가 이어지지 않습니다.',
  // 'Coin 보정'으로 거르면: 실제 잔고만 복원한 보정은 원장 행이 없어 아래 'Coin 보정 내역' 카드에만 있다.
  ledgerCorrectionFilterNote: '실제 잔고만 복원한 보정은 아래 Coin 보정 내역에 있습니다.',
  // 유형 필터(H5): '전체'와 화면 이름마다 하나. 낭독기에만 읽히는 이름이 '유형'이다.
  ledgerKindAll: '전체',
  ledgerKindLabel: '유형',
  // 지갑의 '시장 고르기' 상자 문구. 칩·해제는 이력과 같은 말(historyMarket*)을 함께 쓴다.
  walletMarketPickerPrompt: '내역을 볼 시장을 고르세요.',
  // 줄의 연결(H2): 체결 행은 그 주문의 상세, 정산 지급 행은 그 시장의 정산 이력. 보정 행의 사유는 따로 쓴
  // 사용자용 사유다(ADR-0135 결정 4).
  ledgerOrderDetail: '주문 상세',
  ledgerSettlementHistory: '정산 이력',
  ledgerCorrectionReason: '사유',
  ledgerTypeDeposit: '충전',
  // 체결 행의 화면 이름(#69, ADR-0144; ADR-0135 H1): Coin이 나간 체결(쌍 발행 담보와 체결 대금의 매수
  // 쪽)은 '매수 체결', 들어온 체결 대금은 '매도 체결'이다. 응답도 둘을 가르지 않는다(결과 4).
  ledgerKindBuyFill: '매수 체결',
  ledgerKindSellFill: '매도 체결',
  // 대사 정정 유형의 화면 이름(H1). 원장 보충인지는 줄의 효과 한 줄이 가른다.
  ledgerTypeReconciliationCorrection: 'Coin 보정',
  ledgerTypeSettlement: '정산 지급',
  ledgerTypeBonus: '보너스',
  ledgerTypePaymentCancel: '결제 취소(환불)',
  ledgerTypePaymentCancelReversal: '결제 취소 복원',
  // ADR-0069 decision 4 #70: the start Coin's own ledger type, '시작 지급'.
  ledgerTypeStartGrant: '시작 지급',
  // 재지급(#74, ADR-0155): 지갑에서 신청해 받은 Coin의 원장 유형 REGRANT. 시작 지급과도 쿠폰의 보너스와도
  // 다른 낱말이다(N04 §5: 지급 출처를 가른다).
  ledgerTypeRegrant: '재지급',
  // 판정 오류 보상(#144 2부, ADR-0166; 144-10·144-12·144-19): 지급 뒤 판정 오류가 확인된 시장에서 받은
  // Coin의 원장 유형 JUDGEMENT_COMPENSATION. 손익이 아니고(144-10) 지갑의 별도 유형·필터다. 줄에는 요청할 때
  // 회원에게 보이려고 따로 쓴 사유('사유: …', ledgerCorrectionReason)와 시장 링크, 판정 기록 링크를 보인다.
  ledgerTypeJudgementCompensation: '판정 오류 보상',
  /** The forfeiture of the Coin left when a member closes the account (#140, #57-16). */
  ledgerTypeClosureForfeit: '탈퇴 소멸',

  // --- admin (M2 minimum, PLAN 12) ---
  adminTitle: '관리자',
  adminUsers: '사용자',
  adminUserSearch: '이메일 또는 닉네임 검색',
  adminSearch: '검색',
  adminNoUsers: '검색 결과가 없습니다.',
  adminPackages: '충전 상품',
  adminPackageAmount: '코인 금액',
  adminPackagePrice: '가격(원)',
  adminPackageOrder: '정렬',
  adminPackageAdd: '상품 추가',
  adminPackageSave: '저장',
  adminPackageDelete: '삭제',
  adminPackageActive: '판매 중',
  adminPackageInactive: '판매 중지',
  adminPackageDeleted: '상품을 삭제했습니다.',
  adminPackageSaved: '상품을 저장했습니다.',
  errPackagePrice: '가격은 코인 금액을 넘을 수 없습니다.',
  adminCoupons: '쿠폰',
  adminCouponCode: '코드 (비우면 자동 생성)',
  adminCouponAmount: '지급 코인',
  adminCouponMax: '사용 횟수 제한',
  adminCouponExpires: '만료 (KST)',
  adminCouponMemo: '메모',
  adminCouponCreate: '쿠폰 발급',
  adminCouponCreated: '쿠폰을 발급했습니다.',
  adminCouponDisable: '중지',
  adminCouponEnable: '재개',
  adminCouponUnlimited: '무제한',
  adminCouponUsage: '사용',
  // 탈퇴한 계정의 표시(#140, 오너 결정 2026-10-23 (2차) 5): 계정 목록의 카드와 회원 화면의 제목 옆. 계정은
  // 목록과 회원 화면에 남고 이름은 '탈퇴한 사용자'다.
  adminClosedBadge: '탈퇴',
  adminOnly: '관리자만 접근할 수 있습니다.',

  // --- admin: menu (#395, ADR-0216, M15-D32) ---
  // N07 §9의 다섯 영역과 그 아래 보조 묶음 '기타 관리'.
  adminNav: '관리자 메뉴',
  adminNavTopics: '주제·시리즈',
  adminNavReview: '질문 검토',
  adminNavMarkets: '공개·시장 운영',
  adminNavBots: '봇 운영',
  adminNavJudgement: '판정·정산',
  adminNavOther: '기타 관리',
  adminNavKeywords: '관심 키워드',
  adminNavSources: '출처',
  adminNavSchedules: '운영 캘린더',
  adminNavIssues: '이슈 검토',
  adminNavSeries: '시리즈',

  // --- admin: 디자인 미리보기 (#396, ADR-0217; M15-Q10·M15-D35) ---
  // 회원 화면의 기본 디자인은 클린(M15-Q10)이다. 후보는 관리자의 이 탭에서만 바뀐다 — 고른 디자인은 이 탭의
  // 세션 저장소에 고른 계정과 함께 남고 그 관리자 계정에만 입힌다(로그아웃·탈퇴하면 지운다). 라이트·다크는
  // 따로 바꾼다(MY 설정, 넓은 화면에서는 머리의 버튼도 — 머리의 버튼은 md 아래에서 숨는다). 기존 디자인은 디자인
  // 토큰이 M15 전과 같고, 시험값 배지와 경제 타일의 색(ADR-0217 I-15), 소셜 로그인 단추의 바탕·테두리(I-18)만
  // 모든 디자인에서 바뀌었다.
  adminDesign: '디자인 미리보기',
  adminDesignIntro:
    '회원 화면의 기본 디자인은 클린입니다. 여기서 고른 디자인은 이 탭에서 고른 관리자에게만 보이고, 탭을 닫거나 로그아웃하면 기본으로 돌아갑니다. 라이트·다크 모드는 MY 설정에서 바꿉니다(넓은 화면에서는 머리의 버튼으로도).',
  adminDesignChoice: '미리 볼 디자인',
  designCurrent: '기존 디자인',
  designCurrentHint:
    'M15 전의 색과 모양입니다. 시험값 표시, 경제 타일, 소셜 로그인 단추만 새 색입니다.',
  designClean: '클린',
  designCleanHint: '회원 화면의 기본 디자인입니다.',
  designDolmaeng: '돌맹',
  designDolmaengHint: '디자인 예시의 돌맹입니다.',
  designDefaultBadge: '기본',
  designSampleCategory: '사회·교육',
  designSampleTitle: '7월 1일 한빛시에 비가 올까요?',
  designSampleLongTitle:
    '2027년 7월 1일 한빛시 중앙 관측소에서 측정한 하루 누적 강수량은 1mm 이상일까요?',
  designSampleCondition: '7월 1일 한빛시 중앙 관측소의 하루 강수량이 1mm 이상이면 YES입니다.',
  designSampleSource: '한빛시 일별 기상 관측표',
  designSampleBeforeOrder: '주문 직전 YES 매도호가',
  designSampleKeypad: '숫자 키보드 예시',
  designSampleBackspace: '⌫',
  // 미리보기 중인 관리자에게 디자인 미리보기 화면 밖에서도 보이는 작은 표시. {design}은 위의 디자인 이름.
  designPreviewing: '디자인 미리보기: {design}',
  designPreviewChange: '바꾸기',
  designPreviewOff: '기본 디자인으로',
  designGallery: '디자인 비교 갤러리',
  designGalleryIntro:
    '같은 예시를 세 디자인으로 비교합니다. 예시에서는 주문을 넣을 수 없습니다. 모드를 바꾸면 내 화면의 라이트·다크 설정도 바뀝니다.',
  designGalleryScroll: '좁은 화면에서는 각 줄을 옆으로 밀어 비교하세요.',
  designGalleryStandard: '일반 시장',
  designGalleryLong: '긴 제목',
  designGalleryEmpty: '호가 없음',
  designGalleryPartial: '일부 체결',
  designGalleryLate: '판정 지연',
  designGalleryKeyboard: '모바일 키보드',

  // --- admin: markets (M3, PLAN 12) ---
  adminMarkets: '시장',
  adminPayments: '결제',
  adminAuditFailures: '감사',
  adminTreasury: '금고',
  adminMarketMakers: '마켓메이커 지표',
  makerMetricsIntro:
    '실제 자금이 배정된 시장의 현재 관측값입니다. 전체 합계와 시장별 목록은 각각 표시된 조회 시각을 기준으로 합니다.',
  makerConsoleLimits: '전체 봇 운영 한도',
  makerConsoleLimitHelp:
    '현재 사용량과 한도입니다. 동시 지원 시장 수와 배정 총액은 봇 자금을 회수할 때까지 집계합니다.',
  makerConsoleMarketCount: '동시 지원 시장 수',
  makerConsoleAllocation: '배정 총액',
  makerConsoleReservation: '전체 예약 위험',
  makerConsoleLoss: '누적 운영 손실 예산',
  makerConsoleRealized: '종료 시장 실현 손실',
  makerConsoleOngoing: '진행 시장 예약 위험',
  makerConsoleLossHint:
    '종료 시장의 손실을 이익으로 상쇄하지 않고 진행 시장의 예약 위험을 더합니다.',
  makerConsoleLimitPartial: '합계에 빠진 시장이 있어 확인된 최소값만 표시합니다.',
  makerConsoleLimitReached: '한도 도달',
  makerConsoleLossStopped:
    '손실 예산에 따른 중단이 유지되고 있습니다. 사용량이 줄어도 자동으로 재개되지 않습니다.',
  makerConsoleLossInactive:
    '예산은 미정으로 현재 적용되지 않습니다. 이전 중단 기록은 남아 있습니다.',
  makerConsoleLossStoppedAt: '중단 당시 예산',
  makerConsoleMeter: '예약 위험 비율',
  makerConsoleMeterHint:
    '대기 주문을 포함한 최악 손실을 최대 손실 한도와 비교합니다. 70%와 90%는 참고선입니다. 실제 위험 단계는 아래 산정 기준을 따릅니다.',
  makerConsoleOrders: '미체결 봇 주문',
  makerConsoleOrdersValue: '{count}건 · 잔량 {qty}계약',
  makerConsoleOrdersHint: '만료 후 잠금 해제를 기다리는 주문도 포함합니다.',
  makerConsoleLoading: '이 시장의 봇 설정과 상태를 다시 확인하고 있습니다.',
  makerConsoleActionBlocked: '시험 공급 요건과 위험 단계 설정을 시장 상세에서 확인해 주세요.',
  makerMetricsTitle: '마켓메이커 운영 지표',
  makerPeriodTitle: '개장 이후 누적 체결',
  makerPeriodNotOpened: '아직 개장하지 않아 누적 기간이 없습니다.',
  makerPeriodUnobserved: '관측 자료가 없습니다.',
  makerPeriodPartialOrders:
    '과거 시장의 기록된 주문만 집계했습니다. 기록 전 범위의 완전성을 확인할 수 없습니다.',
  makerPeriodOrdersGuide:
    '실제로 게시한 봇 계약 수와 그 게시분의 체결 수를 셉니다. 재게시 물량은 새 게시로 세며 즉시 체결분은 제외합니다. 사람 즉시 주문은 기록된 주문 중 전량 체결 비율이며, 다음 1계약을 살 수 없는 예산 잔여도 전량 체결입니다.',
  makerPeriodPosted: '봇 게시 계약 수',
  makerPeriodFilled: '게시분 체결 계약 수',
  makerPeriodFillRate: '게시 수량 체결률',
  makerPeriodIocOrders: '사람 즉시 주문 수',
  makerPeriodIocFilled: '사람 즉시 주문 전량 체결 수',
  makerPeriodIocRate: '사람 즉시 주문 전량 체결률',
  makerPeriodSupply: '게시 호가 공백',
  makerPeriodSupplyGuide:
    '개장 중이고 마감 시각 전인 관측 구간만 셉니다. 봇의 YES·NO 매수 중 한 방향이 없던 시간과 전체 직접·환산 매도 측 중 한 방향이 없던 시간을 따로 표시합니다.',
  makerPeriodSupplyLimits:
    '봇 정지·원장 보류로 취소가 끝나지 않은 주문도 게시 예약으로 셉니다. 현재 거래·봇 실행 상태는 위 운영 상태에서 함께 확인해 주세요.',
  makerPeriodPartialSupply:
    '관측 시작 전 구간은 자료가 없습니다. 아래 시간은 확인된 구간의 합계입니다.',
  makerPeriodObserved: '공급 관측 범위',
  makerPeriodOpenSeconds: '관측된 개장 시간 (초)',
  makerPeriodBotGap: '봇 양방향 게시 공백 (초)',
  makerPeriodCombinedGap: '전체 직접·환산 게시 공백 (초)',
  makerMetricsOutcome: '결과',
  makerMetricsMarket: '시장 상세',
  makerMetricsMarkets: '시장별 현재 지표',
  makerMetricsAsOf: '조회 시각',
  makerMetricsAllFunded: '자금 배정 시장 전체',
  makerMetricsCoverage: '합계에 포함된 시장',
  makerMetricsPartial: '일부 시장을 제외한 부분 합계입니다.',
  makerMetricsComplete: '자금 배정 시장 전체의 합계입니다.',
  makerMetricsMissing: '합계에서 제외된 시장',
  makerMetricsUnavailable: '지표 미준비',
  makerMetricsInconsistent: '자금·원장 확인 필요',
  makerMetricsUnknownReason: '지표를 계산할 수 없습니다. 대사 결과를 확인해 주세요.',
  makerMetricsMissingBalance: '잔고 기록을 확인할 수 없습니다.',
  makerMetricsOwnerMismatch: '자금 계정의 소유 관계가 맞지 않습니다.',
  makerMetricsCoinGap: '실제 Coin과 원장 Coin이 맞지 않습니다.',
  makerMetricsAssetValidation:
    '시장 자산 검증에 실패했습니다. 잔고와 담보, 계약 보유·잠금 내역을 확인해 주세요.',
  makerMetricsCoinLock: 'Coin 잠금과 대기 주문이 맞지 않습니다.',
  makerMetricsContractLock: '계약 잠금과 대기 주문이 맞지 않습니다.',
  makerMetricsSettlementBooks: '지급 뒤 보유·담보·원장 상태를 확인해야 합니다.',
  makerMetricsCancelledBooks: '취소 시장의 보유·담보·원장 상태를 확인해야 합니다.',
  makerMetricsEmpty: '자금 배정 시장이 없습니다.',
  makerMetricsInventory: '현재 재고',
  makerMetricsFunds: '시장별 자금 합계',
  makerMetricsCoin: '전체 Coin',
  makerMetricsAvailable: '가용 Coin',
  makerMetricsLocked: '잠긴 Coin',
  makerMetricsYesQty: 'YES 보유 수량',
  makerMetricsNoQty: 'NO 보유 수량',
  makerMetricsYesLocked: 'YES 잠긴 수량',
  makerMetricsNoLocked: 'NO 잠긴 수량',
  makerMetricsCapital: '누적 배정·회수',
  makerMetricsInvested: '배정액',
  makerMetricsRecovered: '회수액',
  makerMetricsRisk: '현재·예약 위험',
  makerMetricsMaxLoss: '최대 손실 한도',
  makerMetricsMaxLossSum: '시장별 손실 한도 합계',
  makerMetricsWorstLossSum: '현재 최악 손실 합계',
  makerMetricsReservedLossSum: '대기 주문 포함 최악 손실 합계',
  makerMetricsWorstLoss: '현재 최악 손실',
  makerMetricsReservedLoss: '대기 주문 포함 최악 손실',
  makerMetricsUtilization: '보유 기준 위험 비율',
  makerMetricsPlannedLoss: '계획한 호가 포함 최악 손실',
  makerMetricsStageBasis: '단계 산정 기준',
  makerMetricsPlannedBasis: '수량 축소 전의 호가 계획',
  makerMetricsPlannedHint:
    '지금 봇이 호가를 낸다고 가정하고 수량을 줄이기 전의 호가까지 포함해 위험 단계를 계산합니다. 봇이 정지된 동안에도 이 예상 단계를 표시합니다.',
  makerMetricsStage: '현재 위험 단계',
  makerMetricsNormal: '정상 단계',
  makerMetricsReduce: '축소 단계',
  makerMetricsHalt: '위험 증가 중단 단계',
  makerMetricsPnl: '결과별 손익',
  makerMetricsHoldingsPnl: '현재 보유 기준',
  makerMetricsReservedPnl: '대기 주문 포함',
  makerMetricsProvisional: '잠정 결과',
  makerMetricsActualPnl: '실현 손익',
  makerMetricsPaid: '지급 완료 기준',
  makerMetricsCancelled: '시장 취소 기준',
  makerMetricsDepth: '현재 가격별 주문 깊이',
  makerMetricsDepthHint: '봇과 사람의 대기 주문을 결과·매수·매도별로 모두 표시합니다.',
  makerMetricsBotDepth: '봇 주문',
  makerMetricsHumanDepth: '사람 주문',
  makerMetricsBid: '매수',
  makerMetricsAsk: '매도',
  makerMetricsPrice: '가격 (Coin)',
  makerMetricsQuantity: '수량',
  makerMetricsNoOrders: '대기 주문 없음',
  makerMetricsConcentration: '사람 보유 집중도',
  makerMetricsConcentrationHint: '봇을 제외한 결과별 미정산 보유입니다. 잠긴 수량을 포함합니다.',
  makerMetricsTopN: '상위 인원 설정 (명)',
  makerMetricsTopNUndecided: '상위 인원이 미정이어서 상위 명단과 비율을 표시하지 않습니다.',
  makerMetricsTopUnavailable: '상위 보유 정보를 확인할 수 없습니다.',
  makerMetricsTotalQty: '전체 사람 보유 수량',
  makerMetricsTopQty: '상위 보유 수량',
  makerMetricsShare: '보유 비율',
  makerMetricsNoHolders: '보유한 사람이 없습니다.',
  treasuryIntro:
    '금고의 Coin과 발행 요청을 확인합니다. 발행은 요청자와 다른 관리자가 금액과 사유를 검토해 승인합니다.',
  treasuryAvailable: '가용 Coin',
  treasuryLocked: '잠긴 Coin',
  treasuryLedger: '원장 Coin',
  treasuryIssued: '누적 발행 Coin',
  treasuryIssueRequest: '금고 발행 요청',
  treasuryIssueRequestBody:
    '필요한 발행액과 사유를 기록합니다. 요청한 금액은 승인할 때 변경할 수 없습니다.',
  treasuryIssueAmount: '발행액',
  treasuryIssueAmountHint: '발행할 Coin을 양의 정수로 입력해 주세요.',
  treasuryIssueReason: '발행 사유',
  treasuryIssueReasonHint: '관리자만 보는 사유입니다. 발행이 필요한 이유를 적어 주세요.',
  treasuryIssueApprove: '발행 승인',
  treasuryIssueApproveBody: '기록된 금액과 사유를 확인하고 금고에 Coin을 발행합니다.',
  treasuryIssueReject: '발행 반려',
  treasuryIssueRejectBody: '이 요청을 반려합니다. Coin을 발행하지 않습니다.',
  treasuryIssueRetract: '발행 요청 철회',
  treasuryIssueRetractBody: '내가 낸 요청을 철회합니다. Coin을 발행하지 않습니다.',
  treasuryIssueDecisionReason: '결정 사유',
  treasuryIssueDecisionReasonHint: '관리자만 보는 승인 또는 반려 사유입니다.',
  treasuryIssueOwnRequest: '내가 낸 요청은 다른 관리자가 승인하거나 반려해야 합니다.',
  treasuryIssuePending: '발행 승인 대기',
  treasuryIssueApproved: '발행 완료',
  treasuryIssueRejected: '발행 반려됨',
  treasuryIssueRetracted: '발행 요청 철회됨',
  treasuryIssueRequests: '발행 요청',
  treasuryIssuePendingOnly: '승인을 기다리는 요청',
  treasuryIssueAll: '처리된 요청 포함',
  treasuryIssueEmpty: '발행 요청이 없습니다.',
  treasuryIssueHistory: '발행 이력',
  treasuryIssueHistoryEmpty: '이 화면에 기록된 발행 내역이 없습니다.',
  treasuryIssueHistoryHint:
    '발행 승인과 함께 기록된 내역입니다. 이전 발행도 누적 발행 Coin에는 포함됩니다.',
  treasuryIssueChanged: '이미 처리된 요청입니다. 창을 닫고 최신 내역을 확인해 주세요.',
  treasuryIssueNotFound: '이 발행 요청을 찾을 수 없습니다.',
  treasuryIssueSaved: '발행 요청을 기록했습니다.',
  treasuryIssueDecisionSaved: '발행 요청을 처리했습니다.',
  treasuryIssueLedgerHeld: '금고가 대사 보류 중입니다. 감사 화면에서 확인해 주세요.',
  treasuryIssueLedgerMismatch: '금고 잔고와 원장이 일치하지 않습니다. 감사 화면에서 확인해 주세요.',
  treasuryIssueAmountInvalid: '발행액의 범위를 확인해 주세요.',
  treasuryUninitialized: '금고 준비 전',
  treasuryUninitializedHint: '첫 발행 승인 후 금고 잔고를 확인할 수 있습니다.',
  treasuryInconsistent: '금고 잔고 확인 필요',
  treasuryIssueApprovalInvalid:
    '요청의 승인 정보를 확인할 수 없습니다. 최신 요청을 다시 확인해 주세요.',
  treasuryIssueRequesterUnavailable:
    '요청자의 현재 관리자 권한을 확인할 수 없어 발행하지 않았습니다. 요청을 반려하고 새로 등록해 주세요.',
  treasuryIssuedAt: '발행 시각',
  treasuryRequestedBy: '요청자',
  treasuryApprovedBy: '승인자',
  marketMakerTitle: '운영 마켓메이커 실행',
  marketMakerIntro:
    '관리자 전용 실행 상태입니다. 시장의 거래 상태와 원장 보류는 별도로 적용됩니다.',
  marketMakerNoRuntime: '아직 실행 기록이 없습니다.',
  marketMakerOperation: '봇 상태',
  marketMakerProtected: '보호',
  marketMakerTrial: '시험 공급',
  marketMakerManualStop: '수동 중지',
  marketMakerFault: '장애',
  marketMakerEnded: '종료',
  marketMakerTrialRequired: '시험 공급 필요',
  marketMakerFaultRetry: '재시도 횟수를 모두 소진해 봇이 멈췄습니다.',
  marketMakerFaultAssets: '봇 자산을 확인할 수 없거나 장부와 일치하지 않습니다.',
  marketMakerFaultLedger: '장부 처리에 실패했습니다.',
  marketMakerFaultExecution: '봇 실행에 실패했습니다.',
  marketMakerRunHistory: '실행 기록',
  marketMakerRecentSuccess: '최근 실행 성공',
  marketMakerNoOtherBlockers: '그 밖에 확인된 차단 사유는 없습니다.',
  marketMakerReady: '실행 가능',
  marketMakerWaiting: '실행 대기',
  marketMakerStopped: '실행 중단',
  marketMakerError: '실행 오류',
  marketMakerPending: '아직 처리되지 않은 갱신 요청이 있습니다.',
  marketMakerCurrentConditions: '현재 실행 조건',
  marketMakerNoBlockers:
    '조회된 실행 조건에 차단 사유가 없습니다. 실제 실행 시 자금과 원장을 다시 확인합니다.',
  marketMakerMarketNotOpen: '시장 거래가 열려 있지 않습니다.',
  marketMakerLedgerHold: '원장 대사 보류 중입니다.',
  marketMakerLiquidityMissing: '시장별 유동성 설정이 필요합니다.',
  marketMakerRiskSettingsMissing: '위험 단계 출시 설정이 미정입니다.',
  marketMakerRiskSettingsInvalid: '위험 단계 출시 설정 조합을 확인해야 합니다.',
  marketMakerIntakeClosed: '신규 주문 접수가 닫혀 있습니다.',
  marketMakerNotAllocated: '초기 자금 배정이 완료되지 않았습니다.',
  marketMakerDisabled: '운영 마켓메이커 가동이 비활성 상태입니다.',
  marketMakerUnknownReason: '실행 상태를 확인해 주세요.',
  marketMakerTreasuryInsufficient: '초기 배정에 필요한 금고 잔액이 부족합니다.',
  marketMakerClosePassed: '거래 마감 시각이 지났습니다.',
  marketMakerPaused: '시장이 일시 중단되어 있습니다.',
  marketMakerExecutionStopped: '운영 마켓메이커가 중단된 상태입니다.',
  marketMakerRetryExhausted:
    '반복 실행 실패로 이 시장의 봇이 정지됐습니다. 원인을 해결한 뒤 관리자 한 명이 사유를 적고 재개하세요. 시험 공급이 필요한 시장은 먼저 시험 공급을 승인하세요.',
  marketMakerNoQuotes: '현재 조건에서 게시할 호가가 없습니다.',
  marketMakerLossBudgetLimit: '누적 운영 손실 예산의 남은 금액에 맞춰 호가를 줄였습니다.',
  marketMakerReservationUnavailable:
    '다른 시장의 예약 위험을 계산할 수 없습니다. 봇 자산과 주문 잠금을 확인하세요.',
  marketMakerReservationLimit:
    '전체 예약 위험 한도로 호가를 줄였습니다. 다음 점검 때 다시 시도합니다.',
  marketMakerAdmissionRefused: '주문 접수가 거절되어 호가 게시를 마치지 못했습니다.',
  marketMakerAccountMissing: '운영 마켓메이커 계정이 준비되지 않았습니다.',
  marketMakerTreasuryMissing: '금고가 아직 준비되지 않았습니다.',
  marketMakerApprovalMissing: '초기 자금 배정에 필요한 시장 검수 승인이 확인되지 않았습니다.',
  marketMakerFundsInconsistent: '시장별 마켓메이커 자금 상태를 확인해야 합니다.',
  marketMakerUnknownError: '실행 중 오류가 발생했습니다. 운영 기록을 확인해 주세요.',
  marketMakerLastAttempt: '마지막 실행 시도',
  marketMakerLastSuccess: '마지막 실행 성공',
  marketMakerLastFailure: '마지막 실행 실패',
  marketMakerLastError: '마지막 오류',
  marketMakerAppliedVersion: '마지막 적용 설정 버전',
  marketMakerCurrentVersion: '현재 설정 버전',
  marketMakerOpenedVersion: '개장 설정 버전',
  marketMakerLastOpenAttempt: '마지막 개장 처리',
  marketMakerOpenSucceeded: '개장·초기 배정 완료',
  marketMakerOpenPending: '개장 처리 대기',
  marketMakerRequiredCoin: '당시 필요 Coin',
  marketMakerAvailableCoin: '당시 금고 가용 Coin',
  marketMakerStageSettings: '위험 단계 출시 설정',
  marketMakerStageReady: '설정됨',
  marketMakerStageUndecided: '미정',
  marketMakerStageInvalid: '조합 확인 필요',
  marketMakerReduceAt: '축소 시작 비율 (bp)',
  marketMakerHaltAt: '위험 증가 중단 비율 (bp)',
  marketMakerReduceRatio: '축소 수량 비율 (bp)',
  marketMakerRecallAttempt: '최근 회수 시도',
  marketMakerRecallAttemptCount: '회',
  marketMakerRecallAttemptCompleted: '회수 처리가 완료되었습니다.',
  marketMakerRecallAttemptWaiting: '회수 조건을 기다리고 있습니다.',
  marketMakerRecallAttemptFailed: '회수 시도가 실패했습니다. 자동으로 다시 확인합니다.',
  marketMakerRecallHeld: '원장 보류가 해제된 뒤 회수합니다.',
  marketMakerRecallCapacity: '금고 잔액 상한으로 회수를 기다립니다.',
  marketMakerRecallBooks: '장부 불일치를 확인해야 합니다. 기존 대사·복구 절차를 이용해 주세요.',
  marketMakerRecallExecution: '실행 중 오류가 발생했습니다. 다음 자동 시도에서 다시 확인합니다.',
  marketMakerRecallLastFailure: '최근 회수 실패',
  marketMakerRecallTitle: '시장 자금 회수',
  marketMakerRecallNotDue: '아직 회수 대상 시점이 아닙니다.',
  marketMakerRecallPending: '회수 미완료',
  marketMakerRecallPendingHint: '종료 뒤 별도 작업에서 자동으로 회수합니다.',
  marketMakerRecallCompleted: '회수 완료 기록',
  marketMakerRecallNotAllocated: '초기 배정 없음',
  marketMakerRecallEmpty: '회수 당시 잔액 없음',
  marketMakerRecallTransferred: '금고로 이체 완료',
  marketMakerRecallAmount: '회수액',
  marketMakerRecallCompletedAt: '회수 완료 시각',
  marketMakerRecallBasis: '처리 근거',
  marketMakerRecallSettled: '정산 완료',
  marketMakerRecallCancelled: '시장 취소',
  marketMakerRecallHistoryHint:
    '완료 시점의 기록입니다. 현재 자금 상태는 대사 결과를 확인해 주세요.',
  adminMarketEmergency: '긴급 조치',
  adminIntakeClose: '전체 주문 접수 닫기',
  adminIntakeEffect:
    '회원과 봇의 새 주문을 막습니다. 이미 접수한 주문과 취소 기능은 그대로 유지됩니다.',
  adminIntakeConfirm: '주문 접수를 닫습니다',
  adminIntakeTarget:
    '주문 접수 값을 거짓(false)으로 변경합니다. 다시 열려면 출시 설정에서 다른 관리자의 승인을 받아야 합니다.',
  adminIntakeClosed: '확인한 시점에는 주문 접수가 닫혀 있었습니다.',
  adminIntakeFailed: '주문 접수 설정을 확인하지 못했습니다.',
  adminIntakeSaved: '전체 주문 접수를 닫았습니다.',
  adminBotStopEffect:
    '봇의 호가 공급을 중단하고 취소 가능한 봇 주문을 정리합니다. 예정된 개장도 보류됩니다.',
  adminMarketOpenings: '개장 예정 시장',
  adminOpeningsList: '시장 목록',
  adminOpeningsSummary: '전체 {total}개 · 보류 {held}개 · 예산 문제 {budget}개',
  adminOpeningsAsOf: '조회 기준',
  adminOpeningsRefresh: '개장 현황 새로고침',
  adminOpeningsNote:
    '예산은 각 시장을 하나씩 열 때의 예상입니다. 금고 잔액은 모든 시장이 공유하며 미리 배정되지 않습니다. 실제 개장 때 조건을 다시 확인합니다.',
  adminOpeningsFilter: '표시할 시장',
  adminOpeningsHeld: '보류 중',
  adminOpeningsBudget: '예산 문제',
  adminOpeningsSearch: '예정 시장 제목 검색',
  adminOpeningsEmpty: '개장 예정 시장이 없습니다.',
  adminOpeningsNoMatch: '조건에 맞는 개장 예정 시장이 없습니다.',
  adminOpeningsPrev: '이전 페이지',
  adminOpeningsNext: '다음 페이지',
  adminOpeningsPage: '{current} / {pages} 페이지',
  adminOpeningsError: '개장 현황을 불러오지 못했습니다. 다시 확인해 주세요.',
  adminOpeningBudgetReady: '예산 배정 가능',
  adminOpeningBudgetBlocked: '예산 배정 불가',
  adminOpeningNoAmount: '확인 불가',
  adminOpeningNoSchedule: '시각 미정',
  adminMarketCreate: '시장 만들기',
  adminMarketCreated: '시장을 만들었습니다.',
  adminMarketStatusFilter: '상태',
  adminMarketStatusAll: '전체',
  // 상태 배지의 라벨 (ADR-0093 결정 1의 12, #174). 사용자의 라벨은 그 결정의 글 그대로이고, 사용자에게
  // 보이지 않는 초안·검수 중은 관리자 화면의 라벨이다(검수 중은 #174의 선택). '판정 지연'·'이의 검토 중'은
  // 상태가 아니라 표시다. #22(ADR-0098)가 예정 판정 시각을 더해, 그 시각이 지난 거래 마감 시장은 사용자
  // 화면에서 '거래 마감' 대신 '판정 지연'(marketStatusJudgementDelayed)으로 보인다(#173 11항). #175
  // (ADR-0104)가 판정 이의를 더해, 이의가 잡아 둔 잠정 결과 시장은 이의 기한 전에는 '이의 검토 중'
  // (marketStatusDisputeUnderReview), 기한이 지나도 확정되지 않았으면 '판정 지연'으로 보인다(#173 12항, 오너 답
  // 2026-11-03). #176(ADR-0105)의 승인을 기다리는 판정 정정이 잡아 둔 시장도 기한이 지나면 '판정 지연'이다(결정
  // 3 '#176 정정 대기'). 판정 지연 기록(#142, ADR-0106)이 있으면 상세가 그 사유와 다음 검토 시각을 함께 보인다
  // (카드는 라벨만). 검색 필터는 없다(ADR-0095 8-6).
  // 홈은 거래 중만 보이고(ADR-0065), 다른 상태는 검색(#15)이 고른다. 카운트다운의 marketCloseAt '마감'·
  // marketClosed '마감됨'과는 다른 자리다.
  marketStatusDraft: '초안',
  marketStatusReview: '검수 중',
  marketStatusScheduled: '개장 예정',
  marketStatusOpen: '거래 중',
  marketStatusPaused: '거래 일시 중단',
  marketStatusClosed: '거래 마감',
  marketStatusProvisional: '잠정 결과',
  marketStatusResolved: '결과 확정',
  marketStatusSettling: '지급 중',
  marketStatusSettled: '지급 완료',
  marketStatusCancelled: '취소',
  marketStatusJudgementDelayed: '판정 지연',
  marketStatusDisputeUnderReview: '이의 검토 중',
  // 결과 유형 VOID의 라벨(ADR-0093 결정 1의 12 (b)). VOID는 상태가 아니라 결과라서, YES·NO가 copy.yes·
  // copy.no인 자리(상세·내 포지션·MY·관리자 상세·주제 결과)에 이것이 선다.
  marketResultVoid: '무효',
  adminMarketClosingSoon: '마감 임박',
  // 관리자 목록·상세의 보조 배지: 거래 마감은 판정(등록과 승인)을, 결과 확정·지급 중은 워커의 정산을
  // 기다린다. 잠정 결과는 이의 기한과 판정 이의의 처리를 기다린다(상세의 판정 칸이 기한과 이의를 보인다).
  adminMarketAwaitingResolution: '판정 대기',
  adminMarketAwaitingSettlement: '정산 대기',
  adminNoMarkets: '시장이 없습니다.',
  adminMarketNotFound: '시장을 찾을 수 없습니다.',
  adminMarketRefreshFailed:
    '최신 정보를 불러오지 못했습니다. 표시된 값은 마지막으로 불러온 것입니다.',
  adminBackToMarkets: '시장 목록으로',
  adminMarketTitle: '질문',
  // 규칙 항목 (#23, ADR-0097; ADR-0093 결정 2 #172 7~10항): 질문 다음의 묶음 하나에 개설 항목 순서
  // (OPEN_ITEMS)대로 놓인다. 배경은 시장의 description이고 공개 상세의 '배경'(marketBackground)과 같은
  // 이름이다. 초안은 어느 항목이 비어도 저장되고, 검수 제출 전에 모두 채운다(대체 출처는 없어도 된다).
  adminMarketRuleItems: '규칙 항목',
  adminMarketRuleItemsHint:
    '비워 둔 항목이 있어도 초안으로 저장됩니다. 검수를 제출하려면 모두 채워야 합니다. 대체 출처는 없어도 됩니다.',
  adminMarketDescription: '배경',
  // 배경 근거 링크 (#401, ADR-0222; N07 §4.1 '배경 | 확인된 사실 위주 2~4문장, 근거 링크 포함'): 배경 바로
  // 아래 칸. 관리자 폼으로 만든 초안은 검수 제출 전에 하나 이상 넣는다(M15-D40). 주소는 http(s)만 받고
  // 공개 상세의 배경 아래에 링크로 보인다. 서버는 이 주소를 열어 보지 않는다.
  adminMarketBackgroundLinks: '배경 근거 링크',
  adminMarketBackgroundLinksHint:
    '배경의 근거가 되는 기사·발표의 주소를 한 줄에 하나씩 적어 주세요(http:// 또는 https://로 시작, 5개까지). 공개 상세의 배경 아래에 보입니다.',
  adminMarketBackgroundLinksPlaceholder: 'https://',
  errMarketBackgroundLink:
    '근거 링크는 http:// 또는 https://로 시작하는 주소를 한 줄에 하나씩 적어 주세요. 아이디·비밀번호나 공백이 든 주소는 넣지 않습니다.',
  errMarketBackgroundLinksMax: '근거 링크는 5개까지 넣을 수 있습니다.',
  errMarketBackgroundLinkDuplicate: '같은 근거 링크가 두 번 들어 있습니다.',
  // 담당 관리자 (#401, ADR-0222; M15-D14): 관리자 계정만 고를 수 있다. 초안은 폼에서 고르고, 그 뒤에는
  // 시장 상세의 운영 설정에서 사유와 함께 바꾼다(재승인 없이).
  adminMarketAssignedAdmin: '담당 관리자',
  adminMarketAssignedAdminHint:
    '이 시장의 운영을 맡을 관리자를 한 명 고르세요. 검수 제출 전에 정해야 합니다. 승인 뒤에는 시장 상세의 운영 설정에서 사유와 함께 바꿉니다.',
  adminMarketAssignedAdminNone: '고르지 않음',
  // 초안에 저장된 담당 관리자가 그 뒤 관리자 권한을 잃은 때(M15-D14 '담당자가 관리자 권한을 잃으면') 선택에
  // 남는 줄. 고를 수는 없고, 다른 관리자나 '고르지 않음'을 고르면 바뀐다.
  adminMarketAssignedAdminFormer: '관리자 권한을 잃은 계정',
  errMarketAssignedAdmin: '담당 관리자는 관리자 계정만 고를 수 있습니다.',
  errMarketAssignedAdminChangeWithReason:
    '검수에 들어간 시장의 담당 관리자는 시장 상세의 운영 설정에서 사유와 함께 바꿉니다.',
  // 선택지의 쉬운 설명 (#400, ADR-0221; N07 §4.1 '선택지 | YES/NO와 각각의 쉬운 설명'): 배경 다음, YES
  // 조건 앞의 두 칸. 관리자 폼으로 만든 초안은 검수 제출 전에 채운다(M15-D40). 시드 초안과 0090 전의 시장은
  // 비어도 된다.
  adminMarketYesExplanation: 'YES 쉬운 설명',
  adminMarketNoExplanation: 'NO 쉬운 설명',
  adminMarketExplanationHint: 'YES와 NO가 각각 무슨 뜻인지 쉬운 말로 적어 주세요.',
  adminMarketYesCondition: 'YES 조건',
  adminMarketNoCondition: 'NO 조건',
  // 사건 기한까지 일어나지 않은 것만 NO다. 발표가 늦은 것은 판정 지연이지 NO가 아니다(#173 11항, N03 §4).
  adminMarketNoConditionHint:
    '사건 기한까지 YES 조건이 충족되지 않으면 NO입니다. 그 경계를 적어 주세요.',
  adminMarketEventDeadline: '사건 기한 (KST)',
  // 출처는 이름과 http(s) 주소의 짝이다(ADR-0093 결정 3 '#23 출처 주소'). 상세에서 이름을 누르면 주소로
  // 간다. 대체 출처는 0~3개, 우선순위 순이고, 있으면 넘어가는 조건을 따로 적는다(#172 9항).
  adminMarketPrimarySource: '1차 출처',
  adminMarketSourceName: '이름',
  adminMarketSourceUrl: '주소',
  adminMarketSourceUrlPlaceholder: 'https://',
  adminMarketFallbackSources: '대체 출처 (우선순위 순, 최대 3개)',
  adminMarketFallbackAdd: '대체 출처 추가',
  adminMarketFallbackUp: '위로',
  adminMarketFallbackDown: '아래로',
  adminMarketFallbackRemove: '빼기',
  adminMarketFallbackNone: '없음',
  adminMarketFallbackCondition: '대체 출처로 넘어가는 조건',
  // 판정 기준 시점 (#400, ADR-0221; N07 §4.1 '어느 시점의 사실·수치를 사용할지'). 예는 시안의 것이다.
  adminMarketJudgementAsOf: '판정 기준 시점',
  adminMarketJudgementAsOfHint:
    '어느 시점의 사실·수치로 판정하는지 적어 주세요. 예: 한국은행 보도자료 게시 시점 기준.',
  // 장기 지연 기한은 예정 판정 시각부터 센 날수다(#172 10항). 예정 판정 시각이 있으면 상세가 그 시각에
  // 날수×24시간을 더한 기한도 보인다(#22, ADR-0098).
  adminMarketLongDelayDays: '장기 지연 기한',
  adminMarketLongDelayDaysSuffix: '일 (예정 판정 시각부터)',
  // '취소'는 사건의 취소·연기이지 시장 상태 '취소'가 아니다(#172 10항). 무효 지급은 시장마다 적지 않고 칸
  // 아래에 rulesVoidPayout…의 한 줄(voidPayoutText)로 고정해 보인다(#173 9항, ADR-0093 결과 1). M15-D13이
  // ADR-0097의 '지연·취소·무효 처리' 칸을 '취소·연기·자료 미발표 처리'로 넓혔다(#400, ADR-0221). 조기 결과
  // 공개는 칸이 아니라 모든 시장에 같은 고정 문장이다(rulesEarlyResult…).
  adminMarketDelayHandling: '취소·연기·자료 미발표 처리',
  adminMarketDelayHandlingHint:
    '사건이 취소·연기되거나 자료가 발표되지 않으면 어떻게 하는지, 장기 지연 기한에 이르면 어떻게 하는지, 무효로 바꾸는 기준을 적어 주세요. 늦어진 것만으로 NO로 판정하지 않습니다.',
  // 시각 (#22, ADR-0098; ADR-0093 결정 2 #172 11~14항): 규칙 항목 다음의 묶음 하나에 예정 개장·거래 마감·
  // 발표 예정·예정 판정 시각과 판정 기준 시간대가 그 순서로 놓인다. 관리자 화면의 입력과 표시는 한국
  // 시간이고(결정 3 '#22 시간대'), 판정 기준 시간대는 Asia/Seoul을 미리 채워 운영자가 확인한다(저장이
  // 확인이다). 순서(개장 < 마감 ≤ 예정 판정, 사건 기한 ≤ 예정 판정)는 분 단위로 본다(#172 12항, 오너 답
  // 2026-10-31 A1). 선행 마감 간격은 출시 설정 market.lead_close_gap의 값이고 미정일 수 있다. 개장 뒤에는
  // 보충으로만 마감을 늦추고 예정 판정 시각을 넘지 않으며(오너 답 A2, #80), 거래 일시 중단 중에는 마감을
  // 바꾸지 않고, 예정 개장·예정 판정 시각은 바꾸지 않는다(#172 14항).
  adminMarketTimes: '시각',
  adminMarketTimesHint:
    '시각은 한국 시간으로 입력합니다. 예정 개장 시각은 거래 마감 시각보다 앞서고, 거래 마감 시각과 사건 기한은 예정 판정 시각과 같거나 앞서야 합니다.',
  adminMarketScheduledOpenAt: '예정 개장 시각 (KST)',
  // 예정 개장 시각은 초안의 선택 항목이다(#404, M15-D11): 승인하는 관리자가 '즉시' 또는 '예약 시각'을
  // 고르고, 여기 넣은 시각은 예약의 처음 값이 된다. 승인된 뒤 일찍 여는 버튼은 없고 예정 개장 시각을
  // 앞당긴다(ADR-0093 결정 3 '#21 앞당긴 개장'). 승인할 때의 '즉시 공개'는 그 행과 함께 있다(ADR-0226 결정 9).
  adminMarketScheduledOpenAtHint:
    '비워 둘 수 있습니다. 승인하는 관리자가 즉시 공개나 예약 시각을 고르고, 여기 넣은 시각은 예약의 처음 값이 됩니다.',
  // 개장 예정 시장의 수정 칸(#404, M15-D10): 예정 개장 시각은 검수 칸의 '예정 개장 시각 변경'으로 사유와
  // 함께 바꾸고 승인은 그대로다.
  adminMarketScheduledOpenFixedHint:
    '승인된 시장의 예정 개장 시각은 검수 칸의 예정 개장 시각 변경에서 사유와 함께 바꿉니다.',
  adminMarketCloseAt: '거래 마감 시각 (KST)',
  adminMarketCloseAtHint:
    '경기는 시작 전, 선거는 투표 종료 전에 마감합니다. 개장 뒤에는 보충으로 늦추기만 할 수 있고 예정 판정 시각을 넘지 않습니다.',
  // 거래 일시 중단 중인 시장의 보충에서 잠긴 거래 마감 칸의 안내(#172 14항, #80).
  adminMarketCloseLockedPausedHint: '거래 일시 중단 중에는 거래 마감 시각을 바꾸지 않습니다.',
  adminMarketScheduledAnnouncementAt: '발표 예정 시각 (KST)',
  adminMarketScheduledAnnouncementAtHint:
    '발표 일정이 없는 사건이면 비워 두세요(없음). 거래 마감 시각은 이 시각보다 선행 마감 간격(출시 설정) 이상 앞서야 합니다.',
  adminMarketAnnouncementNone: '없음',
  adminMarketScheduledJudgementAt: '예정 판정 시각 (KST)',
  adminMarketScheduledJudgementAtHint:
    '거래 마감 시각·사건 기한과 같거나 뒤여야 합니다. 개장 뒤에는 바꾸지 않습니다(늦어지면 판정 지연으로 보입니다).',
  adminMarketJudgementTimeZone: '판정 기준 시간대',
  adminMarketJudgementTimeZoneHint:
    '공개 상세는 보는 사람의 시간대로 시각을 보이고, 이 시간대와 다르면 이 시간대로도 함께 보입니다. 시각 입력은 한국 시간입니다.',
  // 거래 중인 시장에서 잠긴 예정 개장·예정 판정 시각 칸의 안내(#172 14항).
  adminMarketTimeFixedHint: '시장을 연 뒤에는 바꾸지 않습니다.',
  // 선행 마감 간격: 숫자 뒤에 '분'이 붙고, 출시 설정이 미정이면 '미정'이다. 시장은 선행 마감을 마지막으로
  // 검사한 간격(검수 제출이 저장하고 개장은 그대로 두며 반려·되돌리기가 지운다)을 쓰므로(ADR-0098, ADR-0099) 검수 중·개장
  // 예정·연 시장은 그 값을, 초안은 지금의 출시 설정 값을 보인다.
  adminMarketLeadCloseGap: '선행 마감 간격',
  adminMarketLeadCloseGapMinutes: '분',
  adminMarketLeadCloseGapUndecided: '미정',
  // 가격 보호 폭(#119, ADR-0112; ADR-0107 결정 1 #177 2항): 숫자 뒤에 '틱'이 붙는다. 관리자가 시장을
  // 만들 때 출시 설정 값을 복사하므로 그 초안은 제 값을 보이고, 값 없이 만든 초안 — 설정이 미정일 때 만든
  // 것과 시드 초안(시드는 폭을 쓰지 않는다, ADR-0112 10-14) — 만 지금의 출시 설정 값(미정이면 '미정')을
  // 보인다. 검수 제출부터는 시장에 저장한 값이다. 거래 중·일시 중단 시장은 관리자 한 명이 사유와 함께
  // 바꾸고(#172 14항의 예), 바꾼 값은 그 뒤 들어오는 즉시 거래 주문에만 적용된다.
  adminMarketPriceProtection: '가격 보호 폭',
  adminMarketPriceProtectionTicks: '틱',
  adminMarketPriceProtectionUndecided: '미정',
  adminMarketPriceProtectionChange: '가격 보호 폭 변경',
  adminMarketPriceProtectionChangeTitle: '가격 보호 폭을 바꿉니다',
  adminMarketPriceProtectionChangeBody:
    '바꾼 폭은 바꾼 뒤 들어오는 즉시 거래 주문에만 적용되고, 대기 중인 주문은 그대로입니다. 사유와 이전·이후 값이 이벤트 로그와 감사 기록에 남습니다.',
  adminMarketPriceProtectionCurrent: '지금의 가격 보호 폭',
  adminMarketPriceProtectionNew: '새 가격 보호 폭 (틱)',
  adminMarketPriceProtectionNewHint:
    '1~98틱. 즉시 거래 주문의 한도를 그때의 최우선 반대 호가에서 이 틱 수 안으로 좁힙니다.',
  adminMarketPriceProtectionChanged: '가격 보호 폭을 바꿨습니다.',
  // 운영 설정 (#401, ADR-0222; N07 §4.1 '운영 설정 | 봇 설정 버전·배정 예산·담당자'): 시장 상세에서 이 셋을
  // 한 묶음으로 보인다. 봇 설정 버전과 배정 예산은 아래 운영 유동성 설정의 지금 버전이고, 담당 관리자는
  // 승인 전에 정한다(M15-D14). 담당 관리자 없이 승인된 시장(시드 초안 등)은 #401 뒤의 승인이 승인한
  // 관리자를 담당자로 저장하므로 덧붙임 없이 보이고, 승인 전에는 '정하지 않음'이다. #401(0091) 전에
  // 승인되어 담당자를 저장하지 않은 시장만 마지막 승인자를 담당자로 보이고 '승인한 관리자'라고 덧붙인다
  // (M15-D40, ADR-0222 결정 5).
  adminMarketOperationsTitle: '운영 설정',
  adminMarketOperationsBotVersion: '봇 설정 버전',
  adminMarketOperationsBudget: '배정 예산',
  adminMarketOperationsNone: '등록 전',
  adminMarketAssignedAdminUnset: '정하지 않음',
  adminMarketAssignedAdminApprover: '승인한 관리자',
  // 담당 관리자 변경 (M15-D14 '승인 뒤에는 사유와 함께 재승인 없이 바꾸고'): 초안이 아닌 시장에서 관리자
  // 한 명이 사유와 함께 바꾼다. 승인과 내용 버전은 그대로이고, 사유와 이전·이후 담당자가 감사 기록과
  // 작업 이력에 남는다.
  adminMarketAssignedAdminChange: '담당 관리자 변경',
  adminMarketAssignedAdminChangeTitle: '담당 관리자를 바꿉니다',
  adminMarketAssignedAdminChangeBody:
    '승인은 그대로이고 내용 버전도 오르지 않습니다. 사유와 이전·이후 담당자가 감사 기록과 작업 이력에 남습니다.',
  adminMarketAssignedAdminCurrent: '지금의 담당 관리자',
  adminMarketAssignedAdminNew: '새 담당 관리자',
  adminMarketAssignedAdminChanged: '담당 관리자를 바꿨습니다.',
  errMarketAssignedAdminUnchanged: '지금의 담당 관리자와 같습니다. 다른 관리자를 고르세요.',
  liquidityPresets: '유동성 프리셋',
  liquidityPreset: '프리셋',
  liquidityPresetManage: '프리셋 관리 열기 (새 창)',
  liquidityPresetRefresh: '프리셋 목록 새로고침',
  liquidityPresetKeepValues: '입력값을 유지하고 표준 프리셋 선택',
  liquidityPresetHint:
    '프리셋을 고르면 여섯 값이 바뀝니다. 빈칸은 직접 입력해 주세요. M15 운영 규칙은 별도로 선택합니다.',
  liquidityPresetApply: '선택한 값 다시 채우기',
  liquidityPresetLoading: '프리셋을 불러오고 있습니다.',
  liquidityPresetFailed: '프리셋을 확인하지 못했습니다. 다시 불러온 뒤 저장해 주세요.',
  liquidityPresetStale:
    '선택한 버전을 더 이상 사용할 수 없습니다. 최신 프리셋을 다시 선택해 주세요.',
  liquidityPresetSelect: '프리셋 선택',
  liquidityPresetChanged: '프리셋과 다른 값이 있습니다. 설정 사유에 변경 이유를 적어 주세요.',
  liquidityPresetWarning: '프리셋과 다르게 설정했습니다. 사유를 확인해 주세요.',
  liquidityPresetIntro:
    '시장에 적용한 버전은 그대로 남습니다. 새 버전을 만들거나 프리셋을 보관해도 기존 설정은 바뀌지 않습니다.',
  liquidityPresetStandard: '표준 프리셋은 출시 설정에서 변경합니다.',
  liquidityPresetCreate: '프리셋 만들기',
  liquidityPresetRevise: '새 버전 만들기',
  liquidityPresetArchive: '보관하기',
  liquidityPresetArchived: '보관됨',
  liquidityPresetArchiveHint:
    '보관하면 새 유동성 설정에 선택할 수 없습니다. 이전 버전과 사용 기록은 유지됩니다.',
  liquidityPresetRevisionHint:
    '한 번에 가격 민감도 b 또는 물량 설정 중 한 묶음만 변경하세요. 예산, 최대 손실, 호가 단계, 기본 물량, 안전 간격과 상한은 물량 설정입니다.',
  liquidityPresetMixed: '가격 민감도와 물량을 각각 다른 버전으로 저장해 주세요.',
  liquidityPresetSame: '현재 버전과 값이 같습니다.',
  liquidityPresetName: '프리셋 이름',
  liquidityPresetNameHint: '표준과 이미 사용한 이름을 제외하고 64자 이내로 입력하세요.',
  liquidityPresetNameFormat:
    '이름에는 보이지 않는 문자를 사용할 수 없습니다. 단어 사이는 일반 공백 한 칸만 사용하세요.',
  liquidityPresetNameDuplicate: '이미 사용한 이름입니다. 다른 이름을 입력하세요.',
  liquidityPresetCapsHint:
    '상한은 M15 운영 규칙을 선택한 시장에만 적용됩니다. 위험 증가와 감소는 모두 입력하거나 둘 다 비워 두세요. 시험 공급 상한은 따로 정할 수 있습니다.',
  liquidityPresetCapsError:
    '상한은 1~1,000,000계약으로 입력하세요. 위험 증가와 감소는 함께 설정합니다.',
  liquidityPresetReason: '작업 사유',
  liquidityPresetReasonHint: '프리셋을 만들거나 변경·보관하는 이유를 입력하세요. 기록에 남습니다.',
  liquidityPresetSaved: '프리셋을 저장했습니다.',
  liquidityPresetWriteFailed:
    '저장 결과를 확인하지 못했습니다. 최신 목록과 이름, 입력값을 확인해 주세요.',
  liquidityPresetHistory: '버전과 변경 사유 보기',
  liquidityPresetUnset: '미정',
  marketLiquidityTitle: '운영 유동성 설정',
  marketLiquidityIntro:
    '이 시장의 예산과 호가 설정입니다. 검수자는 개장에 사용할 설정 버전을 함께 확인합니다.',
  marketLiquidityEmpty: '아직 등록하지 않았습니다. 유동성 설정을 등록해야 검수 제출할 수 있습니다.',
  marketLiquidityMissing: '등록된 유동성 설정이 없습니다.',
  marketLiquidityEdit: '설정 등록·변경',
  marketLiquidityDialogTitle: '유동성 설정을 저장합니다',
  marketLiquidityDefaultsHint:
    '처음 불러온 표준값의 상태입니다. 시험값·설계 제안은 운영 승인값이 아닙니다. 비어 있는 값은 직접 입력하고, 여섯 값과 사유를 확인해 저장해 주세요. 저장 전에는 시장에 반영되지 않습니다.',
  marketLiquidityDefaultsLoading: '표준값을 불러오고 있습니다.',
  marketLiquidityDefaultsFailed:
    '표준값을 불러오지 못했습니다. 다시 조회하거나 여섯 값을 직접 입력할 수 있습니다.',
  marketLiquidityDefaultsManual: '표준값 없이 직접 입력',
  marketLiquidityDialogBody:
    '여섯 값을 모두 확인해 주세요. 저장할 때마다 새 버전과 작업자·시각·사유가 남습니다.',
  marketLiquiditySaved: '유동성 설정을 저장했습니다.',
  marketLiquidityBudget: '배정 예산 A (Coin)',
  marketLiquidityMaxLoss: '최대 손실 L (Coin)',
  marketLiquidityB: '유동성 b (계약)',
  marketLiquidityLevels: '호가 단계 (방향별 가격대 수)',
  marketLiquidityQuantity: '기본 물량 (방향별 계약 수)',
  marketLiquiditySafety: '안전 간격 (틱)',
  marketLiquidityBudgetHint: '시장에 배정할 예산입니다. 최대 손실 L 이상이어야 합니다.',
  marketLiquidityMaxLossHint: '운영 손실 한도입니다. 0보다 크고 배정 예산 A 이하여야 합니다.',
  marketLiquidityBHint: '호가 곡선의 움직임을 조절합니다. b 자체가 봇의 손실을 보장하지 않습니다.',
  marketLiquidityLevelsHint:
    'YES·NO 매수 방향별 가격대 수의 상한입니다. M15 공급 상한이 모두 적용되면 가격대 수를 제한하지 않습니다.',
  marketLiquidityQuantityHint:
    '각 방향의 전체 계약 수를 제한합니다. M15 공급 상한이 모두 적용되면 위험 증가 계약에만 이 제한을 둡니다.',
  marketLiquiditySafetyHint: '가격을 틱 단위로 내림한 뒤 더 낮추는 간격입니다.',
  marketLiquidityReference: '개장 기준 50% · 고정',
  marketLiquidityReferenceHint:
    '호가 계산의 시작 기준이며, 체결된 시장가격이나 결과 예측을 뜻하지 않습니다.',
  marketLiquidityCurrentVersion: '현재 설정 버전',
  marketLiquidityVersion: '설정 버전',
  marketLiquidityOpenedVersion: '개장 때의 설정 버전',
  marketLiquidityHistory: '설정 변경 기록',
  marketLiquidityReason: '설정 사유',
  // 시드 개장 예정 시장(ADR-0210)은 서버가 거절한다. 검수 중·개장 예정은 #404(M15-D10)부터 바꿀 수 있다.
  marketLiquidityLocked:
    '시드가 공개한 개장 예정 시장은 설정을 바꿀 수 없습니다. 초안으로 되돌려 고쳐 주세요.',
  // 개장 예정 시장의 유동성 설정 저장(#404, M15-D10): 봇 설정·배정 예산이 바뀌면 승인이 해제된다.
  marketLiquidityScheduledNote:
    '승인된 시장입니다. 설정을 저장하면 승인이 해제되어 검수 중으로 돌아가고, 다시 승인받아야 열립니다.',
  marketLiquidityOpenedLocked:
    '이 카드는 조회 전용입니다. 거래 중이거나 일시 중지된 시장의 설정은 마켓메이커 운영에서 변경할 수 있습니다.',
  marketLiquidityStale:
    '설정 버전이나 시장 상태가 바뀌었습니다. 창을 닫고 최신 내용을 확인한 뒤 다시 열어 주세요.',
  marketLiquidityUnchanged: '지금의 설정과 같습니다.',
  // #410 (ADR-0232; ADR-0215 I-13): the liquidity version's 'M15 운영 규칙' 표시.
  marketLiquidityM15Rules: 'M15 운영 규칙',
  marketLiquidityM15RulesOn: '적용',
  marketLiquidityM15RulesOff: '적용 안 함',
  marketLiquidityM15RulesChoice: 'M15 운영 규칙 적용',
  marketLiquidityM15RulesHint:
    '고르면 이 설정 버전으로 여는 시장의 봇과 실시간 처리에 M15 운영 규칙을 적용합니다. 개장한 뒤에는 이 선택이 유지됩니다. 상한은 마켓메이커 운영에서 변경할 수 있습니다.',
  // #411 (ADR-0235): the version's 공급 상한, recorded from the two standard values at the save.
  marketLiquiditySupplyCaps: '공급 상한',
  marketLiquiditySupplyCapsValue:
    'YES·NO 쪽마다 위험 증가 {increase}계약 · 위험 감소 {decrease}계약, 호가 단계 제한 없음',
  marketLiquiditySupplyCapsNone: '없음 — 지금의 호가 계획(호가 단계·기본 물량)',
  // The bot's risk-increasing supply is min(cap, 기본 물량): named when the 기본 물량 is smaller.
  marketLiquiditySupplyCapsBaseBound: '(위험 증가는 기본 물량까지 — 적힌 상한 {cap}계약)',
  marketLiquiditySupplyCapsHint:
    'M15 운영 규칙을 선택하면 프리셋의 위험 증가·감소 상한이 적용됩니다. 상한이 없으면 호가 단계와 기본 물량을 따릅니다.',
  marketLiquidityTrialCap: '시험 공급 상한',
  marketLiquidityTrialCapValue: '승인 1회당 {qty}계약',
  marketLiquidityTrialCapNone: '미정 · 시험 공급 승인 불가',
  marketLiquidityTrialCapHint:
    '시험 공급 상한도 선택한 프리셋에서 가져옵니다. 승인 1회당 위험을 늘리는 방향의 누적 체결량과 남은 주문량을 합쳐 제한합니다. 저장할 때 미정이면 이 버전으로는 보호·장애 뒤 시험 공급을 승인할 수 없습니다.',
  errMarketLiquidityCoin: '0보다 큰 정수 Coin을 입력해 주세요.',
  errMarketLiquidityMaxLoss: '배정 예산 A 이하의 양의 정수 Coin을 입력해 주세요.',
  errMarketLiquidityB: '허용 범위의 양수를 입력해 주세요.',
  errMarketLiquidityPositiveInteger: '허용 범위의 양의 정수를 입력해 주세요.',
  errMarketLiquiditySafety: '허용 범위의 0 이상 정수 틱을 입력해 주세요.',
  errPriceProtectionTicks: '1~98 사이의 정수를 입력해 주세요.',
  errPriceProtectionUnchanged: '지금의 가격 보호 폭과 같습니다.',
  // 관리자 상세의 판정 지연 줄(#173 11항): 사용자 화면이 '판정 지연'으로 보이는 시장이다. 상태 배지는
  // 관리자의 상태 라벨 그대로다.
  adminMarketJudgementDelayed: '판정 지연',
  adminMarketJudgementDelayedNote:
    '예정 판정 시각이 지났습니다. 사용자 화면에는 판정 지연으로 보입니다.',
  // 잠정 결과의 판정 지연(#175, 오너 답 2026-11-03): 이의 기한이 지났는데 판정 이의가 잡아 둔 시장, 그리고
  // 승인을 기다리는 판정 정정이 잡아 둔 시장(#176, 결정 3 '#176 정정 대기').
  adminMarketDisputeDelayedNote:
    '이의 기한이 지났지만 처리하지 않았거나 수용한 판정 이의가 있어 확정되지 않았습니다. 사용자 화면에는 판정 지연으로 보입니다.',
  adminMarketCorrectionDelayedNote:
    '이의 기한이 지났지만 승인을 기다리는 판정 정정이 있어 확정되지 않았습니다. 사용자 화면에는 판정 지연으로 보입니다.',
  adminMarketCategory: '카테고리',
  adminMarketCategoryPlaceholder: '카테고리 선택',
  // 태그 (#17, ADR-0093 결정 2 #172 2항): 카테고리 다음 칸. 이름을 치고 Enter나 넣기로 넣고(쉼표로 나눈
  // 목록은 한 번에), 칩의 빼기로 뺀다. 넣은 순서가 상세의 순서다. 대소문자·띄어쓰기만 다른 이름은 같은
  // 태그이고, 이미 있는 태그는 처음 만든 표기로 붙는다(#17 구현의 선택 10). 초안은 없어도 저장된다.
  adminMarketTags: '태그',
  adminMarketTagsPlaceholder: '태그 이름',
  adminMarketTagAdd: '넣기',
  adminMarketTagRemove: '빼기',
  adminMarketTagsHint:
    '검수를 제출하려면 1~5개가 있어야 합니다. Enter나 넣기로 넣고, 쉼표로 나눈 목록은 한 번에 들어갑니다. 대소문자만 다른 이름은 같은 태그입니다.',
  // 개설 항목 검사 (#17): 초안을 검수 제출하기 전에 채울 항목의 이름. 초안 상세의 안내(빠진 것이 없으면
  // 안내도 없다)와 검수 제출·승인을 거절한 알림이 같은 이름을 OPEN_ITEMS 순서로 ' · '로 잇는다. 초안이
  // 아닌 시장에는 안내가 없다(검사는 초안을 떠날 때의 것이고, 승인은 같은 검사를 다시 한다, #78). 규칙
  // 항목의 이름은 #23(ADR-0097)의 것이고, '정산'은 Coin 지급의 말이라(ADR-0052) 쓰지 않는다. 시각 항목과
  // 시각 순서·선행 마감은 #22(ADR-0098)의 것이고, 뒤의 둘은 #78 체크리스트의 줄 이름이다(ADR-0093 결정 2
  // #172 4항). 발표 예정 시각은 개설 항목이 아니지만(없음일 수 있다) 규칙 수정 기록이 같은 이름으로 짚는다.
  openItemTitle: '질문',
  openItemDescription: '배경',
  // 배경 근거 링크 (#401, ADR-0222; N07 §4.1 '배경 | 확인된 사실 위주 2~4문장, 근거 링크 포함').
  openItemBackgroundLinks: '배경 근거 링크',
  openItemYesExplanation: 'YES 쉬운 설명',
  openItemNoExplanation: 'NO 쉬운 설명',
  openItemYesCondition: 'YES 조건',
  openItemNoCondition: 'NO 조건',
  openItemEventDeadline: '사건 기한',
  openItemPrimarySource: '1차 출처',
  openItemFallbackSources: '대체 출처',
  openItemFallbackCondition: '전환 조건',
  openItemJudgementAsOf: '판정 기준 시점',
  openItemLongDelayDays: '장기 지연 기한',
  openItemDelayHandling: '취소·연기·자료 미발표 처리',
  openItemScheduledOpenAt: '예정 개장 시각',
  openItemCloseAt: '거래 마감 시각',
  openItemScheduledAnnouncementAt: '발표 예정 시각',
  openItemScheduledJudgementAt: '예정 판정 시각',
  openItemJudgementTimeZone: '판정 기준 시간대',
  openItemTimeOrder: '시각 순서',
  openItemLeadClose: '선행 마감',
  openItemCategory: '카테고리',
  openItemTags: '태그 1~5개',
  // 가격 보호 폭(#119, ADR-0112): 즉시 거래 주문의 한도를 좁히는 틱 수. 시장을 만들 때 출시 설정의 표준값을
  // 옮겨 담고 검수 제출이 저장하므로, 폼에서 채우는 항목이 아니라 출시 설정이 정해져야 채워진다.
  openItemPriceProtection: '가격 보호 폭',
  openItemLiquidity: '봇 예산·유동성 설정 버전',
  // 담당 관리자 (#401, ADR-0222; M15-D14 '시장마다 담당 관리자 1명을 승인 전 필수로 지정'). 관리자 폼으로
  // 만든 초안만 묻는다(M15-D40). 시드 초안과 이미 있는 시장은 승인한 관리자가 담당자가 된다.
  openItemAssignedAdmin: '담당 관리자',
  openItemRuleLiquidity: '운영 유동성 설정을 등록한 뒤 검수 제출해 주세요',
  // 초안 상세의 안내는 시각 순서·선행 마감마다 어긋난 것을 한 줄씩 덧붙인다('시각 순서: …', 분 단위).
  // 선행 마감은 앞뒤 조각 사이에 간격의 분 수가 들어간다.
  openItemRuleOpenBeforeClose: '예정 개장 시각이 거래 마감 시각과 같거나 늦습니다',
  openItemRuleCloseByJudgement: '거래 마감 시각이 예정 판정 시각보다 늦습니다',
  openItemRuleDeadlineByJudgement: '사건 기한이 예정 판정 시각보다 늦습니다',
  openItemRuleLeadCloseBefore: '거래 마감 시각이 발표 예정 시각보다',
  openItemRuleLeadCloseTail: '분 이상 앞서지 않습니다',
  openItemRuleLeadCloseUndecided:
    '간격(출시 설정)이 미정이라 발표 예정 시각이 있는 시장은 검수 제출할 수 없습니다',
  // 가격 보호 폭이 빠진 초안의 안내 한 줄('가격 보호 폭: …').
  openItemRulePriceProtectionUndecided: '표준값(출시 설정)이 미정이라 검수 제출할 수 없습니다',
  // 시각 순서·선행 마감은 채우는 것이 아니라 고치는 것이라 '채우거나 고칠'이다(#22). 검수 제출(#78)이 이
  // 검사를 받고, 승인이 다시 본다. 개장(#21)은 다시 보지 않는다(ADR-0093 결정 2 #172 1항).
  adminMarketOpenItems: '검수 제출 전에 채우거나 고칠 항목',
  adminMarketImageUrl: '이미지 URL',
  adminMarketImageUrlPlaceholder: 'https://',
  // 목록의 마감 줄·개장 기록(opened)의 마감(closeAt)과 마감 기록(closed)의 실제로 닫은
  // 시각(closedAt)에 쓰는 짧은 이름. 시각 묶음의 칸 이름(adminMarketCloseAt)과는 다른 자리다(#22).
  adminMarketCloseAtShort: '마감 시각',
  adminMarketSlug: '슬러그 (비우면 자동 생성)',
  adminMarketEdit: '수정',
  adminMarketSaved: '시장을 저장했습니다.',
  // 개장 예정 시장의 내용을 고쳐 승인이 해제된 저장(#404, M15-D10).
  adminMarketSavedReleased: '시장을 저장했습니다. 승인이 해제되어 검수 중으로 돌아갔습니다.',
  adminMarketNoChanges: '바뀐 내용이 없습니다.',
  adminMarketEditLocked: '이 상태에서는 수정할 수 없습니다.',
  // 거래 중인 시장의 수정 칸 (#80, ADR-0101; ADR-0093 결정 2 #172 14항): 규칙 버전에 드는 항목(질문·규칙
  // 항목·시각)은 칸이 그대로 보이되 꺼지고, 다른 관리자가 승인한 보충으로만 바뀐다. 카테고리·태그·이미지는
  // 기록과 함께 바로 고친다.
  adminMarketEditSupplementOnly: '개장 뒤 질문·배경·규칙 항목·시각은 보충으로만 바꿉니다.',
  // 규칙 버전 없이 열린 시장(#80 전에 연 시장, ADR-0101 9-2)의 같은 자리: 보충할 기준 버전이 없어 그 칸들은
  // 거래 마감까지 그대로다. 보충으로 보내지 않는다.
  adminMarketEditNoVersion:
    '규칙 버전 없이 열린 시장이라 질문·배경·규칙 항목·시각은 거래 마감까지 바꿀 수 없습니다.',
  adminMarketEditOpenTitle: '거래 중인 시장을 수정합니다',
  adminMarketEditOpenBody:
    '이미 거래가 진행 중인 시장입니다. 카테고리·태그·이미지를 바꾸면 공개 화면에 바로 보입니다. 규칙은 바뀌지 않습니다. 계속할까요?',
  // 거래 일시 중단 중인 시장도 개장 뒤라 같은 칸을 같은 기록과 함께 고친다(#114, ADR-0093 결정 2 #172 14항:
  // '일시 중단 중을 포함해'). 관리자 한 명의 마감은 #114가 없앴다: 일찍 끝내는 길은 일시 중단 뒤 다른
  // 관리자가 승인한 조기 마감이다(adminMarketPause…).
  adminMarketEditPausedTitle: '거래 일시 중단 중인 시장을 수정합니다',
  adminMarketEditPausedBody:
    '거래가 일시 중단된 시장입니다. 카테고리·태그·이미지를 바꾸면 공개 화면에 바로 보입니다. 규칙은 바뀌지 않습니다. 계속할까요?',
  // 개설 검수 (#78, ADR-0099; ADR-0093 결정 2 #172 4·6항, 결정 3 '#78 수정 기록의 사유'): 초안을 검수
  // 제출하면 검수 중이 되고(검수 중에도 고칠 수 있고 고칠 때마다 새 내용 버전 — #404, ADR-0226), 관리자
  // 한 명이 체크리스트를 모두 확인하고 승인하면 개장 예정, 반려하면 초안이다. 만든 관리자·내용을 수정한 관리자·제출한 관리자도
  // 승인·반려한다(ADR-0219, N07 §4.3 '관리자 3인 중 1인 승인' — #172 5항의 제외는 끝났다). 되돌리기와 예정
  // 개장 시각 변경은 어느 관리자나 사유와 함께 한다(6항). 검수 중·개장 예정의 라벨은 상태 배지
  // (marketStatus…)의 것이다.
  adminMarketReview: '검수',
  adminMarketReviewSubmit: '검수 제출',
  adminMarketReviewSubmitted:
    '검수를 제출했습니다. 제출한 관리자를 포함해 관리자 누구나 승인하거나 반려할 수 있습니다.',
  adminMarketReviewPendingBy: '제출한 관리자',
  adminMarketReviewPendingAt: '제출 시각',
  // 검수 중에도 고칠 수 있고 고칠 때마다 새 내용 버전이 된다(#404, M15-D10). 승인은 최신 버전을 지목한다.
  adminMarketReviewPendingNote:
    '검수 중에도 내용을 고칠 수 있습니다. 고칠 때마다 새 내용 버전이 되고, 승인은 최신 버전으로 합니다.',
  // 개장 예정 (#21, ADR-0100; ADR-0093 결정 1 #173 1항): 예정 개장 시각에 워커가 연다. 그 전에 거래 마감
  // 시각이 지나면 열지 않고 개장 예정에 머문다. 관리자가 초안으로 되돌려 시각을 고친다(#172 6항). 이 경고는
  // 브라우저의 시계로 고른다(서버는 그 시장을 열지 않고, 되돌리기만 받는다). 담당 관리자도 새 검수 없이
  // 사유와 함께 바뀐다('운영 설정' 카드 — #401, ADR-0222).
  // #404(M15-D10): 내용(질문·규칙 항목·시각)과 봇 설정·배정 예산을 고치면 승인이 해제되어 검수 중으로
  // 돌아간다. 카테고리·태그·이미지는 승인을 그대로 둔다.
  adminMarketReviewScheduledNote:
    '승인된 시장입니다. 예정 개장 시각에 자동으로 열립니다. 예정 개장 시각과 담당 관리자는 새 검수 없이 사유와 함께 바꿉니다. 내용이나 유동성 설정을 고치면 승인이 해제되어 다시 검수합니다.',
  adminMarketReviewCloseLapsed:
    '거래 마감 시각이 지나 이 시장은 열리지 않습니다. 초안으로 되돌려 시각을 고친 뒤 다시 검수 제출하세요.',
  // 공개 직전 재확인과 공개 보류 (#406, ADR-0228; N07 §4.4 '준비가 안 된 시장은 ‘공개 보류’ 상태로 두고
  // 사유를 표시한다', M15-D12): '공개 보류'는 새 상태가 아니라 개장 시각이 됐는데 열지 못한 개장 예정
  // 시장의 표시다. 사유는 관리자에게만 보이고 회원에게는 '개장 예정' 그대로다. 사유는 개장 시도 기록(봇 칸의
  // '마지막 개장 처리')이 남긴 것이고, 다음 개장 스캔(1분마다)이 다시 확인한다. 담보·예산 부족은 어떤
  // 사유로도 풀리지 않고(M15-D9, §9), 부족이 풀리면 다음 스캔에 열린다. 관리자가 거는 보류는 '결과 선공개
  // 의심' 하나이고 관리자 1인이 사유와 함께 걸고 1인이 사유와 함께 푼다(M15-D12).
  adminOpenHoldPrefix: '공개 보류:',
  // 안내는 사유에 따라 고른다(`openHoldNote`): 개장 예정인 채로는 풀리지 않는 사유(거래 마감 지남·승인
  // 버전 불일치·날짜·선행 마감·유동성 설정 없음·봇 배정 승인 확인 안 됨)가 있으면 되돌리기 안내,
  // 이슈 재검토와 누적 손실 예산은 각각의 안내, 나머지는 다음 스캔 안내. 기한 뒤 아직 시도가 없으면
  // 재확인에서 열지 못했다고 하지 않는다.
  adminOpenHoldNote:
    '예정 개장 시각이 됐지만 공개 직전 재확인에서 열지 못했습니다. 회원에게는 개장 예정으로 보입니다. 사유가 풀리면 다음 개장 스캔(1분마다)에 자동으로 열립니다. 담보·예산 부족은 사유로 풀 수 없습니다.',
  adminOpenHoldUncheckedNote:
    '예정 개장 시각이 됐지만 이 사유로 열리지 않습니다. 회원에게는 개장 예정으로 보입니다. 사유가 풀리면 다음 개장 스캔(1분마다)에 자동으로 열립니다.',
  adminOpenHoldRevertNote:
    '예정 개장 시각이 됐지만 이 사유로 열리지 않습니다. 개장 예정인 채로는 풀리지 않으니 초안으로 되돌려 고친 뒤 다시 검수 제출하세요. 열지 않을 시장이면 취소합니다. 회원에게는 개장 예정으로 보입니다.',
  adminOpenHoldIssueReviewNote:
    '자동 생성한 질문의 최신 근거와 이슈 단계를 다시 확인하세요. 결과가 이미 알려졌거나 같은 질문이 거래 중이면 열 수 없습니다. 회원에게는 개장 예정으로 보입니다.',
  adminOpenHoldLossBudgetNote:
    '베타 누적 운영 손실이 예산에 도달해 새 시장의 봇 자금 배정을 중단했습니다. 예약 위험이 줄어도 자동으로 재개되지 않습니다. 관리자가 검토한 뒤 출시 설정에서 중단 당시 예산과 현재 손실 합계보다 큰 금액으로 예산을 늘려야 합니다. 회원에게는 개장 예정으로 보입니다.',
  // 확인 대기(`not_checked`, ADR-0228 I-12): 예정 개장 시각이 되고(또는 마지막 확인 뒤) 5분이 넘도록
  // 막는 사유도 없고 열리지도 않은 시장 — 워커가 닿지 않았다. 5분 안의 시장(즉시 승인, 보류를 푼 직후)은
  // 공개 보류가 아니다.
  adminOpenHoldNotCheckedNote:
    '예정 개장 시각이 지나고 5분이 넘도록 개장 처리(개장 작업과 1분마다의 개장 스캔)가 이 시장을 확인하지 않았습니다. 워커가 돌고 있는지 확인하세요. 회원에게는 개장 예정으로 보입니다.',
  adminOpenHoldCheckedAt: '마지막 확인',
  adminOpenHoldNotChecked: '아직 확인 전',
  adminOpenHoldRecheckVersion: '재확인 규칙',
  adminOpenHoldRecheckVersionName: 'v',
  adminOpenHoldRecheckVersionLegacy: '재확인 도입 전 기록',
  adminOpenHoldRequired: '필요 금액',
  adminOpenHoldAvailable: '금고 잔액',
  openHoldClosePassed: '거래 마감 시각 지남',
  openHoldNotChecked: '확인 대기',
  openHoldLedgerHold: '원장 보류',
  openHoldApprovedVersionMismatch: '승인 버전 불일치',
  openHoldKnownResultByDate: '결과 선공개(사건 기한·발표 시각 경과)',
  openHoldLeadCloseShort: '선행 마감 부족',
  openHoldKnownResultHold: '결과 선공개 의심',
  openHoldIssueReviewRequired: '이슈 재검토 필요',
  openHoldLiquidityMissing: '유동성 설정 없음',
  openHoldRiskSettingsMissing: '봇 위험 단계 설정 미정',
  openHoldRiskSettingsInvalid: '봇 위험 단계 설정 오류',
  openHoldMarketMakerApprovalMissing: '봇 배정 승인 확인 안 됨',
  openHoldMissingMarketMaker: '운영 마켓메이커 계정 없음',
  openHoldMarketMakerFundsInconsistent: '봇 자금 불일치',
  openHoldMarketCountLimit: '시장 수 한도',
  openHoldAllocationLimit: '배정 총액 한도',
  openHoldLossBudget: '누적 손실 예산에 따른 신규 배정 중단',
  openHoldTreasuryMissing: '금고 준비 안 됨',
  openHoldTreasuryInsufficient: '담보·예산 부족',
  openHoldTreasuryInconsistent: '금고 불일치',
  openHoldExecutionFailed: '개장 처리 실패',
  // '결과 선공개 의심' 보류(M15-D12): 검수 중·개장 예정에서 관리자 1인이 사유와 함께 걸고, 개장 전 어느
  // 상태에서든 관리자 1인이(건 관리자도) 사유와 함께 푼다. 초안으로 되돌려도 남는다(ADR-0228 I-4).
  adminKnownResultHoldActive: '결과 선공개 의심 보류 중',
  adminKnownResultHoldBy: '건 관리자',
  adminKnownResultHoldAt: '건 시각',
  adminKnownResultHoldNote:
    '이 보류가 있는 동안 시장은 열리지 않습니다. 관리자 한 명이 사유와 함께 풉니다. 초안으로 되돌려도 남습니다.',
  adminKnownResultHoldSet: '결과 선공개 의심 보류',
  adminKnownResultHoldSetTitle: '결과 선공개 의심으로 공개를 보류합니다',
  adminKnownResultHoldSetBody:
    '결과가 이미 알려졌을 수 있으면 사유와 함께 공개를 보류합니다. 보류가 풀릴 때까지 예정 개장 시각이 와도 열리지 않고, 회원에게는 개장 예정으로 보입니다.',
  adminKnownResultHoldSetDone: '결과 선공개 의심 보류를 걸었습니다.',
  adminKnownResultHoldRelease: '보류 해제',
  adminKnownResultHoldReleaseTitle: '결과 선공개 의심 보류를 풉니다',
  adminKnownResultHoldReleaseBody:
    '이 보류만 풉니다. 담보·예산 부족 같은 다른 공개 보류 사유는 사유로 풀리지 않습니다. 남은 사유가 없으면 다음 개장 스캔에 열립니다.',
  adminKnownResultHoldReleased: '결과 선공개 의심 보류를 풀었습니다.',
  errKnownResultHoldActive: '이미 결과 선공개 의심 보류가 걸려 있습니다.',
  errKnownResultHoldNotActive: '걸려 있는 결과 선공개 의심 보류가 없습니다.',
  // 해제 창은 열 때 보던 보류만 푼다. 서버가 거절하거나 다시 읽은 상세의 보류가 창의 보류가 아니면
  // 확인 단추가 꺼진다 — 창을 닫고 지금의 보류를 확인한 뒤 다시 연다(#406 리뷰).
  errKnownResultHoldChanged:
    '창을 연 뒤 다른 관리자가 보류를 풀고 새 결과 선공개 의심 보류를 걸었습니다. 창을 닫고 새 보류의 사유를 확인한 뒤 다시 여세요.',
  adminKnownResultHoldMoved:
    '이 창을 연 뒤 결과 선공개 의심 보류가 바뀌었습니다. 창을 닫고 지금의 보류를 확인한 뒤 다시 여세요.',
  adminKnownResultHoldReleaseTarget: '풀 보류의 사유',
  // 공개 준비 경고(M15-D14 '담당자가 관리자 권한을 잃으면 공개 준비 경고'): 개장 전 시장의 담당 관리자
  // (저장된 담당자, 또는 0091 전에 승인된 시장의 승인한 관리자)가 관리자 권한을 잃었다. 경고일 뿐 개장을
  // 막지 않는다(ADR-0228 I-5). '운영 설정'의 담당 관리자 변경으로 푼다.
  adminOpenWarning: '공개 준비 경고',
  openWarningAssignedAdminNotAdmin:
    '담당 관리자가 관리자 권한을 잃었습니다. 운영 설정에서 담당 관리자를 바꿔 주세요.',
  // 시드 개장 예정 (ADR-0210): ADR-0227 전의 시드가 검수 없이 공개한 개장 예정 시장 — 시드의 개장 예정
  // 목록이 넣은 것과, 아무도 손대지 않아 시드가 개장 예정으로 올린 시드 초안. 검수 기록이 빈 개장 예정으로
  // 알아보고, 위의 개장 예정 안내와 거래 마감 경고 대신 이것을 보인다. 유동성 설정과 예정 개장 시각이 없어
  // 열리지 않고, 거래 마감 시각에 워커가 초안으로 내린다. 서버가 예정 개장 시각 변경을 거절하므로 그 버튼은
  // 없다. 여는 길은 시드 시장 일괄 개장 화면이고(ADR-0213, 오너 요청·답 2026-12-08) 관리자 한 명이 준비하고
  // 승인해도 된다(ADR-0227, ADR-0219). ADR-0227부터 시드는 시장을 초안으로 넣으므로 재초기화 뒤에는 이런
  // 시장이 생기지 않는다(M15-D15). 아래 링크가 그 화면으로 간다.
  adminMarketReviewSeedScheduledNote:
    '시드가 검수 없이 공개한 개장 예정 시장입니다(ADR-0210: 시드의 개장 예정 목록, 또는 아무도 손대지 않은 시드 초안). 유동성 설정과 예정 개장 시각이 없어 이대로는 열리지 않고, 거래 마감 시각이 지나면 자동으로 초안으로 내려갑니다. 시드 시장 일괄 개장 화면에서 준비하고 승인하며, 관리자 한 명이 둘 다 해도 됩니다(ADR-0213, ADR-0227). 지금의 시드는 시장을 초안으로 넣어 이런 시장이 새로 생기지 않습니다(ADR-0227).',
  adminMarketReviewSeedScheduledLink: '시드 시장 일괄 개장으로 가기',
  // 승인 단추와 승인 창의 확인(#404 제목, 추가 기획안 시안의 '승인하고 공개 준비'): 승인하면 개장 예정이 되고
  // 고른 공개 방식대로 열린다(M15-D11). 공개 직전의 재확인은 P13(#406)이다.
  adminMarketReviewApprove: '승인하고 공개 준비',
  adminMarketReviewReject: '반려',
  adminMarketReviewRevert: '초안으로 되돌리기',
  adminMarketReviewReschedule: '예정 개장 시각 변경',
  // 만든·수정한·제출한 관리자의 기록(ADR-0219: 승인·반려를 막지 않는다): 계정마다 한 줄, 해당하는 자리를
  // ' · '로 잇는다. 화면을 보는 관리자는 뒤에 '(나)'가 붙는다.
  adminMarketReviewParties: '작성자와 검수 참여자',
  adminMarketReviewPartiesHint:
    '시장 작성과 수정, 검수 제출 기록입니다. 작성·수정·제출에 참여한 관리자도 승인하거나 반려할 수 있습니다.',
  adminMarketReviewRoleCreator: '작성자',
  adminMarketReviewRoleEditor: '수정한 관리자',
  adminMarketReviewRoleRequester: '제출한 관리자',
  adminMarketReviewViewer: '(나)',
  // 내용 버전 (#399, ADR-0220; N07 §4.3, M15-D10): 질문 내용(§4.1, 담당자 제외)이나 봇 설정·배정 예산이
  // 바뀔 때마다 하나 오른다. 예정 개장 시각·카테고리·태그는 버전을 올리지 않는다. 검수 칸 위의 한 줄
  // — '내용 버전 v3 · 바뀐 항목: 질문 · 거래 마감' — 이다. 승인은 화면이 본 버전이 지금의 버전일 때만 된다.
  adminMarketReviewContentVersion: '내용 버전',
  // 내용 버전의 이름: 'v'와 번호('v3'). 검수 칸의 한 줄과 검수 기록이 쓴다.
  contentVersionName: 'v',
  adminMarketReviewContentVersionFirst: '처음 버전',
  adminMarketReviewContentVersionChanged: '바뀐 항목:',
  // 내용 버전의 항목 가운데 규칙 버전에 없는 하나(#72의 유동성 설정 버전: 봇 설정과 배정 예산 A).
  contentVersionItemLiquidity: '봇 설정·배정 예산',
  // 중복의 도움(#172 4항): YES 조건과 사건 기한이 똑같은, 검수 중부터 판정 확정 전까지의 다른 시장. 자동
  // 판정이 아니고 검수자가 판단한다.
  adminMarketReviewSameCondition: '같은 조건의 진행 중인 시장',
  adminMarketReviewSameConditionHint:
    'YES 조건과 사건 기한이 모두 같고, 검수 중부터 판정 확정 전까지인 다른 시장입니다. 중복인지는 검수자가 판단합니다.',
  adminMarketReviewSameConditionEmpty: '같은 조건의 진행 중인 시장이 없습니다.',
  // 검수 체크리스트(#172 4항, MARKET_REVIEW_CHECKLIST의 순서): 항목마다 이름과 확인할 것 한 줄. #402부터
  // (ADR-0224, M15-D9) 의미 판단 항목 셋 — 결과 선공개·모호성·독립성 — 만 남고, 필수 항목·시각 순서·선행
  // 마감은 자동 검증이 본다. 여덟 이름은 그대로다: 반려 사유의 목록(이 이름들과 '기타')과 #402 전 승인의
  // 검수 기록이 읽는다.
  adminMarketReviewChecklist: '검수 체크리스트',
  adminMarketReviewChecklistHint: '모든 항목을 확인해야 승인할 수 있습니다.',
  reviewCheckKnownResult: '결과가 이미 알려진 질문',
  // #402 전 '시각 순서'·'선행 마감' 항목이 검수자에게 맡긴 판단(ADR-0098의 #172 12·13항)은 결과 선공개 항목이
  // 묻는다 — 순서와 간격 자체는 자동 검증의 오류다(ADR-0224 I-14).
  reviewCheckKnownResultHint:
    "결과가 이미 정해졌거나 알려진 사건을 묻고 있지 않은지, 거래 중에 결과가 알려지지 않는지 — 발표 일정이 없으면 '없음'이 맞는지, 경기는 시작 전·선거는 투표 종료 전에 마감하는지, 거래 기간과 시각 사이의 간격이 알맞은지",
  reviewCheckAmbiguity: '모호한 기준',
  reviewCheckAmbiguityHint: 'YES·NO 조건과 출처만으로 누가 판정해도 같은 결과가 나오는지',
  reviewCheckDuplicate: '동일 조건의 중복',
  reviewCheckRequiredItems: '필수 항목',
  reviewCheckTimeOrder: '시각 순서',
  reviewCheckLeadClose: '선행 마감',
  reviewCheckIndependence: '독립 판정',
  reviewCheckIndependenceHint: '다른 시장의 결과를 판정 조건으로 삼지 않는지',
  reviewCheckLiquidity: '봇 예산·유동성 설정',
  reviewRejectOther: '기타',
  // 자동 검증 (#402, ADR-0224; M15-D9·D13, N07 §4.2·§9): 서버가 초안의 내용 버전을 검사한 결과. 질문 검토
  // 화면의 '자동 검증' 카드(#403, ADR-0225)가 위에 한 줄 — '자동 검증: 오류(승인할 수 없음) — 판정 출처
  // URL 누락' — 을, 아래에 검사마다 한 줄(통과·오류·경고와 찾은 것)을 보인다. 오류가 있으면 승인 버튼이
  // 꺼지고 서버도 승인을 거절한다. 경고는 사유를 남기면 승인할 수 있다.
  adminMarketValidation: '자동 검증',
  adminMarketValidationPassed: '통과',
  adminMarketValidationWarnings: '경고(사유를 남기면 승인할 수 있음)',
  adminMarketResultWarnings: '경고(결과 미확정 확인과 근거, 경고 무시 사유 필요)',
  adminMarketValidationErrors: '오류(승인할 수 없음)',
  // 지금 저장된 예정 개장 시각에 견준 '결과 선공개(날짜)' 오류뿐이고 날짜는 아직 지나지 않은 실행(#404,
  // ADR-0226 I-11; M15-D11): 승인할 때 즉시 공개나 더 이른 예약 시각을 고르면 승인할 수 있다.
  adminMarketValidationErrorsOpen:
    '오류(지금의 예정 개장 시각 기준 — 승인할 때 즉시 공개나 더 이른 예약 시각을 고르면 승인할 수 있음)',
  // 오류가 있는 실행의 경고: 오류 뒤에 따로 붙어 경고가 오류로 읽히지 않는다('… / 경고 — …').
  adminMarketValidationAlsoWarnings: '경고',
  validationCheckRequiredItems: '필수 항목 누락',
  validationCheckTimeOrder: '시각 순서 위반',
  validationCheckLeadClose: '선행 마감 위반',
  validationCheckSourceUrl: '판정 출처 URL 누락',
  validationCheckKnownResultByDate: '날짜로 확인되는 결과 선공개',
  validationCheckTitleComparison: '제목의 비교어와 YES 조건 불일치',
  validationCheckExceptionCases: '예외 칸의 취소·연기·자료 미발표 누락',
  validationCheckBackgroundSentences: '배경 작성 기준(2~4문장)',
  validationCheckSourceUnreachable: '출처 링크에 연결할 수 없음',
  validationSourcePreviouslyChecked: '마지막 검사 기록입니다. 승인할 때 다시 확인합니다.',
  validationCheckEvidenceTimeMissing: '근거 자료의 발행 시각 누락',
  validationCheckSimilarMarkets: '유사한 시장이 있음',
  validationCheckScheduleConflict: '시장 일정 충돌',
  validationCheckClaudeTitleMismatch: 'Claude 경고 · 질문과 YES·NO 조건이 어긋날 수 있음',
  validationCheckClaudeAllegationAsFact: 'Claude 경고 · 의혹을 사실로 단정했을 수 있음',
  validationCheckClaudeResultKnown: 'Claude 경고 · 결과가 이미 알려졌을 수 있음',
  validationClaudeRun: 'Claude 검토 번호',
  adminSemanticReview: 'Claude 검토',
  adminSemanticNone: 'Claude 검토 없음',
  adminSemanticPending: 'Claude 검토 중',
  adminSemanticWaitForApproval:
    'Claude 검토 중에는 승인할 수 없습니다. 질문 검토 화면에서 검토 상태를 새로고침하고 결과를 확인한 뒤 다시 승인해 주세요.',
  adminSemanticClear: 'Claude 검토 완료 · 경고 없음',
  adminSemanticWarned: 'Claude 검토 완료 · 경고 있음',
  adminSemanticNewWarnings: 'Claude 검토 결과가 도착했습니다. 아래 경고를 모두 확인해 주세요.',
  adminSemanticRequest: 'Claude 검토 요청',
  adminSemanticRetry: '대기 작업 다시 요청',
  adminSemanticRequestHint:
    '저장된 이 버전만 검토합니다. Claude의 경고는 참고용입니다. 관리자가 근거와 실제 결과를 직접 확인하세요.',
  adminSemanticVetting:
    '아래 항목만 Claude에 전송합니다. 공개된 사실을 다루는지 확인하고 개인정보나 비공개 정보가 있으면 취소하세요.',
  adminSemanticVetted:
    '이 버전의 전송 항목이 공개된 사실만 다루고 일반인의 개인정보, 회원·관리자 정보와 비공개 자료를 포함하지 않음을 확인했습니다.',
  adminSemanticSend: '확인한 버전 전송',
  adminSemanticAccepted: 'Claude 검토를 요청했습니다.',
  adminSemanticChanged: '검토 대상이 바뀌었습니다. 창을 닫고 최신 버전을 다시 확인해 주세요.',
  adminSemanticFailed: '검토 요청을 확인할 수 없습니다. 최신 상태를 다시 확인해 주세요.',
  adminSemanticRefresh: '검토 상태 새로고침',
  adminSemanticMissing: '입력 없음',
  adminSemanticResultUnconfirmed: '공식 자료를 직접 확인했으며 아직 결과가 확정되지 않았습니다.',
  adminSemanticResultReason: '결과 미확정 근거',
  adminSemanticResultHint:
    '확인한 자료와 결과가 아직 확정되지 않았다고 판단한 이유를 적어 주세요. 이미 결과가 확정됐다면 승인할 수 없습니다.',
  errSemanticResult: '결과가 아직 확정되지 않았음을 확인하고 근거를 1~500자로 입력해 주세요.',
  validationSimilarCandidate: '유사 시장 후보',
  validationCloseAfterDeadline: '발표 예정 시각이 없고 거래 마감이 사건 기한보다 늦습니다.',
  validationJudgementBeforeAnnouncement: '예정 판정 시각이 발표 예정 시각보다 이릅니다.',
  // 자동 검증 카드의 검사 한 줄(#403): 통과(adminMarketValidationPassed), 또는 검사의 구분 — M15-D9의
  // 오류·경고 — 과 찾은 것. 찾은 것은 개설 항목·시각 규칙의 이름을 쓰고, 아래는 그 밖의 것의 이름이다.
  validationSeverityError: '오류',
  validationSeverityWarning: '경고',
  // 제목의 비교어 검사가 질문과 YES 조건에서 찾은 비교어('질문: 이상 / YES 조건: 초과').
  validationComparisonOver: '초과',
  validationComparisonAtLeast: '이상',
  validationComparisonUnder: '미만',
  validationComparisonAtMost: '이하',
  // 예외 칸이 적지 않은 경우(M15-D13의 세 경우).
  validationExceptionCancel: '취소',
  validationExceptionPostpone: '연기',
  validationExceptionUnpublished: '자료 미발표',
  // 배경의 문장 수('문장 수 5').
  validationSentenceCount: '문장 수',
  // 검사한 내용 버전과 시각('검사한 버전 v3 · 2026. 12. 12. 오후 3:00'). 초안과 검수 중인 시장은 화면을
  // 읽을 때 지금의 버전을 다시 검사한다(ADR-0224).
  adminMarketValidationRun: '검사한 버전',
  // 개장 예정부터는 검사하지 않는다(ADR-0224: 읽을 때의 검사는 초안과 검수 중인 시장만).
  adminMarketValidationNone: '자동 검증은 초안과 검수 중인 시장만 합니다.',
  // 승인 창의 경고 무시 사유: 경고가 있는 버전만 묻고, 경고와 함께 검수 기록에 남는다.
  adminMarketReviewApprovalWarnings:
    '승인 직전 검사에서 경고가 발견됐습니다. 경고를 확인하고 승인하는 사유를 적어 주세요.',
  adminMarketReviewWarningReason: '경고 무시 사유',
  adminMarketReviewWarningReasonHint:
    '자동 검증의 경고를 확인하고 승인하는 까닭을 적습니다. 경고와 함께 검수 기록에 남습니다.',
  // 검수의 사유: 승인·되돌리기·예정 개장 시각 변경의 사유와 반려의 설명. 1~500자이고 검수 기록에 남는다.
  adminMarketReviewReason: '사유',
  adminMarketReviewReasonHint: '검수 기록에 관리자·시각과 함께 남습니다. 500자까지 쓸 수 있습니다.',
  adminMarketReviewApproveTitle: '검수를 승인합니다',
  // 승인하면 개장 예정이 되고, 고른 공개 방식대로 열린다(#404, M15-D11): 즉시는 다음 개장 확인에서, 예약은
  // 고른 시각에. 알림은 응답의 상태와 공개 방식을 따른다(reviewWriteSuccess).
  // 둘째 문장은 시안의 '승인 후 … 바뀌면 승인이 해제돼요'를 M15-D10의 해제 대상으로 옮긴 것이다(ADR-0226).
  adminMarketReviewApproveBody:
    '승인하면 시장이 개장 예정이 되어 공개 화면에 보이고, 고른 공개 방식대로 자동으로 열립니다. 승인 뒤 질문 내용이나 봇 설정·배정 예산을 바꾸면 승인이 해제되어 다시 검수합니다. 확인한 체크리스트·사유·공개 방식이 검수 기록에 남습니다.',
  adminMarketReviewApproved: '승인했습니다. 시장이 개장 예정이 되었습니다.',
  adminMarketReviewApprovedOpened: '승인해 거래를 열었습니다.',
  adminMarketReviewApprovedImmediate: '승인했습니다. 곧 자동으로 거래가 열립니다.',
  // 공개 방식(#404, M15-D11): 즉시(다음 개장 확인에서 연다) 또는 예약(고른 시각에 연다). 예약 시각은 지금보다
  // 뒤이고, 거래 마감 시각보다 앞서며, 사건 기한·발표 예정 시각보다 앞서야 한다(ADR-0224).
  adminMarketReviewOpenTiming: '공개 방식',
  adminMarketReviewOpenImmediate: '즉시 공개',
  adminMarketReviewOpenImmediateHint: '승인한 뒤 다음 개장 확인(1분 안)에서 거래가 열립니다.',
  adminMarketReviewOpenScheduled: '예약 공개',
  adminMarketReviewOpenScheduledHint:
    '고른 시각에 거래가 열립니다. 지금보다 뒤, 거래 마감 시각보다 앞, 사건 기한·발표 예정 시각보다 앞이어야 합니다.',
  adminMarketReviewOpenAt: '예약 시각 (KST)',
  adminMarketReviewRejectTitle: '검수를 반려합니다',
  adminMarketReviewRejectBody:
    '반려하면 시장이 초안으로 돌아갑니다. 관리자는 이 화면의 검수 기록에서 고른 사유와 설명을 확인할 수 있습니다.',
  adminMarketReviewRejectReason: '반려 사유',
  adminMarketReviewRejectReasonPlaceholder: '사유 고르기',
  adminMarketReviewRejectDescription: '설명',
  adminMarketReviewRejected: '반려했습니다. 시장이 초안으로 돌아갔습니다.',
  adminMarketReviewRevertTitle: '초안으로 되돌립니다',
  // 검수 중에서는 제출한 관리자가 되돌리면 검수 요청이 철회되고, 다른 관리자가 되돌리면 그 사유로 반려된다.
  adminMarketReviewRevertReviewBody:
    '검수를 멈추고 초안으로 돌립니다. 제출한 관리자가 되돌리면 검수 요청이 철회되고, 다른 관리자가 되돌리면 검수 요청이 이 사유로 거절됩니다. 고친 뒤 다시 검수 제출해야 합니다.',
  adminMarketReviewRevertScheduledBody:
    '개장 예정을 거두고 초안으로 돌립니다. 공개 화면에서 내려가고, 고친 뒤 다시 검수 제출해야 합니다.',
  adminMarketReviewReverted: '초안으로 되돌렸습니다.',
  adminMarketReviewRescheduleTitle: '예정 개장 시각을 바꿉니다',
  adminMarketReviewRescheduleBody:
    '새 검수 없이 예정 개장 시각만 바꿉니다. 이전·이후 시각과 사유가 검수 기록에 남습니다.',
  adminMarketReviewRescheduleAt: '새 예정 개장 시각 (KST)',
  // 지금이나 지난 시각으로 바꾸면 같은 요청이 시장을 연다(#21, ADR-0100; ADR-0093 결정 3 '#21 앞당긴 개장').
  adminMarketReviewRescheduleAtHint:
    '거래 마감 시각보다 앞서야 합니다(분 단위). 지금이나 지난 시각으로 바꾸면 바로 열립니다.',
  adminMarketReviewRescheduled: '예정 개장 시각을 바꿨습니다.',
  adminMarketReviewRescheduledOpened: '예정 개장 시각을 바꿔 거래를 열었습니다.',
  // 검수 기록 (AdminMarket.review.log, 최근 것부터): 누가·언제·무엇을, 그리고 사유·반려 사유·체크리스트의
  // 개수·예정 개장 시각의 이전과 이후. 이벤트 로그도 같은 줄 이름을 쓴다.
  adminMarketReviewLog: '검수 기록',
  adminMarketReviewLogEmpty: '검수 기록이 없습니다.',
  reviewLogStatus: '상태',
  reviewLogReason: '사유',
  reviewLogRejectReason: '반려 사유',
  reviewLogDescription: '설명',
  reviewLogChecklist: '체크리스트',
  // '7/7개 항목 확인': 확인한 수와 전체 수 사이에 '/'가 들어간다.
  reviewLogChecklistTail: '개 항목 확인',
  reviewLogOpenBefore: '이전 예정 개장',
  reviewLogOpenAfter: '이후 예정 개장',
  // 검수 제출·승인의 내용 버전(#399, ADR-0220): 제출한 버전, 승인한 버전과 그 앞 승인의 버전, 작성자(버전
  // 1을 쓴 만든 관리자), 그 사이에 바뀐 항목과 그것을 고친 관리자. #399 전의 제출·승인은 버전 1이고 작성자와
  // 바뀐 항목을 적지 않았다. #399 전의 수정이 그 사이에 있으면 바뀐 항목도 기록되지 않아 그 줄이 없다.
  reviewLogSubmittedVersion: '제출 버전',
  reviewLogApprovedVersion: '승인 버전',
  reviewLogSinceVersion: '이전 승인 버전',
  // 승인 해제(#404, M15-D10): 개장 예정에서 내용이나 유동성 설정을 고쳐 승인이 풀린 기록 — 새 버전, 해제된
  // 승인의 버전, 바뀐 항목. 승인의 공개 방식(즉시·예약)도 이 기록에 보인다.
  reviewLogReleasedVersion: '해제된 승인 버전',
  reviewLogNewVersion: '새 버전',
  reviewLogOpenTiming: '공개 방식',
  reviewLogAuthor: '작성자',
  reviewLogChangedItems: '바뀐 항목',
  reviewLogEditors: '고친 관리자',
  // 승인이 넘긴 자동 검증의 경고와 그 사유(#402). #402 전의 승인에는 없다.
  reviewLogWarnings: '넘긴 경고',
  reviewLogWarningReason: '경고 무시 사유',
  reviewLogResultUnconfirmedReason: '결과 미확정 근거',
  reviewLogNone: '없음',
  // 검수 대기 목록 (GET /admin/market-reviews): 검수 중인 시장, 오래 기다린 것부터. 관리자 메뉴 '질문
  // 검토'의 첫째다(#395, ADR-0216). 검수는 관리자 1인이 결정하고 만든·수정한·제출한 관리자도
  // 승인·반려한다(ADR-0219) — 승인·반려는 질문마다의 질문 검토 화면에서 한다(#403, ADR-0225).
  adminMarketReviews: '검수 대기',
  // 긴급·일반 초안의 검토 담당 표시는 공개 담당 관리자와 별개다 (#444).
  adminDraftReviews: '자동 생성 초안 검토',
  adminDraftUrgent: '긴급 대기함',
  adminDraftGeneral: '일반 대기함',
  adminDraftReviewIntro:
    '질문을 열어 검토를 시작하거나 담당을 바꿀 수 있습니다. 긴급 초안은 운영 시간(매일 08:00~23:00)에 {minutes}분 안에 검토를 시작하는 것이 목표입니다. 시간이 지나도 자동으로 공개되지 않습니다.',
  adminDraftReviewClock: '한국 시간(KST)으로 표시합니다. 경과 시간은 마지막 조회 기준입니다.',
  adminDraftReviewEmpty: '검토할 초안이 없습니다.',
  adminDraftReviewRefresh: '검토 상태 새로고침',
  adminDraftReviewPrevious: '이전',
  adminDraftReviewNext: '다음',
  adminDraftReviewPage: '{n}페이지',
  adminDraftReviewEntered: '대기함 등록',
  adminDraftReviewElapsed: '{elapsed} 경과',
  adminDraftReviewStarted: '최초 검토 시작',
  adminDraftReviewTarget: '검토 시작 목표',
  adminDraftReviewOverdue: '시작 목표 시각 지남',
  adminDraftReviewOwner: '검토 담당',
  adminDraftReviewUnclaimed: '담당자 없음',
  adminDraftReviewMe: '나',
  adminDraftReviewStart: '검토 시작',
  adminDraftReviewRelease: '검토 담당 해제',
  adminDraftReviewTransfer: '검토 담당 이관',
  adminDraftReviewPick: '검토를 맡을 관리자',
  adminDraftReviewReasonHint:
    '개인정보 없이 1~500자로 적어 주세요. 변경 사유는 관리자 기록에 남습니다.',
  adminDraftReviewStartDone: '검토를 시작했습니다.',
  adminDraftReviewReleaseDone: '검토 담당을 해제했습니다.',
  adminDraftReviewTransferDone: '검토 담당을 이관했습니다.',
  adminDraftReviewHint:
    '검토 담당은 누가 검토하고 있는지 표시합니다. 담당을 바꿔도 공개 담당 관리자나 수정·승인 권한은 바뀌지 않습니다.',
  adminDraftReviewConflict: '검토 상태가 바뀌었습니다. 최신 담당자를 확인해 주세요.',
  adminDraftReviewGone: '현재 검토 대기함에 없는 초안입니다.',
  adminDraftReviewInvalid: '관리자와 변경 사유를 확인해 주세요.',
  adminDraftReviewReadyLink: '긴급 초안 검토하기',
  adminDraftReviewReminderLink: '미착수 긴급 초안 확인하기',
  adminMarketReviewsIntro:
    '검수 제출된 시장입니다. 오래 기다린 것부터 보입니다. 질문을 누르면 질문 검토 화면이 열리고, 만든·수정한·제출한 관리자를 포함해 관리자 누구나 그 화면에서 승인하거나 반려합니다.',
  // 질문 검토 화면 (#403, ADR-0225; N07 §9 '왼쪽에 사용자 노출 미리보기, 오른쪽에 근거·검증 오류·설정·
  // 승인 버튼'): 질문 검토 영역의 한 시장 화면. 넓은 화면은 두 칸이고, 좁은 화면은 미리보기 다음에 오른쪽
  // 칸들이 차례로 온다. 검수 칸 — 승인·반려·되돌리기·예정 개장 시각 변경과 검수 기록 — 은 시장 상세에서 이
  // 화면으로 옮겼다. 미리보기는 회원 화면의 카드·배경·규칙 구성요소를 그대로 쓴다.
  adminMarketReviewScreenBack: '검수 대기로',
  adminMarketReviewScreenDetail: '시장 상세 보기',
  adminMarketReviewPreview: '사용자 노출 미리보기',
  adminMarketReviewPreviewHint:
    '회원 화면의 카드와 YES·NO 설명, 배경, 규칙을 그대로 보입니다. 개장 전 시장의 카드는 체결 없음으로 보입니다.',
  // 자동 생성에 사용한 근거를 표시한다. 관리자가 배경에 적은 근거 링크는 미리보기의 배경에 있다.
  adminMarketReviewEvidence: '근거',
  adminGeneratedDraft: '자동 생성 초안',
  adminGeneratedRejected: '반려된 초안',
  adminGeneratedDiscarded: '폐기된 초안',
  adminGeneratedRequested: '새 초안 생성 대기',
  adminGeneratedReplaced: '새 초안으로 대체됨',
  adminGeneratedSubmitted: '자동 생성 · 검수 중',
  adminGeneratedApproved: '자동 생성 · 승인됨',
  adminGeneratedEvidenceHint:
    '초안 생성에 사용한 자료입니다. 발행·수집 시각은 한국 시간이며 경과 시간은 이 화면을 조회한 시점 기준입니다.',
  adminGeneratedAge: '{age} 전',
  adminGeneratedNewTags: '초안에서 제안한 새 태그',
  adminGeneratedTagsHint: '새 태그는 승인할 때 만듭니다. 적용할 태그는 운영 설정에서 확인하세요.',
  adminGeneratedTheme: '주제 제안',
  adminGeneratedThemeHint: '주제 연결은 관리자가 직접 결정합니다.',
  adminGeneratedChecks: '초안 생성 당시 자동 검증',
  adminGeneratedLocked: '이 초안은 수정하거나 검수 제출할 수 없습니다.',
  adminGeneratedDiscard: '초안 폐기',
  adminGeneratedRequest: '새 초안 요청',
  adminGeneratedDiscardHint:
    '폐기하면 이 초안을 수정하거나 검수 제출할 수 없습니다. 근거와 기록은 남습니다.',
  adminGeneratedRequestHint:
    '다음에 수집한 자료가 이 이슈의 생성 조건을 충족하면 별도의 새 초안 생성을 한 번 시도합니다. 바로 생성되지 않으며 기존 초안은 수정하거나 검수 제출할 수 없습니다.',
  adminGeneratedReasonHint: '관리자 기록에 남을 사유를 1~500자로 입력해 주세요.',
  adminGeneratedDiscardSaved: '초안을 폐기했습니다.',
  adminGeneratedRequestSaved:
    '새 초안을 요청했습니다. 다음 수집에서 조건을 충족하는 자료를 기다립니다.',
  adminGeneratedStale:
    '초안 상태나 버전이 변경되었습니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.',
  adminGeneratedTagsChanged:
    '이 창을 연 뒤 태그가 바뀌었습니다. 창을 닫고 적용할 태그를 다시 확인해 주세요.',
  adminGeneratedApproveTags: '승인할 태그',
  adminGeneratedApproveTagsHint:
    '승인하면 표시된 태그를 적용하고 아직 등록되지 않은 태그를 새로 만듭니다.',
  adminGeneratedIssueLink: '생성한 질문 검토',
  adminMarketReviewEvidenceEmpty: '이 질문에 모은 근거 자료가 없습니다.',
  adminMarketReviewEvidenceHint: '배경에 적은 근거 링크는 미리보기의 배경에 보입니다.',
  // 시장 상세의 '질문 검토' 칸: 검수 칸이 옮겨 간 질문 검토 화면으로 가는 링크.
  adminMarketReviewScreenCard: '질문 검토',
  adminMarketReviewScreenCardHint:
    '사용자 노출 미리보기, 자동 검증, 운영 설정과 승인·반려·되돌리기, 검수 기록은 질문 검토 화면에 있습니다.',
  adminMarketReviewScreenOpen: '질문 검토 화면 열기',
  adminMarketReviewsEmpty: '검수를 기다리는 시장이 없습니다.',
  adminMarketReviewsColTitle: '질문',
  adminMarketReviewsColCategory: '카테고리',
  adminMarketReviewsColRequestedBy: '제출한 관리자',
  adminMarketReviewsColRequestedAt: '제출 시각',
  adminMarketReviewsColCreatedBy: '작성자',
  adminMarketReviewsColScheduledOpenAt: '예정 개장',
  adminMarketReviewsColCloseAt: '거래 마감',
  // 검수 중·개장 예정인 시장의 수정 칸 안내(#404, M15-D10): 검수 중에는 고칠 때마다 새 버전이 되고,
  // 내용이나 예정 개장 시각을 바꾸면 사유를 남긴다(ADR-0226 I-10; ADR-0093 결정 3 '#78 검수 제출 뒤의
  // 변경에는 사유가 필수'). 개장 예정에서 내용을 고치면 승인이 해제되어 검수 중으로 돌아간다. 시드 개장
  // 예정은 서버가 거절한다.
  adminMarketEditReviewNote:
    '고칠 때마다 새 내용 버전이 되고, 승인은 최신 버전으로 합니다. 내용이나 예정 개장 시각을 바꾸면 저장할 때 사유를 남깁니다.',
  adminMarketEditScheduledNote:
    '내용을 고치면 승인이 해제되어 검수 중으로 돌아갑니다. 카테고리·태그·이미지만 바꾸면 승인은 그대로입니다.',
  adminMarketEditLockedSeed:
    '시드가 공개한 개장 예정 시장은 고칠 수 없습니다. 초안으로 되돌려 고쳐 주세요.',
  adminMarketEditScheduledTitle: '승인된 시장을 수정합니다',
  adminMarketEditScheduledBody:
    '질문·배경·규칙 항목·시각을 바꾸면 승인이 해제되어 검수 중으로 돌아가고, 공개 화면에서 내려가며, 다시 승인받아야 열립니다. 카테고리·태그·이미지만 바꾸면 승인은 그대로입니다. 계속할까요?',
  // 승인된 시장의 수정 사유(#404, ADR-0226 I-10; ADR-0093 결정 3 '검수 제출 뒤의 변경에는 사유가 필수'):
  // 승인을 해제하는 수정은 되돌리기처럼 사유를 남긴다. 해제 기록과 수정 기록에 함께 남는다.
  adminMarketEditScheduledReason: '수정 사유',
  adminMarketEditScheduledReasonHint:
    '검수 기록과 수정 기록에 관리자·시각과 함께 남습니다. 500자까지 쓸 수 있습니다.',
  // 검수 중인 시장의 수정 확인(#404, ADR-0226 I-10; ADR-0093 결정 3 '#78 검수 제출 뒤의 변경에는 사유가
  // 필수', M15-D10 '예정 개장 시각과 담당자는 사유를 남기고'): 내용이나 예정 개장 시각을 바꾸는 저장은
  // 사유를 남긴다. 내용이 바뀌면 새 내용 버전이 되고 기다리는 검수 요청은 그대로다.
  adminMarketEditReviewTitle: '검수 중인 시장을 수정합니다',
  adminMarketEditReviewBody:
    '검수를 제출한 뒤의 변경이라 사유를 남깁니다. 내용을 바꾸면 새 내용 버전이 되고, 승인은 그 버전으로 합니다. 계속할까요?',
  adminMarketEditReviewReasonHint:
    '수정 기록에 관리자·시각과 함께 남습니다. 500자까지 쓸 수 있습니다.',
  // 검수의 거절. 승인할 때 개설 항목 검사를 다시 통과하지 못하면(그 사이 숨긴 카테고리 등) 뒤에 ': '와
  // 항목의 이름(openItem…)이 붙는다. 승인·예정 개장 시각 변경 전에 거래 마감 시각이 지났으면 초안으로
  // 되돌려 고친다(#172 6항).
  errMarketReviewReason: '사유를 1~500자로 입력해 주세요.',
  errMarketReviewRejectReason: '반려 사유를 골라 주세요.',
  errMarketReviewChecklist: '체크리스트의 모든 항목을 확인해 주세요.',
  errMarketReviewWarningReason: '경고 무시 사유를 1~500자로 입력해 주세요.',
  // 승인할 때 서버의 자동 검증이 오류를 찾으면(#402): 뒤에 ': '와 검사의 이름(validationCheck…)이 붙는다.
  errMarketReviewValidation:
    '자동 검증에 오류가 있어 승인할 수 없습니다. 초안으로 되돌려 고쳐 주세요',
  errMarketReviewOpenItems:
    '개설 항목 검사를 통과하지 못해 승인할 수 없습니다. 초안으로 되돌려 고쳐 주세요',
  errMarketReviewCloseAtPassed: '거래 마감 시각이 지났습니다. 초안으로 되돌려 시각을 고쳐 주세요.',
  // 승인·반려 창을 연 뒤 시장이 되돌려져 다시 제출되면 창의 검수 제출은 지난 것이다(Codex 리뷰): 확인이
  // 꺼지고 이 말이 보인다. 서버도 지난 요청의 결정을 거절한다(errApprovalRetracted·errApprovalDecided).
  adminMarketReviewRequestChanged:
    '이 창을 연 뒤 검수 제출이 바뀌었습니다. 창을 닫고 새 제출을 다시 확인해 주세요.',
  // 승인은 화면이 읽은 내용 버전을 보내고, 서버는 지금의 버전이 아니면 거절한다(#399, ADR-0220: '최신 버전이
  // 아님'). 창을 연 뒤 버전이 바뀌면 확인이 꺼지고 앞의 말이, 서버가 거절하면 뒤의 말이 보인다.
  adminMarketReviewVersionChanged:
    '이 창을 연 뒤 내용 버전이 바뀌었습니다. 창을 닫고 바뀐 내용을 다시 확인해 주세요.',
  // 검수 중의 예정 개장 시각 변경은 내용 버전을 올리지 않는다(ADR-0220). 승인 창을 연 뒤 그 시각이 바뀌면
  // 확인이 꺼지고 이 말이 보인다 — 창의 '예약' 처음 값이 옛 시각인 채 승인되지 않게(#404).
  adminMarketReviewOpenMoved:
    '이 창을 연 뒤 예정 개장 시각이 바뀌었습니다. 창을 닫고 바뀐 시각을 확인한 뒤 다시 열어 주세요.',
  errMarketReviewVersionNotLatest:
    '최신 버전이 아니어서 승인하지 못했습니다. 이 화면을 연 뒤 내용이 바뀌었습니다. 바뀐 내용을 확인한 뒤 다시 승인해 주세요.',
  errMarketReviewRescheduleTime: '날짜와 시각을 입력해 주세요.',
  // 공개 방식의 거절(#404, M15-D11): 예정 개장 시각이 없는 시장은 공개 방식을 골라야 하고, 예약 시각은
  // 지금보다 뒤여야 한다.
  errMarketReviewOpenTiming: '공개 방식을 골라 주세요.',
  errMarketReviewOpenNotAhead: '예약 시각은 지금보다 뒤여야 합니다.',
  // 시드 시장 일괄 개장(ADR-0213)으로 준비된 검수 중 시장(#404, ADR-0226 I-9): 준비할 때 정한 봇 설정
  // 버전과 예정 개장 시각은 일괄 승인과 개장이 그대로 쓰므로 바꾸지 않는다. 바꾸려면 초안으로 되돌린다.
  errMarketSeedBatchReview:
    '시드 시장 일괄 개장으로 준비된 검수 중 시장은 봇 설정·배정 예산과 예정 개장 시각을 바꿀 수 없습니다. 초안으로 되돌린 뒤 고쳐 다시 검수 제출해 주세요.',
  errMarketSeedBatchStale:
    '일괄 준비 때 정한 봇 설정 버전과 지금 버전이 달라 승인하지 못했습니다. 초안으로 되돌린 뒤 다시 검수 제출해 주세요.',
  // 검수 중 시장을 고치는 사이 다른 관리자가 승인한 경우(#404, ADR-0226 I-10): 승인을 해제하는 수정은
  // 사유가 있어야 하므로 화면을 새로 읽고 사유와 함께 다시 저장한다.
  errMarketReleaseReason:
    '이 화면을 연 뒤 시장이 승인되었습니다. 화면을 새로 고친 뒤 사유와 함께 저장해 주세요.',
  // 초안을 고치는 사이 다른 관리자가 검수 제출한 경우(#404, ADR-0226 I-10): 검수 제출 뒤의 변경은 사유가
  // 있어야 하므로 화면을 새로 읽고 사유와 함께 다시 저장한다.
  errMarketReviewChangeReason:
    '이 화면을 연 뒤 시장이 검수 제출되었습니다. 화면을 새로 고친 뒤 사유와 함께 저장해 주세요.',
  // 승인된 시장의 예정 개장 시각을 수정 칸으로 보낸 경우(#404, M15-D10·D11): 그 시각은 검수 칸의 '예정
  // 개장 시각 변경'으로 사유와 함께 바꾸고 승인은 그대로다. 화면을 연 뒤 승인된 시장에서 보인다.
  errMarketScheduledOpenWithReason:
    '이 시장은 승인되었습니다. 예정 개장 시각은 검수 칸의 예정 개장 시각 변경에서 사유와 함께 바꿉니다.',
  errMarketReviewRescheduleUnchanged: '지금의 예정 개장 시각과 같습니다.',
  // 예정 개장 시각 변경의 거절(#402, ADR-0224; M15-D9 '날짜로 확인되는 결과 선공개(사건 기한·발표 시각 경과)').
  errMarketReviewRescheduleKnownResult:
    '사건 기한이나 발표 예정 시각이 이미 지났거나 이 예정 개장 시각과 같거나 앞서, 날짜로 확인되는 결과 선공개라 열 수 없습니다. 더 이른 시각을 고르거나 초안으로 되돌려 고쳐 주세요.',
  // 규칙 보충 (#80, ADR-0101; ADR-0093 결정 2 #172 14·15항, 결정 3 '#80 보충의 형태'): 거래 중·거래 일시
  // 중단인 시장의 거래 마감 전에, 관리자가 바꿀 항목의 새 문구와 사유·정산 영향 검토를 적어 요청하고, 요청하지
  // 않은 다른 관리자가 승인하면 바꾼 항목을 고쳐 쓴 전문이 새 규칙 버전이 된다. 보충 문구와 사유는 공개 상세의
  // 규칙 버전 이력에 보이고, 요청·승인한 관리자와 정산 영향 검토는 관리자만 본다. 의미가 바뀌는 변경은
  // 보충으로 받지 않고(반려 사유 '의미 변경') 거래를 일시 중단하고 검토한다(#114: 실질 기준 변경). 한 시장에
  // 기다리는 보충은 하나이고, 반려·철회는 거래 마감 뒤에도 할 수 있다.
  adminMarketSupplement: '규칙 보충',
  adminMarketSupplementIntro:
    '개장 뒤 질문·규칙 항목·시각은 보충으로만 바뀝니다. 요청하지 않은 다른 관리자가 승인하면 새 규칙 버전이 되고, 이전 버전은 그대로 남습니다.',
  adminMarketSupplementVersion: '현재 규칙 버전',
  adminMarketSupplementNoVersion: '규칙 버전 없음',
  // 이슈의 수용 기준 8: 보충 화면은 의미를 바꾸는 변경을 거래 중단 검토로 넘긴다고 밝힌다. 그 길은 이
  // 시장의 거래 일시 중단(#114, 사유 실질 기준 변경)이다.
  adminMarketSupplementBoundary:
    '의미를 바꾸는 변경은 보충으로 받지 않습니다. 거래를 멈추고 검토합니다: 실질 기준 변경을 사유로 거래를 일시 중단하세요.',
  // 이미 일시 중단된 시장은 다시 일시 중단할 수 없고 사유도 바뀌지 않는다: 다음 경로를 요청에서 정한다.
  adminMarketSupplementBoundaryPaused:
    '의미를 바꾸는 변경은 보충으로 받지 않습니다. 이 시장은 거래가 일시 중단되어 있으니 재개·조기 마감 요청에서 다음 경로를 정하세요.',
  // 보충을 요청할 수 없는 까닭(요청 버튼 대신 보인다). 기다리는 보충이 있으면 그 요청이 보인다.
  adminMarketSupplementUnavailableStatus:
    '거래 중이거나 거래 일시 중단인 시장만 보충할 수 있습니다.',
  adminMarketSupplementUnavailableClosed: '거래 마감 시각이 지나 보충할 수 없습니다.',
  adminMarketSupplementUnavailableNone:
    '규칙 버전 없이 열린 시장이라 보충할 수 없습니다. 개장 때 규칙 버전이 생긴 시장만 보충합니다.',
  adminMarketSupplementRequest: '보충 요청',
  adminMarketSupplementFormTitle: '규칙 보충 요청',
  adminMarketSupplementFormHint:
    '바꿀 항목만 고치세요. 고치지 않은 항목은 지금 버전 그대로입니다. 예정 개장·예정 판정 시각은 바꾸지 않고, 거래 마감 시각은 늦추기만 합니다.',
  adminMarketSupplementBase: '기준 버전',
  adminMarketSupplementReason: '보충 사유',
  adminMarketSupplementReasonHint:
    '승인되면 공개 상세의 규칙 버전 이력에 바뀐 문구와 함께 보입니다. 500자까지 쓸 수 있습니다.',
  adminMarketSupplementImpact: '정산 영향 검토',
  // 보충 양식의 규칙 항목 안내(초안의 adminMarketRuleItemsHint 대신): 시장에 있던 항목은 비울 수 없다
  // (RULES_REQUIRED). 비어 있던 항목은 그대로 두어도 된다.
  adminMarketSupplementRuleItemsHint:
    '채워져 있던 항목은 비울 수 없습니다. 비어 있던 항목은 그대로 두어도 됩니다. 대체 출처는 없어도 됩니다.',
  adminMarketSupplementImpactHint:
    '이 보충이 판정과 Coin 지급에 영향을 주지 않는 근거를 적어 주세요. 관리자만 봅니다. 500자까지 쓸 수 있습니다.',
  adminMarketSupplementRequested: '보충을 요청했습니다. 다른 관리자가 승인하거나 반려합니다.',
  // 양식을 연 뒤 규칙 버전이 바뀌면(다른 보충의 승인) 양식의 기준 버전은 지난 것이다: 요청이 꺼지고 이 말이
  // 보인다. 서버도 지난 버전의 요청을 거절한다(errMarketSupplementStale).
  adminMarketSupplementFormStale:
    '이 양식을 연 뒤 규칙 버전이 바뀌었습니다. 닫고 다시 열어 새 버전으로 작성해 주세요.',
  // 양식을 연 뒤 다른 보충이 승인을 기다리게 되면 양식은 쓴 글과 함께 남고 요청이 꺼진다. 거래 마감이 지났거나
  // 거래 중·거래 일시 중단이 아니게 된 때는 요청 버튼 대신 보이는 말(adminMarketSupplementUnavailable…)을 쓴다.
  adminMarketSupplementFormPending:
    '승인을 기다리는 다른 보충이 생겨 지금은 요청할 수 없습니다. 그 보충이 끝난 뒤 다시 요청해 주세요.',
  // 기다리는 보충: 요청한 관리자·요청 시각·기준 버전, 바꾸는 항목마다 지금 문구와 새 문구, 사유와 정산 영향
  // 검토. 요청한 관리자는 승인·반려하지 않고 철회만 한다(APPROVAL_REFUSALS).
  adminMarketSupplementPending: '승인을 기다리는 보충',
  adminMarketSupplementRequestedBy: '요청한 관리자',
  adminMarketSupplementRequestedAt: '요청 시각',
  adminMarketSupplementItems: '바꾸는 항목',
  adminMarketSupplementBefore: '지금',
  adminMarketSupplementAfter: '보충 뒤',
  adminMarketSupplementExcludedRequester:
    '보충을 요청한 관리자는 승인·반려할 수 없습니다. 다른 관리자가 결정합니다. 거두려면 철회하세요.',
  adminMarketSupplementPendingClosed:
    '거래 마감 시각이 지났거나 거래 중·거래 일시 중단이 아니라 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  // 거래 일시 중단 중에는 거래 마감 시각을 바꾸지 않으니(PAUSED_SUPPLEMENT_ITEMS, #172 14항) 그것을 바꾸는
  // 보충은 승인할 수 없다(서버도 'fixed while paused'로 거절한다). 거래가 다시 열리면 승인할 수 있다.
  adminMarketSupplementPendingPaused:
    '거래 일시 중단 중에는 거래 마감 시각을 바꾸는 보충을 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  adminMarketSupplementApprove: '승인',
  adminMarketSupplementReject: '반려',
  adminMarketSupplementRetract: '철회',
  adminMarketSupplementApproveTitle: '보충을 승인합니다',
  adminMarketSupplementApproveBody:
    '승인하면 바꾼 항목을 고쳐 쓴 전문이 새 규칙 버전이 되고 공개 상세에 바로 보입니다. 보충 문구와 사유는 공개되고, 승인 사유와 정산 영향 검토는 관리자만 봅니다.',
  adminMarketSupplementApproveReason: '승인 사유',
  // 승인 사유와 반려의 설명: 1~500자이고 보충 기록에 남는다(관리자만 본다).
  adminMarketSupplementDecisionHint:
    '보충 기록에 관리자·시각과 함께 남습니다. 관리자만 봅니다. 500자까지 쓸 수 있습니다.',
  adminMarketSupplementApproved: '보충을 승인했습니다. 새 규칙 버전이 공개되었습니다.',
  adminMarketSupplementRejectTitle: '보충을 반려합니다',
  // 반려는 시장을 멈추지 않는다: 의미 변경은 그 변경이 거래 중단 검토의 일이라는 사유이고, 거래를 멈추는 길은
  // 거래 일시 중단(#114)이다. 거래 중인 시장에서 의미 변경으로 반려하면 일시 중단 칸이 실질 기준 변경과 반려의
  // 설명을 채운 일시 중단을 권한다(adminMarketPauseOffer).
  adminMarketSupplementRejectBody:
    '반려하면 규칙은 그대로입니다. 의미가 바뀌는 변경이면 의미 변경을 고르세요. 반려는 거래를 멈추지 않습니다. 거래를 멈추고 검토하려면 반려한 뒤 거래 일시 중단에서 실질 기준 변경을 사유로 일시 중단하세요.',
  // 일시 중단된 시장(사유는 바뀌지 않는다)과 거래가 끝난 시장(마감에도 기다리던 요청)의 반려.
  adminMarketSupplementRejectBodyPaused:
    '반려하면 규칙은 그대로입니다. 의미가 바뀌는 변경이면 의미 변경을 고르세요. 반려는 일시 중단을 끝내지 않습니다. 다음 경로는 거래 일시 중단의 재개·조기 마감 요청에서 정합니다.',
  adminMarketSupplementRejectBodyEnded:
    '반려하면 규칙은 그대로입니다. 의미가 바뀌는 변경이면 의미 변경을 고르세요.',
  adminMarketSupplementRejected: '보충을 반려했습니다.',
  adminMarketSupplementRetractTitle: '보충 요청을 철회합니다',
  adminMarketSupplementRetractBody: '철회하면 요청이 끝나고 규칙은 그대로입니다. 계속할까요?',
  adminMarketSupplementRetracted: '보충 요청을 철회했습니다.',
  // 반려 사유의 목록(MARKET_SUPPLEMENT_REJECT_REASONS): 의미 변경은 #172 15항의 거래 중단 검토로 넘긴다.
  supplementRejectMeaningChange: '의미가 바뀌는 변경 — 거래를 멈추고 검토',
  supplementRejectOther: '기타',
  adminMarketSupplementRequestChanged:
    '이 창을 연 뒤 보충 요청이 바뀌었습니다. 창을 닫고 다시 확인해 주세요.',
  // 보충 기록 (AdminMarket.supplement.log, 최근 것부터): 요청마다 상태와 누가·언제, 결정한 관리자·시각·사유,
  // 반려 사유, 철회 시각, 승인이 만든 버전.
  adminMarketSupplementLog: '보충 기록',
  adminMarketSupplementLogEmpty: '보충 기록이 없습니다.',
  supplementStatusPending: '대기',
  supplementStatusApproved: '승인',
  supplementStatusRejected: '반려',
  supplementStatusRetracted: '철회',
  supplementLogDecidedBy: '결정한 관리자',
  supplementLogDecidedAt: '결정 시각',
  supplementLogDecisionReason: '결정 사유',
  supplementLogRejectReason: '반려 사유',
  supplementLogRetractedAt: '철회 시각',
  supplementLogVersion: '만든 버전',
  // 관리자의 규칙 버전 목록(AdminMarket.ruleVersions, 최근 것부터): 공개 이력에 더해 요청·승인한 관리자와
  // 정산 영향 검토. v1은 개장이 만들고, 워커가 연 시장의 v1은 '시스템'이다.
  adminMarketRuleVersions: '규칙 버전 기록',
  adminRuleVersionCreatedAt: '시각',
  adminRuleVersionOpenedBy: '연 관리자',
  adminRuleVersionApprovedBy: '승인한 관리자',
  // 보충의 거절(VALIDATION_ERROR가 짚는 곳마다). 항목의 규칙(늦추기만, 선행 마감, 비우기 등)은 그 칸 아래의
  // 시장 수정 문장(errMarket…)이다.
  errMarketSupplementStatus:
    '거래 중이거나 거래 일시 중단인 시장만 보충할 수 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketSupplementClosed: '거래 마감 시각이 지나 보충할 수 없습니다.',
  errMarketSupplementNoVersion: '규칙 버전 없이 열린 시장이라 보충할 수 없습니다.',
  errMarketSupplementStale:
    '그 사이 규칙 버전이 바뀌었습니다. 새 버전을 확인하고 다시 작성해 주세요.',
  errMarketSupplementPending: '승인을 기다리는 보충이 이미 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketSupplementUnchanged: '지금 규칙과 달라진 항목이 없습니다.',
  errMarketSupplementUnknown: '이 시장의 보충 요청이 아닙니다. 화면을 새로 고쳐 주세요.',
  errMarketSupplementImpact: '정산 영향 검토를 1~500자로 입력해 주세요.',
  errMarketSupplementClosePaused: '거래 일시 중단 중에는 거래 마감 시각을 바꿀 수 없습니다.',
  // 보충 요청 양식의 선행 마감 간격 미정(errMarketLeadCloseUndecided의 보충판): 이 양식의 일은 '보충 요청'이다.
  errMarketSupplementLeadCloseUndecided:
    '선행 마감 간격(출시 설정)이 미정이라 발표 예정 시각에 맞춘 마감을 검사할 수 없습니다. 간격을 정한 뒤 다시 요청해 주세요.',
  // 같은 거절이 승인 창에 오면(승인도 선행 마감을 다시 본다): 그 창의 일은 '승인'이다.
  errMarketSupplementApproveLeadCloseUndecided:
    '선행 마감 간격(출시 설정)이 미정이라 발표 예정 시각에 맞춘 마감을 검사할 수 없습니다. 간격을 정한 뒤 다시 승인해 주세요.',
  // 거래 중인 시장의 수정이 규칙 버전 항목을 바꾸려 하면(서버의 'supplement only while open').
  errMarketSupplementOnly: '개장 뒤에는 보충으로만 바꿀 수 있습니다.',
  // 규칙 보충 대기 (GET /admin/market-supplements): 기다리는 보충 요청, 오래 기다린 것부터. 검수 대기 화면의
  // 아래 묶음이다.
  adminMarketSupplements: '규칙 보충 대기',
  adminMarketSupplementsIntro:
    '승인을 기다리는 규칙 보충입니다. 오래 기다린 것부터 보입니다. 요청한 관리자가 아닌 관리자가 시장 상세에서 승인하거나 반려합니다.',
  adminMarketSupplementsEmpty: '승인을 기다리는 보충이 없습니다.',
  adminMarketSupplementsColTitle: '질문',
  adminMarketSupplementsColStatus: '상태',
  adminMarketSupplementsColRequestedBy: '요청한 관리자',
  adminMarketSupplementsColRequestedAt: '요청 시각',
  adminMarketSupplementsColBase: '기준 버전',
  adminMarketSupplementsColItems: '바꾸는 항목',
  adminMarketSupplementsColCloseAt: '거래 마감',
  // 거래 일시 중단·재개·조기 마감 (#114, ADR-0102; ADR-0093 결정 1 #173 1~4·13항, 결정 2 #172 14·15항, 결정 3
  // '#114 조기 결과의 공개 시각', 오너 답 2026-11-02 Q1·Q2): 거래 중인 시장은 관리자 한 명이 사유 셋 중 하나와
  // 설명으로 바로 멈추고(조기 결과면 결과가 공개된 시각도 KST로 적는다), 재개(→ 거래 중)나 조기 마감(→ 거래
  // 마감)은 한 관리자가 요청하고 요청하지 않은 다른 관리자가 승인한다. 거래 마감 시각은 일시 중단 중에도
  // 예정대로 오고 늦추지 않는다. 마감 전에 무효로 정하지 않는다: 판정 불가면 조기 마감한 뒤 판정에서 무효 규칙을
  // 적용한다(#152: 그 시장의 판정은 무효로만 등록한다). 설명과 결과 공개 시각은 공개 판정 기록(#24)에 보인다.
  adminMarketPause: '거래 일시 중단',
  adminMarketPauseIntro:
    '관리자 한 명이 사유와 함께 바로 일시 중단합니다. 재개나 조기 마감은 한 관리자가 요청하고 요청하지 않은 다른 관리자가 승인합니다. 거래 마감 시각은 일시 중단 중에도 예정대로 옵니다.',
  // 일시 중단 버튼 대신 보이는 까닭: 거래 마감 시각이 지난 시장은 워커가 곧 마감한다.
  adminMarketPauseUnavailableClosed: '거래 마감 시각이 지나 일시 중단할 수 없습니다.',
  // 보충의 의미 변경 반려 뒤(#172 15항, ADR-0101 결정 6): 반려는 시장을 멈추지 않으니, 거래 중인 시장의 이
  // 칸이 실질 기준 변경과 반려 설명을 채운 일시 중단을 권한다. 누르면 일시 중단 창이 그렇게 열린다.
  adminMarketPauseOffer:
    '의미 변경으로 반려한 보충이 있습니다. 거래를 멈추고 검토하려면 실질 기준 변경을 사유로 거래를 일시 중단하세요.',
  // 지금의 일시 중단: 사유, 설명, 중단한 관리자·시각, 조기 결과면 결과 공개 시각.
  adminMarketPauseCurrent: '지금의 일시 중단',
  adminMarketPauseReason: '중단 사유',
  adminMarketPauseNote: '설명',
  adminMarketPausedBy: '중단한 관리자',
  adminMarketPausedAt: '중단 시각',
  adminMarketPauseResultPublishedAt: '결과 공개 시각',
  adminMarketPauseNoticesUnsupported:
    '중단 안내를 저장할 수 없습니다. 잠시 뒤 화면을 새로 고쳐 주세요.',
  adminMarketPauseNoticeLatest: '최근 공개 안내',
  adminMarketPauseNoticeHistory: '공개 안내 기록',
  adminMarketPauseNoticeRequired: '다음 안내 시각 필요',
  adminMarketPauseNoticeOverdue: '갱신 대기',
  adminMarketPauseNoticeConfirmedAt: '확인 시각',
  adminMarketPauseNoticeNext: '다음 안내 예정 시각',
  adminMarketPauseNoticeNextHint:
    '지금보다 늦은 시각을 KST로 입력해 주세요. 이 시각이 되어도 거래가 자동으로 재개되지는 않습니다.',
  adminMarketPauseNoticeAdd: '공개 안내 추가',
  adminMarketPauseNoticeBody:
    '관리자 한 명이 등록하면 바로 공개됩니다. 이전 기록은 남고 거래 중단과 재개·조기 마감 요청은 그대로 유지됩니다.',
  adminMarketPauseNoticeAdded: '거래 중단 안내를 추가했습니다.',
  errMarketPauseNoticeTime: '다음 안내 예정 시각을 확인해 주세요.',
  errMarketPauseNoticeFuture: '다음 안내 예정 시각은 지금보다 늦어야 합니다.',
  errMarketPauseNoticeChanged:
    '중단 상태나 공개 안내가 바뀌었습니다. 창을 닫고 최신 기록을 확인해 주세요.',
  // 일시 중단 창.
  adminMarketPauseTitle: '거래를 일시 중단합니다',
  adminMarketPauseBody:
    '일시 중단하면 바로 거래가 멈추고 공개 화면에 거래 일시 중단으로 보입니다. 걸려 있던 대기 주문은 모두 취소됩니다(담보·원장 장애로 멈추면 재개·조기 마감을 승인할 때 취소됩니다). 거래 마감 시각은 그대로입니다. 재개나 조기 마감은 다른 관리자의 승인으로 합니다.',
  adminMarketPauseNoteHint:
    '무슨 일이 있었는지 적어 주세요. 이 설명과 확인 시각, 다음 안내 예정 시각은 모든 방문자에게 보입니다. 조기 결과라면 결과 공개 시각도 보입니다. 개인정보나 내부 조사 메모는 넣지 마세요. 관리자의 신원은 공개하지 않습니다. 500자까지 쓸 수 있습니다.',
  adminMarketPausePublicNoteConfirm: '이 설명이 모든 방문자에게 공개되는 것을 확인했습니다.',
  errMarketPausePublicNoteConfirm: '설명의 공개 여부를 확인해 주세요.',
  adminMarketPauseResultPublishedAtHint:
    '결과가 공개된 시각을 KST로 적습니다. 일시 중단 시각보다 늦을 수 없습니다.',
  adminMarketPaused: '거래를 일시 중단했습니다.',
  // 중단 사유(MARKET_PAUSE_REASONS, #173 3항: 이 셋뿐)와 고르는 창의 한 줄 안내. 사건 일정이 앞당겨져 거래
  // 마감을 당겨야 하는 경우는 실질 기준 변경이다(오너 답 Q2).
  pauseReasonEarlyResult: '사건 선공개(조기 결과)',
  pauseReasonLedgerFailure: '담보·원장 장애',
  pauseReasonTradeCheck: '거래 기록 확인',
  pauseReasonBasisChange: '실질 기준 변경',
  // 사건 선공개로 멈춘 시장은 재개하지 않고 조기 마감만 한다(오너 답 2026-12-12 '코드에서 막기', ADR-0223).
  pauseReasonEarlyResultHint:
    '거래 마감 전에 결과가 공개되었습니다. 결과가 공개된 시각을 함께 적습니다. 공개 뒤의 체결도 그대로 두고 판정합니다. 이 사유로 멈춘 시장은 재개하지 않고 조기 마감합니다.',
  pauseReasonLedgerFailureHint:
    '담보나 원장에 장애가 생겨 거래를 이어 갈 수 없습니다. 복구한 뒤 재개를 요청합니다.',
  pauseReasonBasisChangeHint:
    '시장이 묻는 내용이 실질적으로 바뀌었습니다. 결과가 나오기 전에 사건 일정이 앞당겨져 거래 마감을 당겨야 할 때도 이 사유로 멈추고 조기 마감을 요청합니다.',
  // 실질 기준 변경으로 멈춘 시장의 검토 결과(MARKET_PAUSE_REVIEW_RESULTS, 오너 답 Q1): 판정 가능이면 운영자가
  // 재개와 조기 마감 중에서 고르고, 판정 불가면 조기 마감뿐이다. 사용자가 낀 체결이 한 건도 없던 시장은 검토
  // 결과와 상관없이 조기 마감 대신 취소되어 판정이 없다(#20).
  pauseReviewJudgeable: '기존 규칙으로 판정 가능',
  pauseReviewNotJudgeable: '판정 불가',
  pauseReviewJudgeableHint: '재개하거나 조기 마감할 수 있습니다.',
  pauseReviewNotJudgeableHint:
    '조기 마감만 요청할 수 있습니다. 마감한 뒤 판정에서 무효 규칙을 적용합니다(사용자가 낀 체결이 없던 시장은 판정 없이 취소됩니다).',
  // 사건 선공개로 멈춘 시장의 요청 창: 재개를 끄고 까닭을 한 문장으로 말한다. 모든 시장의 규칙에 보이는
  // '조기 결과 공개' 줄(rulesEarlyResult, M15-D13)이 거래 중단 → 조기 마감 → 규칙대로 판정이고, 오너가
  // 2026-12-12에 재개를 코드에서 막기로 답했다(ADR-0221 결과 5, ADR-0223).
  pauseEarlyResultEarlyCloseOnly:
    "사건 선공개로 멈춘 시장은 규칙의 '조기 결과 공개'대로 재개하지 않고 조기 마감만 요청할 수 있습니다.",
  // 다음 경로(MARKET_PAUSE_PATHS)와 일시 중단이 끝난 방식(MARKET_PAUSE_END_KINDS). 예정 마감은 거래 마감
  // 시각에 워커가 마감한 것이다(검토·승인 없음).
  pausePathResume: '재개',
  pausePathEarlyClose: '조기 마감',
  pauseEndResumed: '재개',
  pauseEndEarlyClosed: '조기 마감',
  pauseEndClosedAtClose: '예정 마감',
  pauseOngoing: '진행 중',
  // 재개·조기 마감 요청 창. 요청한 관리자는 승인·반려하지 않는다(APPROVAL_REFUSALS).
  adminMarketPauseRequest: '재개·조기 마감 요청',
  adminMarketPauseRequestUnavailableClosed:
    '거래 마감 시각이 지나 재개·조기 마감을 요청할 수 없습니다. 시장은 거래 마감 시각에 마감됩니다(사용자가 낀 체결이 없던 시장은 취소됩니다).',
  adminMarketPauseRequestTitle: '재개·조기 마감을 요청합니다',
  // 승인 전에도 거래 마감 시각은 온다(#173 1·3항): 워커가 일시 중단 시장을 승인 없이 마감하고, 기다리던
  // 요청은 반려나 철회로만 끝난다. 사용자가 낀 체결이 없던 시장은 승인된 조기 마감도 거래 마감 시각의
  // 마감도 취소다(#20).
  adminMarketPauseRequestBody:
    '요청하지 않은 다른 관리자가 승인하면 그때 거래가 다시 열리거나 시장이 마감됩니다. 승인되기 전에는 일시 중단이 이어지고, 그 사이 거래 마감 시각이 오면 승인 없이도 시장이 마감됩니다. 사용자가 낀 체결이 한 건도 없던 시장은 어느 쪽이든 마감 대신 취소되어 결과를 정하지 않고 판정이 없습니다. 한 시장에 기다리는 요청은 하나입니다.',
  adminMarketPauseRequestPath: '다음 경로',
  adminMarketPauseRequestReview: '검토 결과',
  adminMarketPauseRequestReviewHint:
    '실질 기준 변경으로 멈춘 시장은 기존 규칙으로 판정할 수 있는지 검토해 적습니다.',
  adminMarketPauseRequestReason: '요청 사유',
  adminMarketPauseDecisionHint:
    '일시 중단 기록에 관리자·시각과 함께 남습니다. 관리자만 봅니다. 500자까지 쓸 수 있습니다.',
  adminMarketPauseRequested: '재개·조기 마감을 요청했습니다. 다른 관리자가 승인하거나 반려합니다.',
  // 요청 창을 연 뒤 일시 중단이 바뀌면(재개된 뒤 다시 멈춤, 마감) 창의 일시 중단은 지난 것이다.
  adminMarketPauseChanged: '이 창을 연 뒤 일시 중단이 바뀌었습니다. 창을 닫고 다시 확인해 주세요.',
  // 승인을 기다리는 요청: 경로, 검토 결과, 사유, 요청한 관리자·시각.
  adminMarketPausePending: '승인을 기다리는 요청',
  adminMarketPauseRequestedBy: '요청한 관리자',
  adminMarketPauseRequestedAt: '요청 시각',
  adminMarketPauseExcludedRequester:
    '요청한 관리자는 승인·반려할 수 없습니다. 다른 관리자가 결정합니다. 거두려면 철회하세요.',
  // 거래 마감 시각이 지났거나(워커가 마감한다) 거래 일시 중단이 아니게 된 시장의 요청은 승인할 수 없고, 반려와
  // 철회로 끝낸다. 요청의 일시 중단이 지금의 것이 아니면 마찬가지다.
  adminMarketPausePendingClosed:
    '거래 마감 시각이 지났거나 거래 일시 중단 중이 아니라 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  adminMarketPausePendingStale:
    '요청한 뒤 일시 중단이 바뀌어 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  // ADR-0223 전에 만든, 사건 선공개로 멈춘 시장의 재개 요청: 서버가 승인을 거절하고 반려·철회로 끝낸다.
  adminMarketPausePendingEarlyCloseOnly:
    '사건 선공개로 멈춘 시장은 재개하지 않으므로 이 재개 요청은 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  adminMarketPauseApprove: '승인',
  adminMarketPauseReject: '반려',
  adminMarketPauseRetract: '철회',
  adminMarketPauseApproveTitle: '요청을 승인합니다',
  adminMarketPauseApproveResumeBody:
    '승인하면 거래가 바로 다시 열리고 일시 중단이 끝납니다. 남아 있던 대기 주문(담보·원장 장애로 멈춘 시장의 주문)은 그 전에 모두 취소됩니다.',
  // 조기 마감은 거래 마감 시각(예정된 시각, 규칙 버전의 항목)을 바꾸지 않고 실제로 마감한 시각을 남긴다.
  // 사용자가 낀 체결이 한 건도 없던 시장은 마감 대신 취소된다(#20): 결과를 정하지 않고 판정·이의·지급이 없다.
  adminMarketPauseApproveEarlyCloseBody:
    '승인하면 시장이 바로 마감되고 판정으로 넘어갑니다. 다시 열 수 없습니다. 사용자가 낀 체결이 한 건도 없던 시장은 마감 대신 취소되어 결과를 정하지 않습니다. 남아 있던 대기 주문(담보·원장 장애로 멈춘 시장의 주문)은 그 전에 모두 취소됩니다. 거래 마감 시각은 예정된 시각으로 남고, 실제로 마감한 시각이 기록됩니다.',
  adminMarketPauseApproveReason: '승인 사유',
  adminMarketPauseResumed: '재개를 승인했습니다. 거래가 다시 열렸습니다.',
  adminMarketPauseEarlyClosed: '조기 마감을 승인했습니다. 시장이 마감되었습니다.',
  adminMarketPauseEarlyCancelled:
    '조기 마감을 승인했습니다. 사용자가 낀 체결이 없어 시장이 취소되었습니다.',
  adminMarketPauseRejectTitle: '요청을 반려합니다',
  adminMarketPauseRejectBody: '반려하면 요청이 끝나고 시장은 지금 상태 그대로입니다.',
  adminMarketPauseRejectReason: '반려 사유',
  adminMarketPauseRejected: '요청을 반려했습니다.',
  adminMarketPauseRetractTitle: '요청을 철회합니다',
  adminMarketPauseRetractBody: '철회하면 요청이 끝나고 시장은 지금 상태 그대로입니다. 계속할까요?',
  adminMarketPauseRetracted: '요청을 철회했습니다.',
  adminMarketPauseRequestChanged:
    '이 창을 연 뒤 요청이 바뀌었습니다. 창을 닫고 다시 확인해 주세요.',
  // 일시 중단 기록(AdminMarket.pause.history, 최근 것부터): 일시 중단마다 끝난 방식, 사유·설명·시각, 검토
  // 결과, 끝난 시각과 승인한 관리자, 그리고 그 일시 중단의 요청들.
  adminMarketPauseHistory: '일시 중단 기록',
  adminMarketPauseHistoryEmpty: '일시 중단 기록이 없습니다.',
  pauseLogReviewResult: '검토 결과',
  pauseLogEndedAt: '끝난 시각',
  pauseLogEndedBy: '승인한 관리자',
  pauseLogPath: '경로',
  pauseLogDecidedBy: '결정한 관리자',
  pauseLogDecidedAt: '결정 시각',
  pauseLogDecisionReason: '결정 사유',
  pauseLogRetractedAt: '철회 시각',
  pauseDecisionStatusPending: '대기',
  pauseDecisionStatusApproved: '승인',
  pauseDecisionStatusRejected: '반려',
  pauseDecisionStatusRetracted: '철회',
  // 일시 중단과 요청의 거절(VALIDATION_ERROR가 짚는 곳마다, MARKET_PAUSE_REFUSALS).
  errMarketPauseReason: '중단 사유를 골라 주세요.',
  errMarketPauseNote: '설명을 1~500자로 입력해 주세요.',
  errMarketPausePublishedAtRequired: '결과 공개 시각을 입력해 주세요.',
  errMarketPausePublishedAtTime: '날짜와 시각으로 입력해 주세요.',
  errMarketPausePublishedAtAfter: '결과 공개 시각은 일시 중단 시각보다 늦을 수 없습니다.',
  errMarketPausePublishedAtOnly:
    '결과 공개 시각은 조기 결과로 일시 중단할 때만 적습니다. 화면을 새로 고쳐 주세요.',
  errMarketPauseStatus: '거래 중인 시장만 일시 중단할 수 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketPauseClosed: '거래 마감 시각이 지나 일시 중단할 수 없습니다.',
  errMarketPauseDecisionStatus:
    '거래 일시 중단 중인 시장이 아닙니다. 화면을 새로 고쳐 주세요. 기다리는 요청은 반려하거나 철회해 끝냅니다.',
  errMarketPauseDecisionClosed:
    '거래 마감 시각이 지나 재개·조기 마감을 요청하거나 승인할 수 없습니다. 기다리는 요청은 반려하거나 철회해 끝냅니다.',
  errMarketPauseDecisionPending: '승인을 기다리는 요청이 이미 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketPauseDecisionStale:
    '요청한 뒤 일시 중단이 바뀌어 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  // 화면이 본 일시 중단이 재개되고 다시 일시 중단되어 요청이 적은 일시 중단이 지금의 것이 아니다(요청의
  // 'stale'). 창을 열기 전에 바뀌었을 수도 있다. 아무것도 남지 않았으니 지금의 일시 중단을 보고 다시 요청한다.
  errMarketPauseRequestStale:
    '화면의 일시 중단이 지금의 일시 중단이 아닙니다(그 사이 재개되고 다시 일시 중단되었습니다). 화면을 새로 고친 뒤 다시 요청해 주세요.',
  errMarketPausePath: '다음 경로를 골라 주세요.',
  errMarketPauseEarlyCloseOnly:
    '판정 불가로 검토했거나 사건 선공개로 멈춘 시장은 조기 마감만 요청할 수 있습니다.',
  errMarketPauseDecisionEarlyCloseOnly:
    '사건 선공개로 멈춘 시장은 재개하지 않으므로 이 재개 요청은 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  errMarketPauseReviewRequired:
    '실질 기준 변경으로 멈춘 시장은 검토 결과와 함께 요청합니다. 화면을 새로 고쳐 주세요.',
  errMarketPauseReviewOnly:
    '검토 결과는 실질 기준 변경으로 멈춘 시장에만 적습니다. 화면을 새로 고쳐 주세요.',
  errMarketPauseUnknown: '이 시장의 재개·조기 마감 요청이 아닙니다. 화면을 새로 고쳐 주세요.',
  // 일시 중단 결정 대기 (GET /admin/market-pause-decisions): 기다리는 재개·조기 마감 요청, 오래 기다린
  // 것부터. 검수 대기 화면의 셋째 묶음이다. 중단 사유는 그 요청이 정하는 일시 중단의 것이다.
  adminMarketPauseDecisions: '일시 중단 결정 대기',
  adminMarketPauseDecisionsIntro:
    '재개나 조기 마감의 승인을 기다리는 요청입니다. 오래 기다린 것부터 보입니다. 요청한 관리자가 아닌 관리자가 시장 상세에서 승인하거나 반려합니다.',
  adminMarketPauseDecisionsEmpty: '승인을 기다리는 재개·조기 마감 요청이 없습니다.',
  adminMarketPauseDecisionsColTitle: '질문',
  adminMarketPauseDecisionsColStatus: '상태',
  adminMarketPauseDecisionsColReason: '중단 사유',
  adminMarketPauseDecisionsColPath: '요청 경로',
  adminMarketPauseDecisionsColReview: '검토 결과',
  adminMarketPauseDecisionsColRequestedBy: '요청한 관리자',
  adminMarketPauseDecisionsColRequestedAt: '요청 시각',
  adminMarketPauseDecisionsColCloseAt: '거래 마감',
  // 시장 취소 (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로'): 운영자는 개장 예정 시장만, 요청한
  // 관리자가 아닌 관리자의 승인으로 취소한다(approval_requests 'market_cancel'). 거래 중·일시 중단·마감한
  // 시장을 운영자가 바로 취소하는 길은 없다 — 그런 시장은 거래 마감이나 승인한 조기 마감 때 사용자가 낀 체결이
  // 없으면 자동으로 취소된다. 요청 사유는 시장의 공개 판정 기록에 취소 사유로 실린다(#24가 보인다). 기다리는
  // 요청은 예정 개장을 붙잡지 않는다: 그 전에 시장이 열리면 승인할 수 없고 반려나 철회로 끝낸다. 버튼·요청한
  // 관리자·기록의 낱말은 일시 중단 요청과 같은 것을 쓴다(adminMarketPauseApprove 등).
  adminMarketCancel: '시장 취소',
  adminMarketCancelIntro:
    '개장 예정인 시장을 열지 않고 끝냅니다. 요청하지 않은 다른 관리자가 승인하면 그때 취소되고, 다시 열 수 없습니다. 거래 중인 시장은 거래 마감이나 조기 마감 때 사용자가 낀 체결이 없으면 자동으로 취소됩니다.',
  adminMarketCancelRequest: '시장 취소 요청',
  adminMarketCancelRequestTitle: '시장 취소를 요청합니다',
  adminMarketCancelRequestBody:
    '요청하지 않은 다른 관리자가 승인하면 시장이 열리지 않고 바로 취소됩니다. 결과를 정하지 않고, 판정·이의·지급도 없습니다. 승인되기 전에는 개장 예정이 이어지고, 그 사이 예정 개장 시각이 오면 시장이 열려 이 요청은 승인할 수 없습니다. 한 시장에 기다리는 요청은 하나입니다.',
  adminMarketCancelReason: '취소 사유',
  adminMarketCancelReasonHint:
    '승인되면 시장의 공개 판정 기록에 취소 사유로 실려 모든 방문자에게 보입니다. 500자까지 쓸 수 있습니다.',
  adminMarketCancelRequested: '시장 취소를 요청했습니다. 다른 관리자가 승인하거나 반려합니다.',
  adminMarketCancelPending: '승인을 기다리는 취소 요청',
  // 요청한 뒤 시장이 열렸거나 초안으로 되돌아간 요청은 승인할 수 없고, 반려와 철회로 끝낸다.
  adminMarketCancelPendingNotScheduled:
    '개장 예정 시장이 아니게 되어(열렸거나 초안으로 되돌아갔습니다) 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  adminMarketCancelApproveTitle: '시장 취소를 승인합니다',
  adminMarketCancelApproveBody:
    '승인하면 시장이 열리지 않고 바로 취소됩니다. 다시 열 수 없고, 결과를 정하지 않습니다. 요청 사유가 취소 사유로 남습니다.',
  adminMarketCancelDecisionHint:
    '시장 취소 기록에 관리자·시각과 함께 남습니다. 관리자만 봅니다. 500자까지 쓸 수 있습니다.',
  adminMarketCancelled: '시장 취소를 승인했습니다. 시장이 취소되었습니다.',
  adminMarketCancelRejectTitle: '시장 취소 요청을 반려합니다',
  adminMarketCancelRetractTitle: '시장 취소 요청을 철회합니다',
  adminMarketCancelHistory: '시장 취소 기록',
  // 시장 취소 요청과 그 결정의 거절(VALIDATION_ERROR가 짚는 곳마다, MARKET_CANCEL_REFUSALS).
  errMarketCancelStatus:
    '개장 예정인 시장만 취소할 수 있습니다. 화면을 새로 고쳐 주세요. 기다리는 요청은 반려하거나 철회해 끝냅니다.',
  errMarketCancelPending: '승인을 기다리는 취소 요청이 이미 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketCancelStale:
    '요청한 뒤 시장이 초안으로 되돌아갔다가 다시 승인되어 이 요청은 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  errMarketCancelUnknown: '이 시장의 취소 요청이 아닙니다. 화면을 새로 고쳐 주세요.',
  // 시장 취소 대기 (GET /admin/market-cancel-requests): 기다리는 취소 요청, 오래 기다린 것부터. 검수 대기
  // 화면의 일시 중단 결정 대기 다음 묶음이다. 열이 같은 것은 일시 중단 결정 대기의 이름을 쓴다.
  adminMarketCancelRequests: '시장 취소 대기',
  adminMarketCancelRequestsIntro:
    '개장 예정 시장의 취소 승인을 기다리는 요청입니다. 오래 기다린 것부터 보입니다. 요청한 관리자가 아닌 관리자가 시장 상세에서 승인하거나 반려합니다.',
  adminMarketCancelRequestsEmpty: '승인을 기다리는 시장 취소 요청이 없습니다.',
  adminMarketCancelRequestsColOpenAt: '예정 개장',
  // 판정 등록과 별도 검토자 승인 (#152, ADR-0103; ADR-0093 결정 1 #173 1·4·5·9·11~13항, 결정 3의 #152 행):
  // 거래 마감한 시장에 관리자 한 명이 결과(YES·NO·무효), 규칙의 출처에서 고른 판정 출처, 증거 링크와 수집
  // 시각, 확인한 내용을 등록하고, 등록하지 않은 다른 관리자가 승인하면 그 결과가 잠정 결과로 공개되고 이의
  // 기간(출시 설정, 승인한 순간에 시장마다 고정)이 흐른다. 이의 기한이 지나고 처리하지 않았거나 수용한 판정
  // 이의(#175)와 승인을 기다리는 판정 정정(#176)이 없으면 워커가 결과를 확정하고 지급이 이어진다. 반려하면 거래
  // 마감에 남고 다시 등록한다. 무효도 같은 길을 간다. 잠정 결과인 동안의 판정 정정은 같은 등록과 승인을 거친다
  // (아래 '판정 정정'). 시장 가격·거래량은 판정 화면에 없다(#152 AC 8). 승인된 증거는 공개 판정 기록(#24)에
  // 보이고, 등록·승인한 관리자와 내부 승인 사유는 관리자만 본다.
  adminMarketJudgement: '판정',
  adminMarketJudgementIntro:
    '거래 마감한 시장의 결과를 한 관리자가 출처·증거와 함께 등록하고, 등록하지 않은 다른 관리자가 승인합니다. 승인하면 잠정 결과가 공개되고, 이의 기한이 지나도록 처리하지 않았거나 수용한 판정 이의와 승인을 기다리는 판정 정정이 없으면 결과가 자동으로 확정됩니다. 반려하면 거래 마감 상태로 남고 다시 등록합니다. 잠정 결과인 동안에는 같은 등록과 승인으로 판정을 정정합니다.',
  adminMarketJudgementRegister: '판정 등록',
  // 출시 설정의 이의 기간이 미정이면 등록과 승인을 서버가 거절한다(기한을 정할 값이 없다).
  adminMarketJudgementWindowUndecided:
    '이의 기간(출시 설정)이 미정이라 판정을 등록하거나 승인할 수 없습니다. 출시 설정에서 이의 기간을 정해 주세요.',
  adminMarketJudgementSettingsLink: '출시 설정으로',
  // 예정 판정 시각 전의 등록·승인(결정 3 '등록 시점'): 막지 않고 경고하며, 승인하는 관리자가 NO 조건의 사건
  // 기한을 확인한다.
  adminMarketJudgementEarly:
    '예정 판정 시각 전입니다. 승인하는 관리자가 NO 조건의 사건 기한을 확인합니다.',
  // 판정 불가로 조기 마감한 시장(#114, ADR-0102): 판정은 무효 규칙을 따른다.
  adminMarketJudgementVoidOnly:
    '판정 불가로 조기 마감한 시장입니다. 판정은 무효 규칙을 따르므로 무효로만 등록할 수 있습니다.',
  adminMarketJudgementVoidOnlyReview: '일시 중단 검토 결과',
  // 등록 칸.
  adminMarketJudgementFormTitle: '판정 등록',
  adminMarketJudgementFormHint:
    '규칙의 출처에서 확인한 결과를 적습니다. 등록만으로는 시장 상태가 바뀌지 않고, 다른 관리자가 승인하면 잠정 결과가 공개됩니다. 승인된 출처·증거·확인 내용·사유는 모든 방문자에게 보입니다. 한 시장에 기다리는 판정은 하나입니다.',
  adminMarketJudgementResult: '결과',
  adminMarketJudgementSource: '판정 출처',
  adminMarketJudgementSourceHint:
    '규칙의 출처 중에서 고릅니다. 대체 출처를 고르면 1차 출처를 쓰지 못한 사유를 적습니다. 규칙 밖의 출처가 필요하면 무효로 판정합니다.',
  adminMarketJudgementSourcePrimary: '1차 출처',
  adminMarketJudgementSourceFallback: '대체 출처',
  adminMarketJudgementSourceNone: '규칙의 출처 없음',
  adminMarketJudgementSourceNoneHint: '무효로 판정할 때만 고를 수 있습니다.',
  adminMarketJudgementNoSources:
    '이 시장의 규칙에는 출처가 없습니다. 규칙의 출처 없이는 무효로만 판정할 수 있습니다.',
  adminMarketJudgementFallbackReason: '1차 출처를 쓰지 못한 사유',
  adminMarketJudgementFallbackReasonHint:
    '대체 출처를 고른 까닭을 적습니다. 판정 기록에 남습니다. 500자까지 쓸 수 있습니다.',
  adminMarketJudgementVoidReason: '무효 사유',
  adminMarketJudgementVoidReasonHint:
    '무효로 판정하는 까닭을 적습니다. 승인되면 공개 판정 기록에서 모든 방문자에게 보입니다. 500자까지 쓸 수 있습니다.',
  adminMarketJudgementLinks: '증거 링크',
  adminMarketJudgementLinksHint:
    '확인한 자료의 주소를 1~5개 적습니다. http 또는 https 주소만 됩니다. 파일은 첨부하지 않습니다.',
  adminMarketJudgementLinkAdd: '링크 추가',
  adminMarketJudgementLinkRemove: '빼기',
  adminMarketJudgementCollectedAt: '수집 시각 (KST)',
  adminMarketJudgementCollectedAtHint:
    '증거를 확인한 시각을 KST로 적습니다. 지금보다 늦을 수 없습니다.',
  adminMarketJudgementDescription: '확인한 내용',
  adminMarketJudgementDescriptionHint:
    '출처에서 무엇을 확인했는지 적습니다. 판정 기록에 관리자·시각과 함께 남습니다. 500자까지 쓸 수 있습니다.',
  adminMarketJudgementRegistered: '판정을 등록했습니다. 다른 관리자가 승인하거나 반려합니다.',
  // 등록 칸을 연 뒤 시장이 더 등록을 받지 않게 되면(다른 관리자가 먼저 등록했거나 거래 마감이 아니다) 칸은
  // 쓴 것과 함께 남고 까닭을 말한다. 정정 칸의 까닭은 아래 '판정 정정'의 것이다.
  adminMarketJudgementFormStatus:
    '거래 마감 상태가 아니어서 판정을 등록할 수 없습니다. 쓴 내용을 확인한 뒤 칸을 닫아 주세요.',
  adminMarketJudgementFormPending:
    '그 사이 다른 판정이 등록되어 승인을 기다립니다. 한 시장에 기다리는 판정은 하나입니다.',
  // 승인을 기다리는 판정.
  adminMarketJudgementPending: '승인을 기다리는 판정',
  adminMarketJudgementRegisteredBy: '등록한 관리자',
  adminMarketJudgementRegisteredAt: '등록 시각',
  adminMarketJudgementRuleVersion: '따른 규칙 버전',
  adminMarketJudgementNoRuleVersion: '규칙 버전 없음',
  adminMarketJudgementExcludedRequester:
    '판정을 등록한 관리자는 그 판정을 승인·반려할 수 없습니다. 다른 관리자가 결정합니다. 거두려면 철회하세요.',
  adminMarketJudgementPendingStatus:
    '거래 마감 상태가 아니어서 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  adminMarketJudgementApprove: '승인',
  adminMarketJudgementReject: '반려',
  adminMarketJudgementRetract: '철회',
  // 현재 판정(승인된 판정, 잠정 결과부터): 판정 버전, 등록한 내용, 승인한 관리자, 잠정 결과를 공개한 시각과
  // 그때 고정한 이의 기간·이의 기한.
  adminMarketJudgementCurrent: '현재 판정',
  adminMarketJudgementVersion: '판정 버전',
  adminMarketJudgementApprovedBy: '승인한 관리자',
  adminMarketJudgementPublishedAt: '잠정 결과 공개 시각',
  adminMarketJudgementWindow: '이의 기간',
  adminMarketJudgementWindowMinutes: '분',
  adminMarketJudgementDeadline: '이의 기한',
  adminMarketJudgementDeadlineConfirmed: '사건 기한 확인',
  adminMarketJudgementDeadlineConfirmedDone: '승인한 관리자가 확인함',
  // 처리하지 않았거나 수용한 판정 이의(#175)나 승인을 기다리는 판정 정정(#176)이 있으면 기한이 지나도 확정되지
  // 않는다(아래 '판정 이의' 묶음).
  adminMarketJudgementProvisionalNote:
    '이의 기한이 지나고 처리하지 않았거나 수용한 판정 이의와 승인을 기다리는 판정 정정이 없으면 결과가 자동으로 확정되고 지급이 이어집니다.',
  // 지금 판정이 정정으로 만든 버전이면 그 정정 사유(판정 버전 이력의 버전마다도).
  adminMarketJudgementCorrectionReason: '정정 사유',
  // 판정 기록(AdminMarket.judgement.log, 최근 것부터): 등록마다 끝난 방식과 등록한 내용, 결정.
  adminMarketJudgementLog: '판정 기록',
  adminMarketJudgementLogEmpty: '판정 기록이 없습니다.',
  judgementStatusPending: '대기',
  judgementStatusApproved: '승인',
  judgementStatusRejected: '반려',
  judgementStatusRetracted: '철회',
  judgementLogDecidedBy: '결정한 관리자',
  judgementLogDecidedAt: '결정 시각',
  judgementLogDecisionReason: '결정 사유',
  judgementLogRetractedAt: '철회 시각',
  // 승인·반려·철회 창.
  adminMarketJudgementApproveTitle: '판정을 승인합니다',
  adminMarketJudgementApproveBody:
    '승인하면 이 결과가 잠정 결과로 바로 공개되고, 이의 기간(출시 설정)이 지금부터 흐릅니다. 이의 기한이 지나도록 처리하지 않았거나 수용한 판정 이의가 없으면 결과가 자동으로 확정됩니다.',
  adminMarketJudgementApproveReason: '승인 사유',
  adminMarketJudgementDecisionHint:
    '판정 기록에 관리자·시각과 함께 남습니다. 관리자만 봅니다. 500자까지 쓸 수 있습니다.',
  adminMarketJudgementConfirmDeadline: 'NO 조건의 사건 기한을 확인했습니다',
  adminMarketJudgementConfirmDeadlineHint:
    '예정 판정 시각 전의 승인입니다. 위의 NO 조건과 사건 기한을 읽고 결과를 정할 수 있는지 확인해 주세요.',
  adminMarketJudgementApproved: '판정을 승인했습니다. 잠정 결과가 공개되었습니다.',
  adminMarketJudgementRejectTitle: '판정을 반려합니다',
  adminMarketJudgementRejectBody:
    '반려하면 이 판정이 끝나고 시장은 거래 마감 상태로 남습니다. 판정은 다시 등록합니다.',
  adminMarketJudgementRejectReason: '반려 사유',
  adminMarketJudgementRejected: '판정을 반려했습니다.',
  adminMarketJudgementRetractTitle: '판정을 철회합니다',
  adminMarketJudgementRetractBody:
    '철회하면 등록한 판정이 끝나고 시장은 지금 상태 그대로입니다. 계속할까요?',
  adminMarketJudgementRetracted: '판정을 철회했습니다.',
  adminMarketJudgementRequestChanged:
    '이 창을 연 뒤 기다리는 판정이 바뀌었습니다. 창을 닫고 다시 확인해 주세요.',
  // 판정 정정 (#176, ADR-0105; ADR-0093 결정 1 #173 1·2·5·7·8·13·15항, 결정 3 '#176 정정 대기', 오너 답
  // 2026-11-02): 잠정 결과인 시장에서만, 기다리는 판정이 없을 때 판정 칸의 '판정 정정'이나 수용한 판정 이의의
  // '정정 등록'이 지금 판정으로 채운 등록 칸을 정정 사유 칸과 함께 연다. 등록하지 않은 다른 관리자가 승인하면
  // 판정 버전이 하나 올라가고 새 결과가 잠정 결과로 공개되며, 첫 이의 기한과 같은 길이의 새 이의 기한이 승인한
  // 때부터 흐르고(#173 5항), 지금 버전의 검토 중인 판정 이의는 정정으로 종결된다(#173 8항). 반려하거나 철회하면
  // 지금 버전과 그 기한·이의 결과가 그대로 이어지고, 정정과 함께 등록된 수용한 이의는 검토 중으로 돌아간다(오너
  // 답 2026-11-02, 철회도 같게). 결과나 근거를 바꿀 것이 없으면 정정하지 않는다(#173 7항: 이의는 기각한다).
  // 'v1 → v2'처럼 버전은 화살표로 잇는다.
  adminMarketJudgementCorrect: '판정 정정',
  adminMarketJudgementCorrectionFormTitle: '판정 정정',
  adminMarketJudgementCorrectionFormHint:
    '지금 판정의 내용으로 채워 두었습니다. 고칠 결과나 근거를 바꿔 적고 정정 사유를 씁니다. 등록만으로는 판정과 결과가 바뀌지 않지만, 정정이 승인되거나 반려·철회되기 전에는 이의 기한이 지나도 결과가 확정되지 않습니다. 다른 관리자가 승인하면 판정 버전이 하나 올라가고 새 결과가 잠정 결과로 공개됩니다. 승인된 정정의 출처·증거·확인 내용·사유와 이전 판정은 모든 방문자에게 보입니다. 결과나 근거를 바꿀 것이 없으면 정정하지 않습니다.',
  adminMarketJudgementCorrectionVersion: '판정 버전',
  adminMarketJudgementCorrectionReasonHint:
    '판정을 고치는 까닭을 적습니다. 승인되면 공개 판정 기록에서 이전 판정과 함께 모든 방문자에게 보입니다. 500자까지 쓸 수 있습니다.',
  // '이 정정과 함께 등록되는 수용한 판정 이의 2건'(등록 칸)과 '이 정정과 함께 등록된 수용한 판정 이의 2건'(기다리는
  // 정정): 뒤에 수와 adminMarketDisputesHoldingUnit이 붙는다. 그 아래 줄의 안내는 수와 상관없이 쓴다.
  adminMarketJudgementCorrectionDisputes: '이 정정과 함께 등록되는 수용한 판정 이의',
  adminMarketJudgementCorrectionDisputesRegistered: '이 정정과 함께 등록된 수용한 판정 이의',
  adminMarketJudgementCorrectionDisputesNote:
    '정정이 반려되거나 철회되면 실린 이의는 검토 중으로 돌아갑니다.',
  adminMarketJudgementCorrectionRegister: '정정 등록',
  adminMarketJudgementCorrectionRegistered:
    '판정 정정을 등록했습니다. 다른 관리자가 승인하거나 반려합니다.',
  adminMarketJudgementCorrectionFormStatus:
    '잠정 결과 상태가 아니어서 판정을 정정할 수 없습니다. 쓴 내용을 확인한 뒤 칸을 닫아 주세요.',
  adminMarketJudgementCorrectionFormStale:
    '그 사이 판정이 정정되어 이 칸이 고치려던 판정이 지금 판정이 아닙니다. 쓴 내용을 확인한 뒤 칸을 닫아 주세요.',
  adminMarketJudgementPendingCorrection: '승인을 기다리는 판정 정정',
  adminMarketJudgementCorrectionPendingStatus:
    '잠정 결과 상태가 아니어서 정정을 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  adminMarketJudgementCorrectionPendingStale:
    '정정하려던 판정이 지금 판정이 아니어서 승인할 수 없습니다. 반려하거나 철회해 끝내세요.',
  adminMarketJudgementCorrectionApproveTitle: '판정 정정을 승인합니다',
  adminMarketJudgementCorrectionApproveBody:
    '승인하면 판정 버전이 하나 올라가고 이 결과가 잠정 결과로 바로 공개됩니다. 새 이의 기한은 첫 이의 기한과 같은 길이로 승인한 때부터 흐르고, 지금 판정 버전의 검토 중인 판정 이의는 정정으로 종결됩니다. 이의를 낸 회원은 새 이의 기한 안에 다시 낼 수 있습니다.',
  // 승인 창의 '새 이의 기간 1,440분': 뒤에 첫 판정의 이의 기간과 adminMarketJudgementWindowMinutes가 붙는다.
  adminMarketJudgementCorrectionWindow: '새 이의 기간',
  adminMarketJudgementCorrectionApproved:
    '판정 정정을 승인했습니다. 새 잠정 결과가 공개되었습니다.',
  adminMarketJudgementCorrectionRejectTitle: '판정 정정을 반려합니다',
  // 반려 창과 철회 창의 본문은 문장을 잇는다: 처음 문장, 정정에 실린 수용한 이의가 있으면 그것이 검토 중으로
  // 돌아간다는 문장(adminMarketJudgementCorrectionReopen), 화면이 읽은 때 이의 기한이 이미 지났으면 결과가 곧
  // 확정된다는 문장(adminMarketJudgementCorrectionEndConfirms — API가 지연 없는 확정을 건다), 철회면 묻는 말.
  adminMarketJudgementCorrectionRejectBody:
    '반려하면 이 정정이 끝나고 지금 판정 버전과 그 이의 기한, 판정 이의의 처리 결과가 그대로 이어집니다.',
  adminMarketJudgementCorrectionRejected: '판정 정정을 반려했습니다.',
  adminMarketJudgementCorrectionRetractTitle: '판정 정정을 철회합니다',
  adminMarketJudgementCorrectionRetractBody:
    '철회하면 등록한 정정이 끝나고 지금 판정 버전과 그 이의 기한, 판정 이의의 처리 결과가 그대로 이어집니다.',
  adminMarketJudgementCorrectionReopen:
    '이 정정과 함께 등록된 수용한 판정 이의는 검토 중으로 돌아갑니다. 판정을 등록하지 않은 관리자가 그 이의를 다시 기각하거나 새 정정과 함께 수용합니다.',
  adminMarketJudgementCorrectionEndConfirms:
    '이의 기한이 이미 지났으므로 결과 확정을 기다리게 하는 판정 이의가 남지 않으면 지금 판정대로 결과가 곧 확정되고, 확정된 뒤에는 정정할 수 없습니다.',
  adminMarketJudgementCorrectionRetractConfirm: '계속할까요?',
  adminMarketJudgementCorrectionRetracted: '판정 정정을 철회했습니다.',
  // 판정 버전 이력(AdminMarket.judgement.history): 지금 판정 전의 버전, 최근 것부터. 버전마다 결과, 출처, 증거,
  // 수집 시각, 공개 시각, 이의 기한, 등록·승인한 관리자, 정정 사유. 정정한 적이 없으면 그리지 않는다.
  adminMarketJudgementHistory: '판정 버전 이력',
  adminMarketJudgementHistoryIntro:
    '정정되기 전의 판정입니다. 최근 것부터 보입니다. 지우거나 고칠 수 없습니다.',
  // 판정의 거절(VALIDATION_ERROR가 짚는 곳마다, MARKET_JUDGEMENT_REFUSALS).
  errMarketJudgementResult: '결과를 골라 주세요.',
  errMarketJudgementVoidOnly: '판정 불가로 조기 마감한 시장은 무효로만 판정합니다.',
  errMarketJudgementSource: '판정 출처를 골라 주세요. 규칙의 출처 없이 판정하려면 무효를 고릅니다.',
  errMarketJudgementSourceUnknown: '이 시장의 규칙에 없는 출처입니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementFallbackReason: '1차 출처를 쓰지 못한 사유를 1~500자로 입력해 주세요.',
  errMarketJudgementFallbackOnly: '1차 출처를 쓰지 못한 사유는 대체 출처를 고를 때만 적습니다.',
  errMarketJudgementVoidReason: '무효 사유를 1~500자로 입력해 주세요.',
  errMarketJudgementVoidReasonOnly: '무효 사유는 무효로 판정할 때만 적습니다.',
  errMarketJudgementLinks: '증거 링크를 1~5개 입력해 주세요.',
  errMarketJudgementLink: 'http 또는 https로 시작하는 500자 이하의 주소를 입력해 주세요.',
  errMarketJudgementLinkDuplicate: '같은 링크를 두 번 적었습니다.',
  errMarketJudgementCollectedAtRequired: '수집 시각을 입력해 주세요.',
  errMarketJudgementCollectedAtTime: '날짜와 시각으로 입력해 주세요.',
  errMarketJudgementCollectedAtAfter: '수집 시각은 지금보다 늦을 수 없습니다.',
  errMarketJudgementDescription: '확인한 내용을 1~500자로 입력해 주세요.',
  errMarketJudgementStatus:
    '거래 마감 상태의 시장만 판정을 등록할 수 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementDecisionStatus:
    '거래 마감 상태가 아니어서 승인할 수 없습니다. 화면을 새로 고쳐 주세요. 기다리는 판정은 반려하거나 철회해 끝냅니다.',
  errMarketJudgementPending: '승인을 기다리는 판정이 이미 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementDeadlineConfirm:
    '예정 판정 시각 전에는 NO 조건의 사건 기한을 확인해야 승인할 수 있습니다.',
  errMarketJudgementUnknown: '이 시장의 판정 등록이 아닙니다. 화면을 새로 고쳐 주세요.',
  // 판정 정정의 거절(#176): 잠정 결과가 아닌 시장, 그 사이 바뀐 판정 버전, 바꾼 것이 없는 정정, 정정 사유.
  errMarketJudgementCorrectionStatus:
    '잠정 결과 상태의 시장만 판정을 정정할 수 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementCorrectionDecisionStatus:
    '잠정 결과 상태가 아니어서 정정을 승인할 수 없습니다. 화면을 새로 고쳐 주세요. 기다리는 정정은 반려하거나 철회해 끝냅니다.',
  errMarketJudgementCorrectionStale:
    '그 사이 판정이 정정되었습니다. 화면을 새로 고쳐 지금 판정을 확인해 주세요.',
  errMarketJudgementCorrectionDecisionStale:
    '정정하려던 판정이 지금 판정이 아닙니다. 화면을 새로 고쳐 주세요. 기다리는 정정은 반려하거나 철회해 끝냅니다.',
  errMarketJudgementCorrectionUnchanged:
    '지금 판정과 결과·근거가 모두 같습니다. 결과나 근거를 바꿀 것이 없으면 정정하지 않습니다.',
  errMarketJudgementCorrectionReason: '정정 사유를 1~500자로 입력해 주세요.',
  // 판정 지연 기록 (#142, ADR-0106; ADR-0093 결정 1 #173 2·7·11·13항, 결정 2 #172 14항, 결정 3 '#142 지연
  // 사유', 결정 4, 오너 답 2026-11-03 (1)~(4)): 판정 칸 안의 묶음. 판정 지연으로 보이는 시장(예정 판정 시각이
  // 지난 거래 마감, 이의 기한이 지나도 판정 이의나 승인을 기다리는 판정 정정이 잡아 둔 잠정 결과)에 관리자 한
  // 명이 승인 없이 지연 사유(공개 문장 하나, 500자까지, 분류 없음)와 다음 검토 시각(기록한 때부터 7일 안, 한국
  // 시간으로 입력)을 기록한다. 다시 기록하면 새 기록이 지금의 기록이 되고 이전 것은 이력으로 남는다. 고치거나
  // 지우지 않는다. 기록은 상태와 결과를 바꾸지 않고 예정 판정 시각도 그대로이며, 다음 검토 시각이 지나도 아무
  // 일도 일어나지 않는다(늦은 갱신 경고만, 공개 상세는 '갱신 대기'). 시장의 판정이 승인·정정·확정되면 그 전의
  // 기록은 이력이 된다. 공개 상세에는 판정 지연인 동안 지금의 기록의 사유와 다음 검토 시각만 보이고 기록한
  // 관리자와 기록 시각은 보이지 않는다.
  adminMarketJudgementDelays: '판정 지연 기록',
  adminMarketJudgementDelaysIntro:
    '판정 지연으로 보이는 동안 관리자 한 명이 지연 사유와 다음 검토 시각을 기록합니다. 그동안 공개 상세에는 지금의 기록(시장의 지금 상태·판정 버전에서 한 가장 최근 기록)의 지연 사유와 다음 검토 시각이 보이고, 기록한 관리자와 기록 시각은 보이지 않습니다. 판정이 승인·정정·확정되면 그 전의 기록은 이력으로만 남습니다. 기록은 고치거나 지울 수 없고 바꾸려면 새로 기록합니다. 기록해도 시장의 상태와 결과는 바뀌지 않습니다.',
  adminMarketJudgementDelayRecord: '지연 기록 등록',
  // 기록 버튼을 끈 까닭(판정 지연으로 보이는 동안만 기록한다, #173 11·7항): 예정 판정 시각이 없는 거래 마감
  // 시장(#22 전에 연 시장), 예정 판정 시각 전의 거래 마감 시장, 판정 지연이 아닌 잠정 결과 시장.
  adminMarketJudgementDelayUnscheduled:
    '예정 판정 시각이 없는 시장이라 판정 지연으로 보이지 않아 기록할 수 없습니다.',
  adminMarketJudgementDelayEarly: '예정 판정 시각이 지나 판정 지연으로 보이면 기록할 수 있습니다.',
  adminMarketJudgementDelayUnheld:
    '이의 기한이 지난 뒤 판정 이의나 승인을 기다리는 판정 정정이 결과 확정을 잡아 둔 동안에만 기록할 수 있습니다.',
  // 지금의 기록: 시장의 지금 상태와 판정 버전에서 한 가장 최근 기록. 이력의 줄마다 기록 당시의 상태(거래 마감,
  // 잠정 결과 v1)를 보이고 지금의 기록에 '현재'를 붙인다.
  adminMarketJudgementDelayCurrent: '지금의 지연 기록',
  // 판정 지연인 시장에 기록이 있어도 모두 이력일 때(판정이나 정정이 승인되기 전의 기록): 지금의 기록 자리.
  adminMarketJudgementDelayNoCurrent:
    '지금의 판정 버전에는 지연 기록이 없습니다. 공개 상세에는 사유 없이 판정 지연으로 보입니다.',
  adminMarketJudgementDelayReason: '지연 사유',
  adminMarketJudgementDelayNextReviewAt: '다음 검토 시각 (KST)',
  adminMarketJudgementDelayRecordedBy: '기록한 관리자',
  adminMarketJudgementDelayRecordedAt: '기록 시각',
  adminMarketJudgementDelayEpisode: '기록 당시',
  adminMarketJudgementDelayPassed: '갱신 대기',
  adminMarketJudgementDelayCurrentBadge: '현재',
  adminMarketJudgementDelayHistory: '지연 기록 이력',
  adminMarketJudgementDelayHistoryEmpty: '지연 기록이 없습니다.',
  // 늦은 갱신 경고(오너 답 (2)): 판정 지연인 시장의 지금의 기록의 다음 검토 시각이 지났다.
  adminMarketJudgementDelayLate:
    '다음 검토 시각이 지났습니다. 공개 상세에는 갱신 대기로 보입니다. 새 지연 기록으로 사유와 다음 검토 시각을 알려 주세요. 시각이 지난 것만으로 결과가 생기지는 않습니다.',
  // 장기 지연 경고(오너 답 (3)): 장기 지연 기한(예정 판정 시각 + 장기 지연 기한의 날수)이 지난 거래 마감 시장의
  // 판정 칸 맨 위. 규칙의 처리를 판정 등록으로 적용한다(무효도 등록과 다른 관리자의 승인, #152). 목록은 운영
  // 대기열의 판정 대기·지연(#145, ADR-0163 — 거래 마감 줄의 '장기 지연 기한 도달', 145-17). 처리 칸의
  // 이름은 M15-D13이 넓힌 것이다(#400, ADR-0221).
  adminMarketJudgementLongDelay:
    '장기 지연 기한이 지났습니다. 규칙의 취소·연기·자료 미발표 처리를 적용하려면 판정을 등록하고 다른 관리자의 승인을 받습니다. 자동으로 처리되는 것은 없습니다.',
  adminMarketJudgementLongDelayDeadline: '장기 지연 기한',
  // 기록 창. 사유는 지금의 기록의 것으로 채워 열고(바꾸지 않으면 같은 사유로 새 기록), 다음 검토 시각은 비워 연다.
  adminMarketJudgementDelayTitle: '판정 지연을 기록합니다',
  adminMarketJudgementDelayBody:
    '지연 사유와 다음 검토 시각이 공개 상세에 바로 보입니다. 기록한 관리자와 기록 시각은 관리자 화면에만 남습니다. 시장의 상태와 결과는 바뀌지 않고, 기록은 고치거나 지울 수 없습니다.',
  adminMarketJudgementDelayReasonHint:
    '공개 상세에 그대로 보이는 한 문장입니다. 관리자의 이름, 예상하는 결과, 승인되지 않은 판정 정정은 적지 않습니다. 500자까지 쓸 수 있습니다.',
  // '7일'은 JUDGEMENT_DELAY_REVIEW_MAX_DAYS(출시 설정이 아닌 고정값, 오너 답 (1))다. 이 문장과 거절 문장의
  // '7일'은 lib/market-judgement-delay.test가 그 값에 맞춰 본다.
  adminMarketJudgementDelayNextReviewHint:
    '지금부터 7일 안의 시각을 한국 시간으로 적습니다. 그 시각이 지나도 결과는 생기지 않고, 새 기록이 없으면 공개 상세에 갱신 대기로 보입니다.',
  adminMarketJudgementDelayConfirm: '기록',
  adminMarketJudgementDelayRecorded: '판정 지연을 기록했습니다.',
  // 기록의 거절(VALIDATION_ERROR가 짚는 곳마다, MARKET_JUDGEMENT_DELAY_REFUSALS). 시각의 두 거절은 서버가
  // 데이터베이스 시계로 다시 본다.
  errMarketJudgementDelayReason: '지연 사유를 1~500자로 입력해 주세요.',
  errMarketJudgementDelayNextReviewTime: '날짜와 시각으로 입력해 주세요.',
  errMarketJudgementDelayNextReviewAfter: '다음 검토 시각은 지금보다 뒤여야 합니다.',
  errMarketJudgementDelayNextReviewTooFar: '다음 검토 시각은 지금부터 7일 안이어야 합니다.',
  errMarketJudgementDelayStatus:
    '거래 마감이나 잠정 결과인 시장만 판정 지연을 기록할 수 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementDelayNotDelayed:
    '이 시장은 지금 판정 지연으로 보이지 않아 기록할 수 없습니다. 화면을 새로 고쳐 주세요.',
  // 판정 승인 대기 (GET /admin/market-judgements): 기다리는 판정 등록, 오래 기다린 것부터. 검수 대기 화면의
  // 넷째 묶음이다. 예정 판정 시각 전의 판정은 그렇다고 표시하고, 판정 정정(#176)은 '판정 정정 v1 → v2'로
  // 표시한다.
  adminMarketJudgements: '판정 승인 대기',
  adminMarketJudgementsIntro:
    '승인을 기다리는 판정입니다. 오래 기다린 것부터 보입니다. 등록한 관리자가 아닌 관리자가 시장 상세에서 승인하거나 반려합니다.',
  adminMarketJudgementsEmpty: '승인을 기다리는 판정이 없습니다.',
  adminMarketJudgementsColTitle: '질문',
  adminMarketJudgementsColStatus: '상태',
  adminMarketJudgementsColResult: '결과',
  adminMarketJudgementsColRequestedBy: '등록한 관리자',
  adminMarketJudgementsColRequestedAt: '등록 시각',
  adminMarketJudgementsColScheduledJudgementAt: '예정 판정',
  adminMarketJudgementsColCloseAt: '거래 마감',
  adminMarketJudgementsEarly: '예정 판정 전',
  adminMarketJudgementsCorrection: '판정 정정',
  // 판정 오류 사건 (#144 1부, ADR-0165; 오너 답 144-3·144-4·144-8·144-13·144-14·144-19): 결과 확정 뒤 시장의
  // 관리자 상세 판정 칸 아래. 한 관리자가 오류 내용·근거·올바른 결과로 등록하고, 등록하지 않았고 지급한 판정을
  // 등록하지도 않은 다른 관리자가 사유와 함께 오류 확인(지급 완료 뒤에만)하거나 기각한다. 등록한 관리자는 결정
  // 전에 철회한다. 관리자 화면은 지급 전 정정(#176)의 '판정 정정'과 구분해 '판정 오류 사건'이라 부른다(144-19).
  // 등록 창의 안내는 확인되면 공개되는 것을 미리 말한다(ADR-0121 결정 6, 체크 칸 없음).
  adminMarketJudgementIncident: '판정 오류 사건',
  adminMarketJudgementIncidentIntro:
    '결과 확정 뒤에 드러난 판정 오류를 다룹니다. 한 관리자가 오류 내용·근거·올바른 결과로 사건을 등록하고, 등록하지 않았고 지급한 판정을 등록하지도 않은 다른 관리자가 사유와 함께 오류 확인하거나 기각합니다. 오류 확인은 지급이 끝난 뒤에 할 수 있고, 확인하면 공개 판정 기록에 판정 정정이 올라가며 시장 상세의 결과·주제 결과·관련 시장이 정정된 결과를 따릅니다. 원래 판정과 정산 기록, 지급한 Coin은 그대로입니다. 한 시장에 확인된 사건은 하나입니다.',
  adminMarketJudgementIncidentRegister: '사건 등록',
  adminMarketJudgementIncidentRegisterTitle: '판정 오류 사건 등록',
  adminMarketJudgementIncidentRegisterBody:
    '결과 확정 뒤에 드러난 판정 오류를 적습니다. 등록만으로는 아무것도 바뀌지 않습니다. 다른 관리자가 오류 확인하면 올바른 결과와 오류 내용·근거·수집 시각이 판정 정정으로 모든 방문자에게 보입니다. 관리자 신원과 검토 사유는 공개되지 않습니다.',
  adminMarketJudgementIncidentRegistered: '판정 오류 사건을 등록했습니다.',
  adminMarketJudgementIncidentCorrectedResult: '올바른 결과',
  adminMarketJudgementIncidentCorrectedResultHint: '지급한 결과와 다른 결과를 고릅니다.',
  adminMarketJudgementIncidentPaidResult: '지급한 결과',
  adminMarketJudgementIncidentPaidVersion: '지급한 판정',
  adminMarketJudgementIncidentDescription: '오류 내용',
  adminMarketJudgementIncidentDescriptionHint:
    '무엇이 잘못되었는지 1~500자로 적습니다. 오류 확인되면 모든 방문자에게 보입니다.',
  adminMarketJudgementIncidentEvidence: '근거',
  adminMarketJudgementIncidentLinksHint:
    '오류를 보여 주는 링크를 1~5개 적습니다. 오류 확인되면 모든 방문자에게 보입니다.',
  adminMarketJudgementIncidentCollectedAt: '근거 수집 시각',
  adminMarketJudgementIncidentCollectedAtHint: '한국 시간으로 적습니다. 지금보다 뒤일 수 없습니다.',
  adminMarketJudgementIncidentPending: '검토를 기다리는 사건',
  adminMarketJudgementIncidentConfirmed: '확인된 사건',
  adminMarketJudgementIncidentRegisteredBy: '등록한 관리자',
  adminMarketJudgementIncidentRegisteredAt: '등록 시각',
  adminMarketJudgementIncidentConfirmedBy: '오류 확인한 관리자',
  adminMarketJudgementIncidentReviewReason: '검토 사유',
  adminMarketJudgementIncidentReviewReasonHint: '관리자에게만 보입니다. 1~500자로 적습니다.',
  adminMarketJudgementIncidentConfirm: '오류 확인',
  adminMarketJudgementIncidentDismiss: '기각',
  adminMarketJudgementIncidentRetract: '철회',
  // 144-13: 결과 확정·지급 중에는 등록·기각·철회만 하고 오류 확인 단추는 이 말과 함께 꺼 둔다.
  adminMarketJudgementIncidentConfirmWaits: '지급이 끝난 뒤 확인할 수 있습니다.',
  // 144-4: 지급한 판정 버전을 등록한 관리자는 검토(오류 확인·기각)를 하지 못한다. 등록은 할 수 있다.
  adminMarketJudgementIncidentRegistrantNote:
    '지급한 판정을 등록한 관리자는 이 사건을 오류 확인하거나 기각할 수 없습니다.',
  adminMarketJudgementIncidentOwnNote:
    '내가 등록한 사건은 다른 관리자가 오류 확인하거나 기각합니다.',
  adminMarketJudgementIncidentUnregistrableStatus:
    '결과 확정 뒤의 시장에서 사건을 등록할 수 있습니다.',
  adminMarketJudgementIncidentUnregistrableLegacy:
    '판정 버전이 없는 이전 방식의 시장이라 사건을 등록할 수 없습니다.',
  // 144-14: 확인된 사건이 있으면 새 사건을 받지 않는다. 기각·철회 뒤에는 다시 등록할 수 있다.
  adminMarketJudgementIncidentUnregistrableConfirmed: '확인된 사건이 있어 새 사건을 받지 않습니다.',
  adminMarketJudgementIncidentUnregistrablePending:
    '검토를 기다리는 사건이 있습니다. 한 시장에 기다리는 사건은 하나입니다.',
  adminMarketJudgementIncidentLog: '사건 기록',
  adminMarketJudgementIncidentLogEmpty: '등록된 판정 오류 사건이 없습니다.',
  adminMarketJudgementIncidentStatusPending: '검토 중',
  adminMarketJudgementIncidentStatusApproved: '오류 확인',
  adminMarketJudgementIncidentStatusRejected: '기각',
  adminMarketJudgementIncidentStatusRetracted: '철회',
  adminMarketJudgementIncidentDecidedBy: '결정한 관리자',
  adminMarketJudgementIncidentRetractedAt: '철회 시각',
  adminMarketJudgementIncidentConfirmTitle: '판정 오류 확인',
  adminMarketJudgementIncidentConfirmBody:
    '오류 확인하면 공개 판정 기록에 판정 정정(정정된 결과·원래 결과·오류 내용·근거)이 바로 올라가고, 시장 상세의 결과·주제 결과·관련 시장이 정정된 결과를 따릅니다. 원래 판정과 정산 기록, 지급한 Coin은 그대로이고, 오류 확인은 되돌릴 수 없습니다. 검토 사유는 관리자에게만 보입니다.',
  adminMarketJudgementIncidentConfirmDone: '판정 오류를 확인했습니다.',
  adminMarketJudgementIncidentDismissTitle: '판정 오류 사건 기각',
  adminMarketJudgementIncidentDismissBody:
    '기각하면 사건은 공개되지 않고 사건 기록에만 남습니다. 기각한 뒤에는 새 사건을 등록할 수 있습니다. 검토 사유는 관리자에게만 보입니다.',
  adminMarketJudgementIncidentDismissed: '판정 오류 사건을 기각했습니다.',
  adminMarketJudgementIncidentRetractTitle: '판정 오류 사건 철회',
  adminMarketJudgementIncidentRetractBody:
    '등록한 사건을 거둡니다. 사건은 공개되지 않고 사건 기록에만 남으며, 새 사건을 등록할 수 있습니다. 철회할까요?',
  adminMarketJudgementIncidentRetracted: '판정 오류 사건을 철회했습니다.',
  adminMarketJudgementIncidentChanged:
    '이 사건이 그사이 결정되거나 철회되었습니다. 창을 닫고 화면을 확인해 주세요.',
  // 관리자 상세의 결과 줄: 지급한 결과 → 판정 정정 정정된 결과(시장 행의 결과는 지급한 결과 그대로다).
  adminMarketResultCorrected: '판정 정정',
  // 사건의 거절(VALIDATION_ERROR가 짚는 곳마다, MARKET_JUDGEMENT_INCIDENT_REFUSALS).
  errMarketJudgementIncidentResult: '올바른 결과를 골라 주세요.',
  errMarketJudgementIncidentSameResult: '지급한 결과와 같은 결과입니다. 다른 결과를 골라 주세요.',
  errMarketJudgementIncidentDescription: '오류 내용을 1~500자로 입력해 주세요.',
  errMarketJudgementIncidentStatus:
    '결과 확정 뒤의 시장에서만 할 수 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementIncidentNotSettled:
    '지급이 끝난 뒤 확인할 수 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementIncidentLegacy:
    '판정 버전이 없는 이전 방식의 시장이라 사건을 다룰 수 없습니다.',
  errMarketJudgementIncidentConfirmed:
    '이 시장에는 이미 확인된 사건이 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementIncidentPending: '검토를 기다리는 사건이 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementIncidentRegistrant:
    '지급한 판정을 등록한 관리자는 이 사건을 오류 확인하거나 기각할 수 없습니다.',
  errMarketJudgementIncidentRequester: '내가 등록한 사건은 다른 관리자가 결정합니다.',
  // 사건 등록의 no_decider: 등록자에 더해 지급한 판정의 등록자도 빠지므로(144-4) 이해충돌만 탓하지 않는다.
  errMarketJudgementIncidentNoDecider:
    '이 사건을 검토할 다른 관리자가 없습니다. 등록한 관리자, 지급한 판정을 등록한 관리자, 이해충돌이 있는 관리자는 검토할 수 없습니다.',
  errMarketJudgementIncidentUnknown: '이 시장의 사건이 아닙니다. 화면을 새로 고쳐 주세요.',
  // 판정 오류 사건 검토 대기 (GET /admin/market-judgement-incidents): 검수 대기 화면에서 판정 승인 대기 다음.
  adminMarketJudgementIncidents: '판정 오류 사건 검토 대기',
  adminMarketJudgementIncidentsIntro:
    '검토를 기다리는 판정 오류 사건입니다. 오래 기다린 것부터 보입니다. 등록한 관리자도, 지급한 판정을 등록한 관리자도 아닌 관리자가 시장 상세에서 오류 확인하거나 기각합니다. 오류 확인은 지급이 끝난 뒤에 할 수 있습니다.',
  adminMarketJudgementIncidentsEmpty: '검토를 기다리는 판정 오류 사건이 없습니다.',
  adminMarketJudgementIncidentsColTitle: '질문',
  adminMarketJudgementIncidentsColStatus: '상태',
  adminMarketJudgementIncidentsColOriginal: '지급한 결과',
  adminMarketJudgementIncidentsColCorrected: '올바른 결과',
  // 보상 요청(#144 2부)도 같은 표에 오므로 '등록·요청'이다(ADR-0166 T13).
  adminMarketJudgementIncidentsColRequestedBy: '등록·요청한 관리자',
  adminMarketJudgementIncidentsColRequestedAt: '등록·요청 시각',
  // 판정 오류 보상 (#144 2부, ADR-0166; 오너 답 144-1·144-2·144-4·144-6·144-7·144-12·144-15·144-16·
  // 144-19): 확인된 사건이 있는 시장의 관리자 상세, 판정 오류 사건 아래. 서버가 정산 기록으로 계산한 대상
  // 계정·금액(관리자는 고치지 않는다)을 한 관리자가 회원에게 보일 사유와 함께 요청하고, 요청하지 않았고 지급한
  // 판정을 등록하지도 않은 다른 관리자가 승인하면 같은 거래에서 계정마다 한 번 지급한다. 반려는 사유만 받는다
  // (정리 목적의 반려, ADR-0120 결정 5). 사건 쪽 낱말과 섞지 않게 이 접두어를 따로 쓴다(ADR-0165의 문구 검사).
  adminMarketJudgementCompensation: '판정 오류 보상',
  adminMarketJudgementCompensationIntro:
    '확인된 판정 오류 사건의 보상입니다. 서버가 각 계정의 정산 기록으로 올바른 결과였다면 받았을 지급과 실제로 받은 지급의 차이를 YES·NO를 합쳐 계산하고, 0보다 큰 계정만 대상으로 삼습니다. 관리자는 계정과 금액을 고치지 않습니다. 한 관리자가 회원에게 보일 사유와 함께 보상 요청하고, 요청하지 않았고 지급한 판정을 등록하지도 않은 다른 관리자가 보상 승인하면 그때 대상 계정마다 한 번 지급합니다. 탈퇴한 계정은 탈퇴로 지급 못 함으로 남고, 계정 제한 중인 계정도 받습니다. 더 받은 계정에서 회수하지 않습니다.',
  adminMarketJudgementCompensationPreview: '지금 계산한 보상',
  adminMarketJudgementCompensationSummary: '대상 계정 {n}개 · 총 {coin}',
  adminMarketJudgementCompensationClosedCount: '탈퇴 {n}개',
  adminMarketJudgementCompensationBlockedCount: '원장 확인 필요 {n}개',
  adminMarketJudgementCompensationNone: '더 받을 계정이 없어 보상 대상이 없습니다.',
  adminMarketJudgementCompensationHeld:
    '원장 대사로 보류된 시장이라 보상을 요청하거나 승인할 수 없습니다. 대사 보류를 먼저 복구해 주세요.',
  // 144-16: 원장 확인이 필요한 계정이 하나라도 있으면 승인 전체를 막고 어느 계정인지 대상 계정 목록에 보인다.
  adminMarketJudgementCompensationBlockedNote:
    '원장 확인 필요 계정 {n}개가 있어 보상을 승인할 수 없습니다. 대상 계정 보기에서 확인하고 대사 정정으로 고친 뒤 다시 승인해 주세요.',
  adminMarketJudgementCompensationRequest: '보상 요청',
  adminMarketJudgementCompensationRequestTitle: '판정 오류 보상 요청',
  adminMarketJudgementCompensationRequestBody:
    '서버가 계산한 대상 계정과 금액을 이 요청에 고정합니다. 다른 관리자가 승인하면 그때 지급합니다. 회원에게 보일 사유는 보상받은 회원의 지갑 이용 내역에 그대로 보이고, 요청 사유는 관리자에게만 보입니다.',
  adminMarketJudgementCompensationRequested: '보상을 요청했습니다.',
  adminMarketJudgementCompensationReason: '요청 사유',
  adminMarketJudgementCompensationReasonHint: '관리자에게만 보입니다. 1~500자로 적습니다.',
  adminMarketJudgementCompensationUserReason: '회원에게 보일 사유',
  adminMarketJudgementCompensationUserReasonHint:
    '보상받은 회원의 지갑 이용 내역에 보입니다. 관리자 이름이나 내부 검토 내용은 적지 않습니다. 1~500자로 적습니다.',
  adminMarketJudgementCompensationUnrequestable:
    '승인을 기다리는 보상 요청이 있습니다. 한 사건에 기다리는 요청은 하나입니다.',
  adminMarketJudgementCompensationPending: '승인을 기다리는 보상 요청',
  adminMarketJudgementCompensationRequestedBy: '요청한 관리자',
  adminMarketJudgementCompensationRequestedAt: '요청 시각',
  adminMarketJudgementCompensationApprove: '보상 승인',
  adminMarketJudgementCompensationReject: '보상 반려',
  adminMarketJudgementCompensationRetract: '철회',
  adminMarketJudgementCompensationOwnNote:
    '내가 요청한 보상은 다른 관리자가 승인하거나 반려합니다.',
  // 144-4: 지급한 판정의 등록자는 보상 승인만 못 한다. 반려는 정리 목적의 반려라 할 수 있다(ADR-0120 결정 5).
  adminMarketJudgementCompensationRegistrantNote:
    '지급한 판정을 등록한 관리자는 이 보상을 승인할 수 없습니다. 반려는 할 수 있습니다.',
  adminMarketJudgementCompensationPaid: '지급한 보상',
  adminMarketJudgementCompensationPaidSummary: '대상 계정 {n}개 중 {m}개 지급 · 총 {coin}',
  adminMarketJudgementCompensationClosedUnpaid: '탈퇴로 지급 못 함 {n}개',
  adminMarketJudgementCompensationApprovedBy: '승인한 관리자',
  adminMarketJudgementCompensationDecisionReason: '결정 사유',
  adminMarketJudgementCompensationDecisionReasonHint: '관리자에게만 보입니다. 1~500자로 적습니다.',
  adminMarketJudgementCompensationRecipients: '대상 계정',
  adminMarketJudgementCompensationRecipientsShow: '대상 계정 보기',
  adminMarketJudgementCompensationRecipientsHide: '대상 계정 닫기',
  adminMarketJudgementCompensationRecipientsEmpty: '대상 계정이 없습니다.',
  // 대상 계정 표의 머리(열 이름 — 금액은 그 계정의 보상액, 상태는 아래 넷).
  adminMarketJudgementCompensationRecipientsColAccount: '계정',
  adminMarketJudgementCompensationRecipientsColAmount: '보상액',
  adminMarketJudgementCompensationRecipientsColState: '상태',
  adminMarketJudgementCompensationStatePending: '지급 대기',
  adminMarketJudgementCompensationStateBlocked: '원장 확인 필요',
  adminMarketJudgementCompensationStateClosed: '탈퇴로 지급 못 함',
  adminMarketJudgementCompensationStatePaid: '지급 완료',
  adminMarketJudgementCompensationLog: '보상 요청 기록',
  adminMarketJudgementCompensationLogEmpty: '보상 요청이 없습니다.',
  adminMarketJudgementCompensationStatusPending: '승인 대기',
  adminMarketJudgementCompensationStatusApproved: '지급 완료',
  adminMarketJudgementCompensationStatusRejected: '반려',
  adminMarketJudgementCompensationStatusRetracted: '철회',
  adminMarketJudgementCompensationDecidedBy: '결정한 관리자',
  adminMarketJudgementCompensationRetractedAt: '철회 시각',
  adminMarketJudgementCompensationApproveTitle: '판정 오류 보상 승인',
  adminMarketJudgementCompensationApproveBody:
    '승인하면 이 요청에 고정된 대상 계정마다 한 번씩 바로 지급하고, 받은 회원에게 알림을 보냅니다. 탈퇴한 계정은 탈퇴로 지급 못 함으로 남습니다. 승인은 되돌릴 수 없습니다. 결정 사유는 관리자에게만 보입니다.',
  adminMarketJudgementCompensationApproved: '보상을 승인하고 지급했습니다.',
  adminMarketJudgementCompensationRejectTitle: '판정 오류 보상 반려',
  adminMarketJudgementCompensationRejectBody:
    '반려하면 아무것도 지급되지 않고 새 보상 요청을 올릴 수 있습니다(회원에게 보일 사유를 고칠 때처럼). 결정 사유는 관리자에게만 보입니다.',
  adminMarketJudgementCompensationRejected: '보상 요청을 반려했습니다.',
  adminMarketJudgementCompensationRetractTitle: '보상 요청 철회',
  adminMarketJudgementCompensationRetractBody:
    '요청한 보상을 거둡니다. 아무것도 지급되지 않고 새 보상 요청을 올릴 수 있습니다. 철회할까요?',
  adminMarketJudgementCompensationRetracted: '보상 요청을 철회했습니다.',
  adminMarketJudgementCompensationChanged:
    '이 보상 요청이 그사이 결정되거나 철회되었습니다. 창을 닫고 화면을 확인해 주세요.',
  // 보상의 거절(VALIDATION_ERROR가 짚는 곳마다, MARKET_JUDGEMENT_COMPENSATION_REFUSALS).
  errMarketJudgementCompensationIncident:
    '확인된 판정 오류 사건이 없습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementCompensationHeld:
    '원장 대사로 보류된 시장이라 보상을 다룰 수 없습니다. 대사 보류를 먼저 복구해 주세요.',
  errMarketJudgementCompensationPending:
    '승인을 기다리는 보상 요청이 있습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementCompensationPaid:
    '이 사건의 보상은 이미 지급했습니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementCompensationNone: '더 받을 계정이 없어 보상할 대상이 없습니다.',
  errMarketJudgementCompensationStale:
    '요청한 뒤 대상 계정이나 금액이 달라졌습니다. 이 요청을 반려하고 다시 요청해 주세요.',
  errMarketJudgementCompensationBlocked:
    '원장 확인 필요 계정이 있어 승인할 수 없습니다. 대상 계정 보기에서 확인하고 대사 정정으로 고친 뒤 다시 승인해 주세요.',
  errMarketJudgementCompensationRegistrant:
    '지급한 판정을 등록한 관리자는 이 보상을 승인할 수 없습니다.',
  errMarketJudgementCompensationRequester:
    '내가 요청한 보상은 다른 관리자가 승인하거나 반려합니다.',
  errMarketJudgementCompensationNoDecider:
    '이 보상을 승인할 다른 관리자가 없습니다. 요청한 관리자, 지급한 판정을 등록한 관리자, 이해충돌이 있는 관리자는 승인할 수 없습니다.',
  errMarketJudgementCompensationUnknown: '이 시장의 보상 요청이 아닙니다. 화면을 새로 고쳐 주세요.',
  errMarketJudgementCompensationReason: '요청 사유를 1~500자로 입력해 주세요.',
  errMarketJudgementCompensationUserReason: '회원에게 보일 사유를 1~500자로 입력해 주세요.',
  // 검토 대기 표의 보상 승인 줄(ADR-0166 T13: 사건 검토와 한 표, 요청 시각 순).
  adminMarketJudgementCompensationQueueIntro:
    '보상 요청도 이 표에서 기다립니다. 요청하지 않았고 지급한 판정을 등록하지도 않은 관리자가 시장 상세에서 보상 승인합니다. 보상 반려는 요청한 관리자가 아니면 할 수 있습니다.',
  adminMarketJudgementCompensationQueueColKind: '종류',
  adminMarketJudgementCompensationQueueKindIncident: '사건 검토',
  adminMarketJudgementCompensationQueueKindCompensation: '보상 승인',
  // 관리자 상세의 거래 현황: 체결·포지션에서 나온 값만 보인다(직접 AMM 상태는 #125에서 지웠다).
  adminMarketTradeStats: '거래 현황',
  tradeStatsLastPrice: '현재가',
  tradeStatsOpenInterestYes: '미결제 YES',
  tradeStatsOpenInterestNo: '미결제 NO',
  marketTradeCount: '거래 수',
  marketTraderCount: '참여자 수',
  marketVolume: '거래량',
  marketShare: '공유',
  marketShareCopied: '시장 링크를 복사했습니다.',
  marketShareFailed: '시장 링크를 공유하지 못했습니다. 주소창의 링크를 복사해 주세요.',
  marketTradingClose: '거래 마감',
  marketRuleClose: '규칙상 거래 마감',
  marketJudgementAt: '판정 예정',
  marketFinalCheckBy: '최종 확인 기한',
  marketCoreRules: '핵심 규칙',
  marketJudgementSource: '판정 출처',
  marketPayoutCriteria: '지급·정산 기준',
  marketPayoutPerContract: '결과별 1계약 지급액',
  marketPayoutVoid: '무효(VOID)',
  marketPayoutVoidExample:
    '예를 들어 YES 1계약을 {price}에 샀다면 무효일 때 {amount}을 받아 {loss}의 손실이 생깁니다.',
  marketPayoutExampleTitle: '내 보유량 기준 지급 예시',
  marketPayoutIf: '{result}면 {amount}',
  marketPayoutLogin:
    '로그인하면 이 시장에서 보유한 계약 수에 따라 결과별 지급 예시를 볼 수 있습니다.',
  marketPayoutEmpty:
    '현재 로그인한 계정에는 이 시장의 보유 계약이 없습니다. 위 표는 1계약 기준입니다.',
  marketPayoutPaid: '내 지급액',
  marketPayoutPaidLogin: '로그인하면 이 시장의 내 지급액을 확인할 수 있습니다.',
  marketPayoutPaidEmpty: '이 시장의 내 지급액 기록이 없습니다.',
  marketPayoutPaidNote: '계약별 지급 내역은 내 포지션에서 확인하세요.',
  marketPayoutCancelled: '취소된 시장에는 지급액이 없습니다.',
  marketPayoutUnavailable: '지급 정보를 확인할 수 없습니다. 내 포지션에서 다시 시도해 주세요.',
  marketCorrectContract: '정답 계약당',
  marketIncorrectContract: '오답 계약당',
  marketVoidContract: '무효(VOID) 시 YES·NO 계약당',
  marketOpenAt: '연 시각',
  marketResolvedResult: '결과',
  marketConfirmedResult: '확정 결과',
  // 결과 확정 시각: 잠정 결과가 이의 기한을 지나 확정된 순간 — 판정 이의가 잡아 두었으면 마지막 기각 뒤(#175)
  // (주제 결과의 확정 시각과 같다, ADR-0095 결과 5).
  marketResolvedAt: '결과 확정 시각',
  marketSettledAt: '정산 시각',
  marketCreatedAt: '생성',
  marketUpdatedAt: '수정',
  marketCreatedBy: '생성자',
  adminMarketEvents: '이벤트 로그',
  adminNoEvents: '기록이 없습니다.',
  eventCreated: '생성',
  eventOpened: '열림',
  eventClosed: '마감',
  // 판정(#152): 다른 관리자가 승인하면 거래 마감 → 잠정 결과(provisional, 행위자는 승인한 관리자; 판정 버전,
  // 결과, 이의 기한), 이의 기한이 지나면 워커가 잠정 결과 → 결과 확정(resolved; 판정 버전, 결과 — 판정 이의가
  // 잡아 두었으면 마지막 기각 뒤, #175, 행위자 없음). 판정 정정(#176)의 승인은 상태를 바꾸지 않는 '판정 정정'
  // 하나를 남긴다(행위자는 승인한 관리자; 이전 → 새 판정 버전과 결과, 새 이의 기한, 정정으로 종결한 판정 이의의
  // 수). 판정 지연 기록(#142)도 상태를 바꾸지 않는 '판정 지연 기록' 하나를 남긴다(행위자는 기록한 관리자;
  // 지연 사유, 다음 검토 시각, 기록 당시의 상태와 판정 버전). #152 전의
  // 결과 확정 기록은 관리자 한 명이 바로 확정한 판정이다(결과, 메모, 근거 URL). 워커가 결과 확정 → 지급
  // 중으로 옮기고(settling) 지급 중 → 지급 완료로 끝낸다(finalized). 이름은 그 상태의 라벨을 따른다
  // (ADR-0093 결정 1의 12, #174).
  eventProvisional: '잠정 결과 공개',
  eventResolved: '결과 확정',
  eventJudgementVersion: '판정 버전',
  eventDisputeDeadline: '이의 기한',
  eventJudgementCorrected: '판정 정정',
  // '정정으로 종결한 판정 이의 2건': 뒤에 수와 adminMarketDisputesHoldingUnit이 붙는다.
  eventClosedDisputes: '정정으로 종결한 판정 이의',
  eventJudgementDelayRecorded: '판정 지연 기록',
  eventNextReviewAt: '다음 검토 시각',
  eventResolveNote: '메모',
  eventResolveEvidence: '근거 URL',
  eventSettling: '지급 시작',
  eventFinalized: '지급 완료',
  // 초안의 규칙 수정(#23). 개장 뒤의 규칙은 보충(#80)으로만 바뀌고, 그 승인이 '규칙 보충' 하나를 남긴다:
  // 만든 버전, 바뀐 항목, 사유. 행위자는 승인한 관리자고, 요청한 관리자는 보충 기록이 보인다.
  eventRulesEdited: '규칙 수정',
  eventRulesSupplemented: '규칙 보충',
  eventRulesVersion: '규칙 버전',
  // 개설 검수의 기록(#78): 검수 제출(초안 → 검수 중), 승인(→ 개장 예정), 반려(→ 초안), 되돌리기(검수 중·개장
  // 예정 → 초안), 예정 개장 시각 변경(상태는 그대로). 검수 기록과 이벤트 로그가 같은 이름을 쓴다.
  eventSubmitted: '검수 제출',
  eventApproved: '승인',
  eventRejected: '반려',
  eventReverted: '초안으로 되돌림',
  eventOpenRescheduled: '예정 개장 시각 변경',
  // 승인 해제(#404, M15-D10): 개장 예정 → 검수 중, 행위자는 내용이나 유동성 설정을 고친 관리자.
  eventApprovalReleased: '승인 해제',
  // 결과 선공개 의심 보류와 해제(#406, M15-D12): 상태는 그대로, 행위자는 건·푼 관리자.
  eventKnownResultHoldSet: '결과 선공개 의심 보류',
  eventKnownResultHoldReleased: '결과 선공개 의심 보류 해제',
  // 시드 개장 예정 (ADR-0210): 시드가 아무도 손대지 않은 자기 초안을 개장 예정으로 공개한 기록(초안 → 개장
  // 예정, 행위자는 시드 관리자)과, 거래 마감 시각에 워커가 시드 개장 예정 시장을 초안으로 내린 기록(개장
  // 예정 → 초안, 행위자 시스템, 알림 없음). 시드 목록이 넣은 시장은 '생성' 하나가 곧바로 개장 예정이다.
  eventSeedScheduled: '시드 개장 예정 공개',
  eventSeedWithdrawn: '시드 개장 예정 내림',
  // 가격 보호 폭 변경(#119): 상태는 그대로이고, 이전·이후 폭과 사유를 보인다(행위자는 바꾼 관리자).
  eventPriceProtectionChanged: '가격 보호 폭 변경',
  // 거래 일시 중단(#114): 일시 중단(거래 중 → 거래 일시 중단, 행위자는 멈춘 관리자; 사유와 조기 결과의 공개
  // 시각), 재개(→ 거래 중, 행위자는 승인한 관리자; 검토 결과), 그리고 승인한 조기 마감은 마감 기록(closed)에
  // source 'early_close'로 남아 '조기 마감'으로 보인다. 요청한 관리자는 일시 중단 기록이 보인다.
  eventPaused: '일시 중단',
  eventResumed: '재개',
  eventEarlyClosed: '조기 마감',
  eventSystem: '시스템',
  // 시장 취소(#20): 거래 마감 시각에 워커가(행위자 시스템), 승인한 조기 마감이(행위자는 승인한 관리자) 사람
  // 계정이 낀 체결을 하나도 찾지 못하면 마감 대신 취소로 옮기고, 개장 예정 시장은 요청하지 않은 관리자가 승인한
  // 취소 요청으로 취소된다. 이름은 그 상태의 라벨을 따르고, 경로·시각·사유(자동 취소는 시스템 문장, 운영자
  // 취소는 요청 사유)와 조기 마감의 검토 결과를 보인다.
  eventCancelled: '취소',
  eventCancelSource: '취소 경로',
  eventCancelSourceJob: '거래 마감',
  eventCancelSourceEarlyClose: '조기 마감',
  eventCancelSourceOperator: '운영자 취소',
  eventCancelledAt: '취소 시각',
  eventCancelReason: '취소 사유',
  // 규칙 수정 기록(#23): 바뀐 항목의 이름(openItem…)을 ' · '로 잇고, 항목마다 이전·이후를 보인다. #23
  // 전의 기록은 규칙 글 하나의 이전·이후다.
  eventRulesItems: '바뀐 항목',
  eventRulesBefore: '이전',
  eventRulesAfter: '이후',
  payloadUnreadable: '표시할 수 없는 내용',
  // 관리자 상세의 관련 시장 (#65, ADR-0068): 지금 연결된 시장(모든 상태)과 해제, 제목으로 찾아 연결.
  // 연결·해제는 담당자와 시각만 기록에 남고 사유는 받지 않는다(ADR-0061 결정 1의 19).
  adminRelatedMarkets: '관련 시장',
  // 안내 한 줄은 세 문장을 잇는다(lib/related-markets.ts `relatedHint`). 둘째 문장은 상세에 보이지 않는
  // 시장(ADR-0093 결정 3의 #174 행: 취소와 무효 결과, 그리고 사용자에게 보이지 않는 초안·검수 중)을 화면의
  // 상태 라벨(MARKET_STATUS_LABEL)과 결과 라벨(marketResultVoid)로 적어 같은 카드의 배지와 같다.
  adminRelatedHint: '공개된 대표 주제가 없는 시장의 상세에만 연결한 시장이 보입니다.',
  adminRelatedHintHiddenStatusTail: '인 시장과 결과가',
  // 144-19 (다): 무효 결과에는 판정 정정으로 무효가 된 시장도 든다(정정된 결과를 따른다, 144-5).
  adminRelatedHintHiddenResultTail: '인 시장(정정된 결과 포함)은 상세에 보이지 않습니다.',
  adminRelatedHintNoEffect: '연결은 두 시장의 규칙·거래·판정·정산을 바꾸지 않습니다.',
  adminRelatedEmpty: '연결된 관련 시장이 없습니다.',
  adminRelatedLinkedAt: '연결',
  adminRelatedUnlink: '연결 해제',
  adminRelatedUnlinkTitle: '관련 시장 연결을 해제합니다',
  adminRelatedUnlinkBody:
    '직접 연결을 해제해도 대표 주제가 같으면 관련 시장에 계속 보일 수 있습니다. 해제할까요?',
  adminRelatedUnlinked: '관련 시장 연결을 해제했습니다.',
  adminRelatedSearchLabel: '연결할 시장 찾기',
  adminRelatedSearchPlaceholder: '시장 제목의 일부',
  adminRelatedSearchSubmit: '찾기',
  adminRelatedSearchEmpty: '제목에 이 글자가 들어간 시장이 없습니다.',
  adminRelatedLink: '연결',
  adminRecommendation: '운영 추천',
  adminRecommendationHint:
    '저장한 시각부터 추천합니다. 거래가 중단되거나 마감되면 추천도 끝납니다.',
  adminRecommendationSlot: '주요 이슈 자리',
  adminRecommendationNone: '자리 없이 추천',
  adminRecommendationHours: '추천 시간 (1~72시간)',
  adminRecommendationCurrent: '추천 종료 예정',
  adminRecommendationSave: '추천 저장',
  adminRecommendationRemove: '추천 해제',
  adminRecommendationSaved: '운영 추천을 저장했습니다.',
  adminRecommendationRemoved: '운영 추천을 해제했습니다.',
  adminRecommendationBusy: '다른 시장이 사용 중인 자리입니다. 다른 자리를 골라 주세요.',
  adminRecommendationStale: '편성이 달라졌습니다. 현재 추천을 확인하고 다시 시도해 주세요.',
  adminRecommendationClosed: '거래 중인 시장만 추천할 수 있습니다.',
  adminRelatedLinked: '관련 시장을 연결했습니다.',
  adminRelatedAlreadyLinked: '연결됨',
  adminRelatedThisMarket: '이 시장',
  errRelatedSelf: '같은 시장끼리는 연결할 수 없습니다.',
  // 관리자 상세의 관련 소식 (#82, ADR-0184; 오너 답 82-2·82-5·82-6·82-7·82-10): 운영자가 소식마다
  // 제목·출처 이름·원문 링크·게시 시각(한국 시간)을 넣고 고치고 삭제한다. 관리자 한 명이 하고 담당자와
  // 시각만 기록에 남는다(사유·승인 없음). 개장 예정·거래 중·거래 일시 중단이고 거래 마감 전에만 쓸 수
  // 있고, 그 뒤에는 보이기만 한다. 상태 이름은 화면의 상태 라벨에서 온다(lib/admin-market-news.ts
  // `newsHint`).
  adminMarketNews: '관련 소식',
  adminMarketNewsHint: '시장 상세의 관련 소식에 게시 시각 최신순으로 보입니다.',
  adminMarketNewsHintEditableTail:
    '인 시장에 거래 마감 전까지 넣고 고치고 삭제할 수 있습니다. 마감 뒤에는 넣거나 고치거나 삭제할 수 없고, 넣은 소식은 그대로 보입니다.',
  adminMarketNewsHintNoEffect:
    '소식은 시장의 상태·가격·차트·판정을 바꾸지 않고, 판정의 출처가 아닙니다. 사유와 다른 관리자의 승인은 받지 않습니다.',
  adminMarketNewsEmpty: '넣은 소식이 없습니다.',
  adminMarketNewsTitle: '제목',
  adminMarketNewsSourceName: '출처 이름',
  adminMarketNewsSourceUrl: '원문 링크',
  adminMarketNewsPublishedAt: '게시 시각 (KST)',
  adminMarketNewsCreate: '소식 넣기',
  adminMarketNewsCreated: '소식을 넣었습니다.',
  adminMarketNewsEdit: '고치기',
  adminMarketNewsSaved: '소식을 고쳤습니다.',
  adminMarketNewsDelete: '삭제',
  adminMarketNewsDeleteTitle: '소식을 삭제합니다',
  adminMarketNewsDeleteBody:
    '삭제한 소식은 되살릴 수 없고, 시장 상세의 관련 소식에서 바로 없어집니다. 계속할까요?',
  adminMarketNewsDeleted: '소식을 삭제했습니다.',
  adminMarketNewsPublishedLabel: '게시',
  adminMarketNewsCreatedBy: '등록',
  adminMarketNewsEditedAt: '고침',
  adminMarketNewsNotPublic:
    '초안·검수 중인 시장에는 소식을 넣거나 고치거나 삭제할 수 없습니다. 개장 예정이 된 뒤에 해 주세요.',
  adminMarketNewsEnded:
    '거래 마감이나 취소 뒤에는 소식을 넣거나 고치거나 삭제할 수 없습니다. 넣은 소식은 시장 상세에 그대로 보입니다.',
  errMarketNewsTitle: '제목을 100자 이하의 한 줄로 입력해 주세요.',
  errMarketNewsSourceName: '출처 이름을 500자 이하의 한 줄로 입력해 주세요.',
  errMarketNewsSourceUrl: 'http 또는 https로 시작하는 500자 이하의 주소를 입력해 주세요.',
  errMarketNewsPublishedAtRequired: '게시 시각을 입력해 주세요.',
  errMarketNewsPublishedAtTime: '날짜와 시각으로 입력해 주세요.',
  errMarketNewsPublishedAtAfter: '게시 시각은 지금보다 늦을 수 없습니다.',
  // 82-10: 서버가 거절한 제목의 낱말을 그대로 되돌려 보인다 — {words}는 운영자가 적은 낱말이다
  // (ADR-0184 I-25). '예측'이 들면 장르 이름은 그대로 쓸 수 있다는 한 문장을 덧붙인다.
  errMarketNewsTitleExcluded:
    '제목에 쓸 수 없는 낱말이 있습니다: {words}. 이 낱말 없이 고쳐 적어 주세요.',
  errMarketNewsTitleGenreTail: " 장르 이름 '예측시장'은 그대로 쓸 수 있습니다.",
  errMarketNewsGone: '이미 삭제된 소식입니다. 목록을 다시 읽었습니다.',
  // 관리자 주제 (#81, ADR-0088; #409, ADR-0230): 만들기·고치기(주소·이름·소개·기간), 시장 넣기·빼기(제목으로
  // 찾기), 공지 쓰기·고치기·숨기기, 공개·비공개 전환. 지우는 기능은 없다(ADR-0069 결정 4의 #81 '공개 뒤',
  // 공지는 오너 결정 2026-10-19). 담당자와 시각만 기록에 남고 사유와 다른 운영자의 승인은 받지 않는다
  // ('기록·승인'). 시각은 한국 시간으로 본다(ADR-0063). 회원과 관리자 화면에 모두 '주제'를 쓴다(M15-D3, #445).
  // 주소(/admin/themes, /themes/…)와 API 경로는 그대로다.
  adminThemes: '주제',
  adminThemeCreate: '주제 만들기',
  adminThemeCreated: '주제를 만들었습니다.',
  adminThemeSlug: '주소',
  // 주소는 만들 때 정하고 공개한 뒤에는 바꾸지 않는다(오너 결정 2026-10-19). 글자는 시장 주소와 같다.
  adminThemeSlugHint:
    '/themes/ 뒤에 붙는 주소입니다. 영문 소문자·숫자·한글·하이픈(-)으로 3~80자이고, 공개한 뒤에는 바꿀 수 없습니다.',
  adminThemeSlugFixed: '공개한 적이 있는 주제라 주소를 바꿀 수 없습니다.',
  adminThemeName: '이름',
  adminThemeIntro: '소개',
  adminThemeStartDate: '시작일',
  adminThemeEndDate: '종료일',
  // 기간의 뜻(오너 결정 2026-10-19): 한국 날짜 단위, 두 날 모두 기간에 든다. 날짜는 2000년 1월 1일부터
  // 2100년 12월 31일까지(같은 날 2차). 기간은 선택이다(M15-D3, #409): 두 날짜를 모두 비우면 기간 없는
  // 주제로 늘 진행 중이고, 한 날짜만 넣을 수는 없다(ADR-0230 I-1·I-2).
  adminThemePeriodHint:
    '한국 날짜로 넣습니다(2000년 1월 1일~2100년 12월 31일). 시작일 0시부터 진행 중, 종료일 다음 날 0시부터 종료로 보입니다. AI처럼 기간이 없는 주제는 두 날짜를 모두 비워 둡니다 — 늘 진행 중으로 보입니다.',
  adminThemePeriodNone: '기간 없음',
  adminThemesEmpty: '만든 주제가 없습니다.',
  adminThemeNotFound: '주제를 찾을 수 없습니다.',
  adminBackToThemes: '주제 목록으로',
  adminThemePublished: '공개',
  adminThemeUnpublished: '비공개',
  adminThemePublish: '공개하기',
  adminThemePublishDone: '주제를 공개했습니다.',
  adminThemeUnpublish: '비공개로 돌리기',
  adminThemeUnpublishTitle: '주제를 비공개로 돌립니다',
  adminThemeUnpublishBody:
    '비공개로 돌리면 공개 목록·공개 페이지·홈·시장 상세에서 보이지 않습니다. 주제는 지워지지 않고 다시 공개할 수 있습니다. 계속할까요?',
  adminThemeUnpublishDone: '주제를 비공개로 돌렸습니다.',
  adminThemeViewPublic: '공개 페이지 보기',
  adminThemeEdit: '수정',
  adminThemeSaved: '주제를 저장했습니다.',
  adminThemeCreatedBy: '만든 관리자',
  adminThemeCreatedAt: '만든 시각',
  adminThemeUpdatedAt: '고친 시각',
  adminThemePublishedAt: '공개 시각',
  adminThemeMarkets: '시장',
  // 편성은 자유롭다(ADR-0069 결정 4의 #81 '편성 규칙'): 어느 상태의 시장이든 넣고, 초안 시장은 공개
  // 페이지에 보이지 않으며 공개 조건에도 세지 않는다(오너 결정 2026-10-19 2차). #174부터 검수 중도
  // 그렇고, 개장 예정 시장은 열리기 전에도 공개다(ADR-0093 결정 1의 12). 넣고 빼는 것은 시장의
  // 규칙·거래·판정·정산을 바꾸지 않는다(N05 §7). 여러 주제에 든 시장은 대표 주제 하나를 둔다(M15-D3,
  // #409) — 주제 하나에만 든 시장은 그 주제가 대표다(ADR-0230 I-4).
  adminThemeMarketsHint:
    '넣은 시장은 공개 페이지에 시장 카드로 보입니다. 초안·검수 중인 시장은 개장 예정이나 거래 중이 될 때까지 보이지 않고, 공개에 필요한 시장으로도 세지 않습니다. 넣고 빼도 시장의 규칙·거래·판정·정산은 바뀌지 않습니다. 여러 주제에 든 시장은 대표 주제를 하나 정합니다. 공개된 대표 주제만 시장 카드와 상세 경로에 보입니다.',
  adminThemeMarketsEmpty: '넣은 시장이 없습니다.',
  adminThemeMarketLinkedAt: '넣음',
  adminThemeMarketUnlink: '빼기',
  adminThemeMarketUnlinkTitle: '주제에서 시장을 뺍니다',
  adminThemeMarketUnlinkBody:
    '빼면 공개 페이지의 시장과 결과에서 보이지 않습니다. 이 주제가 그 시장의 대표 주제였다면 대표 주제도 함께 없어집니다. 계속할까요?',
  // 공개에는 초안이 아닌 시장이 하나 이상 있어야 한다(오너 결정 2026-10-19, 초안은 세지 않는 것은 같은
  // 날 2차; #174부터 검수 중도 세지 않는다). 공개한 뒤 모두 빼는 것은 된다. 앞의 것은 공개 거절, 뒤의
  // 것은 공개 전의 공개하기 옆 안내.
  adminThemePublishNeedsMarket:
    '초안·검수 중이 아닌 시장을 하나 이상 넣어야 공개할 수 있습니다. 초안·검수 중인 시장은 세지 않습니다.',
  adminThemePublishHint:
    '공개하려면 초안·검수 중이 아닌 시장이 하나 이상 들어 있어야 합니다. 초안·검수 중인 시장은 개장 예정이나 거래 중이 된 뒤부터 셉니다.',
  adminThemeMarketUnlinked: '주제에서 시장을 뺐습니다.',
  adminThemeMarketSearchLabel: '넣을 시장 찾기',
  adminThemeMarketSearchSubmit: '찾기',
  adminThemeMarketLink: '넣기',
  adminThemeMarketLinked: '주제에 시장을 넣었습니다.',
  adminThemeMarketAlreadyLinked: '들어 있음',
  // 대표 주제 (#409, ADR-0230; M15-D3): 여러 주제에 든 시장마다 관리자 한 명이 사유 없이 정하고
  // (ADR-0069 결정 4, ADR-0230 I-3), 바꿀 때마다 담당자·시각·전후 값이 기록에 남는다. 공개된 대표 주제를 회원
  // 화면의 카드와 경로에 표시한다(#445).
  adminThemeMarketThemeCountPrefix: '주제',
  adminThemeMarketThemeCountSuffix: '개에 들어 있음',
  adminThemeMarketRepresentative: '대표 주제',
  adminThemeMarketRepresentativeThis: '이 주제가 대표 주제',
  adminThemeMarketRepresentativeNone: '대표 주제를 정하지 않았습니다.',
  adminThemeMarketRepresentativeSet: '이 주제를 대표로',
  adminThemeMarketRepresentativeDone: '대표 주제를 정했습니다.',
  adminThemeMarketRepresentativeNotIn:
    '이 주제에 들어 있지 않은 시장입니다. 목록을 다시 읽었습니다.',
  // 추천 주제 순서 (#409, ADR-0230; M15-D3 '홈 추천 주제 순서는 관리자가 정함'): 관리자 한 명이 사유 없이
  // 정하고 바꿀 때마다 전후 순서가 기록에 남는다. 공개 읽기(GET /featured-themes)는 공개했고 공개 시장이
  // 있는 주제만 이 순서로 돌려준다(I-5). 홈은 이 순서대로 추천 주제 칩을 보인다(#445).
  adminThemeFeatured: '추천 주제 순서',
  adminThemeFeaturedHint:
    '홈의 추천 주제는 이 순서로 보입니다. 공개한 주제 중 공개 시장이 하나 이상 있는 주제만 보입니다.',
  adminThemeFeaturedEmpty: '추천 주제가 없습니다. 아래 목록에서 넣습니다.',
  adminThemeFeaturedAdd: '추천에 넣기',
  adminThemeFeaturedRemove: '추천에서 빼기',
  adminThemeFeaturedUp: '위로',
  adminThemeFeaturedDown: '아래로',
  adminThemeFeaturedPlace: '번째',
  adminThemeFeaturedBadge: '추천',
  adminThemeFeaturedShown: '보임',
  adminThemeFeaturedHiddenUnpublished: '비공개라 보이지 않음',
  adminThemeFeaturedHiddenNoMarket: '공개 시장이 없어 보이지 않음',
  adminThemeFeaturedSaved: '추천 주제 순서를 바꿨습니다.',
  adminThemeFeaturedChanged: '다른 관리자가 추천 주제 순서를 바꿨습니다. 순서를 다시 읽었습니다.',
  // 주제 공지(ADR-0069 결정 2 #45-8, 결정 4의 #81 '공지'): 커뮤니티 공지와 따로, 주제의 공개 페이지
  // 안에만 보인다. 평문이고 웹 주소는 링크가 되며, 지우지 않고 숨긴다(오너 결정 2026-10-19).
  adminThemeNotices: '공지',
  adminThemeNoticesHint:
    '공지는 공개 페이지에 최신순으로 보입니다. 평문이고 http·https 주소는 링크가 됩니다. 고친 공지에는 수정됨이 붙고, 숨긴 공지는 지워지지 않아 다시 보이게 할 수 있습니다.',
  adminThemeNoticesEmpty: '쓴 공지가 없습니다.',
  adminThemeNoticeTitle: '제목',
  adminThemeNoticeBody: '내용',
  adminThemeNoticeCreate: '공지 올리기',
  adminThemeNoticeCreated: '공지를 올렸습니다.',
  adminThemeNoticeEdit: '고치기',
  adminThemeNoticeSaved: '공지를 고쳤습니다.',
  adminThemeNoticeHide: '숨기기',
  adminThemeNoticeHideTitle: '공지를 숨깁니다',
  adminThemeNoticeHideBody: '숨기면 공개 페이지에서 보이지 않습니다. 계속할까요?',
  adminThemeNoticeHidden: '공지를 숨겼습니다.',
  adminThemeNoticeShow: '다시 보이기',
  adminThemeNoticeShown: '공지를 다시 보이게 했습니다.',
  adminThemeNoticeHiddenTag: '숨김',
  adminThemeNoticeEditedAt: '고침',
  errThemeSlug: '주소는 영문 소문자·숫자·한글·하이픈(-)으로 3~80자여야 합니다.',
  errThemeSlugTaken: '이미 다른 주제가 쓰는 주소입니다.',
  errThemeName: '이름은 1~100자로 입력해 주세요.',
  errThemeIntro: '소개는 1~5,000자로 입력해 주세요.',
  // 기간은 두 날짜를 함께 넣거나 모두 비운다(#409, ADR-0230 I-2).
  errThemeStartDate:
    '종료일을 넣었으면 시작일도 입력해 주세요. 기간이 없는 주제는 두 날짜를 모두 비웁니다.',
  errThemeStartDateOrder: '시작일은 종료일과 같거나 앞서야 합니다.',
  errThemeEndDateRequired:
    '시작일을 넣었으면 종료일도 입력해 주세요. 기간이 없는 주제는 두 날짜를 모두 비웁니다.',
  errThemeEndDate: '종료일은 시작일과 같거나 뒤여야 합니다.',
  errThemeDateRange: '날짜는 2000년 1월 1일부터 2100년 12월 31일 사이로 입력해 주세요.',
  // 반쯤 넣은 날짜 칸(해만 넣은 것 등)은 빈 칸으로 읽지 않는다(#409, ADR-0230 결정 7).
  errThemeDateIncomplete: '날짜를 끝까지 입력하거나 그 칸을 모두 지워 주세요.',
  errThemeNoticeTitle: '제목은 1~100자로 입력해 주세요.',
  errThemeNoticeBody: '내용은 1~5,000자로 입력해 주세요.',
  // 관리자 카테고리 (#17, ADR-0093 결정 2 #172 1항, 결정 3의 #17 행): 상위·하위 두 단계를 더하고, 이름을
  // 바꾸고, 같은 묶음 안에서 순서를 옮기고(새 카테고리는 맨 뒤), 숨기거나 다시 보이게 한다. 지우지 않는다.
  // 주소(slug)는 만들 때 정하고 바꾸지 않는다(#17 구현의 선택). 바꿀 때마다 담당자·시각·전후 값이 기록에
  // 남고 사유와 다른 운영자의 승인은 받지 않는다. 숨긴 카테고리는 새 시장 입력·탐색·관심 카테고리 선택에서
  // 빠지고 기존 시장은 그대로 갖는다. 상위를 숨기면 하위도 함께 빠진다.
  adminCategories: '카테고리',
  adminCategoriesHint:
    '숨긴 카테고리는 새 시장 입력·시장 탐색·관심 카테고리 선택에서 빠지고, 이미 그 카테고리에 있는 시장은 그대로 둡니다. 상위 카테고리를 숨기면 그 하위 카테고리도 함께 빠집니다.',
  adminCategoriesHintKeep:
    '카테고리는 지우지 않고 숨깁니다. 순서는 같은 묶음 안에서 옮기고, 새 카테고리는 맨 뒤에 붙습니다.',
  adminCategoriesEmpty: '카테고리가 없습니다.',
  adminCategoryCreateTop: '상위 카테고리 추가',
  adminCategoryCreateChild: '하위 카테고리 추가',
  adminCategoryCreate: '추가',
  adminCategoryCreated: '카테고리를 추가했습니다.',
  adminCategorySlug: '주소',
  adminCategorySlugHint:
    '?category= 뒤에 붙는 주소입니다. 영문 소문자·숫자·하이픈(-)으로 2~32자이고, 만든 뒤에는 바꿀 수 없습니다.',
  adminCategoryName: '이름',
  // 시장이 있는 상위 카테고리에 첫 하위가 생겨도 그 시장은 그대로 남는다(#17 구현의 선택 3).
  adminCategoryChildHint:
    '하위 카테고리가 있으면 새 시장은 하위 카테고리에만 넣을 수 있습니다. 이미 이 카테고리에 있는 시장은 그대로입니다.',
  adminCategoryHiddenTag: '숨김',
  // 자기는 켜져 있지만 상위가 숨겨져 함께 빠진 하위 카테고리. 상위를 다시 보이게 하면 돌아온다.
  adminCategoryHiddenByParentTag: '상위 숨김',
  adminCategoryMarkets: '시장',
  adminCategoryMarketsUnit: '개',
  adminCategoryMoveUp: '위로',
  adminCategoryMoveDown: '아래로',
  adminCategoryMoved: '순서를 바꿨습니다.',
  adminCategoryRename: '이름 바꾸기',
  adminCategoryRenamed: '이름을 바꿨습니다.',
  adminCategoryHide: '숨기기',
  adminCategoryHideTitle: '카테고리를 숨깁니다',
  adminCategoryHideBody:
    '숨기면 새 시장 입력·시장 탐색·관심 카테고리 선택에서 빠집니다. 이미 이 카테고리에 있는 시장은 그대로이고, 다시 보이게 할 수 있습니다. 계속할까요?',
  adminCategoryHideTopBody: '상위 카테고리라 그 하위 카테고리도 함께 빠집니다.',
  adminCategoryHidden: '카테고리를 숨겼습니다.',
  adminCategoryShow: '다시 보이기',
  adminCategoryShown: '카테고리를 다시 보이게 했습니다.',
  adminCategoryNotFound: '카테고리를 찾을 수 없습니다. 목록을 다시 읽었습니다.',
  adminCategoryErrSlug:
    '주소는 영문 소문자·숫자로 2~32자이고, 하이픈(-)은 단어 사이에 하나씩만 씁니다.',
  adminCategoryErrSlugTaken:
    '이미 다른 카테고리가 쓰는 주소입니다. 숨긴 카테고리의 주소도 쓸 수 없습니다.',
  adminCategoryErrName: '이름은 1~32자로 입력해 주세요.',
  adminCategoryErrNameTaken:
    '같은 묶음(상위끼리, 또는 같은 상위 아래)에 이미 같은 이름의 카테고리가 있습니다. 숨긴 것도 셉니다.',
  adminCategoryErrParentNotTopLevel: '하위 카테고리 아래에는 카테고리를 만들 수 없습니다.',
  adminCategoryErrParentInactive:
    '숨긴 상위 카테고리에는 하위 카테고리를 추가할 수 없습니다. 목록을 다시 읽었습니다.',
  adminCategoryErrGroupFull:
    '한 묶음(상위끼리, 또는 같은 상위 아래)에는 카테고리를 200개까지 둘 수 있습니다. 숨긴 것도 셉니다.',
  adminCategoryErrOrder:
    '그사이 카테고리 목록이 바뀌어 순서를 바꾸지 못했습니다. 다시 읽은 목록에서 옮겨 주세요.',
  // 자동 생성 허용과 범위 설명 (#407, ADR-0229; 추가 기획안 §2.1, M15-D1·D6·Q6): 카테고리마다 자동 생성이
  // 그 카테고리를 쓸지(0095 전에 있던 카테고리와 새로 만든 카테고리는 꺼짐, 새 DB·재초기화의 시드 다섯은 켜짐 —
  // ADR-0231. 그래서 안내는 새로 만든 것만 말한다 — 재초기화 앞뒤에 모두 맞게)와 그 카테고리가
  // 다루는 주요 대상. 관리자 한 명이 사유 없이 켜고 끄고 고치며, 바꿀 때마다 담당자·시각·전후 값이 변경 기록에
  // 남는다(다른 카테고리 쓰기와 같다). 회원 화면에는 없다. 아직 생성기가 없어 켜도 바로 바뀌는 것은 없다.
  // 스포츠(주소 sports와 그 하위, M15-D1)는 켤 수 없다 — 줄에 '자동 생성 제외(스포츠)'가 보이고 켜기 단추가 없다.
  adminCategoriesHintAutoGeneration:
    '자동 생성 허용은 카테고리마다 켜고 끕니다. 새로 만든 카테고리는 꺼진 채로 시작하고, 숨긴 카테고리·숨긴 상위 아래의 카테고리·보이는 하위 카테고리가 있는 상위 카테고리는 켜 두어도 자동 생성이 쓰지 않습니다. 스포츠(주소 sports와 그 하위 카테고리)는 이번 초기 자동 생성 범위에서 빠져 켤 수 없습니다.',
  adminCategoryAutoGenerationOnTag: '자동 생성 허용',
  adminCategoryAutoGenerationOffTag: '자동 생성 꺼짐',
  adminCategoryAutoGenerationSportsTag: '자동 생성 제외(스포츠)',
  adminCategoryAutoGenerationAllow: '자동 생성 켜기',
  adminCategoryAutoGenerationDisallow: '자동 생성 끄기',
  adminCategoryAutoGenerationAllowTitle: '이 카테고리의 자동 생성을 허용합니다',
  adminCategoryAutoGenerationAllowBody:
    '켜면 자동 생성이 질문의 카테고리로 이 카테고리를 고를 수 있습니다. 만든 질문은 초안으로만 생기고, 질문 검토에서 승인해야 공개됩니다. 언제든 다시 끌 수 있고, 켜고 끈 것은 변경 기록에 남습니다. 계속할까요?',
  adminCategoryAutoGenerationAllowed: '자동 생성을 허용했습니다.',
  adminCategoryAutoGenerationDisallowed: '자동 생성을 껐습니다.',
  adminCategoryScope: '범위 설명',
  adminCategoryScopeNone: '없음',
  adminCategoryScopeEdit: '범위 설명 바꾸기',
  adminCategoryScopeHint:
    '이 카테고리가 다루는 주요 대상을 쉼표로 나눠 적습니다. 예: 선거, 정책 발표, 법안 처리, 공공기관 결정. 한 줄로 200자까지 저장되고, 비우면 범위 설명이 없어집니다.',
  adminCategoryScopeSaved: '범위 설명을 바꿨습니다.',
  adminCategoryErrScope: '범위 설명은 200자까지 입력해 주세요.',
  adminCategoryErrAutoGenerationSports:
    '스포츠 카테고리는 이번 초기 자동 생성 범위에서 빠져 자동 생성을 켤 수 없습니다.',
  // 허용 출처와 관심 키워드 (#434, ADR-0233; 추가 기획안 §1·§9, M15-Q3·D36·D7): 수집이 읽을 출처(공식 기관·
  // 언론·통신사의 호스트에서 읽는 수집 주소 하나, RSS 또는 API — 한 호스트에 여럿)와 찾을 키워드. 관리자 한
  // 명이 사유 없이 더하고 고치고 끄고 다시 켜며, 바꿀 때마다 담당자·시각·전후 값이 기록에 남는다. 지우지
  // 않는다. 새로 더한 것은 켜진 채로 시작하고 시드의 제안 목록은 꺼진 채로 들어 있다 — 오너가 목록을 확인한
  // 뒤 켠다(M15-Q3). 언론과 API로 읽는 통신사는 수집하지 않고 통신사 출처는 하나만 켠다(M15-Q3, I-16).
  // 수집 주소의 키 자리는 {key}다(I-8). 일반 수집과 야간 보관은 수집기가 따로 실행한다(#438).
  adminSourcesHint:
    '수집 주소를 등록하고 켠 출처가 수집 대상입니다. 카테고리를 지정했다면 자동 생성에 쓰는 카테고리여야 합니다. 새 출처는 켜진 상태로 추가됩니다. 수집을 중단하려면 출처를 꺼 주세요.',
  adminSourcesHintQ3:
    '공식 기관의 RSS·API와 통신사 한 곳의 RSS만 수집합니다(M15-Q3). 언론과 통신사 API는 목록에만 둘 수 있습니다. 통신사 출처는 한 번에 하나만 켤 수 있습니다.',
  adminSourcesSchedule:
    '한국 시간(KST) 기준으로 08:00부터 23:00까지 15분마다 일반 수집을 합니다. 00:00부터 07:00까지는 매시 정각에 야간 보관을 켠 공식 기관의 자료만 저장합니다. 통신사 RSS는 야간 보관을 켜도 제외됩니다. 수집 알림은 보내지 않습니다.',
  adminSourcesHintSuggested:
    "'제안'은 시드 시장이 인용한 공식 기관과 통신사 한 곳으로 만든 초기 목록입니다. 꺼진 채로 들어 있고, 오너가 목록을 확인한 뒤 수집 주소를 넣고 켭니다. 읽는 방식과 예상 갱신 간격은 제안값입니다.",
  adminSourcesEmpty: '출처가 없습니다.',
  adminSourceCreate: '출처 추가',
  adminSourceCreated: '출처를 추가했습니다.',
  adminSourceSaved: '출처를 고쳤습니다.',
  adminSourceEdit: '고치기',
  adminSourceName: '이름',
  adminSourceDomain: '도메인',
  adminSourceDomainHint:
    '예: korea.kr. 주소를 붙여 넣으면 호스트만 남기고 앞의 www.는 뺍니다. 더한 뒤에는 바꿀 수 없습니다. 한 호스트에 수집 주소마다 출처를 따로 둘 수 있습니다.',
  adminSourceKind: '종류',
  adminSourceKindOfficial: '공식 기관',
  adminSourceKindPress: '언론',
  adminSourceKindWire: '통신사',
  adminSourceMethod: '읽는 방식',
  adminSourceMethodRss: 'RSS',
  adminSourceMethodApi: 'API',
  adminSourceFeedUrl: '수집 주소',
  adminSourceFeedUrlHint:
    '이 출처의 도메인이나 하위 도메인에 있는 RSS·API의 HTTP 또는 HTTPS 주소를 입력하세요. 모든 관리자가 주소를 볼 수 있고 변경 기록에도 남습니다. 저장할 때는 접속하지 않습니다. 비워 두면 수집하지 않습니다.',
  adminSourceFeedUrlKeyHint:
    '인증 키나 비밀번호는 입력하지 마세요. 키가 필요하면 HTTPS 주소에서 경로 한 칸이나 serviceKey 같은 매개변수의 값 전체를 {key}로 한 번만 표시하세요.',
  adminSourceId: '출처 ID',
  adminSourceKeyBinding:
    '수집기의 키 설정에 등록한 출처 ID와 수집 주소 전체가 정확히 일치해야 합니다. 키가 없거나 설정이 다르면 이 출처는 건너뜁니다.',
  adminSourceNoFeedUrl: '수집 주소 없음',
  adminSourceInterval: '예상 갱신 간격',
  adminSourceIntervalAmount: '예상 갱신 간격의 수',
  adminSourceIntervalUnit: '예상 갱신 간격의 단위',
  adminSourceIntervalMinutes: '분',
  adminSourceIntervalHours: '시간',
  adminSourceIntervalDays: '일',
  adminSourceIntervalEvery: '마다',
  adminSourceIntervalHint:
    '새 글이 보통 올라오는 간격을 15분부터 366일 사이로 입력하세요. 이 값을 바꿔도 수집 시각은 그대로입니다.',
  adminSourceNight: '공식 기관 자료 야간 보관(00:00~07:00 매시 정각, KST)',
  adminSourceNightOn: '야간 보관 허용',
  adminSourceNightOff: '야간 보관 제외',
  adminSourceSuggestedTag: '제안',
  adminSourceSeeded: '시드의 제안 목록(관리자 기록 없음)',
  adminSourceEnableTitle: '출처를 켭니다',
  adminSourceEnableBody:
    '켜면 수집 주소가 있고 허용 범위와 카테고리 조건에 맞는 출처를 정해진 시각에 수집합니다. 언제든 다시 끌 수 있고, 켜고 끈 것은 기록에 남습니다. 계속할까요?',
  adminSourceEnableOutsideQ3:
    '언론이나 API로 읽는 통신사는 허용 출처(M15-Q3) 밖이라 켜도 수집하지 않습니다. 오너가 정할 때까지 그대로입니다.',
  adminSourceEnableSuggested:
    '제안 목록의 출처입니다. 오너가 허용 출처 초기 목록을 확인한 뒤에 켭니다(M15-Q3).',
  adminSourceEnableNoFeedUrl:
    '수집 주소가 없어 켜도 수집하지 않습니다. 고치기에서 주소를 넣어 주세요.',
  adminSourceEnabled: '출처를 켰습니다.',
  adminSourceDisabled: '출처를 껐습니다.',
  adminSourceErrName: '이름은 1~60자로 입력해 주세요.',
  adminSourceErrDomain: 'korea.kr 같은 도메인을 입력해 주세요.',
  adminSourceErrDomainTaken:
    '이 도메인에는 수집 주소가 없는 출처가 이미 있습니다(꺼진 출처와 제안 출처도 셉니다). 그 출처를 고쳐 주소를 넣거나, 이 출처에 수집 주소를 넣어 주세요.',
  adminSourceErrFeedUrlTaken:
    '이미 다른 출처가 쓰는 수집 주소입니다. 꺼진 출처와 제안 출처도 셉니다.',
  adminSourceErrFeedUrlNeeded:
    '이 도메인에는 수집 주소가 없는 출처가 이미 있어 이 출처의 주소를 비울 수 없습니다.',
  adminSourceErrFeedUrl: 'http 또는 https로 시작하는 500자 이하의 주소를 입력하거나 비워 두세요.',
  adminSourceErrFeedUrlCredential:
    '수집 주소에서 인증 키나 비밀번호를 지워 주세요. 키가 필요하면 HTTPS 주소에 {key}만 표시하고 수집기에 키를 따로 등록하세요.',
  adminSourceErrFeedUrlDomain:
    '수집 주소는 이 출처의 도메인이나 그 하위 도메인에 있어야 합니다. 다른 호스트에서 읽는 API라면 그 호스트를 도메인으로 출처를 새로 더해 주세요 — 한 호스트에 수집 주소마다 출처를 둘 수 있습니다.',
  adminSourceErrWireTaken:
    '켜진 통신사 출처가 이미 있습니다. 통신사 출처는 하나만 켤 수 있으니(M15-Q3) 그 출처를 먼저 꺼 주세요.',
  adminSourceErrInterval: '예상 갱신 간격은 15분부터 366일까지의 정수로 입력해 주세요.',
  adminKeywordsHint:
    '일반 수집 때 제목과 본문에서 켜진 관심 키워드를 찾아 일치하는 글 수를 셉니다. 키워드가 없는 글도 저장합니다. 야간 보관 때는 키워드를 찾지 않습니다. 카테고리가 없거나 자동 생성에 쓰는 카테고리인 키워드만 사용합니다. 출처와 키워드에 모두 카테고리가 있으면 서로 같아야 합니다. 글자를 바꾸려면 기존 키워드를 끄고 새로 추가하세요.',
  adminKeywordsEmpty: '관심 키워드가 없습니다.',
  adminKeywordCreate: '키워드 추가',
  adminKeywordCreated: '키워드를 추가했습니다.',
  adminKeyword: '키워드',
  adminKeywordCategorySave: '카테고리 저장',
  adminKeywordCategorySaved: '카테고리를 바꿨습니다.',
  adminKeywordEnabled: '키워드를 켰습니다.',
  adminKeywordDisabled: '키워드를 껐습니다.',
  adminKeywordErr: '키워드는 1~40자로 입력해 주세요.',
  adminKeywordErrTaken: '이미 목록에 있는 키워드입니다. 대소문자만 다른 것과 꺼진 것도 셉니다.',
  adminCollectionAdd: '추가',
  adminCollectionEnable: '켜기',
  adminCollectionDisable: '끄기',
  adminCollectionCategory: '카테고리',
  adminCollectionNoCategory: '없음(모든 카테고리)',
  adminCollectionCategoryHint:
    '어느 카테고리든 고를 수 있지만, 자동 생성에 쓰지 않는 카테고리(자동 생성 허용 꺼짐, 숨김, 보이는 하위 카테고리가 있음, 스포츠)인 동안은 수집 대상이 아닙니다.',
  adminCollectionCollected: '수집 대상',
  adminCollectionDisabled: '꺼짐',
  adminCollectionOutsideQ3: '허용 범위 밖(M15-Q3)',
  adminCollectionNoFeedUrl: '수집 주소 없음',
  adminCollectionBadFeedUrl: '쓸 수 없는 수집 주소',
  adminCollectionCategoryUnused: '자동 생성에 쓰지 않는 카테고리',
  adminCollectionChanged: '마지막 변경',
  adminCollectionNotFound: '항목이나 카테고리를 찾을 수 없습니다. 목록을 다시 읽었습니다.',

  // --- admin: 운영 캘린더 (#435, M15-D7) ---
  adminCalendarHint:
    '한국 시간(KST) 기준으로 시작 시각부터 종료 시각 직전까지가 일정에 해당합니다.',
  adminCalendarDutyHint:
    '담당 관리자를 한 명 이상 선택해 주세요. 선택한 관리자가 이 일정의 야간 당직을 맡습니다.',
  adminCalendarCreate: '일정 등록',
  adminCalendarList: '등록한 일정',
  adminCalendarEmpty: '등록한 일정이 없습니다.',
  adminCalendarTitle: '일정 제목',
  adminCalendarCategory: '카테고리 선택',
  adminCalendarStart: '시작 시각 (KST, 포함)',
  adminCalendarEnd: '종료 시각 (KST, 제외)',
  adminCalendarMemo: '메모',
  adminCalendarKeywordsHint: '한 줄에 하나씩, 각 40자까지 최대 30개를 입력할 수 있습니다.',
  adminCalendarSources: '관련 출처',
  adminCalendarEnabled: '켜짐',
  adminCalendarSourcesHint:
    '꺼진 출처도 연결할 수 있습니다. 일정에 연결해도 수집 설정은 바뀌지 않습니다.',
  adminCalendarNoSources: '등록한 출처가 없습니다.',
  adminCalendarDuty: '담당 관리자 · 야간 당직',
  adminCalendarUnavailable: '당직 불가',
  adminCalendarUnlisted: '관리자 목록에 없는 계정',
  adminCalendarReplace:
    '관리자 권한이 없는 계정은 저장할 때 담당에서 빠집니다. 당직을 맡을 관리자를 확인해 주세요.',
  adminCalendarNoDuty:
    '당직을 맡을 수 있는 관리자가 없습니다. 일정을 수정해 담당 관리자를 다시 지정해 주세요.',
  adminCalendarEdit: '일정 수정',
  adminCalendarCancel: '일정 취소',
  adminCalendarConfirm: '이 일정을 취소할까요?',
  adminCalendarCancelHint: '취소하면 일정 목록에서 사라집니다. 이 작업은 되돌릴 수 없습니다.',
  adminCalendarCreated: '일정을 등록했습니다.',
  adminCalendarSaved: '일정을 수정했습니다.',
  adminCalendarCancelled: '일정을 취소했습니다.',
  adminCalendarErrTitle: '일정 제목은 1~120자로 입력해 주세요.',
  adminCalendarErrCategory: '카테고리를 선택해 주세요.',
  adminCalendarErrStart: '시작 날짜와 시각을 입력해 주세요.',
  adminCalendarErrEnd: '종료 날짜와 시각을 시작 시각보다 늦게 입력해 주세요.',
  adminCalendarErrMemo: '메모는 1,000자 이하로 입력해 주세요.',
  adminCalendarErrKeywords:
    '서로 다른 키워드를 한 줄에 하나씩, 각 40자 이내로 최대 30개까지 입력해 주세요.',
  adminCalendarErrSources: '목록에서 관련 출처를 최대 100개까지 선택해 주세요.',
  adminCalendarErrAdmins: '현재 관리자 중 1~100명을 선택해 주세요.',
  adminCalendarMissing: '일정이나 선택한 항목을 찾을 수 없습니다. 목록을 다시 확인해 주세요.',
  adminCalendarConflict: '일정이 변경되었습니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.',
  // 이슈 검토 (#439, M15-D8). 수집 대상과 Claude에 전송할 수 있는 피드는 별도로 관리한다.
  adminIssuesHint:
    '같은 이슈의 후속 보도는 근거에 추가합니다. 같은 기사를 옮겨 실은 보도는 독립 출처 한 곳으로 셉니다. 시각은 한국 시간(KST)입니다.',
  adminIssuesOrder:
    '최근에 보도를 수집한 이슈부터 {n}개씩 나누고, 각 페이지에서는 1등급부터 보여 줍니다.',
  adminIssuesPages: '이슈 목록 페이지',
  adminIssuesPage: '{n}페이지',
  adminIssuesPrevious: '이전 페이지',
  adminIssuesNext: '다음 페이지',
  adminIssuesEmpty: '검토할 이슈가 없습니다.',
  adminIssueGradeMarket: '1등급 · 거래 마감 전 시장',
  adminIssueGradeCalendar: '2등급 · 운영 캘린더',
  adminIssueGradeIndependent: '3등급 · 독립 출처 2곳 이상',
  adminIssueGradeInsufficient: '4등급 · 근거 부족',
  adminIssueUrgent: '긴급',
  adminIssueNeedsReview: '확인 필요',
  adminIssueEligible: '초안 대상',
  adminIssuePromoted: '관리자 지정',
  adminIssueMarket: '관련 시장 보기',
  adminIssueCalendar: '운영 캘린더 보기',
  adminIssueEvidence: '근거 보기',
  adminIssuePartialEvidence:
    '전체 보도 {total}건 중 {shown}건만 표시합니다. 최근 수집한 {limit}건에 대표 기사가 없으면 그 기사도 함께 보여 줍니다.',
  adminIssueIndependent: '독립 출처 {n}곳',
  adminIssueReports: '보도 {n}건',
  adminIssueLatest: '최근 수집',
  adminIssuePublished: '발행',
  adminIssueCollected: '수집',
  adminIssueClassified: 'Claude 분류 완료',
  adminIssuePending: '분류 대기',
  adminIssueNoBody: '분류 생략 · 본문 없음',
  adminIssueUnapproved: '분류 생략 · 전송 미승인',
  adminIssueIncomplete: '분류 생략 · 필수 정보 부족',
  adminIssueDisabled: '분류 생략 · Claude 사용 중지',
  adminIssueNoCategories: '분류 생략 · 사용 가능한 카테고리 없음',
  adminIssueBudget: '분류 생략 · 비용 한도',
  adminIssueInvalid: '분류 생략 · 검증 실패',
  adminIssueFailed: '분류 실패',
  adminIssueUnknown: '분류 상태 확인 필요',
  adminIssuePromote: '초안 대상으로 지정',
  adminIssuePromoteHint:
    '근거가 부족한 4등급 이슈입니다. 독립 출처가 2곳 이상이 되면 자동으로 초안 대상이 됩니다. 지금 지정하려면 근거를 검토하고 사유를 남겨 주세요. 초안이나 시장이 바로 만들어지지는 않습니다.',
  adminIssuePromotionSaved: '초안 대상으로 지정했습니다.',
  adminIssueFeeds: '피드별 Claude 전송 승인',
  adminIssueFeedsHint:
    '수집을 켜도 Claude 전송은 꺼져 있습니다. 승인한 HTTPS 주소에서 수집한 공개 기사만 Claude 분류에 사용할 수 있습니다. 승인 후에도 Claude 사용 설정과 예산이 필요합니다. 수집이 일시 중단된 피드도 승인을 철회할 수 있습니다. 출처를 수정하면 승인이 해제됩니다.',
  adminIssueNoFeeds: '승인 대상인 HTTPS 피드가 없습니다.',
  adminIssueApproved: '전송 승인됨',
  adminIssueNotApproved: '전송 미승인',
  adminIssueApprove: '전송 승인',
  adminIssueRevoke: '승인 철회',
  adminIssueApproveHint:
    '이 주소의 공개 기사 제목과 본문, 주소, 출처, 발행·수집 시각을 Claude에 보낼 수 있도록 승인합니다. 주소와 공개 범위를 확인하세요.',
  adminIssueVetted:
    '이 피드가 공개 자료만 제공하고 일반인의 개인정보, 회원·관리자 정보, 비공개 자료를 포함하지 않는지 확인했습니다.',
  adminIssueRevokeHint: '이 주소에서 수집한 기사의 Claude 전송 승인을 철회합니다.',
  adminIssueFeedApproved: '이 피드의 Claude 전송을 승인했습니다.',
  adminIssueFeedRevoked: '이 피드의 Claude 전송 승인을 철회했습니다.',
  adminIssueUnsafeFeed: '승인할 수 없는 주소입니다.',
  adminIssueReasonHint:
    '사유는 변경 기록에 남습니다. 링크, 인증 정보, 연락처나 개인정보를 넣지 마세요.',
  adminIssueBadReason: '링크나 인증 정보, 개인정보 없이 사유를 1~500자로 입력해 주세요.',
  adminIssueConflict: '이슈나 피드가 변경되었습니다. 최신 내용을 확인하고 다시 시도해 주세요.',
  adminIssueRefresh: '목록 새로고침',
  // 긴급 관리자 입력과 이슈 상세 (#443). 입력값은 작업 내역에 다시 표시하지 않는다.
  adminIssueDetail: '이슈 상세',
  adminIssueBack: '이슈 목록으로',
  adminIssueReload: '이슈 새로고침',
  adminIssueNotFound: '이슈를 찾을 수 없습니다.',
  adminIssueIntake: '긴급 이슈 입력',
  adminIssueLink: '기사 링크',
  adminIssueKeyword: '키워드',
  adminIssueInputType: '입력 방식',
  adminIssueIntakeHint:
    '공개된 기사 링크나 키워드만 입력해 주세요. 허용 출처 밖의 기사는 ‘관리자 입력’으로 표시하며 독립 출처 한 곳으로 셉니다.',
  adminIssuePrivacy:
    '개인정보나 인증 정보는 입력하지 마세요. 입력값은 Claude에 보내지 않습니다. 별도로 전송을 승인한 피드에서 확인한 기사만 분류와 초안 생성에 사용합니다.',
  adminIssueBadLink:
    '인증 정보나 #이 없는 공개 기사 링크를 http:// 또는 https://로 시작해 500자 이내로 입력해 주세요.',
  adminIssueBadKeyword: '링크 없이 검색할 단어나 구절을 2~100자로 입력해 주세요.',
  adminIssueCollect: '수집 요청',
  adminIssueCollectedRequest: '긴급 수집을 요청했습니다.',
  adminIssueMyRequests: '내 최근 수집 요청',
  adminIssueRequests: '긴급 수집 내역',
  adminIssueRequestsEmpty: '최근 요청이 없습니다.',
  adminIssueRequestsReload: '작업 새로고침',
  adminIssueQueued: '대기 중',
  adminIssueRunning: '처리 중',
  adminIssueFinished: '처리 완료',
  adminIssueRequestFailed: '처리 실패',
  adminIssueNoMatch: '입력과 일치하는 기사를 찾지 못했습니다.',
  adminIssueCollectionFailed: '기사를 수집하지 못했습니다. 링크나 출처를 확인해 주세요.',
  adminIssueCollectionPartial: '일부 기사만 수집했습니다. 수집한 기사의 결과를 확인해 주세요.',
  adminIssuePartlyFinished: '일부 완료',
  adminIssueArchivePending:
    '보관한 기사입니다. 운영 시간에 출처에서 본문을 다시 확인한 뒤 분류합니다.',
  adminIssueUnavailable: '수집 또는 초안 생성에 필요한 설정을 확인해 주세요.',
  adminIssueDraftFailed: '초안 생성에 실패했습니다.',
  adminIssueBudgetBlocked: '사용 한도에 도달했습니다.',
  adminIssueNoApprovedArticle: 'Claude에 전송할 수 있는 기사가 없습니다.',
  adminIssueExpired: '요청 처리 시간이 지났습니다. 필요하면 다시 요청해 주세요.',
  adminIssueOutsideHours: '초안을 생성할 수 있는 시간이 아닙니다.',
  adminIssueReviewRequired: '근거를 검토하고 이슈 단계를 확인해 주세요.',
  adminIssueSameQuestion: '같은 질문일 수 있는 기존 시장을 먼저 검토해 주세요.',
  adminIssueResultKnown: '이미 공식 발표가 있었거나 결과가 정해져 초안을 만들지 않습니다.',
  adminIssueInsufficient:
    '독립 근거가 부족합니다. 추가 근거를 기다리거나 초안 대상으로 지정해 주세요.',
  adminIssueQueueFailed: '작업을 등록하지 못했습니다. 다시 요청해 주세요.',
  adminIssueNotAuthorized: '요청한 계정의 관리자 권한을 확인할 수 없습니다.',
  adminIssueNoDraft: '생성한 초안이 없습니다. 근거와 초안 생성 조건을 확인해 주세요.',
  adminIssueStage: '이슈 단계',
  adminIssueReported: '보도',
  adminIssueConsidering: '검토 중',
  adminIssueAnnounced: '공식 발표',
  adminIssueEffective: '효력 발생',
  adminIssueUnclear: '단계 미확인',
  adminIssueStageConfirmed: '관리자 확인 완료',
  adminIssueStageProposed: '관리자 확인 필요',
  adminIssueResult: '결과 확정 여부',
  adminIssueKnown: '결과 확정',
  adminIssueUnknownResult: '결과 미확정',
  adminIssueChoose: '선택해 주세요',
  adminIssueStageAction: '단계와 결과 확인',
  adminIssueStageSaved: '이슈 단계와 결과 확정 여부를 기록했습니다.',
  adminIssueStageHint:
    '공식 발표나 효력 발생 단계이거나 결과가 정해졌으면 새 초안을 만들지 않습니다. 검토 중인 일은 기한 안에 공식 발표가 있을지를 묻습니다.',
  adminIssueExistingMarkets: '기존 시장 검토',
  adminIssueCandidateHint:
    '같은 질문이면 기존 시장의 거래 중단과 판정 기준을 먼저 검토해 주세요. 판정은 거래 마감 후 등록할 수 있습니다.',
  adminIssuePause: '거래 중단 검토',
  adminIssueJudge: '판정 검토',
  adminIssueDismiss: '일치 기각',
  adminIssueDismissTarget: '기각할 시장',
  adminIssueDismissHint:
    '서로 다른 질문인 이유를 적어 주세요. 기각하면 이 시장은 같은 질문 후보에서 빠집니다. 다른 후보가 없고 초안 조건을 충족해야 새 초안을 만들 수 있습니다.',
  adminIssueDismissed: '일치를 기각했습니다.',
  adminMarketFills: '최근 체결',
  adminNoFills: '아직 체결이 없습니다.',
  buy: '매수',
  sell: '매도',
  fillQty: '수량',
  fillAvgPrice: '평균가',
  // 공개 최근 체결 한 줄의 가격: 그 계약의 체결가(#121, ADR-0116). 시장 단위의 평균 체결가는 없고
  // (ADR-0107 결정 1 #177 12항), '평균가'는 MY 주문 한 건의 것이다. 공개 행에는 매수·매도가 없다.
  fillPrice: '체결가',
  errMarketTitle: '질문은 1~120자로 입력해 주세요.',
  errMarketText: '5,000자 이하로 입력해 주세요.',
  // 출처 한 개의 규칙(@buddha/shared marketSourceSchema): 이름과 주소는 각각 500자까지, 주소는 비우거나
  // http(s)로. 둘 다 빈 대체 출처는 저장하지 않는다(빈 1차 출처는 없는 것으로 보낸다).
  errMarketSourceName: '출처 이름은 500자 이하로 입력해 주세요.',
  errMarketSourceUrl: 'http 또는 https로 시작하는 500자 이하의 주소를 입력하거나 비워 두세요.',
  errMarketSourceEmpty: '비어 있는 대체 출처를 지우거나 채워 주세요.',
  errMarketFallbackSourcesMax: '대체 출처는 3개까지 넣을 수 있습니다.',
  errMarketFallbackConditionNoSource: '대체 출처가 없으면 넘어가는 조건을 비워 두세요.',
  errMarketEventDeadline: '사건 기한을 날짜와 시각으로 입력하거나 비워 두세요.',
  errMarketLongDelayDays: '장기 지연 기한은 1~365일 사이의 정수로 입력하거나 비워 두세요.',
  errMarketCategory: '카테고리를 선택해 주세요.',
  errMarketCategoryUnavailable: '선택할 수 없는 카테고리입니다.',
  // 새 시장을 넣을 수 없는 카테고리(#17, ADR-0093 결정 2 #172 1항): 숨긴 것, 숨긴 상위 아래의 것, 하위
  // 카테고리가 있는 상위. API가 categoryId를 짚어 거절한 까닭(inactive·parent_inactive·subcategories)이다.
  errMarketCategoryHidden: '숨긴 카테고리입니다. 다른 카테고리를 골라 주세요.',
  errMarketCategoryParentHidden:
    '상위 카테고리가 숨겨진 카테고리입니다. 다른 카테고리를 골라 주세요.',
  errMarketCategoryHasChildren:
    '하위 카테고리가 있는 카테고리입니다. 그 아래의 하위 카테고리를 골라 주세요.',
  // 태그 한 개의 규칙(@buddha/shared tags.ts의 TAG_NAME_MAX·TAG_NAME_PATTERN)과 목록의 규칙(1~5개,
  // 같은 태그 두 번 없음). 열린 시장은 태그를 모두 뺄 수 없다(#17 구현의 선택). 칸에 치고 넣지 않은 이름은
  // 저장할 때 버리지 않고 거절한다.
  errMarketTagLength: '태그는 20자까지 쓸 수 있습니다.',
  errMarketTagFormat:
    '태그는 한글·영문·숫자와 띄어쓰기, 기호 - _ . & + · 로 씁니다. 첫 글자는 한글·영문·숫자이고, 띄어쓰기나 - _ · 로 끝날 수 없습니다.',
  errMarketTagDuplicate: '이미 넣은 태그입니다. 대소문자만 다른 이름도 같은 태그입니다.',
  errMarketTagsMax: '태그는 5개까지 넣을 수 있습니다.',
  errMarketTagsOpen: '개장 예정이거나 열린 시장의 태그는 모두 뺄 수 없습니다.',
  errMarketTagPending: '넣지 않은 태그가 있습니다. Enter나 넣기로 넣거나 지워 주세요.',
  errMarketImageUrl: 'http 또는 https로 시작하는 500자 이하의 URL을 입력해 주세요.',
  errMarketCloseAt: '거래 마감 시각은 현재보다 뒤여야 합니다.',
  // 시각 (#22, ADR-0098). 순서를 어긴 두 시각은 두 칸 모두에 같은 문장을 보인다(분 단위, #172 12항, 오너 답
  // 2026-10-31 A1). 선행 마감은 앞뒤 조각 사이에 간격의 분 수가 들어간다('{{…}}'는 쓰지 않는다).
  errMarketScheduledTime: '날짜와 시각으로 입력하거나 비워 두세요.',
  errMarketTimeZone: '판정 기준 시간대를 목록에서 골라 주세요.',
  errMarketTimeOpenBeforeClose: '예정 개장 시각은 거래 마감 시각보다 앞서야 합니다.',
  errMarketTimeCloseByJudgement: '거래 마감 시각은 예정 판정 시각과 같거나 앞서야 합니다.',
  errMarketTimeDeadlineByJudgement: '사건 기한은 예정 판정 시각과 같거나 앞서야 합니다.',
  errMarketLeadCloseBefore: '거래 마감 시각은 발표 예정 시각보다',
  errMarketLeadCloseTail: '분 이상 앞서야 합니다(선행 마감).',
  // 간격의 분 수를 모를 때(화면이 그 값을 읽지 못한 거절)의 같은 문장.
  errMarketLeadClose: '거래 마감 시각은 발표 예정 시각보다 선행 마감 간격 이상 앞서야 합니다.',
  errMarketLeadCloseUndecided:
    '선행 마감 간격(출시 설정)이 미정이라 발표 예정 시각에 맞춘 마감을 검사할 수 없습니다. 간격을 정한 뒤 다시 저장해 주세요.',
  // 거래 중인 시장 (#172 14항, 오너 답 A2): 마감은 늦추기만 하고(앞당기는 것은 조기 마감: 거래를 일시
  // 중단한 뒤 다른 관리자가 승인한다, #114·오너 답 Q2), 예정 개장·예정 판정 시각은 바꾸지 않는다.
  errMarketCloseEarlier:
    '거래 중인 시장의 거래 마감 시각은 앞당길 수 없습니다. 일찍 끝내려면 거래를 일시 중단한 뒤 조기 마감하세요.',
  errMarketTimeFixed: '거래 중인 시장에서는 바꿀 수 없습니다.',
  errMarketSlug: '슬러그는 영문 소문자·숫자·한글·하이픈 3~80자로 입력하거나 비워 두세요.',
  errMarketSlugTaken: '이미 사용 중인 슬러그입니다.',
  errMarketInvalid: '입력값을 확인해 주세요.',
  errMarketIssueStage:
    '최신 근거로 이슈 단계와 결과 확정 여부를 확인하고 같은 질문이 거래 중인지 검토해 주세요.',
  errMarketOfficialAnnouncement:
    '제목과 YES 조건에 사건 기한을 명시하고 그때까지 공식 발표가 있는지를 기준으로 작성해 주세요.',
  // 검수 제출(#78)의 개설 항목 검사 거절(OPEN_ITEMS_MISSING): 뒤에 ': '와 빠진 항목의 이름
  // (openItem…)이 붙는다. 응답이 항목을 싣지 않았으면 마침표로 끝낸다. 상세는 다시 읽혀 초안의 안내가 같은
  // 항목을 보인다. 승인에서의 같은 거절은 errMarketReviewOpenItems다.
  errMarketOpenItemsMissing: '검수 제출 전에 채우거나 고칠 항목이 있습니다',
  errMarketRulesOpen: '열린 시장의 규칙은 비울 수 없습니다.',
  errMarketStatus: '지금 상태에서는 할 수 없는 작업입니다. 화면을 새로 고쳐 주세요.',

  // --- admin: payments / audit (M3) ---
  adminNoPayments: '결제 내역이 없습니다.',
  paymentStatusPending: '처리 중',
  paymentStatusSucceeded: '완료',
  paymentStatusFailed: '실패',
  paymentStatusCancelled: '취소됨',
  paymentStatusRefunding: '환불 처리 중',
  paymentStatusRefunded: '환불됨',
  adminNoAuditFailures: '감사 실패가 없습니다.',
  auditKindLedgerMismatch: '원장·잔고 불일치',

  // --- admin: release settings (#170, ADR-0055, docs/SETTINGS.md) ---
  // 상태 이름(미정·설계 제안·시험값·승인됨)은 @buddha/shared의 RELEASE_SETTING_STATUS_LABELS다.
  // 바꾼 값의 적용 시점은 오너 결정(2026-10-13): 바꾼 뒤 시작하는 일에만.
  adminReleaseSettings: '출시 설정',
  adminReleaseSettingsIntro:
    '시뮬레이션이나 운영 승인으로 정하는 값입니다. 각 항목에서 변경 승인 규칙을 확인하세요. 변경 기록에는 사유·작업자·시각·전후 값과 승인 인원이 남습니다. 봇 주문 시간 설정을 바꾸면 기존 봇 주문이 취소될 수 있습니다.',
  // Claude changes are the sole exception to the common approval rule (#432, ADR-0237).
  adminReleaseSettingsApprovedRule:
    'Claude 설정은 관리자 한 명이 사유를 적어 승인할 수 있습니다. 나머지 항목을 승인됨으로 바꾸려면 다른 관리자의 승인이 필요합니다.',
  adminReleaseSettingUndecidedHint: '값이 아직 정해지지 않았습니다.',
  adminReleaseSettingProposalHint: '기획의 설계 제안 값입니다. 승인된 값이 아닙니다.',
  adminReleaseSettingTestHint:
    '출시 값이 정해지기 전 내부 시험에 쓰는 값입니다. 출시 값이 아닙니다.',
  adminReleaseSettingApprovedHint: '출시 값으로 승인된 값입니다.',
  adminReleaseSettingsUndecidedOnly: '미정만 보기',
  adminReleaseSettingsTotal: '전체',
  adminReleaseSettingsCountUnit: '개',
  adminReleaseSettingsEmpty: '등록된 항목이 없습니다.',
  adminReleaseSettingsNoUndecided: '미정인 항목이 없습니다.',
  adminReleaseSettingValue: '값',
  adminReleaseSettingUnit: '단위',
  adminReleaseSettingLastChange: '마지막 변경',
  adminReleaseSettingEdit: '변경',
  adminReleaseSettingEditTitle: '출시 설정을 바꿉니다',
  adminReleaseSettingStatus: '상태',
  adminReleaseSettingValueTextHint: '입력한 글자 그대로 저장됩니다.',
  adminReleaseSettingValueJsonHint: '숫자·참거짓·목록은 JSON으로 입력합니다. 예: 24, true, [1, 2]',
  adminReleaseSettingValueFormat: '입력 형식',
  adminReleaseSettingValueUndecided: '미정으로 두면 값을 지웁니다.',
  adminReleaseSettingReason: '변경 사유',
  adminReleaseSettingReasonHint:
    '근거 ADR 번호를 적어 주세요. 변경 기록에 작업자·시각·전후 값과 함께 남습니다.',
  adminReleaseSettingApplyNotice:
    '바꾼 값은 바꾼 뒤 시작하는 일에만 적용됩니다. 이미 진행 중인 일은 시작할 때 읽은 값을 그대로 씁니다.',
  adminReleaseSettingTimingWarning:
    '이 설정을 승인하거나 승인된 값을 변경·해제하면 M15 운영 규칙이 적용된 시장의 기존 봇 주문이 취소됩니다. 숫자가 같아도 승인 상태가 바뀌면 대기 순서를 잃습니다. 재계산 후 새 주문을 낼 때까지 봇 호가가 없을 수 있습니다.',
  adminReleaseSettingSubmit: '저장',
  adminReleaseSettingSaved: '출시 설정을 바꿨습니다.',
  // 지금 상태·값과 같은 변경은 거절한다(오너 결정 #170). 저장 버튼 옆과 서버 거절의 알림.
  adminReleaseSettingUnchanged: '바뀐 내용이 없습니다.',
  adminReleaseSettingChanges: '변경 기록',
  adminReleaseSettingChangesEmpty: '변경 기록이 없습니다.',
  adminReleaseSettingChangeActor: '작업자',
  adminReleaseSettingChangeReason: '사유',
  adminReleaseSettingUnregistered: '등록되지 않은 항목',

  // --- admin: release setting approvals (#331, ADR-0175; owner answers 331-1…331-7) ---
  // 항목 줄의 '변경 승인' 한 줄: 묶음과 1인 방향.
  adminReleaseSettingApprovalLabel: '변경 승인',
  adminReleaseSettingRuleObservation: '관측 값 · 관리자 한 명이 바로 바꿉니다.',
  // #411, #424 (M15-Q7): 봇 운영 — 승인됨으로 바꾸는 것 말고는 관리자 한 명이 사유와 함께.
  adminReleaseSettingRuleBotOperation:
    '봇 운영 · 관리자 한 명이 사유를 적어 값을 넣거나 바꾸거나 미정으로 돌릴 수 있습니다. 승인됨으로 바꾸려면 다른 관리자의 승인이 필요합니다.',
  adminReleaseSettingRuleClaude:
    'Claude 생성 · 관리자 한 명이 사유를 적어 값을 바로 승인하거나 바꾸거나 미정으로 돌릴 수 있습니다.',
  adminReleaseSettingRuleAutoPause:
    '즉시 중단 자동화 · 켜기(참)는 관리자 한 명이 바로 적용합니다. 거짓으로 설정하기, 미정으로 되돌리기, 승인됨으로 바꾸기에는 다른 관리자의 승인이 필요합니다.',
  adminReleaseSettingRuleIntake:
    '주문 접수 · 닫기(거짓·미정)는 관리자 한 명이 바로, 열기(참)는 승인.',
  adminReleaseSettingRuleRetention:
    '보존기간 · 값을 바꾸면 길게든 짧게든 승인, 미정으로 돌리기와 승인됨에서 내리기는 한 명이 바로.',
  adminReleaseSettingRuleNoDirection:
    '경제 값 · 값을 바꾸면 방향과 상관없이 승인, 미정으로 돌리기는 한 명이 바로.',
  adminReleaseSettingRuleDisputeWindow:
    '경제 값 · 값을 바꾸는 것도 미정으로 돌리는 것도 승인(1,440분이 아닌 값은 새 ADR 먼저).',
  adminReleaseSettingRuleLower: '경제 값 · 낮추기와 미정으로 돌리기는 한 명이 바로, 그 밖은 승인.',
  adminReleaseSettingRuleHigher: '경제 값 · 높이기와 미정으로 돌리기는 한 명이 바로, 그 밖은 승인.',
  adminReleaseSettingRuleRateLimit:
    '경제 값 · 낮추기와 미정에서 넣기는 한 명이 바로, 높이기와 미정으로 돌리기는 승인.',
  adminReleaseSettingRuleStage:
    '위험 단계 · 낮추기와 유효한 세 값을 미정·무효 조합으로 만드는 것(모든 봇 호가 멈춤)은 한 명이 바로, 그 밖은 승인(멈춘 동안의 높이기와 다시 유효하게 하기도).',
  // 변경 창의 경로 미리보기.
  adminReleaseSettingPathOne: '바로 반영합니다 — 관리자 한 명의 변경입니다.',
  adminReleaseSettingPathTwo:
    '다른 관리자가 승인해야 반영됩니다 — 승인 요청으로 올라가고, 그때까지 값은 그대로입니다.',
  adminReleaseSettingRequestSubmit: '승인 요청',
  adminReleaseSettingRequested: '승인 요청을 올렸습니다. 다른 관리자가 승인하면 반영됩니다.',
  adminReleaseSettingPendingBlocks: '이 항목에는 승인을 기다리는 요청이 있습니다.',
  adminReleaseSettingApprovedNeedsTwo:
    '승인됨으로 두면 승인 요청이 됩니다. 바로 반영하려면 시험값이나 설계 제안을 고르세요.',
  adminReleaseSettingPendingBadge: '승인 대기',
  // 근거(RELEASE_SETTING_CHANGE_BASES)의 문장.
  adminReleaseSettingBasisApprovedTarget: '승인됨으로 바꾸는 변경',
  adminReleaseSettingBasisStatusOnly: '값은 그대로, 상태만 승인됨이 아닌 쪽으로',
  adminReleaseSettingBasisObservation: '관측 값',
  adminReleaseSettingBasisBotOperation: '봇 운영 값',
  adminReleaseSettingBasisClaude: 'Claude 생성 설정',
  adminReleaseSettingBasisIntakeOpen: '주문 접수 열기',
  adminReleaseSettingBasisIntakeClose: '주문 접수 닫기',
  adminReleaseSettingBasisUndecidedStop: '미정으로 돌려 멈추기',
  adminReleaseSettingBasisUndecidedLoosens: '미정으로 돌리면 제한이 풀림',
  adminReleaseSettingBasisUndecidedBlocks: '미정으로 돌리면 판정·정산이 막힘',
  adminReleaseSettingBasisEnterValue: '미정에서 값을 넣는 열기',
  adminReleaseSettingBasisEnterTightens: '미정에서 값을 넣어 조이기',
  adminReleaseSettingBasisStageStop: '위험 단계 조합이 미정·무효가 되어 모든 봇 호가 멈춤',
  adminReleaseSettingBasisStageResume: '위험 단계 조합이 다시 유효해져 모든 봇이 다시 호가',
  adminReleaseSettingBasisReduce: '줄이는 방향',
  adminReleaseSettingBasisIncrease: '늘리는 방향',
  adminReleaseSettingBasisNoDirection: '줄이는 방향이 없는 항목',
  // '승인 요청' 칸.
  adminReleaseSettingRequests: '승인 요청',
  adminReleaseSettingRequestsIntro:
    '한 관리자가 올린 2인 변경입니다. 요청한 관리자는 철회만 하고, 다른 관리자가 사유를 적어 승인하거나 반려합니다. 승인하면 그때 반영됩니다.',
  adminReleaseSettingRequestsPendingOnly: '대기만 보기',
  adminReleaseSettingRequestsEmpty: '승인 요청이 없습니다.',
  adminReleaseSettingRequestRequester: '요청',
  adminReleaseSettingRequestReason: '요청 사유',
  adminReleaseSettingRequestBasis: '근거',
  adminReleaseSettingRequestDecider: '결정',
  adminReleaseSettingRequestDecisionReason: '결정 사유',
  adminReleaseSettingRequestOwn: '내가 올린 요청입니다. 다른 관리자가 결정합니다.',
  adminReleaseSettingRequestStale:
    '현재 설정이나 서비스 버전에서는 이 요청을 승인할 수 없습니다. 반려하거나 요청자가 철회해 주세요.',
  adminReleaseSettingApprove: '승인',
  adminReleaseSettingReject: '반려',
  adminReleaseSettingRetract: '철회',
  adminReleaseSettingApprovedToast: '승인했습니다. 출시 설정에 반영했습니다.',
  adminReleaseSettingRejectedToast: '반려했습니다.',
  adminReleaseSettingRetractedToast: '요청을 철회했습니다.',
  adminReleaseSettingStatusPending: '대기',
  adminReleaseSettingStatusApproved: '승인',
  adminReleaseSettingStatusRejected: '반려',
  adminReleaseSettingStatusRetracted: '철회',
  // 변경 기록의 경로(331-4: 1인 변경을 구분해 보인다).
  adminReleaseSettingPathOneBadge: '1인 즉시',
  adminReleaseSettingPathTwoBadge: '2인 승인',
  adminReleaseSettingChangeRequester: '요청',
  adminReleaseSettingChangeApprover: '승인',
  adminReleaseSettingChangeApprovalReason: '승인 사유',
  // RELEASE_SETTING_REASON_MAX_LENGTH와 같아야 한다(release-settings.test.ts가 확인한다).
  errReleaseSettingReason: '변경 사유를 1~500자로 입력해 주세요.',
  errReleaseSettingValueRequired:
    '값을 입력해 주세요. 값을 두지 않으려면 상태를 미정으로 고릅니다.',
  errReleaseSettingValueFormat: 'JSON으로 읽을 수 없는 값입니다.',
  errReleaseSettingValueInvalid: '이 항목의 형식에 맞지 않는 값입니다.',
  errReleaseSettingNotFound: '등록되지 않은 항목입니다. 화면을 새로 고쳐 주세요.',
  // RELEASE_SETTING_NOT_ALLOWED(#331)의 까닭과 2인 요청의 no_decider.
  errReleaseSettingRequestPending:
    '이 항목에는 승인을 기다리는 요청이 이미 있습니다. 그 요청이 결정되거나 철회된 뒤 다시 요청해 주세요.',
  errReleaseSettingEditStale:
    '편집 중에 설정이 바뀌었습니다. 최신 상태와 값을 확인하고 다시 변경해 주세요.',
  errReleaseSettingStale:
    '현재 설정이나 서비스 버전에서는 이 요청을 승인할 수 없습니다. 반려하거나 요청자가 철회해 주세요.',
  errReleaseSettingRequesterIneligible:
    '요청한 관리자가 더는 관리자가 아니어서 승인할 수 없습니다. 반려해 주세요.',
  errMakerTimingUnavailable:
    '일부 시장에서 봇 주문 취소와 대사를 마치지 못해 시간 설정을 바꾸지 않았습니다. 대사 결과와 보류 상태를 확인해 주세요.',
  errReleaseSettingLossBudgetUnavailable:
    '일부 시장의 손실을 계산할 수 없어 예산을 변경하지 못했습니다. 신규 배정은 계속 중단됩니다. 봇 자산과 장부를 대사한 뒤 다시 시도해 주세요.',
  errReleaseSettingNoDecider:
    '승인할 다른 관리자가 없어 요청할 수 없습니다. 줄이기·멈추기는 관리자 한 명이 바로 할 수 있습니다.',
  errReleaseSettingRequestNotFound: '요청을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.',
  errReleaseSettingDecisionReason: '결정 사유를 1~500자로 입력해 주세요.',

  // --- admin: admin accounts (#171, ADR-0056) ---
  // 관리자 권한은 하나이고, 관리자가 화면에서 사유를 남기고 다른 관리자의 승인 없이 부여·회수한다.
  // 부여 조건, 2명 하한, 회수 때의 로그아웃은 오너 결정(2026-10-13 #171)이다. 부여 조건의 둘째는
  // 휴대전화 본인확인이다(ADR-0069 결정 4 #58, ADR-0070 — 옛 '실명·휴대전화 입력'을 대신한다). '2명'은
  // MIN_ADMINS와 같아야 하고, 사유 500자는 ADMIN_ROLE_REASON_MAX_LENGTH와 같아야 한다
  // (admin-accounts.test.ts가 확인한다).
  adminAccounts: '운영자 계정',
  adminAccountsIntro:
    '관리자 권한은 하나이며, 관리자가 사유를 남기고 부여·회수합니다. 부여·회수할 때마다 작업자·대상 계정·시각·사유가 권한 변경 기록에 남습니다.',
  adminAccountsGrantRule: '이메일 인증과 휴대전화 본인확인을 마친 계정에만 부여할 수 있습니다.',
  adminAccountsRevokeRule:
    '회수한 뒤에도 관리자가 2명 이상 남아야 합니다. 내 계정의 권한을 회수할 때도 같습니다.',
  adminAccountsRevokeEffect:
    '회수하면 그 계정은 모든 기기에서 로그아웃되고, 바로 관리자 기능을 쓸 수 없습니다.',
  adminAccountsCountUnit: '명',
  adminAccountsSelf: '나',
  adminAccountsGrantedAt: '부여',
  adminAccountsGrantUnknown: '부여 기록 없음',
  adminAccountsRevoke: '회수',
  adminAccountsGrantTitle: '관리자 권한 부여',
  adminAccountsGrantIntro: '이메일 또는 닉네임으로 계정을 찾아 부여합니다.',
  adminAccountsGrant: '부여',
  adminAccountsGrantDialogTitle: '관리자 권한을 부여합니다',
  adminAccountsGrantNotice:
    '이메일 인증과 휴대전화 본인확인을 마친 계정에만 부여할 수 있습니다. 부여하면 이 계정은 다음 요청부터 관리자 기능을 씁니다.',
  adminAccountsGrantDone: '관리자 권한을 부여했습니다.',
  adminAccountsRevokeDialogTitle: '관리자 권한을 회수합니다',
  adminAccountsRevokeNotice:
    '회수하면 이 계정의 모든 세션이 끝나 모든 기기에서 로그아웃되고, 다음 요청부터 관리자 기능을 쓸 수 없습니다. 회수한 뒤에도 관리자가 2명 이상 남아야 합니다.',
  adminAccountsRevokeSelfNotice:
    '내 계정의 권한을 회수합니다. 회수하면 나도 바로 로그아웃되고 첫 화면으로 이동합니다.',
  adminAccountsRevokeDone: '관리자 권한을 회수했습니다.',
  adminAccountsReason: '사유',
  adminAccountsReasonHint: '권한 변경 기록에 작업자·대상 계정·시각과 함께 남습니다.',
  adminAccountsChanges: '권한 변경 기록',
  adminAccountsChangesEmpty: '권한 변경 기록이 없습니다.',
  adminAccountsChangeGrant: '부여',
  adminAccountsChangeRevoke: '회수',
  adminAccountsChangeActor: '작업자',
  adminAccountsChangeReason: '사유',
  adminAccountsTargetGone: '삭제된 계정',
  errAdminRoleReason: '사유를 1~500자로 입력해 주세요.',
  errAdminGrantAlreadyAdmin: '이미 관리자인 계정입니다.',
  errAdminGrantEmailNotVerified:
    '이메일 인증을 마치지 않은 계정입니다. 이메일 인증과 휴대전화 본인확인을 마친 계정에만 관리자 권한을 부여할 수 있습니다.',
  errAdminGrantPhoneNotVerified:
    '휴대전화 본인확인을 마치지 않은 계정입니다. 이메일 인증과 휴대전화 본인확인을 마친 계정에만 관리자 권한을 부여할 수 있습니다.',
  // 탈퇴한 계정(#140, ADR-0086 7-19): 다시 로그인하지 못하고 프로필이 바뀌지 않으므로 부여할 수 없다. 부여
  // 검색에는 탈퇴한 계정이 나오지 않고(오너 결정 2026-10-23 (2차) 5), 검색한 뒤 탈퇴한 계정의 부여가 이
  // 문장으로 거절된다(ACCOUNT_CLOSED).
  adminGrantClosed: '탈퇴한 계정이라 관리자 권한을 부여할 수 없습니다.',
  errAdminRevokeNotAdmin: '관리자가 아닌 계정입니다. 이미 회수되었을 수 있습니다.',
  errAdminRevokeMinAdmins:
    '회수하면 관리자가 2명보다 적어지므로 회수할 수 없습니다. 회수한 뒤에도 관리자가 2명 이상 남아야 하고, 내 계정의 권한을 회수할 때도 같습니다. 다른 계정에 먼저 관리자 권한을 부여해 주세요.',
  errAdminAccountNotFound: '계정을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.',

  // --- admin: SMS 발송 현황 (#183, ADR-0070) ---
  // 본인확인 인증번호 문자의 수만 보인다(오너 결정 2026-10-18 2차: 발송 알림 대신 관리자 화면의 발송 현황).
  // '보낸 문자'는 한도에 드는 발송(결과를 알 수 없는 발송 포함), '보내지 못함'은 사업자가 거절해 한도에 들지
  // 않은 발송이다. 서비스 한도의 수는 API가 준다(serviceLimit = PHONE_VERIFICATION_LIMITS.serviceDailySends).
  adminSms: 'SMS 발송',
  adminSmsIntro:
    '본인확인 인증번호 문자의 발송 수입니다. 번호·실명·계정은 보이지 않고 수만 셉니다. 날짜는 한국 시간입니다.',
  adminSmsLast24Hours: '최근 24시간',
  adminSmsAsOf: '기준 시각',
  adminSmsSent: '보낸 문자',
  adminSmsSentHint:
    '서비스 전체의 24시간 한도에 드는 발송입니다. 결과를 알 수 없는 발송도 듭니다. 한도에 이르면 새 발송이 멈춥니다.',
  adminSmsUnknown: '결과를 알 수 없음',
  adminSmsUnknownHint:
    '문자 발송 사업자의 답을 받지 못한 발송입니다. 문자가 갔을 수 있어 한도에 셉니다.',
  adminSmsRefused: '보내지 못함',
  adminSmsRefusedHint:
    '사업자가 받지 않은 것이 확실한 발송입니다(키 없음, 거절 등). 한도에 세지 않습니다.',
  adminSmsDays: '최근 7일',
  adminSmsDate: '날짜',
  adminSmsToday: '오늘',

  // --- admin: 관리자 알림 (#397, ADR-0218) ---
  // M15-Q5 '긴급 SMS·정기 이메일 — 모두 관리자 화면 목록에도 남김': 알림마다 관리자별 전달 기록(경로·결과·
  // 보내지 않은 까닭·시도 횟수)을 보이고, 휴대전화 번호·이메일 주소는 보이지 않는다. 운영에서는 개인정보
  // 처리방침·수집·이용 동의와 맞는지 오너가 답할 때까지 바깥 발송이 꺼져 '보내지 않음 · 발송 꺼짐'으로
  // 남는다(ADR-0218 결정 7).
  adminAlerts: '관리자 알림',
  adminAlertsIntro:
    '운영 중 생긴 일을 관리자에게 알린 기록입니다. 발송 대상이 있으면 긴급 알림은 SMS로, 정기 알림은 이메일로 보냅니다. 발송 여부와 관계없이 모든 알림이 이 목록에 남습니다. 관리자마다 전달 결과를 보이며, 휴대전화 번호와 이메일 주소는 보이지 않습니다. 시각은 한국 시간입니다.',
  adminAlertsEmpty: '아직 알림이 없습니다.',
  adminAlertsFilter: '{day} (KST) · {group}',
  adminAlertsFilterEmpty: '이 날짜에 해당하는 알림이 없습니다.',
  adminAlertsFilterInvalid: '알림 종류와 날짜를 확인해 주세요.',
  adminAlertsClearFilter: '전체 알림 보기',
  // 운영 알림 (#450). 상태는 사건 당시 기록이며 현재 운영 상태와 다를 수 있다.
  adminAlertsGenerationFailed: 'Claude 요청 실패',
  adminAlertsGenerationRefused: 'Claude 응답 거절',
  adminAlertsClassification: '이슈 분류',
  adminAlertsDraft: '질문 초안 생성',
  adminAlertsWeekly: '시리즈 제안 생성',
  adminAlertsWeeklyPlans: '주간 편성안',
  adminAlertsProviderError: 'Claude 요청을 완료하지 못했습니다.',
  adminAlertsInvalidResponse: 'Claude 응답이 예상한 형식과 맞지 않습니다.',
  adminAlertsDraftRejected: '응답을 받은 뒤 초안 저장 조건을 충족하지 못했습니다.',
  adminAlertsClaudeBudget: 'Claude 비용 상한',
  adminAlertsClaudeDaily: '하루 비용 상한',
  adminAlertsClaudeMonthly: '월 비용 상한',
  adminAlertsClaudeReached: '사용액과 예약액의 합계가 비용 상한에 도달했습니다.',
  adminAlertsClaudeHeadroom: '남은 예산이 이번 요청의 최대 비용보다 적어 호출을 보류했습니다.',
  adminAlertsSimulated: '모의 실행',
  adminAlertsMakerFault: '봇 실행 장애',
  adminAlertsMakerProtection: '봇 보호 상태 진입',
  adminAlertsMakerRun: '실행 ID',
  adminAlertsProtectionEvent: '보호 기록 번호',
  adminAlertsDirectionalFlow: '체결이 한 방향으로 쏠렸습니다.',
  adminAlertsCumulativeRisk: '누적 위험이 설정한 기준을 넘은 상태가 이어졌습니다.',
  adminAlertsTrialTimeout: '시험 공급 관측 시간이 끝났습니다.',
  adminAlertsTrialExhausted: '시험 공급 수량을 모두 사용했습니다.',
  adminAlertsLossBudget: '봇 누적 손실 예산 도달',
  adminAlertsCollection: '출처 수집 점검',
  adminAlertsCollectionStale: '예상 갱신 주기가 지났지만 새 자료나 변경 사항이 없습니다.',
  adminAlertsCollectionFailures: '자료 수집에 3회 이상 연속 실패했습니다.',
  adminAlertsDigest: '운영 요약',
  adminAlertsDigestSlot: '정기 요약 시각',
  adminAlertsDrafts: '미검토 초안 {count}건',
  adminAlertsSeriesDrafts: '시리즈 초안이 포함된 시장 목록',
  adminAlertsPendingReviews: '검수 대기 {count}건',
  adminAlertsReconciliation: '시장 대사 이상 감지',
  adminAlertsAssetMismatch: '자산·담보 불일치',
  adminAlertsAutomaticPause: '이번 대사에서 이 시장의 거래를 자동으로 일시 중단했습니다.',
  adminAlertsNoNewPause: '이번 대사에서 이 시장의 거래를 새로 중단하지 않았습니다.',
  adminAlertsReconciliationResult: '대사 결과 번호',
  adminAlertsReconciliationMarket: '시장 상세 보기',
  adminAlertsUrgent: '긴급',
  adminAlertsRegular: '정기',
  adminAlertsChannelSms: 'SMS',
  adminAlertsChannelEmail: '이메일',
  adminAlertsStatusPending: '대기',
  adminAlertsStatusSending: '보내는 중',
  adminAlertsStatusSent: '보냄',
  adminAlertsStatusNotSent: '보내지 않음',
  adminAlertsStatusFailed: '실패',
  adminAlertsStatusUnconfirmed: '확인 안 됨',
  adminAlertsReasonChannelOff: '발송 꺼짐',
  adminAlertsReasonNotAdmin: '관리자 아님',
  // 필수 동의(개인정보 수집·이용 포함)가 지금 판에 서 있지 않은 관리자 — 온보딩을 마치지 않은 시드 관리자,
  // 다시 동의를 묻는 새 판에 아직 동의하지 않은 관리자(ADR-0218 I-13).
  adminAlertsReasonNoConsent: '필수 동의 없음',
  adminAlertsReasonNoContact: '확인된 연락처 없음',
  adminAlertsReasonSmsDailyLimit: '하루 SMS 한도',
  adminAlertsReasonReviewClosed: '검토 시작 또는 대기 종료',
  // `시도 2회`
  adminAlertsAttempts: '시도',
  adminAlertsAttemptsUnit: '회',
  adminAlertsEventKey: '사건 키',
  adminAlertsNoDeliveries: '전달 기록이 없습니다. 이 목록에만 남은 알림입니다.',

  // --- admin: 반복 링크 검토 목록 (#187, ADR-0083) ---
  // 오너 결정(ADR-0069 결정 2 #45-15, 결정 4 #187): 같은 사람이 같은 주소를 24시간에 3개 이상의 글·댓글에
  // 쓰거나, 서로 다른 3명 이상이 24시간에 같은 주소를 쓰면 운영자 검토 목록에 올린다. 글은 그대로 보인다.
  // '사람'은 본인확인한 번호다(결정 7). 시장의 공식 출처 주소와 운영자의 글은 세지 않는다. 수는 시험이
  // LINK_REPEAT_THRESHOLD·LINK_CHECK_MAX와 견준다. 오너 결정 2026-10-22: 같은 주소·규칙끼리 묶어 항목 수를
  // 보이고, 운영자가 '확인함'(문제 없음·조치함)으로 표시하면 운영 기록에 남고 기본 목록에서 빠진다(필터로
  // 본다). 글·댓글마다 본문 순서로 앞의 링크 20개까지 본다. 숨김 같은 조치는 #50의 운영 처리다.
  adminLinkFlags: '반복 링크',
  adminLinkFlagsIntro:
    "같은 사람(본인확인한 번호)이 24시간 안에 같은 주소를 글·댓글 3개 이상에 쓰거나, 서로 다른 3명 이상이 24시간 안에 같은 주소를 쓰면 그 글·댓글이 여기에 올라옵니다. 같은 주소·규칙의 항목은 한 줄로 묶어 항목 수와 최근 탐지 시각을 보입니다. 글은 거절하거나 숨기지 않고 그대로 보입니다. 주소는 견준 모양(scheme·도메인은 소문자, 끝 슬래시·utm 같은 추적용 덧붙임·# 뒤를 뺀 것)으로 보이고, 단축 주소는 풀지 않습니다. 글·댓글마다 본문 순서로 앞의 링크 20개까지 봅니다. 시장의 공식 출처 주소와 운영자의 글은 세지 않습니다. 살펴본 줄을 결과(문제 없음·조치함)와 함께 확인함으로 표시하면 이 목록에서 빠지고 '확인함'에서 볼 수 있습니다. 시각은 한국 시간입니다.",
  adminLinkFlagsOpen: '확인 전',
  adminLinkFlagsReviewed: '확인함',
  adminLinkFlagSameAccount: '한 사람이 3번 이상',
  adminLinkFlagManyAccounts: '3명 이상이 사용',
  adminLinkFlagItems: '항목',
  adminLinkFlagItemsUnit: '개',
  adminLinkFlagLatest: '최근 탐지',
  adminLinkFlagShowItems: '항목 보기',
  adminLinkFlagHideItems: '항목 접기',
  adminLinkFlagFlaggedAt: '탐지',
  adminLinkFlagPost: '근거 글',
  adminLinkFlagComment: '댓글',
  adminLinkFlagAuthor: '작성자',
  adminLinkFlagMarket: '시장',
  adminLinkFlagWrittenAt: '작성',
  adminLinkFlagEdited: '수정됨',
  adminLinkFlagDeleted: '작성자가 삭제',
  adminLinkFlagHidden: '숨김',
  adminNoLinkFlags: '검토할 반복 링크가 없습니다.',
  adminNoReviewedLinkFlags: '확인함으로 표시한 반복 링크가 없습니다.',
  // 펼친 줄에 항목이 없을 때 — 화면이 읽은 뒤 다른 운영자가 표시했거나 항목이 지워졌다(까닭은 가리지 못한다).
  adminLinkFlagItemsGone: '이 줄에 남은 항목이 없습니다. 목록을 다시 불러왔습니다.',
  // '확인함' 표시 (오너 결정 2026-10-22): 결과는 둘, 메모는 고르기. 조치 자체는 #50의 운영 처리에서 한다.
  adminLinkFlagReview: '확인함으로 표시',
  adminLinkFlagReviewTitle: '확인함으로 표시',
  adminLinkFlagReviewBody:
    "이 주소·규칙으로 지금 보이는 항목을 확인함으로 표시합니다. 표시한 항목은 이 목록에서 빠지고 '확인함'에서 볼 수 있습니다. 숨김·경고 같은 조치는 이 표시와 따로 합니다.",
  adminLinkFlagOutcome: '결과',
  adminLinkFlagNoIssue: '문제 없음',
  adminLinkFlagActioned: '조치함',
  adminLinkFlagNote: '메모 (선택)',
  adminLinkFlagReviewDone: '확인함으로 표시했습니다.',
  adminLinkFlagReviewGone:
    '표시할 항목이 남아 있지 않습니다. 다른 운영자가 먼저 표시했을 수 있어 목록을 다시 불러왔습니다.',
  adminLinkFlagReviewedAt: '확인',
  adminLinkFlagReviewer: '운영자',
  adminSmsCountUnit: '건',

  // --- admin: 운영 공지 (#138, ADR-0077) ---
  // 모든 운영자가 쓰고·고치고·고정하고·해제하며 다른 운영자의 승인은 없다(#45-8). 고정은 동시에 3개까지
  // (NOTICE_PIN_LIMIT, notices.test.ts가 같은 수인지 본다)이고 자동 해제는 없다. 해제한 공지는 공지 목록에
  // 남아 다시 고정할 수 있다. 공지는 '운영팀'으로 보이고, 네 작업은 운영자와 시각만 운영 기록에 남는다
  // (사유 없음, #138). 지우는 기능은 없다(ADR-0077 결정 8-7).
  // 안내는 목록 화면과 쓰기 화면에 함께 보이므로 '여기'가 아니라 '공지 목록'이라 쓴다. 고정한 공지만 공개한다
  // (오너 결정 2026-10-21, ADR-0077 — 고정하지 않았거나 푼 공지는 주소로도 없는 공지처럼 보이고 이 화면에만 남는다).
  // 지우는 기능은 없다(같은 날 «이대로»). 이 안내 문장은 오너가 같은 날 2차 답에서 이대로 두었다.
  adminNotices: '공지',
  adminNoticesIntro:
    "공지는 커뮤니티 목록 위의 고정 영역에 보입니다. 동시에 3개까지 고정할 수 있고, 해제한 공지는 공지 목록에 남아 다시 고정할 수 있습니다. 고정한 공지만 누구나 읽을 수 있고, 고정하지 않은 공지는 공지 목록에만 보입니다. 공지는 지울 수 없고 고칠 수만 있습니다. 공지는 '운영팀'의 이름으로 보이고 댓글·좋아요·신고를 받지 않습니다.",
  adminNoticeRecordHint:
    '쓰기·수정·고정·해제는 작업한 운영자와 시각이 운영 기록에 남고, 공지 수정 화면에서 운영 기록과 이전 판을 볼 수 있습니다.',
  adminNoticeWrite: '공지 쓰기',
  adminNoticesPinned: '고정한 공지',
  adminNoticesUnpinned: '고정하지 않은 공지',
  adminNoticesPinnedEmpty: '고정한 공지가 없습니다.',
  adminNoticesUnpinnedEmpty: '고정하지 않은 공지가 없습니다.',
  adminNoticeCreatedAt: '작성',
  adminNoticePinnedAt: '고정',
  adminNoticePin: '고정',
  adminNoticeUnpin: '고정 해제',
  adminNoticeView: '공지 보기',
  adminNoticePinnedToast: '공지를 고정했습니다.',
  adminNoticeUnpinnedToast: '공지 고정을 해제했습니다.',
  adminNoticeCreated: '공지를 썼습니다. 목록에서 고정할 수 있습니다.',
  adminNoticeSaved: '공지를 고쳤습니다.',
  adminNoticeUnchanged: '바뀐 내용이 없습니다.',
  adminNoticeNewTitle: '공지 쓰기',
  adminNoticeEditTitle: '공지 수정',
  adminNoticeSubmit: '올리기',
  adminNoticeSave: '저장',
  adminNoticeStatePinned: '고정 중',
  adminNoticeStateUnpinned: '고정하지 않음',
  adminNoticeBack: '공지 목록으로',
  adminNoticeNotFound: '공지를 찾을 수 없습니다.',
  adminNoticeRefreshFailed:
    '최신 정보를 불러오지 못했습니다. 보이는 내용은 마지막으로 불러온 것입니다.',
  noticeWriteTitleLabel: '제목',
  noticeWriteTitlePlaceholder: '공지 제목',
  noticeWriteBodyPlaceholder: '공지 내용을 적어 주세요. 링크와 이미지를 넣을 수 있습니다.',
  // 고정이 이미 3개일 때(NOTICE_PIN_LIMIT_REACHED). 자동으로 해제하지 않으므로 해제를 먼저 하게 한다.
  errNoticePinLimit:
    '공지는 동시에 3개까지 고정할 수 있습니다. 고정한 공지 하나를 해제한 뒤 다시 고정해 주세요.',
  errNoticeTitle: '제목을 100자 이하의 한 줄로 입력해 주세요.',
  // 수정 화면을 연 뒤 공지가 저장되었을 때(NOTICE_EDIT_CONFLICT). 누가 저장했든 — 같은 운영자의 다른 탭이어도 —
  // 같은 중립 문장이다(오너 결정 2026-10-21 (2차)). 쓰던 내용은 화면에 남고, '최신 내용 불러오기'가 그것을 최신 판으로
  // 바꾼다(ADR-0077).
  errNoticeEditConflict: '그사이 공지가 고쳐졌습니다. 최신 내용을 불러와 주세요.',
  // 거절 안내의 둘째 줄과 단추(묻는 창 없이 다시 연다) — 오너 결정 2026-10-21 (2차) «이대로».
  adminNoticeEditConflictHint: '최신 내용을 불러오면 쓰던 내용은 사라집니다.',
  adminNoticeReloadLatest: '최신 내용 불러오기',
  // 공지 수정 화면의 운영 기록과 이전 판(오너 결정 2026-10-21: 운영자·시각·동작, 이전 판을 보임). 사유는 없다.
  adminNoticeActions: '운영 기록',
  adminNoticeActionsEmpty: '운영 기록이 없습니다.',
  adminNoticeActionCreate: '작성',
  adminNoticeActionUpdate: '수정',
  adminNoticeActionPin: '고정',
  adminNoticeActionUnpin: '고정 해제',
  adminNoticeActionRevision: '바뀌기 전 판',
  adminNoticeActorUnknown: '기록 없음',
  adminNoticeRevisions: '이전 판',
  adminNoticeRevisionsEmpty: '이전 판이 없습니다.',
  adminNoticeRevisionWritten: '작성',
  adminNoticeRevisionReplaced: '바뀜',
  adminNoticeRevisionBadge: '이전 판',
  adminNoticeRevisionNotFound: '이전 판을 찾을 수 없습니다.',
  adminNoticeBackToEdit: '공지 수정으로',
  // --- admin: 보존기간 처리 기록 (#184, ADR-0087) ---
  // 워커가 매일 한 번 보존기간이 지난 기록을 지우고 종류마다 지운 수·적용한 기간·처리 시각만 남긴다(ADR-0069
  // 결정 4 #184 «경과 처리 기록»: 개인정보 내용은 남기지 않음). 기간은 출시 설정의 값이고 '승인됨'인 종류만
  // 지운다(결정 7). 닉네임 보류의 30일은 #57-6의 고정값이라 설정이 없다. 종류의 이름은 RETENTION_PURGE_KINDS
  // 하나하나의 것이다(lib/retention.ts). 오류로 끝내지 못한 종류는 그 실행의 줄에 '실패'로 보인다(오너 결정
  // 2026-10-24 14 — 처리 기록의 `outcome`). 그 줄의 수는 '오류 전까지 500건'이다 — 이름 옆의 '실패'와 떨어져
  // '실패 500건'(실패한 수)으로 읽히지 않게. 실패의 기록마저 DB가 거절하면 그 실행에 줄이 없거나 '실패' 없이
  // 지운 수만 보인다(ADR-0087 7-21) — 안내의 마지막 문장.
  adminRetention: '보존기간 처리',
  adminRetentionIntro:
    '보존기간이 지난 기록을 매일 한 번 지운 결과입니다. 종류마다 지운 수와 적용한 기간, 처리 시각만 남고 지운 내용은 남지 않습니다.',
  adminRetentionSettingsNotice:
    '보존기간은 출시 설정에서 종류마다 넣습니다. 상태가 승인됨인 종류만 지우고, 미정·설계 제안·시험값인 종류는 지우지 않아 기록도 없습니다. 숨긴 채로 남은 글·댓글과 함께 지운 수정 이력은 신고·제재 기록의 기간으로 보입니다. 30일이 지난 닉네임 보류는 설정 없이 늘 지웁니다. 처리 중 오류가 난 종류는 그날 줄에 실패로 표시되고 오류 전까지 지운 수만 보이며, 다음 날 다시 처리합니다. 실패 기록마저 남기지 못한 오류는 그날 줄이 없거나 실패 표시 없이 지운 수만 보일 수 있습니다.',
  adminRetentionSettingsLink: '출시 설정 열기',
  adminRetentionEmpty: '처리 기록이 없습니다.',
  adminRetentionRanAt: '처리 시각',
  adminRetentionPeriod: '기간',
  adminRetentionDayUnit: '일',
  adminRetentionCountUnit: '건',
  adminRetentionCountBeforeFailure: '오류 전까지',
  adminRetentionFailed: '실패',
  adminRetentionKindNicknameHolds: '30일이 지난 닉네임 보류',
  adminRetentionKindPostRevisions: '글 수정 이력',
  adminRetentionKindCommentRevisions: '댓글 수정 이력',
  adminRetentionKindDeletedPosts: '지운 글 원문',
  adminRetentionKindDeletedComments: '지운 댓글 원문',
  // 탈퇴한 회원의 글·댓글 가운데 운영자가 숨긴 채로 남은 것의 내용(오너 결정 2026-10-24 3): 지운 원문처럼 비우고
  // 숨김 조치와 그 수정 이력과 함께 지운다 — 조치는 '제재 기록'의 줄에, 수정 이력은 '글 수정 이력'·'댓글 수정
  // 이력'의 줄에 든다(오너 결정 2026-10-24 (2차) 2 — '신고·제재 기록'의 기간으로 세어, 그 기간이 수정 이력
  // 자신의 기간과 다르면 따로 된 줄이고 같으면 한 줄에 더한다. 다만 수정 이력 자신의 단계가 그 실행에서 실패했으면
  // 그 뒤에 함께 지운 수는 '오류 전까지'가 아니라서 실패한 줄 바로 다음의 따로 된 줄이다 — lib/retention.ts).
  adminRetentionKindHiddenPosts: '숨긴 글 원문',
  adminRetentionKindHiddenComments: '숨긴 댓글 원문',
  adminRetentionKindReports: '신고 기록',
  adminRetentionKindRemovedProfileItems: '운영자가 지운 프로필 항목',
  adminRetentionKindModerationActions: '제재 기록',
  adminRetentionKindApprovalRequests: '계정 제한 요청',
  // #187의 반복 링크 검토 목록(ADR-0083)의 항목: '신고·제재 기록'의 기간으로 탐지된 때와 '확인함' 가운데
  // 늦은 때부터 센다(오너 결정 2026-10-24 13). 이름은 그 목록을 부르는 말(ADR-0083 '검토 목록')로 골랐다.
  adminRetentionKindLinkFlags: '반복 링크 검토 목록',
  // 판정 이의(#175, ADR-0104): 탈퇴한 계정이 낸 것 가운데 기각·수용·철회되거나 정정으로 종결된 것(#176)의
  // 근거 링크와 사유 — '신고·제재 기록'의 기간으로 탈퇴 시각과 처리·철회·종결 시각 가운데 늦은 때부터 센다. 그 자리에서 비우고 이의
  // 건수와 처리 상태는 남는다(#24의 공개 기록). 검토 중인 것은 지우지 않는다.
  adminRetentionKindMarketDisputes: '판정 이의 본문',
  adminRetentionKindConsentRecords: '동의 기록',
  adminRetentionKindPhoneVerificationRecords: '본인확인 기록',
  // 시장 제안(#77, ADR-0089): 탈퇴한 계정의 것, 처리가 끝난 뒤 — 새 항목 '시장 제안 기록 보존기간'(ADR-0087의
  // 오너 결정 2026-10-24 13)의 기간으로 센다.
  adminRetentionKindMarketProposals: '시장 제안 기록',
  // 알림함의 알림(#53, ADR-0157; 오너 답 53-7·53-10): 살아 있는 계정의 것도 읽음 여부와 상관없이 '알림
  // 보존기간'의 기간으로 발생 시각(묶인 알림은 가장 늦은 사건의 시각)부터 센다. 탈퇴한 계정의 알림은 탈퇴할 때 모두
  // 지워 이 줄에 들지 않는다.
  adminRetentionKindNotifications: '알림',
  // 방문 기록(#151, ADR-0170; 오너 답 151-5): 모든 계정의 시장 상세 방문 기록(계정·시장·한국 날짜)을 '방문 기록
  // 보존기간'의 기간으로 조회한 한국 날짜의 0시(KST)부터 센다. 탈퇴로 지우지 않는다.
  adminRetentionKindMarketVisits: '방문 기록',
  // 만료된 세션(#339, ADR-0181; 오너 답 339-1·339-2): 모든 계정의 로그인 세션(접속 주소·브라우저)을 '만료 세션
  // 보존기간'의 기간으로 만료 시각부터 센다. 로그아웃·탈퇴로 지운 세션은 이 줄에 들지 않는다.
  adminRetentionKindExpiredSessions: '만료된 세션',
  // --- admin: 재지급 기록 (#74, ADR-0155; 오너 답 2026-11-21 3: 관리자 화면은 지급 기록 조회만) ---
  // 회원이 지갑에서 신청해 그 요청에서 바로 받은 재지급, 최근 것부터 20개씩. 관리자가 주거나 거두는 기능은
  // 없고(ADR-0107), 금액과 조건은 출시 설정의 여섯 값이다. '신청 때 가용 코인'은 지급하기 직전 잠금 아래에서
  // 읽은 가용 코인이다(소진 확인).
  adminRegrants: '재지급 기록',
  adminRegrantsIntro:
    '회원이 지갑에서 신청해 받은 재지급입니다. 조건을 채운 신청은 그 자리에서 지급되고, 관리자가 지급하거나 거두는 기능은 없습니다.',
  adminRegrantsSettingsNotice:
    '1회 지급액·신청 기준·대기기간·주기와 횟수·누적 상한은 출시 설정의 값이고, 하나라도 미정이면 재지급을 받지 않습니다.',
  adminRegrantsSettingsLink: '출시 설정 열기',
  adminRegrantsEmpty: '재지급 기록이 없습니다.',
  adminRegrantAmount: '지급액',
  adminRegrantAvailableBefore: '신청 때 가용 코인',

  // --- markets (M4) ---
  // 홈 (PLAN 11.3, ADR-0041 Kalshi 형): 헤더 2단의 상위 카테고리 · 왼쪽 세부 분류 · 정렬 · 검색.
  // 카테고리 목록은 API가 주고 '전체'만 붙인다. 장르 표기는 붙여 쓴다(N01 §1, 오너 결정 #14).
  homeTitle: '예측시장',
  marketsAll: '전체',
  // 세부 분류 사이드바의 첫 줄 — 상위 카테고리 하나의 전체 시장(Kalshi의 "All markets").
  marketsAllInCategory: '전체 시장',
  marketCategories: '카테고리',
  marketSubcategories: '세부 분류',
  marketSort: '정렬',
  // The existing recommended order keeps its key and calculation (#456).
  sortRecommended: '24시간 거래량',
  sortVolume: '거래량 순',
  sortNewest: '신규',
  sortClosing: '마감 임박',
  sortWatched: '최근 관심 등록 순',
  // 분류(결정 1의 12): 전체·카테고리에 겹쳐 고르는 관심 시장. 로그인하지 않았으면 고를 때 로그인으로 간다.
  homeWatchlistToggle: '관심 시장',
  searchLabel: '시장 검색',
  // Kalshi의 "Trade on anything". 라벨은 searchLabel이 따로 지므로 자리 표시자는 초대장이어도 된다.
  searchPlaceholder: '시장을 찾아보세요',
  searchSubmit: '검색',
  marketsEmpty: '아직 열린 시장이 없습니다.',
  // 홈 영역 순서와 범위는 M15-D28을 따른다 (#456).
  homeFeaturedTitle: '주요 이슈',
  homeFeaturedHint: '운영자 편성',
  homeTradableTitle: '거래 가능한 시장',
  homeClosingTitle: '마감 임박',
  homeSettledTitle: '최근 정산',
  homeScheduledTitle: '개장 예정',
  homeScheduledHint: '아직 거래가 시작되지 않은 시장입니다. 마감이 가까운 순서로 보입니다.',
  // 시장 검색 (#15, ADR-0066): 홈과 다른 결과 화면(ADR-0061 결정 1의 14). 처음에는 공개된 모든 상태를
  // 보이고, 상태 필터는 '모든 상태'와 상태 라벨마다 하나다(결정 1의 13, 취소 포함은 ADR-0093 결정 3의 #174
  // 행). 결과 '무효'와 표시 '판정 지연'의 필터는 없다. 제목의 부분 일치나 태그 이름의 완전 일치(대소문자·
  // 띄어쓰기는 가리지 않는다, #17)로 찾는다. 결과 없음 · 불러오는 중 · 연결 오류를 서로 다르게 보인다(N02 §3).
  searchTitle: '시장 검색',
  searchStatus: '상태',
  searchStatusAll: '모든 상태',
  searchCategory: '카테고리',
  searchCategoryAll: '모든 카테고리',
  // 검색 화면 안 검색창(과 그 검색 영역)의 접근 이름. 헤더 검색창(searchLabel)은 어디서든 새로 찾고, 이것은
  // 화면에서 고른 상태·카테고리·정렬로 찾는다(ADR-0066). 두 검색 영역이 같은 이름이면 화면 낭독기로 가를 수 없다.
  searchRefineLabel: '고른 조건으로 검색',
  marketsSearchEmpty: '검색 결과가 없습니다.',
  // 검색어 없이 연 화면(결정 3의 #15): 로그인하지 않은 방문자에게는 검색어 입력 안내, 로그인한 회원에게는
  // 본인의 최근 검색 기록(중복 없이 최근 10개, 하나씩·전체 지우기). 최근 검색은 본인에게 보이고 공개 응답에는
  // 싣지 않는다(ADR-0066의 선택). 운영자가 볼 수 있는 범위는 #37 11항이 정한다.
  searchPrompt: '찾을 시장의 검색어를 입력해 주세요.',
  recentSearches: '최근 검색',
  recentSearchesEmpty: '최근 검색 기록이 없습니다.',
  recentSearchDelete: '삭제',
  recentSearchesClear: '전체 삭제',
  recentSearchDeleteFailed: '최근 검색을 지우지 못했습니다. 잠시 후 다시 시도해 주세요.',
  // 관심 시장을 켠 홈: 거래 중인 관심 시장만 보인다(다른 상태의 관심 시장은 MY에 남는다). 글은 오너가 준
  // 것이고(ADR-0065), 그 ADR이 #174 때 맞추라고 한 앞의 상태 이름은 거래 중 시장의 라벨이다(ADR-0093
  // 결정 1 12항). 뒤 문장은 MY의 빈 관심 시장과 같다(오너 결정 2026-10-16).
  watchlistViewEmpty: `거래 중인 관심 시장이 없습니다. ${WATCHLIST_HOW_TO_ADD}`,
  // 로그인하지 않은 방문자가 관심 시장을 켠 주소를 열었을 때. 목록은 본인에게만 보인다(#37).
  watchlistViewSignedOut: '로그인하면 관심 시장을 볼 수 있습니다.',
  // 카드와 상세 헤더의 짧은 라벨. 숫자·시각은 언제나 호출 쪽에서 붙인다.
  marketCloseAt: '마감',
  marketClosingSoon: '마감 임박',
  marketCardRecommended: '운영 추천',
  marketCardNew: '신규',
  marketRemaining: '남은 시간',
  // A-M3-31: 마감 시각이 지난 `open` 시장도 마감 작업이 돌 때까지 목록에 남는다. 카운트다운이
  // 이 문구로 바뀐다. 마감 전의 상태(개장 예정·거래 중·거래 일시 중단)는 마감 시각이 지나기 전까지 이
  // 글이 아니라 남은 시간이다(#174). 상태 배지의 marketStatusClosed와는 다른 자리다.
  marketClosed: '마감됨',
  marketTraders: '참여자',
  marketCardBuyHint: '시장 상세에서 지정가 매수 화면을 엽니다. 주문은 직접 확인한 뒤 제출합니다.',
  // 카드 바닥줄 오른쪽의 '최근 체결 <절대 시각>'(#61, ADR-0136): 시장가격을 정한 마지막 체결의
  // 시각. 낱말은 오너가 정했다(ADR-0135 결정 1의 1). 상세 헤더(#64)도 이 키를 쓴다.
  marketLastFillAt: '최근 체결',
  // 개장 예정 카드 마감 줄의 '예정 개장 <절대 시각>'(#61, ADR-0136의 8-1). 상세 규칙 영역의
  // rulesScheduledOpenAt '예정 개장 시각'과 같은 말뿌리이고, 상태 배지 '개장 예정'과는 다르다.
  // '개장 <시각>'은 실제 개장 시각(openAt, ADR-0065)으로 읽혀 쓰지 않는다.
  marketScheduledOpenAt: '예정 개장',
  // formatRemaining(lib/datetime.ts)이 숫자에 붙이는 단위. 문자열은 여기에만 있다.
  unitDay: '일',
  unitHour: '시간',
  unitMinute: '분',
  unitSecond: '초',

  // 상세
  marketDetailTitle: '시장 상세',
  marketNotFound: '시장을 찾을 수 없습니다.',
  marketRefreshFailed: '최신 정보를 불러오지 못했습니다. 표시된 값은 마지막으로 불러온 것입니다.',
  // 보던 시장이 공개에서 내려갔을 때(#78: 개장 예정에서 초안으로 되돌림) 상세가 다시 읽고 찾지 못하면.
  marketNoLongerPublic:
    '이 시장은 지금 공개되어 있지 않습니다. 표시된 값은 마지막으로 불러온 것입니다.',
  marketRecentFills: '최근 체결',
  marketFillsEmpty: '아직 체결이 없습니다.',
  marketMyPosition: '내 포지션',
  marketMyPositionEmpty: '아직 이 시장에 참여하지 않았습니다.',
  // 상세의 배치 틀 (#122, ADR-0067). 배경은 시장의 설명(description)이다. 내 거래와 내 대기
  // 주문은 #123이(ADR-0141), 호가창은 #122가(ADR-0138), 공개 판정 기록은 #24가 채웠다. 자리의
  // 제목은 그 결정의 글 그대로다(오너 결정 2026-10-17). 내 거래와 내 대기 주문은 로그인한 본인에게만
  // 보인다(ADR-0061 결정 1의 18).
  marketBackground: '배경',
  // 배경 근거 링크 (#401, ADR-0222; N07 §4.1 '배경 | 확인된 사실 위주 2~4문장, 근거 링크 포함'): 공개 상세의
  // 배경 아래 목록. 링크는 새 탭에서 열린다. 근거 링크가 없는 시장은 이 목록이 없다.
  marketBackgroundLinks: '근거 링크',
  marketOrderBook: '호가창',
  // 호가창 (#122, ADR-0138; ADR-0135 B1·B2·B3). YES·NO는 copy.yes·copy.no다. 쪽 이름은 호가의
  // 쪽이지 계정의 방향이 아니다. 빈 쪽은 '호가 없음'(N02 §5)이고 거절 사유 '호가 부족'과 다르다.
  // 누적 수량은 선택한 계약의 각 쪽에서 최우선 가격부터 더한다(#452).
  marketBookAsks: '매도호가',
  marketBookBids: '매수호가',
  marketBookBest: '최우선',
  marketBookEmpty: '호가 없음',
  marketBookPrice: '가격',
  marketBookQty: '수량',
  marketBookCumulative: '누적 수량',
  marketBookContract: '호가창 계약 선택',
  marketBookLimitAction: '지정가로 입력',
  marketBookLimitHint: '호가를 누르면 지정가만 입력됩니다. 주문은 제출되지 않습니다.',
  marketBookNeitherSide: '현재 매도호가와 매수호가가 모두 없습니다.',
  marketBookNoAsks: '현재 매도호가가 없어 바로 살 수 없습니다.',
  marketBookNoBids: '현재 매수호가가 없어 바로 팔 수 없습니다.',
  marketBookPartialBuy: '매도호가 수량이 부족해 매수 주문이 부분 체결될 수 있습니다.',
  marketBookPartialSell: '매수호가 수량이 부족해 매도 주문이 부분 체결될 수 있습니다.',
  marketBookWaitLimit: '지정가로 대기할 수 있습니다.',
  // 글자는 목록의 '더 보기'와 같지만 다시 읽지 않는다: 이미 받은 그 쪽의 가격대를 펼칠 뿐이라
  // (B2) 알릴 실패가 없고, 쪽 단위 목록을 훑는 load-more-failed.test.ts(`copy.loadMore`) 밖이다.
  marketBookShowAll: '더 보기',
  // 펼친 쪽에서 같은 버튼이 바뀌는 글자(오너 결정 2026-11-16): 누르면 그 쪽을 다시 5단계로 접는다.
  // 다른 화면의 '…접기'(adminLinkFlagHideItems·consentHideText)와 따로 둔다.
  marketBookCollapse: '접기',
  // 거래할 수 없는 시장의 사유 한 줄(B3). 호가 답의 사유를 거절 사유 이름(개장 전·일시 중단·마감)
  // 으로 말한다 — #173의 상태 라벨이 아니다(마감 시각이 지난 '거래 중' 시장도 '마감'이다).
  marketBookReasonNotOpenYet: '개장 전에는 거래할 수 없습니다.',
  marketBookReasonPaused: '일시 중단 중에는 거래할 수 없습니다.',
  marketBookReasonClosed: '마감되어 거래할 수 없습니다.',
  marketMyTrades: '내 거래',
  marketMyOpenOrders: '내 대기 주문',
  marketJudgingRecord: '공개 판정 기록',
  judgingRecordStale: '새 상태의 판정 기록을 아직 불러오지 못했습니다.',
  // 토론 (#47, ADR-0075): 이 시장의 근거 글을 시장 줄을 뺀 커뮤니티 목록의 카드로 최신순으로, 상세
  // 안에서 모두(20개씩 더 보기), 글 수와 함께(ADR-0069 결정 4 #47). 모든 공개 상태가 글을 받으므로
  // (#45-6) 글쓰기 진입(copy.communityWrite '글쓰기')은 늘 있다. 글 수는 목록이 보이는 글의 수다
  // (지우거나 숨긴 글은 세지 않는다) — 글 화면의 '댓글 N'과 같은 꼴. 빈 토론의 글은 오너가 그대로
  // 두었다(오너 결정 2026-10-20).
  marketDiscussion: '토론',
  marketDiscussionCount: '글',
  marketDiscussionEmpty: '아직 이 시장의 글이 없습니다. 첫 글을 써 보세요.',
  // 관련 시장 (#445, M15-D4): 같은 대표 주제의 시장, 공개된 대표 주제가 없으면 운영자가 연결한 시장.
  // 보여 줄 시장이 없으면 영역을 숨긴다.
  marketRelated: '관련 시장',
  marketRelatedEmpty: '관련 시장이 없습니다.',
  // 관련 소식 (#82, ADR-0184; 오너 답 82-4·82-8): 운영자가 이 시장에 넣은 소식의 제목(원문 링크)·출처
  // 이름·게시 시각을 게시 시각 최신순으로. 목록 위의 한 줄은 82-8의 예 그대로이고 읽는 중·실패·빈
  // 목록·행의 모든 상태에서 보인다(차트 아래 한 줄과 같은 방식). 키에 뒷말(Heading 등)을 붙여, 소식
  // 표의 drizzle 식별자와 같은 이름이 되지 않게 했다 — 그 이름은 AC 6의 정적 검사가 쓰는 곳을 센다
  // (I-20). 서비스 안내 링크는 없다(I-15).
  marketNewsHeading: '관련 소식',
  marketNewsNotice:
    '소식은 참고용이며, 시장가격의 움직임이나 결과의 원인을 뜻하지 않습니다. 판정은 규칙의 출처로 합니다.',
  marketNewsEmpty: '관련 소식이 없습니다.',
  // 주제 (#81, ADR-0088, #409, ADR-0230, #445): 공개한 주제는 비로그인도 본다.
  // 기간이 없으면 진행 중으로 표시한다. 결과는 결과 확정·지급 중·지급 완료 시장만 싣는다.
  themesTitle: '주제',
  themesEmpty: '공개된 주제가 없습니다.',
  themeStatusUpcoming: '예정',
  themeStatusOngoing: '진행 중',
  themeStatusEnded: '종료',
  themePeriod: '기간',
  // 주제 기간의 날짜(오너 결정 2026-10-19 '10월 20일 ~ 11월 3일'): 올해가 아닌 날짜가 있으면 연도를
  // 붙인다('2025년 10월 20일 ~ 11월 3일', 같은 날 2차).
  dateYearSuffix: '년',
  dateMonthSuffix: '월',
  dateDaySuffix: '일',
  themeNotFound: '주제를 찾을 수 없습니다.',
  themeBackToList: '주제 목록',
  themeMarketCount: '관련 시장 {n}개',
  themeSeriesCount: '시리즈 {n}개',
  themeSeriesMarketCount: '공개 시장 {n}개',
  themeIndependentMarkets:
    '각 시장은 독립적인 YES/NO 질문입니다. 시장별 YES 가격의 합이 100일 필요는 없습니다.',
  themeNotices: '공지',
  themeNoticesEmpty: '공지가 없습니다.',
  // 고친 공지의 표시(오너 결정 2026-10-19).
  themeNoticeEdited: '수정됨',
  themeMarkets: '시장',
  themeMarketsEmpty: '시장이 없습니다.',
  themeResults: '결과',
  themeResultsEmpty: '결과가 나온 시장이 없습니다.',
  // 탐색 홈의 추천 주제 칩은 관리자가 정한 순서다. 추천이 없어도 목록으로 갈 수 있다.
  homeThemesFeatured: '추천 주제',
  homeThemesAll: '모든 주제',
  // 시장 카드와 경로에는 시리즈를 우선 표시하고, 요약 끝에는 공개된 모든 소속 주제를 보인다.
  marketSeries: '시리즈',
  marketRepresentativeTheme: '대표 주제',
  marketThemes: '주제',
  // 시장 상세의 태그 (#17): 소속 주제 링크 앞에 넣은 순서대로 '#이름' 칩을 보인다.
  marketTags: '태그',
  // 비로그인 방문자에게 개인 영역(내 포지션·내 대기 주문·내 거래) 대신 그 자리에 하나만 보이는
  // 로그인 안내(오너 결정 2026-10-17, '로그인 안내 하나'). 버튼은 copy.login이고 이 상세로 돌아온다.
  marketPersonalSignedOut: '로그인하면 이 시장의 내 포지션·대기 주문·거래를 볼 수 있습니다.',
  // 차트와 호가 아래의 시장 상세 정보 (N07 §8.6).
  marketDetailTabs: '시장 상세 정보',
  marketDetailRules: '규칙·근거',
  marketDetailPayout: '지급·정산',
  marketDetailTimeline: '진행 일정',
  marketTimelineOpen: '공개',
  marketTimelineScheduledOpen: '공개 예정',
  marketTimelineScheduledClose: '거래 마감 예정',
  marketTimelineProvisional: '잠정 결과 공개',
  marketTimelineDisputeDue: '이의 종료 예정',
  marketTimelineDisputeEnded: '이의 종료',
  marketTimelineAfterPublication: '잠정 결과 공개 시 결정',
  marketTimelineAwaitingPublication: '공개 전',
  marketTimelineAwaitingResolution: '확정 전',
  marketTimelineSettlement: '정산 상태',
  marketTimelineBeforePayment: '지급 전',
  marketTimelinePaymentPending: '지급 대기',
  // 주문 패널(#66, ADR-0140). 모바일 진입점 'YES 매수'·'NO 매수'는 copy.yes·copy.no와 copy.buy를
  // 잇고 그 옆에 최우선 매도호가를 붙인다(ADR-0135 D2). 패널은 데스크톱 열과 모바일 시트가 같다.
  orderPanelTitle: '주문',
  orderContract: '계약',
  orderSideGroup: '매수·매도',
  orderKind: '주문 방식',
  orderKindIoc: '즉시 거래',
  orderKindGtc: '지정가',
  orderSizeGroup: '수량·금액',
  orderQty: '수량',
  // 입력 칸은 '금액', 확인 화면의 행은 N02 §6의 '예산'이다.
  orderBudgetInput: '금액',
  orderBudget: '예산',
  orderLimit: '한도가격',
  // 입력 칸의 범위 안내: '1계약부터 1,000,000계약까지 입력할 수 있습니다.'의 앞뒤.
  orderRangeFrom: '부터',
  orderRangeTo: '까지 입력할 수 있습니다.',
  orderDigitsOnly: '숫자만 입력할 수 있습니다.',
  // 견적과 확인 화면의 행(N02 §6, N01 §8, ADR-0135 D5·D6).
  orderFilled: '예상 체결량',
  orderImmediate: '지금 체결 예상',
  orderResting: '대기 예상',
  orderAvgPrice: '평균가',
  orderPay: '예상 지불',
  orderReceive: '예상 수령',
  orderUnspent: '남는 금액',
  orderPayFull: '전량 체결 시 예상 지불',
  // 지정가의 '예상 지불'·'예상 수령'은 지금 체결될 부분만이다: 바로 위 '지금 체결 예상' 행과 같은 말로
  // 그 몫임을 이름에 적는다(ADR-0140 결정 2-23). 즉시 거래는 위 두 이름 그대로다.
  orderPayImmediate: '지금 체결분 예상 지불',
  orderReceiveImmediate: '지금 체결분 예상 수령',
  orderMaxSpend: '최대 지출',
  orderMaxBuyPrice: '최대 매수 단가',
  orderMinSellPrice: '최소 매도 단가',
  orderMinReceive: '최소 수령(전량 체결 시)',
  orderFee: '수수료',
  orderPayoutWin: '정답 시 총지급',
  orderNet: '순이익',
  orderPayoutLose: '오답 시 지급',
  orderPayoutVoid: '무효 시 지급',
  orderPerContract: '계약당',
  orderTotal: '합계',
  orderUnfilled: '미체결 처리',
  orderUnfilledIoc: '남은 수량 취소',
  orderUnfilledGtc: '시장 마감 때 만료',
  orderNone: '—',
  orderQuoteNotice: '현재 호가 기준 예상입니다.',
  // 확인 화면의 금액 줄 이름은 그대로 두고 계산 기준을 덧붙인다(#463, M15-D16).
  orderReviewAverage: '예상 평균가는 현재 호가에서 바로 체결 가능한 수량을 기준으로 합니다.',
  orderReviewProtectionBuy: '가격 보호 한도인 {price}보다 비싸게 사지 않습니다.',
  orderReviewProtectionSell: '가격 보호 한도인 {price}보다 싸게 팔지 않습니다.',
  orderReviewLimitBuy: '한도가격인 {price}보다 비싸게 사지 않습니다.',
  orderReviewLimitSell: '한도가격인 {price}보다 싸게 팔지 않습니다.',
  orderReviewPayoutIoc:
    '정답 시 총지급액은 예상 체결량 기준입니다. 여기서 예상 지불액을 빼면 예상 순이익입니다.',
  orderReviewPayoutGtc:
    '정답 시 총지급액은 전량 체결 기준입니다. 여기서 전량 체결 시 예상 지불액을 빼면 예상 순이익입니다.',
  orderReviewPartial:
    '부분 체결 예상입니다. 요청한 {requested} 중 지금은 {filled}만 체결될 수 있습니다.',
  orderReviewBudgetShort:
    '부분 체결 예상입니다. 현재 매도호가가 부족해 {filled}만 체결될 수 있습니다. 미체결분은 바로 취소됩니다.',
  orderReviewBudgetLimit:
    '부분 체결 예상입니다. 가격 보호 한도 안에서는 {filled}만 체결될 수 있습니다. 미체결분은 바로 취소됩니다.',
  orderReviewRest: '남은 {remaining}은 한도가격에 대기할 수 있습니다.',
  orderReviewCancel: '예상대로 체결되면 남은 {remaining}은 바로 취소됩니다.',
  orderReviewSelfTradeRisk:
    '내 대기 주문과 먼저 만나면 이번 주문이 거절됩니다. 일부 체결 후에 만나면 남은 수량이 취소됩니다.',
  orderReviewSelfTrade: '자기 체결을 막기 위해 남은 {remaining}은 취소됩니다.',
  orderReviewWaiting: '현재 호가 기준으로는 전량이 한도가격에 대기할 것으로 예상됩니다.',
  orderReviewCancelSelfTrade: '자기 체결 방지로 남은 수량 취소',
  // 첫 주문 안내(#59, ADR-0154): 주문 확인 화면에서 그 계정의 첫 주문이 접수될 때까지(거절로 끝난 주문은
  // 세지 않는다) 펼쳐 보이고, 그 뒤에는 '첫 주문 안내 다시 보기'로 연다(오너 답 2026-11-21 #59-1·2). 고른
  // 주문 방식에 따라 지급 규칙(marketPayoutCriteria, M15-D16) 뒤에 즉시 거래는 부분 체결·가격 보호,
  // 지정가는 지정가 대기·부분 체결을 보여 준다(#59-3). 숫자는 CONTRACT_TERMS에서 붙인다. 서비스 안내의 주문
  // 방식 절(/guide#orders)로 가는 링크를 끝에 새 탭으로 둔다(#59-4 '그 이슈에서 연결을 더한다', #136, ADR-0177).
  firstOrderGuideTitle: '첫 주문 안내',
  firstOrderGuideShow: '첫 주문 안내 다시 보기',
  firstOrderGuideHide: '첫 주문 안내 접기',
  // '정답인 계약은 계약마다 100 Coin, 오답인 계약은 0 Coin을 받습니다.'의 조각. 거래를 맞히기로 말하지 않고
  // 확인 화면의 행(정답 시 총지급·오답 시 지급)과 같은 '정답·오답'을 쓴다(오너 결정 #14-5, ADR-0052).
  firstOrderGuidePayoutWinHead: '정답인 계약은 계약마다',
  firstOrderGuidePayoutLoseHead: ', 오답인 계약은',
  firstOrderGuidePayoutTail: '을 받습니다.',
  // '시장이 무효로 끝나면 YES·NO 모두 계약마다 50 Coin을 받습니다.' 무효 지급은 YES·NO가 같다(ADR-0118).
  firstOrderGuideVoidHead: '시장이 무효로 끝나면 YES·NO 모두 계약마다',
  firstOrderGuideResting: '지정가 대기',
  firstOrderGuideRestingBody:
    '지정가 주문은 한도가격에 맞는 상대 주문이 나올 때까지 호가창에서 기다립니다. 기다리는 동안 매수는 필요한 Coin이, 매도는 계약이 잠기고, 체결되지 않은 수량은 취소할 수 있습니다. 시장 마감 때까지 체결되지 않은 수량은 만료됩니다.',
  firstOrderGuidePartial: '부분 체결',
  firstOrderGuidePartialIoc:
    '즉시 거래는 지금 호가로 체결할 수 있는 만큼만 체결하고, 남은 수량은 바로 취소합니다.',
  // 지정가의 부분 체결은 방향마다: 매수는 체결된 계약이 보유가 되고, 매도는 체결된 만큼 Coin을 받는다.
  firstOrderGuidePartialGtcBuy:
    '일부만 체결되면 체결된 계약은 바로 보유가 되고, 남은 수량은 호가창에서 계속 기다립니다.',
  firstOrderGuidePartialGtcSell:
    '일부만 체결되면 체결된 계약만큼 바로 Coin을 받고, 남은 수량은 호가창에서 계속 기다립니다.',
  firstOrderGuideProtection: '가격 보호',
  // 앞에 copy.orderMaxBuyPrice 또는 copy.orderMinSellPrice가 붙는다.
  firstOrderGuideProtectionBuy:
    '보다 비싸게 사지 않습니다. 확인하는 사이 호가가 움직이면 덜 체결되거나 체결되지 않을 수 있습니다.',
  firstOrderGuideProtectionSell:
    '보다 싸게 팔지 않습니다. 확인하는 사이 호가가 움직이면 덜 체결되거나 체결되지 않을 수 있습니다.',
  firstOrderGuideProtectionHead: '즉시 거래는 아래의',
  orderBudgetNotice: '입력한 금액을 다 쓰지 않을 수 있습니다.',
  orderQuoteLoading: '견적을 계산하는 중',
  orderQuoteFailed: '견적을 불러오지 못했습니다. 잠시 뒤 다시 시도하세요.',
  // D8: 지정가가 반대 호가를 넘어 일부가 바로 체결될 때. 가운데에 'N계약'이 들어간다.
  orderImmediateNoticeHead: '현재 호가와 한도가격을 기준으로',
  orderImmediateNoticeTail: '이 바로 체결될 수 있습니다.',
  // D7: 확인 화면에 머무는 동안 호가가 바뀌면 숫자는 그대로 두고 알린다. 제출은 막지 않는다.
  orderBookChanged: '호가가 바뀌었습니다.',
  orderRequote: '다시 견적',
  // '다시 견적'이 새 견적을 얼렸을 때 늘 있는 알림 줄에 넣는 한 줄(결정 2-19).
  orderRequoted: '견적을 새로 읽었습니다.',
  // 주문 확인을 끄는 줄(ADR-0140 결정 2, D9·결과 4). 둘에는 '지정가로 바꾸기' 단추가 붙는다.
  orderBlockNoQuote:
    '이 방향은 호가 없음이라 즉시 거래할 수 없습니다. 지정가로 주문할 수 있습니다.',
  orderBlockNoWidth: '이 시장은 지금 즉시 거래를 받지 않습니다. 지정가로 주문할 수 있습니다.',
  orderBlockBudget: '이 금액으로는 1계약도 살 수 없습니다.',
  // 견적 단계의 가격 한도 막힘: 아직 주문하지 않았으니 거절 문장(과거형)이 아니라 지금의 문장이다.
  orderBlockPriceLimit:
    '가격 한도 — 반대 호가가 가격 한도보다 나빠 지금은 즉시 거래로 체결되지 않습니다. 지정가로 주문할 수 있습니다.',
  orderSwitchToGtc: '지정가로 바꾸기',
  // D11: 사유와 수치만, 링크 없음. 이름은 H6.
  orderShortCoinHead: '잔액 부족 — 가용 코인',
  orderNeed: '필요',
  orderShortContractsHead: '보유량 부족 —',
  orderSellable: '매도 가능',
  orderEarlySell: '중도 매도',
  orderRestingSellLock: '대기 매도 잠금',
  orderSellNone: '매도할 수 있는 계약이 없습니다.',
  // D13: 값은 보이고 주문 확인과 매도 진입만 끈다(오너 답 66-Q3). 계정 제한은 끝과 조치·신고 내역 링크.
  orderAdmin: '관리자 계정은 주문할 수 없습니다.',
  orderRestricted: '계정 제한 중에는 주문할 수 없습니다',
  orderRestrictedUntil: '까지',
  orderRestrictedNoEnd: '기한 없음',
  // 틈(거래 중인데 호가 답에 사유가 있을 때)의 계약 버튼·진입 버튼 가격 자리: '호가 없음' 대신 사유의
  // 짧은 이름이다(거절 사유와 같은 낱말, ADR-0140 결정 2-23).
  orderClosedShortNotOpenYet: '개장 전',
  orderClosedShortPaused: '일시 중단',
  orderClosedShortClosed: '마감',
  // D3: 비로그인은 입력과 견적까지, 주문 확인에서 로그인 안내. 되살린 뒤의 알림(D4, 자동 제출 없음).
  orderSignIn: '주문하려면 로그인하세요. 입력한 내용은 이 탭에서 1시간 동안 남습니다.',
  orderRestored: '입력한 주문을 되살렸습니다. 확인 뒤 다시 제출하세요.',
  // 진행.
  orderConfirmOpen: '주문 확인',
  orderReviewTitle: '주문 확인',
  orderEdit: '수정',
  orderSubmit: '주문 제출',
  orderDisconnected:
    '실시간 연결이 없어 주문 제출을 잠시 멈췄습니다. 연결이 돌아와도 자동으로 제출되지 않습니다.',
  orderConnectionRetry: '연결 다시 확인',
  orderPendingDisconnected:
    '실시간 연결이 끊겼습니다. 보낸 주문은 자동으로 다시 제출되지 않습니다.',
  orderLastBookUpdate: '호가 마지막 갱신',
  orderNoBookUpdate: '아직 갱신된 호가가 없습니다.',
  orderSubmitting: '접수 중',
  orderRecovering: '주문 결과를 다시 확인하는 중',
  orderRecheck: '다시 확인',
  orderResultTitle: '주문 결과',
  orderNew: '새 주문',
  // 답을 잃은 주문을 세 번 조회해도 찾지 못했을 때(오너 답 66-Q2).
  orderUnsent: '보낸 주문을 아직 찾지 못했습니다.',
  orderUnsentSentAt: '보낸 시각',
  orderResend: '같은 요청 다시 보내기',
  orderDiscard: '버리기',
  // 'MY 주문'이라는 화면은 없다: MY의 탭 이름 '대기 주문'(myOrders)과 '거래·정산 이력'(myHistory).
  orderDiscardWarning:
    '이미 접수되었을 수 있습니다. 버린 뒤에도 MY의 대기 주문이나 거래·정산 이력에 나타날 수 있습니다.',
  // 주문 영역이 없는 채로 미결 주문을 다시 읽었는데 찾지 못했을 때.
  orderLookupMissing:
    '보낸 주문을 찾지 못했습니다. MY의 대기 주문이나 거래·정산 이력에서 확인하세요.',
  // 결과 카드.
  orderFilledQty: '체결 수량',
  orderFilledPaid: '체결 지불',
  orderFilledReceived: '체결 수령',
  orderCancelledQty: '취소 수량',
  orderRestingQty: '대기 수량',
  orderUnspentReleased: '쓰지 않고 푼 금액',
  // 거절 사유 11(결정 4, E3). 수용 기준의 여섯은 서로 다른 문장이다.
  orderRejectInsufficientCoin: '잔액 부족 — 주문에 잠글 가용 코인이 모자랐습니다.',
  orderRejectInsufficientContracts: '보유량 부족 — 매도할 수 있는 계약이 모자랐습니다.',
  orderRejectNotOpenYet: '개장 전 — 아직 거래가 열리지 않았습니다.',
  orderRejectClosed: '마감 — 거래가 마감되어 주문을 받지 않았습니다.',
  orderRejectPaused: '일시 중단 — 거래가 일시 중단되어 주문을 받지 않았습니다.',
  orderRejectNoQuote: '호가 부족 — 체결할 반대 호가가 없었습니다.',
  orderRejectPriceLimit: '가격 한도 — 반대 호가가 가격 한도보다 나빠 체결되지 않았습니다.',
  orderRejectBudgetTooSmall: '금액 부족 — 이 금액으로는 1계약도 살 수 없었습니다.',
  orderRejectSelfTrade: '자기 체결 — 내 다른 주문과 만나 체결하지 않았습니다.',
  orderRejectLedgerHold: '계정 확인 중 — 계정을 확인하고 있어 주문을 받지 않았습니다.',
  orderRejectAdminRoleRevoked:
    '관리자 권한 — 관리자 권한이 있던 때의 시장이라 주문을 받지 않았습니다.',
  // 취소 사유 7(결정 4). 접수가 쓰는 것은 즉시 거래 잔량과 자기 체결이다.
  orderCancelByOwner: '본인 취소',
  orderCancelIocRemainder: '즉시 거래 잔량 — 체결되지 않은 남은 수량은 취소되었습니다.',
  orderCancelSelfTrade: '자기 체결 — 내 다른 주문과 만나 남은 수량이 취소되었습니다.',
  orderCancelPaused: '일시 중단',
  orderCancelAdminRole: '관리자 권한',
  orderCancelRestricted: '계정 제한',
  orderCancelAccountClosed: '탈퇴',
  // 대기 주문과 주문 상세(#123, ADR-0141; ADR-0135 E1~E5·B4·결정 4). 취소는 한 번 확인받고(E1), 일괄
  // 취소는 없다(E2). '취소 요청 중'은 화면 상태이고 '취소 완료'가 아니다(결정 4). 상대 계정은 어디에도
  // 없다(B4). 규칙 버전은 보이지 않고 시장 링크만 둔다(E4). 낱말은 승인 스크린샷으로 보인다.
  orderCancel: '주문 취소',
  orderCancelTitle: '이 주문을 취소할까요?',
  orderCancelIrreversible: '취소하면 되돌릴 수 없습니다. 다시 거래하려면 새로 주문해야 합니다.',
  // 확인을 열어 둔 사이 주문이 끝났을 때: 뒤에 그 상태 이름이 붙는다.
  orderCancelEndedMeanwhile: '그 사이 주문이 끝났습니다:',
  orderCancelling: '취소 요청 중',
  // 취소 확인의 첫 칸(E1의 '시장').
  orderMarket: '시장',
  // 원장 장애 복구를 기다리는 시장의 대기 주문(ADR-0113 결정 11): 취소가 꺼지고 조건 줄 자리에 놓인다.
  orderHeldMarket: '거래가 멈춘 시장입니다. 복구되어 주문이 정리될 때까지 취소할 수 없습니다.',
  orderOrderedQty: '주문 수량',
  orderRemainingQty: '남은 수량',
  orderAcceptedAt: '접수 시각',
  orderProtectedLimit: '보호 한도',
  orderFilledAmountLabel: '체결 대금',
  orderReason: '사유',
  orderDetail: '주문 상세',
  orderDetailShort: '상세',
  orderTimeline: '상태 이력',
  orderFills: '체결 목록',
  orderFillsEmpty: '아직 체결이 없습니다.',
  orderFillTime: '시각',
  orderFillPrice: '체결가',
  orderTimelineAccepted: '접수',
  orderTimelineFill: '체결',
  // 체결 목록이 덜 읽혔을 때 맨 앞 줄: '이전 체결 3계약 — 체결 목록에서 더 보기'.
  orderTimelineEarlierHead: '이전 체결',
  orderTimelineEarlierTail: '— 체결 목록에서 더 보기',
  // 만료는 사유 칸이 없다: 거래가 끝난 시장에서만 생긴다(#120, ADR-0115).
  orderExpiredReason: '거래가 끝나 남은 수량이 만료되었습니다.',
  orderNotFound: '주문을 찾을 수 없습니다.',
  orderCancelUnknown: '취소 결과를 확인하지 못했습니다. 주문 상태를 다시 읽었습니다.',
  // 끝난 주문의 알림 한 줄: '<시장> <계약> 주문 · <상태>(<사유>)', 본인 취소면 '체결 1계약 · 취소 2계약'.
  orderNoticeOrder: '주문',
  orderNoticeFilled: '체결',
  orderNoticeCancelled: '취소',
  // 여러 건이 함께 끝났을 때: '주문 3건이 끝났습니다. …'. 확인할 수 있는 수보다 많으면 건수 없이.
  orderEndedManyHead: '주문',
  orderEndedManyTail: '건이 끝났습니다. 거래·정산 이력에서 확인하세요.',
  orderEndedSome: '주문 여러 건이 끝났습니다. 거래·정산 이력에서 확인하세요.',
  orderBackToPending: '대기 주문으로 돌아가기',
  orderBackToHistory: '거래·정산 이력으로 돌아가기',
  marketMyOpenOrdersEmpty: '이 시장에 대기 중인 주문이 없습니다.',
  marketMyTradesEmpty: '이 시장에서 체결된 내 거래가 없습니다.',
  // The detail's ways to MY's history of this market (#34, ADR-0145; ADR-0135 결과 4, I3), named
  // as the wallet's '정산 이력' (ledgerSettlementHistory). The orders' list it opens holds the ended
  // orders alone (state=ended, '끝난 주문이 없습니다.'), hence '끝난 주문'.
  marketHistoryFills: '이 시장 체결 이력',
  marketHistorySettlements: '이 시장 정산 이력',
  marketHistoryOrders: '이 시장 끝난 주문',
  // 복기의 판정 정정 줄(#144 2부, ADR-0166; 144-11·144-19): 원래 정산 내역은 그대로 두고 그 아래에 정정된
  // 결과와 이 계정이 받은 보상을 덧붙여 공개 판정 기록으로 잇는다. 지급하기 전에는 '보상 없음'이라 하지 않고
  // (승인 대기·준비 중), 지급한 뒤 이 계정이 받은 것이 없거나 보상 대상이 없으면 '보상 없음'이다.
  recapCorrection: '판정 정정',
  recapCorrectedResult: '정정된 결과 {result}',
  recapCompensationAmount: '내 보상 {coin}',
  recapCompensationNone: '보상 없음',
  recapCompensationPending: '보상 승인 대기',
  recapCompensationPreparing: '보상 준비 중',
  recapJudgingRecord: '판정 기록 보기',
  // 내 포지션's empty line once trading has ended (거래 마감 to 취소): the positions list is its ground,
  // so it says only that nothing is held; whether the account traded is marketMyTradesEmpty's.
  marketMyPositionEmptyEnded: '이 시장에서 보유한 계약이 없습니다.',
  // 거절 사유 11의 짧은 이름(결정 4, E3): MY 목록·상태 이력·알림. 문장은 위의 orderReject*다.
  orderRejectNameInsufficientCoin: '잔액 부족',
  orderRejectNameInsufficientContracts: '보유량 부족',
  orderRejectNameNotOpenYet: '개장 전',
  orderRejectNameClosed: '마감',
  orderRejectNamePaused: '일시 중단',
  orderRejectNameNoQuote: '호가 부족',
  orderRejectNamePriceLimit: '가격 한도',
  orderRejectNameBudgetTooSmall: '금액 부족',
  orderRejectNameSelfTrade: '자기 체결',
  orderRejectNameLedgerHold: '계정 확인 중',
  orderRejectNameAdminRoleRevoked: '관리자 권한',
  // 취소 사유 7의 짧은 이름(결정 4). '탈퇴'는 탈퇴가 로그인도 끝내 회원 화면에 닿지 않지만 이름은 둔다.
  orderCancelNameByOwner: '본인 취소',
  orderCancelNameIocRemainder: '즉시 거래 잔량',
  orderCancelNameSelfTrade: '자기 체결',
  orderCancelNamePaused: '일시 중단',
  orderCancelNameAdminRole: '관리자 권한',
  orderCancelNameRestricted: '계정 제한',
  orderCancelNameAccountClosed: '탈퇴',
  // 행 없는 오류(orders.controller.ts).
  orderForbidden: '이 주문을 보낼 수 없습니다. 화면을 새로 고친 뒤 다시 시도하세요.',
  // 처음 가입한 계정과 약관 개정에 다시 동의해야 하는 계정 모두에 맞는 말(errPostOnboarding과 같은 꼴).
  orderOnboarding: '약관 동의 등 남은 절차를 마친 뒤에 주문할 수 있습니다.',
  orderMarketGone: '이 시장은 지금 볼 수 없습니다.',
  orderInvalid: '입력한 주문을 다시 확인하세요.',
  // D12: 주문 접수가 닫혀 있을 때(details 없는 409).
  orderIntakeClosed: '지금은 주문을 받지 않습니다.',
  orderRateLimited: '잠시 뒤에 다시 주문하세요',
  orderSeconds: '초',
  // 관심 시장 (#89, #454): 카드와 상세의 토글. 이름은 그대로 두고 눌림과 채운 별로 상태를 알린다.
  watchToggle: '관심 등록',
  cardWatchLogin: '관심 등록을 하려면 로그인해 주세요.',
  watchAddFailed: '관심 등록을 하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  watchRemoveFailed: '관심 해제를 하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  // 가격 변동 알림 스위치(#146, ADR-0183; 146-2·146-8·146-9·146-12·146-16): 관심 등록한 마감 전 시장에서만, 상세의
  // 관심 등록 아래와 MY 관심 시장의 카드 아래. 규칙 줄은 146-9의 문장에 지금 승인된 값을 넣은 것이다({threshold}는
  // %p, {interval}은 시간 — 둘 다 정수). 성공 토스트는 없다 — 관심 등록 버튼처럼 스위치의 상태가 답이다(I-14). 두
  // 값이 다 승인되기 전에는 스위치 대신 146-16의 준비 중 줄이다(재지급의 '준비 중'과 같은 방식, ADR-0155 답 12).
  // MY의 화면 낭독 이름({market}은 시장 제목)과 실패 넷은 PR의 문구다(I-17). 가격을 확률처럼 쓰지 않는다.
  priceAlertToggle: '가격 변동 알림',
  priceAlertToggleFor: '{market} 가격 변동 알림',
  priceAlertRule:
    '24시간 전보다 {threshold}%p 이상 움직이면, 같은 시장은 {interval}시간에 한 번까지',
  priceAlertPreparing: '가격 변동 알림은 준비 중입니다.',
  priceAlertOnFailed: '가격 변동 알림을 켜지 못했습니다. 잠시 후 다시 시도해 주세요.',
  priceAlertOffFailed: '가격 변동 알림을 끄지 못했습니다. 잠시 후 다시 시도해 주세요.',
  priceAlertNotWatched: '관심 등록한 시장에서만 켤 수 있습니다.',
  priceAlertMarketEnded: '거래가 끝난 시장에서는 켤 수 없습니다.',

  // 상태별 안내 (PLAN 11.3). 색과 배지는 MARKET_STATUS_LABEL/PALETTE가 맡고, 이 문구는
  // 그 아래에서 "지금 무엇을 할 수 있는지"를 말한다. 중단 사유와 시각, 이전 버전과 정정 사유는
  // 공개 판정 기록(#24)이 보인다. 개장 예정의 안내는 예정 개장
  // 시각의 자동 개장(#21) 뒤에도 여는 시각을 약속하지 않는다: 그 시각은 바뀔 수 있고, 그 전에 거래 마감
  // 시각이 지나면 열리지 않는다(ADR-0100).
  marketScheduledNotice: '아직 열리지 않은 시장입니다. 지금은 거래할 수 없습니다.',
  marketPausedNotice: '거래가 일시 중단된 시장입니다. 지금은 거래할 수 없습니다.',
  marketPauseConfirmedAt: '확인 시각',
  marketPauseNextNoticeAt: '다음 안내 예정 시각',
  marketPauseNextNoticePassed: '갱신 대기',
  marketClosedNotice: '마감된 시장입니다. 더 이상 거래할 수 없습니다.',
  // 판정 지연(#173 11항, #22): 예정 판정 시각이 지난 거래 마감 시장. 늦어진 것만으로 결과를 정하지 않는다.
  // 운영자의 판정 지연 기록(#142)이 있으면 그 사유와 다음 검토 시각이 이 문장 아래 줄로 붙는다.
  marketJudgementDelayedNotice:
    '예정 판정 시각이 지났지만 아직 결과가 나오지 않았습니다. 더 이상 거래할 수 없습니다.',
  // 판정 지연 기록 (#142, ADR-0106; ADR-0093 결정 3 '#142 지연 사유', #173 11·13항, 오너 답 2026-11-03 (2)):
  // 판정 지연으로 보이는 시장(예정 판정 시각이 지난 거래 마감, 이의 기한이 지나도 확정되지 않은 잠정 결과)에
  // 운영자가 남긴 최신 기록의 공개 문장 하나와 다음 검토 시각이 상태별 안내 안의 줄로 보인다. 누가·언제
  // 기록했는지는 보이지 않는다. 다음 검토 시각이 지나도록 새 기록이 없으면 사유를 그대로 두고 '갱신 대기'로
  // 표시하며, 시각이 지난 것만으로 결과가 정해지지 않는다고 말한다. 이전 기록은 #24 공개 판정 기록에 보인다.
  marketJudgementDelayReason: '지연 사유',
  marketNextReviewAt: '다음 검토 시각',
  marketNextReviewPassed: '갱신 대기',
  marketNextReviewPassedNote:
    '다음 검토 시각이 지났지만 아직 새 안내가 없습니다. 시각이 지난 것만으로 결과가 정해지지는 않습니다.',
  marketProvisionalNotice: '잠정 결과가 나온 시장입니다. 결과는 아직 확정되지 않았습니다.',
  marketResolvedNotice: '결과가 확정된 시장입니다.',
  marketSettlingNotice: '결과가 확정되어 지급을 진행하고 있습니다.',
  marketSettledNotice: '지급이 끝난 시장입니다.',
  // 원금 환불을 약속하지 않는다(N03 §6). 결과를 정하지 않고 끝난 시장이다(ADR-0093 결정 1의 10).
  marketCancelledNotice: '취소된 시장입니다. 결과를 정하지 않고 끝났습니다.',

  // 규칙 섹션 (PLAN 11.1의 Kalshi 원칙: 상세에서 접지 않는다, ADR-0093 결정 3 '#23 문장 길이와 표시').
  // 이름은 기획의 '규칙'(N02 §4, N03 §8, 오너 결정 #14). 줄은 규칙 항목(#23, ADR-0097)의 순서이고 배경은
  // 앞의 따로 된 섹션(marketBackground)이다. 빈 항목은 '—', 대체 출처가 없으면 '없음'(#172 9항)이다.
  // #400(ADR-0221)의 판정 기준 시점은 대체 출처 다음 줄이고, 비어 있으면 줄째 숨는다(0090 전의 시장, 인수
  // 조건 2). YES·NO 쉬운 설명은 이 섹션에 없다(N07 §8.3의 전체 규칙 목록에 없고, 요약 줄은 #457의 것).
  // '취소·연기·자료 미발표 처리'는 M15-D13이 넓힌 칸의 이름이다.
  rulesSectionTitle: '규칙',
  // 선택지의 쉬운 설명 (#400): 규칙 섹션의 줄은 아니고, 규칙 버전의 바뀐 항목·전문이 이 이름으로 짚는다.
  rulesYesExplanation: 'YES 쉬운 설명',
  rulesNoExplanation: 'NO 쉬운 설명',
  rulesYes: 'YES 조건',
  rulesNo: 'NO 조건',
  rulesEventDeadline: '사건 기한',
  rulesPrimarySource: '1차 출처',
  rulesFallbackSources: '대체 출처',
  rulesFallbackNone: '없음',
  rulesFallbackCondition: '대체 출처로 넘어가는 조건',
  rulesJudgementAsOf: '판정 기준 시점',
  rulesLongDelay: '장기 지연 기한',
  rulesDisputeWindow: '이의 기간',
  rulesDisputeWindowCurrent: '현재 설정은 {duration}이며, 잠정 결과를 공개할 때 확정합니다.',
  rulesDisputeWindowFixed: '잠정 결과 공개 시점부터 {duration}',
  rulesDisputeWindowUnknown: '이의 기간을 확인할 수 없습니다.',
  rulesDisputeProcedure: '이의 절차',
  rulesDisputeProcedureText:
    '이 시장에서 주문이 체결된 회원(관리자 제외)은 이의 기한 전에 ‘판정 이의 제출’에서 근거 링크와 사유를 적어 현재 판정에 한 번 이의를 낼 수 있습니다. 잠정 결과가 정정되면 이의 기간이 새로 시작되며, 새 판정에 다시 한 번 낼 수 있습니다.',
  // '예정 판정 시각에서 14일 뒤': 앞과 뒤 사이에 longDelayDays(정수)가 들어간다. 예정 판정 시각이 있으면
  // 그 뒤에 ' · '와 기한의 시각(예정 판정 시각 + 날수×24시간, #22)이 붙는다. '{{…}}' 자리표시는 사업자
  // 정보의 것이라(legal/template.ts) 쓰지 않는다.
  rulesLongDelayBefore: '예정 판정 시각에서',
  rulesLongDelayTail: '일 뒤',
  rulesDelayHandling: '취소·연기·자료 미발표 처리',
  // 조기 결과 공개 (#400, ADR-0221; M15-D13): 모든 시장에 같은 고정 문장이고 시장마다 적지 않는다. 오너
  // 결정의 차례(거래 중단 → 조기 마감 → 규칙대로 판정, ADR-0102의 일시 중단과 조기 마감)를 옮기고, 앞머리는
  // 중단 사유의 안내(pauseReasonEarlyResultHint)의 '거래 마감 전에 결과가 공개', 끝 문장은 무효 지급 줄
  // (rulesVoidPayoutTail)의 것이다. 새 뜻은 더하지 않는다. '취소·연기·자료 미발표 처리' 다음, 무효 지급 앞에
  // 놓인다.
  rulesEarlyResult: '조기 결과 공개',
  rulesEarlyResultText:
    '거래 마감 전에 결과가 공개되면 거래를 일시 중단하고 조기 마감한 뒤 이 규칙대로 판정합니다. 모든 시장에 같은 규칙입니다.',
  // 무효 지급은 모든 시장에 같은 한 줄이다(#173 9항, ADR-0093 결과 1): 'YES 계약은 계약마다 50 Coin, NO
  // 계약은 계약마다 50 Coin을 지급합니다.' 두 금액은 CONTRACT_TERMS의 voidPayoutYesCoin·
  // voidPayoutNoCoin을 formatCoin한 값이고, 조각 사이에 들어간다(금액은 늘 'Coin'으로 끝나 '을'이 맞다).
  // 원금 환불을 약속하지 않는다(N03 §6). 지급 자체는 #126의 것이다.
  rulesVoidPayout: '무효 지급',
  rulesVoidPayoutYes: '무효로 판정되면 YES 계약은 계약마다',
  rulesVoidPayoutNo: 'NO 계약은 계약마다',
  rulesVoidPayoutTail: '을 지급합니다. 모든 시장에 같은 규칙입니다.',
  // 시각 (#22, ADR-0098; ADR-0093 결정 2 #172 7·11~13항): 무효 지급 다음에 예정 개장·거래 마감·발표 예정·
  // 예정 판정 시각과 판정 기준 시간대가 그 순서로 놓인다. 시각 줄의 이름은 '시각'으로 끝나 상태 배지('개장
  // 예정'·'거래 마감')와 다르고, 장기 지연 기한의 '예정 판정 시각에서'가 같은 카드의 줄을 짚는다. 시각은 보는
  // 사람의 시간대로 보이고, 판정 기준 시간대와 다르면 그 시간대의 시각이 rulesJudgementZoneLine을 앞에 두고
  // 한 줄 더 보인다(결정 3 '#22 시간대'). 발표 일정이 없는 사건의 발표 예정은 '없음'이다(#172 13항).
  rulesScheduledOpenAt: '예정 개장 시각',
  rulesCloseAt: '거래 마감 시각',
  rulesAnnouncementAt: '발표 예정 시각',
  rulesAnnouncementNone: '없음',
  rulesJudgementAt: '예정 판정 시각',
  rulesJudgementTimeZone: '판정 기준 시간대',
  rulesJudgementZoneLine: '판정 기준 시간대',
  // 규칙 버전 (#80, ADR-0101; ADR-0093 결정 2 #172 6·7·15항, 결정 3 '#80 보충의 형태'): 규칙 다음의 따로 된
  // 카드. 개장 때 고정된 v1부터, 다른 관리자가 승인한 보충마다 바뀐 항목을 고쳐 쓴 전문이 새 버전이 된다.
  // 최근 버전부터 버전마다 등록 시각, 보충의 사유와 바뀐 항목의 이전·새 문구를 보이고, 지난 버전의 전문은
  // 펼쳐 읽는다(지금 버전의 전문은 위의 규칙 영역이고, 그곳은 접지 않는다). 버전 이름은 'v'와 번호다. 요청·
  // 승인한 관리자와 정산 영향 검토는 보이지 않는다(#173 13항과 같은 결).
  ruleVersionsTitle: '규칙 버전',
  ruleVersionsCurrent: '현재',
  ruleVersionName: 'v',
  ruleVersionsIntro:
    '시장을 연 뒤의 규칙은 의미를 바꾸지 않는 보충으로만 새 버전이 됩니다. 이전 버전은 그대로 남습니다.',
  ruleVersionsCreatedAt: '등록 시각',
  ruleVersionsFixedAtOpen: '개장 때 고정',
  ruleVersionsReason: '사유',
  ruleVersionsChanges: '바뀐 항목',
  ruleVersionsBefore: '이전',
  ruleVersionsAfter: '새 문구',
  ruleVersionsFullText: '이 버전의 전문 보기',
  ruleVersionsItemTitle: '질문',
  // 규칙 버전의 항목 이름 가운데 배경의 근거 링크(#401, ADR-0222). 배경과 따로 바뀔 수 있어 이름을 따로 둔다.
  ruleVersionsItemBackgroundLinks: '배경 근거 링크',

  // 시장가격 추이 차트. 값의 이름은 '확률'이 아니라 시장가격이다(N02 §5). 최근 체결가는 Coin 단위로 표시한다(#464).
  chartLabel: '시장가격 추이',
  chartSideLabel: '시장가격 기준',
  chartNoComplement: '100 − YES 보완값',
  chartAfter: '이후 체결 없음',
  chartCatchingUp: '최근 체결을 차트에 반영하고 있습니다.',
  chartReadHint: '차트를 누르거나 좌우 방향키로 체결 내역을 확인하세요.',
  chartPrevious: '이전 체결',
  chartNext: '다음 체결',
  chartRangeLabel: '기간 선택',
  chartRangeHour: '1시간',
  chartRangeDay: '1일',
  chartRangeWeek: '1주',
  chartRangeAll: '전체',
  chartTruncated: '최근 구간만 표시하고 있습니다.',
  // 스크린 리더용 표의 캡션과 두 열 머리글. 한 쌍으로 읽히므로 차트 라벨 옆에 둔다.
  // 차트의 접근 가능한 이름이 되는 한 문장('시작 61 Coin, 최고 66 Coin, 최저 60 Coin, 현재 63 Coin').
  chartSummaryStart: '시작',
  chartSummaryHigh: '최고',
  chartSummaryLow: '최저',
  chartSummaryCurrent: '현재',
  // 거래가 끝난 시장(마감 이후 모든 상태)의 요약은 '현재'가 아니라 '마지막'으로 끝난다(#64, ADR-0139).
  chartSummaryLast: '마지막',
  chartTableCaption: '시각별 시장가격',
  chartTime: '시각',
  chartValue: '시장가격',
  probabilityChange: '시장가격 변화',
  // 상세 헤더(#64, ADR-0139). marketPriceName은 YES·NO 아래 셋째 줄 '시장가격 · 최근 체결 <시각>'의
  // 이름이고, 표의 열 chartValue와 같은 낱말이지만 자리가 달라 키를 나눈다(ADR-0136 결정 7과 같은 까닭).
  marketPriceName: '시장가격',
  // 거래 중 시장의 배지 '24시간 ▲+2%p'의 기간(ADR-0135 결정 1의 5). 화살표와 숫자는 호출 쪽이 붙인다.
  marketDelta24h: '24시간',
  // 상세 차트 아래 한 줄, 모든 공개 상태(ADR-0135 결정 1의 3, A4). 카드에는 두지 않는다.
  marketPriceNotice: '시장가격은 실제 발생 확률의 보장이 아닙니다.',

  // 보유 행 (상세의 내 포지션과 MY 보유 계약이 같이 쓴다, #67, ADR-0142). 칸 이름은 기획 용어다(N02
  // §8, ADR-0135 결과 4 '#67 칸 이름'). 늘 펼친 두 묶음의 이름은 오너가 정했다(F7). 순위·실력·점수
  // 낱말은 두지 않는다(N04 §1·§3).
  positionQty: '보유 수량',
  positionLockedQty: '매도 잠금',
  positionAvgPrice: '평균 매입가',
  positionCostBasis: '잔여 원가',
  positionCurrentPrice: '최근 체결가',
  positionValue: '참고 평가',
  positionPnl: '미실현 손익',
  positionRealizedPnl: '실현 손익',
  positionSellable: '매도 가능',
  positionGroupHolding: '보유·원가',
  positionGroupMark: '평가·매도',
  // 매도 가능 칸: 호가 깊이가 모자라 보유의 일부만 즉시 팔 수 있을 때(ADR-0135 결정 4).
  positionSellablePartial: '일부 수량만 가능',
  // 상세의 내 포지션에서 전량 매도한 계약(ADR-0135 결과 4 '#67·#34'). 실현 손익 칸과 함께 보인다.
  positionNoHolding: '보유 없음',
  // 보유 행의 매도 버튼: 시장 상세의 주문 패널로 가며 계약과 매도를 미리 고른다(F6). 버튼 이름은
  // '<시장> <YES|NO> 매도'로 읽힌다.
  positionSell: '매도',
  // 주문 상한을 넘는 보유: 나눠 내지 않는다(ADR-0135 결과 4). '한 번에 1,000,000계약까지 팔 수 있습니다'.
  positionSellCapBefore: '한 번에',
  positionSellCapAfter: '까지 팔 수 있습니다',

  // 주문 이력 한 줄. 수량·평균가는 체결 쪽 라벨(fillQty/fillAvgPrice)을 그대로 쓴다.
  orderStatus: '상태',
  orderAmount: '금액',
  orderCreatedAt: '주문 시각',
  orderStatusOpen: '대기',
  orderStatusPartiallyFilled: '부분 체결',
  // 결정 4의 이름(ADR-0135 '주문 상태와 사유의 이름'). 주문 패널(#66)과 MY가 같은 키를 쓴다(ADR-0140).
  orderStatusFilled: '전량 체결',
  orderStatusCancelled: '취소 완료',
  orderStatusRejected: '거절',
  // 만료: 시장이 마감(조기 마감 포함)할 때 남은 지정가 주문이 끝나는 상태(#120, ADR-0115).
  orderStatusExpired: '만료',

  // 옛 포트폴리오(PLAN 11.3)의 잔고 요약·목록. #16이 MY 요약과 보유 계약·대기 주문·거래·정산 이력
  // 탭으로 옮겼다. 합계는 행 라벨과 헷갈리지 않도록 '총'을 붙인다.
  portfolioBalance: '잔고 요약',
  // 두 평가 합계는 보유 행의 칸 이름을 따른다(ADR-0135 결과 4 '#67 칸 이름'). 총 실현 손익은 실현 +
  // 정산이다(결정 4). 총 자산 줄은 없다(F5).
  portfolioValue: '총 참고 평가',
  portfolioUnrealizedPnl: '총 미실현 손익',
  portfolioRealizedPnl: '총 실현 손익',
  // 보유 1계약 이상만 보이므로(F4) 거래했던 계정도 이 문구를 본다(ADR-0142).
  portfolioPositionsEmpty: '보유한 계약이 없습니다.',
  portfolioSettled: '정산 이력',
  portfolioOrders: '주문 이력',
  // 옛 주문 이력이 둘로 나뉘었다(대기·부분 체결은 대기 주문, 나머지는 거래·정산 이력). 빈 목록 문구도
  // 제 쪽만 말하고, 거래·정산 이력 쪽은 상황별 둘이다(오너 결정 2026-10-13): 주문이 아예 없으면 '아직 주문
  // 내역이 없습니다.', 대기 주문만 있으면 '끝난 주문이 없습니다.'와 '대기 중인 주문은 [대기 주문]에서 볼 수
  // 있습니다.'(가운데는 대기 주문 탭으로 가는 링크, myOrders). 대기 주문만 있는 계정에 '주문 내역이 없다'고
  // 하지 않는다.
  portfolioPendingOrdersEmpty: '대기 중인 주문이 없습니다.',
  portfolioOrdersEmpty: '아직 주문 내역이 없습니다.',
  portfolioOrderHistoryEmpty: '끝난 주문이 없습니다.',
  portfolioPendingOrdersHintBefore: '대기 중인 주문은',
  portfolioPendingOrdersHintAfter: '에서 볼 수 있습니다.',

  // --- 거래·정산 이력 (#124, ADR-0143; ADR-0135 G1~G4·결과 4) ---
  // 기록 종류 셋을 탭으로 나눠 한 번에 하나만 보인다(G1·G2: '거래 유형' = 기록 종류). 탭 묶음 이름은
  // 화면 낭독기에만 읽힌다.
  historyKindLabel: '기록 종류',
  historyKindOrders: '주문',
  historyKindFills: '체결',
  historyKindSettlements: '정산',
  // 기간(G3 (a)): 처음은 전체 기간. '최근 N일'은 서버가 읽는 순간부터 N×24시간이고(결과 4) 거르는
  // 시각은 줄을 세우는 시각이다(주문은 접수, 체결은 체결, 정산은 지급 완료).
  historyPeriodLabel: '기간',
  historyPeriodAll: '전체 기간',
  historyPeriod7d: '최근 7일',
  historyPeriod30d: '최근 30일',
  historyPeriod90d: '최근 90일',
  // 시장(G3 (가)+(나)): 필터 줄의 '시장 고르기' 상자와 줄마다의 '이 시장만 보기'. 고른 시장은 칩
  // '시장: <제목>'으로 보이고, 제목을 읽지 못했거나 공개되지 않은 시장이면 '고른 시장'이다.
  historyMarketPick: '시장 고르기',
  historyMarketChip: '시장',
  historyMarketUnknown: '고른 시장',
  historyMarketClear: '시장 필터 해제',
  historyMarketPickerPrompt: '이력을 볼 시장을 고르세요.',
  historyOnlyMarket: '이 시장만 보기',
  // 체결 줄: 체결가·수량·금액은 주문 상세의 이름(orderFillPrice·fillQty·orderAmount)을 그대로 쓰고,
  // 실현 손익은 보유 행의 이름(positionRealizedPnl)이다. 매도 줄에만 칸이 있다.
  historyFillTime: '체결 시각',
  // 정산 줄: 결과(marketResolvedResult)·잔여 원가(positionCostBasis)는 있던 이름이다. 지급액이 0인
  // 줄도 그대로 보이고, 무효는 계약당 50 Coin의 지급이다(N03 §6).
  historySettlementQty: '정산 때 보유 수량',
  historyPayoutPerContract: '계약당 지급',
  historyPayout: '지급액',
  historySettlementPnl: '정산 손익',
  // 두 시각을 각각 보인다(N03 §5, 결과 4). 지급 완료는 그 계정의 정산 기록이 쓰인 시각이다.
  historyResolvedAt: '결과 확정',
  historySettledAt: '지급 완료',
  historyJudgingRecord: '판정 기록',
  // 144-17: 지급 뒤 판정 오류가 확인된 시장의 정산 줄에 붙는 표시. 금액은 없다(보상액은 지갑과 복기에서
  // 본다). 줄의 결과·지급액은 원래 결과의 정산 기록 그대로다.
  historySettlementCorrected: '판정 정정 · 결과 {result}',
  // 빈 상태: 필터가 없으면 종류마다 제 문구(주문의 두 문구는 위의 오너 결정 그대로), 필터가 있으면 하나.
  historyFillsEmpty: '아직 체결 내역이 없습니다.',
  historySettlementsEmpty: '아직 정산 기록이 없습니다.',
  historyFilteredEmpty: '조건에 맞는 기록이 없습니다.',
  /**
   * Shown when the session ends while a private screen is still mounted — never a load failure,
   * because nothing failed to load. The reader is told what actually happened and given the way
   * back to the same screen.
   */
  portfolioSignedOut: '로그인이 풀렸습니다. 다시 로그인하면 이어서 볼 수 있습니다.',

  // 최상위 세 영역(N02 §2, #16): 데스크톱 헤더 1단과 모바일 하단 탭이 같은 이름으로 보인다.
  // MY는 로그인 뒤에만 보인다. 헤더 2단(전체·상위 카테고리)은 시장 탐색에서만 보인다.
  navExplore: '시장 탐색',
  navCommunity: '커뮤니티',
  navMy: 'MY',
  navPrimary: '주 메뉴',
  navMenu: '메뉴',

  // --- MY (#16, 오너 결정 2026-10-13) ---
  // 첫 화면은 요약(/my), 탭은 N02 §8에 관심 시장을 더하고 알림·설정을 둘로 나눈 여덟이다.
  myTitle: 'MY',
  myMenu: 'MY 메뉴',
  myPositions: '보유 계약',
  myOrders: '대기 주문',
  myHistory: '거래·정산 이력',
  myWallet: '지갑',
  myPosts: '내 글',
  myWatchlist: '관심 시장',
  myNotifications: '알림',
  mySettings: '설정',
  myViewAll: '전체 보기',
  // 관심 시장 탭(#89): 최근 등록 순의 시장 카드. 끝난 시장도 해제할 때까지 상태와 함께 남는다.
  watchlistEmpty: `아직 관심 시장이 없습니다. ${WATCHLIST_HOW_TO_ADD}`,
  // 알림함(#53, ADR-0157; 오너 답 53-1·53-2·53-3·53-11): MY › 알림은 발생 시각 최신순이고 다른 MY 목록처럼
  // 더 보기로 이어 본다. 안 읽은 알림은 굵은 제목과 점, 화면 낭독기에는 '안 읽음'으로 구별한다(색만으로 구별하지
  // 않는다). 누르면(그 대상으로 가면) 읽음이 되고, 목록을 여는 것만으로는 바뀌지 않는다. '모두 읽음'은 그때 안 읽은
  // 알림을 모두 읽음으로 한다. #53에는 알림 유형이 없었고(52-20), #134가 거래 알림을, #54가 시장 상태 알림을,
  // #188이 판정·정산 알림을, #135가 커뮤니티 알림을, #144가 정정 보상의 알림을, #146이 가격 변동 알림을 더했다(아래).
  notificationsReadAll: '모두 읽음',
  notificationsEmpty: '알림이 없습니다.',
  notificationUnread: '안 읽음',
  // 알림의 분류(52-21, 수신 설정의 단위): 목록의 줄마다 제목 앞에 보인다. 넷째 '가격 변동'은 #146(146-2)의 이름이다.
  notificationCategoryTrade: '거래',
  notificationCategoryMarket: '시장',
  notificationCategoryCommunity: '커뮤니티',
  notificationCategoryPrice: '가격 변동',
  // 화면이 모르는 유형의 제목(53-11 ④): 그 분류의 이름 뒤에 이 말을 붙인다('시장 알림'). 누르면 읽음이 되고,
  // 대상이 화면이 아는 것이면 그리로 간다.
  notificationFallback: '알림',
  // 거래 알림(#134, ADR-0158; 52-2~52-6, 134-1~134-4): 대기하던 내 주문에 나중에 생긴 체결과 내가 하지 않은
  // 일괄 취소·만료. {…}는 lib/trade-notifications.ts가 채운다 — {contract}는 'NO 매수', {state}는
  // '부분 체결'·'전량 체결', {price}는 평균 가격('40.00 Coin'), {count}는 체결 횟수나 주문 건수다. 체결
  // 알림은 읽기 전까지 같은 주문의 체결을 합쳐 횟수·누적 수량을 싣고, 알림의 수량이 주문의 누적 체결과
  // 다르면(읽은 뒤의 체결) '이번'과 주문 전체를 함께 보인다(134-3). 계정 사건의 {reason}은 '관리자 권한'·
  // '계정 제한'이다.
  notificationOrderFilled: '{market} {contract} 주문 {state} · {qty}계약 · 평균 {price}',
  notificationOrderFilledMerged:
    '{market} {contract} 주문 {state} · 체결 {count}회 · 누적 {qty}계약 · 평균 {price}',
  notificationOrderFilledSince:
    '{market} {contract} 주문 {state} · 이번 {qty}계약 · 평균 {price} (주문 {orderQty}계약 중 {orderFilledQty}계약 체결)',
  notificationOrderFilledMergedSince:
    '{market} {contract} 주문 {state} · 체결 {count}회 · 이번 {qty}계약 · 평균 {price} (주문 {orderQty}계약 중 {orderFilledQty}계약 체결)',
  notificationOrdersCancelledMarket: '{market} 일시 중단으로 대기 주문 {count}건 취소',
  notificationOrdersCancelledAccount: '{reason}으로 대기 주문 {count}건 취소(시장 {markets}곳)',
  notificationOrdersExpiredClosed: '{market} 거래 마감으로 대기 주문 {count}건 만료',
  notificationOrdersExpiredCancelled: '{market} 시장 취소로 대기 주문 {count}건 만료',
  // 시장 상태 알림(#54, ADR-0159; 52-1·52-5·52-8~52-10): 관심 등록자와 계약 1개 이상 보유자에게 마감·일시
  // 중단·재개·시장 취소·중요한 규칙 보충. {…}는 lib/market-notifications.ts가 채운다 — {market}은 저장된 시장
  // 제목, 중단·재개의 {reason}은 공개 판정 기록의 중단 사유 라벨(52-9, 재개는 끝난 중단의 것 — 54-2), 보충의
  // {version}은 버전 이력의 이름('v3'), {reason}은 그 보충의 공개 사유 그대로(54-3). 문구는 오너 답 54-1.
  notificationMarketClosed: '{market} 거래 마감',
  notificationMarketClosedEarly: '{market} 거래 조기 마감',
  notificationMarketPaused: '{market} 거래 일시 중단 · 사유: {reason}',
  notificationMarketResumed: '{market} 거래 재개 · 중단 사유: {reason}',
  notificationMarketCancelled: '{market} 시장 취소',
  notificationMarketRulesSupplemented: '{market} 규칙 보충 {version} · 사유: {reason}',
  // 판정·정산 알림(#188, ADR-0160; 52-1·52-11~52-15): 관심 등록자와 계약 1개 이상 보유자에게 판정 지연·잠정
  // 결과·판정 정정·지급 완료 때의 최종 정산, 이의를 낸 회원에게 처리 결과·정정으로 종결. {…}는
  // lib/judgement-notifications.ts가 채운다 — {result}는 결과 라벨(YES·NO·무효), {deadline}·{nextReview}는
  // 회원 시간대의 시각(판정 기준 시간대가 다르면 그 시각이 아래 줄에), {payout}은 그 회원의 지급액, {decision}은
  // 기각·수용. 무효 지급은 환불이 아니다(N03 §6). 손익·점수·순위는 싣지 않는다(52-15, N04). 문구는 오너 답
  // 188-1 — 관심 등록만 한 회원의 최종 정산은 지급액 없는 문장이다.
  notificationJudgementDelayed: '{market} 판정 지연 · 다음 검토 {nextReview} · 사유: {reason}',
  notificationProvisionalResult: '{market} 잠정 결과: {result} · 이의 기한 {deadline}',
  notificationJudgementCorrected:
    '{market} 판정 정정 · 잠정 결과: {result} · 새 이의 기한 {deadline}',
  notificationDisputeDecided: '{market} 판정 이의 {decision} · 사유: {reason}',
  notificationDisputeClosedByCorrection:
    '{market} 판정 이의 정정으로 종결 · 새 이의 기한 {deadline}',
  notificationMarketSettled: '{market} 결과 확정: {result} · 지급 완료 · 내 지급액 {payout}',
  notificationMarketSettledWatcher: '{market} 결과 확정: {result} · 지급 완료',
  // 판정 오류 보상 알림(#144 2부, ADR-0166; 52-20, 144-18): 보상을 지급할 때 받은 회원에게 한 건, '시장'
  // 분류, 시장 상세로. {result}는 정정된 결과(YES·NO·무효 모두 '로'를 받아 144-18의 '(으)로'는 '로'),
  // {coin}은 이 회원이 받은 보상('100 Coin'). 오류 확인 때·탈퇴 계정·보상 없는 보유자·관심 등록자에게는 없다.
  notificationJudgementCompensated:
    '{market} 판정 정정 · 결과를 {result}로 바로잡고 {coin}을 보상했습니다.',
  // 가격 변동 알림(#146, ADR-0183; 146-5): {market} 시장 제목, {price} YES 기준 시장가격('62%'), {change} 24시간
  // 전보다의 변화('+12%p'·'−12%p', 배지와 같은 표기), {time} 그 체결의 시각(회원 시간대의 절대 시각, ADR-0061
  // #60-7). 다른 알림처럼 ' · '로 잇고, 오너 예의 괄호는 서울 밖 시간대 표시 '(GMT-4)'와 겹치지 않게 쓰지
  // 않았다(I-15). 가격을 확률처럼 쓰지 않는다.
  notificationMarketPriceMoved: '{market} 시장가격 {price} — 24시간 전보다 {change} · 체결 {time}',
  // 커뮤니티 알림(#135, ADR-0161; 52-7·52-15~52-19, 135-1~135-7): 내 글의 댓글·내 댓글의 답글은 바로 위
  // 작성자에게 — 읽기 전까지 같은 글·같은 댓글의 것을 합쳐 수와 마지막 작성자를 보이고(작성자는 목록을 읽을
  // 때, 숨기거나 지운 답글이면 이름 없이), 나에게 내린 운영 조치와 그 취소·감경·조기 해제는 종류와 제한이면
  // 그 조치의 끝나는 때만(사유·운영자·신고자 없음 — 조치·신고 내역에서), 시장 제안은 채택·반려만. {…}는
  // lib/community-notifications.ts가 채운다 — {author}는 닉네임(관리자면 '닉네임(운영자)', 탈퇴한 회원이면
  // '탈퇴한 사용자'), {count}는 합친 수, {action}은 조치 종류, {term}은 회원 시간대의 '…까지'나 '무기한',
  // {decision}은 채택·반려, {question}은 내 제안의 질문 그대로. 수를 점수·실력으로 적지 않는다(N05 §2).
  // 문구는 오너 답 135-5.
  notificationPostReplied: '내 글에 새 댓글 · {author}',
  notificationPostRepliedMerged: '내 글에 새 댓글 {count}개 · 마지막: {author}',
  notificationPostRepliedNoAuthor: '내 글에 새 댓글',
  notificationPostRepliedMergedNoAuthor: '내 글에 새 댓글 {count}개',
  notificationCommentReplied: '내 댓글에 새 답글 · {author}',
  notificationCommentRepliedMerged: '내 댓글에 새 답글 {count}개 · 마지막: {author}',
  notificationCommentRepliedNoAuthor: '내 댓글에 새 답글',
  notificationCommentRepliedMergedNoAuthor: '내 댓글에 새 답글 {count}개',
  notificationReplyAuthorAdmin: '{nickname}(운영자)',
  notificationModerationTaken: '운영 조치: {action}',
  notificationModerationTakenTerm: '운영 조치: {action} · {term}',
  notificationModerationCancelled: '운영 조치 취소: {action}',
  notificationRestrictionShortened: '운영 조치 감경: {action} · {term}',
  notificationRestrictionLifted: '운영 조치 조기 해제: {action}',
  notificationProposalDecided: '시장 제안 {decision} · {question}',
  // 안 읽은 수(53-1, 53-11 ①): MY 메뉴(머리·아래 탭)와 알림 탭 옆에 숫자로 보이고 99를 넘으면 '99+'다. 이
  // 말은 화면 낭독기가 그 링크의 설명으로 읽는다 — '안 읽은 알림 3개', 100개 이상이면 '안 읽은 알림 99개 넘게'.
  unreadNotifications: '안 읽은 알림',
  unreadNotificationsCount: '개',
  unreadNotificationsOver: '개 넘게',

  // --- community (#46, ADR-0073) ---
  // 근거 글(N05 §2)과 그것을 모은 커뮤니티 목록. 글 하나는 시장 하나에 달리고(#45-1), 목록은 최신순
  // 하나에 시장·카테고리 필터와 제목·본문 검색이 있다(#45-7). 누구나 읽고 온보딩을 마친 계정이 쓴다.
  // 카드의 댓글 수는 #48이(아래 commentsHeading), 좋아요 수는 #49가(아래 likeToggle) 더했다.
  communityTitle: '커뮤니티',
  communityWrite: '글쓰기',
  communityListLabel: '근거 글 목록',
  communityFilterMarket: '시장',
  communityFilterMarketPick: '시장 고르기',
  communityFilterMarketClear: '시장 필터 해제',
  communityFilterMarketUnknown: '고른 시장',
  communityCategory: '카테고리',
  communityCategoryAll: '모든 카테고리',
  communitySearchLabel: '글 검색',
  communitySearchPlaceholder: '제목·본문에서 찾기',
  communitySearchSubmit: '검색',
  communityEmpty: '아직 글이 없습니다. 시장을 골라 첫 글을 써 보세요.',
  communityEmptyFiltered: '조건에 맞는 글이 없습니다.',
  // 작성자 표기(#37-3·#37-6·#45-9): 지금 닉네임과 작은 원형 이미지(없으면 닉네임 첫 글자), 관리자
  // 계정에는 '운영자'(운영 권한만 뜻한다). 탈퇴한 작성자(#140)는 링크 없이 이 이름만.
  postAuthorAdmin: '운영자',
  postAuthorFormer: '탈퇴한 사용자',
  postEdited: '수정됨',
  postImageAlt: '글에 넣은 이미지',
  postThumbnailAlt: '글의 첫 이미지',
  // 자리표시(#45-5): 작성자와 글의 어떤 말도 보이지 않고 시장과 그 아래 댓글만 남는다(#48).
  postDeletedPlaceholder: '삭제된 글입니다.',
  postHiddenPlaceholder: '운영 정책에 따라 숨긴 글입니다.',
  postNotFound: '없거나 삭제된 글입니다.',
  postMarketHeading: '이 글의 시장',
  postMarketPosts: '이 시장의 글 더 보기',
  // 개장 예정이던 시장이 초안으로 되돌려진 글·댓글의 시장 칸(#78, ADR-0099, 오너 답 2026-11-01): 다시
  // 공개될 때까지 제목·상태·링크 없이 이 말만 보인다. 고치는 중인 초안의 내용은 운영자의 것이다. 그
  // 시장에서 거절된 주문(개장 전, #119)의 주문 이력 줄도 같다.
  postMarketNotPublic: '공개되지 않은 시장',
  postBackToCommunity: '커뮤니티로',
  postEdit: '수정',
  postDelete: '삭제',
  postDeleteTitle: '글을 삭제합니다',
  postDeleteBody: '삭제한 글은 되살릴 수 없습니다. 계속할까요?',
  postDeleteConfirm: '삭제하기',
  postDeletedToast: '글을 삭제했습니다.',
  // 쓰기·수정 화면. 시장은 쓸 때 한 번 고르고 바꿀 수 없다(#45-4). 확률을 받는 칸은 없다(N05 §2).
  postWriteTitle: '글쓰기',
  postEditTitle: '글 수정',
  postWriteMarketLabel: '시장',
  postWriteMarketHint: '글은 고른 시장에 달리고, 올린 뒤에는 시장을 바꿀 수 없습니다.',
  postWriteMarketChange: '다른 시장 고르기',
  // 주소의 시장을 읽지 못했을 때(시장이 없다는 답이 아니라 API에 닿지 못하거나 서버 오류 — 그 시장의 글
  // 양식이 이미 있으면 그대로 두고 이 문장은 양식이 아직 없을 때만, '다시 시도'와 함께).
  postWriteMarketLoadError: '시장을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',
  postWriteTitleLabel: '제목 (선택)',
  postWriteTitlePlaceholder: '제목 없이 올려도 됩니다',
  postWriteBodyLabel: '본문',
  postWriteBodyPlaceholder: '근거와 출처를 적어 주세요. 링크와 이미지를 넣을 수 있습니다.',
  postWriteLength: '자',
  postWriteImages: '이미지',
  postWriteImagesUnit: '장',
  postWriteSubmit: '올리기',
  postEditSubmit: '저장',
  postWriteSignedOut: '글을 쓰려면 로그인해 주세요.',
  postEditNotYours: '내가 쓴 글만 고칠 수 있습니다.',
  postWriteUploading: '이미지를 올리는 중',
  // 쓰거나 고치던 글을 두고 떠날 때 묻는 말: 묻는 것은 오너 결정 2026-10-19, 문장은 오너가 승인했다(2026-10-20,
  // ADR-0073). 링크(다른 사이트로 가는 것도)·뒤로·앞으로 가기·머리의 검색에서. 탭을 닫거나 새로 고치거나 주소를
  // 입력해 떠날 때는 브라우저가 자기 문구로 묻는다. 온보딩 게이트가 남은 단계로 보낼 때는 묻지 않는다(글은 남는다).
  postLeaveConfirm: '쓰던 내용이 사라집니다. 나갈까요?',
  // 온보딩 게이트가 남은 단계로 보낼 때 이 탭에 잠시(1시간) 둔 쓰던 글을, 단계를 마치고 돌아온 같은 화면에서
  // 되살렸을 때(오너 결정 2026-10-20, ADR-0073). 버리면 화면이 처음 보인 내용(새 글은 빈 양식, 수정은 저장된 글)으로
  // 돌아간다. 버리기는 언제나 먼저 묻고(postDraftDiscard가 그 확인 창의 제목, 단추는 '취소'와 postDraftDiscardConfirm),
  // 버린 뒤에는 postDraftDiscarded를 다른 완료처럼 토스트로 화면에 보이고 화면 읽기 프로그램에는 토스트의 알림
  // 영역이 한 번 읽는다(오너 결정 2026-10-20 3차 답 3·5 — 묻는 문장과 알리는 문장은 오너가 준 것, 창의 제목과
  // 단추는 오너가 그대로 두었다).
  postDraftRestored: '쓰던 내용을 되살렸습니다.',
  postDraftDiscard: '되살린 내용 버리기',
  postDraftDiscardQuestion: '되살린 내용을 버릴까요? 그 뒤에 쓴 내용도 사라집니다.',
  postDraftDiscardConfirm: '버리기',
  postDraftDiscarded: '되살린 내용을 버렸습니다.',
  // 시장 고르기: 공개 상태의 모든 시장(개장 예정부터 지급 완료·취소까지, #45-6과 ADR-0093 결정 3의 #174
  // 행)을 시장 검색과 같이 제목·태그로 찾는다: 제목의 일부나 태그 이름 그대로(#17).
  marketPickerLabel: '시장 찾기',
  marketPickerPlaceholder: '시장 제목의 일부나 태그',
  marketPickerSubmit: '찾기',
  marketPickerPrompt: '글을 쓸 시장을 제목·태그로 찾아 고르세요.',
  marketPickerFilterPrompt: '글을 볼 시장을 제목·태그로 찾아 고르세요.',
  marketPickerEmpty: '제목에 이 글자가 들어가거나 이 태그가 붙은 시장이 없습니다.',
  marketPickerPick: '고르기',
  // 편집기 도구 막대(서식은 #45-3의 허용 목록뿐이다).
  editorToolbar: '서식',
  editorBold: '굵게',
  editorItalic: '기울임',
  editorStrike: '취소선',
  editorCode: '코드',
  editorHeading: '제목',
  editorParagraph: '본문 글자',
  editorBulletList: '글머리 기호 목록',
  editorOrderedList: '번호 목록',
  editorBlockquote: '인용',
  editorCodeBlock: '코드 블록',
  editorHorizontalRule: '구분선',
  editorLink: '링크',
  editorLinkPrompt: '링크 주소(http 또는 https)',
  // 넣지 못한 링크: 서버가 지울 링크는 편집기도 넣지 않는다(http·https, 사용자 정보 없음, 2,048자까지).
  editorLinkInvalid:
    '넣을 수 없는 링크입니다. 사용자 정보가 없는 http·https 주소를 2,048자까지 넣을 수 있습니다.',
  editorLinkApply: '넣기',
  editorUnlink: '링크 해제',
  editorImage: '이미지 넣기',
  editorTable: '표 넣기',
  editorTableAddRow: '행 추가',
  editorTableAddColumn: '열 추가',
  editorTableDeleteRow: '행 삭제',
  editorTableDeleteColumn: '열 삭제',
  editorTableDelete: '표 삭제',
  editorColor: '글자 색',
  editorColorNone: '기본 색',
  editorColorRed: '빨강',
  editorColorOrange: '주황',
  editorColorGreen: '초록',
  editorColorBlue: '파랑',
  editorColorPurple: '보라',
  editorColorGray: '회색',
  editorUndo: '실행 취소',
  editorRedo: '다시 실행',
  // 글을 올리거나 고치거나 지우지 못했을 때. 규칙은 서버가 판단하고 편집기는 같은 방식으로 미리 센다.
  errPostTitle: '제목은 100자 이하의 한 줄로 입력해 주세요.',
  errPostBodyEmpty: '본문을 입력해 주세요.',
  errPostBodyTooLong: '본문은 서식을 뺀 5,000자 이하로 입력해 주세요.',
  errPostTooManyImages: '이미지는 글마다 10장까지 넣을 수 있습니다.',
  // 쓸 수 없는 이미지: 올린 지 오래되어 지워졌거나, 다른 글이 가져갔거나, 내 업로드가 아니다.
  // 편집기는 그 이미지에 테두리를 그린다.
  errPostImageUnusable:
    '다시 넣어야 하는 이미지가 있습니다. 테두리로 표시한 이미지를 지우고 다시 넣어 주세요.',
  errPostInvalid: '입력한 내용을 확인해 주세요.',
  errPostMarketUnavailable: '이 시장에는 글을 쓸 수 없습니다.',
  // 고치는 사이 다른 탭에서 지운 글의 수정 화면이 쓰던 제목·본문을 고칠 수 없게 남길 때 그 위의 까닭도 이 문장이고,
  // 닫는 단추는 copy.close다(오너 결정 2026-10-24, ADR-0073 9-52 — #48의 남긴 댓글 글자와 같은 꼴).
  errPostGone: '없거나 삭제된 글입니다.',
  errPostNotYours: '다른 사람의 글은 고치거나 삭제할 수 없습니다.',
  // 숨긴 글(#45-5): 작성자는 MY '내 글'의 그 항목('숨김' 줄 옆의 '삭제')에서 지운다(오너 결정 2026-10-22,
  // ADR-0080). 이 문장은 숨긴 글의 수정 주소를 연 누구에게나 같아(공개 답에 작성자가 없다) 그 길을 말하지
  // 않는다 — 오너가 이 문장 그대로 두라고 답했다(오너 결정 2026-10-22 2차 답 1, ADR-0080 7-17).
  errPostNotEditable: '운영 정책에 따라 숨긴 글은 고칠 수 없습니다.',
  // 쓰기·수정·이미지 올리기 모두에, 처음 가입한 계정과 약관 개정에 다시 동의해야 하는 계정 모두에 맞는 말.
  // 자기 글 삭제는 로그인만 본다(오너 결정 2026-10-19).
  errPostOnboarding: '약관 동의 등 남은 절차를 마친 뒤에 할 수 있습니다.',
  errImageType: 'JPEG·PNG·WebP·GIF 이미지만 넣을 수 있습니다.',
  errImageSize: '이미지는 한 장에 5MB까지 넣을 수 있습니다.',
  // 한 프레임이 너무 크거나(`pixels`) 모든 프레임을 더해 너무 크면(`frames`) — 둘에 같은 문장(오너 결정 2026-10-19).
  // 긴 변이 짧은 변의 32배를 넘는 아주 가는 이미지도 `pixels`라 이 문장이다(오너 결정 2026-10-21 (2차) 답 1).
  // PNG가 그 종류(채널·비트·인터레이스)마다 잰 한 프레임의 한도를 넘어도 `pixels`라 이 문장이다(오너 결정 2026-10-21 (2차) 답 4).
  // 변환 전체로 잰 한도 — 움직이는 WebP(한 장면은 `pixels`, 모든 장면은 `frames`), 움직이는 GIF의 한 장면,
  // 성분이 넷(CMYK)인 점진적 JPEG — 를 넘어도 이 문장이다(Codex의 세 번째 리뷰, #219). 알파가 있는 정지 WebP는
  // 거절하지 않고 줄여 받는다(오너 결정 2026-10-22 답 1).
  errImageTooLarge: '이미지가 너무 크거나 프레임이 너무 많습니다.',
  errImageUnreadable: '이미지를 읽을 수 없습니다. 다른 파일을 골라 주세요.',
  errImageEmpty: '빈 파일입니다. 다른 파일을 골라 주세요.',
  errImageUpload: '이미지를 올리지 못했습니다. 다시 시도해 주세요.',

  // --- 운영 공지 (#138, ADR-0077) ---
  // 커뮤니티 목록 위의 고정 영역(최대 3개, #45-8)과 공지 화면. 작성자는 '운영팀'이고 운영자의 닉네임은
  // 보이지 않는다. 공지는 읽기만 한다(댓글·좋아요·신고 없음). 고치면 '수정됨'(copy.postEdited)이 붙는다.
  noticeBadge: '공지',
  noticeAuthor: '운영팀',
  noticesLabel: '고정 공지',
  noticesLoadFailed: '공지를 불러오지 못했습니다.',
  noticeNotFound: '없는 공지입니다.',

  // --- comments (#48, ADR-0074) ---
  // 근거 글 아래의 댓글과 그 아래의 답글(대댓글). 두 층뿐이라 답글에 답하면 같은 댓글 아래 답글이 된다
  // (#45-2). 모두 오래된 것부터(작성 순). 평문이고 http·https 주소는 링크로 보이며 1,000자, 줄바꿈은
  // 그대로다(#45-3). 누구나 읽고 온보딩을 마친 계정이 쓴다. 댓글 수는 지우거나 숨기지 않은 댓글과
  // 답글의 수일 뿐이다(ADR-0074).
  commentsHeading: '댓글',
  commentsEmpty: '아직 댓글이 없습니다.',
  commentsRepliesLabel: '답글 목록',
  // 댓글마다 답글은 처음 50개만 보이고 이 단추가 50개씩 더 읽는다(오너 결정 2026-10-21, ADR-0074). 누른
  // 읽기가 실패하면 단추 위에 댓글 목록의 읽기 실패 문구가 보이고 이 단추로 다시 읽는다. 이 브랜치에서는 이
  // 단추만 그렇다 — 댓글 목록의 '더 보기'는 #47이 같은 안내를 붙인다. 단계를 지나 되살린 쓰던 수정을 찾는
  // 읽기는 실패하거나 다시 읽기가 쥐는 300개(처음 50개와 다섯 페이지) 안에서 찾지 못하면 그 글자를 까닭과
  // 함께 따로 보인다(오너 결정 2026-10-21 (2차) 답 2, 2026-10-22 답 5·(2차) 답 1). 그렇게 따로 보이는 수정의
  // 글자는 이 단추가 — 새 답글의 이어 읽기, 댓글 페이지의 다시 읽기, 그 찾기의 읽기도 — 그 답글을 300개
  // 안으로 읽어 오면 그 답글의 수정 상자에 든다(2026-10-22 (2차) 답 2·(3차) 답 1).
  commentRepliesMore: '답글 더 보기',
  commentWriteLabel: '댓글 쓰기',
  commentWritePlaceholder: '댓글을 입력해 주세요. http·https 주소는 링크로 보입니다.',
  commentReplyLabel: '답글 쓰기',
  commentReplyPlaceholder: '답글을 입력해 주세요.',
  commentSubmit: '올리기',
  commentLengthUnit: '자',
  commentReply: '답글',
  commentEdit: '수정',
  commentEditLabel: '댓글 수정',
  commentEditSave: '저장',
  commentDelete: '삭제',
  commentDeleteTitle: '댓글을 삭제합니다',
  commentDeleteBody: '삭제한 댓글은 되살릴 수 없습니다. 계속할까요?',
  commentDeleteConfirm: '삭제하기',
  commentDeletedToast: '댓글을 삭제했습니다.',
  commentSignedOut: '댓글을 쓰려면 로그인해 주세요.',
  // 자리표시(#45-5): 작성자와 댓글의 어떤 말도 보이지 않는다. 글의 자리표시와 같은 말이다.
  commentDeletedPlaceholder: '삭제된 글입니다.',
  commentHiddenPlaceholder: '운영 정책에 따라 숨긴 글입니다.',
  // 숨기거나 지운 글은 새 댓글을, 숨긴 댓글은 새 답글을 받지 않는다(#45-5). 지워 자리표시로 남은 댓글도
  // 새 답글을 받지 않는다(오너 결정 2026-10-20, ADR-0074 7-4).
  commentClosedPostHidden: '운영 정책에 따라 숨긴 글에는 댓글을 달 수 없습니다.',
  commentClosedPostDeleted: '삭제된 글에는 댓글을 달 수 없습니다.',
  errCommentParentHidden: '운영 정책에 따라 숨긴 댓글에는 답글을 달 수 없습니다.',
  errCommentParentDeleted: '삭제된 댓글에는 답글을 달 수 없습니다.',
  errCommentParentGone: '답글을 달 댓글이 없거나 삭제되었습니다.',
  errCommentNotAllowed: '이 글이나 댓글에는 더 달 수 없습니다.',
  // 숨긴 댓글(#45-5): 작성자는 MY '내 글'의 댓글 탭에서 지운다(오너 결정 2026-10-22, ADR-0080). 이 거절은
  // 그 길을 말하지 않는다 — 글과 같은 답이다(오너 결정 2026-10-22 2차 답 1, ADR-0080 7-17).
  errCommentNotEditable: '운영 정책에 따라 숨긴 댓글은 고칠 수 없습니다.',
  errCommentGone: '없거나 삭제된 댓글입니다.',
  // 고치던 답글이 읽은 답글 사이에 없고 그 뒤에 아직 읽지 않은 답글이 있을 때 — 다시 읽기가 스레드를 다섯
  // 페이지까지만 이어 읽어(오너 결정 2026-10-21 (2차) 답 1) 그 밖에 있을 수도, 지워졌을 수도 있어 둘 다 맞는
  // 말이다. 그 수정 상자의 글자를 따로 남길 때(ADR-0074 7-30)와, 단계를 지나 되살린 쓰던 수정을 찾는 읽기가
  // 다시 읽기가 쥐는 300개 안에서 그 답글을 찾지 못해 그 글자를 따로 보일 때(오너 결정 2026-10-22 답 5·
  // (2차) 답 1)의 까닭. 문장은 오너가 주었다(오너 결정 2026-10-22 답 3). 어느 읽기든 그 답글을 300개 안으로
  // 읽어 오면 그 글자는 이 문장과 함께 남지 않고 그 답글의 수정 상자에 든다(2026-10-22 (2차) 답 2·(3차)
  // 답 1). 300개 밖으로 읽어 오면 errCommentEditNotReopened로, 그 스레드를 끝까지 읽어도 그 답글이 없으면
  // errCommentGone으로 바뀐다(ADR-0074 7-30).
  errCommentEditNotRead:
    '고치던 답글을 목록에서 찾지 못했습니다. 지워졌거나 아직 불러오지 않은 답글입니다.',
  // 고치던 답글이 화면에 있는데 다시 읽기가 쥐는 300개(처음 50개와 다섯 페이지) 밖이라 그 수정 상자를 열지
  // 않을 때 — 돌아올 때의 다시 읽기가 들어오지 않아 300개 밖까지 쥔 화면에 되살린 쓰던 수정(오너 결정
  // 2026-10-22 (3차) 답 3), 그리고 따로 보이던 수정의 글자의 답글을 어느 읽기가 300개 밖으로 읽어 왔을 때
  // (3차 답 1, ADR-0074 7-30) — 그 답글 아래 따로 보이는 글자의 까닭. 문장은 오너가 주었다(3차 답 3).
  // 앞선 답글이 지워져 그 답글이 300개 안으로 오면(다시 읽기든, 독자가 앞선 제 답글을 지운 것이든) 그 글자는
  // 그 수정 상자에 든다. 그 수정 상자가 이미 열려 있으면 그 상자는 제 글자를 지키고 이 글자는 이 문장과 함께
  // 남는다(ADR-0074 7-30의 (f)).
  errCommentEditNotReopened: '고치던 답글을 다시 열지 못했습니다. 쓰던 내용을 여기 남겨 둡니다.',
  errCommentNotYours: '다른 사람의 댓글은 고치거나 삭제할 수 없습니다.',
  errCommentBodyEmpty: '댓글을 입력해 주세요.',
  errCommentBodyTooLong: '댓글은 1,000자 이하로 입력해 주세요.',
  // 쓰던 댓글·답글·수정을 두고 떠날 때는 글과 같은 postLeaveConfirm으로 묻는다(오너 결정 2026-10-20 답 1).
  // 재동의로 남은 단계로 갈 때 이 탭에 1시간 둔 쓰던 댓글·답글·수정을, 단계를 마치고 돌아온 글 화면이 그
  // 상자에 되살렸을 때 — 토스트로 한 번, 되살린 상자마다 그 아래에도(오너 결정 2026-10-20 답 2, 글의
  // postDraftRestored와 같은 말). 따로 보이던 수정의 글자가 어느 읽기로든 300개 안으로 읽어 온 그 답글의
  // 수정 상자에 들 때도 같다(오너 결정 2026-10-22 (2차) 답 2·(3차) 답 1) — 그 상자가 그 글자를 받았을 때만:
  // 이미 열린 수정 상자가 제 글자를 지키면 알리지 않는다(ADR-0074 7-30의 (f)).
  commentDraftRestored: '쓰던 내용을 되살렸습니다.',
  // 쓰기가 거절되고 그 상자가 다시 읽은 화면에 없을 때(또는 되살린 쓰던 내용을 받을 상자가 없을 때), 거절의
  // 까닭과 함께 닫을 때까지 보이는 쓰던 글자의 읽기 전용 칸 이름(오너 결정 2026-10-20 답 4). 닫는 단추는 copy.close.
  // 보내지 않은 상자가 다시 읽기로 사라질 때와(2026-10-21 답 2) 글이 모든 화면에서 빠질 때(답 1)도 같은 칸이다.
  commentHeldText: '쓰던 내용',
  // 답글·수정 상자의 '취소'를 누를 때 글자가 처음과 다르면(되살린 상자 포함) 먼저 묻는 확인 창(오너 결정
  // 2026-10-21 답 3): 창의 제목과 단추는 글의 '되살린 내용 버리기'와 같은 꼴, 묻는 문장은 떠날 때의 문장
  // (postLeaveConfirm)의 앞 절 그대로다. 단추는 '취소'(copy.cancel, 상자를 그대로 둔다)와 commentDiscardConfirm.
  commentDiscardTitle: '쓰던 내용 버리기',
  commentDiscardQuestion: '쓰던 내용이 사라집니다. 버릴까요?',
  commentDiscardConfirm: '버리기',

  // --- 작성 빈도 제한 (#187, ADR-0083) ---
  // 오너가 정한 고정 한도(ADR-0069 결정 2 #45-15, 결정 7, @buddha/shared의 WRITE_LIMITS)다. 계정이 아니라
  // 본인확인한 번호마다 세고, 지운 글도 센다. '하루'는 지난 24시간이다. 거절되면 그 한도의 문장 뒤에 다시 쓸
  // 수 있는 시각을 붙인다(결정 4 #187: «다시 쓸 수 있는 시각을 보인다» — lib/write-limits.ts). 수는 시험이
  // WRITE_LIMITS와 견준다.
  errWriteLimitPosts10m: '근거 글은 10분 동안 3개까지 쓸 수 있습니다.',
  errWriteLimitPosts24h: '근거 글은 24시간 동안 20개까지 쓸 수 있습니다.',
  errWriteLimitComments1m: '댓글과 답글은 합해서 1분 동안 5개까지 쓸 수 있습니다.',
  errWriteLimitComments24h: '댓글과 답글은 합해서 24시간 동안 200개까지 쓸 수 있습니다.',
  errWriteLimitEdits10m: '글과 댓글은 합해서 10분 동안 10번까지 고칠 수 있습니다.',
  errWriteLimitEdits24h: '글과 댓글은 합해서 24시간 동안 50번까지 고칠 수 있습니다.',
  errWriteLimitUploads24h:
    '이미지는 글의 이미지와 프로필 이미지를 합해서 24시간 동안 50장까지 올릴 수 있습니다.',
  // 시각 뒤에 붙는다: '2026. 10. 21. 오후 3:52부터 다시 쓸 수 있습니다.'
  writeLimitRetryWrite: '부터 다시 쓸 수 있습니다.',
  writeLimitRetryEdit: '부터 다시 고칠 수 있습니다.',
  writeLimitRetryUpload: '부터 다시 올릴 수 있습니다.',
  // 거절의 자세한 내용을 읽지 못했을 때(배포가 엇갈린 사이 같은 때).
  errWriteLimited: '쓰기 한도에 닿았습니다. 잠시 뒤에 다시 시도해 주세요.',

  // --- likes (#49, ADR-0076) ---
  // 근거 글과 댓글·답글의 좋아요. 수만 보이고 누가 눌렀는지는 보이지 않으며, 본인은 자기가 눌렀는지를
  // 단추의 눌림으로 본다. 자기 글에도 누를 수 있다. 수는 표시일 뿐 점수나 Coin이 되지 않고 목록의
  // 차례도 바꾸지 않는다(D5). 지우거나 숨긴 글·댓글의 자리표시에는 수도 단추도 없다. 로그인하지 않은
  // 방문자가 누르면 곧바로 로그인 화면으로 가고 이 글로 돌아온다(관심 등록과 같다, 오너 결정
  // 2026-10-20) — 그 자리의 안내 문구는 없다.
  likeToggle: '좋아요',
  likeAddFailed: '좋아요를 누르지 못했습니다. 잠시 후 다시 시도해 주세요.',
  likeRemoveFailed: '좋아요를 취소하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  errLikePostDeleted: '삭제된 글에는 좋아요를 누를 수 없습니다.',
  errLikePostHidden: '운영 정책에 따라 숨긴 글에는 좋아요를 누를 수 없습니다.',
  errLikeCommentDeleted: '삭제된 댓글에는 좋아요를 누를 수 없습니다.',
  errLikeCommentHidden: '운영 정책에 따라 숨긴 댓글에는 좋아요를 누를 수 없습니다.',
  // 취소도 같은 거절이다(ADR-0076 7-6). 누른 좋아요는 그대로 남는다.
  errLikePostDeletedRemove: '삭제된 글의 좋아요는 취소할 수 없습니다.',
  errLikePostHiddenRemove: '운영 정책에 따라 숨긴 글의 좋아요는 취소할 수 없습니다.',
  errLikeCommentDeletedRemove: '삭제된 댓글의 좋아요는 취소할 수 없습니다.',
  errLikeCommentHiddenRemove: '운영 정책에 따라 숨긴 댓글의 좋아요는 취소할 수 없습니다.',
  // 내가 누른 것을 처음 읽지 못해 단추를 누를 수 없을 때, 화면에 글로 한 번 보이는 까닭이고 단추마다의
  // 설명·툴팁이다(ADR-0076 7-15, 오너 결정 2026-10-20).
  likeMineUnavailable: '내가 누른 좋아요를 불러오지 못했습니다.',

  // --- 공개 프로필 (#41, ADR-0078) ---
  // /u/<공개 id>: 누구나 보고 검색 엔진에는 노출하지 않는다(#37-1). 지금 닉네임·이미지(회원이 올린 것,
  // #141 — 없으면 닉네임 첫 글자)·관리자 계정의 '운영자'(postAuthorAdmin, 운영 권한만 뜻한다)·소개(평문, 링크 없음)·고른 관심
  // 카테고리(고르지 않았으면 표시 없음)·가입 연·월('2026년 10월 가입', 누구에게나 한국 시간의 달)과 글·댓글 수, 받은 좋아요 합계
  // (#37-4 — 그 회원이 자기 글·댓글에 스스로 누른 것은 빼고, 수일 뿐이고 점수·순위로 부르지 않는다).
  // 글·댓글 목록은 #51이 채웠다(아래 authored*).
  // 작성자 표기(postAuthor*)의 이름과 이미지가 이 화면의 링크다.
  profileYearUnit: '년',
  profileMonthUnit: '월',
  profileJoined: '가입',
  profileBio: '소개',
  profileInterests: '관심 카테고리',
  profileCountsLabel: '글·댓글 수와 받은 좋아요',
  profilePostCount: '글',
  profileCommentCount: '댓글',
  profileReceivedLikes: '받은 좋아요',
  profilePostsHeading: '글·댓글',
  profileNotFound: '없는 프로필입니다.',
  // 본인이 자기 프로필을 볼 때만(오너 결정, ADR-0069 결정 4 #41: «MY 설정에서 고치기» 링크).
  profileEdit: 'MY 설정에서 고치기',
  // 자기 공개 프로필로 가는 길: MY 요약의 맨 위와 MY 설정의 '프로필' 카드(오너 결정 2026-10-21 답 7).
  viewOwnProfile: '내 공개 프로필 보기',
  // 소개(#37-3): 평문 160자(코드 포인트로 센다, 줄바꿈도 한 자), 줄바꿈은 그대로, 주소는 링크가 되지
  // 않는다. 비우고 저장하면 소개가 없어진다.
  settingsBio: '소개',
  settingsBioHint:
    '공개 프로필에 보입니다. 160자까지 쓸 수 있고, 줄바꿈은 그대로 보이며 주소는 링크가 되지 않습니다. 비우고 저장하면 소개가 없어집니다.',
  // 프로필은 로그인하지 않은 방문자도 본다(#37-1): '다른 회원에게'가 아니라 공개 프로필이다.
  bioPlaceholder: '공개 프로필에 보일 소개를 적어 주세요.',
  bioLengthUnit: '자',
  bioSaved: '소개를 저장했습니다.',
  bioCleared: '소개를 비웠습니다.',
  errBioTooLong: '소개는 160자 이하로 입력해 주세요.',
  // 관심 카테고리(#37-5, #57-7): 온보딩에서 고른 것을 여기서 바꾼다. 상위·하위 모두, 몇 개든, 모두 빼도 된다.
  settingsInterests: '관심 카테고리',
  settingsInterestsHint:
    '고른 카테고리는 공개 프로필에 보입니다. 상위·하위 카테고리를 몇 개든 고를 수 있고, 모두 빼도 됩니다.',
  interestsSaved: '관심 카테고리를 저장했습니다.',
  // 재동의만 남은 계정이 MY 설정에서 새 소개·더한 카테고리(또는 닉네임 변경·마케팅 정보 수신)로 남은
  // 단계에 갔다 오면 쓰던 소개·고른 카테고리·쓰던 닉네임을 그 카드에 되살렸을 때 — 토스트로 한 번(오너 결정
  // 2026-10-22 답 3·2026-10-22 (2차) 답 2, 글·댓글의 postDraftRestored·commentDraftRestored와 같은 말).
  profileDraftRestored: '쓰던 내용을 되살렸습니다.',
  // 프로필 이미지(#141, ADR-0079; #37-6): MY 설정에서 직접 올린다(소셜 로그인 사진은 쓰지 않는다).
  // JPEG·PNG·WebP, 5MB. 서버가 가운데를 정사각형(512px까지 줄이고, 작은 것은 제 크기 — 오너 결정
  // 2026-10-22)으로 잘라 촬영 위치·기기 정보 같은 부가 정보를 지우고 둔다. 공개 프로필과 글·댓글의
  // 작성자 표기에 보이고, 없으면 닉네임의 첫 글자다. 바꾸거나 삭제한 이전 이미지는 곧바로 지운다
  // (결정 4 #141) — 삭제는 되살릴 수 없다고 한 번 묻는다.
  settingsProfileImage: '프로필 이미지',
  settingsProfileImageHint:
    '공개 프로필과 글·댓글의 작성자 표기에 보입니다. JPEG·PNG·WebP 이미지를 5MB까지 올릴 수 있고, 가운데를 정사각형으로 잘라 촬영 위치 같은 부가 정보를 지운 뒤 저장합니다. 이미지가 없으면 닉네임의 첫 글자가 보입니다.',
  profileImageUpload: '이미지 올리기',
  profileImageReplace: '이미지 바꾸기',
  profileImageUploading: '올리는 중',
  profileImageSaved: '프로필 이미지를 저장했습니다.',
  profileImageDelete: '이미지 삭제',
  profileImageDeleteTitle: '프로필 이미지를 삭제합니다',
  profileImageDeleteBody: '삭제한 이미지는 되살릴 수 없습니다. 계속할까요?',
  profileImageDeleteConfirm: '삭제하기',
  profileImageDeleted: '프로필 이미지를 삭제했습니다.',
  // 글의 이미지(errImageType·errImageSize)와 형식이 다르다: GIF는 받지 않는다(#37-6).
  errProfileImageType: 'JPEG·PNG·WebP 이미지만 올릴 수 있습니다.',
  errProfileImageSize: '프로필 이미지는 5MB까지 올릴 수 있습니다.',
  errProfileImageDelete: '프로필 이미지를 삭제하지 못했습니다. 다시 시도해 주세요.',

  // --- 작성자별 글·댓글 (#51, ADR-0080) ---
  // 공개 프로필의 '글·댓글'과 MY '내 글': 글과 댓글(대댓글 포함) 두 탭, 최신순, 필터 없음(#37-14, ADR-0069
  // 결정 4 #51). 프로필은 지운 것과 숨긴 것을 빼고, MY는 지운 것만 빼며 숨긴 것에 '숨김'과 사유를 본인에게
  // 보인다(#45-5). 항목마다 그 글 화면과 시장으로 가고, 좋아요 수는 수일 뿐이다(N05 §2).
  authoredTabPosts: '글',
  authoredTabComments: '댓글',
  authoredPostsEmpty: '아직 쓴 글이 없습니다.',
  authoredCommentsEmpty: '아직 쓴 댓글이 없습니다.',
  // 댓글 항목의 종류: 글 화면이 대댓글을 '답글'이라 부른다(commentReply).
  authoredCommentKind: '댓글',
  authoredReplyKind: '답글',
  // 숨긴 것의 표시(본인에게만). 사유는 신고 사유 가운데 하나와 운영자 설명(있으면)이고(오너 결정
  // 2026-10-22), #50의 조치 기록이 남길 때부터 보인다. '숨김' 줄 옆의 '삭제'는 글·댓글 화면의 삭제와
  // 같은 단추·확인 문구(postDelete*·commentDelete*)를 쓰고, 확인 창은 그 문장 위 한 줄에 그 항목(글의
  // 제목이나 본문 첫 줄, 댓글의 첫 줄 — 회원이 쓴 글자라 문구가 아니다)을 말한다(오너 결정 2026-10-22 3차).
  // 사유 아래에 조치·신고 내역으로 가는 링크(myModerationOpen)가 있다 — 이의의 안내와 그 숨김의 이의 기한은
  // 거기에 있다(오너 결정 2026-10-22 답 9, #186).
  authoredHidden: '숨김',
  authoredHiddenReason: '숨김 사유',
  authoredHiddenNote: '운영자 설명',

  // --- 신고 사유 (ADR-0069 결정 2 #45-10) ---
  // 오너가 정한 여덟 가지, 그 차례. 운영자가 숨긴 글·댓글의 사유도 이 가운데 하나다(오너 결정
  // 2026-10-22, ADR-0080). 신고 화면(#50)도 이 이름을 쓴다. 틀린 전망은 신고 사유가 아니다(#45-10).
  reportReasonSpam: '스팸',
  reportReasonHarassment: '괴롭힘',
  reportReasonPersonalInfo: '개인정보 노출',
  reportReasonImpersonation: '사칭',
  reportReasonCollusionManipulation: '공모·조작 유도',
  reportReasonOffTopic: '시장과 무관',
  reportReasonRightsInfringement: '권리 침해',
  reportReasonOther: '기타',
  // 계정 제한(#139, ADR-0069 결정 1 #57-12)만의 사유 둘. 신고 사유는 아니다.
  reportReasonAbnormalTrading: '이상 거래',
  reportReasonMultiAccount: '다계정',

  // --- 신고와 운영 처리 (#50, ADR-0081) ---
  // 신고(ADR-0069 결정 2 #45-10, 결정 3 #37-10, 결정 7): 근거 글·댓글·대댓글과 공개 프로필. 사유는 위의
  // 여덟 가운데 하나이고 '기타'는 설명이 필요하다. 500은 REPORT_DESCRIPTION_MAX_LENGTH, 20·24시간은
  // REPORTS_PER_DAY·REPORT_WINDOW_HOURS와 같아야 한다(lib/moderation.test.ts가 확인한다). 틀린 전망은 신고
  // 사유가 아니라고 신고 화면에서 안내한다(#45-10). 신고만으로는 아무것도 숨기지 않는다(#45-10).
  reportAction: '신고',
  reportPostTitle: '글을 신고합니다',
  reportCommentTitle: '댓글을 신고합니다',
  reportProfileTitle: '프로필을 신고합니다',
  reportNotAReason: '의견이 다르거나 전망이 틀렸다는 것은 신고 사유가 아닙니다.',
  reportProcessNote:
    '운영자가 확인해 처리합니다. 신고한 사람은 신고당한 회원에게 알려지지 않습니다.',
  reportReasonLabel: '신고 사유',
  reportDescriptionLabel: '설명',
  reportDescriptionHint: "'기타'를 고르면 설명이 필요합니다. 500자까지 쓸 수 있습니다.",
  reportDescriptionPlaceholder: '무엇이 문제인지 적어 주세요.',
  reportLengthUnit: '자',
  reportSubmit: '신고하기',
  // 접수 확인(#45-13): 결과는 MY 설정에서 여는 조치·신고 내역에서 본다
  // (신고자에게는 알림이 없다 — 52-17, ADR-0161).
  reportSubmitted: '신고를 접수했습니다. 처리 결과는 MY 설정의 조치·신고 내역에서 볼 수 있습니다.',
  errReportReasonRequired: '신고 사유를 골라 주세요.',
  errReportDescriptionRequired: "'기타'를 고르면 설명을 적어 주세요.",
  errReportDescriptionTooLong: '설명은 500자 이하로 입력해 주세요.',
  errReportOwn: '내가 쓴 글·댓글과 내 프로필은 신고할 수 없습니다.',
  // 같은 사람이 같은 대상에 낸 신고가 처리 중이다(결정 7: 처리된 뒤에는 다시 신고할 수 있다).
  errReportDuplicate: '이미 신고한 대상입니다. 그 신고가 처리된 뒤에 다시 신고할 수 있습니다.',
  errReportDeleted: '삭제된 글이나 댓글은 신고할 수 없습니다.',
  errReportHidden: '운영 정책에 따라 숨긴 글이나 댓글은 신고할 수 없습니다.',
  // 뒤에 기다릴 시간과 verificationRetryAfter가 붙는다(예: '… 3시간 5분 뒤에 다시 시도해 주세요.').
  errReportLimited: '신고는 24시간 동안 20건까지 할 수 있습니다.',
  errTooManyRequests: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',

  // 조치·신고 내역(ADR-0069 결정 4 #50): MY 아래 별도 화면(탭은 더하지 않고 MY 설정에서 연결). 받은 조치는
  // 종류·사유·기간·이의 방법(#45-13), 낸 신고는 접수와 처리 결과(조치함·기각)다. 신고자와 처리한 운영자는
  // 보이지 않는다. 이의 방법은 '받은 조치' 맨 위의 제재 이의의 안내와 조치마다의 이의 기한이다(아래
  // appealGuidance, #186).
  myModeration: '조치·신고 내역',
  myModerationHint: '운영자가 내 글·댓글이나 프로필에 한 조치와, 내가 한 신고의 처리 결과입니다.',
  myModerationOpen: '조치·신고 내역 보기',
  myModerationActions: '받은 조치',
  myModerationActionsEmpty: '받은 조치가 없습니다.',
  myModerationReports: '내가 한 신고',
  myModerationReportsEmpty: '아직 신고한 것이 없습니다.',
  moderationActionHide: '숨김',
  moderationActionWarning: '경고',
  moderationActionNicknameReset: '닉네임 강제 변경',
  moderationActionBioClear: '소개 비우기',
  moderationActionImageRemove: '프로필 이미지 삭제',
  moderationActionWritingRestriction: '작성 제한',
  moderationActionAccountRestriction: '계정 제한',
  moderationReason: '사유',
  moderationTakenAt: '조치한 때',
  moderationEndsAt: '끝나는 때',
  // 조치 카드의 이의 기한 줄(#186, ADR-0084): 취소되지 않은 조치마다 조치한 때부터 14일(APPEAL_WINDOW_DAYS,
  // 14×24시간) 뒤의 정확한 시각이다(오너 결정 2026-10-22 답 1, 분까지 보인다). 보인 그 분이 끝나면(…:59까지는
  // 기한 안이다, 오너 결정 2026-10-23 답 5) 그 줄은 '이의 기한이 지났습니다.'와 그 기한만이다(답 2). 카드에는 이
  // 줄 말고 이의의 말이 없다(답 4).
  moderationAppealDeadline: '이의 기한',
  moderationAppealDeadlinePassed: '이의 기한이 지났습니다.',
  moderationCancelled: '취소됨',
  moderationCancelledAt: '취소한 때',
  // 제재 이의의 안내(#186, ADR-0084; ADR-0069 결정 2 #45-14): 조치·신고 내역의 '받은 조치' 맨 위에 한 번 —
  // 목록을 읽는 동안·읽지 못했을 때·받은 조치가 없을 때도 — 보인다(오너 결정 2026-10-22 답 4). 경고·제재 띠에는
  // 없다(답 3). 이의는 고객센터 이메일로만 받고 앱에는 접수도 기록도 없다: 어느 조치인지(조치의 종류, 조치한
  // 때, 글이나 댓글이면 카드에 보이는 그 제목이나 첫 줄 — 답 6의 줄에 운영자가 되묻는 글과 같게 대상을 더했다,
  // 오너 결정 2026-10-23 답 1)를 적어 가입한 이메일로(답 6 — 운영자는 그 계정의 지금 이메일에서 발신 인증을
  // 통과한 메일만 받는다, 답 5), 조치마다 한 번·조치한 때부터 14일 안(APPEAL_WINDOW_DAYS — 기한은 카드의 이의 기한
  // 줄), 검토하는 동안 조치는 그대로, 결과는 이메일 회신. 받아들이면 운영자가 조치를 취소하거나 제한을 풀거나
  // 줄이지만(#50·#185·#139) 안내는 결과를 약속하지 않는다. 이메일은 사업자 정보의 고객센터 이메일이다(ADR-0069
  // 결과 3, 오너가 정한다 — 그 전에는 '미정').
  appealGuidance:
    '조치에 대한 이의는 고객센터 이메일({{email}})로 받습니다. 어느 조치인지(조치의 종류, 조치한 때, 글이나 댓글이면 그 제목이나 첫 줄)를 적어 가입한 이메일로 보내 주세요. 조치마다 한 번, 조치한 때부터 14일 안에 보낼 수 있습니다. 검토하는 동안 조치는 그대로 유지되고, 결과는 이메일로 알려 드립니다.',
  // 카카오·네이버가 이메일을 주지 않아 대체 주소(…@noemail.buddha.local)인 계정에게만, 조치·신고 내역의 위 안내
  // 바로 아래에 MY 설정으로 가는 링크와 함께(오너 결정 2026-10-22 (2차) 3, ADR-0084). 운영자는 그 계정의 지금
  // 이메일에서 온 이의만 받는데(답 5) 대체 주소로는 메일을 보낼 수 없다 — 등록은 MY 설정의 '계정' 카드다. 계정의
  // 이메일은 GET /me의 것이고, 그것을 읽기 전이나 읽지 못했을 때는 보이지 않는다.
  appealEmailRequired: '이의를 보내려면 MY 설정에서 이메일을 먼저 등록해 주세요.',
  appealEmailRequiredOpen: 'MY 설정으로 가기',
  // 닉네임 강제 변경에 덧붙이는 줄(오너 결정 2026-10-22 답 3): 취소되지 않았고 강제 변경한 때부터 30일
  // (NICKNAME_HOLD_DAYS)이 지나지 않은 동안만 보인다. 취소되면 그 보류는 본인의 것이라 다시 고를 수 있다(답 2).
  // 옛 닉네임 자체는 보이지 않는다(#37-3).
  moderationNicknameHeld: '이전 닉네임은 30일 동안 다시 쓸 수 없습니다.',
  // 조치가 가리킨 내 글·댓글을 그 뒤 내가 지웠다(MY는 지운 것을 보이지 않는다, #45-5).
  moderationSubjectDeletedPost: '삭제한 글',
  moderationSubjectDeletedComment: '삭제한 댓글',
  moderationSubjectProfile: '내 프로필',
  reportTargetPost: '글',
  reportTargetComment: '댓글',
  reportTargetProfile: '프로필',
  reportStatusPending: '접수',
  reportStatusActioned: '조치함',
  reportStatusDismissed: '기각',
  reportFiledAt: '신고한 때',
  reportResolvedAt: '처리한 때',
  // 작성 제한(#185, ADR-0082; ADR-0069 결정 2 #45-12, 결정 3 #37-9). 진행 중인 제재의 안내 띠(결정 4 #50 —
  // MY 요약과 글쓰기 화면, 그리고 MY 설정)와 막힌 쓰기의 거절이 쓴다. 막는 것은 글·댓글·대댓글 쓰기와 자기
  // 글·댓글 고치기, 공개 프로필 항목(닉네임·소개·이미지·관심 카테고리)의 새 값이다. 내 글·댓글 지우기·좋아요·
  // 신고·관심 등록·읽기와 비공개 설정(시간대)은 그대로다. #50의 조치(숨김·경고·프로필 항목)는 제재가 아니다
  // (#45-11). 띠는 이 제목과 끝나는 때, 조치·신고 내역 링크뿐이다(오너 결정 2026-10-22 저녁, #186 경유: «경고·
  // 제재 띠 → 이의 안내를 빼고 … 끝나는 시각(제한)과 조치·신고 내역 링크만»). 계정 제한(#139)의 문장은 아래
  // restrictionAccountTitle부터다(ADR-0085).
  restrictionWritingTitle: '작성 제한 중입니다.',
  // 끝나는 때: 회원의 시간대로 쓴 시각 뒤에 붙어 '2026. 10. 23. 오후 3:00까지', 운영자가 풀 때까지면
  // '무기한'(#45-12의 기간).
  restrictionUntil: '까지',
  restrictionIndefinite: '무기한',
  // 조치·신고 내역과 관리자 화면의 배지: 취소되지 않았고 끝나는 때가 오지 않은(무기한 포함) 제한.
  restrictionStanding: '진행 중',
  // 조치·신고 내역에서 운영자가 일찍 풀거나 앞당긴(감경) 작성 제한(오너 결정 2026-10-23 답 4: «'조기
  // 해제됨'·'감경됨'과 바뀐 끝, 원래 끝을 보임(사유는 운영자만)»): 배지(마지막 변경의 종류 — 조기 해제는
  // 제한을 끝내므로 그 뒤의 변경은 없다), '끝나는 때'에 바뀐 끝, 그 아래 처음 건 끝(무기한이면 '무기한').
  // 취소된 제한에는 없다('취소됨'과 취소한 때만, 답 10).
  moderationEndLifted: '조기 해제됨',
  moderationEndShortened: '감경됨',
  moderationOriginalEndsAt: '원래 끝나는 때',
  // 거절의 앞 문장(ADR-0078 오너 결정 2026-10-21 답 8 «끝나는 시각과 이의 안내», 그 이의 안내는 오너 결정
  // 2026-10-22 저녁 «끝나는 시각과 조치·신고 내역 링크(기한은 내역에)»): 뒤에 '(…까지).'나 '(무기한).'이 붙고
  // 화면이 그 아래에 조치·신고 내역 링크(myModerationOpen)를 둔다(lib/restriction.ts). 글 이미지 올리기의
  // 거절 토스트(imageUploadToast)만은 이 문장뿐이고 링크가 없다(오너 결정 2026-10-23 답 12 «단추 없이 끝나는
  // 때만»). 이의의 문장과 기한은 거절에 없다 — 조치·신고 내역에 있다.
  errRestrictedWriting: '작성 제한 중에는 글·댓글을 쓰거나 고칠 수 없습니다',
  errRestrictedProfile: '작성 제한 중에는 공개 프로필을 새 값으로 바꿀 수 없습니다',
  errRestrictedNickname: '작성 제한 중에는 닉네임을 바꿀 수 없습니다',
  // 소개·이미지·관심 카테고리는 제한 중에도 비우거나 지울 수 있다(ADR-0069 결정 7). MY 설정의 거절만 —
  // 온보딩의 관심 카테고리 단계에는 비우거나 지울 것이 없다.
  errRestrictedClearAllowed: '비우거나 지우는 것은 할 수 있습니다.',
  // 온보딩의 관심 카테고리 단계에서 24시간이 지난 고르기가 제한으로 거절될 때만 — 작성 제한이든 계정
  // 제한이든(오너 결정 2026-10-23 답 9 — 그 화면에서 열려 있는 것은 건너뛰기다, ADR-0085 7-11).
  errRestrictedSkipAllowed: '건너뛰기는 할 수 있습니다.',
  // 계정 제한(#139, ADR-0085; ADR-0069 결정 1 #57-12·#57-13, 결정 3 #37-9, 결정 4 #139·#140 행). 다른 운영자가
  // 승인한 때부터 효력이 있다(ADR-0056 결정 1-7). 막는 것은 거래(새 주문 — #119가 서버의 확인을 부른다)·시장 제안
  // (#77)·공개 프로필 항목의 새 값·탈퇴(#140)이고, 글·댓글 쓰기·좋아요·신고·관심 등록과 잔액·기록은 그대로다
  // (#57-12 — 커뮤니티 작성은 작성 제한으로 따로 건다). 띠는 작성 제한의 띠와 같은 자리에서 이 제목과 끝나는 때,
  // 조치·신고 내역 링크뿐이다(오너 결정 2026-10-22 저녁). 거절은 작성 제한의 문장과 같은 꼴에 이 제한의 이름이다 —
  // 뒤에 '(…까지).'나 '(무기한).'과 열려 있는 것(errRestrictedClearAllowed·errRestrictedSkipAllowed)이 붙는다.
  // 요청하거나 승인한 운영자는 회원에게 보이지 않는다(#139 «건 운영자는 보이지 않는다»).
  restrictionAccountTitle: '계정 제한 중입니다.',
  errRestrictedAccountProfile: '계정 제한 중에는 공개 프로필을 새 값으로 바꿀 수 없습니다',
  errRestrictedAccountNickname: '계정 제한 중에는 닉네임을 바꿀 수 없습니다',
  // 탈퇴(#140, ADR-0086): 작성 제한·계정 제한이 끝날 때까지 막는다(ADR-0069 결정 4 #140 «제재 중 탈퇴» —
  // 무기한이면 풀릴 때까지). 같은 꼴로 뒤에 '(…까지).'나 '(무기한).'이 붙고 열려 있는 것은 없다.
  errRestrictedClosure: '작성 제한 중에는 탈퇴할 수 없습니다',
  errRestrictedAccountClosure: '계정 제한 중에는 탈퇴할 수 없습니다',
  // 시장 제안(#77, ADR-0089; ADR-0069 결정 4 #77 자격 «계정 제한과 작성 제한 중에는 낼 수 없다»): 새 제안만
  // 막는다 — 접수 제안의 철회는 열려 있다(내 제안 화면이라 이 거절에는 말하지 않는다). 같은 꼴로 뒤에
  // '(…까지).'나 '(무기한).'이 붙고, 양식이 그 아래에 조치·신고 내역 링크를 둔다(ADR-0085 결과 5).
  errRestrictedProposal: '작성 제한 중에는 시장을 제안할 수 없습니다',
  errRestrictedAccountProposal: '계정 제한 중에는 시장을 제안할 수 없습니다',
  // 경고의 안내 띠(오너 결정 2026-10-21): 경고한 때부터 이의 기한 14일 동안 MY 요약에만 보이고(글쓰기
  // 화면은 제한만), 조치·신고 내역으로 잇는다. 취소된 경고에는 없다. 이 문장과 링크뿐이고 이의의 안내는
  // 없다(오너 결정 2026-10-22 답 3, #186).
  moderationWarningReceived: '경고를 받았습니다.',
  // 운영자에게만 보이는 공개 화면의 링크(오너 결정 2026-10-21): 글·댓글·대댓글·프로필에서 그 대상의
  // 관리자 운영 화면으로 간다(신고 없는 조치의 입구). 링크 글자는 '운영', 화면 낭독기는 무엇의 화면인지 듣는다.
  operatorModerationLink: '운영',
  operatorModerationPostLabel: '이 글의 운영 화면',
  operatorModerationCommentLabel: '이 댓글의 운영 화면',
  operatorModerationProfileLabel: '이 회원의 운영 화면',

  // --- admin: 신고·조치 (#50, ADR-0081) ---
  // 신고 목록(대상마다 묶음)과 처리, 신고 없이 하는 조치와 취소(결정 4 #50). 운영자는 위반 정도에 맞춰
  // 고른다(#45-11). 모든 조치·취소·기각은 사유·운영자·시각이 남는다. 신고 수는 운영자가 읽을 뿐 아무것도
  // 숨기거나 제재하지 않는다(#45-10). 운영자 자신의 글·댓글·프로필은 다른 운영자가 처리한다(결정 4 #50).
  adminModeration: '신고·조치',
  adminReportQueue: '신고 목록',
  adminModerationActions: '조치 기록',
  adminReportQueueIntro:
    '신고는 대상마다 묶여 있습니다. 처리 대기는 가장 오래 기다린 대상부터, 처리 완료는 최근에 처리한 대상부터 보입니다. 신고 수만으로는 아무것도 숨기거나 제재하지 않습니다.',
  adminReportQueuePending: '처리 대기',
  adminReportQueueResolved: '처리 완료',
  adminReportQueueEmptyPending: '처리를 기다리는 신고가 없습니다.',
  adminReportQueueEmptyResolved: '처리를 마친 신고가 없습니다.',
  adminReportPendingCount: '대기',
  adminReportCount: '신고',
  adminReporterCount: '신고자',
  adminCountUnitReports: '건',
  adminCountUnitPeople: '명',
  adminReportFirstPendingAt: '가장 오래 기다린 신고',
  adminReportLatestAt: '마지막 신고',
  adminReportLastResolvedAt: '마지막 처리',
  adminModerationOpen: '자세히',
  adminModerationNotFound: '대상을 찾을 수 없습니다.',
  adminModerationStatePublished: '공개',
  adminModerationStateHidden: '숨김',
  adminModerationStateDeleted: '삭제됨(자리표시)',
  adminModerationStateGone: '삭제됨',
  adminModerationAuthor: '작성자',
  adminModerationMember: '회원',
  adminModerationMarket: '시장',
  adminModerationPost: '글',
  adminModerationContent: '내용',
  adminModerationUntitled: '제목 없음',
  adminModerationCreatedAt: '작성',
  adminModerationEditedAt: '수정',
  adminModerationDeletedAt: '삭제',
  adminModerationHiddenAt: '숨김',
  adminModerationRevisions: '이전 내용',
  // 글 화면의 댓글 목록: 신고 없는 댓글에도 그 댓글의 운영 화면으로 가는 길(결정 4 #50).
  adminModerationComments: '댓글',
  adminModerationNoComments: '댓글이 없습니다.',
  adminModerationRevisionWrittenAt: '쓴 때',
  adminModerationRevisionReplacedAt: '바뀐 때',
  adminModerationReports: '신고',
  adminModerationNoReports: '신고가 없습니다.',
  adminModerationReporter: '신고자',
  adminModerationReportDescription: '설명',
  adminModerationResolvedBy: '처리한 운영자',
  adminModerationDismissalReason: '기각 사유',
  adminModerationItemActions: '이 대상의 조치',
  adminModerationMemberActions: '이 회원이 받은 조치',
  adminModerationNoActions: '조치가 없습니다.',
  adminModerationCreatedBy: '조치한 운영자',
  adminModerationCancelledBy: '취소한 운영자',
  adminModerationCancelReason: '취소 사유',
  adminModerationResolvedReports: '처리한 신고',
  adminModerationRemovedNickname: '바꾸기 전 닉네임',
  adminModerationRemovedBio: '비우기 전 소개',
  adminModerationRemovedImage: '삭제한 이미지',
  // 보존기간이 지나 지운 것(#184, ADR-0087): 지운 글·댓글의 원문은 행을 남기고 제목·본문·이미지를 비운다.
  // 운영자가 가져간 프로필 항목은 행째 지워 조치 기록에 그 줄만 남는다.
  adminModerationPurgedAt: '원문 삭제(보존기간)',
  adminModerationPurged: '보존기간이 지나 원문을 지웠습니다.',
  adminModerationPurgedLine: '보존기간이 지나 지운 원문',
  adminModerationRemovedPurged: '보존기간이 지나 지웠습니다.',
  adminModerationBio: '소개',
  adminModerationImage: '프로필 이미지',
  adminModerationNone: '없음',
  adminModerationOwnNotice:
    '내 글·댓글이나 내 프로필입니다. 이 대상의 신고 처리와 조치는 다른 운영자가 합니다.',
  // 운영자 자신에 관한 기록(오너 결정 2026-10-21): 신고자·신고 설명·처리하거나 조치·취소한 운영자는 그
  // 운영자에게도 보이지 않는다. 사유·시각·조치 내용은 보인다.
  adminModerationWithheldReport:
    '내게 들어온 신고라 신고자와 설명, 처리한 운영자는 보이지 않습니다.',
  adminModerationWithheldAction: '내가 받은 조치라 조치하거나 취소한 운영자는 보이지 않습니다.',
  adminModerationOpenPublic: '공개 화면에서 보기',
  adminModerationOpenMember: '회원의 신고·조치 보기',
  adminModerationHidePost: '글 숨기기',
  adminModerationHideComment: '댓글 숨기기',
  adminModerationWarn: '경고',
  adminModerationNicknameReset: '닉네임을 자동 닉네임으로',
  adminModerationBioClear: '소개 비우기',
  adminModerationImageRemove: '프로필 이미지 삭제',
  adminModerationDismiss: '신고 기각',
  adminModerationCancel: '조치 취소',
  adminModerationHidePostTitle: '글을 숨깁니다',
  adminModerationHideCommentTitle: '댓글을 숨깁니다',
  adminModerationHideBody:
    '숨기면 공개 화면에는 자리표시만 남고 목록에서 빠지며, 작성자는 고칠 수 없습니다. 이 대상에 처리를 기다리는 신고는 모두 조치함으로 닫힙니다. 조치는 나중에 취소할 수 있습니다.',
  adminModerationWarnTitle: '회원에게 경고합니다',
  adminModerationWarnBody:
    '경고는 기록과 회원 안내만 남깁니다. 대상을 고르면 그 대상에 처리를 기다리는 신고가 모두 조치함으로 닫힙니다.',
  adminModerationWarnSubject: '경고의 대상',
  adminModerationWarnSubjectThis: '이 글·댓글',
  adminModerationWarnSubjectProfile: '프로필',
  adminModerationWarnSubjectNone: '정한 대상 없음',
  adminModerationNicknameResetTitle: '닉네임을 자동 닉네임으로 바꿉니다',
  adminModerationBioClearTitle: '소개를 비웁니다',
  adminModerationImageRemoveTitle: '프로필 이미지를 삭제합니다',
  adminModerationProfileItemBody:
    '지운 값은 보존기간 동안 운영자만 보게 남고 되살리지 않습니다. 이 프로필에 처리를 기다리는 신고는 모두 조치함으로 닫힙니다.',
  // 닉네임 강제 변경(오너 결정 2026-10-21): 옛 닉네임은 그 회원에게도 30일 보류(NICKNAME_HOLD_DAYS), 회원의
  // 30일 변경 간격은 없어져 곧바로 새 닉네임을 고르고 그때부터 다시 30일이다.
  adminModerationNicknameResetNote:
    '바꾸기 전 닉네임은 30일 동안 이 회원을 포함해 아무도 쓸 수 없습니다. 회원은 기다리지 않고 새 닉네임을 고를 수 있습니다.',
  adminModerationDismissTitle: '신고를 기각합니다',
  adminModerationDismissBody:
    '아래 신고를 조치 없이 닫습니다. 신고한 회원에게는 기각으로 보입니다. 그 사이에 들어온 신고는 그대로 남습니다.',
  // 한 번의 기각은 신고 100건까지(DISMISS_REPORTS_MAX). 그보다 많으면 먼저 들어온 것부터 나눠 기각한다.
  adminModerationDismissPartial:
    '처리를 기다리는 신고가 한 번에 기각할 수 있는 100건보다 많습니다. 먼저 들어온 100건을 기각하고, 남은 신고는 이 화면에서 다시 기각할 수 있습니다.',
  adminModerationCancelTitle: '조치를 취소합니다',
  adminModerationCancelBody:
    '숨김을 취소하면 그 글·댓글이 다시 보입니다. 프로필 항목은 되살리지 않습니다.',
  // 닉네임 강제 변경의 취소(오너 결정 2026-10-22 답 2): 닉네임은 저절로 되살리지 않고, 옛 닉네임의 보류는 그
  // 회원의 것이 되어 다른 회원은 강제 변경한 때부터 30일(NICKNAME_HOLD_DAYS) 동안 못 고른다. 그 보류가 서 있는
  // 동안 그 회원은 강제 변경 뒤 닉네임을 바꿨어도 그 닉네임만은 30일 간격 없이 한 번 고른다(오너 결정 2026-10-22
  // (2차) 1·(4차) 1 — 되찾았다가 다시 바꾸면 간격 그대로, ADR-0081 7-13). 세 문장은 오너가 승인했다(같은 결정 2 — 둘째 문장은 오너가 든 예 그대로다).
  // 보류가 끝난 뒤의 취소에는 이 문장 대신 adminModerationCancelNicknameResetEndedBody를 보인다
  // (cancelDialogBody).
  adminModerationCancelNicknameResetBody:
    '닉네임은 되살리지 않습니다. 이전 닉네임은 이 회원만 다시 고를 수 있습니다. 다른 회원은 강제 변경한 때부터 30일 동안 쓸 수 없습니다.',
  // 강제 변경한 때부터 30일이 지난 닉네임 강제 변경의 취소(오너 결정 2026-10-22 (2차) 3): 보류가 이미 끝나
  // 넘길 것이 없다. 오너가 정한 문장 그대로다.
  adminModerationCancelNicknameResetEndedBody:
    '닉네임은 되살리지 않습니다. 이전 닉네임의 30일 보류는 끝났습니다.',
  // 작성 제한의 취소: 조치가 없던 것이 되고 곧바로 끝난다(회원에게는 '취소됨'). 조기 해제는 기록을 그대로 두고
  // 지금 끝낸다 — 둘은 따로다(#185, ADR-0082 결정 7). 이미 끝난(기간이 지났거나 조기 해제된) 제한도 취소할 수
  // 있다 — 이의를 받아들인 때(#45-14) — 그 창은 끝내는 말도 조기 해제도 말하지 않는다(그 줄에 조기 해제가 없다).
  adminModerationCancelRestrictionBody:
    '작성 제한을 취소하면 곧바로 끝나고 회원의 조치 내역에 취소됨으로 보입니다. 조치는 그대로 두고 지금 끝내려면 조기 해제를 씁니다.',
  adminModerationCancelRestrictionEndedBody:
    '이미 끝난 작성 제한입니다. 취소하면 회원의 조치 내역에 취소됨으로 보입니다.',
  // 작성 제한(#185, ADR-0082; ADR-0069 결정 2 #45-12·#45-14, 결정 4 #185 행): 신고 목록의 대상 화면(그 대상에
  // 처리를 기다리는 신고를 닫는다)이나 회원 화면에서 사유와 기간(1·3·7·30일·무기한)을 골라 건다. 이미 제한
  // 중이어도 걸 수 있고 더 늦게 끝나는 쪽이 회원의 것이다. 서 있는 제한은 조기 해제(지금 끝남)와 감경(끝나는
  // 때를 앞당김 — 무기한을 기간제로 바꾸는 것 포함, 승인 없음)을 운영 기록의 사유와 함께 한다. 회원에게는 바뀐
  // 끝나는 때만 보인다.
  adminModerationRestrict: '작성 제한',
  adminModerationRestrictTitle: '회원의 작성을 제한합니다',
  adminModerationRestrictBody:
    '고른 기간 동안 글·댓글을 쓰거나 고칠 수 없고 공개 프로필을 새 값으로 바꿀 수 없습니다. 지우기·좋아요·신고는 막지 않습니다. 이미 제한 중이면 더 늦게 끝나는 쪽이 적용됩니다. 대상을 고르면 그 대상에 처리를 기다리는 신고가 모두 조치함으로 닫힙니다.',
  adminModerationRestrictSubject: '제한의 대상',
  adminModerationTerm: '기간',
  adminModerationTermDayUnit: '일',
  adminModerationRestricted: '작성을 제한했습니다.',
  adminModerationLift: '조기 해제',
  adminModerationLiftTitle: '작성 제한을 지금 풉니다',
  adminModerationLiftBody:
    '끝나는 때가 지금이 되고 조치는 기록에 그대로 남습니다. 회원에게는 바뀐 끝나는 때만 보입니다. 같은 회원의 다른 작성 제한은 그대로입니다.',
  adminModerationLifted: '작성 제한을 풀었습니다.',
  adminModerationShorten: '감경',
  adminModerationShortenTitle: '작성 제한의 끝나는 때를 앞당깁니다',
  adminModerationShortenBody:
    '지금 끝나는 때보다 앞이고 아직 오지 않은 때를 한국 시간으로 넣습니다. 무기한이면 오지 않은 어느 때든 됩니다. 회원에게는 바뀐 끝나는 때만 보입니다.',
  adminModerationShortenEndLabel: '새로 끝나는 때(한국 시간)',
  adminModerationShortened: '끝나는 때를 앞당겼습니다.',
  adminModerationEndChangeShorten: '감경',
  adminModerationEndChangeLift: '조기 해제',
  adminModerationEndChangeReason: '변경 사유',
  adminModerationChangedBy: '바꾼 운영자',
  adminModerationChangedAt: '바꾼 때',
  errModerationTermRequired: '기간을 골라 주세요.',
  errModerationEndRequired: '새로 끝나는 때를 입력해 주세요.',
  // 계정 제한(#139, ADR-0085; ADR-0069 결정 1 #57-12, 결정 2 #45-11·#45-14, 결정 4 #50·#139 행; ADR-0056 결정
  // 1-7): 한 운영자가 회원 화면이나 신고 목록의 대상 화면에서 요청하고, 요청하지 않은 다른 운영자가 승인해야 효력이
  // 있다 — 걸기·감경·조기 해제·취소 모두. 기간은 승인한 때부터 센다. 사유는 정한 목록(스팸·괴롭힘·개인정보 노출·
  // 사칭·공모·조작 유도·이상 거래·다계정·기타)에서 하나와 필수 설명이다. 요청에는 기한이 없고, 결정 전에는 요청한
  // 운영자가 철회할 수 있다(오너 결정 2026-10-23 — 기록에 남고 철회된 요청은 아무도 결정하지 못한다). 요청한
  // 운영자와 대상 회원 말고는 결정할 운영자가 없으면 요청을 받지 않는다(같은 결정). 걸기 요청에는 운영자만
  // 읽는 선택 메모를 둔다(요청한 운영자도 읽고, 회원과 그 요청의 대상인 운영자에게는 보이지 않는다, 같은 결정).
  adminModerationAccountRestrict: '계정 제한 요청',
  adminModerationAccountRestrictTitle: '회원의 계정 제한을 요청합니다',
  adminModerationAccountRestrictBody:
    '다른 운영자가 승인하면 그때부터 고른 기간 동안 거래(새 주문)와 시장 제안, 공개 프로필의 새 값, 탈퇴를 막습니다. 승인하면 걸려 있던 대기 주문을 모두 취소하고(담보·원장 장애로 멈춘 시장의 주문은 복구 때) 제한이 끝나도 되살리지 않습니다. 글·댓글 쓰기·좋아요·신고·관심 등록과 잔액·보유·기록은 그대로입니다. 이미 계정 제한 중이면 더 늦게 끝나는 쪽이 적용됩니다. 대상을 고르면 승인될 때 그 대상에 처리를 기다리는 신고가 모두 조치함으로 닫힙니다.',
  adminModerationAccountNoteHint:
    '꼭 적어야 합니다. 500자까지 쓸 수 있고, 승인하는 운영자도 이 설명을 요청 사유로 읽습니다.',
  adminModerationAccountMemoLabel: '운영자 메모',
  adminModerationAccountMemoHint:
    '적지 않아도 됩니다. 회원에게는 보이지 않고 운영자만 읽습니다. 500자까지 쓸 수 있습니다.',
  errModerationMemoTooLong: '운영자 메모는 500자 이하로 입력해 주세요.',
  adminModerationAccountRequested: '계정 제한을 요청했습니다. 다른 운영자가 승인하면 적용됩니다.',
  adminModerationAccountLift: '조기 해제 요청',
  adminModerationAccountLiftTitle: '계정 제한의 조기 해제를 요청합니다',
  adminModerationAccountLiftBody:
    '다른 운영자가 승인하면 그때 끝나고 조치는 기록에 그대로 남습니다. 사유는 회원에게 보이지 않습니다. 같은 회원의 다른 계정 제한은 그대로입니다.',
  adminModerationAccountLiftRequested:
    '조기 해제를 요청했습니다. 다른 운영자가 승인하면 적용됩니다.',
  adminModerationAccountShorten: '감경 요청',
  adminModerationAccountShortenTitle: '계정 제한의 감경을 요청합니다',
  adminModerationAccountShortenBody:
    '지금 끝나는 때보다 앞이고 아직 오지 않은 때를 한국 시간으로 넣습니다. 무기한이면 오지 않은 어느 때든 됩니다. 승인할 때 그 때가 이미 지났거나 지금 끝나는 때보다 앞이 아니면 승인되지 않습니다. 사유는 회원에게 보이지 않습니다.',
  adminModerationAccountShortenRequested: '감경을 요청했습니다. 다른 운영자가 승인하면 적용됩니다.',
  adminModerationAccountCancel: '취소 요청',
  adminModerationAccountCancelTitle: '계정 제한의 취소를 요청합니다',
  // 서 있는 계정 제한과 이미 끝난(기간이 지났거나 조기 해제된) 계정 제한의 취소 요청 — 작성 제한의 두 창(답 11)과
  // 같은 구분이다. 이미 끝난 것의 취소도 승인을 받는다(ADR-0085 7-4).
  adminModerationAccountCancelBody:
    '다른 운영자가 승인하면 곧바로 끝나고 회원의 조치 내역에 취소됨으로 보입니다. 조치는 그대로 두고 지금 끝내려면 조기 해제를 요청합니다.',
  adminModerationAccountCancelEndedBody:
    '이미 끝난 계정 제한입니다. 다른 운영자가 승인하면 회원의 조치 내역에 취소됨으로 보입니다.',
  adminModerationAccountCancelRequested: '취소를 요청했습니다. 다른 운영자가 승인하면 적용됩니다.',
  // 계정 제한의 줄: 요청한 운영자가 그 조치의 운영자이고(ADR-0085 7-1), 승인한 운영자·사유·시각이 따로 있다.
  // 자기에 관한 기록이면 운영자 없이 시각만(오너 결정 2026-10-21).
  adminModerationRequestedBy: '요청한 운영자',
  adminModerationApprovedBy: '승인한 운영자',
  adminModerationApprovedAt: '승인한 때',
  adminModerationApprovalReason: '승인 사유',
  adminModerationCancelRequestedBy: '취소를 요청한 운영자',
  adminModerationCancelApprovedBy: '취소를 승인한 운영자',
  adminModerationCancelApprovedAt: '취소를 승인한 때',
  adminModerationCancelApprovalReason: '취소 승인 사유',
  errModerationAccountNoteRequired: '회원에게 보일 설명을 적어 주세요.',
  // 계정 제한 요청의 목록(관리자 신고·조치 영역의 '계정 제한 요청')과 회원 화면의 승인 대기 요청.
  adminAccountRequests: '계정 제한 요청',
  adminAccountRequestsIntro:
    '계정 제한과 그 감경·조기 해제·취소는 한 운영자가 요청하고 요청하지 않은 다른 운영자가 승인해야 적용됩니다. 요청에는 기한이 없고, 요청한 운영자는 결정 전에 요청을 철회할 수 있습니다. 요청한 운영자와 대상 회원 말고 결정할 운영자가 없으면 요청할 수 없습니다.',
  adminAccountRequestsPending: '승인 대기',
  adminAccountRequestsDecided: '결정함',
  adminAccountRequestsRetracted: '철회됨',
  adminAccountRequestsEmptyPending: '승인을 기다리는 요청이 없습니다.',
  adminAccountRequestsEmptyDecided: '결정한 요청이 없습니다.',
  adminAccountRequestsEmptyRetracted: '철회한 요청이 없습니다.',
  adminAccountRequestsMember: '승인을 기다리는 계정 제한 요청',
  adminAccountRequestsMemberEmpty: '승인을 기다리는 요청이 없습니다.',
  adminAccountRequestChangeApply: '계정 제한',
  adminAccountRequestChangeShorten: '계정 제한 감경',
  adminAccountRequestChangeLift: '계정 제한 조기 해제',
  adminAccountRequestChangeCancel: '계정 제한 취소',
  approvalStatusPending: '승인 대기',
  approvalStatusApproved: '승인됨',
  approvalStatusRejected: '거절됨',
  approvalStatusRetracted: '철회됨',
  adminAccountRequestReason: '요청 사유',
  adminAccountRequestEndsAt: '요청한 끝나는 때',
  // 감경·조기 해제·취소 요청이 바꿀 계정 제한(지금 모습): 건 때·지금 끝나는 때와 그 사유. 회원에게 계정 제한이
  // 여럿일 수 있어 승인하는 운영자가 어느 것인지 읽는다. 줄은 회원 화면의 그 조치로 잇는다.
  adminAccountRequestTarget: '대상 계정 제한',
  adminAccountRequestTargetReason: '대상 제한의 사유',
  adminAccountRequestRequestedAt: '요청한 때',
  adminAccountRequestDecidedBy: '결정한 운영자',
  adminAccountRequestDecidedAt: '결정한 때',
  adminAccountRequestDecisionReason: '결정 사유',
  // 회원이 탈퇴해 저절로 닫힌 요청(#140, 오너 결정 2026-10-23 — ADR-0085 결과 5 «거절로 기록, 까닭 '탈퇴'»):
  // 결정한 운영자가 없으므로 '결정한 운영자' 대신 이 말과 닫힌 때다. 결정 사유는 '탈퇴'다.
  adminAccountRequestClosedByClosure: '회원 탈퇴로 닫힘',
  adminAccountRequestOwn:
    '내가 한 요청이라 다른 운영자가 승인하거나 거절합니다. 결정 전에는 철회할 수 있습니다.',
  adminAccountRequestMemo: '운영자 메모',
  adminAccountRequestRetractedAt: '철회한 때',
  // 요청한 운영자의 철회(오너 결정 2026-10-23): 사유 없이 확인만, 철회한 운영자와 시각이 기록에 남는다.
  adminAccountRequestRetract: '요청 철회',
  adminAccountRequestRetractTitle: '요청을 철회합니다',
  adminAccountRequestRetractBody:
    '철회하면 아무것도 바뀌지 않고 요청은 철회됨으로 닫혀, 누구도 승인하거나 거절할 수 없습니다. 철회한 운영자와 시각이 기록에 남습니다.',
  adminAccountRequestRetracted: '요청을 철회했습니다.',
  adminAccountRequestAboutMe:
    '나에 관한 요청이라 내가 승인하거나 거절할 수 없고, 요청하거나 결정한 운영자는 보이지 않습니다.',
  // 요청 뒤 제한이 바뀌어 승인이 거절될 요청(`moot`): 승인 단추 없이 까닭과 거절만 둔다(ADR-0085 7-3).
  adminAccountRequestMootCancelled:
    '그 계정 제한이 요청 뒤에 취소되어 승인할 수 없습니다. 거절로 닫아 주세요.',
  adminAccountRequestMootEnded:
    '그 계정 제한이 요청 뒤에 끝나 승인할 수 없습니다. 거절로 닫아 주세요.',
  adminAccountRequestMootNotEarlier:
    '요청한 끝나는 때가 지금 끝나는 때보다 앞이 아니라 승인할 수 없습니다. 거절로 닫아 주세요.',
  adminAccountRequestMootEndPassed:
    '요청한 끝나는 때가 이미 지나 승인할 수 없습니다. 거절로 닫아 주세요.',
  adminAccountRequestApprove: '승인',
  adminAccountRequestReject: '거절',
  adminAccountRequestApproveTitle: '요청을 승인합니다',
  adminAccountRequestApproveBody:
    '승인하면 요청한 일이 곧바로 적용되고, 승인한 운영자·사유·시각이 기록에 남습니다.',
  adminAccountRequestApproveApplyBody:
    '승인하면 그때부터 계정 제한이 적용되고 기간도 그때부터 셉니다. 걸려 있던 대기 주문은 모두 취소되고(담보·원장 장애로 멈춘 시장의 주문은 복구 때) 제한이 끝나도 되살리지 않습니다. 대상을 정한 요청이면 그 대상에 처리를 기다리는 신고가 모두 조치함으로 닫힙니다. 승인한 운영자·사유·시각이 기록에 남습니다.',
  adminAccountRequestRejectTitle: '요청을 거절합니다',
  adminAccountRequestRejectBody:
    '거절하면 아무것도 바뀌지 않고 요청은 거절됨으로 닫힙니다. 거절한 운영자·사유·시각이 기록에 남습니다.',
  adminAccountRequestApproved: '승인했습니다.',
  adminAccountRequestRejected: '거절했습니다.',
  // 2인 통제의 거절(APPROVAL_NOT_ALLOWED, ADR-0056 결정 4): 요청한 운영자의 결정, 이미 결정된 요청, 철회된
  // 요청, 요청하지 않은 운영자의 철회.
  errApprovalRequester: '요청한 운영자는 승인하거나 거절할 수 없습니다. 다른 운영자가 결정합니다.',
  errApprovalDecided: '이미 결정된 요청입니다. 화면을 새로 고쳐 주세요.',
  errApprovalRetracted: '요청한 운영자가 철회한 요청입니다. 화면을 새로 고쳐 주세요.',
  errApprovalNotRequester: '요청한 운영자만 철회할 수 있습니다. 화면을 새로 고쳐 주세요.',
  // 규칙 보충(#80)이 더한 거절: 요청한 운영자 말고 결정할 운영자가 없다(#139의 no_decider와 같은 규칙).
  errApprovalNoDecider:
    '이 요청을 결정할 운영자가 없습니다. 요청한 운영자가 아닌 운영자가 있어야 요청할 수 있습니다.',
  // 시장 검수(#78)가 더한 거절: 대상을 만든 운영자, 대상을 수정한 적이 있는 운영자. ADR-0219부터 검수가
  // 관리자 1인의 것이라 어느 API도 보내지 않지만, 거절의 목록(APPROVAL_REFUSALS)에 남아 문장도 둔다.
  errApprovalCreator:
    '대상을 만든 운영자는 승인하거나 거절할 수 없습니다. 다른 운영자가 결정합니다.',
  errApprovalEditor:
    '대상을 수정한 적이 있는 운영자는 승인하거나 거절할 수 없습니다. 다른 운영자가 결정합니다.',
  adminModerationReasonLabel: '사유',
  adminModerationReasonPlaceholder: '사유 고르기',
  adminModerationNoteLabel: '회원에게 보일 설명',
  adminModerationNoteHint: "'기타'를 고르면 적어야 합니다. 500자까지 쓸 수 있습니다.",
  adminModerationRecordLabel: '운영 기록의 사유',
  adminModerationRecordHint: '회원에게는 보이지 않고 처리 기록에 운영자·시각과 함께 남습니다.',
  adminModerationSubmit: '확인',
  adminModerationHidden: '숨겼습니다.',
  adminModerationWarned: '경고했습니다.',
  adminModerationNicknameResetDone: '닉네임을 자동 닉네임으로 바꿨습니다.',
  adminModerationBioCleared: '소개를 비웠습니다.',
  adminModerationImageRemoved: '프로필 이미지를 삭제했습니다.',
  adminModerationDismissed: '신고를 기각했습니다.',
  adminModerationCancelDone: '조치를 취소했습니다.',
  errModerationReasonRequired: '사유를 골라 주세요.',
  errModerationNoteRequired: "'기타'를 고르면 회원에게 보일 설명을 적어 주세요.",
  errModerationNoteTooLong: '설명은 500자 이하로 입력해 주세요.',
  errModerationRecordRequired: '운영 기록의 사유를 1~500자로 입력해 주세요.',
  errModerationOwn: '내 글·댓글이나 내 프로필의 신고와 조치는 다른 운영자가 처리합니다.',
  errModerationHidden: '이미 숨긴 대상입니다. 화면을 새로 고쳐 주세요.',
  errModerationDeleted: '작성자가 삭제한 대상입니다. 화면을 새로 고쳐 주세요.',
  errModerationNothingToRemove: '지울 것이 없습니다. 화면을 새로 고쳐 주세요.',
  errModerationCancelled: '이미 취소한 조치입니다. 화면을 새로 고쳐 주세요.',
  errModerationResolved: '이미 처리한 신고가 있습니다. 화면을 새로 고쳐 주세요.',
  errModerationNotTheirs: '이 회원의 글·댓글이 아닙니다. 화면을 새로 고쳐 주세요.',
  errModerationNotRestriction: '작성 제한이 아닌 조치입니다. 화면을 새로 고쳐 주세요.',
  errModerationEnded: '이미 끝난 제한입니다. 화면을 새로 고쳐 주세요.',
  errModerationNotEarlier: '새로 끝나는 때는 지금 끝나는 때보다 앞이어야 합니다.',
  errModerationEndPassed: '이미 지난 시각입니다. 지금 끝내려면 해제해 주세요.',
  // 계정 제한(#139)은 다른 운영자의 승인으로만 바뀐다(ADR-0056 결정 1-7).
  errModerationApprovalRequired:
    '계정 제한은 다른 운영자의 승인을 받아 바꾸거나 취소합니다. 화면을 새로 고쳐 주세요.',
  errModerationNotAccountRestriction: '계정 제한이 아닌 조치입니다. 화면을 새로 고쳐 주세요.',
  // 결정할 운영자가 없는 요청(오너 결정 2026-10-23): 요청한 운영자와 대상 회원이 아닌 운영자가 없다.
  errModerationNoDecider:
    '이 요청을 결정할 운영자가 없습니다. 요청한 운영자와 대상 회원이 아닌 운영자가 있어야 요청할 수 있습니다.',
  // 탈퇴한 계정에 대한 새 조치(#140, 오너 결정 2026-10-23 (2차) 1, ADR-0086): 경고·작성 제한·계정 제한
  // 요청(과 그 승인)을 받지 않는다(MODERATION_NOT_ALLOWED `closed`). 회원 화면과 글·댓글 화면에는 그 세
  // 단추 대신 이 줄이 있고, 화면을 읽은 뒤 탈퇴한 회원에 대한 조치도 이 문장으로 거절된다. 글·댓글의 숨김과
  // 신고 기각, 앞선 조치의 취소는 그대로다.
  errModerationClosed: '탈퇴한 계정이라 경고·작성 제한·계정 제한을 할 수 없습니다.',
  errModerationReportIds: '한 번에 기각할 수 있는 신고는 100건까지입니다. 화면을 새로 고쳐 주세요.',

  // 관리자 시장 폼의 미리보기 (Q-M3-6): 실제 카드·규칙 컴포넌트를 그대로 그린다.
  adminMarketPreview: '미리보기',
  adminMarketPreviewCard: '카드 미리보기',
  adminMarketPreviewDetail: '상세 미리보기',

  // --- markets / 체결 없음 · 거래 공백 (#125) ---
  // 첫 체결 전의 가격 자리(N02 §5): 초기 설정값을 가격처럼 보이지 않는다. 카드·상세·차트·관리자 목록·
  // MY가 같은 문구를 쓴다.
  noFills: '체결 없음',
  // 계약 수 단위. 수량은 호출 쪽에서 붙인다.
  unitContracts: '계약',

  // --- 정산 (PLAN 5.5 · 11.3 · 12, ADR-0046) ---
  // 결과를 정하는 일은 '판정', Coin 지급은 '정산'이다(N03 §5·§7, #14). 관리자 한 명이 바로 확정하던 판정
  // 대화상자는 #152(ADR-0103)가 없앴다: 판정은 등록과 다른 관리자의 승인, 잠정 결과와 이의 기간을 거친다
  // (위의 '판정 등록과 별도 검토자 승인').
  // 관리자 시장 상세의 정산 단계 (ADR-0046): 결과가 확정된 시장의 단계별 진행. 읽기 전용이다.
  adminSettlementSteps: '정산 단계',
  adminSettlementStepColumn: '단계',
  adminSettlementStepStatus: '상태',
  adminSettlementStepAttempts: '시도',
  adminSettlementStepCompletedAt: '완료 시각',
  adminSettlementStepLastError: '마지막 오류',
  settlementStepCoin: '포지션 정산',
  settlementStepStatusPending: '대기',
  settlementStepStatusDone: '완료',
  settlementStepStatusFailed: '실패',
  // 지급 완료 안내: '정답', the plan's word, not '맞힌' (N02 §6, owner decision #14). The status
  // notice is in the public HTML and the same for every visitor (statusNotice), so it is a sentence
  // true whoever reads it (#34, ADR-0145). A 무효 result has no winning side, so no 100 Coin: each
  // contract is paid 50 Coin with a P&L by its price (ADR-0135 결정 4, N03 §6) — nothing given back.
  marketSettledPayout:
    '정답인 계약은 100 Coin씩 지급되었습니다. 정산 때 계약을 보유한 계정은 내 포지션에서 자기 정산 내역을 볼 수 있습니다.',
  marketSettledPayoutVoid:
    '무효로 끝나 YES·NO 계약마다 50 Coin씩 지급되었습니다. 매입가에 따라 손익이 생깁니다. 정산 때 계약을 보유한 계정은 내 포지션에서 자기 정산 내역을 볼 수 있습니다.',
  // 판정 정정이 확인된 시장의 지급 완료 안내(#144, 144-5·144-19): 결과 줄은 정정된 결과를 보이므로, 정답·무효의
  // 지급 문장 대신 원래 결과로 지급했고 회수하지 않는다는 사실을 적는다({paid}는 원래 결과의 라벨).
  marketSettledCorrected:
    '원래 결과({paid})로 지급했고, 지급한 Coin은 회수하지 않습니다. 판정 정정은 판정 기록에서 볼 수 있습니다.',
  // 상세 결과 줄과 주제 결과 목록의 표시(144-5, 144-19 (가)).
  marketResultCorrected: '판정 정정',
  // 관리자 이벤트 로그의 정산 행: 정산 요약(worker market-finalize).
  eventSettledAccounts: '정산 계정 수',
  eventPaidAccounts: '지급 계정 수',
  eventPaidTotal: '지급 합계',

  // --- 사업자 정보 푸터 · 약관 3종 · 충전 안내 (ADR-0044) ---
  // `{{key}}` is a business fact from src/legal/business-info.ts, substituted by `fillTemplate`
  // at render time (owner decision: the facts live in ONE config). legal.test.ts resolves every
  // string here that carries one.
  legalTermsTitle: '이용약관',
  legalPrivacyTitle: '개인정보처리방침',
  legalRefundTitle: '환불정책',
  legalAddendum: '부칙',
  // 시행일과 판 목록(#137, 137-2c, ADR-0176): 문서마다 시행한 판을 모두 보이고, 이전 판은 /terms/<시행일> 등에
  // 둔다. {date}는 '2026년 11월 28일'처럼 적은 시행일.
  legalEffectiveDate: '시행일: {date}',
  legalPastVersion: '지금 시행 중인 판이 아닙니다.',
  legalCurrentVersionLink: '현재 판 보기',
  legalVersions: '시행한 판',
  legalVersionItem: '{date} 시행',
  legalVersionCurrent: '현재 판',
  // 바닥글 링크 묶음의 이름(aria-label). 서비스 안내(#136)가 들어가 '안내 및 정책'이다(ADR-0177 구현 선택).
  footerNavLabel: '안내 및 정책',
  footerBusinessInfoLabel: '사업자 정보',
  footerCompany: '상호: {{companyName}}',
  footerCeo: '대표자: {{ceoName}}',
  footerBusinessNumber: '사업자등록번호: {{businessNumber}}',
  footerMailOrderNumber: '통신판매업 신고번호: {{mailOrderNumber}}',
  footerAddress: '주소: {{address}}',
  footerPhone: '고객센터: {{phone}}',
  footerEmail: '이메일: {{email}}',
  // 직책과 이메일(133-5): 보호책임자에게는 고객센터와 같은 주소로 닿는다.
  footerPrivacyOfficer: '개인정보 보호책임자: {{privacyOfficer}}(이메일 {{email}})',
  footerHosting: '호스팅 서비스 제공자: {{hostingProvider}}',
  footerCopyright: '© {{serviceName}}',
  chargeGuideTitle: '충전 안내',
  chargeGuideIntro:
    'Coin은 {{serviceName}}의 예측시장에서 YES·NO 계약을 사고파는 데 쓰는 서비스 전용 Coin입니다. 아래 상품 가운데 하나를 골라 충전할 수 있습니다.',
  chargeGuideDelivery:
    '결제는 {{pgName}}의 결제 창에서 카드로 진행되며, 가격에는 부가가치세가 포함되어 있습니다. 결제가 승인되면 Coin이 바로 지갑에 충전됩니다. 충전하려면 로그인이 필요합니다.',
  chargeGuidePrice: '결제 금액',
  chargeGuideNoticeTitle: '충전 전에 확인해 주세요',
  chargeGuideRefundSummary:
    '결제가 승인된 때부터 {{refundWindowDays}}일 이내이고 그 결제로 충전된 Coin을 전혀 쓰지 않았다면 결제 금액 전액을 환불받을 수 있습니다. 쿠폰·정산 등 결제 없이 받은 Coin은 환불되지 않습니다.',
  chargeGuideRefundLink: '환불정책 자세히 보기',
  chargeGuideLoadError: '충전 상품을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',

  // --- 서비스 안내 (#136, ADR-0177) ---
  // `/guide`: 거래·판정·Coin 규칙의 요약이고 권리·의무는 이용약관을 따른다(오너 답 136-3). 약관과 함께 쓰는 사실
  // 문장 S01–S32는 legal/service-facts.ts에 있고, 여기에는 안내에만 있는 문장을 둔다. serviceGuide* 키는
  // 제목(serviceGuideTitle — 바닥글 링크의 이름이기도 하다) 말고는 app/(service-guide) 안에서만 읽는다 — 그래야
  // '…제공하지 않습니다'·'…확률이 아닙니다' 같은 부정 안내가 서비스 안내의 허용을 받는다(ADR-0057 결정 1-2). 숫자는
  // 적지 않는다: 코드 고정값의 숫자는 사실 문장에만 있고(133-2, 137-6 (a)), 관리자가 정하는 값은 '화면에 표시한 값을
  // 따릅니다'다. 운영 마켓메이커의 이름은 '운영 유동성'이고 본문의 첫 언급(S11)만 '운영 유동성(봇)'이다(136-1).
  // 유료 판매·운영 시간·처리 목표·'추천' 정렬의 설명은 두지 않는다(N06, 133-6, ADR-0065 #4).
  serviceGuideTitle: '서비스 안내',
  serviceGuideIntro:
    '이 안내는 거래·판정·Coin 규칙을 요약합니다. 회원의 권리와 의무는 이용약관을 따릅니다.',
  serviceGuideIntroSettings:
    '시작 지급액·재지급 조건·이의 기간·가격 보호 폭처럼 관리자가 정하는 값은 화면에 표시한 값을 따릅니다.',
  serviceGuideTermsLink: '이용약관 보기',
  serviceGuideCollateralTitle: '완전 담보',
  serviceGuideBuyWithinBalance: "매수는 '가용 코인' 안에서만 합니다.",
  serviceGuidePairFill:
    'YES 매수와 NO 매수도 한 쌍으로 체결될 수 있습니다. 들어온 매수의 한도가격과 기다리던 반대 계약 매수의 가격을 더해 지급액 이상이면 새 계약 한 쌍이 생기고, 들어온 쪽은 지급액에서 기다리던 가격을 뺀 가격에 삽니다.',
  serviceGuideLocks:
    '수량으로 내는 매수는 한도가격 × 수량만큼 Coin이, 매도는 그 수량의 계약이 잠깁니다. 한도보다 좋은 가격에 체결되면 그 차이는 체결 때 풀립니다.',
  // [코드≠기획] N01 §4는 '한도가격 × 수량'만 적는다. 금액 주문은 입력 금액 전체를 잠근다(ADR-0107 결정 1 #177 3항).
  serviceGuideBudgetLock: '금액으로 내는 즉시 매수는 입력한 금액 전체가 잠깁니다.',
  serviceGuideOrdersTitle: '주문 방식',
  serviceGuideOrderSteps:
    '주문은 계약(YES·NO), 매수·매도, 주문 방식(즉시 거래·지정가)의 순서로 고릅니다.',
  serviceGuideImmediateLimits:
    "즉시 거래는 확인 화면의 '최대 매수 단가'보다 비싸게 사지 않고, '최소 매도 단가'보다 싸게 팔지 않습니다.",
  serviceGuideBudgetUnused:
    '금액으로 내는 즉시 매수는 입력한 금액을 다 쓰지 않을 수 있고, 쓰지 않은 Coin은 주문이 끝나면 풀립니다.',
  serviceGuideNoMarketOrder: '가격 한도 없이 체결하는 무제한 시장가 주문은 제공하지 않습니다.',
  serviceGuideLimitWaits:
    '지정가 주문은 호가창에서 상대 주문을 기다리고, 기다리는 동안 매수는 Coin이, 매도는 계약이 잠깁니다.',
  serviceGuidePartialFill: '주문은 일부만 체결될 수 있습니다.',
  // 서버는 확인한 한도를 좁히기만 하고 다시 견적을 강제하지 않는다(ADR-0107 결정 1 #177 2항).
  // 접수 때 바로 체결되는 수량만 그때의 호가로 정해진다. 지정가의 남은 수량은 기다렸다가 자기 가격에 체결된다(matching.ts).
  serviceGuideQuote:
    '견적은 현재 호가 기준 예상입니다. 접수하며 바로 체결되는 수량은 그때의 호가로 정해지며, 확인한 가격 한도보다 나쁜 가격으로는 체결되지 않습니다.',
  serviceGuidePriority:
    '좋은 가격의 주문부터, 같은 가격이면 먼저 들어온 주문부터 체결하며, 체결 가격은 기다리던 주문이 정한 가격입니다.',
  serviceGuideSelfTrade: '자기 주문과 만나면 들어온 주문의 남은 수량은 취소됩니다.',
  serviceGuideCancelPending:
    "취소를 요청해도 처리가 끝나기 전에 체결될 수 있고, 처리가 끝나야 '취소 완료'로 표시합니다.",
  serviceGuideMarketPriceTitle: '시장가격의 뜻',
  serviceGuideYesBasis:
    '카드와 상세 화면, 차트는 이 비율을 한 계약의 가격으로 환산해 Coin으로 보여 줍니다. 비율을 퍼센트로 쓴 숫자와 한 계약의 Coin 가격은 같습니다. NO 체결도 YES 기준 가격으로 바꿔 셉니다. 개장만으로는 시장가격이 생기지 않습니다.',
  serviceGuideNotBelief: '시장가격은 한 사람이 믿는 확률도 아닙니다.',
  serviceGuideThreePrices: '한 화면의 세 가격은 서로 다른 숫자입니다.',
  // 라벨은 회원 화면의 것이다: '최근 체결가'는 보유 행(positionCurrentPrice), '평균가'는 MY 주문·체결(orderAvgPrice).
  // 보유 행의 최근 체결가는 YES 기준 마지막 체결가이고 NO는 그 보완값이다(markPriceCoin, ADR-0142).
  serviceGuidePriceLast:
    '최근 체결가: 마지막 체결로 매긴 그 계약의 가격(Coin)입니다. YES 계약은 시장가격의 숫자를 Coin으로 쓴 값이고, NO 계약은 지급액에서 그 값을 뺀 값입니다.',
  serviceGuidePriceBook:
    '호가: 지금 호가창에서 기다리는 주문의 가격(Coin)입니다. 매수 견적은 가장 싼 매도호가부터 씁니다.',
  serviceGuidePriceAverage:
    '평균가: 한 주문이 여러 가격에 체결됐을 때 그 주문의 평균 가격입니다. 시장 전체의 평균 체결가는 없습니다.',
  serviceGuideNoQuote: "그 방향에 기다리는 주문이 없으면 '호가 없음'으로 표시합니다.",
  // 가격 변동 알림(#146, ADR-0183; 146-9 — 숫자 없이): 둘째 줄은 시장가격이 그대로인 체결(I-8)과 146-15(그
  // 주문 요청 때만 뺀다)를 회원의 말로 적는다(I-21). 폭과 간격의 값은 켜는 곳의 규칙 줄이 보인다.
  serviceGuidePriceAlert:
    '관심 시장마다 가격 변동 알림을 켤 수 있고, 처음에는 꺼져 있습니다. 켠 시장에서 체결로 시장가격이 바뀌었을 때 하루 전 같은 시각의 시장가격보다 관리자가 정한 폭 이상 오르거나 내려 있으면 알림함으로 알리고, 같은 시장은 관리자가 정한 간격에 한 번까지만 알립니다. 그 폭과 간격은 켜는 곳에 표시합니다.',
  serviceGuidePriceAlertExcluded:
    '체결 없이 호가만 바뀐 것과 시장가격이 그대로인 체결로는 알리지 않고, 하루 전 그 시각까지 체결이 없던 시장도 알리지 않으며, 내 주문 요청으로 생긴 체결이 시장가격을 바꾼 때에는 나에게 알리지 않습니다.',
  serviceGuideLiquidityTitle: '운영 유동성',
  serviceGuideLiquidityPriceImpact:
    '운영 유동성이 낸 주문이 체결되면 시장가격에 영향을 줄 수 있습니다.',
  // 시장마다의 참여 여부와 설정은 관리자만 본다(ADR-0058 1-20, ADR-0135 B4).
  serviceGuideLiquidityHidden:
    '체결 목록은 상대가 운영 유동성인지 표시하지 않으며, 어느 시장에 참여하는지와 그 설정도 공개하지 않습니다.',
  serviceGuideLiquidityNotPerson:
    '운영 유동성은 사람처럼 꾸미지 않습니다. 프로필과 닉네임이 없고, 글이나 댓글을 쓰지 않습니다.',
  // 거래량에는 운영 유동성과의 체결이 들어간다(ADR-0107 결정 1 #177 12항). '거래량에서도 뺀다'로 읽히지 않게.
  // 라벨은 회원 화면의 '참여자'(marketTraders)다. '참여자 수'(marketTraderCount)는 관리자 상세의 것이다.
  serviceGuideLiquidityCounts:
    "'참여자'에는 운영 유동성을 세지 않습니다. 거래량에는 운영 유동성과의 체결도 들어갑니다.",
  serviceGuideLiquidityNoSelfFill:
    '운영 유동성끼리는 체결하지 않아, 운영 유동성만으로 거래량이 생기지 않습니다.',
  serviceGuideLiquidityContinues:
    '운영 유동성의 공급이 부족하거나 운영 유동성이 멈춰도 회원끼리의 거래는 계속됩니다. 운영 유동성의 정지와 시장의 거래 일시 중단은 다른 상태입니다.',
  // 개장 기준값(코드 고정값)은 숫자로 적지 않는다(오너 답 137-6 (a)). 결과를 판단한 값이 아니라 개장 설정이다(N01 §6,
  // ADR-0058 결정 1의 2). 어느 시장에서 호가를 내는지는 말하지 않는다(ADR-0058 1-20) — 기준값이 모든 시장에 같을 뿐이다.
  serviceGuideOpeningSetting:
    '운영 유동성이 호가를 내기 시작하는 기준값은 모든 시장에 같은 개장 설정이며, 결과의 확률을 판단한 값이 아닙니다.',
  serviceGuideJudgementTitle: '판정과 이의',
  // 두 시각은 같을 수 있다: 마감 ≤ 예정 판정(market-times.ts closeByJudgement, 관리자 힌트 adminMarketTimesHint).
  serviceGuideCloseVsJudgement:
    "시장 규칙의 '거래 마감 시각'과 '예정 판정 시각'은 따로 정하며, 거래 마감 시각은 예정 판정 시각과 같거나 그보다 앞섭니다.",
  serviceGuideDisputeRules:
    '판정 이의는 한 회원이 판정 버전마다 한 건 낼 수 있고, 기한 안에 철회할 수 있지만 고칠 수는 없습니다. 계정이 제한된 중에도 낼 수 있으며, 받은 조치에 대한 제재 이의와는 따로 받습니다.',
  serviceGuideStatusIntro: '시장의 상태는 아래 이름으로 표시합니다.',
  serviceGuideStatusCaption: '시장 상태 표시',
  serviceGuideStatusHeadName: '상태',
  serviceGuideStatusHeadMeaning: '뜻',
  serviceGuideStatusScheduled: '정한 시각에 거래가 열리기를 기다립니다.',
  serviceGuideStatusOpen: '주문을 받고 체결합니다.',
  // 관리자의 일시 중단과 원장 대사 실패의 자동 일시 중단(#93, ADR-0119) 둘 다라 누가 멈췄는지는 적지 않는다.
  serviceGuideStatusPaused: '거래를 잠시 멈췄습니다. 새 주문을 받지 않습니다.',
  serviceGuideStatusClosed: '거래가 끝나 판정을 기다립니다.',
  serviceGuideStatusProvisional: '판정을 공개하고 이의 기간을 둡니다.',
  serviceGuideStatusDisputeUnderReview:
    '잠정 결과에 낸 판정 이의를 검토합니다. 그동안 지급하지 않습니다.',
  serviceGuideStatusJudgementDelayed:
    '예정 판정 시각이 지나도 결과가 없거나, 이의 기한이 지나도 결과가 확정되지 않았습니다.',
  serviceGuideStatusResolved: '결과가 확정되어 지급을 기다립니다.',
  serviceGuideStatusSettling: '정산 지급을 하고 있습니다.',
  serviceGuideStatusSettled: '정산 지급을 마쳤습니다.',
  serviceGuideStatusCancelled: '결과 없이 끝났습니다. 판정과 지급이 없습니다.',
  serviceGuideVoidCancelTitle: '무효와 시장 취소',
  serviceGuideVoidRules: '어떤 경우에 무효가 되는지는 시장마다 규칙에 적습니다.',
  serviceGuideVoidLabel: "무효로 끝난 시장은 결과를 '무효'로 표시합니다.",
  // 무효는 매수한 사람마다 체결을 되돌리는 것이 아니라 계약마다 같은 금액을 지급하는 것이다(N03 §6).
  serviceGuideNoUnwind: '무효로 끝나도 이미 이루어진 체결은 되돌리지 않습니다.',
  serviceGuideCancelNoJudgement: '취소된 시장에는 판정·판정 이의·정산 지급이 없습니다.',
  serviceGuideScheduledCancel:
    '개장 예정인 시장은 관리자가 다른 관리자의 승인을 받아 취소할 수 있습니다.',
  serviceGuideCoinTitle: 'Coin',
  serviceGuideNoScore: '점수·순위는 제공하지 않습니다. 주제에는 순위·보상·참가 등록이 없습니다.',
  // 진입점(오너 답 2026-11-27, #136의 '이미 답이 있는 상자'): 판정 기록 머리 → #judgement(ADR-0107 결정 4 #24),
  // 시장 상세 차트 아래 안내 → #market-price(ADR-0135 '남은 것'), 첫 주문 안내 → #orders(ADR-0154 #59-4). 바닥글은
  // serviceGuideTitle을 쓴다. 온보딩 지급 뒤 안내에는 두지 않는다(ADR-0069 #57-10).
  guideLinkJudgement: '판정과 이의 자세히 보기',
  guideLinkMarketPrice: '시장가격의 뜻 자세히 보기',
  guideLinkOrders: '주문 방식 자세히 보기',

  // --- 본인확인과 온보딩 (ADR-0043, ADR-0070) ---
  // 휴대전화 SMS 인증번호 본인확인(#183, ADR-0069 결정 1 #57-1·#57-3). 실명과 번호를 한 화면에서 받고 그 번호로
  // 보낸 6자리 인증번호를 확인한다. 번호 입력은 이 단계 하나뿐이고(확인하지 않은 번호 칸은 없앴다), 확인한 뒤에는
  // 실명만 MY 설정에서 고친다. 규칙은 @buddha/shared의 realNameSchema·phoneSchema·phoneVerificationCodeSchema
  // (lib/phone-verification.ts)이고, 문장 속 수치(3분·1분·5번·10번·3개·50번·500건·24시간)는
  // PHONE_VERIFICATION_LIMITS와 같아야 한다(lib/phone-verification.test.ts가 확인한다). 사용자에게 수집 목적을
  // 말하는 문장은 #58·#137이 쓴다.
  realName: '실명',
  realNameHint: '2~30자의 문자(한글·영문 등). 띄어쓰기와 가운뎃점(·)을 쓸 수 있습니다.',
  phone: '휴대전화 번호',
  phonePlaceholder: '010-1234-5678',
  phoneHint: '하이픈(-)은 넣어도 되고 빼도 됩니다.',
  verificationPrivacyLink: '개인정보처리방침 보기',
  errRealNameRequired: '실명을 입력해 주세요.',
  errRealNameFormat:
    '실명은 2~30자의 문자(한글·영문 등)로 입력해 주세요. 숫자와 기호는 쓸 수 없고, 띄어쓰기와 가운뎃점(·)은 글자 사이에만 쓸 수 있습니다.',
  errPhoneRequired: '휴대전화 번호를 입력해 주세요.',
  errPhoneFormat:
    '010·011·016~019로 시작하는 휴대전화 번호 10~11자리를 입력해 주세요. (예: 010-1234-5678)',
  // 본인확인 단계의 안내(온보딩의 둘째 단계).
  verificationIntro:
    '실명과 휴대전화 번호를 입력하고, 그 번호로 받은 6자리 인증번호를 입력해 주세요.',
  verificationSend: '인증번호 받기',
  verificationResend: '인증번호 다시 받기',
  // 인증번호를 보낸 뒤 실명·번호 칸은 잠긴다. 고치려면 이 단추로 두 칸을 다시 연다(다시 받는 것은 1분 뒤부터).
  verificationEdit: '실명·번호 다시 입력',
  // 이 화면이 보내지 않은 인증번호(새로 고침 전, 다른 탭, 답을 받지 못한 발송)를 넣는 칸을 연다. 서버는
  // 어느 화면이 보냈든 계정의 가장 새 인증번호를 확인한다.
  verificationCodeEnter: '이미 받은 인증번호 입력',
  // 1분 안에 보낸 인증번호가 있어 다시 받기가 거절됐을 때, 인증번호 칸을 열며 앞에 붙는다. 어느 번호로
  // 보냈는지는 말하지 않는다(다른 탭에서 다른 번호로 보냈을 수 있다).
  verificationCodeWaiting: '최근에 보낸 인증번호가 있습니다. 문자로 받았다면 아래에 입력해 주세요.',
  verificationCode: '인증번호',
  verificationCodeHint: '문자로 받은 숫자 6자리를 입력해 주세요.',
  verificationCodeSent: '입력한 번호로 인증번호를 보냈습니다. 3분 안에 입력해 주세요.',
  // 문자 발송 사업자의 답을 받지 못했거나(SMS_SEND_UNCONFIRMED: 시간 초과·5xx·읽을 수 없는 답) 브라우저가
  // API의 답을 받지 못했다(네트워크 끊김·게이트웨이 오류·시간 초과). 문자가 갔을 수 있으므로 그 발송은 한도에
  // 세고 그 인증번호는 확인할 수 있다. 인증번호 칸을 열고, 다시 받기는 1분 뒤부터다. 주의(노란) 모양의
  // 알림이다(오너 결정 2026-10-18, ADR-0070 — 앱의 주의 알림은 모두 노랑이다, 3차).
  verificationMaybeSent:
    '인증번호 문자가 갔을 수 있습니다. 받았다면 그 인증번호를 아래에 입력하고, 받지 못했다면 잠시 뒤 다시 받아 주세요.',
  // 인증번호의 남은 유효시간 앞에 붙는다(예: '남은 시간 2:59').
  verificationExpiresIn: '남은 시간',
  verificationConfirm: '본인확인 완료',
  verificationDone: '본인확인을 마쳤습니다.',
  // 기다려야 하는 시간 뒤에 붙는다(예: '… 42초 뒤에 다시 시도해 주세요.').
  verificationRetryAfter: '뒤에 다시 시도해 주세요.',
  // 틀린 인증번호의 남은 입력 기회(예: '(남은 입력 기회 4번)').
  verificationAttemptsLeft: '남은 입력 기회',
  verificationAttemptsUnit: '번',
  errVerificationCodeRequired: '인증번호를 입력해 주세요.',
  errVerificationCodeFormat: '인증번호는 숫자 6자리입니다.',
  errVerificationCodeMismatch: '인증번호가 맞지 않습니다.',
  errVerificationCodeExpired: '인증번호의 유효시간 3분이 지났습니다. 인증번호를 다시 받아 주세요.',
  errVerificationCodeAttemptsExceeded:
    '인증번호를 5번 잘못 입력해 이 인증번호는 더 쓸 수 없습니다. 인증번호를 다시 받아 주세요.',
  errVerificationCodeNone: '확인할 인증번호가 없습니다. 인증번호를 다시 받아 주세요.',
  // 다시 받은 뒤 그 전에 받은 인증번호를 넣었다(superseded). 가장 새 인증번호만 확인하고, 틀린 입력 기회는
  // 쓰지 않는다(오너 결정 2026-10-18).
  errVerificationCodeSuperseded: '예전에 받은 인증번호입니다. 새로 받은 인증번호를 입력해 주세요.',
  // 결과를 알 수 없는 발송(verificationMaybeSent) 뒤에 그 전의 인증번호를 넣었다(superseded). 새 문자가 오지
  // 않았을 수 있으므로 '새로 받은 인증번호' 대신 이 문장이다(오너 결정 2026-10-18 3차, ADR-0070).
  errVerificationCodeSupersededUncertain:
    '마지막에 받은 문자의 인증번호를 입력해 주세요. 새 문자가 오지 않았다면 잠시 뒤 다시 받아 주세요.',
  errVerificationResendWait: '인증번호는 1분에 한 번 받을 수 있습니다.',
  // 하루 한도는 모두 직전 24시간이다(오너 결정 2026-10-17·18). 계정·번호 쌍의 10번은 계정의 10번과 함께
  // 차므로 화면에는 거의 나오지 않는다(ADR-0070). 다른 계정과 함께 세는 한도(번호의 계정 수·접속 주소·
  // 서비스 전체)의 기다림은 분 단위로 온다(오너 결정 2026-10-18 2차).
  errVerificationAccountDaily: '한 계정은 24시간 동안 인증번호를 10번까지 받을 수 있습니다.',
  errVerificationAccountPhoneDaily:
    '한 계정이 한 번호로 받을 수 있는 인증번호는 24시간 동안 10번까지입니다.',
  errVerificationPhoneAccounts: '한 번호로는 24시간 동안 계정 3개까지 인증번호를 받을 수 있습니다.',
  errVerificationIpDaily:
    '같은 접속 주소(IP)에서는 24시간 동안 인증번호를 50번까지 받을 수 있습니다.',
  errVerificationServiceDaily:
    '서비스 전체의 인증번호 발송이 24시간 동안 보낼 수 있는 500건에 이르렀습니다.',
  errVerificationTooManyRequests: '요청이 너무 많습니다.',
  // 문자 발송 사업자가 받지 않은 것이 확실하다(SMS_SEND_FAILED: 거절, 연결 전 실패). 보낸 것으로 세지 않는다.
  // 결과를 알 수 없는 발송은 verificationMaybeSent다(ADR-0070).
  errVerificationSendFailed: '인증번호를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.',
  errVerificationAlreadyDone: '이미 본인확인을 마친 계정입니다.',
  // 한 번호에는 한 계정만(#57-1). 인증번호가 맞은 뒤에만 알려 준다(번호의 주인만 안다).
  errPhoneInUse:
    '다른 계정이 이미 본인확인에 쓴 번호입니다. 번호 하나로는 계정 하나만 본인확인할 수 있습니다.',
  // 폐쇄 테스트의 가입 허용 목록(#330, ADR-0174): 목록이 비어 있지 않은데 번호가 목록에 없다. 오너 답
  // 330-5의 문장 그대로다. 인증번호가 맞은 뒤에만 알려 준다(번호의 주인만 안다). 문의 창구는 정해지지
  // 않아 넣지 않는다.
  errSignupNotListed:
    '이 번호로는 지금 가입할 수 없습니다. 지금은 미리 등록된 번호로만 가입할 수 있는 폐쇄 테스트 기간입니다.',
  errRealNameUnverified: '본인확인을 마친 계정만 실명을 고칠 수 있습니다.',
  settingsVerification: '본인확인',
  // 확인하는 것은 번호뿐이다(실명은 형식만 본다). 실명이 확인된 값처럼 읽히지 않게 둘을 나눠 말한다.
  settingsVerificationHint: '본인확인으로 확인한 휴대전화 번호와, 여기서 고칠 수 있는 실명입니다.',
  // 번호는 본인이 바꾸지 못하고 운영 문의로만 처리한다(#57-3, 운영자가 DB에서 바꾼다).
  verifiedPhoneHint: '번호는 직접 바꿀 수 없습니다. 바꾸려면 고객센터로 문의해 주세요.',
  realNameSaved: '실명을 저장했습니다.',
  settingsNotVerified: '아직 휴대전화 본인확인을 하지 않았습니다.',
  settingsVerifyNow: '본인확인하기',

  // --- 온보딩 (#58, ADR-0072) ---
  // 가입 직후 온보딩: 약관 동의 → 본인확인 → 닉네임 설정 → 시작 Coin 안내 → 관심 카테고리(건너뛸 수 있음)
  // → 가입 전에 보던 화면(ADR-0069 결정 4 #58, 결정 1 #57-7~#57-10). 단계의 이름은 진행 표시와 각 단계의
  // 제목이다. 마치지 않은 단계가 있으면 어느 화면에서든 남은 단계로 온다(#57-8, 약관·방침 화면은 예외).
  onboardingTitle: '시작하기',
  onboardingSignedOut: '로그인이 풀렸습니다. 다시 로그인하면 남은 단계부터 이어서 할 수 있습니다.',
  onboardingProgress: '진행 단계',
  onboardingStepConsent: '약관 동의',
  onboardingStepVerification: '본인확인',
  onboardingStepNickname: '닉네임 설정',
  onboardingStepNotice: '시작 Coin 안내',
  onboardingStepInterests: '관심 카테고리',
  // 단계를 마치기 전에 앞 단계가 풀렸다(다른 탭, 재동의를 묻는 개정). 화면은 서버를 다시 읽어 그 단계로 가고
  // 돌아간 단계의 제목 위에 이 문장을 보인다(오너 결정 2026-10-19 (2차) 6, ADR-0072). 다시 읽기가 실패해
  // 화면이 그대로이면 그 단계 안에서 보인다.
  errOnboardingStepsFirst: '앞 단계를 먼저 마쳐 주세요.',
  // 권리를 바꾸는 개정으로 동의를 다시 받는 동의 단계의 제목 위(오너 결정 2026-10-19 (2차) 6). 그 단계는
  // 서지 않게 된 항목만 다시 묻는다(2차 1).
  onboardingReconsentReason: '약관이 바뀌어 다시 동의가 필요합니다.',
  // 온보딩을 한 번 마친 뒤 재동의만 남은 계정의 동의 단계에만(처음 온보딩에는 없다) MY 설정으로 가는 길
  // (오너 결정 2026-10-22 답 2, ADR-0078). 그 계정은 동의하기 전에도 MY 설정에서 공개 프로필의 소개를
  // 비우고 관심 카테고리를 빼며 계정 설정(이메일·비밀번호·로그인 연결·실명·시간대·테마)을 바꾼다 — 새 값과
  // 닉네임 변경은 다시 이 단계로 온다.
  onboardingReconsentSettingsHint:
    '동의하기 전에도 MY 설정에서 공개 프로필의 소개를 비우거나 관심 카테고리를 빼고, 계정 설정을 바꿀 수 있습니다.',
  onboardingReconsentSettingsLink: 'MY 설정으로 가기',
  // 온보딩의 모든 화면(약관 동의·재동의·본인확인·닉네임·시작 Coin 안내·관심 카테고리) 맨 아래, 로그아웃 밑의
  // 작은 링크. 탈퇴 화면(/my/settings/closure — 온보딩 게이트의 예외)으로 간다(오너 결정 2026-10-23 (4차) 1,
  // ADR-0086 7-35). MY 설정의 탈퇴 카드 단추(closureOpen)와 같은 말이다.
  onboardingClosureLink: '탈퇴하기',

  // 약관 동의(#57-4·#57-5). 항목마다 체크하고 '전체 동의'로 한꺼번에 고른다. 필수는 이용약관·개인정보
  // 수집·이용(휴대전화 번호 수집과 SMS 발송 위탁 포함)·연령 확인이고 선택은 마케팅 정보 수신이다. 연령 확인의
  // 문장은 오너의 글 그대로이고 14는 BUSINESS_INFO.minimumAge와 같아야 한다(lib/consent.test.ts가 확인한다).
  // 동의문 두 개(개인정보 수집·이용, 마케팅 정보 수신)는 legal/consent-texts.ts에 있다. 재동의는 서지 않게
  // 된 항목만 묻고(오너 결정 2026-10-19 (2차) 1), consentAllHint는 마케팅 항목이 있을 때만 보인다.
  consentIntro: '서비스를 이용하려면 아래 필수 항목에 동의해 주세요.',
  consentAll: '전체 동의',
  consentAllHint: '선택 항목인 마케팅 정보 수신까지 모두 동의합니다.',
  consentTerms: '이용약관에 동의합니다',
  consentPrivacy: '개인정보 수집·이용에 동의합니다',
  consentAge: '만 14세 이상입니다',
  consentMarketing: '마케팅 정보 수신에 동의합니다',
  consentRequiredTag: '(필수)',
  consentOptionalTag: '(선택)',
  consentViewTerms: '이용약관 보기',
  consentViewPrivacyPolicy: '개인정보처리방침 보기',
  consentShowText: '내용 보기',
  consentHideText: '내용 접기',
  consentSubmit: '동의하고 계속하기',
  errConsentRequired: '필수 항목에 모두 동의해야 다음 단계로 갈 수 있습니다.',
  // 화면을 연 사이에 동의할 문서가 개정됐다(서버가 지금 판이 아니라고 거절). 다시 읽고 동의하게 한다.
  errConsentOutdated: '동의할 내용이 바뀌었습니다. 화면을 새로 고친 뒤 다시 동의해 주세요.',
  // 계정마다 1분에 5번(동의 기록의 계정 한도, ADR-0072 7-26) — MY 설정의 마케팅 켜고 끄기를 빠르게 되풀이할 때.
  errConsentTooManyRequests: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',

  // 닉네임 설정(#57-6): 자동 닉네임(user_XXXX)을 미리 채우고, 그대로 정해도 닉네임 설정을 마친 것이다.
  nicknameStepIntro: '다른 회원에게 보이는 이름입니다. 자동으로 만든 닉네임을 그대로 써도 됩니다.',
  nicknameStepSubmit: '이 닉네임으로 정하기',

  // 시작 Coin 안내(#57-10): 지급액(미정이면 지급액 자리에 walletStartGrantPending — 오너의 한 문장이 지갑과
  // 같다, 결정 4 #70), Coin은 현금으로 바꿀 수 없다는 것, 운영 유동성(봇)이 거래 상대가 될 수 있다는 것.
  onboardingNoticeGranted: '시작 Coin을 지급했습니다.',
  onboardingNoticeAmount: '지급한 시작 Coin',
  // 본인확인한 번호의 시작 Coin이 다른 계정(예: 탈퇴한 계정)의 것이다(#57-1): 지급액 자리에 오너의 문장
  // (오너 결정 2026-10-19, ADR-0072). '이미 받았습니다'가 아닌 것은 드물게 그 계정의 지급이 아직 기다리는
  // 중일 수도 있어서다(3차 답 5). 나머지 안내와 관심 카테고리 단계는 같다.
  onboardingNoticeNumberUsed: '이 번호로는 시작 Coin을 받을 수 없습니다.',
  onboardingNoticeNoCash: 'Coin은 현금으로 바꿀 수 없습니다.',
  onboardingNoticeCounterparty: '거래할 때 운영 유동성(봇)이 거래 상대가 될 수 있습니다.',
  onboardingNoticeNext: '다음',

  // 관심 카테고리(#57-7): 상위·하위 카테고리 모두, 몇 개든 고르고, 건너뛰면 다시 묻지 않는다. 고른 것은
  // 늘 공개 프로필에 보이므로(#37-5) 고르는 이 자리에서도 MY 설정의 안내와 같은 말로 알린다(ADR-0078 7-21).
  interestsIntro:
    '관심 있는 카테고리를 고르세요. 고른 카테고리는 공개 프로필에 보입니다. 여러 개 고를 수 있고, 건너뛰어도 됩니다.',
  interestsSave: '선택 완료',
  interestsSkip: '건너뛰기',
  interestsLoadError: '카테고리를 불러오지 못했습니다.',
  // 화면을 연 사이 운영자가 카테고리를 닫았다. 목록을 다시 불러온다.
  errInterestsUnavailable:
    '지금은 고를 수 없는 카테고리가 있습니다. 목록을 다시 불러왔으니 다시 골라 주세요.',

  // --- 결제 내역 · 관리자 환불 (ADR-0042) ---
  // 유료 충전을 닫은 동안(ADR-0049) 그리지 않지만 코드와 함께 남긴다. 환불 기한 7일은 @buddha/shared의
  // PAYMENT_REFUND_WINDOW_DAYS와 같아야 한다(payments.test.ts가 확인한다).
  paymentResultReason: '사유:',
  paymentHistoryTitle: '결제 내역',
  paymentHistoryEmpty: '아직 결제 내역이 없습니다.',
  paymentStatusUnfinished: '미완료',
  paymentApprovedAt: '승인',
  paymentRefundedAt: '환불',
  paymentMethodCard: '카드',
  paymentMethodBank: '계좌이체',
  paymentMethodCellphone: '휴대폰',
  paymentMethodKakao: '카카오페이',
  paymentMethodNaver: '네이버페이',
  paymentMethodPayco: '페이코',
  paymentMethodSamsung: '삼성페이',
  paymentMethodApple: '애플페이',
  paymentMethodToss: '토스페이',
  paymentMethodLpay: 'L.PAY',
  paymentMethodPinpay: '핀페이',
  paymentMethodSmile: '스마일페이',
  paymentMethodTmoney: '티머니페이',
  adminPaymentRefund: '환불',
  adminPaymentRefundRetry: '환불 재시도',
  adminPaymentRefundDeadline: '환불 기한',
  adminPaymentRefundTitle: '결제를 환불합니다',
  adminPaymentRefundBody:
    '결제 금액 전액을 결제대행사에서 취소하고, 이 결제로 충전된 Coin을 모두 회수합니다. 승인 후 7일 이내이고 회원이 그 Coin을 전혀 쓰지 않았을 때(사용 가능 잔고가 그 Coin 이상)만 환불됩니다.',
  adminPaymentRefundRetryTitle: '환불을 다시 시도합니다',
  // 「환불 처리 중」은 취소의 답이 없었던 결제만이 아니다: 거절된 재시도도 남는다. 그래서 답이
  // 없었다고 말하지 않는다.
  adminPaymentRefundRetryBody:
    '이전 환불 요청에서 Coin은 이미 회수했고, 카드 취소는 아직 확인되지 않았습니다. 결제대행사에 취소를 다시 요청합니다.',
  adminPaymentRefundReason: '환불 사유',
  adminPaymentRefundReasonHint: '감사 기록에 남고, 결제대행사에 취소 사유로도 전달됩니다.',
  adminPaymentRefundSubmit: '환불하기',
  adminPaymentRefunded: '환불했습니다. 결제를 취소하고 Coin을 회수했습니다.',
  refundGatewayAnswer: '결제대행사 응답:',
  errRefundReason: '환불 사유를 1~500자로 입력해 주세요.',
  errRefundCoinUsed: '이미 사용한 Coin이 있어 환불할 수 없습니다.',
  errRefundWindowClosed: '승인 후 7일이 지나 환불할 수 없습니다.',
  errRefundStatus: '환불할 수 있는 상태의 결제가 아닙니다. 목록에서 현재 상태를 확인해 주세요.',
  errRefundProvider: '이 결제는 결제대행사에서 취소할 수 없습니다.',
  // 거절 뒤 회수했던 Coin을 되돌렸는지는 그때 결제가 어떤 상태였는지에 달려 있다(이미 「환불 처리 중」이
  // 아니었다면 되돌리지 않는다). 그래서 단정하지 않고 목록의 현재 상태를 보게 한다.
  errRefundGatewayRefused: '결제대행사가 취소를 거절했습니다. 목록에서 현재 상태를 확인해 주세요.',
  errRefundGatewayError:
    '결제대행사의 응답을 받지 못했습니다. 결제는 「환불 처리 중」으로 남아 있으니 잠시 뒤 다시 시도해 주세요.',
  errRefundInProgress: '이전 환불 요청이 아직 처리 중입니다. 1분쯤 뒤에 다시 시도해 주세요.',

  // --- 시장 제안 (#77, ADR-0089; 오너 결정 ADR-0069 결정 4의 #77 행) ---
  // 양식(/proposals/new)·내 제안(/my/proposals)·진입점(검색 결과 없음과 탐색 홈 아래). 채택을 Coin 지급이나
  // 개설의 약속으로 말하지 않는다(N05 §6) — 시장 없이 채택될 수도 있어 '나중에 열린다'로도 읽히지 않게 한다.
  // 처리 대기 5건과 24시간 3건, 칸마다의 글자 수는 PROPOSAL_LIMITS·PROPOSAL_*_MAX와 같은 수다
  // (proposals.test.ts가 본다).
  proposeMarket: '시장 제안하기',
  proposeMarketEntry: '찾는 시장이 없다면 운영자에게 새 시장을 제안해 주세요.',
  proposalNewTitle: '시장 제안',
  proposalNewIntro:
    '질문과 결과가 정해질 날짜, YES 조건, 예상 출처를 적어 주세요. 운영자가 같은 시장이 있는지와 결과를 판정할 수 있는지를 검토합니다.',
  proposalNotice:
    '채택되어도 시장이 열린다는 보장은 없습니다. 시장은 운영자의 개설 절차를 거쳐야 열리며, 채택에 따른 Coin 지급은 없습니다.',
  proposalLimitsHint:
    '처리를 기다리는 제안(접수·검토)은 5건까지, 24시간 동안 3건까지 낼 수 있습니다. 낸 제안은 고칠 수 없습니다.',
  proposalQuestion: '질문',
  proposalQuestionHint: 'YES 또는 NO로 답할 수 있게 100자까지 적어 주세요.',
  proposalDeadline: '결과가 정해질 날짜',
  proposalDeadlineHint:
    '이 날짜까지 결과가 알려지는 질문이어야 합니다. 한국 날짜로 오늘부터 고를 수 있습니다.',
  proposalYesCondition: 'YES 조건',
  proposalYesConditionHint: '어떤 일이 일어나면 YES인지 판정할 수 있게 1,000자까지 적어 주세요.',
  proposalExpectedSources: '예상 출처',
  proposalExpectedSourcesHint:
    '결과를 확인할 수 있는 곳(기관·매체·주소 등)을 500자까지 적어 주세요.',
  proposalBackground: '배경 설명',
  proposalCategory: '희망 카테고리',
  // 양식의 선택 항목 표시. 내 제안과 관리자 화면은 항목 이름만 쓴다.
  proposalOptionalTag: '(선택)',
  proposalCategoryNone: '고르지 않음',
  proposalSubmit: '제안하기',
  proposalSubmitted: '제안을 접수했습니다.',
  errProposalQuestion: '질문을 1~100자로 입력해 주세요.',
  errProposalDeadline: '오늘(한국 날짜)이나 그 뒤의 날짜를 골라 주세요.',
  errProposalYesCondition: 'YES 조건을 1~1,000자로 입력해 주세요.',
  errProposalSources: '예상 출처를 1~500자로 입력해 주세요.',
  errProposalBackground: '배경 설명은 5,000자까지 입력할 수 있습니다.',
  errProposalCategory: '고를 수 없는 카테고리입니다. 다시 골라 주세요.',
  errProposalPendingLimit:
    '처리를 기다리는 제안(접수·검토)이 이미 5건입니다. 운영자가 처리하거나 접수 상태의 제안을 철회하면 다시 낼 수 있습니다.',
  errProposalDailyLimit: '제안은 24시간 동안 3건까지 낼 수 있습니다.',
  errProposalTooManyRequests: '요청이 많습니다. 잠시 후 다시 시도해 주세요.',
  errProposalOnboarding: '온보딩을 마친 뒤에 제안할 수 있습니다.',
  errProposalVerification: '본인확인을 마친 뒤에 제안할 수 있습니다.',
  // 내 제안: MY 아래 하위 화면(탭이 아니다). MY 요약과 설정에서 연결한다.
  myProposals: '내 제안',
  myProposalsEmpty: '아직 낸 제안이 없습니다.',
  myProposalsSettingsHint: '내가 낸 시장 제안의 상태와 처리 결과를 봅니다.',
  myProposalsOpen: '내 제안 보기',
  proposalStatusSubmitted: '접수',
  proposalStatusReviewing: '검토',
  proposalStatusAdopted: '채택',
  proposalStatusRejected: '반려',
  proposalStatusRetracted: '철회',
  proposalSubmittedAt: '제안',
  proposalReviewStartedAt: '검토 시작',
  proposalRejectionReason: '반려 사유',
  proposalReasonDuplicate: '중복',
  proposalReasonAmbiguousCriteria: '판정 기준이 모호함',
  proposalReasonProhibitedTopic: '개설 금지 주제',
  proposalReasonOther: '기타',
  proposalDuplicateMarket: '기존 시장',
  proposalAdoptionMemo: '채택 메모',
  proposalMarket: '시장',
  proposalContent: '제안 내용',
  proposalRetract: '철회',
  proposalRetractTitle: '제안을 철회합니다',
  proposalRetractBody:
    '철회한 제안은 되돌릴 수 없고 운영자가 검토하지 않습니다. 철회해도 24시간 동안 낸 제안 수에는 들어갑니다.',
  proposalRetracted: '제안을 철회했습니다.',
  errProposalRetractStatus: '검토가 시작되었거나 이미 처리된 제안이라 철회할 수 없습니다.',
  errProposalNotFound: '제안을 찾을 수 없습니다.',
  // 관리자: 목록·상세(/admin/proposals). 검토 시작·채택·반려한 운영자와 시각을 보인다.
  adminProposals: '시장 제안',
  adminProposalStatusAll: '모든 상태',
  adminNoProposals: '제안이 없습니다.',
  adminProposalBack: '목록으로',
  adminProposalProposer: '제안자',
  adminProposalRecord: '처리 기록',
  adminProposalResult: '처리 결과',
  adminProposalActions: '처리',
  adminProposalNoCategory: '없음',
  adminProposalNoBackground: '없음',
  adminProposalNoMarket: '연결한 시장 없음',
  adminProposalStartReview: '검토 시작',
  adminProposalReviewStarted: '검토를 시작했습니다.',
  adminProposalAdopt: '채택',
  adminProposalAdoptTitle: '제안을 채택합니다',
  adminProposalAdoptBody:
    '채택은 되돌릴 수 없습니다. 채택해도 시장은 열리지 않고 Coin도 지급되지 않습니다.',
  // '제안 내용으로 초안 만들기'를 고른 채택에만 덧붙인다(연결하지 않음·기존 시장 연결에는 초안이 없다).
  adminProposalAdoptDraftBody: '초안은 시장 화면에서 검토해 엽니다.',
  adminProposalAdopted: '채택했습니다.',
  adminProposalAdoptMemo: '채택 메모 (선택, 제안자에게 보임)',
  adminProposalMarketChoice: '시장',
  adminProposalMarketNone: '연결하지 않음',
  adminProposalMarketDraft: '제안 내용으로 초안 만들기',
  adminProposalMarketExisting: '기존 시장 연결',
  adminProposalDraftCategory: '초안의 카테고리',
  adminProposalDraftCategoryFromProposal: '제안의 희망 카테고리',
  // 희망 카테고리가 하위 카테고리가 있는 상위일 때: 시장은 하위에 둔다(ADR-0041).
  adminProposalDraftCategoryPickLeaf: '하위 카테고리가 있어 초안에는 그 가운데 하나를 골라 주세요.',
  // 희망 카테고리가 제안한 뒤에 쓰이지 않게 되었을 때(오너 결정 2026-10-19): 초안의 기본값으로 쓰지 않고
  // 칸 아래에 '제안자가 바란 카테고리: X (지금은 쓰지 않는 카테고리)'로 보인다(retiredWishLine).
  adminProposalDraftCategoryWishedBy: '제안자가 바란 카테고리',
  adminProposalDraftCategoryRetired: '(지금은 쓰지 않는 카테고리)',
  adminProposalDraftCloseAt: '초안의 거래 마감 시각 (KST, 선택)',
  adminProposalDraftCloseAtHint:
    '비우면 결과가 정해질 날짜의 0시(한국 시간)입니다. 초안의 모든 칸은 검수 제출 전에 시장 화면에서 고칠 수 있습니다.',
  // 시장 없이 채택한 제안에 나중에 한 번 시장을 잇는다(오너 결정 2026-10-19). 상태는 채택 그대로다.
  adminProposalLink: '시장 연결',
  adminProposalLinkHint:
    '시장 없이 채택한 제안입니다. 시장은 한 번만 연결할 수 있고, 연결한 뒤에는 바꿀 수 없습니다.',
  adminProposalLinkTitle: '제안에 시장을 연결합니다',
  adminProposalLinkBody:
    '연결한 시장은 바꿀 수 없습니다. 연결해도 시장은 열리지 않고 Coin도 지급되지 않습니다. 시장이 공개되면 제안자가 내 제안에서 그 링크를 봅니다.',
  adminProposalLinked: '시장을 연결했습니다.',
  adminProposalReject: '반려',
  adminProposalRejectTitle: '제안을 반려합니다',
  adminProposalRejectBody: '반려는 되돌릴 수 없습니다. 고른 사유와 설명이 제안자에게 보입니다.',
  adminProposalRejected: '반려했습니다.',
  adminProposalRejectReasonPlaceholder: '사유 선택',
  adminProposalRejectExplanation: '제안자에게 보일 설명',
  adminProposalDuplicateMarket: '중복된 기존 시장',
  adminProposalExistingMarket: '연결할 시장',
  adminProposalPickMarket: '시장 찾기',
  adminProposalPick: '선택',
  adminProposalPicked: '선택한 시장',
  adminProposalRepick: '다시 고르기',
  adminProposalInternalMemo: '내부 메모',
  adminProposalInternalMemoHint: '운영자만 봅니다. 제안자에게는 보이지 않습니다.',
  adminProposalInternalMemoSaved: '내부 메모를 저장했습니다.',
  errProposalRejectReason: '반려 사유를 골라 주세요.',
  errProposalExplanation: '설명을 1~1,000자로 입력해 주세요.',
  errProposalDuplicateMarket: '중복된 기존 시장을 골라 주세요.',
  errProposalExistingMarket: '연결할 시장을 골라 주세요.',
  errProposalMemo: '메모는 1,000자까지 입력할 수 있습니다.',
  errProposalDraftCategory: '초안의 카테고리를 골라 주세요.',
  errProposalDraftCategoryInactive:
    '더 이상 쓸 수 없는 카테고리입니다. 다른 카테고리를 골라 주세요.',
  errProposalDraftCloseAt: '거래 마감 시각은 지금보다 뒤여야 합니다.',
  errProposalStatus: '제안의 상태가 바뀌었습니다. 새로 읽은 상태를 확인해 주세요.',
  errProposalMarketAlreadyLinked: '이미 시장이 연결된 제안입니다. 새로 읽은 내용을 확인해 주세요.',
  errProposalMarketNotFound: '시장을 찾을 수 없습니다.',
  errProposalCategoryNotFound: '카테고리를 찾을 수 없습니다.',

  // --- 판정 이의 (#175, ADR-0104; ADR-0093 결정 1 #173 1·2·5~8·11~13·15항, 결정 3의 '#175 토론의 이의
  // 안내' 행, 오너 답 2026-11-02·2026-11-03) ---
  // 잠정 결과가 공개된 시장에 체결 이력이 있는 회원이 이의 기한 안에 근거 링크와 사유로 내는 이의다. 판정 버전마다
  // 한 사람이 한 번, 기한 안에 철회할 수 있고 고칠 수 없다. 판정을 등록하지 않은 관리자 한 명이 기각하거나 수용하고
  // (수용은 판정 정정, #176), 처리하지 않았거나 수용한 이의가 있으면 이의 기한이 지나도 결과가 확정되지 않는다.
  // 판정이 정정되면 그 버전의 검토 중인 이의는 '정정으로 종결'되고, 낸 회원은 새 판정에 새 기한 안에 다시 낼 수
  // 있다(#176, #173 8항).
  // 제재 이의(이메일, ADR-0084)와 따로 받으니 회원 화면은 '판정 이의'라고 쓴다. 근거 링크와 사유, 제출한 회원은
  // 회원 본인과 운영자만 보고(#173 13항), 처리 사유는 본인에게 보인다(#173 7항). 정정·결과 확정·지급을 이 글로
  // 약속하지 않는다. 시장 상세의 상태별 안내 안: 잠정 결과 동안 '이의 기한' 줄(비로그인에게도, #173 6항)과, 기한
  // 전에는 제출 화면으로 가는 링크. 기한이 지나면 링크는 화면의 타이머로 사라지고 줄은 잠정 결과 동안 남는다.
  marketDisputeDeadline: '이의 기한',
  marketDisputeSubmit: '판정 이의 제출',
  // 잠정 결과 안내 아래의 한 줄: 이의가 잡아 둔 동안('이의 검토 중'), 그리고 기한이 지나도 그런 동안('판정 지연',
  // 오너 답 2026-11-03). 기한이 지나도 승인을 기다리는 판정 정정이 잡아 둔 동안(#176, 결정 3 '#176 정정 대기')은
  // 이의가 아니라 판정을 다시 검토한다고만 말한다: 정정은 반려될 수 있어 결과가 바뀐다고 약속하지 않는다. 검토
  // 기한은 없고, 늦어지면 운영자의 판정 지연 기록(#142)이 사유와 다음 검토 시각을 이 줄 아래에 붙인다.
  marketProvisionalUnderReview:
    '판정 이의를 검토하고 있습니다. 검토가 끝날 때까지 결과는 확정되지 않습니다.',
  marketProvisionalDelayed:
    '이의 기한이 지났지만 판정 이의를 검토하고 있어 결과가 아직 확정되지 않았습니다.',
  marketProvisionalDelayedCorrection:
    '이의 기한이 지났지만 판정을 다시 검토하고 있어 결과가 아직 확정되지 않았습니다.',
  // 토론 목록 위와 글쓰기 화면(시장을 고른 때)의 한 줄(결정 3 '#175 토론의 이의 안내'): 이의 기한 전의 잠정 결과
  // 시장에서만, 기한이 지나면 사라진다. 뒤에 marketDisputeSubmit 링크가 붙는다.
  discussionDisputeNote: '토론 글은 판정 이의가 아닙니다.',
  // 제출 화면 (/markets/[slug]/dispute): 로그인한 회원만(방문자는 로그인 뒤 돌아온다). 시장 제목(상세로 가는
  // 링크)·잠정 결과·이의 기한, 낼 수 있는지와 그렇지 않은 까닭 한 문장, 양식, 낸 이의와 그 처리.
  disputeTitle: '판정 이의',
  disputeIntro:
    '잠정 결과가 규칙과 다르다고 보면 이의 기한 안에 근거 링크와 사유를 적어 판정 이의를 낼 수 있습니다. 운영자가 검토하는 동안 결과는 확정되지 않습니다.',
  disputeProvisionalResult: '잠정 결과',
  disputePrivacyNote:
    '근거 링크와 사유는 운영자만 보고 공개되지 않습니다. 처리 결과와 그 사유는 이 화면과 MY의 판정 이의에서 볼 수 있습니다.',
  disputeNotAppealNote:
    '이 화면은 시장 결과에 대한 판정 이의만 받습니다. 받은 조치에 대한 제재 이의는 조치·신고 내역의 안내를 따라 주세요.',
  disputeOnce:
    '판정마다 한 번 낼 수 있고 낸 뒤에는 고칠 수 없습니다. 이의 기한 안에는 철회할 수 있지만, 철회한 이의도 그 한 번입니다.',
  disputeLinks: '근거 링크',
  disputeLinksHint:
    '잠정 결과가 다르다는 근거 자료의 주소를 1~5개 적습니다. http 또는 https 주소만 됩니다.',
  disputeLinkAdd: '링크 추가',
  disputeLinkRemove: '빼기',
  disputeReason: '사유',
  disputeReasonHint: '잠정 결과가 왜 규칙과 다른지 적습니다. 2,000자까지 쓸 수 있습니다.',
  // 사유 칸 아래의 글자 수: '12 / 2,000자'. 앞에 쓴 글자 수가 붙는다.
  disputeReasonCountMax: '/ 2,000자',
  disputeSubmitButton: '판정 이의 내기',
  disputeSubmitted: '판정 이의를 냈습니다.',
  disputeLoadFailed: '판정 이의를 낼 수 있는지 불러오지 못했습니다.',
  errDisputeLink: 'http 또는 https로 시작하는 500자 이하의 주소를 적어 주세요.',
  errDisputeLinkDuplicate: '같은 링크를 두 번 적었습니다.',
  errDisputeLinks: '근거 링크를 1~5개 적어 주세요.',
  errDisputeReason: '사유를 1~2,000자로 적어 주세요.',
  errDisputeOnboarding: '가입 절차를 마친 뒤에 판정 이의를 낼 수 있습니다.',
  errDisputeMarketGone: '이 시장을 찾을 수 없습니다.',
  errDisputeNotFound: '판정 이의를 찾을 수 없습니다.',
  errDisputeRetractDeadline: '이의 기한이 지나 철회할 수 없습니다.',
  // 낼 수 없는 까닭(제출 화면의 한 문장, 서버의 DISPUTE_NOT_ALLOWED): 체결 이력이 있는 회원만(#173 6항), 운영자는
  // 거래하지 않는다(#173 15항), 판정마다 한 번(철회한 것도).
  disputeRefusalNotProvisional: '잠정 결과가 공개된 동안에만 판정 이의를 낼 수 있습니다.',
  disputeRefusalStaleVersion: '그 사이 판정이 바뀌었습니다. 새 판정을 확인한 뒤 다시 내 주세요.',
  disputeRefusalDeadlinePassed: '이의 기한이 지났습니다. 이 판정에는 판정 이의를 낼 수 없습니다.',
  disputeRefusalAdmin: '운영자 계정은 판정 이의를 낼 수 없습니다.',
  disputeRefusalNoFill: '이 시장에 체결한 이력이 있는 회원만 낼 수 있습니다.',
  disputeRefusalDuplicate:
    '이 판정에는 이미 판정 이의를 냈습니다. 판정마다 한 번 낼 수 있고, 철회한 이의도 그 한 번입니다.',
  disputeRefusalDecided: '이미 처리된 판정 이의입니다.',
  disputeRefusalRetracted: '이미 철회한 판정 이의입니다.',
  // 낸 이의(제출 화면과 MY): 상태(검토 중·기각·수용·철회·정정으로 종결), 그 시각, 처리 사유, 접은 내용, 기한
  // 안이면 철회. 판정이 정정된 뒤의 이전 버전 이의는 MY가 그렇다고 말한다(#176): 수용한 것은 '판정이 정정되었습니다',
  // 정정으로 종결된 것은 새 판정에 다시 낼 수 있다는 것.
  disputeMine: '낸 판정 이의',
  disputeStatusPending: '검토 중',
  disputeStatusDismissed: '기각',
  disputeStatusAccepted: '수용',
  disputeStatusRetracted: '철회',
  disputeStatusClosedByCorrection: '정정으로 종결',
  disputeSubmittedAt: '낸 시각',
  disputeDecidedAt: '처리 시각',
  disputeRetractedAt: '철회 시각',
  disputeClosedAt: '종결 시각',
  disputeDecisionReason: '처리 사유',
  disputeJudgementVersion: '판정 버전',
  disputeContent: '낸 내용',
  disputeAcceptedNote:
    '수용된 이의는 판정 정정으로 이어집니다. 정정이 끝날 때까지 결과는 확정되지 않습니다.',
  disputeAcceptedCorrectedNote: '판정이 정정되었습니다.',
  disputeClosedByCorrectionNote:
    '판정이 정정되어 검토하지 않고 종결된 이의입니다. 정정된 판정에는 그 이의 기한 안에 다시 낼 수 있습니다.',
  disputeRetract: '철회',
  disputeRetractTitle: '판정 이의를 철회합니다',
  disputeRetractBody:
    '철회하면 이 이의는 검토하지 않습니다. 철회한 이의도 이 판정의 한 번이어서 다시 낼 수 없습니다.',
  disputeRetracted: '판정 이의를 철회했습니다.',
  // MY '판정 이의' (/my/disputes): MY의 하위 화면이고 탭이 아니다. MY 설정의 카드와 제출 화면에서 간다. 가입
  // 절차가 남은 계정도 열고 철회할 수 있다(철회는 로그인만으로, ADR-0089와 같다).
  myDisputes: '판정 이의',
  myDisputesIntro:
    '잠정 결과에 낸 판정 이의와 그 처리 결과입니다. 근거 링크와 사유는 운영자만 봅니다.',
  myDisputesEmpty: '낸 판정 이의가 없습니다.',
  myDisputesSettingsHint:
    '잠정 결과에 낸 판정 이의와 처리 결과를 봅니다. 받은 조치에 대한 제재 이의는 조치·신고 내역에서 안내합니다.',
  myDisputesOpen: '판정 이의 보기',

  // --- admin: 이의 접수 (#175, ADR-0104; ADR-0093 결정 1 #173 2·7·13·15항) ---
  // 관리자 메뉴 '이의 접수'(N03 §8의 이름): 검토 대기(오래 기다린 것부터)와 처리됨(최근 처리·철회·정정으로 종결부터,
  // #176). 기각·수용은
  // 시장 상세의 판정 칸에서 그 판정 버전을 등록하지 않은 관리자 한 명이 한다(승인한 관리자는 처리할 수 있다).
  // 시장 가격·거래량·다수의 쪽은 이 화면들에 없다(N03 §5, #152 AC 8). 이해관계를 밝힌 관리자의 제외는 #143이다.
  adminDisputes: '이의 접수',
  adminDisputesIntro:
    '회원이 잠정 결과에 낸 판정 이의입니다. 기각과 수용은 시장 상세의 판정 칸에서, 그 판정을 등록하지 않은 관리자가 합니다.',
  adminDisputesPending: '검토 대기',
  adminDisputesDecided: '처리됨',
  adminDisputesEmptyPending: '검토를 기다리는 판정 이의가 없습니다.',
  adminDisputesEmptyDecided: '처리했거나 철회되었거나 정정으로 종결된 판정 이의가 없습니다.',
  adminDisputeVersion: '판정 버전',
  adminDisputeSubmitter: '낸 회원',
  adminDisputeSubmittedAt: '접수 시각',
  adminDisputeLinks: '근거 링크',
  adminDisputeReason: '사유',
  adminDisputeDecidedBy: '처리한 관리자',
  adminDisputeDecidedAt: '처리 시각',
  adminDisputeDecisionReason: '처리 사유',
  adminDisputeRetractedAt: '철회 시각',
  adminDisputeClosedAt: '정정으로 종결한 시각',
  // 탈퇴한 계정의 처리·철회·종결된 이의는 보존기간(신고·제재 기록)이 지나면 근거 링크와 사유를 비운다(ADR-0087
  // (6), #176).
  adminDisputePurged: '보존기간이 지나 근거 링크와 사유를 지웠습니다.',
  // 판정 칸의 '판정 이의' 묶음: 현재 판정 버전의 이의, 오래된 것부터. 처리하지 않았거나 수용한 이의의 수(확정을
  // 기다리게 하는 것)와, 판정을 등록한 관리자에게는 버튼이 꺼진 까닭. 수용한 이의에는 기다리는 판정이 없는 동안
  // '정정 등록'(#176)이 판정 정정 칸을 연다(누구든, 판정을 등록한 관리자도).
  adminMarketDisputes: '판정 이의',
  adminMarketDisputesIntro:
    '이 판정 버전에 접수된 판정 이의입니다. 처리하지 않았거나 수용한 이의가 있으면 이의 기한이 지나도 결과가 확정되지 않습니다.',
  adminMarketDisputesEmpty: '접수된 판정 이의가 없습니다.',
  // '결과 확정을 기다리게 하는 이의 2건': 앞과 뒤 사이에 수가 들어간다.
  adminMarketDisputesHolding: '결과 확정을 기다리게 하는 이의',
  adminMarketDisputesHoldingUnit: '건',
  adminMarketDisputesRegistrant:
    '이 판정을 등록한 관리자는 그 판정의 이의를 기각하거나 수용할 수 없습니다. 다른 관리자가 처리합니다.',
  adminMarketDisputesOwn:
    '자신이 낸 판정 이의는 기각하거나 수용할 수 없습니다. 다른 관리자가 처리합니다.',
  adminMarketDisputeDismiss: '기각',
  adminMarketDisputeAccept: '수용',
  adminMarketDisputeCorrect: '정정 등록',
  adminMarketDisputeDismissTitle: '판정 이의를 기각합니다',
  adminMarketDisputeDismissBody:
    '결과나 근거를 바꿀 것이 없으면 기각합니다. 기각은 되돌릴 수 없습니다. 이의 기한이 지났고 남은 이의가 없으면 결과가 곧 확정됩니다.',
  adminMarketDisputeAcceptTitle: '판정 이의를 수용합니다',
  // 수용은 정정으로 이어지고, 수용한 뒤 등록된 정정이 반려되거나 철회되면 검토 중으로 돌아간다(오너 답
  // 2026-11-02, #176). 이미 기다리는 정정은 등록할 때의 수용한 이의만 실어 두므로 그 뒤에 수용한 이의는 싣지 않는다.
  adminMarketDisputeAcceptBody:
    '수용은 판정 정정으로 이어지고, 정정은 다시 등록과 다른 관리자의 승인을 거칩니다. 정정이 끝날 때까지 이 시장은 잠정 결과에 머물고 결과가 확정되지 않습니다. 수용한 뒤 등록된 정정을 다른 관리자가 반려하거나 등록한 관리자가 철회하면 이 이의는 검토 중으로 돌아갑니다.',
  adminMarketDisputeDecisionReason: '처리 사유',
  adminMarketDisputeDecisionHint:
    '처리 사유는 공개 판정 기록에서 모든 방문자에게 보입니다. 처리한 관리자는 공개하지 않습니다. 500자까지 쓸 수 있습니다.',
  adminMarketDisputeDismissed: '판정 이의를 기각했습니다.',
  adminMarketDisputeAccepted:
    '판정 이의를 수용했습니다. 기다리는 판정이 없으면 이 이의의 정정 등록으로 판정 정정을 등록합니다.',
  adminMarketDisputeChanged:
    '그 사이 이 이의가 처리되었거나 철회되었습니다. 창을 닫고 새로 읽은 내용을 확인해 주세요.',
  errAdminDisputeDecided: '이미 처리된 판정 이의입니다. 새로 읽은 내용을 확인해 주세요.',
  errAdminDisputeRetracted: '회원이 철회한 판정 이의입니다. 새로 읽은 내용을 확인해 주세요.',
  errAdminDisputeNotFound: '이 시장의 판정 이의를 찾을 수 없습니다.',

  // --- admin: 운영 대기열 (#145, ADR-0163; 145-1~145-11, 145-14·145-15·145-17·145-18) ---
  // 운영 대기열(#145, ADR-0163; 145-1~145-11): 관리자 메뉴 '이의 접수' 다음. 마감 예정(24시간·3일·7일, 처음 값
  // 24시간 — 145-1, 코드 값), 판정 대기·지연(거래 마감 시장 전부와 기한이 지났는데 이의·정정이 남은 잠정 결과
  // 시장 — 145-2, '지연만' 거르기, 단계는 145-11의 말), 정산 실패(공개 '지급 지연'과 같은 시장, 30분 넘게 그대로인
  // 자동 전이의 '처리 멈춤' — 145-4, 실패한 봇 자금 회수 — 145-8·145-15)를 한 화면에서 하나씩 본다. 개설 검수와
  // 이의 접수는 만들지 않고 연결만 둔다. 문구는 오너가 승인한 그대로다(145-18): 마감 시각이 지났는데 마감되지 않은
  // 시장은 마감 예정에 '마감 시각 지남'으로 남고 30분 뒤 처리 멈춤에도 나온다, 마지막 오류는 저장된 글 그대로 두
  // 줄까지 보이고 펼친다, 버튼은 '정산 다시 시도', 회수 줄 이름은 '봇 자금 회수 실패'. 장기 지연 기한 도달은 거래
  // 마감 줄에만 보인다(145-17). 정산 다시 시도는 지급 중(SETTLING) 줄에만 있다(145-14): 관리자 한 명이 사유를
  // 적고 바로 실행하며 매 분 자동 재시도와 같은 검사를 한다(145-7). 바깥 알림은 없다(145-9).
  adminOperations: '운영 대기열',
  // 오늘의 운영 점검(#465). 남은 일은 이월되고, 발생 건수는 한국 시각 자정부터 센다.
  adminDailyTitle: '오늘의 운영 점검',
  adminDailyAsOf: '{day} · {time} 기준 (한국 시각)',
  adminDailyRefresh: '점검 현황 새로고침',
  adminDailyBacklog: '현재 처리 대기',
  adminDailyEvents: '오늘 발생',
  adminDailyHolds: '대사 보류',
  adminDailyRetry: '정산 재시도 대상',
  adminDailyDrafts: '미검토 초안',
  adminDailyReviews: '개설 검수 대기',
  adminDailyOpenings: '개장 보류',
  adminDailyReconciliation: '대사 실패',
  adminDailyGeneration: '생성 실패·거절',
  adminDailyProtection: '봇 보호 진입',
  adminDailyFault: '봇 장애',
  adminDailyUrgent: '즉시 중단 사유',
  adminDailyAttention: '즉시 확인 필요',
  adminDailyCount: '{count}건',
  adminDailyShared: '모든 관리자가 점검 기록을 공유합니다. 알림은 따로 확인해 주세요.',
  adminDailyCheck: '오늘 점검 완료',
  adminDailyCheckedBy: '점검한 관리자 ID',
  adminDailyReadError: '오늘의 점검 현황을 불러오지 못했습니다.',
  adminDailyWriteError: '완료 기록을 확인하지 못했습니다. 점검 현황을 새로고침해 주세요.',
  adminDailyChanged: '한국 시각으로 날짜가 바뀌었습니다. 새 점검 현황을 확인해 주세요.',
  adminOperationsIntro:
    '마감 예정·판정 대기·정산 실패 시장을 모아 보고, 시장을 눌러 처리 화면으로 갑니다. 예정 시각이 지나도 목록이 시장의 상태나 결과를 바꾸지는 않습니다.',
  // 소개 아래 고정 줄: 뒤에 '검수 대기'(adminMarketReviews)와 '이의 접수'(adminDisputes) 링크가 붙는다.
  adminOperationsOtherLists: '개설 검수와 이의 접수는 각 목록에서 봅니다.',
  adminOperationsClosing: '마감 예정',
  adminOperationsJudgements: '판정 대기·지연',
  adminOperationsFailures: '정산 실패',
  adminOperationsWithin: '마감까지',
  adminOperationsWithin24h: '24시간',
  adminOperationsWithin3d: '3일',
  adminOperationsWithin7d: '7일',
  // 마감 시각이 지났는데 아직 마감되지 않은 줄의 표시. '마감 처리 중'이 아니다: 같은 시장이 30분 뒤에는 처리
  // 멈춤에도 나온다(145-18).
  adminOperationsOverdue: '마감 시각 지남',
  adminOperationsFilterAll: '전체',
  adminOperationsFilterDelayed: '지연만',
  adminOperationsStageUnregistered: '판정 등록 전',
  adminOperationsStageAwaitingApproval: '판정 승인 대기',
  adminOperationsStageDisputeOrCorrection: '이의·정정 대기',
  adminOperationsDelayed: '판정 지연',
  adminOperationsDelayReason: '지연 사유',
  adminOperationsNextReview: '다음 검토',
  adminOperationsReviewOverdue: '갱신 대기',
  adminOperationsLongDelayReached: '장기 지연 기한 도달',
  adminOperationsNoDelayRecord: '지연 기록 없음',
  adminOperationsNoDelayRecordVersion: '이 판정 버전의 지연 기록 없음',
  adminOperationsToApprovals: '판정 승인 대기로',
  adminOperationsToDisputes: '이의 접수로',
  adminOperationsKindSettlementFailed: '정산 실패',
  adminOperationsKindStuck: '처리 멈춤',
  adminOperationsKindRecallFailed: '봇 자금 회수 실패',
  // 처리 멈춤의 단계: '처리 멈춤 · 지급 시작'으로 보인다(145-4의 네 자동 전이).
  adminOperationsStuckClose: '거래 마감',
  adminOperationsStuckConfirm: '결과 확정',
  adminOperationsStuckStart: '지급 시작',
  adminOperationsStuckComplete: '지급 완료',
  // {time}은 그 전이가 일어났어야 할 때(한국 시간)다. 30은 OPERATIONS_STUCK_AFTER_MINUTES와 같아야 한다.
  adminOperationsStuckSince: '{time}에 일어났어야 했는데 30분 넘게 그대로입니다',
  // {n}은 시도 횟수다.
  adminOperationsAttempts: '시도 {n}회',
  adminOperationsLastError: '마지막 오류',
  adminOperationsLastAttempt: '마지막 시도',
  adminOperationsLedgerHeld: '대사 보류',
  adminOperationsToLedger: '대사 보류 보기',
  adminOperationsToRecall: '회수 칸 보기',
  // 표의 마지막 칸(종류마다 시도 횟수·마지막 오류·멈춘 때·회수 사유와 연결)의 머리.
  adminOperationsColDetail: '내용',
  adminOperationsClosingEmpty: '마감 예정 시장이 없습니다.',
  adminOperationsJudgementsEmpty: '판정을 기다리는 시장이 없습니다.',
  adminOperationsFailuresEmpty: '정산 실패·처리 멈춤·회수 실패 시장이 없습니다.',
  // 정산 다시 시도(145-7, 145-14): 줄의 버튼과 대화상자의 제목이 같다(145-18). 사유는 필수이고 1~500자다.
  adminSettlementRetry: '정산 다시 시도',
  adminSettlementRetryTitle: '정산 다시 시도',
  adminSettlementRetryHint:
    '매 분 자동 재시도와 같은 검사로 지금 한 번 지급을 시도합니다. 지급액과 검사는 바꿀 수 없고, 사유와 결과가 작업 이력에 남습니다.',
  adminSettlementRetryDone: '지급을 마쳤습니다.',
  adminSettlementRetryFailed: '다시 시도했지만 지급하지 못했습니다.',
  adminSettlementRetryNotSettling: '이 시장은 이미 지급 중이 아닙니다. 목록을 다시 읽었습니다.',

  // --- admin: 작업 이력과 카테고리 변경 기록 (#145, ADR-0164; 145-5~145-7·145-10·145-12·145-13·145-16) ---
  // 시장별 작업 이력(#145 2부, ADR-0164): 관리자 상세 머리의 '작업 이력' 링크로 간다. 그 시장에 묶인 관리자 작업과
  // 승인 요청·결정, 워커의 처리('시스템', 145-6)를 오래된 것부터 한 표(시각·분류·작업·담당자·사유)에 보이고
  // 수정·중단·판정·지급·그 밖(145-5, 145-12)으로 거른다. 사유는 145-16대로 보인다: 저장된 사유, 사유를 받지 않는
  // 작업은 그 근거 줄('바뀐 항목'은 항목: 이전 → 새), 시스템 처리는 그 규칙. 정산 실패는 시도 횟수와 마지막 오류를,
  // 정산 다시 시도는 결과를 보인다(145-6, 145-7). 문구는 오너가 승인한 그대로다(145-18).
  adminMarketWorkHistory: '작업 이력',
  adminMarketWorkKindAll: '전체',
  adminMarketWorkKindEdit: '수정',
  adminMarketWorkKindPause: '중단',
  adminMarketWorkKindJudgement: '판정',
  adminMarketWorkKindSettlement: '지급',
  adminMarketWorkKindOther: '그 밖',
  adminMarketWorkColAt: '시각',
  adminMarketWorkColKind: '분류',
  adminMarketWorkColWork: '작업',
  adminMarketWorkColActor: '담당자',
  adminMarketWorkColReason: '사유',
  adminMarketWorkEmpty: '작업 이력이 없습니다.',
  adminMarketWorkDetails: '자세히',
  // 사유를 받지 않는 작업의 근거 줄(145-16).
  adminMarketWorkBasisChangedItems: '사유를 받지 않는 작업 — 바뀐 항목을 남깁니다',
  adminMarketWorkBasisActorTime: '사유를 받지 않는 작업 — 담당자와 시각만 남깁니다',
  adminMarketWorkBasisRetracted: '요청 철회 — 사유는 그 요청에 있습니다',
  // 시스템 처리의 사유 자리에 보이는 규칙(145-16 '시스템 처리는 그 규칙을 사유로 보인다'). 원장 불일치 자동 중단은
  // 일시 중단 사유의 말(pauseReasonLedgerFailure)을, 자동 취소는 저장된 문장을 그대로 쓴다.
  adminMarketWorkRuleGenerated: '이슈 근거에서 초안 자동 생성',
  adminMarketWorkRuleOpened: '예정 개장 시각',
  adminMarketWorkRuleOpenedAtOnce: '예정 개장 시각이 지남',
  adminMarketWorkRuleClosed: '거래 마감 시각',
  adminMarketWorkRuleResolved: '이의 기한이 지나고 남은 이의·정정이 없음',
  adminMarketWorkRuleSettling: '결과 확정 뒤 자동 지급',
  adminMarketWorkRuleFinalized: '모든 지급과 대사를 마침',
  // 시드 개장 예정 내림 (ADR-0210): 거래 마감 시각이 지난 시드 개장 예정 시장을 워커가 초안으로 내린다.
  adminMarketWorkRuleSeedWithdrawn: '시드 개장 예정 시장의 거래 마감 시각',
  // 정산 실패 기록: '정산 실패 기록 · 시도 {n}회 · 마지막 오류'(시도 횟수와 마지막 오류는 운영 대기열의 말).
  adminMarketWorkStep: '정산 실패 기록',
  adminMarketWorkRetrySettled: '결과: 지급 완료',
  adminMarketWorkRetryFailed: '결과: 실패',
  // 바뀐 항목의 이름 가운데 다른 화면에 없는 것.
  adminMarketWorkFieldSlug: '슬러그',
  // 담당 관리자 변경(#401)의 줄: 바뀌기 전의 담당자가 저장된 것이 아니라 승인한 관리자를 읽은 것이었을 때.
  adminMarketWorkAssignedAdminBefore: '이전 담당 관리자',
  // 바뀐 항목이 셋보다 많은 줄(초안 만들기처럼 한 번에 여러 필드를 정한 것)은 앞의 셋만 보이고 나머지를 한 펼침
  // 아래에 접는다 — 그 펼침의 말. {n}은 접힌 항목 수다.
  adminMarketWorkChangesMore: '바뀐 항목 {n}개 더 보기',
  // 작업 하나에 이름 하나(145-12의 말). 시장 이벤트의 이름은 이벤트 로그의 것을 쓴다.
  adminMarketWorkMarketCreate: '초안 만들기',
  adminMarketWorkMarketUpdate: '시장 수정',
  adminMarketWorkLiquidityUpdate: '유동성 설정',
  adminMarketWorkSupplementRequest: '규칙 보충 요청',
  adminMarketWorkSupplementApprove: '규칙 보충 승인',
  adminMarketWorkSupplementReject: '규칙 보충 반려',
  adminMarketWorkSupplementRetract: '규칙 보충 요청 철회',
  adminMarketWorkPauseDecisionRequest: '재개·조기 마감 요청',
  adminMarketWorkPauseDecisionApprove: '재개·조기 마감 승인',
  adminMarketWorkPauseDecisionReject: '재개·조기 마감 반려',
  adminMarketWorkPauseDecisionRetract: '재개·조기 마감 요청 철회',
  adminMarketWorkJudgementRequest: '판정 등록',
  adminMarketWorkJudgementApprove: '판정 승인',
  adminMarketWorkJudgementReject: '판정 반려',
  adminMarketWorkJudgementRetract: '판정 등록 철회',
  // 판정 정정(#176)의 등록·승인·반려·철회 — 정정 칸과 그 창의 말. 정정 등록의 사유 칸은 판정 등록처럼 그
  // 설명(145-16)이고, 자세히에 정정 대상 판정 버전·정정 사유·함께 등록된 수용한 이의 수(등록), 정정 사유(승인),
  // 검토 중으로 돌아간 이의 수(반려·철회)가 보인다.
  adminMarketWorkJudgementCorrectionRequest: '판정 정정 등록',
  adminMarketWorkJudgementCorrectionApprove: '판정 정정 승인',
  adminMarketWorkJudgementCorrectionReject: '판정 정정 반려',
  adminMarketWorkJudgementCorrectionRetract: '판정 정정 철회',
  adminMarketWorkCorrectionBase: '정정 대상 판정',
  adminMarketWorkReopenedDisputes: '검토 중으로 돌아간 판정 이의',
  adminMarketWorkDisputeDismiss: '이의 기각',
  adminMarketWorkDisputeAccept: '이의 수용',
  // 판정 오류 사건(#144, ADR-0165)의 네 단계 — 판정으로 분류한다(T10). 등록의 사유 칸은 그 오류 내용(145-16).
  adminMarketWorkIncidentRegister: '판정 오류 사건 등록',
  adminMarketWorkIncidentConfirm: '판정 오류 확인',
  adminMarketWorkIncidentDismiss: '판정 오류 사건 기각',
  adminMarketWorkIncidentRetract: '판정 오류 사건 철회',
  // 판정 오류 보상(#144 2부, ADR-0166)의 네 단계 — 지급으로 분류한다(T10, 145-12의 '대사 보류 복구는 지급'과
  // 같은 까닭). 기록에는 계정 수와 총액만 있고 대상 계정은 없다(ADR-0064).
  adminMarketWorkCompensationRequest: '판정 오류 보상 요청',
  adminMarketWorkCompensationApprove: '판정 오류 보상 승인',
  adminMarketWorkCompensationReject: '판정 오류 보상 반려',
  adminMarketWorkCompensationRetract: '판정 오류 보상 요청 철회',
  adminMarketWorkCompensationAccounts: '대상 계정',
  adminMarketWorkCompensationTotal: '총액',
  adminMarketWorkCompensationClosed: '탈퇴로 지급 못 함',
  adminMarketWorkCompensationPaidAccounts: '지급한 계정',
  adminMarketWorkCompensationPaidCoin: '지급한 Coin',
  adminMarketWorkCompensationUserReason: '회원에게 보일 사유',
  adminMarketWorkCompensationCount: '{n}개',
  adminMarketWorkResolveInterim: '1인 판정(이전 방식)',
  adminMarketWorkRecoveryRequest: '대사 보류 복구 요청',
  adminMarketWorkRecoveryApprove: '대사 보류 복구 승인',
  adminMarketWorkRecoveryReject: '대사 보류 복구 반려',
  adminMarketWorkRecoveryRetract: '대사 보류 복구 요청 철회',
  adminMarketWorkMarketApprove: '개설 승인',
  adminMarketWorkSemanticReview: 'Claude 검토 요청',
  adminMarketWorkMarketReject: '개설 반려',
  adminMarketWorkCancelRequest: '시장 취소 요청',
  adminMarketWorkCancelApprove: '시장 취소 승인',
  adminMarketWorkCancelReject: '시장 취소 반려',
  adminMarketWorkCancelRetract: '시장 취소 요청 철회',
  adminMarketWorkLink: '관련 시장 연결',
  adminMarketWorkUnlink: '관련 시장 연결 해제',
  adminMarketWorkRecommendation: '운영 추천 변경',
  // 관련 소식 (#82, ADR-0184 I-23): 그 밖, 담당자와 시각만.
  adminMarketWorkNewsCreate: '관련 소식 등록',
  adminMarketWorkNewsUpdate: '관련 소식 수정',
  adminMarketWorkNewsDelete: '관련 소식 삭제',
  adminMarketWorkFillClassificationRequest: '비정상 체결 분류 요청',
  adminMarketWorkFillClassificationApprove: '비정상 체결 분류 승인',
  adminMarketWorkFillClassificationReject: '비정상 체결 분류 반려',
  adminMarketWorkFillClassificationRetract: '비정상 체결 분류 요청 철회',
  adminMarketWorkProposalAdopt: '시장 제안 채택',
  adminMarketWorkProposalLink: '시장 제안 연결',
  adminMarketWorkOpenInterim: '개장(이전 방식)',
  adminMarketWorkCloseInterim: '마감(이전 방식)',
  // 카테고리 변경 기록(145-10): /admin/categories의 목록 아래, 최신순. 종류 이름 가운데 추가·이름 바꾸기·숨기기·다시
  // 보이기는 그 버튼의 말을 쓴다.
  adminCategoryChanges: '변경 기록',
  adminCategoryChangesHint:
    '카테고리의 추가·이름·순서·숨김과 자동 생성 허용·범위 설명을 최신순으로 보입니다.',
  adminCategoryChangesEmpty: '변경 기록이 없습니다.',
  adminCategoryChangeReorder: '순서 바꾸기',
  adminCategoryChangesColCategory: '카테고리',
  adminCategoryChangesColValues: '전후 값',
  adminCategoryChangeTopLevel: '상위 카테고리',
  adminCategoryChangeShownTag: '보임',
  // 자동 생성 켜기·끄기 줄의 전후 값(#407): '꺼짐 → 허용'.
  adminCategoryChangeAutoGenerationOn: '허용',
  adminCategoryChangeAutoGenerationOff: '꺼짐',

  // #466: 관리자만 보는 한국 시간 일별·주별 합계.
  adminBetaMetrics: '베타 운영 지표',
  adminBetaDay: '일별',
  adminBetaWeek: '주별',
  adminBetaDate: '기준일 (한국 시간)',
  adminBetaToday: '오늘',
  adminBetaApply: '조회',
  adminBetaPeriodHint: '주별로 보면 기준일이 속한 주의 월요일부터 집계합니다.',
  adminBetaRange: '{from}부터 {to} 직전까지 (한국 시간)',
  adminBetaError: '베타 운영 지표를 불러오지 못했습니다.',
  adminBetaLiquidity: '체결과 호가',
  adminBetaBotFill: '봇 호가 체결 수량 비율',
  adminBetaBotFillHint: '대기 중 체결된 수량 / 봇이 호가창에 올린 수량',
  adminBetaMemberSell: '회원 중도 매도 체결률',
  adminBetaMemberSellHint: '체결된 수량 / 마감 전 회원 매도 주문 수량',
  adminBetaTwoSided: '양방향 매도 호가 시간 비율',
  adminBetaTwoSidedHint:
    'YES와 NO 매도 호가가 모두 남아 있던 시간 / 관측한 거래 시간. 만료 후 정리 전인 호가도 포함해 실제로 매수할 수 있던 시간과 다를 수 있습니다.',
  adminBetaBotTwoSided: '봇 양방향 매수 호가 시간 비율',
  adminBetaBotTwoSidedHint: '봇의 YES·NO 매수 호가가 모두 있던 시간 / 관측한 거래 시간',
  adminBetaContracts: '{n}계약',
  adminBetaSeconds: '{n}초',
  adminBetaApproval: '초안 검토 요청부터 승인까지 걸린 평균 시간',
  adminBetaApprovalHint: '승인 {n}건 · 총 소요 시간 {duration}',
  adminBetaLoss: '봇 최악 손실 합계의 관측 최댓값',
  adminBetaLossHint:
    '자금을 회수하지 않은 시장의 손실 합계를 분 단위 대사 때 관측합니다. 관측 사이에는 더 큰 손실이 있었을 수 있습니다.',
  adminBetaHeld: '보유분 기준',
  adminBetaReserved: '대기 주문 포함',
  adminBetaSamples: '관측 {n}회 · 집계 누락 {missed}회',
  adminBetaMissed: '일부 시장을 확인하지 못한 시점은 최댓값에서 제외했습니다.',
  adminBetaMismatch: '새로 발견한 대사 불일치',
  adminBetaAssets: '자산 불일치',
  adminBetaCollateral: '담보 불일치',
  adminBetaSettlement: '정산 불일치',
  adminBetaReview: '확인 필요',
  adminBetaCount: '{n}건',

  // #467: 실제 운영 지표와 시험 환경의 화면 반영 지연을 구분한다.
  adminBetaUnavailable: '데이터 없음',
  adminBetaGeneration: '초안 생성과 수정',
  adminBetaSuccess: '초안 생성 성공률',
  adminBetaSuccessHint: '초안을 만든 횟수 / 생성 시도 횟수',
  adminBetaDuplicates: '초안 중복률',
  adminBetaDuplicatesHint: '중복이 감지된 시도 / 생성 시도 횟수',
  adminBetaEdits: '관리자 수정량',
  adminBetaEditedDrafts: '초안 {n}건 수정',
  adminBetaEditedItems: '내용 수정 {edits}회 · 변경 항목 누적 {items}개',
  adminBetaEditsHint:
    '기간 중 생성한 초안에서 첫 승인 전 내용 변경만 셉니다. 유동성 설정과 집계 기간 이후 수정은 제외합니다.',
  adminBetaBotQuality: '봇 호가 갱신과 재개',
  adminBetaExpiry: '오래된 호가 비율',
  adminBetaExpiryHint: '갱신 없이 만료된 호가 / 게시한 봇 호가 전체',
  adminBetaTimed: '전체 중 만료 시각이 있는 호가 {n}건',
  adminBetaProtection: '봇 보호 진입',
  adminBetaResume: '봇 재개 성공률',
  adminBetaResumeHint: '관측을 통과해 정상 확대한 건수 / 승인한 시험 공급 건수',
  adminBetaBotWindow: '기간 중 게시한 호가와 승인한 시험 공급의 결과를 집계 시점까지 반영합니다.',
  adminBetaServer: '서버 처리 지연',
  adminBetaServerHint:
    '표본의 95% 이상이 p95로 표시한 시간 안에 처리됐습니다. 14일 보관 기간을 벗어나거나 표본을 확인할 수 없으면 데이터 없음으로 표시합니다.',
  adminBetaTrade: '체결 전송 지연',
  adminBetaTradeHint: '체결 확정 신호 발행부터 구독자에게 전송할 때까지',
  adminBetaCancel: '주문 취소 지연',
  adminBetaCancelHint: '본인의 취소 요청 처리 시작부터 실제 취소를 저장할 때까지',
  adminBetaP95: 'p95 {ms}ms',
  adminBetaSampled: '표본 {count}건 · 최대 {ms}ms',
  adminBetaSynthetic: '체결 후 화면 반영 지연 · 합성 시험',
  adminBetaSyntheticHint:
    '시험 환경에서 배포용 빌드로 측정합니다. 결과는 배포할 때만 갱신됩니다. 회원 브라우저에서는 수집하지 않습니다.',
  adminBetaSyntheticCriteria:
    '현재 배포본에 포함된 결과 중 선택한 기간에 공개된 가장 최근 시험을 표시합니다. 화면별로 체결 확정부터 표시까지 20건을 측정합니다. 호가 시험까지 모두 표본 누락 없이 p95가 1초 이하여야 통과합니다.',
  adminBetaSyntheticRun: '{at} (한국 시간) · 커밋 {commit}',
  adminBetaSyntheticPassed: '시험 통과',
  adminBetaSyntheticFailed: '시험 실패',
  adminBetaMobile: '모바일',
  adminBetaDesktop: '데스크톱',
  adminBetaIncomplete: '표본이 누락됐거나 측정에 실패했습니다.',

  // --- admin: 관측 지표 (#96, ADR-0169; 오너 답 ADR-0167 95-1~95-12·96-1~96-6, 96-7~96-9) ---
  // 관측 지표(#96, ADR-0169): 관리자 메뉴의 맨 끝(기타 관리의 끝, 96-7 — ADR-0216). 첫 체결 전환·정산 후 재참여(코호트, 7×24시간)·유효
  // 토론·신고 처리 시간(발생 주)을 최근 한국 시간 주 12개마다 서비스 전체 값으로 보인다(95-5·95-6·95-7). 볼 때마다 원자료에서 다시 센다(95-8).
  // 문구는 오너가 승인한 초안 그대로다(96-9). 점수·순위·목표·보상 같은 말이 없다(95-11 — 목표치가 없다는 문장도 두지 않는다).
  adminObservationMetrics: '관측 지표',
  adminObservationIntro:
    '서비스 전체 값을 한국 시간 주(월요일 0시 시작)마다 봅니다. 볼 때마다 원자료에서 다시 셉니다. 봇과, 활동한 때 관리자였던 계정의 것은 빼고 셉니다.',
  adminObservationAsOf: '기준 시각',
  // 두 코호트 표(첫 체결 전환·정산 후 재참여) 위의 안내. 7×24시간은 OBSERVATION_WINDOW_HOURS(168)와 같아야 한다.
  adminObservationCohortNote: '최근 두 주는 관찰 기간(7×24시간)이 끝나지 않아 진행 중입니다.',
  adminObservationFirstFill: '첫 체결 전환',
  adminObservationFirstFillHint:
    '온보딩을 처음 마친 계정 가운데 그때부터 7×24시간 안에 체결한 계정의 비율. 마친 주로 묶습니다.',
  adminObservationAfterSettlement: '정산 후 재참여',
  adminObservationAfterSettlementHint:
    '지급 완료된 시장의 정산 기록이 있는 계정·시장 쌍 가운데 지급 완료부터 7×24시간 안에 어느 시장에서든 체결한 쌍의 비율. 지급 완료 주로 묶습니다.',
  adminObservationDiscussion: '유효 토론',
  adminObservationDiscussionHint: '지우거나 숨기지 않은 근거 글·댓글·대댓글. 쓴 주로 묶습니다.',
  adminObservationReportHandling: '신고 처리 시간',
  adminObservationReportHandlingHint:
    '조치·기각·계정 제한 승인 한 번이 닫은 같은 대상의 신고를 한 건으로, 가장 먼저 들어온 신고부터 닫힌 때까지의 실제 경과 시간. 접수된 주로 묶습니다. 대기는 아직 대기 중인 신고가 있는 대상의 수입니다.',
  // 표의 머리(96-9).
  adminObservationColWeek: '주',
  adminObservationColRatio: '비율',
  adminObservationColFilledOfAccounts: '체결한 계정 / 대상 계정',
  adminObservationColReturnedOfPairs: '재참여 쌍 / 대상 쌍',
  adminObservationColPostsComments: '글·댓글',
  adminObservationColAuthors: '쓴 계정',
  adminObservationColMarkets: '토론이 있는 시장',
  adminObservationColCases: '처리 건수',
  adminObservationColMedian: '중앙값',
  adminObservationColP90: '90번째 백분위',
  adminObservationColPending: '대기',
  adminObservationColStatus: '상태',
  adminObservationInProgress: '진행 중',
  adminObservationNoData: '자료 없음',
  // 분모가 0인 비율과 처리 건이 없는 주의 중앙값·90번째 백분위(ADR-0167 결정 8의 6). 비율의 '—'는 '대상 없음'으로
  // 읽힌다(aria-label·title).
  adminObservationNone: '—',
  adminObservationNoTarget: '대상 없음',
  // 유효 토론의 한 칸(96-8): '글·댓글 12 (글 3 · 댓글 9)'. 댓글은 대댓글을 함께 센다.
  adminObservationPostsComments: '글·댓글 {total} (글 {posts} · 댓글 {comments})',
  // 주 표시(96-9): '11. 23.(월) ~ 11. 29.(일)'. 올해(기준 시각의 한국 시간 해)가 아닌 주만 두 날짜에 연도를 붙인다.
  adminObservationWeekLabel: '{monday}(월) ~ {sunday}(일)',
  // 경과 시간(96-9): 분 아래는 버린다 — '2일 4시간', '3시간 5분', '12분', '1분 미만'.
  adminObservationElapsedUnderMinute: '1분 미만',
  adminObservationElapsedMinutes: '{n}분',
  adminObservationElapsedHours: '{n}시간',
  adminObservationElapsedDays: '{n}일',
  // 신고 처리 시간 표 아래, 그 수가 0보다 클 때만.
  adminObservationPendingEarlier: '보이는 주보다 앞서 접수된 대기 대상 {n}개',
  // 방문 기반 두 표(#151, ADR-0170; 오너 답 151-1·151-2, 95-12, ADR-0167 결정 8의 6·7): 네 표 뒤에 관심 등록 후
  // 재방문, 결과 조회 차례로(96-7). 관찰 기간을 시각이 아니라 한국 날짜로 센다 — 재방문은 첫 등록한 다음 날부터
  // 이레(D+1~D+7), 결과 조회는 판정 버전 1을 공개한 날과 그 뒤 이레(D~D+7). 문구는 오너가 승인한 초안 그대로다
  // (151-6). 출석·연속·보상 같은 말이 없다.
  adminObservationRevisit: '관심 등록 후 재방문',
  adminObservationRevisitHint:
    '계정·시장 쌍의 첫 관심 등록 가운데 등록한 다음 날부터 이레(한국 날짜) 안에 그 시장 상세를 다시 연 쌍의 비율. 첫 등록한 주로 묶습니다.',
  adminObservationResultView: '결과 조회',
  adminObservationResultViewHint:
    '그 시장에서 체결한 적이 있는 계정·시장 쌍 가운데 잠정 결과를 처음 공개한 날과 그 뒤 이레(한국 날짜) 안에 그 시장 상세를 연 쌍의 비율. 처음 공개한 주로 묶습니다.',
  adminObservationColRevisitedOfPairs: '재방문 쌍 / 대상 쌍',
  adminObservationColViewedOfPairs: '조회한 쌍 / 대상 쌍',
  // 두 방문 기반 표 아래의 안내(151-6). #96 두 표의 코호트 안내(adminObservationCohortNote)는 그대로 둔다(96-9).
  adminObservationVisitCohortNote:
    '최근 두 주는 관찰 기간(한국 날짜)이 끝나지 않아 진행 중입니다. 방문 기록을 모으기 전이거나 보존기간이 지나 지운 날이 관찰 기간에 걸린 주는 자료 없음입니다.',

  // --- reconciliation (#93) ---
  reconciliationTitle: '장부 대사와 복구',
  reconciliationIntro:
    '대사 결과와 거래·지급 보류를 확인합니다. 대사가 통과해도 보류는 유지되며, 다른 관리자의 복구 승인이 필요합니다.',
  reconciliationHolds: '복구 보류',
  reconciliationActiveOnly: '승인을 기다리는 보류',
  reconciliationAllHolds: '복구된 보류 포함',
  reconciliationNoHolds: '복구 보류가 없습니다.',
  reconciliationResults: '최근 대사 결과',
  reconciliationNoResults: '아직 대사 결과가 없습니다.',
  reconciliationOldFailures: '감사 실패 기록',
  reconciliationMarket: '시장 담보·계약',
  reconciliationAccount: '계정 원장·잠금',
  reconciliationSupply: 'Coin 총량',
  reconciliationManual: '직접 실행',
  reconciliationScheduled: '정기 실행',
  reconciliationRecovery: '복구 승인 확인',
  reconciliationPassed: '통과',
  reconciliationFailed: '불일치',
  reconciliationNotChecked: '재대사 필요',
  reconciliationHeld: '복구 승인 대기',
  reconciliationRecovered: '복구 완료',
  reconciliationStartedAt: '보류 시작',
  reconciliationRecoveredAt: '복구 시각',
  reconciliationExpected: '기준값',
  reconciliationActual: '확인값',
  reconciliationTarget: '대상',
  reconciliationTargetId: '대상 ID',
  reconciliationUser: '회원 계정',
  reconciliationLedgerAccount: '원장 계정',
  reconciliationRun: '대사 실행',
  reconciliationRerun: '다시 대사',
  reconciliationRunBody:
    '선택한 대상을 지금 확인합니다. 시장·계정 불일치가 있으면 거래 또는 지급 보류가 생길 수 있습니다. Coin을 고치거나 기존 보류를 해제하지 않습니다.',
  reconciliationRan: '대사 결과를 기록했습니다.',
  reconciliationInvalidTarget: '대상에 맞는 ID를 입력해 주세요.',
  reconciliationMarketIdHint: '시장 ID를 입력해 주세요.',
  reconciliationUserIdHint: '회원 계정 ID를 입력해 주세요.',
  reconciliationAccountIdHint: '원장 계정의 숫자 ID를 입력해 주세요.',
  reconciliationRequest: '복구 요청',
  reconciliationRequestBody:
    '최근 대사를 통과한 대상의 복구를 요청합니다. 요청하지 않은 다른 관리자가 승인할 때 다시 대사하고, 통과한 경우에만 보류를 해제합니다.',
  reconciliationApprove: '복구 승인',
  reconciliationApproveBody:
    '대상을 다시 대사한 뒤 보류를 해제합니다. 마감된 시장에 남은 주문은 만료로 끝내고 잠금을 반환합니다. 시장의 현재 상태와 확정 결과는 바꾸지 않습니다.',
  reconciliationReject: '복구 반려',
  reconciliationRejectBody: '이 요청을 반려합니다. 보류는 유지됩니다.',
  reconciliationRetract: '복구 요청 철회',
  reconciliationRetractBody: '내가 낸 복구 요청을 철회합니다. 보류는 유지됩니다.',
  reconciliationSaved: '복구 요청의 처리 결과를 기록했습니다.',
  reconciliationReason: '운영 사유',
  reconciliationReasonHint: '관리자만 보는 기록입니다. 1~500자로 적어 주세요.',
  reconciliationNeedPass: '다시 대사해 통과한 뒤 복구를 요청할 수 있습니다.',
  // 보류가 생겨도 일시 중단의 사유는 그대로라, 사건 선공개로 멈춘 시장의 복구는 조기 마감만이다(ADR-0223).
  reconciliationPausePath:
    '거래 일시 중단 시장은 시장 상세에서 재개 또는 조기 마감(사건 선공개로 멈춘 시장은 조기 마감만)을 요청합니다. 다른 관리자의 승인 때 대사와 복구를 함께 확인합니다.',
  reconciliationPauseGuide:
    '담보·원장 불일치로 보류된 시장은 대사를 통과해야 재개 또는 조기 마감(사건 선공개로 멈춘 시장은 조기 마감만)을 승인할 수 있습니다. 감사 화면에서 보류와 대사 결과를 확인하고 다시 대사할 수 있습니다.',
  reconciliationOpenMarket: '시장 상세에서 복구',
  reconciliationOpenUser: '회원 관리 보기',
  reconciliationAccountHoldHint: '새 주문만 보류합니다. 기존 주문의 취소와 정산 지급은 계속됩니다.',
  reconciliationMarketHoldHint:
    '이 시장의 주문 잠금과 지급이 복구 승인을 기다립니다. 마감과 판정은 예정된 흐름을 따릅니다.',
  reconciliationPendingRequest: '승인을 기다리는 복구 요청',
  reconciliationRequests: '복구 요청 기록',
  reconciliationOwnRequest: '내 요청은 승인·반려할 수 없습니다. 다른 관리자가 결정합니다.',
  reconciliationStale: '대사 또는 보류가 바뀌었습니다. 최신 결과를 확인한 뒤 다시 요청해 주세요.',
  reconciliationNotPassed: '대사에서 불일치가 남아 복구할 수 없습니다.',
  reconciliationNotFound: '이 보류 또는 복구 요청을 찾을 수 없습니다.',
  reconciliationChanged: '열었던 요청이 바뀌었습니다. 창을 닫고 최신 요청을 확인해 주세요.',
  reconciliationFindingBalanceMissing: '잔고 행 누락',
  reconciliationFindingAccountBalance: '잔고와 원장 합',
  reconciliationFindingLedgerCopy: '원장 합 사본',
  reconciliationFindingCoinLock: 'Coin 잠금과 대기 주문',
  reconciliationFindingNegativeCoin: '음수 잔고',
  reconciliationFindingContractLock: '계약 잠금과 대기 매도',
  reconciliationFindingMakerMissing: '마켓메이커 자금 계정 누락',
  reconciliationFindingMakerRecall: '마켓메이커 회수 기록과 잔고',
  reconciliationFindingRetiredPosition: '정산된 보유의 수량·원가·잠금',
  reconciliationFindingClosedHolder: '탈퇴한 계정의 계약 보유',
  reconciliationFindingEmptyCost: '수량이 0인 계약의 남은 취득 원가',
  reconciliationFindingSettlement: '정산 기록과 지급',
  reconciliationFindingPairSupply: 'YES·NO 계약 수량',
  reconciliationFindingCollateral: '계약 수량과 담보',
  reconciliationFindingUnexpectedSettlement: '정산 전의 지급 기록',
  reconciliationFindingPairLedger: '계약 발행·소각과 담보 원장',
  reconciliationFindingUnmatchedPayout: '정산 기록과 연결되지 않은 지급',
  reconciliationPostCloseFill: '거래 마감 후 체결',
  reconciliationDuplicatePayout: '중복 지급',
  reconciliationDuplicateStrategy: '마켓메이커 전략 중복 실행',
  reconciliationFindingSettledOrders: '지급 완료 시장의 대기 주문',
  reconciliationFindingAccountMissing: '사용자 원장 계정 누락',
  reconciliationFindingSupplyBalance: '발행·소멸과 전체 잔고',
  reconciliationFindingSupplyCopy: '발행·소멸과 원장 합 사본',
  reconciliationCorrectionTitle: 'Coin 보정',
  reconciliationCorrectionIntro:
    '대사에서 확인한 차이와 보정안을 검토합니다. 다른 관리자가 같은 근거를 다시 확인한 뒤 승인하며, 보정 후에도 보류 해제는 별도 복구 승인을 거칩니다.',
  reconciliationCorrectionRequests: '보정 요청',
  reconciliationCorrectionPendingOnly: '승인을 기다리는 요청',
  reconciliationCorrectionAll: '처리된 요청 포함',
  reconciliationCorrectionEmpty: '보정 요청이 없습니다.',
  reconciliationCorrectionPreview: '보정안 확인',
  reconciliationCorrectionRequest: '보정 요청',
  reconciliationCorrectionRequestBody:
    '확인한 대사 근거와 금액으로 보정을 요청합니다. 회원에게 보일 사유와 관리자만 볼 사유를 각각 적어 주세요.',
  reconciliationCorrectionApprove: '보정 승인',
  reconciliationCorrectionApproveBody:
    '요청의 대상·금액·사유를 확인합니다. 승인할 때 근거를 다시 검사하며, 근거가 바뀌거나 필요한 금고 잔액이 부족하면 지급하지 않습니다.',
  reconciliationCorrectionReject: '보정 반려',
  reconciliationCorrectionRejectBody:
    '이 보정 요청을 반려합니다. Coin과 보류 상태는 바뀌지 않습니다.',
  reconciliationCorrectionRetract: '보정 요청 철회',
  reconciliationCorrectionRetractBody:
    '내가 낸 보정 요청을 철회합니다. Coin과 보류 상태는 바뀌지 않습니다.',
  reconciliationCorrectionPending: '보정 승인 대기',
  reconciliationCorrectionApproved: '보정 완료',
  reconciliationCorrectionRejected: '보정 반려됨',
  reconciliationCorrectionRetracted: '보정 요청 철회됨',
  reconciliationCorrectionAmount: '보정액',
  reconciliationCorrectionUserReason: '회원에게 보일 사유',
  reconciliationCorrectionUserReasonHint:
    '보정이 완료되면 해당 회원의 지갑에 표시합니다. 관리자 신원이나 내부 처리 내용을 넣지 마세요.',
  reconciliationCorrectionInternalReason: '내부 사유',
  reconciliationCorrectionInternalReasonHint:
    '관리자만 보는 사유입니다. 회원에게는 표시하지 않습니다.',
  reconciliationCorrectionTreasuryWait:
    '금고 잔액이 부족해 보정하지 않았습니다. 요청은 승인 대기로 남으며, 필요한 잔액이 마련된 뒤 다시 승인할 수 있습니다.',
  reconciliationCorrectionStale:
    '요청 이후 대사 근거나 잔액이 바뀌었습니다. 새로 대사한 뒤 보정안을 다시 확인해 주세요.',
  reconciliationCorrectionNotEligible: '이 대사 결과로 처리할 수 있는 보정안이 없습니다.',
  reconciliationCorrectionChanged:
    '열었던 보정 요청이 바뀌었습니다. 창을 닫고 최신 요청을 확인해 주세요.',
  reconciliationCorrectionNotFound: '이 보정 요청을 찾을 수 없습니다.',
  reconciliationCorrectionSaved: '보정 요청의 처리 결과를 기록했습니다.',
  reconciliationCorrectionSeparateRecovery:
    '보정이 완료되어도 거래·지급 보류는 자동으로 풀리지 않습니다. 최신 대사를 확인한 뒤 복구를 요청해 주세요.',
  reconciliationCorrectionHistoryTitle: 'Coin 보정 내역',
  reconciliationCorrectionHistoryEmpty: '완료된 Coin 보정 내역이 없습니다.',
  reconciliationCorrectionRestore: '잔고 복원',
  reconciliationCorrectionReplenish: '원장 보충',
  reconciliationCorrectionFund: '담보 보충',
  reconciliationCorrectionReturn: '담보 반환',
  reconciliationCorrectionRestoreHint: '기존 원장 기준에 맞춰 부족한 실제 잔고만 복원합니다.',
  reconciliationCorrectionReplenishHint:
    '이미 있는 실제 잔고에 맞춰 원장을 보충합니다. 이 보정으로 실제 잔고가 늘지는 않습니다.',
  reconciliationCorrectionFundHint: '금고에서 시장 담보로 옮깁니다.',
  reconciliationCorrectionReturnHint:
    '초과 담보를 금고로 돌려보냅니다. 사용자 잔고를 줄이거나 지급한 Coin을 회수하지 않습니다.',
  reconciliationCorrectionBalance: '실제 잔고',
  reconciliationCorrectionLedger: '원장 기준',
  reconciliationCorrectionBalanceDelta: '실제 잔고 변화',
  reconciliationCorrectionNoBalanceChange: '실제 잔고 변화 없음',
  reconciliationCorrectionBalanceAfter: '보정 뒤 잔고',
  reconciliationCorrectionBasis: '대사 근거',
  reconciliationCorrectionLedgerAmountHint:
    '표시 금액은 장부에 반영된 보정액입니다. 실제 잔고가 늘어난 금액과 다를 수 있습니다.',
  auditKindMarketReconciliation: '시장 담보·계약 대사 불일치',
  auditKindAccountReconciliation: '계정 원장·잠금 대사 불일치',
  auditKindSupplyReconciliation: 'Coin 총량 대사 불일치',

  // --- generic ---
  errUnknown: '문제가 발생했습니다. 잠시 후 다시 시도해 주세요.',
  errNetwork: '서버에 연결할 수 없습니다.',
  errProfileLoad: '내 정보를 불러오지 못했습니다.',
  errUnauthenticated: '로그인이 필요합니다.',
  retry: '다시 시도',
  // 막아 둔 기능(유료 충전·결제·쿠폰, ADR-0049)의 요청이 거절됐을 때. 기능 이름을 말하지 않는다
  // (오너 결정 2026-10-13).
  unavailable: '이용할 수 없습니다.',
  marketConflictTitle: '시장 이해충돌',
  marketConflictPolicy:
    '관리자는 거래할 수 없습니다. 체결 이력이 있거나 이해충돌을 신고한 시장에서는 판정·정정 등록과 승인, 이의 기각·인용을 할 수 없습니다.',
  marketConflictNone: '현재 확인된 이해충돌이 없습니다.',
  marketConflictFill: '이 시장의 체결 이력으로 이해충돌 대상입니다.',
  marketConflictDeclared: '이 시장의 이해충돌을 신고했습니다.',
  marketConflictDeclare: '이해충돌 신고',
  marketConflictDeclareHint:
    '본인의 이해충돌 사유를 남깁니다. 신고는 수정·철회할 수 없으며, 본인이 등록한 승인 대기 중 판정·정정은 즉시 철회됩니다. 연결된 인용 이의는 검토 중으로 돌아갑니다.',
  marketConflictReason: '이해충돌 사유',
  marketConflictReasonHint: '관리자에게만 보이는 사유를 1~500자로 입력해 주세요.',
  marketConflictDeclaredDone: '이해충돌을 신고했습니다.',
  marketConflictDeclarations: '이해충돌 신고 기록',
  marketConflictEmpty: '신고 기록이 없습니다.',
  marketConflictConfirm: '이 시장의 판정과 이의 처리에 영향을 줄 이해충돌이 없음을 확인합니다.',
  marketConflictConfirmRequired: '이해충돌이 없음을 확인해 주세요.',
  marketConflictRefused:
    '이 시장의 이해충돌 대상이므로 판정·정정 등록과 승인, 이의 기각·인용을 할 수 없습니다.',
  marketConflictNoDecider: '이 시장에서 이해충돌이 없는 다른 승인자가 필요합니다.',
  marketConflictAlreadyDeclared: '이미 이해충돌을 신고했습니다.',
  adminGrantTradeEffects: '거래 이력과 대기 주문',
  adminGrantFilledMarkets: '체결 이력이 있는 시장',
  adminGrantLiveOrders: '살아 있는 주문',
  adminGrantCancelledOrders: '취소한 주문',
  adminGrantHeldOrders: '원장 장애로 취소를 보류할 주문',
  adminGrantTradeNotice:
    '권한을 부여하면 대기 주문을 취소합니다. 원장 장애 시장의 주문은 복구까지 보류합니다. 보유 계약과 지급은 유지되며, 체결 이력이 있는 시장은 자동으로 이해충돌 대상이 됩니다.',
  adminGrantPreviewNotice: '현재 조회 결과입니다. 권한 부여 시점에 다시 확인합니다.',
  adminRevokeTradeNotice:
    '관리자 권한을 회수한 뒤 생성된 시장에서만 새 주문을 낼 수 있습니다. 기존 보유 계약과 지급은 유지됩니다.',
  adminRoleRevokedOrder: '관리자 권한이 회수된 뒤 생성된 시장에서만 주문할 수 있습니다.',
  errTransactionBusy: '처리 중입니다. 잠시 뒤 다시 시도해 주세요.',
  judgingPrinciple: '판정은 규칙의 출처와 증거로 하며 시장가격이나 다수 의견으로 정하지 않습니다.',
  judgingCurrentStatus: '현재 상태',
  judgingNoVersion: '아직 공개된 판정이 없습니다.',
  judgingLegacyNoGrounds: '별도 판정 근거 기록이 없습니다.',
  judgingCancelledNoJudgement: '취소된 시장은 판정하지 않습니다.',
  judgingCurrentVersion: '현재 판정',
  judgingPastVersion: '이전 판정',
  judgingOperator: '운영자',
  judgingResult: '판정 결과',
  judgingSource: '판정 출처',
  judgingPrimarySource: '1차 출처',
  judgingFallbackSource: '대체 출처',
  judgingNoSource: '지정 출처 없음',
  judgingFallbackReason: '대체 출처를 사용한 사유',
  judgingVoidReason: '무효 사유',
  judgingCorrectionReason: '정정 사유',
  judgingEvidence: '증거 링크',
  judgingCollectedAt: '증거 수집 시각',
  judgingDescription: '확인 내용',
  judgingPublishedAt: '잠정 결과 공개 시각',
  judgingDisputeDeadline: '이의 접수 기한',
  judgingRuleVersion: '적용 규칙 버전',
  judgingNoRuleVersion: '별도 규칙 버전 없음',
  judgingResolvedAt: '결과 확정 시각',
  judgingSettledAt: '지급 완료 시각',
  judgingPayoutDelayed: '지급 지연',
  judgingPayoutDelayedHint:
    '지급 확인 과정이 끝나지 않아 지급이 지연되고 있습니다. 확인이 끝나면 지급을 이어갑니다.',
  judgingCancelled: '시장 취소',
  judgingCancelledAt: '취소 시각',
  judgingDisputes: '이의 처리 기록',
  judgingDisputeCount: '접수된 이의',
  judgingDisputeEmpty: '접수된 이의가 없습니다.',
  judgingDisputePending: '검토 중',
  judgingDisputeDismissed: '기각',
  judgingDisputeAccepted: '수용',
  judgingDisputeRetracted: '철회',
  judgingDisputeCorrected: '정정으로 종결',
  judgingDecisionReasons: '이의 처리 사유',
  judgingPauseHistory: '거래 일시 중단 기록',
  judgingPausedAt: '중단 시각',
  judgingPauseReason: '중단 사유',
  judgingPauseNote: '중단 설명',
  judgingPauseUpdate: '중단 안내',
  judgingResultPublishedAt: '결과 공개 시각',
  judgingPauseReview: '중단 검토 결과',
  judgingResumedAt: '거래 재개 시각',
  judgingEarlyClosedAt: '조기 마감 시각',
  judgingClosedAt: '거래 마감 시각',
  judgingStillPaused: '거래 일시 중단 중',
  judgingDelayHistory: '판정 지연 기록',
  judgingCurrentDelay: '최신 지연 기록',
  judgingPreviousDelay: '이전 지연 기록',
  judgingNextReviewAt: '다음 검토 시각',
  // 판정 정정(#144, ADR-0165; 144-5, #173 13항): 확인된 판정 오류 사건 — 정정된 결과, 원래 결과(그 판정 버전),
  // 144-5의 사실, 오류 내용·근거·수집 시각, 확인 시각. 등록·검토한 관리자와 검토 사유는 없다.
  judgingCorrection: '판정 정정',
  judgingCorrectedResult: '정정된 결과',
  judgingOriginalResult: '원래 결과',
  judgingCorrectionNoClawback: '원래 결과로 지급했고, 지급한 Coin은 회수하지 않습니다.',
  judgingCorrectionDescription: '오류 내용',
  judgingCorrectionConfirmedAt: '오류 확인 시각',
  // 판정 정정의 보상(#144 2부, ADR-0166; 144-6·144-15): 대상 계정 수·지급한 Coin 총액·상태만. 계정·닉네임과
  // 개별 금액은 없다. 탈퇴로 지급하지 못한 대상이 있으면 대상 수 중 지급한 수를 따로 센다. {coin}은 총액
  // ('100 Coin').
  judgingCompensation: '보상',
  judgingCompensationPreparing: '보상 준비 중',
  judgingCompensationNone: '보상 대상 없음',
  judgingCompensationPending: '승인 대기 · 대상 계정 {n}개',
  judgingCompensationPaid: '지급 완료 · 대상 계정 {n}개 · 총 {coin}',
  judgingCompensationPaidPartly: '지급 완료 · 대상 계정 {n}개 중 {m}개 지급 · 총 {coin}',
  // 144-9: 결과 확정 뒤 시장의 판정 기록에 한 줄. 주소는 사업자 정보의 고객센터 이메일이다(appealGuidance처럼).
  judgingPostPayoutReport: '결과 확정 뒤의 판정 오류는 고객센터 이메일({{email}})로 알려 주세요.',
  // 357-4 (ADR-0196): 거래 중 시장의 판정 기록에 한 줄. 오너가 본 문장에 144-9의 줄처럼 고객센터 주소를 붙였다
  // (ADR-0200). 처리 시간·결과·일시 중단을 약속하지 않는다.
  judgingEarlyResultReport:
    '판정할 사건의 결과가 예정보다 먼저 알려진 것을 보면 고객센터 이메일({{email}})로 알려 주세요.',
  adminTradingAnomalies: '거래 패턴 검토',
  anomalyPurpose:
    '반복 체결과 짧은 시간의 매수·매도 왕복을 검토할 근거입니다. 이 목록만으로 비정상 거래를 확정하지 않으며, 거래 제외나 계정 조치는 별도 검토와 승인이 필요합니다.',
  anomalyMarketFilter: '시장 ID로 좁히기',
  anomalyMarketFilterHint: '비워 두면 모든 시장을 조회합니다.',
  anomalyInvalidMarket: '올바른 시장 ID를 입력해 주세요.',
  anomalyApplyFilter: '조회 범위 적용',
  anomalyRecalculate: '다시 계산',
  anomalyAsOf: '조회 기준 시각',
  anomalyRange: '체결 조회 범위',
  anomalySnapshotHint:
    '이 결과의 기준 시각과 설정은 고정되어 있습니다. 새 체결이나 설정 변경을 반영하려면 다시 계산하세요.',
  anomalyPair: '두 사람 사이의 반복 체결',
  anomalyRoundTrip: '같은 계약의 매수·매도 왕복',
  anomalyPairHint:
    '한 시장에서 같은 두 사람 사이의 체결을 방향과 관계없이 셉니다. 운영 마켓메이커와의 반복 체결만으로는 이 항목에 오르지 않습니다.',
  anomalyRoundTripHint:
    '같은 사람·시장·계약에서 먼저 체결한 수량부터 반대 방향 체결과 연결합니다. 서로 다른 원 체결 ID의 쌍을 한 번씩 세므로 주문 분할에 따라 횟수가 달라질 수 있습니다. 운영 마켓메이커와 체결한 사람의 왕복도 포함됩니다.',
  anomalyReady: '계산 가능',
  anomalyUndecided: '설정 미정으로 계산하지 않음',
  anomalyInvalid: '설정 조합을 확인해야 계산 가능',
  anomalyInvalidHint:
    '시간 구간은 조회 기간보다 길 수 없으며, 조회 가능한 시각 범위 안이어야 합니다.',
  anomalyCountSetting: '최소 횟수',
  anomalyWindowSetting: '시간 구간(초)',
  anomalyLookbackSetting: '조회 기간(초)',
  anomalyUnset: '미정',
  anomalyScanned: '확인한 원 체결 수',
  anomalyPartial: '일부 근거만 확인한 결과',
  anomalyPartialHint:
    '조회 상한에 닿아 앞선 체결이나 일부 후보가 빠졌습니다. 이 결과에 없다는 이유로 해당 거래가 없다고 판단하지 마세요. 시장 ID로 범위를 좁혀 다시 확인할 수 있습니다.',
  anomalyEmpty: '설정된 범위에서 해당 패턴이 발견되지 않았습니다.',
  anomalyPartialEmpty:
    '확인한 일부 근거에서는 표시할 후보가 없습니다. 전체 범위를 확인한 결과가 아닙니다.',
  anomalyUnavailableEmpty: '계산 가능한 항목이 없습니다. 출시 설정을 확인해 주세요.',
  anomalyObserved: '확인된 후보 수',
  anomalyCandidateCount: '구간 내 횟수',
  anomalyMatchedQuantity: '연결된 계약 수량',
  anomalyCandidateRange: '해당 구간의 첫·마지막 체결',
  anomalyEvidence: '체결 근거 보기',
  anomalyEvidencePartial: '이 후보의 근거도 일부만 표시합니다.',
  anomalyFirstLeg: '첫 체결 측',
  anomalySecondLeg: '상대 체결 측',
  anomalyFillId: '체결 ID',
  anomalyOrderId: '주문 ID',
  anomalyPrice: '체결 가격(Coin)',
  anomalyQuantity: '원 체결 수량',
  anomalyMore: '같은 결과에서 더 보기',
  anomalyRefreshFailed: '다시 계산하지 못했습니다. 아래에는 이전 기준 시각의 결과를 유지합니다.',

  // --- admin: 가입 허용 목록 (#330, ADR-0174; 오너 답 330-1~330-12) ---
  // 폐쇄 테스트 동안 미리 넣은 번호만 본인확인을 마친다(133-7). 목록이 비어 있지 않으면 적용한다(330-3).
  // 넣기·빼기는 관리자 한 명이 사유를 남기고(330-1), 비우기(공개 출시)는 다른 관리자가 승인한다(330-2).
  // 번호는 키 있는 해시로만 두어 화면에는 항목 id와 넣은 시각만 보인다(330-8). 메모는 없다(330-10).
  adminSignupAllowlist: '가입 허용 목록',
  adminSignupAllowlistIntro:
    '폐쇄 테스트 기간에는 이 목록에 넣은 휴대전화 번호로만 본인확인을 마치고 가입할 수 있습니다. 이메일 가입과 소셜 가입 모두 같습니다.',
  adminSignupAllowlistRuleApplies:
    '목록이 비어 있지 않으면 적용합니다. 목록이 비어 있으면 누구나 가입할 수 있습니다.',
  adminSignupAllowlistRuleHash:
    '번호는 키 있는 해시로만 저장합니다(키 없이는 번호로 되돌릴 수 없습니다). 그래서 이 화면에는 항목 id와 넣은 시각만 보입니다.',
  adminSignupAllowlistRuleWrites:
    '넣기와 빼기는 관리자 한 명이 사유를 남기고 합니다. 이미 가입한 회원은 번호를 빼도 그대로입니다.',
  adminSignupAllowlistRuleClear:
    '마지막 번호는 빼기로 뺄 수 없습니다. 공개 출시 때 목록을 비우려면 다른 관리자의 승인이 필요하고, 승인하면 모든 번호가 지워집니다.',
  adminSignupAllowlistOn: '적용 중',
  adminSignupAllowlistOff: '적용 안 함(누구나 가입)',
  adminSignupAllowlistCount: '목록의 번호',
  adminSignupAllowlistOutside: '목록 밖 번호로 본인확인한 계정',
  adminSignupAllowlistOutsideMembers: '회원',
  adminSignupAllowlistOutsideAdmins: '관리자',
  // #149 점검과 재초기화 뒤 차례(330-9): 관리자 외에 0인지 확인한 뒤 테스터에게 알린다.
  adminSignupAllowlistOutsideHint:
    '테스터에게 주소를 알리기 전에 회원 수가 0인지 확인하세요. 0이 아니면 재초기화를 다시 돌립니다(docs/RESET.md).',
  adminSignupAllowlistAddTitle: '번호 넣기',
  adminSignupAllowlistPhones: '휴대전화 번호(한 줄에 하나)',
  adminSignupAllowlistPhonesHint:
    '010-1234-5678처럼 하이픈이나 공백이 있어도 됩니다. 한 줄이라도 번호가 아니면 아무것도 넣지 않습니다.',
  adminSignupAllowlistBadLines: '휴대전화 번호가 아닌 줄이 있습니다. 줄 번호:',
  adminSignupAllowlistNoPhones: '넣을 번호를 한 줄에 하나씩 입력해 주세요.',
  adminSignupAllowlistAdd: '넣기',
  adminSignupAllowlistAdded: '번호를 넣었습니다',
  adminSignupAllowlistSkipped: '이미 있던 번호',
  adminSignupAllowlistRemoveTitle: '번호 빼기',
  adminSignupAllowlistPhone: '휴대전화 번호',
  adminSignupAllowlistRemove: '빼기',
  adminSignupAllowlistRemoved: '번호를 뺐습니다.',
  adminSignupAllowlistReason: '사유',
  adminSignupAllowlistReasonHint: '관리자 작업 기록에 작업자·시각과 함께 남습니다.',
  errSignupAllowlistReason: '사유를 1~500자로 입력해 주세요.',
  errSignupAllowlistPhone: '휴대전화 번호(01X)를 입력해 주세요.',
  errSignupAllowlistNotFound: '목록에 없는 번호입니다.',
  errSignupAllowlistClearNotFound: '비우기 요청을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.',
  errSignupAllowlistLastEntry:
    '마지막 번호는 뺄 수 없습니다. 목록을 비우려면 아래에서 비우기를 요청하세요.',
  errSignupAllowlistEmpty: '목록이 비어 있어 비울 것이 없습니다.',
  errSignupAllowlistClearPending: '결정을 기다리는 비우기 요청이 이미 있습니다.',
  errSignupAllowlistNoDecider: '승인할 다른 관리자가 없어 요청할 수 없습니다.',
  adminSignupAllowlistClearTitle: '목록 비우기(공개 출시)',
  adminSignupAllowlistClearIntro:
    '비우면 누구나 가입할 수 있습니다. 한 관리자가 요청하고 다른 관리자가 승인하면 그때 모든 번호가 지워집니다.',
  adminSignupAllowlistConfirmation: '확인 문구',
  adminSignupAllowlistConfirmationHint: "'목록 비우기'를 그대로 입력하세요.",
  errSignupAllowlistConfirmation: "'목록 비우기'를 그대로 입력해 주세요.",
  adminSignupAllowlistClearRequest: '비우기 요청',
  adminSignupAllowlistClearRequested: '비우기를 요청했습니다. 다른 관리자의 승인을 기다립니다.',
  adminSignupAllowlistClearPending: '승인을 기다리는 비우기 요청',
  adminSignupAllowlistClearRequester: '요청한 관리자',
  adminSignupAllowlistClearRequestReason: '요청 사유',
  adminSignupAllowlistClearOwn: '내가 한 요청입니다. 다른 관리자만 승인하거나 반려할 수 있습니다.',
  adminSignupAllowlistDecisionReason: '결정 사유',
  adminSignupAllowlistApprove: '승인하고 목록 비우기',
  adminSignupAllowlistReject: '반려',
  adminSignupAllowlistRetract: '요청 철회',
  adminSignupAllowlistApproved: '목록을 비웠습니다. 이제 누구나 가입할 수 있습니다.',
  adminSignupAllowlistRejected: '비우기 요청을 반려했습니다.',
  adminSignupAllowlistRetracted: '비우기 요청을 철회했습니다.',
  adminSignupAllowlistEntries: '항목',
  adminSignupAllowlistEntriesEmpty: '목록이 비어 있습니다. 지금은 누구나 가입할 수 있습니다.',
  adminSignupAllowlistAddedAt: '넣은 시각',

  // --- admin: 시드 시장 일괄 개장 (ADR-0213; 오너 요청·답 2026-12-08; ADR-0227) ---
  // 시드 시장을 여는 화면(/admin/markets/seed-opening). 대상은 시드가 넣은 그대로의 초안(ADR-0227,
  // M15-D15: 앞으로의 시드·재초기화는 시드 시장을 초안으로 넣고 1인 승인을 거쳐야 보이게 한다)과,
  // 그 전의 시드가 검수 없이 공개한 개장 예정 시장(ADR-0210)이다. 오너의 "Make feasible markets be
  // opened"·"Open as many as possible"과 답 "Bulk admin tool": 일괄 준비(시장마다 한 트랜잭션 —
  // 개장 예정 시장은 초안으로 되돌리기 → 예정 개장 시각 → 유동성 설정 버전 1 → 검수 제출)와,
  // 체크리스트를 한 번 확인하는 일괄 승인. 둘 다 관리자 한 명이 해도 된다 — 시장 공개 검수는 1인
  // 승인이고(ADR-0219, M15-D40) 이 화면의 두 관리자 차례는 없앴다(ADR-0227). 시드 초안은 기존 개설
  // 항목만으로 승인하고, 담당 관리자는 승인한 관리자로 채운다(M15-D40). 시장마다 검수 요청·결정·검수
  // 기록이 따로 남고, 승인은 시장 하나의 승인과 같은 길이라 예정 개장 시각이 지난 시장은 승인하는
  // 즉시 열린다. 25개씩 나누어 보낸다(I-1). 메뉴에는 없고 시장 목록과 시드 개장 예정 시장의 검수
  // 안내에서 들어온다(I-7).
  adminSeedOpening: '시드 시장 일괄 개장',
  adminSeedOpeningIntro:
    '시드 시장을 한 번에 엽니다. 대상은 시드가 넣은 그대로의 초안(ADR-0227)과, 그 전의 시드가 검수 없이 공개한 개장 예정 시장(ADR-0210)입니다. 대상 시장에 예정 개장 시각과 유동성 설정을 넣어 검수 제출하고(개장 예정 시장은 먼저 초안으로 되돌립니다), 한 번에 승인합니다. 시장마다 검수 기록이 따로 남습니다(ADR-0213).',
  adminSeedOpeningRuleOneAdmin:
    '준비와 승인은 관리자 한 명이 해도 됩니다. 승인 기록은 시장마다 따로 남고, 담당 관리자가 없는 시장은 승인한 관리자가 담당 관리자가 됩니다.',
  adminSeedOpeningRuleOneWay:
    '준비한 시장은 승인될 때까지 공개 화면에서 보이지 않습니다. 준비한 뒤 되돌리거나 고친 시장은 이 화면으로 돌아오지 않고 시장 하나의 검수로 엽니다.',
  adminSeedOpeningRuleChunks:
    '25개씩 나누어 한 요청으로 보냅니다. 멈추면 보내던 요청까지만 처리되고, 이어서 보내면 남은 시장부터 처리합니다.',
  // 보내는 동안 화면을 떠나려 할 때(앱의 링크·뒤로·앞으로는 이 문구로, 닫기·새로 고침은 브라우저의 창으로 묻는다,
  // useLeaveGuard): 떠나면 보내던 요청까지만 처리하고 멈추며, 보낸 결과와 이어서 보내기는 화면과 함께 사라진다.
  adminSeedOpeningLeaveConfirm:
    '보내는 중입니다. 이 화면을 떠나면 보내던 요청까지만 처리하고 멈춥니다. 남은 시장은 다시 일괄 준비·승인해야 합니다. 떠날까요?',
  adminSeedOpeningCategory: '카테고리',
  adminSeedOpeningCategoryAll: '모든 카테고리',
  adminSeedOpeningCategoryHint:
    '고르면 그 카테고리와 세부 카테고리의 시장만 세고 준비합니다. 나누어 열 때 씁니다.',
  // 열기 전에 확인할 것: 서버가 따로 판정하지 않고, 이 화면이 출시 설정 목록과 금고를 읽어 그대로 보인다
  // (ADR-0213의 운영 차례). 설정은 출시 설정 화면에서, 금고는 금고 화면에서 두 관리자가 바꾼다.
  adminSeedOpeningReadiness: '열기 전에 확인할 것',
  adminSeedOpeningReadinessHint:
    '미정인 설정이 있으면 시장이 열리지 않거나 열린 뒤 거래·판정이 되지 않습니다. 주문 접수가 꺼져 있으면 열린 시장에서도 주문을 받지 않습니다. 설정은 출시 설정 화면에서, 금고는 금고 화면에서 두 관리자가 바꿉니다.',
  adminSeedOpeningTreasuryAvailable: '쓸 수 있는 금고',
  adminSeedOpeningTreasuryUnknown: '금고를 읽지 못했습니다.',
  // 상태별 개수(SEED_OPENING_STATES의 순서, no_approver 빼고): 일괄 준비가 받는 것(열 수 있는 시장)과
  // 그대로 두는 것. 그대로 둔 초안은 초안으로 남고, 그 전의 시드가 공개한 개장 예정 시장은 개장 예정으로
  // 남아 거래 마감에 워커가 초안으로 내린다(ADR-0210). 48시간은 SEED_OPENING_MIN_CLOSE_LEAD_MS(I-2)다.
  adminSeedOpeningCounts: '일괄 개장할 시드 시장',
  adminSeedOpeningCountEligible: '열 수 있는 시장',
  adminSeedOpeningCountTouched: '처리를 기다리는 요청이 있어 제외',
  // no_approver: ADR-0227부터 서버가 세지 않고 화면에 보이지 않는다(API 계약에만 남음, ADR-0219 I-2와 같은
  // 꼴). 낡은 응답이 보내도 서버의 거절이 아니라 이 화면의 옛 차례였다고 읽히게 둔다.
  adminSeedOpeningCountNoApprover: '이 화면에서 승인할 다른 관리자가 없어 제외',
  adminSeedOpeningCountCloseSoon: '거래 마감이 48시간 안이라 제외',
  adminSeedOpeningCountOpenItems: '개설 항목이 모자라 제외',
  // 자동 검증(#402, ADR-0224 결정 6(a)): 일괄 승인이 받지 못할 시장은 준비하지 않고 공개된 개장 예정으로 둔다 —
  // 날짜로 확인되는 결과 선공개(M15-D9, 어떤 사유로도 못 넘김)와 경고(일괄 승인은 경고 무시 사유를 받지 않음, I-7).
  adminSeedOpeningCountKnownResult: '날짜로 확인되는 결과 선공개라 제외',
  adminSeedOpeningCountValidationWarnings: '자동 검증 경고가 있어 제외',
  adminSeedOpeningCountValue: '{n}개',
  adminSeedOpeningExcludedHint:
    '제외한 시장은 그대로 남습니다. 초안은 초안으로 남고, 그 전의 시드가 공개한 개장 예정 시장은 개장 예정으로 남았다가 거래 마감 시각이 지나면 자동으로 초안으로 내려갑니다.',
  adminSeedOpeningMissing: '모자란 항목',
  adminSeedOpeningCreators: '열 수 있는 시장을 만든 관리자',
  adminSeedOpeningCreatorsHint: '기록일 뿐입니다. 만든 관리자도 준비하고 승인할 수 있습니다.',
  // 1단계 일괄 준비: 열 수 있는 시장 모두에 같은 예정 개장 시각·유동성 설정·사유. 유동성 칸은 출시 설정의
  // 유동성 표준값 여섯(출시 설정)이 있으면 미리 채운다(I-6). 확인 창에서 문구를 그대로 입력해야 준비하기가
  // 눌린다.
  adminSeedOpeningPrepareTitle: '1단계 일괄 준비',
  adminSeedOpeningPrepareIntro:
    '열 수 있는 시장 모두에 같은 예정 개장 시각과 유동성 설정을 넣어 검수 제출합니다. 개장 예정 시장은 먼저 초안으로 되돌립니다. 시장마다 따로 처리해, 중간에 실패한 시장은 처음 그대로 남습니다.',
  adminSeedOpeningOpenAt: '예정 개장 시각 (KST)',
  adminSeedOpeningOpenAtHint:
    '지난 시각이면 승인할 때 개장 조건을 다시 확인합니다. 거래 마감이 이 시각(지난 시각이면 지금)보다 48시간 넘게 남은 시장만 준비합니다.',
  adminSeedOpeningLiquidity: '유동성 설정',
  adminSeedOpeningLiquidityHint:
    '모든 시장에 같은 값이 설정 버전 1로 들어갑니다. 출시 설정에 표준값이 있으면 미리 채워집니다.',
  // #410 (ADR-0232 I-1): the bulk prepare's 'M15 운영 규칙' 표시 is final once prepared — a batch
  // market in review takes no new liquidity version (ADR-0226 I-9), so the hint says so.
  adminSeedOpeningM15RulesHint:
    '고르면 묶음의 모든 시장의 설정 버전 1에 기록되어 그 시장의 봇과 실시간 처리에 M15 운영 규칙을 적용합니다. 규칙 값이 정해지지 않은 동안에는 지금과 똑같이 움직입니다. 준비한 시장은 검수 중에 새 유동성 설정을 받지 않으므로, 준비한 뒤 표시를 고치려면 승인 전에 시장마다 반려하거나 되돌려 하나씩 다시 검수해야 합니다. 연 시장은 고칠 수 없습니다. 재초기화 전에는 고르지 않고, 재초기화 뒤에는 고릅니다.',
  adminSeedOpeningReasonHint:
    '시장마다 유동성 설정의 사유로(개장 예정 시장은 되돌리기의 사유로도) 관리자·시각과 함께 남습니다. 500자까지 쓸 수 있습니다.',
  adminSeedOpeningTreasuryNeed:
    '이 묶음에 필요한 금고 {need} (시장 {n}개 × 배정 예산 + 예비분 {reserve})',
  adminSeedOpeningOtherBudgets:
    '이미 승인한 다른 시장에 아직 배정하지 않은 예산도 더해 확인해 주세요. 재초기화 뒤 예비분은 10,000 Coin입니다.',
  adminSeedOpeningTreasuryShort:
    '금고가 모자랍니다. 승인 전에 부족분을 확인하고 발행을 요청해 주세요. 금고를 채워도 시장 수나 배정 총액 한도에 걸리거나 누적 손실 예산으로 신규 배정이 중단되면 개장 예정으로 남습니다.',
  adminSeedOpeningPrepare: '{n}개 일괄 준비',
  adminSeedOpeningPrepareConfirmTitle: '시드 시장을 일괄 준비합니다',
  adminSeedOpeningPrepareConfirmBody:
    '각 시장에 예정 개장 시각과 유동성 설정을 넣어 검수 제출합니다. 개장 예정 시장은 먼저 초안으로 되돌립니다. 승인될 때까지 공개 화면에서 보이지 않습니다. 준비한 관리자도 승인할 수 있습니다.',
  adminSeedOpeningConfirmation: '확인 문구',
  adminSeedOpeningConfirmationHint: "'일괄 준비'를 그대로 입력하세요.",
  adminSeedOpeningPrepareRun: '준비하기',
  adminSeedOpeningPrepared: '{n}개를 검수 제출했습니다.',
  // 준비가 끝났는데 모두 또는 일부를 그대로 두었거나 실패했을 때: 성공 알림 대신, 시장마다의 이유는 아래 표에.
  adminSeedOpeningPreparedNone: '검수 제출한 시장이 없습니다.',
  adminSeedOpeningPreparedLeft: '{n}개는 준비하지 않았습니다. 시장마다 이유는 아래 표에 있습니다.',
  // 보내는 동안과 끝난 뒤(두 단계가 같이 쓴다): 처리한 수, 멈추기, 429의 기다림(남은 시장은 이어서 보낸다),
  // 끝난 까닭, 이어서 보내기.
  adminSeedOpeningProgress: '{done}/{total}개 처리',
  adminSeedOpeningListing: '열 수 있는 시장을 읽는 중입니다.',
  adminSeedOpeningStop: '멈추기',
  adminSeedOpeningResume: '이어서 보내기',
  adminSeedOpeningRateLimited: '요청이 많아 {n}초 뒤에 이어서 보냅니다.',
  adminSeedOpeningStopped:
    '멈췄습니다. 보낸 요청까지만 처리했고, 남은 시장은 이어서 보내기로 보냅니다.',
  // 멈췄는데 이어서 보낼 시장이 없을 때 — 지금은 1단계가 시장을 읽는 중에 멈춰 읽은 시장이 없을 때뿐이다(읽기가
  // 429 뒤에 멈췄거나 읽은 것이 0개). 이어서 보내기가 없고, 남은 시장은 다시 일괄 준비한다. 마지막 요청 중의
  // 멈추기는 모두 보낸 것으로 끝난다(모두 보냈습니다).
  adminSeedOpeningStoppedEnd: '멈췄습니다. 보낸 요청까지만 처리했습니다.',
  adminSeedOpeningRunFailed: '보내지 못해 멈췄습니다',
  adminSeedOpeningRunDone: '모두 보냈습니다.',
  adminSeedOpeningNothing: '열 수 있는 시장이 없습니다.',
  adminSeedOpeningOutcomePrepared: '검수 제출',
  adminSeedOpeningOutcomeAlreadyPrepared: '이 묶음으로 이미 제출',
  adminSeedOpeningOutcomeSkipped: '그대로 둠',
  adminSeedOpeningOutcomeFailed: '실패',
  adminSeedOpeningPrepareResults: '준비하지 않은 시장',
  adminSeedOpeningColMarket: '시장',
  adminSeedOpeningColWhy: '이유',
  adminSeedOpeningSkipNotFound: '시장을 찾을 수 없습니다',
  adminSeedOpeningSkipNotSeedScheduled:
    '시드가 넣은 그대로의 초안도, 시드의 개장 예정도 아닙니다(고쳤거나 이미 준비됐거나 되돌려졌거나 내려갔습니다)',
  adminSeedOpeningSkipTouched: '처리를 기다리는 요청(시장 취소 등)이 있습니다',
  // no_approver: 이 화면의 옛 두 관리자 차례(ADR-0219 I-5)였고 ADR-0227부터 서버가 보내지 않는다(API 계약에만
  // 남음). 시장 하나의 검수는 준비한·만든·수정한 관리자의 승인도 받는다(ADR-0219). 그래서 '이 화면에서'로 좁힌다.
  adminSeedOpeningSkipNoApprover:
    '이 화면에서 승인할, 준비하지도 만들지도 고치지도 않은 다른 관리자가 없습니다',
  adminSeedOpeningSkipCloseSoon: '거래 마감이 48시간 안입니다',
  adminSeedOpeningSkipOpenItems: '개설 항목이 모자랍니다',
  adminSeedOpeningSkipKnownResult:
    '사건 기한이나 발표 예정 시각이 이미 지났거나 예정 개장 시각과 같거나 앞서, 날짜로 확인되는 결과 선공개입니다',
  adminSeedOpeningSkipValidationWarnings:
    '자동 검증 경고가 있습니다. 일괄 승인은 경고 무시 사유를 받지 않습니다',
  adminSeedOpeningOtherAdminBatch:
    '다른 관리자가 준비한 묶음입니다. 화면을 새로 고친 뒤 다시 준비해 주세요.',
  // 2단계 일괄 승인: 한 묶음(일괄 준비 한 번)의 검수 대기를 체크리스트 한 번, 사유 하나로 승인한다. 묶음을
  // 준비한 관리자도 승인한다(ADR-0227, ADR-0219 I-5의 두 관리자 차례를 없앰). 시장 하나의 승인은 관리자
  // 1인이라 만든 관리자의 시장도 거절되지 않고, 줄에 '내가 만든 시장입니다'로 기록만 보인다(ADR-0219).
  // 담당 관리자가 없는 시장(시드 시장)은 승인한 관리자가 담당 관리자가 된다(M15-D40, ADR-0222).
  adminSeedOpeningApproveTitle: '2단계 일괄 승인',
  adminSeedOpeningApproveIntro:
    '한 묶음의 검수를 한 번에 승인합니다. 확인한 체크리스트와 사유는 이 묶음의 모든 시장의 검수 기록에 남고, 승인 기록도 시장마다 따로 남습니다. 개장 조건과 시장 수·배정 총액 한도를 충족해야 열립니다. 누적 손실 예산에 도달해 신규 배정이 중단된 경우, 관리자가 검토하고 예산을 늘려야 배정을 재개합니다.',
  adminSeedOpeningBatch: '묶음',
  adminSeedOpeningBatchNone: '준비한 묶음이 없습니다.',
  adminSeedOpeningBatchOption: '{at} · {by} · 검수 대기 {pending}개',
  adminSeedOpeningBatchPreparedBy: '준비한 관리자',
  adminSeedOpeningBatchCounts:
    '검수 대기 {pending} · 승인 {approved} · 반려 {rejected} · 철회 {retracted} · 열림 {opened}',
  adminSeedOpeningBatchWaiting: '승인했지만 개장 예정으로 기다리는 시장',
  adminSeedOpeningReviewsEmpty: '이 묶음에 검수를 기다리는 시장이 없습니다.',
  adminSeedOpeningReviewsFailed: '검수 대기를 읽지 못했습니다.',
  adminSeedOpeningColCategory: '카테고리',
  adminSeedOpeningColCloseAt: '거래 마감',
  adminSeedOpeningColOpenAt: '예정 개장',
  adminSeedOpeningColAnnouncement: '발표 예정',
  // 유동성 칸: 검수 요청이 고정한 설정 버전 하나의 전부 — 버전, 배정 예산 A·최대 손실 L, 호가 설정 넷, 그 버전의
  // 사유 — #402 전 체크리스트의 '봇 예산·유동성 설정'이 묻던 것(이제는 검수자가 읽는 도움). 출시 설정의 유동성
  // 표준값(미정이 아닌 것)과 다른 값은 따로 짚는다.
  adminSeedOpeningColLiquidity: '유동성 설정',
  adminSeedOpeningLiquidityVersion: '설정 버전 {n}',
  adminSeedOpeningLiquidityCoins: 'A {budget} · L {maxLoss}',
  adminSeedOpeningLiquidityLadder:
    'b {b} · 호가 단계 {levels} · 기본 물량 {quantity} · 안전 간격 {safetyTicks}',
  adminSeedOpeningLiquidityReason: '사유: {reason}',
  adminSeedOpeningLiquidityOffDefault: '표준값과 다른 값: {fields}',
  adminSeedOpeningColSameCondition: '같은 조건',
  adminSeedOpeningColCreatedBy: '만든 관리자',
  // 화면의 관리자가 만든 시장만 줄마다 짚는다 — 기록일 뿐 승인을 막지 않는다(ADR-0219). 묶음을 준비(검수
  // 제출)한 관리자는 묶음의 '준비한 관리자'에 보이고, 그 관리자도 승인한다(ADR-0227).
  adminSeedOpeningOwnMarket: '내가 만든 시장입니다',
  adminSeedOpeningApprove: '{n}개 일괄 승인',
  adminSeedOpeningApproveConfirmTitle: '묶음을 일괄 승인합니다',
  adminSeedOpeningApproveConfirmBody:
    '확인한 체크리스트와 사유가 이 묶음의 모든 시장의 검수 기록에 남습니다. 이미 승인한 시장의 미배정 예산과 이번 묶음의 예산, 예비분을 함께 확인해 주세요. 예정 시각이 지나도 개장 조건을 충족해야 열립니다. 금고가 충분해도 시장 수나 배정 총액 한도를 넘거나 누적 손실 예산으로 신규 배정이 중단되면 개장 예정으로 남습니다.',
  adminSeedOpeningApproveRun: '승인하기',
  adminSeedOpeningOpened: '{n}개가 열렸습니다.',
  adminSeedOpeningApprovedCount: '{n}개를 승인했습니다.',
  adminSeedOpeningWaiting: '{n}개는 개장 예정으로 기다립니다.',
  adminSeedOpeningAlreadyApproved: '{n}개는 이미 승인돼 있었습니다.',
  adminSeedOpeningRefused: '{n}개는 승인하지 못했습니다.',
  adminSeedOpeningApproveResults: '열리지 않은 시장',
  adminSeedOpeningNotInBatch: '이 묶음의 검수가 아닙니다.',
  // 일괄 승인은 경고 무시 사유를 받지 않는다(#402, ADR-0224): 자동 검증이 경고한 시장은 검수 중으로 남아
  // 그 시장의 질문 검토 화면에서 하나씩 승인한다(#403, ADR-0225). 오류는 시장 하나의 승인처럼 거절한다.
  adminSeedOpeningValidationWarnings:
    '자동 검증 경고가 있어 일괄 승인하지 않았습니다. 시장의 질문 검토 화면에서 경고와 실제 결과를 확인한 뒤 승인 여부를 결정해 주세요.',
  adminSeedOpeningWaitNotDue: '예정 개장 시각 전',
  adminSeedOpeningWaitPending: '개장 작업을 기다리는 중',
} as const;

export type CopyKey = keyof typeof copy;
