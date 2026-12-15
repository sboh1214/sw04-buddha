import { type RealtimeEventType } from '../realtime.js';

/**
 * Every realtime event type and the channel it may travel on (#113), with why: `market` is the
 * public `market:<id>` room any visitor subscribes to, `user` the owner-only `user:<id>` room the
 * handshake session joins. Keyed by RealtimeEventType, so an event type added without a line
 * here fails to compile, and a line left behind for a removed one does too.
 *
 * guards/realtime-events.test.ts holds the rest: the channel named here is the family the gateway
 * parses the event with (`marketRealtimeEventSchema`, `userRealtimeEventSchema`), a market-channel
 * schema has no field of PRIVATE_DATA and no excluded feature's or probability's name, and no
 * user-channel event parses as a market-channel one. The gateway's own suite and the API's private-data suite
 * (apps/api/src/surface) publish them for real. docs/GUARDS.md has the steps for a new type.
 */
export interface RealtimeEventEntry {
  readonly channel: 'market' | 'user';
  readonly reason: string;
}

export const REALTIME_EVENT_REGISTRY = {
  'market:stats': {
    channel: 'market',
    reason: '공개 참가자 수와 일반 통계 최신성 키만. 내부 분류·사유·신원은 포함하지 않는다.',
  },
  'market:tick': {
    channel: 'market',
    reason:
      '마지막 체결의 공개 번호·수량·서버 시각·YES 가격과 누적 거래량·체결 수·참여자 수(사람 계정, #121·#451)를 함께 보낸다.',
  },
  'market:trade': {
    channel: 'market',
    reason:
      '최근 체결 한 건(N01 §5, #121): 계약·체결가·YES 기준 값·수량·금액·서버 시각. 계정·주문 id·테이커 방향·계정 유형은 싣지 않는다',
  },
  'market:status': {
    channel: 'market',
    reason: '시장 상태 전환과 판정 결과(N03): 시장 상세에 공개된 상태',
  },
  'market:book': {
    channel: 'market',
    reason:
      "공개 호가가 바뀌었다는 신호뿐(N02 §5): 시장 id·시각만 — 호가·주문·계정·계정 유형·봇 구분 없음(ADR-0107 결정 5 '#179·#119')",
  },
  'user:balance': {
    channel: 'user',
    reason: '본인 잔액(N04 §2 본인 전용)',
  },
  'user:position': {
    channel: 'user',
    reason: '본인 보유 계약과 손익(N04 §2 본인 전용)',
  },
  'user:notification': {
    channel: 'user',
    reason:
      '본인 알림함이 바뀌었다는 신호(새 알림·묶인 알림의 갱신·읽음 처리) — 내용 없이, 받는 쪽이 안 읽은 수와 목록을 다시 읽는다. N05 §4, ADR-0157 53-1',
  },
} as const satisfies Record<RealtimeEventType, RealtimeEventEntry>;
