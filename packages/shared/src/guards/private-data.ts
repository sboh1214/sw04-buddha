import { identifierWords } from './excluded.js';

/**
 * What a public response and a public realtime event must never carry (#113), in one list: the
 * API's public route check reads it for the field names of the OpenAPI document and of every
 * answer it gets (apps/api/src/surface), and the realtime check for the market-channel event
 * schemas (realtime-events.ts). Nothing reads it at run time.
 *
 * The plan's list (N04 §2, N01 §5) and D8's new records start it; the decision issues change it
 * (#37: the scope of 인증 정보 and of the risk flags, and what else outside the owner-only list is
 * public; #123·#122: whether a fill says the house was the other side). #180 kept a market's bot
 * participation and settings to admins (ADR-0058), and the owner an account's type — a person's or
 * the 운영 마켓메이커's — out of every public answer (ADR-0107 결정 5, #115). The owner kept a user's time
 * zone out while a market's judging time zone (#22) stays public (2026-10-16, ADR-0063), and kept
 * every watchlist and every market's watch count to nobody but the member (#37 for #89, ADR-0061
 * decision 3, ADR-0064). A member's recorded searches are listed by ADR-0066's own choice: the
 * owner decided they are recorded and shown to the member (#15, ADR-0061 decision 3), not who else
 * may see them. A member's notifications are their own MY tab's (#53, ADR-0157 53-1), with whether
 * they read them and how many they have not. A hidden post's or comment's mark and reason are its
 * author's (#45-5, ADR-0080).
 * Reports and the operators' actions are operators' (N04 §6, #45-13), the reporter's own reports
 * and the member's own actions theirs (#50, ADR-0081).
 * A market proposal and its proposer are the proposer's and the operators' alone (#77, ADR-0069
 * decision 4), and so are a 판정 이의's submitter and body (#175, ADR-0093 decision 1 #173 item 13).
 * Which market details an account opened, and when, is nobody's to see: the visit records feed
 * the admins' weekly counts only (#151, ADR-0167 결정 6, 95-10). Which numbers the closed test's
 * 가입 허용 목록 holds is the admins' alone (#330, ADR-0174 330-8).
 * Items nothing stores yet
 * are named ahead (`pending`), so the route or event that brings one is refused from its first
 * day.
 *
 * A name is matched by its words (identifierWords): an item's field `['real', 'name']` matches
 * `realName`, `real_name` and `buyerRealName`, never `nameKo`. A public fill or price is not
 * private: what makes one a person's is an account beside it or a name that says whose it is
 * (`owned`: `userFills`, `fillsByAccount`, while `recentFills` stays public). A time zone is the
 * same: `userTimeZone` is a person's, `judgingTimeZone` a market's.
 */

export const PRIVATE_DATA_IDS = [
  'balance',
  'orders',
  'holdings',
  'pnl',
  'fills',
  'counterparty',
  'email',
  'real-name',
  'phone',
  'time-zone',
  'watchlist',
  'search-history',
  'notifications',
  'likers',
  'identity-verification',
  'consent',
  'former-nickname',
  'proposal',
  'dispute',
  'auth-secret',
  'risk-flag',
  'author-holding',
  'moderation',
  'reports',
  'market-maker',
  'account-type',
  'operation-records',
  'observation-metrics',
  'market-visits',
  'signup-allowlist',
] as const;
export type PrivateDataId = (typeof PRIVATE_DATA_IDS)[number];

export interface PrivateData {
  readonly id: PrivateDataId;
  /** What it is, as #113 lists it. */
  readonly name: string;
  /** The plan sections and owner decisions that keep it private. */
  readonly basis: string;
  /**
   * Field names that carry it, each as a run of identifier words, lower case. Empty for an item
   * only `owned` names (`time-zone`).
   */
  readonly fields: readonly (readonly string[])[];
  /**
   * What is public on its own and private once a name says whose it is: a name holding one of
   * `words` and one of `whose` anywhere, in either order (`userFills`, `fillsByAccount`,
   * `memberTradeHistory`). Lower case.
   */
  readonly owned?: { readonly words: readonly string[]; readonly whose: readonly string[] };
  /** Why it is listed before anything stores it; absent once it exists. */
  readonly pending?: string;
}

/** Words that say whose something is: a user's, an account's, one's own. */
const WHOSE: readonly string[] = [
  'user',
  'users',
  'account',
  'accounts',
  'member',
  'members',
  'trader',
  'traders',
  'participant',
  'participants',
  'customer',
  'customers',
  'player',
  'players',
  'holder',
  'holders',
  'owner',
  'owners',
  'own',
  'person',
  'personal',
  'profile',
  'profiles',
];

/**
 * WHOSE, and the words a name uses for the one reading it: `myTimeZone`, `viewerZone`. Only the
 * time-zone item uses them (`my`·`mine` alone are already a fills field).
 */
const WHOSE_OR_VIEWER: readonly string[] = [...WHOSE, 'my', 'mine', 'viewer', 'viewers'];

export const PRIVATE_DATA: readonly PrivateData[] = [
  {
    id: 'balance',
    name: '특정 사용자에게 묶인 잔액',
    basis: 'N04 §2, ADR-0071(시작 지급)',
    // The start Coin an account got or awaits (#70) is its wallet's: a public shape never says
    // whether, how much or when an account was granted it, nor which numbers count for it
    // (`startGrant`, `startGrants`, `start_grant_numbers`). The account's own `GET /me` is an
    // owner-only route, which this list does not read. Nor a ledger account (#116): whose Coin
    // sits where is the account's own, and a 마켓메이커 자금 would say the bot trades. Nor its
    // total as the ledger says (`balances.ledger_coin`, #116), the third balance column: a market's
    // collateral total is no public field of that name either. Nor a re-grant (#74, ADR-0155):
    // whether, how much and when an account was re-granted is its wallet's and the admins'.
    fields: [
      ['balance'],
      ['balances'],
      ['ledger', 'account'],
      ['ledger', 'accounts'],
      ['available', 'coin'],
      ['locked', 'coin'],
      ['ledger', 'coin'],
      ['start', 'grant'],
      ['start', 'grants'],
      ['regrant'],
      ['regrants'],
    ],
  },
  {
    id: 'orders',
    name: '특정 사용자에게 묶인 주문',
    basis: 'N04 §2·§7, N05 §2',
    // An order book's levels (price, quantity) are not an order: `orderBook` stays clean.
    fields: [['order', 'id'], ['order', 'ids'], ['orders'], ['idempotency']],
  },
  {
    id: 'holdings',
    name: '특정 사용자에게 묶인 미정산 보유 수량',
    basis: 'N04 §2',
    fields: [['position'], ['positions'], ['holding'], ['holdings'], ['cost', 'basis']],
  },
  {
    id: 'pnl',
    name: '특정 사용자에게 묶인 손익',
    basis: 'N04 §2·§3',
    fields: [['pnl'], ['profit'], ['profits'], ['loss'], ['losses'], ['realized'], ['unrealized']],
  },
  {
    id: 'fills',
    name: '특정 사용자에게 묶인 체결 내역',
    basis: 'N04 §2, N01 §5',
    // Recent fills are public and anonymous; the account beside one is `counterparty`, and a
    // name that says the fills are somebody's (`myFills`, `userFills`, `fillsByAccount`) is
    // this. A trade is a fill (`market:trade`).
    fields: [['my'], ['mine']],
    owned: { words: ['fill', 'fills', 'trade', 'trades'], whose: WHOSE },
  },
  {
    id: 'counterparty',
    name: '체결 당사자 계정(최근 체결은 익명으로만 공개한다)',
    basis: 'N01 §5, N04 §2',
    fields: [
      ['user', 'id'],
      ['user', 'ids'],
      ['account', 'id'],
      ['account', 'ids'],
      ['counterparty'],
      ['maker'],
      ['taker'],
      ['trader', 'id'],
      ['trader', 'ids'],
    ],
  },
  {
    id: 'email',
    name: '계정 이메일',
    basis: 'N04 §2',
    fields: [['email'], ['emails']],
  },
  {
    id: 'real-name',
    name: '실명',
    basis: 'D8, ADR-0043, ADR-0070',
    fields: [
      ['real', 'name'],
      ['full', 'name'],
      ['legal', 'name'],
    ],
  },
  {
    id: 'phone',
    name: '휴대전화 번호',
    basis: 'D8, ADR-0043, ADR-0070(본인확인한 번호)',
    fields: [['phone'], ['phones'], ['mobile'], ['tel'], ['telephone']],
  },
  {
    id: 'time-zone',
    name: '특정 사용자에게 묶인 시간대',
    basis: 'ADR-0063(오너 결정 2026-10-16)',
    // A zone on its own is public: a market's judgement time zone (`judgementTimeZone`, #22,
    // ADR-0098), or another market zone (`timeZone`, `judgingTimeZone`). A name that says whose
    // it is (`userTimeZone`, `profileTimeZone`, `memberZone`, `myTz`) is a person's. A person's
    // zone under a bare `timeZone` in a nested object (`Me.profile.timeZone`) is not caught by its
    // name: the public route check finds account A's zone by its value (apps/api/src/surface).
    fields: [],
    owned: {
      words: ['zone', 'zones', 'timezone', 'timezones', 'tz'],
      whose: WHOSE_OR_VIEWER,
    },
  },
  {
    id: 'watchlist',
    name: '특정 사용자의 관심 시장 목록과 시장별 관심 등록 수',
    basis: 'ADR-0061 결정 3(#89·#37, 오너 결정 2026-10-16), ADR-0064',
    // Nobody but the member sees whom a market is watched by or how many (#37): a public market
    // shape never says it is watched (`watched`, `isWatched`), counts watchers (`watchCount`,
    // `watcherCount`, `watchersCount`) or lists anybody's watchlist — nor under the feature's
    // own Korean name put into English (관심: `interestedCount`, `isInterested`) or the names such
    // a feature goes by elsewhere (`favoriteCount`, `bookmarked`). `interest` and `interests`
    // are left out: a market's open interest is a public trading figure. `subscribe` is the
    // realtime room message, not a watch. The member's own `GET /me/watchlist` is an owner-only
    // route, which this list does not read. A watch's 가격 변동 알림 switch (#146, ADR-0183:
    // `priceAlert`, `priceAlerts`) is part of it — whom a market's alerts reach, or how many, is
    // nobody else's (ADR-0064 결과) — and is answered on the owner-only routes alone.
    fields: [
      ['watch'],
      ['watches'],
      ['watched'],
      ['watching'],
      ['watcher'],
      ['watchers'],
      ['watchlist'],
      ['watchlists'],
      ['interested'],
      ['favorite'],
      ['favorites'],
      ['favourite'],
      ['favourites'],
      ['bookmark'],
      ['bookmarks'],
      ['bookmarked'],
      ['price', 'alert'],
      ['price', 'alerts'],
    ],
  },
  {
    id: 'search-history',
    name: '특정 사용자의 검색 기록(검색어와 시각)',
    basis:
      'ADR-0066 결정 6(구현의 선택: ADR-0061 결정 3의 #15 행은 기록과 본인의 최근 검색만 정했다)',
    // A member's recorded searches stay out of every public answer (ADR-0066's choice; the owner
    // decided they are recorded and shown to the member, and who else may see them is open, #37
    // item 11 for operators). A public shape never lists what was searched (`searches`,
    // `recentSearch`, `searchHistory`, `searchLog`, `searchTerms`, `searchQuery`) or when
    // (`searchedAt`, `lastSearched`), and a name that says the terms are
    // somebody's (`userQueries`, `myKeywords`, `viewerSearch`) is a person's. A public answer that
    // counted or ranked other people's terms ('인기 검색어') would be caught too: nothing decides it
    // may be public. The `q` a public request takes is the caller's own and is not an answer. The
    // member's own `GET /me/search-history` is an owner-only route, which this list does not read.
    fields: [
      ['searches'],
      ['searched'],
      ['recent', 'search'],
      ['search', 'history'],
      ['search', 'histories'],
      ['search', 'log'],
      ['search', 'logs'],
      ['search', 'query'],
      ['search', 'queries'],
      ['search', 'term'],
      ['search', 'terms'],
    ],
    owned: {
      words: ['search', 'query', 'queries', 'keyword', 'keywords'],
      whose: WHOSE_OR_VIEWER,
    },
  },
  {
    id: 'notifications',
    name: '특정 사용자의 알림(내용·읽음·안 읽은 수)',
    basis: 'ADR-0157(53-1 MY 탭의 본인 알림함, 53-6), N04 §2',
    // A member's inbox is theirs alone (#53, ADR-0157): what they were notified of, whether they
    // read it and how many are unread. A public shape never carries a notification
    // (`notification`, `notifications`, `lastNotification`) or an unread count (`unread`,
    // `unreadCount`), and no market-channel event does either — the inbox's signal travels on the
    // member's own room (`user:notification`). A name that says an inbox or alerts are somebody's
    // (`userInbox`, `myAlerts`, `memberInboxes`) is a person's. The member's own
    // `GET /me/notifications` and its unread count are owner-only routes, which this list does
    // not read.
    fields: [['notification'], ['notifications'], ['unread'], ['unread', 'count']],
    owned: {
      words: ['inbox', 'inboxes', 'alert', 'alerts'],
      whose: WHOSE_OR_VIEWER,
    },
  },
  {
    id: 'likers',
    name: '좋아요를 누른 계정(누가 눌렀는지와 보는 사람이 눌렀는지)',
    basis: 'ADR-0069 결정 4(#49: 수만 보이고 누른 사람 목록은 없으며 본인은 자기가 눌렀는지 본다)',
    // A like's count is public (`likeCount` beside a post and a comment, #49); who liked is
    // nobody's to see (no list of likers), and whether the reader liked it is the reader's alone,
    // on an owner-only route (`GET /me/likes/posts/:postId`, ADR-0076). So a public shape never
    // says that somebody liked something (`liked`, `likedBy`, `isLiked`, `likedByMe`) nor lists
    // likers (`likers`, `likerIds`) — not even the reader's own flag, which would make a public
    // answer differ by who asks. `myLikes` is a person's by the fills item's `my`.
    fields: [['liked'], ['liker'], ['likers']],
  },
  {
    id: 'identity-verification',
    name: '본인확인 기록',
    basis: 'D8, ADR-0069 결정 1(#57-3), ADR-0070',
    // The SMS verification (#183, ADR-0070) is stored: a public shape never says whether, when or
    // how an account verified (`verified`, `verifiedAt`, `verification`), nor carries a code
    // (`otp`) or the client address a code was asked from (`ip`, `clientIp`: the record keeps it,
    // owner decision 2026-10-18). The verified number is `phone` above and the real name
    // `real-name`. The account's own `GET /me` is an owner-only route, which this list does not
    // read.
    fields: [
      ['verification'],
      ['verifications'],
      ['verified'],
      ['identity'],
      ['otp'],
      ['ip'],
      ['ips'],
      ['kyc'],
      ['ci'],
      ['di'],
      ['birth'],
      ['birthday'],
      ['carrier'],
    ],
  },
  {
    id: 'consent',
    name: '약관 동의 기록(항목·문서 판·동의 시각·IP·기기 정보)',
    basis: 'ADR-0069 결정 1(#57-5), ADR-0072',
    // What an account agreed to and when, and the client address and browser (User-Agent) the
    // record keeps (#58): a public shape never says whether or when somebody consented
    // (`consents`, `consentedAt`, `marketingConsent`, `agreedAt`) nor carries a User-Agent
    // (`userAgent`). The address is `ip` in identity-verification above. The account's own
    // `GET /me` shows it its answers (never the address or the browser) on an owner-only route,
    // which this list does not read.
    fields: [
      ['consent'],
      ['consents'],
      ['consented'],
      ['agreed'],
      ['agreement'],
      ['agreements'],
      ['user', 'agent'],
      ['user', 'agents'],
    ],
  },
  {
    id: 'former-nickname',
    name: '이전 닉네임(바꾸거나 비운 닉네임)',
    basis: 'ADR-0069 결정 3(#37-3·#37-16), 결정 1(#57-6)',
    // A nickname an account gave up is held from others for 30 days (#58), and never shown: the
    // public sees the current nickname only, on old posts too (#37-3). A public shape never names
    // an account's former nicknames or when it changed one (`previousNickname`, `nicknameHistory`,
    // `nicknameChangedAt`, `releasedNickname`).
    fields: [
      ['previous', 'nickname'],
      ['previous', 'nicknames'],
      ['former', 'nickname'],
      ['former', 'nicknames'],
      ['old', 'nickname'],
      ['old', 'nicknames'],
      ['nickname', 'history'],
      ['nickname', 'histories'],
      ['nickname', 'changed'],
      ['nickname', 'change'],
      ['nickname', 'changes'],
      ['released', 'nickname'],
      ['released', 'nicknames'],
      ['nickname', 'hold'],
      ['nickname', 'holds'],
    ],
  },
  {
    id: 'proposal',
    name: '시장 제안(내용·상태·사유·메모)과 제안자',
    basis: 'ADR-0069 결정 4(#77 공개 범위), 결정 3(#37-11)',
    // Only the proposer and the operators see a proposal (#77): a public shape never carries one
    // or says who proposed a market (`proposal`, `proposals`, `proposalId`, `proposer`,
    // `proposedBy`, `proposerNickname`), and a market opened from one does not name it. The words
    // of the form itself (a YES condition, sources) are a market's too and are not listed. The
    // proposer's own `GET /me/proposals` is an owner-only route, which this list does not read.
    fields: [['proposal'], ['proposals'], ['proposer'], ['proposers'], ['proposed']],
  },
  {
    id: 'dispute',
    name: '판정 이의의 제출자와 제출 본문(근거 링크·사유)',
    basis: 'ADR-0093 결정 1(#173 13항: 이의 제출자와 제출 본문은 비공개), ADR-0104',
    // A 판정 이의 (#175) is its submitter's and the operators': the submitter reads their own on
    // MY (`GET /me/disputes`, `links` and `reason`), the admin screens name the `submitter`. A
    // public shape never names who disputed (`submitter`, `submittedBy`, `disputer`,
    // `disputedBy`), carries a dispute's body (`disputeReason`, `disputeLinks`, `disputeText`) or
    // says a dispute is somebody's (`myDispute`, `userDisputes`, `viewerDispute`) — not even the
    // reader's own, which would make a public answer differ by who asks. The market's own dispute
    // fields are public (`disputeDeadline`, `disputeOpen`, `disputeUnderReview`, #173 items 6·12),
    // and so are the count, the statuses and the decision reasons #24 publishes under names of
    // their own (#173 item 13); the body's bare `links` and `reason` are a judgement's and a
    // refusal's words too.
    fields: [
      ['submitter'],
      ['submitters'],
      ['submitted', 'by'],
      ['disputer'],
      ['disputers'],
      ['disputant'],
      ['disputants'],
      ['disputed', 'by'],
      ['dispute', 'reason'],
      ['dispute', 'reasons'],
      ['dispute', 'link'],
      ['dispute', 'links'],
      ['dispute', 'body'],
      ['dispute', 'text'],
      ['dispute', 'content'],
    ],
    owned: { words: ['dispute', 'disputes'], whose: WHOSE_OR_VIEWER },
  },
  {
    id: 'auth-secret',
    name: '인증 정보(비밀번호·세션·토큰)',
    basis: 'N04 §2',
    // #37 sets how far 인증 정보 reaches; these are what it means whatever the answer.
    fields: [
      ['password'],
      ['passwords'],
      ['session'],
      ['sessions'],
      ['token'],
      ['tokens'],
      ['secret'],
      ['secrets'],
      ['hash'],
    ],
  },
  {
    id: 'risk-flag',
    name: '내부 위험 플래그(운영 조치·제재의 기록과 반복 링크의 운영 검토 목록 포함)',
    basis: 'N04 §2, ADR-0069 결정 2(#45-12)·결정 3(#37-8), ADR-0081, ADR-0083',
    // #187's repeated-link review list (`link_flags`, ADR-0083) is one too: which posts and
    // comments were put on it, why and when are the operators' (`GET /admin/link-flags`), and a
    // public post or comment never says it was flagged (`flagged`, `linkFlags`), nor that a link of
    // it repeats (`repeatedLink`). The write limits' records (`write_limit_events`) are nobody's to
    // read: a refusal tells its writer alone when to write again.
    fields: [
      ['risk'],
      ['flag'],
      ['flags'],
      ['flagged'],
      ['fraud'],
      ['classification'],
      ['classifications'],
      ['classification', 'revision'],
      ['classification', 'cutoff'],
      ['fill', 'classification'],
      ['fill', 'classifications'],
      ['excluded'],
      ['suspicious'],
      // #98 is an operator-only candidate report, never an automatic public judgement.
      ['trading', 'anomaly'],
      ['trading', 'anomalies'],
      ['anomaly', 'candidates'],
      ['round', 'trip'],
      ['human', 'pair'],
      ['abuse'],
      ['needs', 'review'],
      ['blocked'],
      ['banned'],
      ['suspended'],
      ['restricted'],
      ['restriction'],
      ['restrictions'],
      ['repeated', 'link'],
      ['repeated', 'links'],
      // #50 (ADR-0081): the operators' actions on a member — a warning among them — are the
      // sanction record #37-8 keeps to the member and operators (ADR-0069 decision 2 #45-12: «내부
      // 위험 플래그로 보고 … 공개 응답 어디에도 싣지 않는다»). The writing (#185) and the account
      // restriction (#139) join the same record.
      ['sanction'],
      ['sanctions'],
      ['sanctioned'],
      ['warning'],
      ['warnings'],
      ['warned'],
      ['penalty'],
      ['penalties'],
    ],
  },
  {
    id: 'author-holding',
    name: '글 작성자의 보유 방향·주문',
    basis: 'N04 §2, N05 §2, ADR-0069 결정 3(#37-13), ADR-0073',
    // Posts exist (#46): writing and trading are independent, and a post never carries what its
    // author holds or ordered (N05 §2 «보유 포지션이나 주문은 자동 첨부하지 않는다», #37-13 no
    // chosen direction either). The author of a public post is its public id, nickname, image and
    // 운영자 mark only (ADR-0069 decision 5); `positions`, `orders` and the like are caught above
    // whoever they belong to.
    fields: [
      ['author', 'position'],
      ['author', 'positions'],
      ['author', 'holding'],
      ['author', 'holdings'],
      ['author', 'side'],
      ['author', 'outcome'],
      ['author', 'order'],
      ['author', 'orders'],
    ],
  },
  {
    id: 'moderation',
    name: '운영 조치의 표시와 사유(숨긴 것과 그 사유, 조치한 운영자)',
    basis: 'ADR-0069 결정 2(#45-5·#45-13), ADR-0080',
    // A hidden post or comment shows the public its placeholder alone ('운영 정책에 따라 숨긴
    // 글입니다', #45-5) and leaves every public list; that it was hidden and why is the author's to
    // read, on MY '내 글' (`GET /me/posts`, `GET /me/comments`: `hidden` and its `reason`, #51), and
    // who hid it is nobody's but operators' (#45-13). A public shape never marks an item hidden
    // (`hidden`, `hiddenAt`, `isHidden`), carries a hiding's reason (`hiddenReason`, `hideReason`)
    // or names a moderation or its moderator — the public tells a hidden post by its `state` alone.
    fields: [
      ['hidden'],
      ['hide'],
      ['hiding'],
      ['moderation'],
      ['moderations'],
      ['moderated'],
      ['moderator'],
      ['moderators'],
    ],
  },
  {
    id: 'reports',
    name: '신고(신고자·신고 수·신고 내용·처리 결과)',
    basis: 'N04 §6, ADR-0069 결정 2(#45-10·#45-13), ADR-0056 결정 1-2, ADR-0081',
    // A report is its reporter's and operators' (#50): the reporter reads their own reports and
    // their results on MY (`GET /me/reports`), every admin reads every report (ADR-0056 1-2), and
    // nobody else reads any — not the member reported, who never learns who reported (#45-10,
    // #45-13), and not the public, which never sees whether or how often anything was reported
    // (N04 §6; #45-10 «자동 숨김 없다»: a count of reports decides nothing either).
    fields: [['report'], ['reports'], ['reported'], ['reporter'], ['reporters'], ['reporting']],
  },
  {
    id: 'market-maker',
    name: '시장별 운영 마켓메이커의 참여 여부·설정·재고·손익·위험',
    basis: 'ADR-0058(#180 결정 1의 20), N04 §2',
    // Admins see these (#182); the public sees neither whether a market has a bot nor its
    // budget, loss limit, b, ladder settings, inventory or risk.
    fields: [
      ['bot'],
      ['bots'],
      ['market', 'maker'],
      ['market', 'makers'],
      ['liquidity'],
      ['current', 'liquidity', 'version'],
      ['opened', 'liquidity', 'version'],
      ['budget', 'coin'],
      ['liquidity', 'b'],
      ['liquidity', 'setting'],
      ['liquidity', 'settings'],
      ['liquidity', 'config'],
      ['max', 'loss'],
      ['worst', 'loss'],
      ['capital'],
      ['invested', 'coin'],
      ['recovered', 'coin'],
      ['funds', 'coin'],
      ['safety', 'ticks'],
      ['safety', 'spread'],
      ['inventory'],
      ['utilization'],
      ['allocated'],
      ['allocation'],
      ['recall'],
      ['vault'],
      ['treasury'],
      ['concentration'],
      ['posted', 'qty'],
      ['fill', 'bp'],
      ['combined', 'gap'],
      ['open', 'ms'],

      ['control', 'generation'],
      ['demand', 'snapshot'],
      ['before', 'desired', 'enabled'],
    ],
    // Current facts and retained non-personal cumulative observations are admin-only (#182).
  },
  {
    id: 'account-type',
    name: '계정 유형(사람 계정과 운영 마켓메이커의 구분)',
    basis: 'ADR-0107 결정 5(#179·#119 행), 결정 2(#73 11항), ADR-0108',
    // Whether an account is a person's or the 운영 마켓메이커 (#115) is kept on its account and,
    // from #119, on its fill records, and never said in a public answer (ADR-0107 결정 5 #179·#119
    // 행): the operator's account has no public face at all, and whether a fill's other side was
    // operating liquidity is #122's and #123's to decide (M11). A public shape never carries an
    // account's type (`accountType`, `account_kind`) or says whether one is a person (`isHuman`,
    // `humanAccount`); an author's `kind` (member or closed) is a profile's state, not this.
    fields: [['account', 'type'], ['account', 'types'], ['account', 'kind'], ['human'], ['humans']],
  },
  {
    id: 'operation-records',
    name: '운영 목록·작업 이력·정산 실패 기록(시도 수·마지막 오류·회수 시도·재시도 결과)',
    basis: 'ADR-0056 결정 1-2(#171), ADR-0121, ADR-0163(#145), N04 §6',
    // The operators' queue and work records (#145) are every admin's and no one else's: the
    // public keeps only `payoutDelayed` (ADR-0121) — never the attempts, the stored error, a
    // recall's attempts, a retry's outcome or a history entry's reason basis.
    fields: [
      ['settlement', 'last', 'error'],
      ['settlement', 'attempts'],
      ['recall', 'attempts'],
      ['reason', 'basis'],
      ['retry', 'outcome'],
    ],
  },
  {
    id: 'observation-metrics',
    name: '관측 지표(주별 코호트·전환·처리 시간 집계)',
    basis: 'ADR-0167 결정 5의 9(95-10), ADR-0169(#96), N04 §6',
    // The weekly observation metrics (#96) are aggregates for admins only (95-10 "관리자 화면에서
    // 주·지표별 비율과 분자·분모 수만 본다 … 회원 화면에는 보이지 않는다"): no public or owner shape
    // carries the report-handling durations, the pending targets or the after-settlement cohort.
    // Runs of the answer's own field names (`medianMs`, `p90Ms`, `pendingTargets`,
    // `reportHandling`, `afterSettlement`, and #151's `resultView`, `visitsSince`,
    // `visitsPurgedThrough` — `revisit` and `revisited` are the `market-visits` item's); not
    // `first fill` (the public `firstFillAt`).
    fields: [
      ['median', 'ms'],
      ['p90', 'ms'],
      ['pending', 'targets'],
      ['report', 'handling'],
      ['after', 'settlement'],
      ['result', 'view'],
      ['visits', 'since'],
      ['visits', 'purged'],
    ],
  },
  {
    id: 'market-visits',
    name: '방문 기록(특정 계정이 연 시장 상세와 그 날짜)',
    basis: 'ADR-0167 결정 6·결정 5의 9(151-3·95-10), ADR-0170(#151), ADR-0064 결과 3',
    // Which market details an account opened and on which Korean date (`market_visits`, #151) are
    // kept for the two admin cohorts' weekly counts alone (ADR-0167 결정 6 "지표에만 쓴다"; 95-10):
    // no public, owner or realtime shape says that somebody visited or revisited a market, lists
    // visitors, or counts a market's visits (`visit`, `visits`, `visited`, `visitor`, `revisit`,
    // `lastVisit`, `visitedAt`) — no per-account or per-market view of them exists, admin
    // included (ADR-0064 결과 3's #151 line). A name that says views are somebody's (`userViews`,
    // `myView`, `viewerViews`) is a person's; `review`, `preview` and `overview` are their own
    // words and stay public.
    fields: [
      ['visit'],
      ['visits'],
      ['visited'],
      ['visitor'],
      ['visitors'],
      ['revisit'],
      ['revisited'],
    ],
    owned: { words: ['view', 'views'], whose: WHOSE_OR_VIEWER },
  },
  {
    id: 'signup-allowlist',
    name: '가입 허용 목록(폐쇄 테스트에 미리 넣은 번호의 해시·항목·넣은 시각과 목록 밖 본인확인 수)',
    basis: 'ADR-0174(#330; 330-5·330-8), ADR-0171 133-7, ADR-0071',
    // The closed test's 가입 허용 목록 (#330) is the admins' alone: no public, owner or realtime
    // shape says whether a number or an account is on it, lists its entries or counts them
    // (`allowlist`, `allowlisted`, `allowList`). A member learns only their own number's answer,
    // and only after its code matched (PHONE_VERIFICATION_NOT_ALLOWED `not_listed`, a value — no
    // field names it).
    fields: [['allowlist'], ['allowlisted'], ['allow', 'list']],
  },
];

export interface PrivateFieldHit {
  readonly item: PrivateDataId;
  /** The run of words that matched, joined with spaces. */
  readonly words: string;
}

function containsRun(words: readonly string[], run: readonly string[]): boolean {
  for (let start = 0; start + run.length <= words.length; start++) {
    if (run.every((word, offset) => words[start + offset] === word)) return true;
  }
  return false;
}

/** The words of `owned` a name holds, whose first: `user fills`. */
function ownedIn(words: readonly string[], owned: PrivateData['owned']): string | undefined {
  const whose = words.find((word) => owned?.whose.includes(word));
  const thing = words.find((word) => owned?.words.includes(word));
  return whose === undefined || thing === undefined ? undefined : `${whose} ${thing}`;
}

/** The private data a field name carries. Empty when it is clean. */
export function findPrivateField(name: string): PrivateFieldHit[] {
  const words = identifierWords(name);
  return PRIVATE_DATA.flatMap((item) => {
    const owned = ownedIn(words, item.owned);
    return [
      ...item.fields
        .filter((run) => containsRun(words, run))
        .map((run) => ({ item: item.id, words: run.join(' ') })),
      ...(owned === undefined ? [] : [{ item: item.id, words: owned }]),
    ];
  });
}
