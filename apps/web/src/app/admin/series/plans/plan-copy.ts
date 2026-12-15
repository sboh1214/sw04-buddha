import type { SeriesPlan } from '@buddha/shared';

export const planText = {
  title: '주간 편성안',
  request: '시리즈 제안 요청',
  inputs: 'Claude에 보낼 항목 검토',
  approved: '전송 승인됨',
  unapproved: '전송 미승인',
  approve: '전송 승인',
  revoke: '승인 취소',
  permission:
    '관리자 한 명이 항목별로 검토합니다. 승인한 내용은 주간 편성안과 주제별 제안을 만들 때 Claude에 보낼 수 있습니다. 내용이 바뀌면 다시 승인해야 합니다.',
  limits:
    '주간 편성안에는 승인한 주제 이름을 최대 12개, 주제별 제안에는 선택한 이름 하나를 보냅니다. 두 경우 모두 해당 기간과 카테고리에 맞는 일정 중 전송을 승인한 제목과 기간을 최대 30건까지 함께 보낼 수 있습니다. 메모와 담당자 정보는 보내지 않습니다.',
  confirmSafe:
    '이 항목은 공개된 사실만 담고 있으며 개인에 관한 정보, 회원·관리자 정보, 비공개 내용이나 메모가 없음을 확인했습니다.',
  revokeEffect:
    '승인을 취소하면 다음 전송부터 이 항목을 제외합니다. 이미 전송한 내용은 회수할 수 없습니다.',
  changed: '항목이나 승인 상태가 바뀌었습니다. 새로고침 후 다시 검토하세요.',
  recent: '주제별 요청 내역',
  earlier: '검토가 남은 이전 편성안',
  schedule: '14일 일정',
  intro:
    '매주 월요일 오전 9시(한국 시간)에 향후 14일의 운영 일정과 활성 시리즈의 거래 시작 예정을 저장합니다. 이후 변경 사항은 운영 캘린더와 시리즈에서 확인하세요.',
  scope:
    '전송을 승인한 주제와 자동 생성을 허용한 카테고리를 선택하세요. Claude로 제안을 생성하면 설정한 한도 안에서 비용이 발생할 수 있습니다.',
  inactive:
    '제안을 검토해 시리즈를 만들면 준비 중으로 저장됩니다. 회차와 출처를 확인하고 별도로 활성화해야 자동으로 질문 초안을 만듭니다.',
  empty: '아직 저장된 주간 편성안이 없습니다.',
  noEvents: '이 기간에 등록된 일정이 없습니다.',
  noRounds: '거래 시작이 예정된 회차가 없습니다.',
  noIdeas: '이번에 받은 제안은 없습니다.',
  noRequests: '아직 요청한 주제가 없습니다.',
  noCategory: '자동 생성을 허용한 카테고리가 없습니다. 카테고리 관리에서 설정을 확인하세요.',
  unavailable: '이 카테고리에는 새 시리즈를 만들 수 없습니다.',
  pending: '검토 대기',
  linked: '만든 시리즈 보기',
  retry: '같은 요청 다시 보내기',
  queued: '요청을 접수했습니다. 아래 요청 내역에서 결과를 확인하세요.',
  failed:
    '요청 결과를 확인하지 못했습니다. 같은 주제와 카테고리로 다시 시도하거나 요청 내역을 확인하세요.',
  invalid: '선택한 주제의 전송 승인과 카테고리의 자동 생성 설정을 확인하세요.',
  review: '제안으로 시리즈 만들기',
  draftHint:
    '제안은 참고용입니다. 질문을 반복해서 쓸 수 있도록 날짜를 바꾸고 판정 기준과 출처를 입력하세요.',
  dismiss: '제안 제외',
  confirm: '이 제안을 제외할까요?',
  irreversible: '제외한 제안으로는 시리즈를 만들 수 없습니다.',
  dismissed: '제외함',
  refresh: '새로고침',
  back: '시리즈로 돌아가기',
  status: {
    queued: '요청 대기 중',
    running: '제안 생성 중',
    disabled: '생성 꺼짐',
    no_categories: '생성 가능한 카테고리 없음',
    invalid_input: '제안 요청 조건 불충족',
    budget_blocked: '비용 한도로 생성 보류',
    succeeded: '제안 생성 완료',
    invalid_response: '응답 형식 오류',
    provider_error: '생성 요청 실패',
  } satisfies Record<SeriesPlan['status'], string>,
};
