import type { SeriesDraftFailure } from '@buddha/shared';

export const labels = {
  state: { draft: '준비 중', active: '활성', paused: '일시정지', ended: '종료' },
  list: '시리즈 목록',
  hint: '같은 규칙으로 질문을 반복해 만듭니다. 시리즈를 만든 뒤 회차별 일정을 확인하세요.',
  empty: '아직 만든 시리즈가 없습니다.',
  create: '시리즈 만들기',
  created: '시리즈를 만들었습니다. 목록에서 이름을 눌러 회차를 추가하세요.',
  name: '시리즈 이름',
  theme: '주제',
  select: '선택하세요',
  source: '등록한 출처',
  sourceHint: '판정에 쓸 자료의 주소는 선택한 출처의 도메인에 속해야 합니다.',
  linksHint: '배경의 근거가 되는 주소를 한 줄에 하나씩, 5개까지 적어 주세요.',
  title: '질문 양식',
  sourceName: '1차 출처 이름',
  sourceUrl: '1차 출처 주소',
  tagHint: '쉼표로 구분해 1~5개를 입력하세요.',
  template:
    '질문에 {start} 또는 {end}를 넣으세요. 질문과 배경·설명·조건 같은 글에서 회차의 시작일과 종료일로 바뀝니다. 링크·출처·태그는 모든 회차에 그대로 쓰입니다. 만든 초안에는 담당 관리자와 유동성만 정하면 됩니다.',
  rule: '질문 규칙',
  version: (version: number) => `규칙 ${version}판`,
  versions: '이전 규칙',
  editRule: '규칙 수정',
  saveRule: '새 규칙 저장',
  ruleHint:
    '새 규칙은 초안을 만들기 전인 회차에 바로 적용됩니다. 이미 만든 초안은 회차별로 검토해 적용합니다.',
  pending: '변경안 검토 중',
  pendingHint:
    '모든 회차의 규칙 변경안을 처리한 뒤 규칙을 다시 수정하거나 시리즈를 종료할 수 있습니다.',
  daily:
    '매일 오전 8시(KST)에 활성 시리즈를 확인합니다. 그 시각부터 7일 뒤 오전 8시 전까지 거래 시작이 예정된 회차는 확인한 규칙에 따라 초안을 자동으로 만듭니다.',
  auto: '자동 생성',
  failed: (at: string) => `${at}에 초안을 자동으로 만들지 못했습니다.`,
  autoHint: '관리자가 이 초안의 검토를 처음 요청할 때 시리즈의 주제에 연결됩니다.',
  calendarPending: '회차 변경을 모두 검토한 뒤 시리즈를 종료할 수 있습니다.',
  calendarChange: '회차 변경',
  calendarCancelled: '취소된 일정',
  calendarIncompatible: '시리즈의 카테고리 또는 출처와 맞지 않는 일정입니다.',
  calendarMarket:
    '시장 시각은 자동으로 바뀌지 않습니다. 시장 보기에서 필요한 수정을 마친 뒤 검토 사유를 남기세요.',
  calendarEdit:
    '회차 수정에서 일정을 다시 확인하세요. 일정을 확정할 수 없다면 검토 사유만 남길 수 있습니다.',
  calendarBlocked: '일정을 다시 확인할 때까지 수동·자동 초안 생성이 중단됩니다.',
  calendarReview: '회차 변경 검토',
  calendarReason: '검토 사유',
  calendarAcknowledge: '검토 완료',
  calendarUnchanged: '검토를 완료해도 회차와 시장의 시각은 그대로 유지됩니다.',
  occurrenceTimes: '저장된 회차 시각',
  activate: '활성화',
  resume: '다시 활성화',
  pause: '일시정지',
  end: '종료',
  draft: '초안 만들기',
  repeatable: '같은 규칙으로 여러 회차를 만들 수 있습니다.',
  sourceConfirmed: '판정에 쓸 출처와 주소를 확인했습니다.',
  scheduleConfirmed: '각 회차의 운영 캘린더 일정과 거래·판정 시각을 확인했습니다.',
  activeHint:
    '매일 오전 8시(KST)에 향후 7일 안에 거래 시작이 예정된 회차의 초안을 자동으로 만듭니다. 시장 공개에는 별도 검토와 승인이 필요합니다.',
  pauseHint: '다시 활성화할 때까지 새 초안을 만들 수 없습니다. 이미 만든 시장은 그대로 유지됩니다.',
  endHint:
    '종료하면 이 시리즈를 다시 활성화하거나 수정할 수 없습니다. 이미 만든 시장은 그대로 유지됩니다.',
  draftHint: '이 회차의 초안을 한 번만 만들 수 있습니다. 공개 전 별도 검토와 승인이 필요합니다.',
  occurrences: '회차 목록',
  noOccurrences: '회차 일정을 한 건 이상 확인한 뒤 활성화할 수 있습니다.',
  add: '회차 추가',
  edit: '회차 수정',
  event: '운영 캘린더 일정',
  unrestrictedSources: '지정한 출처 없음 (출처 제한 없음)',
  missingEvent: '같은 카테고리에서 이 출처를 쓸 수 있는 일정을 운영 캘린더에 등록하세요.',
  staleEvent: '캘린더 일정이 바뀌었습니다. 일정을 다시 확인하세요.',
  targetStart: '대상 기간 시작일',
  targetEnd: '대상 기간 종료일',
  scheduledOpenAt: '거래 시작 예정 시각',
  closeAt: '거래 마감 시각',
  eventDeadline: '사건 기한',
  scheduledAnnouncementAt: '발표 예정 시각 (선택)',
  scheduledJudgementAt: '판정 예정 시각',
  timing: '날짜와 시각은 모두 한국 시간(KST)입니다. 대상 기간은 시작일과 종료일을 포함합니다.',
  save: '회차 일정 확인',
  preview: '초안 미리보기',
  market: '시장 보기',
  marketReview: '질문 검토',
  review: '변경안 검토',
  current: '현재 저장된 내용',
  proposed: '적용 후',
  changed:
    '시장 상태나 초안이 바뀌어 적용할 수 없습니다. 현재 내용을 확인한 뒤 변경안을 반려할 수 있습니다.',
  reason: '처리 사유',
  apply: '변경안 적용',
  reject: '변경안 반려',
  invalidReason: '처리 사유를 일반 텍스트로 입력하세요.',
  invalidRule: (items: string) =>
    `다음 항목을 확인하세요: ${items}. 질문에는 {start} 또는 {end}가 있어야 하고, HTML은 사용할 수 없습니다.`,
  invalidSourceName: '출처 이름을 한 줄로 입력하세요.',
  invalidSourceUrl:
    'http:// 또는 https://로 시작하는 공개 주소를 입력하세요. 아이디·비밀번호나 키가 든 주소는 넣지 않습니다.',
  invalidSchedule:
    '대상 기간과 시각의 순서를 확인하세요. 거래는 시작 후에 마감하고, 사건 기한과 마감은 판정 시각을 넘길 수 없습니다.',
  missing: '시리즈를 찾을 수 없습니다.',
  invalid: '입력한 내용과 연결한 일정·출처를 확인하세요.',
  conflict:
    '다른 변경 사항이 있거나 현재 상태에서 처리할 수 없습니다. 최신 시리즈와 회차를 확인하세요.',
} as const;

/** Why the daily run could not draft a round, and what to do. Also the alert's text. */
export const SERIES_DRAFT_FAILURE_TEXT: Readonly<Record<SeriesDraftFailure, string>> = {
  calendar_changed:
    '운영 캘린더 일정이 바뀌었거나 취소되었습니다. 회차 변경을 검토하고 회차 수정에서 일정을 다시 확인하세요.',
  source_changed:
    '등록한 출처의 카테고리가 바뀌었거나 1차 출처 주소가 출처의 도메인과 맞지 않습니다. 출처 관리와 규칙을 확인하세요.',
  category_not_allowed:
    '이 카테고리에서는 초안을 자동으로 만들 수 없습니다. 카테고리 설정을 확인하거나 초안 만들기로 직접 만드세요.',
  sports: '스포츠로 보이는 질문은 자동으로 만들지 않습니다. 규칙의 글과 태그를 확인하세요.',
  rule_invalid:
    '규칙에 회차의 날짜와 시각을 넣으면 올바른 질문이 되지 않습니다. 규칙과 회차 일정을 확인하세요.',
  close_passed: '거래 마감 시각이 지났습니다. 회차 수정에서 일정을 다시 정하세요.',
  lead_close: '거래 마감이 발표 예정 시각에 너무 가깝습니다. 회차 수정에서 마감 시각을 앞당기세요.',
  no_automation_account: '초안을 만들 자동화 계정이 없습니다. 개발자에게 알리세요.',
  error: '초안을 만드는 중에 오류가 났습니다. 다음 날 오전 8시(KST)에 다시 시도합니다.',
};
