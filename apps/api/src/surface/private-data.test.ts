/**
 * #113 at run time, against the docker `test` profile. Account A's private data is in the
 * database — email, nickname and time zone, its 본인확인 (verified phone, real name, the code's
 * hash), its start Coin (#70: the grant, its amount and the keyed hash of A's number), its
 * number's entry on the 가입 허용 목록 (#330: the same hash and the entry's id), a re-grant (#74: its id, its request id and its amount, the six re-grant settings decided), password
 * and session, a balance and a ledger memo, orders and the fill one of them got against another
 * account's resting order, a position with its PnL, a payment, two watched markets (#89), a
 * recorded search (#15), its visits of a market's detail on two Korean dates with the visit
 * collection's start (#151), its consent records with the address and browser they came with, a
 * nickname it gave up (#58), a post with an image on the market it trades (#46), comments under
 * it (#48) and A's likes of both, made with the keyed hash of A's number (#49), a pinned notice
 * whose operator — its writer, editor and pinner, and its image's uploader — is A, with an earlier
 * version kept for operators, and a notice A wrote and never pinned, which is not public (#138),
 * a 소개 and an interest category on A's public profile (#41), an operator's hiding of A's post
 * with its reason (#50), a report A filed and a report another member filed on A's post (#50), a
 * writing restriction A was given and an operator lifted, with the lift's reason (#185), an
 * account restriction A was given and lifted, each step approved by another admin, a request to
 * restrict A again that waits for its approval (#139), two market proposals (#77): one 접수,
 * one adopted into the open market every public call reads, with the operators' internal memo on
 * it, and rule supplements of that market A asked for (#80): one approved, with its 정산 영향 검토
 * and the approver's reason, one an admin rejected with a reason, and one waiting; and two pauses
 * of that market A made, each resumed at A's request by another admin (#114) — both for a basis
 * change, the second's early close reviewed 판정 불가 rejected first — each with its note, review
 * and reasons, and another market in the theme below A paused for an early result with its
 * publication instant and another admin closed early at A's request (an early result's pause is
 * not resumed since ADR-0223), with its note and reasons; and a market judged at A's registration
 * (#152):
 * one VOID registration of A's an admin rejected, then a judgement on a fallback source another
 * admin approved — its description, evidence links, collection instant, fallback reason, the
 * approved grounds and publication public in the detail since #24, the approval reasons and
 * identities still private, its version and dispute deadline public since #175 — a 판정 이의 A
 * submitted on it with a fill, which the admin dismissed with a reason, and the market confirmed
 * at its deadline; and a PROVISIONAL market in the same theme, its deadline ahead, where A has a
 * fill and a pending 판정 이의 (#175: the submitter and the body — the links and the reason — are
 * A's and the operators' alone, the decider the operators' alone, #173 item 13); and one more
 * there whose v1 a 판정 정정 A registered replaced, another admin approving it (#176: v1's grounds,
 * the 정정 사유 and grounds of both versions public in the detail since #24, both approvals
 * and their identities still private); and 판정 지연 기록 A made (#142) — two on a CLOSED market past its scheduled
 * judgement, and on a PROVISIONAL one a waiting 판정 정정 holds past its deadline one made while it was
 * CLOSED and one on its version: the detail shows the current record's reason and next review time
 * and previous reasons and review times in judgingRecord (#24), never who recorded one, when
 * or its id (#173 item 13, decision 3); and on A's settling market a failed payout an operator
 * retried with a reason (#145): its attempts, stored error and the retry's reason are the
 * operators', the public detail saying `payoutDelayed` alone (ADR-0121). Then:
 * - every registered public route (registry.ts) is called anonymously, as another account B and
 *   as A itself, and no answer may hold one of A's values or a field PRIVATE_DATA names, nor a
 *   field naming an excluded feature or keeping a probability — except that a route registered
 *   as showing a person (`showsPerson`: a post's or a comment's author, a profile's member,
 *   ADR-0069 decision 5) may hold A's nickname and public id, and must, so the allowance is not
 *   vacuous. Only the market detail may carry the explicit JUDGING_RECORD_LABELS allowlist
 *   (#24), never an operator identity, approval reason or dispute submission. Every public route
 *   about one market is called with the early-closed market too, whose detail alone may carry
 *   its publication instant;
 * - every registered owner-only route is called as B, aimed at A wherever it takes an id or an
 *   account — in its path, its query (a page cursor made from A's row) or its body — and no
 *   answer may hold A's values; the same request as A shows them, so the check is not blind
 *   (N04 §7 "다른 사용자가 비공개 자산·주문을 조회할 수 없어야 한다"). A's own answer is
 *   looked at for one more thing: it may not hold what nobody is shown (`NEVER_SHOWN`: the keyed
 *   hash of A's number, the code hash and client address of A's 본인확인, the client address and
 *   browser of A's consents, A's former nickname, the internal memo on A's proposal). The field
 *   names in it
 *   are not looked at: the excluded-feature names are the public API's (owner decision
 *   2026-10-14 #113);
 * - every better-auth route that answers with an account's data (AUTH_ROUTES `answersAccount`)
 *   is called anonymously and as B, aimed at A, and neither answer may hold A's values; A's own
 *   answer shows A's values and none of `NEVER_SHOWN`;
 * - the market room is listened to, anonymously and as B, while A's own events are published and
 *   smuggled onto the market channel and the API publishes real market events: a pause (#114),
 *   the approval of a judgement A registered, which publishes its provisional result (#152), the
 *   dismissal of A's pending 판정 이의, which republishes the market's unchanged status (#175), the
 *   approval of a 판정 정정 of that judgement A registered, which publishes the new version's
 *   result under a new key (#176), a 판정 지연 기록 of the delayed market, which republishes
 *   its unchanged status (#142), the approval of a judgement of the early-closed market, which
 *   publishes its provisional status (#152, ADR-0223: its pause's publication instant stays in its
 *   detail), a member's resting order (`market:book`, #179) and another member's order that fills
 *   against it (`market:trade` and `market:tick`, #121).
 *
 * The routes come from the registry, which registry.test.ts holds to the module graph; this file
 * only knows how to call them. A route whose parameters, query keys or body it does not know
 * fails the run until a case is written here.
 */
import { randomInt, randomUUID } from 'node:crypto';
import {
  ledgerKeys,
  lockForOrder,
  lockMarket,
  recordLedgerEntry,
  schema,
  settleMarketPositions,
} from '@buddha/db';
import {
  closeMarketEarly,
  completeOnboarding,
  createApprovalRequest,
  createCategory,
  createConsents,
  createCorrectedMarket,
  createCorrectionRequest,
  createDispute,
  createFillRecord,
  createJudgementDelay,
  createMarket,
  createMarketLink,
  createMarketMakerAccount,
  createMarketNews,
  createMarketPause,
  createComment,
  createCommentLike,
  createMedia,
  createModerationAction,
  createNotice,
  createOrder,
  createPauseDecision,
  createPhoneVerification,
  createPost,
  createPostLike,
  createProfileImage,
  createJudgementRequest,
  createProposal,
  createProvisionalMarket,
  createReport,
  createSupplementedMarket,
  createSupplementRequest,
  createSearch,
  createTestNotification,
  createSettlementRecord,
  createSignupAllowlistEntry,
  createStartGrant,
  createTheme,
  createThemeMarket,
  createThemeNotice,
  createUser,
  createVisit,
  createWatch,
  fundMarketMakerFunds,
  mintTestPairs,
  openOrderIntake,
  resolveMarketNow,
  readVisits,
  resumeMarket,
  setReleaseSetting,
  setVisitCollectionStart,
} from '@buddha/db/test';
import {
  CONSENT_ITEMS,
  DISPUTE_WINDOW_SETTING,
  PAGE_LIMIT_MAX,
  REGRANT_SETTINGS,
  currentConsentVersion,
  REALTIME_EVENT_REGISTRY,
  REALTIME_EXCEPTION_EVENT,
  REALTIME_NAMESPACE,
  encodeKeyset,
  encodeTupleCursor,
  findExcludedIdentifier,
  findPrivateField,
  marketChannel,
  namesPersonalProbability,
  type AdminMarket,
  type Notification,
  type UserRealtimeEvent,
} from '@buddha/shared';
import { eq, isNotNull } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { io, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { AUTH, AUTH_BASE_PATH } from '../auth/auth.js';
import { PhoneHasher } from '../identity/phone-hash.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import {
  discoverAuthRoutes,
  discoverRoutes,
  queryKeysOf,
  type DiscoveredRoute,
} from '../test/routes.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep } from '../test/wait.js';
import { AUTH_ROUTES, OWNER_ROUTES, PUBLIC_ROUTES } from './registry.js';

/** setup-env.ts fixes WEB_ORIGIN to this. */
const ORIGIN = 'http://localhost:3000';

type MarketRow = typeof schema.markets.$inferSelect;
type ThemeRow = typeof schema.themes.$inferSelect;

/**
 * One of A's values. `text` is looked for anywhere in an answer (ids, addresses, names, keys);
 * `amount` is a whole number, and matches a JSON value equal to it or a number written into a
 * string or a key (numbersIn: '잔액은 7,654,321 Coin입니다', 'balance=7654321'), so a uuid that
 * happens to hold its digits is not a leak.
 */
interface Sentinel {
  readonly label: string;
  readonly value: string;
  readonly kind: 'text' | 'amount';
}

interface Fixture {
  a: TestUser;
  b: TestUser;
  admin: TestUser;
  /**
   * Open; A holds a position in it, has two orders in it and one fill, and watches it (#89) — so
   * every public call and market-room event about it runs against A's user id and nickname with
   * A among its watchers: a public answer naming who watches a market would carry them. An admin
   * linked it to one other open market (#65), which its 관련 시장 lists. Opened with rule v1 and
   * supplemented once at A's request (#80), so its detail carries a rule version history; two
   * later supplements A asked for were never approved — one rejected, one waiting. Paused twice by
   * A and resumed each time at A's request (#114), so it is open again with a pause history only
   * operators read. The 운영 마켓메이커 rests a NO bid in it (#179's watch value, ADR-0107 결정 5
   * '#179·#119'): its public book shows the level, never the account or the order.
   */
  market: MarketRow;
  /** The open market linked to `market` (#65): the one item of `market`'s 관련 시장. */
  relatedMarket: MarketRow;
  /**
   * The admin's news item on `market` (#82, ADR-0184): the one item of its 관련 소식, so that
   * answer's field names are checked on an item rather than an empty list, and an answer naming
   * the admin who added it would carry the admin's id.
   */
  news: { id: string };
  /**
   * A's post on `market` with A's image in it (#46): what the post routes and the image route are
   * called with, so their answers name A as the author and serve A's upload.
   */
  post: { id: string; mediaId: string };
  /**
   * A's 댓글 under that post (#48), with a 대댓글 of A's under it: what the comment routes are called
   * with, so the comment list names A as an author and B's refused writes aim at A's comment.
   */
  comment: { id: string };
  /**
   * A pinned notice (#138) whose operator is A in every record the API keeps — A wrote, edited and
   * pinned it (`admin_actions`) and uploaded its image — though A holds no admin role: what the
   * notice routes are called with, so an answer naming the notice's operator would carry A.
   */
  notice: { id: string };
  /**
   * A's public id (#46): the profile route (#41) is called with it, so its answer is A's public
   * profile, and the person routes may show it.
   */
  publicId: string;
  /** A's 소개 (#41): public, shown on A's profile — not a sentinel. */
  bio: string;
  /**
   * A's profile image (#141): its id is in every public face of A (`imageUrl`), so the person
   * routes may show it and no other may — a sentinel like A's nickname and public id.
   */
  profileImageId: string;
  /**
   * A published theme (#81) holding A's market and a resolved one, with a notice: the theme
   * routes answer items, a market card, a result and the theme `market`'s detail links to.
   */
  theme: ThemeRow;
  /**
   * The resolved market in `theme`: the one row of its results list. Judged as the routes leave it
   * (#152): A registered a VOID an admin rejected, then a YES on a fallback source another admin
   * approved, and the worker confirmed it at its dispute deadline — so a public answer carrying
   * the registration, the evidence or who registered or approved it would carry A's values.
   */
  judgedMarket: MarketRow;
  /**
   * PROVISIONAL (#175), its 이의 기한 a day ahead, in `theme` too — so the theme's market cards
   * carry its public deadline, version and '이의 검토 중' — where A has a fill and a pending 판정
   * 이의 (`dispute`): what the dispute routes are called with.
   */
  disputedMarket: MarketRow;
  /** A's pending 판정 이의 on `disputedMarket`: the id B's retract names. */
  disputeId: string;
  /**
   * PROVISIONAL at version 2 (#176), in `theme` too: its v1 corrected at A's registration — so a
   * public answer carrying v1's grounds, the 정정 사유 or the correction's grounds, either
   * approval's reason or id, or who registered it, would carry A's values; its card and its detail
   * carry v2, its result and deadline alone.
   */
  correctedMarket: MarketRow;
  /**
   * CLOSED past its scheduled judgement (#142), in `theme` too, with two 판정 지연 기록 A made: the
   * earlier one history, the newer one current — whose reason and next review time
   * (`delays.closed`) its detail shows, and nothing else of either record.
   */
  delayedMarket: MarketRow;
  /**
   * PROVISIONAL, a waiting 판정 정정 holding it past its 이의 기한 (#142), in `theme` too, with a
   * record A made while it was CLOSED (another episode's: history) and one A made on its version
   * (current: `delays.held`).
   */
  heldMarket: MarketRow;
  /**
   * CLOSED early at A's request (#114), in `theme` too: A paused it for an early result, with the
   * instant the result was published — public in its detail (#24) and in no other answer, its
   * card, the other routes about it and its room included — and another admin approved the 조기
   * 마감 (an early result's pause is not resumed, ADR-0223).
   */
  earlyClosedMarket: MarketRow;
  /** The current records' public reason and next review time, by market. */
  delays: Record<'closed' | 'held', { reason: string; nextReviewAt: string }>;
  /**
   * Closed, and on A's watchlist alone (#89). Closed so no public call here lists it — `GET
   * /markets` is called without a query and lists open markets, and the detail routes are called
   * with `market` — and so its id or slug in an answer can only come from A's watch: a public
   * answer listing what A watches would carry them.
   */
  watched: MarketRow;
  /** The watched market's category slug, the value B's list is filtered by. */
  watchedCategory: string;
  /** A's recorded search (#15): the id B's delete names, its term a sentinel. */
  searchId: string;
  /**
   * Closed, and opened by A alone (#151, ADR-0170): A's two visits of its detail — on two Korean
   * dates nobody else's record holds — are the only rows naming it, so its id or slug in an answer
   * could only come from A's visits. B's refused visit names it.
   */
  visited: MarketRow;
  /**
   * A's unread notification (#53, ADR-0157; a test type through the real write path), its label a
   * sentinel: the id B's read mark names. A has one more, older and unread too.
   */
  notificationId: string;
  /** A's 접수 proposal (#77): the id B's read and retract name. */
  proposalId: string;
  /** A's verified number (ADR-0070), digits: what B's code request names. */
  phone: string;
  /** An active category: what B's refused interest categories name (#58). */
  categoryId: number;
  paymentId: string;
  /** A's filled order on `market` (#119): its id and its request id, what B's reads name. */
  filledOrderId: string;
  filledOrderKey: string;
  /** A's re-grant's request id (#74, ADR-0155): what B's refused request sends. */
  regrantKey: string;
  /**
   * A's resting order on `market` (#119): what B's cancel names (#178). A row with no lock
   * (`createOrder`), so no step here may cancel it: B's cancels are refused before they reach it.
   */
  openOrderId: string;
  /**
   * A's sale (#124): the fill of A's immediate sell to B's resting bid, on a closed market of its
   * own, with the record of what it realised — A's figure, which B reads the same fill without.
   */
  soldFillId: string;
  /**
   * The closed market of A's buy from B (#69): A's ledger row of that fill — its TRADE_FILL, a
   * 매수 체결 — names it and A's own order of the fill ('traded order id'); B's row of the same
   * fill names B's.
   */
  tradedMarketId: string;
  /**
   * SETTLING, where A held the losing contract (#124): A's settlement record — a zero payout —
   * is what `GET /me/settlements` is called with.
   */
  settledMarket: MarketRow;
  /** Page cursors made from A's rows: a page from there holds A's newest row and the older ones. */
  cursors: {
    ledger: string;
    /** Past A's later order by arrival (#119). */
    orders: string;
    /** Past A's fill (#119). */
    fills: string;
    /** Past A's settlement record (#124): its payout time, the YES key and its market. */
    settlements: string;
    payments: string;
    watchlist: string;
    posts: string;
    comments: string;
    /** A's report (#50). */
    reports: string;
    /** The action an operator took on A (#50). */
    actions: string;
    proposals: string;
    /** A's newer 판정 이의 (#175), so the page holds both of A's. */
    disputes: string;
    /** Past A's newer notification (#53), so the page holds both of A's. */
    notifications: string;
  };
  sentinels: readonly Sentinel[];
}

/** The cursor of a page that starts just after `row`, so the page holds it: A's row, by its id. */
function cursorAfter(row: { createdAt: Date; id: string | number }): string {
  return encodeKeyset({ createdAt: new Date(row.createdAt.getTime() + 1), id: String(row.id) });
}

/** The largest page, so A's page holds every row A has. */
const LIMIT = () => String(PAGE_LIMIT_MAX);

/**
 * The Korean dates of A's two visits (#151): long past, so no other value of the fixture — every
 * instant here is this year's — and no id (a uuid has no `-dd-` group) can hold one.
 */
const VISIT_DATES = ['2019-03-12', '2019-03-14'] as const;

/** Letters only, so the value passes the real-name rule as typed by a person would. */
function letters(count: number): string {
  return Array.from({ length: count }, () => String.fromCharCode(97 + randomInt(26))).join('');
}

/**
 * A's amounts, seven digits each that no other number of a test answer is likely to be: they are
 * looked for inside text as well (leakedValues).
 */
const AMOUNTS = {
  available: 7_654_321n,
  locked: 4_826_159n,
  positionQty: 8_642_097,
  costBasis: 2_718_281n,
  realizedPnl: 3_141_593n,
  startGrant: 5_317_029n,
  /** What A's sale realised (#124): on A's own fill line, never on the buyer's. */
  fillPnl: 6_283_185n,
  /** A's settlement record (#124): the contracts held at settlement and their remaining cost. */
  settlementQty: 1_618_033,
  settlementCost: 5_772_156n,
  /**
   * A's re-grant (#74): its amount, and so what A's status says A got by re-grants in all — a
   * record's figure, not the release setting's (which the status shows everyone).
   */
  regrant: 2_236_067n,
} as const;

/**
 * The six re-grant settings' test values (#74, ADR-0155): any decided values open the status
 * reads; none of them is one of A's figures, which they appear beside.
 */
const REGRANT_TEST_VALUES: Readonly<Record<keyof typeof REGRANT_SETTINGS, number>> = {
  thresholdCoin: 100,
  amountCoin: 1_000,
  waitHours: 0,
  periodDays: 30,
  periodLimit: 3,
  totalCapCoin: 50_000_000,
};

/**
 * The fill everyone may see: anonymous, so its numbers are public (N01 §5; #121: a YES buy, so its
 * YES value is its price).
 */
const PUBLIC_FILL = { qty: 13, amountCoin: 793n, priceCoin: 61 } as const;

const routes = discoverRoutes();

function routeOf(key: string): DiscoveredRoute {
  const route = routes.find((candidate) => candidate.key === key);
  if (!route) throw new Error(`${key} is registered but not served (registry.test.ts says so)`);
  return route;
}

// ---- reading an answer ------------------------------------------------------------------

function walk(value: unknown, visit: (key: string | null, scalar: unknown) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      visit(key, undefined);
      walk(item, visit);
    }
  } else {
    visit(null, value);
  }
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

/**
 * A whole number written in text, plain or grouped by thousands, with or without a sign, a unit
 * or decimal zeros: '7654321', '7,654,321 Coin', '−3,141,593', 'balance=7654321', '7654321.00'.
 * Not the digits of a longer number ('17,654,321', '0.7654321', '7654321.5') or of a word or an
 * id ('a7654321', '7654321abc', a uuid's hex): no letter or digit of the Latin alphabet before it,
 * none after it but a 'Coin'.
 */
const NUMBER_IN_TEXT =
  /(?<![0-9A-Za-z]|\d[.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?!\d|[.,]\d|(?!Coin)[A-Za-z])/g;

/** The whole numbers `text` writes, as digits ('7,654,321 Coin' is '7654321'). */
function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER_IN_TEXT)]
    .filter((m) => m[2] === undefined || /^0+$/.test(m[2]))
    .map((m) => m[1]!.replaceAll(',', ''));
}

/** The labels of the values an answer holds. */
function leakedValues(body: string, sentinels: readonly Sentinel[]): string[] {
  const numbers = new Set<string>();
  walk(parse(body), (key, scalar) => {
    if (key !== null) {
      for (const n of numbersIn(key)) numbers.add(n);
    } else if (typeof scalar === 'number') {
      numbers.add(String(scalar));
    } else if (typeof scalar === 'string') {
      numbers.add(scalar);
      for (const n of numbersIn(scalar)) numbers.add(n);
    }
  });
  return sentinels
    .filter((sentinel) =>
      sentinel.kind === 'text' ? body.includes(sentinel.value) : numbers.has(sentinel.value),
    )
    .map((sentinel) => sentinel.label);
}

function keysOf(body: string): Set<string> {
  const keys = new Set<string>();
  walk(parse(body), (key) => {
    if (key !== null) keys.add(key);
  });
  return keys;
}

/**
 * The fields of a public answer or event that carry private data, name an excluded feature or
 * keep a probability (N02 §10). Kept paid code answers 404 while sales are closed, so paid
 * purchase is looked for too.
 */
function forbiddenFields(body: string): string[] {
  return [...keysOf(body)].flatMap((key) => [
    ...findPrivateField(key).map((hit) => `${key}: ${hit.item}`),
    ...findExcludedIdentifier(key, 'api').map((hit) => `${key}: ${hit.feature}`),
    ...(namesPersonalProbability(key) ? [`${key}: personal probability`] : []),
  ]);
}

// ---- the cases ---------------------------------------------------------------------------

/**
 * Path parameters of the public routes, by name: A's market, A's post and the image in it, the
 * notice A operated, and A's public id (the profile).
 */
const PUBLIC_PARAMS: Readonly<Record<string, (fixture: Fixture) => string>> = {
  id: (fixture) => fixture.market.id,
  idOrSlug: (fixture) => fixture.market.slug,
  postId: (fixture) => fixture.post.id,
  mediaId: (fixture) => fixture.post.mediaId,
  // A's 댓글, whose 대댓글 the reply page reads (#48, '답글 더 보기').
  commentId: (fixture) => fixture.comment.id,
  noticeId: (fixture) => fixture.notice.id,
  publicId: (fixture) => fixture.publicId,
};

/**
 * What a route that shows a person (`showsPerson`, ADR-0069 decision 5) may hold of A, the author
 * of the post it shows or the member of the profile: A's nickname — the current one (#37-3) —, A's
 * public id and A's profile image (#141, #37-6: its address). Nothing else of A: the account id,
 * the email and every other value stay sentinels there as everywhere.
 */
const PERSON_LABELS: readonly string[] = ['nickname', 'public id', 'profile image'];
/** #24 / ADR-0107: only the market detail publishes these approved, anonymous records. */
const JUDGING_RECORD_LABELS: readonly string[] = [
  'result published at',
  'judgement description',
  'judgement evidence link',
  'judgement fallback reason',
  'judgement collected at',
  'judgement published at',
  'dispute decision reason',
  'corrected v1 description',
  'corrected v1 evidence link',
  'correction reason',
  'correction description',
  'correction evidence link',
  'earlier delay reason',
  'earlier delay next review',
  'closed-era delay reason',
  'closed-era delay next review',
];

/** A post body B sends in its refused writes: one paragraph, nothing of A's. */
const B_POST_BODY = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B의 근거' }] }],
};

/**
 * Path parameters of one public route where the name means something else than in
 * PUBLIC_PARAMS: a theme route's `:id` is the theme holding A's market, and its page is read at
 * its slug, the page's address (#81).
 */
const PUBLIC_ROUTE_PARAMS: Readonly<
  Record<string, Readonly<Record<string, (fixture: Fixture) => string>>>
> = {
  'GET /themes/:idOrSlug': { idOrSlug: (fixture) => fixture.theme.slug },
  'GET /themes/:id/markets': { id: (fixture) => fixture.theme.id },
  'GET /themes/:id/results': { id: (fixture) => fixture.theme.id },
};

/** The path parameters a public route is called with. */
const publicParamsOf = (key: string) => ({ ...PUBLIC_PARAMS, ...PUBLIC_ROUTE_PARAMS[key] });

/** Bodies of the public routes that take one: A's own address, the request most about A. */
const PUBLIC_BODIES: Readonly<Record<string, (fixture: Fixture) => unknown>> = {
  'POST /auth/register': (fixture) => ({ email: fixture.a.email }),
  // An immediate buy of 3 YES on A's market (#179): it meets the other member's resting sell at
  // 62 (numbers no sentinel holds), the same for whoever asks.
  'POST /markets/:id/quote': () => ({ outcome: 'YES', side: 'buy', timeInForce: 'ioc', qty: 3 }),
};

/**
 * A's values no answer may hold, A's own included: what the server keeps about A but never shows
 * anyone — the keyed hash of A's number (ADR-0071: the identity that outlives the number, and the
 * key of every per-number limit), and the 본인확인 sends' code hash and client address
 * (ADR-0070). The response envelope strips nothing, so whatever a service returns goes out; this
 * is what catches a `phoneHash` added to `Me.startGrant` or a grant row echoed whole.
 */
const NEVER_SHOWN: readonly string[] = [
  'phone hash',
  'verification code hash',
  'verification client address',
  // #58: the consent record's client address and browser are the record's alone, and a nickname
  // given up is never shown again (#37-3) — A's own `GET /me` included.
  'consent client address',
  'consent user agent',
  'released nickname',
  // #46: what is kept of A's posts for operators only (#45-4, #45-5) — an earlier version an edit
  // replaced and a post A deleted — whoever asks, A included.
  'post revision',
  'deleted post',
  // #48: the same of A's comments — an earlier version and a deleted 댓글 that shows as its
  // placeholder ('삭제된 글입니다', a 대댓글 under it).
  'comment revision',
  'deleted comment',
  // #138: an earlier version of a notice, kept for operators only, and a notice A wrote and never
  // pinned — only a pinned notice is public (owner decision 2026-10-21).
  'notice revision',
  'unpinned notice',
  // #50: a report on A's post another member filed — nobody but operators reads it, A least of
  // all (#45-13: the reporter is never shown to the member reported) — and the operator who acted
  // on A (#45-13), whose account id is in no answer.
  'report on A',
  'moderator id',
  // #185: why an operator lifted or shortened A's writing restriction — the operators' record;
  // A reads the end as it stands, that it was lifted early or shortened and the end it was given
  // (owner decision 2026-10-23 answer 4), nothing of who changed it or why (ADR-0082).
  'lift reason',
  // #139: who approved A's account restriction and its lift and why, why it was lifted, and a
  // request to restrict A that no admin approved yet — the operators' record; A reads the
  // restriction, its reason, its end and that it was lifted, never who asked or approved (#139
  // «건 운영자는 보이지 않는다»), and nothing that is not in force (ADR-0085).
  'approver id',
  'approval reason',
  'account lift reason',
  'pending restriction request',
  // The operators' memo on a request to restrict A (owner decision 2026-10-23: never the
  // member's), and a request to restrict A its operator retracted: neither is ever A's to read.
  'account restriction memo',
  'retracted restriction request',
  // #77: the operators' internal memo is theirs alone — the proposer's own answers included.
  'proposal internal memo',
  // #80: a rule supplement's 정산 영향 검토 is the operators' record; the public history of the
  // market's rule versions names nobody and carries the text, the reason and the time alone.
  'supplement settlement impact',
  // #80: and of an approved version alone — never a decision's reason (the approval's or a
  // 반려's), nor anything of a request no one approved: a rejected one's or a waiting one's text,
  // reason and 정산 영향 검토.
  'supplement approval reason',
  'supplement reject reason',
  'rejected supplement text',
  'rejected supplement reason',
  'rejected supplement impact',
  'pending supplement text',
  'pending supplement reason',
  'pending supplement impact',
  // #145 (ADR-0163): a failed payout's stored error and an operator's retry reason are the
  // operators' records (운영 목록·작업 이력, ADR-0056 1-2) — the public keeps `payoutDelayed`.
  'settlement last error',
  'settlement retry reason',
  // #330 (ADR-0174; 330-8): A's number on the 가입 허용 목록 is the admins' record alone — its
  // keyed hash is 'phone hash' above, and the entry's id names it. Nobody's answer outside /admin
  // holds either, A's own included.
  'signup allowlist entry id',
];

interface OwnerCase {
  /** Path parameters by name, naming A's records. */
  params?: Readonly<Record<string, (fixture: Fixture) => string>>;
  /**
   * Query parameters by name, one for every key the route reads (queryKeysOf): A's records or A
   * wherever a key can name one — a page cursor made from A's row, A's id.
   */
  query?: Readonly<Record<string, (fixture: Fixture) => string>>;
  /**
   * What B sends: A's account wherever the body names one. JSON, or — a Buffer — the bytes
   * themselves under `contentType`.
   */
  body?: (fixture: Fixture) => unknown;
  /** The type of a body sent as bytes (`body` a Buffer). */
  contentType?: string;
  /** Request headers B sends besides the cookie and the body's: A's request id (#119). */
  headers?: (fixture: Fixture) => Record<string, string>;
  /** B's answer. */
  status: number;
  /**
   * A's values the same request shows A: proof they were there to leak. Left out for a
   * write, which would change A.
   */
  own?: readonly string[];
}

const OWNER_CASES: Readonly<Record<string, OwnerCase>> = {
  'GET /me': {
    status: 200,
    own: [
      'email',
      'nickname',
      'profile image',
      'time zone',
      'real name',
      'phone',
      'available balance',
      'locked balance',
      'start grant amount',
    ],
  },
  // B's cookie naming A's account: refused before anything is read or written (#58) — A's
  // nickname stays and no change of B's is spent (below).
  'PATCH /me': {
    body: (fixture) => ({ nickname: `b_${letters(8)}`, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account: nobody's consent is recorded, nobody's nickname set and no
  // start Coin granted (below).
  'POST /me/consents': {
    body: (fixture) => ({
      consents: Object.fromEntries(
        CONSENT_ITEMS.map((item) => [item, { version: currentConsentVersion(item), agreed: true }]),
      ),
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  'POST /me/onboarding/nickname': {
    body: (fixture) => ({ nickname: `b_${letters(8)}`, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // The account check refuses both before the service reads anything (no OnboardedGuard: the
  // service asks the onboarding for the step's first answer or a new value only, ADR-0078). The
  // skip — what the onboarding screen sends when it is left — answers nobody's step either.
  'POST /me/onboarding/interests': {
    body: (fixture) => ({ categoryIds: [], expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'PUT /me/interest-categories': {
    body: (fixture) => ({ categoryIds: [fixture.categoryId], expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'POST /me/password': {
    body: (fixture) => ({ newPassword: 'another-password-1', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account (and A's number): refused before a code is drawn or texted, a
  // confirmation looked up or a name written — A's record stays and nobody was texted (below).
  'POST /me/phone-verification/code': {
    body: (fixture) => ({
      realName: '다른사람',
      phone: fixture.phone,
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  'POST /me/phone-verification/confirm': {
    body: (fixture) => ({ code: '123456', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'PUT /me/real-name': {
    body: (fixture) => ({ realName: '다른사람', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account (#41): the account check refuses it before anything is read or
  // written — A's 소개 stays (below).
  'PUT /me/bio': {
    body: (fixture) => ({ bio: 'B가 쓴 소개', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account (#141): the file is the body, so the account rides in the query —
  // refused before the body is looked at; nothing is stored and A's image stays A's (below). Sent
  // as an image, as a post's upload is: the route takes no JSON (415 before any check of the
  // account — image-body.ts).
  'PUT /me/profile-image': {
    query: { expectedAccountId: (fixture) => fixture.a.id },
    body: () => Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    contentType: 'image/jpeg',
    status: 403,
  },
  // B's cookie naming A's account (#141): refused before anything is read — A's image stays, row
  // and object (below).
  'POST /me/profile-image/delete': {
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account: refused before anything is written, and A's zone stays (below).
  'PUT /me/time-zone': {
    body: (fixture) => ({ timeZone: 'Europe/Paris', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's ledger, paged from A's and filtered to A's kind, A's market and a period that holds A's
  // row (#69): B's row of that fill is a 매도 체결, so nothing of A's may come back. A's own is its
  // 매수 체결 with A's order; the memo and the start grant are shown on A's unfiltered read
  // (the fill test below).
  'GET /me/ledger': {
    query: {
      cursor: (fixture) => fixture.cursors.ledger,
      limit: LIMIT,
      kind: () => 'BUY_FILL',
      marketId: (fixture) => fixture.tradedMarketId,
      period: () => '90d',
    },
    status: 200,
    own: ['traded order id'],
  },
  // The correction controller suite also seeds real two-person corrections and checks both the
  // positive own history and the other member's empty page, including private reason sentinels.
  'GET /me/reconciliation-corrections': {
    query: { cursor: (fixture) => fixture.cursors.payments, limit: LIMIT },
    status: 200,
  },
  'GET /me/payments': {
    query: { cursor: (fixture) => fixture.cursors.payments, limit: LIMIT },
    status: 200,
    own: ['payment id'],
  },
  'GET /me/payments/:id': {
    params: { id: (fixture) => fixture.paymentId },
    status: 404,
    own: ['payment id'],
  },
  'GET /me/positions': {
    query: { status: () => 'open' },
    status: 200,
    own: ['position qty', 'cost basis', 'realized pnl'],
  },
  // B's settlement records, paged from A's on A's settled market within a period that holds A's
  // payout: B was paid nothing there, so nothing of A's may come back (#124, N04 §7). A's own
  // carry the quantity it held and its remaining cost (and the P&L, minus that cost).
  'GET /me/settlements': {
    query: {
      cursor: (fixture) => fixture.cursors.settlements,
      limit: LIMIT,
      marketId: (fixture) => fixture.settledMarket.id,
      period: () => '90d',
    },
    status: 200,
    own: ['settlement qty', 'settlement cost'],
  },
  // B's sellable figure on A's market (#179): B's own holding, none — never A's, whose answer
  // holds A's quantity (the path names a market, never an account).
  'GET /me/markets/:id/sellable': {
    params: { id: (fixture) => fixture.market.id },
    status: 200,
    own: ['position qty'],
  },
  // B's orders, paged from A's and filtered to A's market: B ordered nothing, so nothing of A's
  // may come back (#119, N04 §7). The ended ones: A's are its filled order.
  'GET /me/orders': {
    query: {
      cursor: (fixture) => fixture.cursors.orders,
      limit: LIMIT,
      marketId: (fixture) => fixture.market.id,
      state: () => 'ended',
      period: () => '90d',
    },
    status: 200,
    own: ['filled order id', 'filled order key'],
  },
  // A's order by its id and by its request id: another account's is 404, as if none (#119).
  'GET /me/orders/:id': {
    params: { id: (fixture) => fixture.filledOrderId },
    status: 404,
    own: ['filled order id', 'filled order key'],
  },
  'GET /me/orders/request/:requestId': {
    params: { requestId: (fixture) => fixture.filledOrderKey },
    status: 404,
    own: ['filled order id', 'filled order key'],
  },
  // B's fills, paged from A's on A's market and narrowed to A's order: none (the order id narrows
  // B's own side only, #123). A's own name A's order and side alone — the counterparty, its
  // order and its account type never (ADR-0107 결정 5 '#179·#119').
  'GET /me/fills': {
    query: {
      cursor: (fixture) => fixture.cursors.fills,
      limit: LIMIT,
      marketId: (fixture) => fixture.market.id,
      orderId: (fixture) => fixture.filledOrderId,
      period: () => '90d',
    },
    status: 200,
    own: ['filled order id'],
  },
  // B's cookie naming A's account, with A's request id: refused before anything is read or
  // written — no order of anybody's, and A's request id still names A's order alone (below).
  'POST /markets/:id/orders': {
    params: { id: (fixture) => fixture.market.id },
    headers: (fixture) => ({ 'idempotency-key': fixture.filledOrderKey }),
    body: (fixture) => ({
      outcome: 'YES',
      side: 'buy',
      timeInForce: 'gtc',
      limitPriceCoin: 40,
      qty: 1,
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  // B's list, paged from A's watch in the order that cursor was made for (최근 관심 등록 순) and
  // filtered to the watched market's status and category: B watches nothing, so nothing of A's
  // may come back.
  'GET /me/watchlist': {
    query: {
      cursor: (fixture) => fixture.cursors.watchlist,
      limit: LIMIT,
      status: (fixture) => fixture.watched.status,
      category: (fixture) => fixture.watchedCategory,
      sort: () => 'watched',
    },
    status: 200,
    own: ['watched market id', 'watched market slug'],
  },
  // The card batch names A on screen. B's cookie must be refused before a watch is read.
  'GET /me/watchlist/states': {
    query: {
      ids: (fixture) => fixture.watched.id,
      expectedAccountId: (fixture) => fixture.a.id,
    },
    status: 403,
    own: ['watched market id'],
  },
  // B asking about A's watched market answers B's own state, not watched (checked below): the
  // answer is the WatchState of flags and the rule (#146) with no market in it, so no `own` label
  // can show the check is not blind.
  'GET /me/watchlist/:marketId': {
    params: { marketId: (fixture) => fixture.watched.id },
    status: 200,
  },
  // B's cookie naming A's account, unwatching A's market: refused before anything is written,
  // and A's watch and its history stay (below).
  'PUT /me/watchlist/:marketId': {
    params: { marketId: (fixture) => fixture.watched.id },
    body: (fixture) => ({ watched: false, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account, turning off the 가격 변동 알림 A turned on for the open market
  // A watches (#146, ADR-0183): refused before anything is written, and A's switch stays on
  // (below). The answer is a WatchState, which can hold no sentinel: no `own`.
  'PUT /me/watchlist/:marketId/price-alert': {
    params: { marketId: (fixture) => fixture.market.id },
    body: (fixture) => ({ enabled: false, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's recent searches: B searched nothing, so nothing of A's may come back (#15, ADR-0066).
  'GET /me/search-history': {
    status: 200,
    own: ['search term', 'search id'],
  },
  // B's cookie naming A's account: refused before anything is written — B's term lands in
  // nobody's history, A's included (below).
  'POST /me/search-history': {
    body: (fixture) => ({ query: 'b-search', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account and A's entry: refused, and A's search stays (below). B naming
  // itself is checked there too: the entry is looked up among B's own rows only.
  'POST /me/search-history/:id/delete': {
    params: { id: (fixture) => fixture.searchId },
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'POST /me/search-history/clear': {
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account and the market A visited (#151, ADR-0170): refused before
  // anything is written — no row for B, none for A, and A's visits stay (below). A 204 has no
  // body, so no `own` label: no route answers a visit, A's own included.
  'POST /me/market-visits': {
    body: (fixture) => ({ marketId: fixture.visited.id, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's inbox, paged from A's newer notification (#53, ADR-0157): B was notified of nothing, so
  // nothing of A's may come back. A's own page holds A's notifications, ids and labels.
  'GET /me/notifications': {
    query: { cursor: (fixture) => fixture.cursors.notifications, limit: LIMIT },
    status: 200,
    own: ['notification id', 'notification label'],
  },
  // B's own unread count, 0: a number with no record in it, so no `own` label can show the check
  // is not blind; below, A hears A's.
  'GET /me/notifications/unread-count': {
    status: 200,
  },
  // B's cookie naming A's account and A's notification: refused before anything is read or
  // written — A's notifications stay unread (below), where B naming itself is checked too.
  'POST /me/notifications/:id/read': {
    params: { id: (fixture) => fixture.notificationId },
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'POST /me/notifications/read-all': {
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's own 수신 설정 (#56, ADR-0162): a switch per category with no record in it, so no `own`
  // label can show the check is not blind; below, A's own write shows in A's read and not in B's.
  'GET /me/notifications/settings': {
    status: 200,
  },
  // B's cookie naming A's account: refused before anything is written — A's settings stay all on
  // (below), where B's own write reaches B alone.
  'PUT /me/notifications/settings/:category': {
    params: { category: () => 'market' },
    body: (fixture) => ({ enabled: false, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account (#46): refused before anything is read or written — no post of
  // B's, A's post as it was (below). B naming itself on A's post is refused there too.
  'POST /posts': {
    body: (fixture) => ({
      marketId: fixture.market.id,
      title: 'B의 글',
      body: B_POST_BODY,
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  'PUT /posts/:postId': {
    params: { postId: (fixture) => fixture.post.id },
    body: (fixture) => ({
      title: 'B가 고친 글',
      body: B_POST_BODY,
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  'POST /posts/:postId/delete': {
    params: { postId: (fixture) => fixture.post.id },
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account (#48): refused before anything is read or written — no comment
  // of B's, A's comment as it was (below). B naming itself on A's comment is refused there too.
  'POST /posts/:postId/comments': {
    params: { postId: (fixture) => fixture.post.id },
    body: (fixture) => ({
      parentId: fixture.comment.id,
      body: 'B의 대댓글',
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  'PUT /comments/:commentId': {
    params: { commentId: (fixture) => fixture.comment.id },
    body: (fixture) => ({ body: 'B가 고친 댓글', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'POST /comments/:commentId/delete': {
    params: { commentId: (fixture) => fixture.comment.id },
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account (#49), taking back A's likes: refused before anything is read
  // or written — A's likes stay, B has none (below).
  'PUT /posts/:postId/like': {
    params: { postId: (fixture) => fixture.post.id },
    body: (fixture) => ({ liked: false, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'PUT /comments/:commentId/like': {
    params: { commentId: (fixture) => fixture.comment.id },
    body: (fixture) => ({ liked: false, expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B asking what it liked on A's post, which A liked with A's comment: B's own state, nothing
  // (checked below). The answer is yes or no and comment ids, public ones, so no `own` label can
  // show the check is not blind; below, A hears A's.
  'GET /me/likes/posts/:postId': {
    params: { postId: (fixture) => fixture.post.id },
    status: 200,
  },
  // B's MY 내 글 (#51), paged from A's newest post and comment — the hidden ones, which only A's
  // own list shows: B wrote nothing, so nothing of A's may come back. A's own shows A's hidden
  // post and comment (#45-5) and never what A deleted (`NEVER_SHOWN`).
  'GET /me/posts': {
    query: { cursor: (fixture) => fixture.cursors.posts, limit: LIMIT },
    status: 200,
    // #50: the hiding's reason, the operator's explanation among it (ADR-0080).
    own: ['hidden post', 'moderation note'],
  },
  'GET /me/comments': {
    query: { cursor: (fixture) => fixture.cursors.comments, limit: LIMIT },
    status: 200,
    own: ['hidden comment'],
  },
  // B's cookie naming A's account (#50), reporting A's post, comment and profile: refused before
  // anything is read or written — no report of B's (below). B's own report is checked there too.
  'POST /posts/:postId/reports': {
    params: { postId: (fixture) => fixture.post.id },
    body: (fixture) => ({ reason: 'spam', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'POST /comments/:commentId/reports': {
    params: { commentId: (fixture) => fixture.comment.id },
    body: (fixture) => ({ reason: 'spam', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'POST /profiles/:publicId/reports': {
    params: { publicId: (fixture) => fixture.publicId },
    body: (fixture) => ({ reason: 'impersonation', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's reports and the actions taken on B (#50), paged from A's: B has none, so nothing of A's
  // may come back. A's own show A's report and the operator's reason on A's hidden post — never
  // the report another member filed on A's post, nor the operator (`NEVER_SHOWN`).
  'GET /me/reports': {
    query: { cursor: (fixture) => fixture.cursors.reports, limit: LIMIT },
    status: 200,
    own: ['report description'],
  },
  'GET /me/moderation/actions': {
    query: { cursor: (fixture) => fixture.cursors.actions, limit: LIMIT },
    status: 200,
    // #185: a writing restriction's explanation too — never the reason an operator lifted it for.
    // #139: an account restriction's explanation — never who approved it, nor why it was lifted.
    own: ['moderation note', 'restriction note', 'account restriction note'],
  },
  // B's restrictions now (#185, #139): B has none — A's (lifted) never answer for B, nor the
  // request to restrict A that waits for its approval.
  'GET /me/moderation/restriction': {
    status: 200,
  },
  // The file is the body, so the account rides in the query: B naming A is refused before the
  // file is looked at, and nothing is stored (below). Sent as an image: the route takes no JSON
  // (415 before any check of the account — image-body.ts). Said to be a notice's (#185 owner
  // decision 2026-10-23 answer 13: an admin's alone), it is refused the same, before that.
  'POST /media/images': {
    query: { expectedAccountId: (fixture) => fixture.a.id, purpose: () => 'notice' },
    body: () => Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    contentType: 'image/jpeg',
    status: 403,
  },
  // B's own closure check (#140): B's balance and what refuses B's closure — nothing of A's,
  // whose available balance the same read shows A.
  'GET /me/closure': {
    status: 200,
    own: ['available balance'],
  },
  // B's own re-grant status (#74, ADR-0155): B's numbers — nothing of A's, whose re-grant total
  // the same read shows A (the six release settings are decided here, so the numbers are there).
  'GET /me/regrant': {
    status: 200,
    own: ['regrant amount'],
  },
  // B's cookie naming A's account, with A's re-grant's request id: refused before anything is read
  // or written — nobody is re-granted, and A's request id still names A's re-grant alone (below).
  'POST /me/regrant': {
    headers: (fixture) => ({ 'idempotency-key': fixture.regrantKey }),
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account (#140): refused before anything is read or done — neither
  // account closes (A's record, number and profile stay, below).
  'POST /me/closure': {
    body: (fixture) => ({ confirmation: '탈퇴', expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's proposals: B proposed nothing, so nothing of A's may come back (#77), paged from A's
  // newest proposal.
  'GET /me/proposals': {
    query: { cursor: (fixture) => fixture.cursors.proposals, limit: LIMIT },
    status: 200,
    own: ['proposal id', 'proposal question', 'proposal yes condition', 'proposal adoption memo'],
  },
  'GET /me/proposals/:id': {
    params: { id: (fixture) => fixture.proposalId },
    status: 404,
    own: ['proposal id', 'proposal question'],
  },
  // B's cookie naming A's account: refused before anything is written — no proposal of anybody's,
  // and nothing counted against A's number (below).
  'POST /me/proposals': {
    body: (fixture) => ({
      question: 'B의 제안',
      deadline: '2099-01-01',
      yesCondition: 'B의 조건',
      expectedSources: 'B의 출처',
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  // B's cookie naming A's account and A's resting order (#178): refused before anything is read,
  // and A's order stays as it was (below).
  'POST /me/orders/:id/cancel': {
    params: { id: (fixture) => fixture.openOrderId },
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account and A's proposal: refused, and A's proposal stays 접수 (below).
  'POST /me/proposals/:id/retract': {
    params: { id: (fixture) => fixture.proposalId },
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  // B's cookie naming A's account on the market A disputed (#175): refused before anything is
  // read or written — no dispute of anybody's, and nothing counted on the market (below).
  'POST /markets/:id/disputes': {
    params: { id: (fixture) => fixture.disputedMarket.id },
    body: (fixture) => ({
      judgementVersion: 1,
      links: ['https://example.com/b-dispute'],
      reason: 'B의 판정 이의',
      expectedAccountId: fixture.a.id,
    }),
    status: 403,
  },
  // B's disputes, paged from A's newest: B disputed nothing, so nothing of A's may come back —
  // what A submitted (the links and the reasons) or how A's was decided (#173 items 7·13).
  'GET /me/disputes': {
    query: { cursor: (fixture) => fixture.cursors.disputes, limit: LIMIT },
    status: 200,
    own: [
      'user id',
      'dispute id',
      'dispute reason',
      'dispute link',
      'decided dispute id',
      'decided dispute reason',
      'decided dispute link',
      'dispute decision reason',
    ],
  },
  // B's standing on the market A disputed: B's own (no fill), never A's dispute (below).
  'GET /me/disputes/markets/:marketId': {
    params: { marketId: (fixture) => fixture.disputedMarket.id },
    status: 200,
    own: ['dispute id', 'dispute reason', 'dispute link'],
  },
  // B's cookie naming A's account and A's dispute: refused, and A's dispute stays pending (below).
  'POST /me/disputes/:disputeId/retract': {
    params: { disputeId: (fixture) => fixture.disputeId },
    body: (fixture) => ({ expectedAccountId: fixture.a.id }),
    status: 403,
  },
  'POST /payments/charge': {
    body: (fixture) => ({
      packageId: randomUUID(),
      expectedAmountCoin: '10000',
      expectedPriceKrw: 9_700,
      expectedAccountId: fixture.a.id,
    }),
    status: 404,
  },
  'POST /coupons/redeem': {
    body: (fixture) => ({ code: 'LEAK-CHECK', expectedAccountId: fixture.a.id }),
    status: 404,
  },
};

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/** A request to a better-auth route. */
interface AuthRequest {
  query?: Readonly<Record<string, string>>;
  body?: unknown;
}

interface AuthCase {
  /** What an anonymous caller and B send: A's account wherever it takes one. */
  request?: (fixture: Fixture) => AuthRequest;
  /** Their answers. */
  status: { anonymous: number; B: number };
  /**
   * What A sends to see its own data (the same request when left out), and the labels of A's
   * values it shows: proof they were there to leak. Left out where that would change A, or where
   * nothing of A's could show (A has no provider account).
   */
  own?: { request?: (fixture: Fixture) => AuthRequest; labels: readonly string[] };
}

const WRONG_PASSWORD = 'not-the-password-1';

/** The better-auth routes that answer with an account's data (AUTH_ROUTES `answersAccount`). */
const AUTH_CASES: Readonly<Record<string, AuthCase>> = {
  'POST /sign-in/social': {
    // Only a provider's genuine ID token for A could sign in as A. A provider no environment
    // configures keeps the answer the same whatever a developer's .env holds.
    request: () => ({ body: { provider: 'github', idToken: { token: 'forged-id-token' } } }),
    status: { anonymous: 404, B: 404 },
  },
  'GET /get-session': {
    status: { anonymous: 200, B: 200 },
    own: { labels: ['user id', 'email'] },
  },
  'POST /get-session': {
    // Refused while the deferred session refresh is off (AUTH_ROUTES).
    status: { anonymous: 405, B: 405 },
  },
  'POST /sign-in/email': {
    request: (fixture) => ({ body: { email: fixture.a.email, password: WRONG_PASSWORD } }),
    status: { anonymous: 401, B: 401 },
    own: {
      request: (fixture) => ({ body: { email: fixture.a.email, password: fixture.a.password } }),
      labels: ['user id', 'email'],
    },
  },
  'GET /verify-email': {
    request: () => ({ query: { token: 'forged-token' } }),
    status: { anonymous: 401, B: 401 },
  },
  'POST /change-password': {
    // A's account, as the card on A's screen names it (ADR-0092): B's cookie is refused before
    // B's password is looked at.
    request: (fixture) => ({
      body: {
        currentPassword: WRONG_PASSWORD,
        newPassword: 'another-password-1',
        expectedAccountId: fixture.a.id,
      },
    }),
    status: { anonymous: 401, B: 403 },
  },
  'POST /update-session': {
    request: (fixture) => ({ body: { userId: fixture.a.id } }),
    status: { anonymous: 401, B: 400 },
  },
  'GET /list-sessions': {
    status: { anonymous: 401, B: 200 },
    own: { labels: ['user id'] },
  },
  'GET /list-accounts': {
    status: { anonymous: 401, B: 200 },
    own: { labels: ['user id', 'account id'] },
  },
};

/** The parameter names of a route: `id` of `/me/payments/:id`. */
const paramsOf = (route: DiscoveredRoute) => [...route.url.matchAll(/:(\w+)/g)].map((m) => m[1]!);

/** Each parameter's value for this fixture. */
function valuesOf(
  params: Readonly<Record<string, (fixture: Fixture) => string>> | undefined,
  fixture: Fixture,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params ?? {}).map(([name, value]) => [name, value(fixture)]),
  );
}

describe('reading an answer for A’s values (static)', () => {
  const sentinels: readonly Sentinel[] = [
    { label: 'available balance', value: String(AMOUNTS.available), kind: 'amount' },
    { label: 'realized pnl', value: String(AMOUNTS.realizedPnl), kind: 'amount' },
    { label: 'position qty', value: String(AMOUNTS.positionQty), kind: 'amount' },
  ];
  const leaks = (answer: unknown) => leakedValues(JSON.stringify(answer), sentinels);

  it('finds an amount as a JSON value, a whole string, or written into a string', () => {
    expect(leaks({ availableCoin: 7_654_321 })).toEqual(['available balance']);
    expect(leaks({ availableCoin: '7654321' })).toEqual(['available balance']);
    // Formatted or explained: thousands separators, the Coin unit, a sign, decimal zeros.
    for (const message of [
      '잔액은 7,654,321 Coin입니다',
      'balance=7654321',
      '7,654,321Coin',
      '(7654321)',
      'id-7654321',
      '7654321.00',
    ]) {
      expect(leaks({ message }), message).toEqual(['available balance']);
    }
    for (const message of ['손익 −3,141,593 Coin', 'pnl: -3141593', '+3,141,593']) {
      expect(leaks({ message }), message).toEqual(['realized pnl']);
    }
    expect(leaks({ error: { message: `수량 ${(8_642_097).toLocaleString('en-US')}개` } })).toEqual([
      'position qty',
    ]);
    // A body that is not JSON is read as one string.
    expect(leakedValues('available: 7,654,321 Coin', sentinels)).toEqual(['available balance']);
  });

  it('does not take the digits of another number or of an id for an amount', () => {
    for (const message of [
      '17654321',
      '76543210',
      '7,654,3210',
      '17,654,321',
      '0.7654321',
      '7654321.5',
      'a7654321b',
      'v7654321',
      '7654321abc',
      '3.141593',
    ]) {
      expect(leaks({ message }), message).toEqual([]);
    }
    // An id's hex digits, at the start of a group or anywhere in it.
    expect(leaks({ id: '07654321-4b1a-4c1a-9c1a-7654321abcde' })).toEqual([]);
  });
});

describe('private data cases (static)', () => {
  // So a route nobody wrote a case for fails without a database too.
  it('knows how to call every registered public route', () => {
    const missing = Object.keys(PUBLIC_ROUTES).flatMap((key) => {
      const route = routeOf(key);
      return [
        ...paramsOf(route)
          .filter((name) => !(name in publicParamsOf(key)))
          .map((name) => `${key} :${name}`),
        ...(SAFE_METHODS.has(route.method) || key in PUBLIC_BODIES ? [] : [`${key} body`]),
      ];
    });
    expect(missing).toEqual([]);
  });

  it('has a case for every better-auth route that answers with an account’s data', () => {
    expect(Object.keys(AUTH_CASES).sort()).toEqual(
      Object.entries(AUTH_ROUTES)
        .filter(([, entry]) => entry.answersAccount === true)
        .map(([key]) => key)
        .sort(),
    );
  });

  it('has a cross-account case for every registered owner-only route', () => {
    expect(Object.keys(OWNER_CASES).sort()).toEqual(Object.keys(OWNER_ROUTES).sort());
    const missing = Object.entries(OWNER_CASES).flatMap(([key, ownerCase]) => {
      const route = routeOf(key);
      return [
        ...paramsOf(route)
          .filter((name) => !(name in (ownerCase.params ?? {})))
          .map((name) => `${key} :${name}`),
        // Every query key the route reads, so a key that may name A is called with A's.
        ...queryKeysOf(route)
          .filter((name) => !(name in (ownerCase.query ?? {})))
          .map((name) => `${key} ?${name}`),
        ...(SAFE_METHODS.has(route.method) || ownerCase.body ? [] : [`${key} body`]),
      ];
    });
    expect(missing).toEqual([]);
  });
});

describe.skipIf(!hasTestInfra)('private data in public and owner-only answers (#113)', () => {
  let t: TestApp;
  let f: Fixture;
  const sockets: ClientSocket[] = [];

  beforeAll(async () => {
    // Listening: the realtime case needs a real socket.io handshake; inject() serves the rest.
    t = await createTestApp({ listen: true });
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    f = await seed();
  });
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  /** An active category of its own, when the reset left none (#58's interest categories). */
  async function createCategoryRow(): Promise<number> {
    return (await createCategory(t.db)).id;
  }

  async function seed(): Promise<Fixture> {
    const tag = randomUUID().replaceAll('-', '').slice(0, 10);
    const a = await signUpTestUser(t, {
      email: `leak-a-${tag}@test.local`,
      password: `pw-${tag}-secret`,
    });
    const b = await signUpTestUser(t);
    const admin = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, admin.id));
    // An admin finishes the onboarding like any account before /admin answers it (ADR-0072).
    await completeOnboarding(t.db, { userId: admin.id });
    await t.app.get(AdminGuard).invalidate(admin.id);
    // The six re-grant settings decided (#74, test values): every status read then carries its
    // account's numbers, A's re-grant total among them (`GET /me/regrant`'s own case).
    for (const [name, value] of Object.entries(REGRANT_TEST_VALUES)) {
      await setReleaseSetting(t.db, {
        adminId: admin.id,
        key: REGRANT_SETTINGS[name as keyof typeof REGRANT_SETTINGS].key,
        status: 'test',
        value,
      });
    }

    const nickname = `leak_${tag}`;
    // A zone nobody else here picks (B's refused write in OWNER_CASES sends Europe/Paris), so its
    // name in an answer can only be A's.
    const timeZone = 'Pacific/Chatham';
    await t.db
      .update(schema.profiles)
      .set({ nickname, timeZone })
      .where(eq(schema.profiles.userId, a.id));
    // A's 본인확인 (ADR-0070): the record, and the code it was confirmed with (its hash and the
    // address it was asked from sentinels too: nobody but A may see whether, when, how or from
    // where A verified — and no route shows A the address either).
    const realName = `숨김${letters(8)}`;
    const phone = `010${String(randomInt(10_000_000, 100_000_000))}`;
    await createPhoneVerification(t.db, { userId: a.id, realName, phone });
    const codeHash = randomUUID().replaceAll('-', '').repeat(2);
    const clientIp = `2001:db8::${randomInt(0x1000, 0x10000).toString(16)}:${randomInt(0x1000, 0x10000).toString(16)}`;
    await t.db.insert(schema.phoneVerificationCodes).values({
      id: randomUUID(),
      userId: a.id,
      phone,
      realName,
      codeHash,
      expiresAt: new Date(Date.now() + 180_000),
      consumedAt: new Date(),
      clientIp,
    });

    // A's start Coin (#70, ADR-0071), paid: its amount and grant id are A's wallet, and the
    // keyed hash of A's number is nobody's to see, A's own answers included (`NEVER_SHOWN`).
    const phoneHash = t.app.get(PhoneHasher).hash(phone);
    const startGrant = await createStartGrant(t.db, {
      userId: a.id,
      phoneHash,
      amountCoin: AMOUNTS.startGrant,
    });

    // A's number on the closed test's 가입 허용 목록 (#330, ADR-0174): the keyed hash and the entry
    // id are the admins' (`NEVER_SHOWN`). Nothing here confirms a code through the API, so a
    // non-empty list refuses no fixture.
    const allowlistEntry = await createSignupAllowlistEntry(t.db, phoneHash);

    // A's consents (#58), each with the address and browser it came with (sentinels: nobody, A
    // included, is shown them), and a nickname A gave up (#37-3: never shown again). B has done
    // the onboarding, so its refused writes behind OnboardedGuard reach the account check.
    const consentIp = `2001:db8::${randomInt(0x1000, 0x10000).toString(16)}:${randomInt(0x1000, 0x10000).toString(16)}`;
    const consentAgent = `LeakBrowser/${tag}`;
    await createConsents(t.db, {
      userId: a.id,
      marketing: true,
      clientIp: consentIp,
      userAgent: consentAgent,
    });
    const releasedNickname = `gone_${tag}`;
    await t.db.insert(schema.nicknameHolds).values({ nickname: releasedNickname, userId: a.id });
    await completeOnboarding(t.db, { userId: b.id });
    const [category] = await t.db
      .select({ id: schema.categories.id })
      .from(schema.categories)
      .where(eq(schema.categories.isActive, true))
      .limit(1);
    const categoryId = category?.id ?? (await createCategoryRow());
    // A's public profile items (#41): a 소개 and an interest category, which A's profile shows to
    // everyone — so its answer has them for the field checks, and B's refused writes aim at them.
    const bio = `A의 소개 ${tag}\n둘째 줄`;
    await t.db.update(schema.profiles).set({ bio }).where(eq(schema.profiles.userId, a.id));
    await t.db.insert(schema.profileInterestCategories).values({ userId: a.id, categoryId });
    // A's profile image (#141), its object in the test's store: every public face of A carries its
    // address, so its id is A's to show on the `showsPerson` routes only (its label joins
    // PERSON_LABELS).
    const profileImage = await createProfileImage(t.db, { userId: a.id, contentType: 'image/png' });
    await t.storage.put(
      profileImage.storageKey,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      'image/png',
    );

    const memo = `leak-memo-${tag}`;

    // The market every public call reads opened at its scheduled open with rule v1 and was
    // supplemented once (#80): A asked for the supplement — A holds no admin role; the records
    // are written as the routes write them — with a 정산 영향 검토 only operators read, so a public
    // history naming who asked or carrying the review would carry A's id or that sentinel.
    const supplementImpact = `leak-supplement-impact-${tag}`;
    const supplementApproval = `leak-supplement-approval-${tag}`;
    const liquidityReason = `leak-liquidity-reason-${tag}`;
    const { market } = await createSupplementedMarket(t.db, {
      createdBy: admin.id,
      liquidityReason,
      lastPrice: 61,
      volumeCoin: PUBLIC_FILL.amountCoin,
      tradeCount: 1,
      supplements: [
        {
          requestedBy: a.id,
          settlementImpact: supplementImpact,
          approvalReason: supplementApproval,
        },
      ],
    });

    // The balance as the books would have it (#116): A's start grant above, a DEPOSIT carrying the
    // memo sentinel (a kept type, a mint into A's account; its payment reference made up — nothing
    // reads it back), a fill's payment to B (TRADE_FILL, the one move between two people: B's
    // ledger shows its own +amount and nothing of A's — no account id, no counterparty), and an
    // order's lock, available → locked within the total and no event (ADR-0107 결정 2 #73 1항).
    const paidToB = 1_234n;
    // The fill the payment records (#119: a TRADE_FILL names its fill row, migration 0062): A's
    // buy of 617 YES at 2 from B's resting sell, on a closed market of its own — so the public
    // fills of `market` stay the one below.
    const tradedMarket = await createMarket(t.db, { status: 'closed', createdBy: admin.id });
    const { fill: trade } = await createFillRecord(t.db, {
      marketId: tradedMarket.id,
      incomingOwnerId: a.id,
      restingOwnerId: b.id,
      side: 'buy',
      kind: 'trade',
      priceCoin: 2,
      qty: 617,
    });
    const fillId = String(trade.id);
    // A's re-grant (#74, ADR-0155), as `applyRegrant` records it: its REGRANT mint and its row,
    // under A's request id — its id and request id A's, its amount the total A's status shows.
    const regrantId = randomUUID();
    const regrantKey = `leak-regrant-${tag}`;
    const entry = await t.db.transaction(async (tx) => {
      const paymentRef = randomUUID();
      await recordLedgerEntry(tx, {
        type: 'DEPOSIT',
        amountCoin:
          AMOUNTS.available + AMOUNTS.locked + paidToB - AMOUNTS.startGrant - AMOUNTS.regrant,
        from: null,
        to: { kind: 'user', userId: a.id },
        refType: 'payment',
        refId: paymentRef,
        idempotencyKey: ledgerKeys.deposit(paymentRef),
        memo,
      });
      const regranted = await recordLedgerEntry(tx, {
        type: 'REGRANT',
        amountCoin: AMOUNTS.regrant,
        from: null,
        to: { kind: 'user', userId: a.id },
        refType: 'regrant',
        refId: regrantId,
        idempotencyKey: ledgerKeys.regrant(regrantId),
      });
      await tx.insert(schema.regrants).values({
        id: regrantId,
        userId: a.id,
        requestId: regrantKey,
        amountCoin: AMOUNTS.regrant,
        availableBeforeCoin: 0n,
        ledgerEntryId: regranted.entry.id,
        createdAt: regranted.entry.createdAt,
      });
      const paid = await recordLedgerEntry(tx, {
        type: 'TRADE_FILL',
        amountCoin: paidToB,
        from: { kind: 'user', userId: a.id },
        to: { kind: 'user', userId: b.id },
        marketId: tradedMarket.id,
        refType: 'fill',
        refId: fillId,
        idempotencyKey: ledgerKeys.fill(fillId),
      });
      await tx
        .update(schema.balances)
        .set({ availableCoin: AMOUNTS.available, lockedCoin: AMOUNTS.locked })
        .where(eq(schema.balances.userId, a.id));
      return paid.entry;
    });
    // Two later supplements A asked for against v2, never approved: one the admin rejected with a
    // reason, then one waiting. The public history is the approved versions' alone, so an answer
    // carrying either's 보충 문구, reason or 정산 영향 검토, or a decision's reason, leaks it.
    const supplementRejection = `leak-supplement-rejection-${tag}`;
    const rejectedSupplement = {
      text: `leak-rejected-supplement-text-${tag}`,
      reason: `leak-rejected-supplement-reason-${tag}`,
      impact: `leak-rejected-supplement-impact-${tag}`,
    };
    await createSupplementRequest(t.db, {
      marketId: market.id,
      requestedBy: a.id,
      changes: { description: rejectedSupplement.text },
      reason: rejectedSupplement.reason,
      settlementImpact: rejectedSupplement.impact,
      rejected: { by: admin.id, reason: supplementRejection },
    });
    const pendingSupplement = {
      text: `leak-pending-supplement-text-${tag}`,
      reason: `leak-pending-supplement-reason-${tag}`,
      impact: `leak-pending-supplement-impact-${tag}`,
    };
    await createSupplementRequest(t.db, {
      marketId: market.id,
      requestedBy: a.id,
      changes: { description: pendingSupplement.text },
      reason: pendingSupplement.reason,
      settlementImpact: pendingSupplement.impact,
    });
    // Then it was paused twice and resumed (#114), A the pausing admin and the one who asked each
    // time — A holds no admin role; the records are written as the routes write them: both for a
    // basis change — the first reviewed 판정 가능, the second's early close A asked for reviewed
    // 판정 불가 and the admin rejected before a resume reviewed 판정 가능. Not an early result: its
    // pause closes early alone since ADR-0223, and this market stays open for later tests (the
    // early result's pause is another market's, below). These legacy pause notes were entered as
    // admin-only and remain private. The completed review is public in #24; requests and
    // decisions' reasons and all identities stay private.
    const pauseText = {
      note: `leak-pause-note-${tag}`,
      secondNote: `leak-second-pause-note-${tag}`,
      resumeReason: `leak-resume-reason-${tag}`,
      resumeApproval: `leak-resume-approval-${tag}`,
      rejectedReason: `leak-rejected-pause-decision-${tag}`,
      rejection: `leak-pause-decision-rejection-${tag}`,
      secondResumeReason: `leak-second-resume-reason-${tag}`,
      earlyResultNote: `leak-early-result-pause-note-${tag}`,
      earlyCloseReason: `leak-early-close-reason-${tag}`,
      earlyCloseApproval: `leak-early-close-approval-${tag}`,
    };
    await resumeMarket(t.db, market.id, {
      requestedBy: a.id,
      approvedBy: admin.id,
      reviewResult: 'judgeable',
      reason: pauseText.resumeReason,
      approvalReason: pauseText.resumeApproval,
      pause: { reason: 'basis_change', note: pauseText.note, by: a.id },
    });
    await createMarketPause(t.db, {
      marketId: market.id,
      reason: 'basis_change',
      note: pauseText.secondNote,
      by: a.id,
    });
    await createPauseDecision(t.db, {
      marketId: market.id,
      path: 'early_close',
      reviewResult: 'not_judgeable',
      by: a.id,
      reason: pauseText.rejectedReason,
      rejected: { by: admin.id, reason: pauseText.rejection },
    });
    await resumeMarket(t.db, market.id, {
      requestedBy: a.id,
      approvedBy: admin.id,
      reviewResult: 'judgeable',
      reason: pauseText.secondResumeReason,
    });
    // Another market A paused for an early result, which closes early alone (ADR-0223, the
    // owner's answer of 2026-12-12 '코드에서 막기'): another admin approved the 조기 마감 A asked
    // for. Its publication instant is public in its detail (#24) and nowhere else — the theme's
    // cards hold it (below), every other public route about one market is called with it too, and
    // the market room publishes its status; the note, entered as admin-only, and the request's and
    // approval's reasons stay private. Hours before the pause, at an odd millisecond no other
    // instant of an answer holds.
    const resultPublishedAt = new Date(Date.now() - 3 * 60 * 60 * 1000 - 777);
    const { market: earlyClosed } = await closeMarketEarly(
      t.db,
      (await createMarket(t.db, { createdBy: admin.id })).id,
      {
        requestedBy: a.id,
        approvedBy: admin.id,
        reason: pauseText.earlyCloseReason,
        approvalReason: pauseText.earlyCloseApproval,
        pause: {
          reason: 'early_result',
          note: pauseText.earlyResultNote,
          resultPublishedAt,
          by: a.id,
        },
      },
    );
    // A third account with a resting order of its own on A's market: neither it nor its order is
    // in any answer B reads, and nobody's but its own.
    const maker = await createUser(t.db);
    const makerKey = `leak-maker-${tag}`;
    const resting = await createOrder(t.db, {
      userId: maker.user.id,
      marketId: market.id,
      side: 'sell',
      limitPriceCoin: 62,
      qty: 1_000,
      requestId: makerKey,
    });
    // The 운영 마켓메이커 account the seed makes (#115): it has no public face, so its id is in no
    // answer anyone but an operator reads. It is the other side of A's fill (#119): its resting NO
    // bid met A's YES buy in one pair mint, so A's own fills and orders, which name A's side only,
    // must not name it, its order or its account type (ADR-0107 결정 5 '#179·#119').
    const marketMaker = await createMarketMakerAccount(t.db);
    const record = await createFillRecord(t.db, {
      marketId: market.id,
      incomingOwnerId: a.id,
      restingOwnerId: marketMaker,
      side: 'buy',
      priceCoin: PUBLIC_FILL.priceCoin,
      qty: PUBLIC_FILL.qty,
    });
    const filled = record.incoming;
    const filledKey = filled.idempotencyKey;
    const counterpartyOrder = record.resting;
    // A resting bid of the 운영 마켓메이커 on A's market (ADR-0107 결정 5 '#179·#119': '#113 감시 값에
    // 봇 주문을 넣는다'): NO at 37 for 9, YES supply at 63 in the public book and the quote.
    // Unlike the historical human sentinels, its live funds/lock must be real: #128's public
    // preview reads the same asset-backed risk snapshot as intake and refuses damaged MM rows.
    await fundMarketMakerFunds(t.db, market.id, 1000n);
    await t.db.transaction(async (tx) => {
      await lockMarket(tx, market.id);
      const locked = await lockForOrder(tx, {
        marketId: market.id,
        ownerId: marketMaker,
        lock: { kind: 'coin', amountCoin: 37n * 9n },
      });
      if (!locked.locked) throw new Error(`privacy MM fixture lock refused: ${locked.reason}`);
    });
    const makerBidKey = `leak-market-maker-${tag}`;
    const makerBid = await createOrder(t.db, {
      userId: marketMaker,
      marketId: market.id,
      outcome: 'NO',
      limitPriceCoin: 37,
      qty: 9,
      requestId: makerBidKey,
    });
    const openKey = `leak-open-${tag}`;
    const open = await createOrder(t.db, {
      userId: a.id,
      marketId: market.id,
      limitPriceCoin: 40,
      qty: 21,
      requestId: openKey,
    });
    await t.db.insert(schema.positions).values({
      userId: a.id,
      marketId: market.id,
      outcome: 'YES',
      qty: AMOUNTS.positionQty,
      costBasisCoin: AMOUNTS.costBasis,
      realizedPnlCoin: AMOUNTS.realizedPnl,
    });
    // A's sale (#124): A's immediate sell of 70,000 YES at 90 to B's resting bid, on a closed
    // market of its own — so the public fills of `market` stay the one above — with the record of
    // what it realised. The figure is the seller's: B, the buyer of the same fill, reads the fill
    // and never the figure (the owner-only case narrows B to A's order and reads nothing, so the
    // check of B's whole list below is what would catch a join that forgot the side).
    const soldMarket = await createMarket(t.db, { status: 'closed', createdBy: admin.id });
    const sale = await createFillRecord(t.db, {
      marketId: soldMarket.id,
      incomingOwnerId: a.id,
      restingOwnerId: b.id,
      side: 'sell',
      priceCoin: 90,
      qty: 70_000,
      realization: { realizedPnlCoin: AMOUNTS.fillPnl },
    });
    // A's settlement record (#124): the losing contract of a market being paid, written straight
    // to the table — a zero payout names no ledger entry, so A's balance and ledger above stay as
    // they are (a real payout would need the pair mints' collateral, and a holder of the other
    // contract). Its quantity and remaining cost are A's alone.
    const settledMarket = await createMarket(t.db, {
      status: 'settling',
      resolvedResult: 'YES',
      createdBy: admin.id,
    });
    const settlement = await createSettlementRecord(t.db, {
      marketId: settledMarket.id,
      userId: a.id,
      outcome: 'NO',
      qty: AMOUNTS.settlementQty,
      costBasisCoin: AMOUNTS.settlementCost,
    });
    // #145 (ADR-0163): that payout failed and an operator retried it with a reason — the step's
    // attempts and stored error and the retry's reason and outcome are the operators' alone
    // (ADR-0056 1-2); the public detail keeps `payoutDelayed` (ADR-0121), nobody's answer more.
    const settlementText = {
      lastError: `XX000 leak-settlement-error-${tag}`,
      retryReason: `leak-settlement-retry-reason-${tag}`,
    };
    await t.db
      .insert(schema.marketSettlementSteps)
      .values({
        marketId: settledMarket.id,
        step: 'coin',
        status: 'failed',
        attempts: 3,
        lastError: settlementText.lastError,
      })
      .onConflictDoUpdate({
        target: [schema.marketSettlementSteps.marketId, schema.marketSettlementSteps.step],
        set: { status: 'failed', attempts: 3, lastError: settlementText.lastError },
      });
    await t.db.insert(schema.adminActions).values({
      adminId: admin.id,
      type: 'market_settlement_retry',
      targetType: 'market',
      targetId: settledMarket.id,
      payload: {
        reason: settlementText.retryReason,
        outcome: 'failed',
        error: settlementText.lastError,
      },
    });

    // A's watches (#89), each with its `watch` event: a closed market nobody else watches, whose
    // id and slug are sentinels (a public list of A's watches), and the market every public call
    // reads (a public list of a market's watchers). The second is newer, so the cursor below,
    // which starts just after the first, leaves it out of every page as well as the status does.
    // On the second, open one, A turned the 가격 변동 알림 on (#146, ADR-0183) — a switch a real
    // toggle could turn on, and that B's refused write must leave on (below).
    const watched = await createMarket(t.db, { createdBy: admin.id, status: 'closed' });
    const [watchedCategory] = await t.db
      .select({ slug: schema.categories.slug })
      .from(schema.categories)
      .where(eq(schema.categories.id, watched.categoryId));
    const watch = await createWatch(t.db, { userId: a.id, marketId: watched.id });
    await createWatch(t.db, {
      userId: a.id,
      marketId: market.id,
      watchedAt: new Date(watch.watch.watchedAt.getTime() + 1_000),
      priceAlert: true,
    });

    // 관련 시장 (#65): A's market linked by the admin to another open market, so `GET
    // /markets/:id/related` answers an item rather than an empty page — its field names are then
    // checked like every public answer's, and its values against A's. Not linked to the watched
    // market: a closed one would be listed, and its id is A's sentinel.
    const related = await createMarket(t.db, { createdBy: admin.id });
    await createMarketLink(t.db, {
      marketId: market.id,
      relatedMarketId: related.id,
      createdBy: admin.id,
    });
    // 관련 소식 (#82): the admin's item on A's market, so `GET /markets/:id/news` answers an item
    // whose field names and values are checked, and whose operator must not show.
    const news = await createMarketNews(t.db, { marketId: market.id, createdBy: admin.id });

    // A's post (#46) on the market A trades, with A's image in it (its object in the test's
    // store): the post routes name A as its author — A's nickname and public id, which those
    // routes may show (`showsPerson`) and no other may — and the image route serves A's upload.
    const media = await createMedia(t.db, { ownerId: a.id, contentType: 'image/png' });
    await t.storage.put(media.storageKey, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'image/png');
    const post = await createPost(t.db, {
      marketId: market.id,
      authorId: a.id,
      title: `A의 근거 ${tag}`,
      imageIds: [media.id],
    });
    const [{ publicId } = { publicId: '' }] = await t.db
      .select({ publicId: schema.profiles.publicId })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, a.id));
    // What is kept of A's posts for operators only (#45-4, #45-5): an earlier version of that
    // post, as an edit leaves it, and a post A deleted with nothing under it. Neither is anyone's
    // to read through the API, A's included (`NEVER_SHOWN`).
    const revisionText = `leak-revision-${tag}`;
    await t.db.insert(schema.postRevisions).values({
      postId: post.id,
      title: revisionText,
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: revisionText }] }],
      },
      bodyText: revisionText,
      imageIds: [],
      writtenAt: new Date(post.createdAt.getTime() - 60_000),
    });
    const deletedText = `leak-deleted-${tag}`;
    await createPost(t.db, {
      marketId: market.id,
      authorId: a.id,
      title: deletedText,
      text: deletedText,
      deletedAt: new Date(),
    });

    // A's comments under that post (#48): a 댓글 with A's 대댓글 under it, which the comment list
    // shows with A as their author; a 댓글 A deleted that shows as its placeholder (a 대댓글 hangs
    // under it) and an earlier version of A's 댓글, as an edit leaves it — both A's words that are
    // nobody's to read through the API, A's included (`NEVER_SHOWN`).
    const comment = await createComment(t.db, {
      postId: post.id,
      authorId: a.id,
      body: `A의 댓글 ${tag}`,
    });
    await createComment(t.db, { postId: post.id, authorId: a.id, parentId: comment.id });
    const commentRevisionText = `leak-comment-revision-${tag}`;
    await t.db.insert(schema.postCommentRevisions).values({
      commentId: comment.id,
      body: commentRevisionText,
      writtenAt: new Date(comment.createdAt.getTime() - 60_000),
    });
    const deletedCommentText = `leak-deleted-comment-${tag}`;
    const deletedComment = await createComment(t.db, {
      postId: post.id,
      authorId: a.id,
      body: deletedCommentText,
      // After A's other 댓글, so the list's order (oldest first) is the expectation's.
      createdAt: new Date(comment.createdAt.getTime() + 1_000),
      deletedAt: new Date(),
    });
    await createComment(t.db, { postId: post.id, authorId: a.id, parentId: deletedComment.id });
    // A's likes (#49) of A's own post and 댓글 — allowed — held by A's account and the keyed hash
    // of A's number, as LikesService writes them: who liked is nobody's to see, and the hash is
    // nobody's either (`NEVER_SHOWN`), whatever answer counts them. Each item's count has them;
    // A's profile total leaves them out (owner decision 2026-10-21 answer 3, ADR-0078).
    await createPostLike(t.db, { postId: post.id, userId: a.id, phoneHash });
    await createCommentLike(t.db, { commentId: comment.id, userId: a.id, phoneHash });
    // A's post an operator hid, with A's 댓글 under it that was hidden too (#45-5): A's words that
    // only A reads, on MY 내 글 (#51) — every public list leaves them out, and the post page and
    // the comment list would show them as placeholders. A's newest post and comment, so the
    // cursors below start from them.
    const hiddenPostText = `leak-hidden-post-${tag}`;
    const hiddenPost = await createPost(t.db, {
      marketId: market.id,
      authorId: a.id,
      title: hiddenPostText,
      text: hiddenPostText,
      createdAt: new Date(post.createdAt.getTime() + 2_000),
      hiddenAt: new Date(),
    });
    const hiddenCommentText = `leak-hidden-comment-${tag}`;
    const hiddenComment = await createComment(t.db, {
      postId: hiddenPost.id,
      authorId: a.id,
      body: hiddenCommentText,
      createdAt: new Date(comment.createdAt.getTime() + 2_000),
      hiddenAt: new Date(),
    });
    // The operator's hiding of that post (#50), with the explanation A reads on MY 내 글 and on MY's
    // record of actions — never the operator, and never anywhere public (`moderation`).
    const moderationNote = `leak-moderation-note-${tag}`;
    const hiding = await createModerationAction(t.db, {
      userId: a.id,
      createdBy: admin.id,
      postId: hiddenPost.id,
      reason: 'harassment',
      note: moderationNote,
    });
    // A writing restriction A was given before that (#185, ADR-0082) — 30 days, lifted early the
    // next day — with the explanation A reads on MY's record of actions: A's alone, never anywhere
    // public (#45-12, #37-8: an internal risk flag). The operator's reason for the lift is the
    // operators' record only, A's own answers included (`NEVER_SHOWN`).
    const restrictionNote = `leak-restriction-note-${tag}`;
    const restrictedAt = new Date(hiding.createdAt.getTime() - 10 * 24 * 60 * 60 * 1_000);
    const liftedAt = new Date(restrictedAt.getTime() + 24 * 60 * 60 * 1_000);
    const restriction = await createModerationAction(t.db, {
      userId: a.id,
      createdBy: admin.id,
      type: 'writing_restriction',
      reason: 'spam',
      note: restrictionNote,
      createdAt: restrictedAt,
      endsAt: liftedAt,
    });
    const liftReason = `leak-lift-reason-${tag}`;
    await t.db.insert(schema.restrictionEndChanges).values({
      actionId: restriction.id,
      kind: 'lift',
      previousEndsAt: new Date(restrictedAt.getTime() + 30 * 24 * 60 * 60 * 1_000),
      endsAt: liftedAt,
      reason: liftReason,
      createdBy: admin.id,
      createdAt: liftedAt,
    });
    // An account restriction A was given before that (#139, ADR-0085) — 7 days, lifted early two
    // days in — each step asked for by the admin and approved by another (ADR-0056 1-7), with the
    // explanation A reads on MY's record of actions: A's alone, never anywhere public (#37-8). Who
    // approved, why, and why it was lifted are the operators' record only, A's own answers
    // included (`NEVER_SHOWN`); so is a request to restrict A again, pending — not in force — with
    // the operators' memo on it (owner decision 2026-10-23), and one its operator retracted.
    const { user: approver } = await createUser(t.db, { role: 'admin' });
    const approvalReason = `leak-approval-reason-${tag}`;
    const accountNote = `leak-account-restriction-note-${tag}`;
    const accountAt = new Date(hiding.createdAt.getTime() - 5 * 24 * 60 * 60 * 1_000);
    const accountLiftedAt = new Date(accountAt.getTime() + 2 * 24 * 60 * 60 * 1_000);
    const accountRestriction = await createModerationAction(t.db, {
      userId: a.id,
      createdBy: admin.id,
      approvedBy: approver.id,
      type: 'account_restriction',
      reason: 'multi_account',
      note: accountNote,
      createdAt: accountAt,
      endsAt: accountLiftedAt,
    });
    const accountLiftReason = `leak-account-lift-reason-${tag}`;
    const accountLift = await createApprovalRequest(t.db, {
      kind: 'account_restriction_lift',
      targetType: 'moderation_action',
      targetId: accountRestriction.id,
      payload: { userId: a.id, actionId: accountRestriction.id },
      requestedBy: admin.id,
      reason: accountLiftReason,
      requestedAt: new Date(accountLiftedAt.getTime() - 60_000),
      decision: {
        status: 'approved',
        by: approver.id,
        reason: approvalReason,
        at: accountLiftedAt,
      },
    });
    await t.db.insert(schema.restrictionEndChanges).values({
      actionId: accountRestriction.id,
      kind: 'lift',
      previousEndsAt: new Date(accountAt.getTime() + 7 * 24 * 60 * 60 * 1_000),
      endsAt: accountLiftedAt,
      reason: accountLiftReason,
      createdBy: admin.id,
      createdAt: accountLiftedAt,
      approvalId: accountLift.id,
    });
    const pendingRestriction = `leak-pending-restriction-${tag}`;
    const accountMemo = `leak-account-restriction-memo-${tag}`;
    await createApprovalRequest(t.db, {
      kind: 'account_restriction',
      targetType: 'user',
      targetId: a.id,
      payload: {
        userId: a.id,
        reason: 'spam',
        note: pendingRestriction,
        days: 7,
        subject: null,
        memo: accountMemo,
      },
      requestedBy: admin.id,
      reason: pendingRestriction,
    });
    const retractedRestriction = `leak-retracted-restriction-${tag}`;
    await createApprovalRequest(t.db, {
      kind: 'account_restriction',
      targetType: 'user',
      targetId: a.id,
      payload: {
        userId: a.id,
        reason: 'spam',
        note: retractedRestriction,
        days: 3,
        subject: null,
        memo: null,
      },
      requestedBy: admin.id,
      reason: retractedRestriction,
      retracted: {},
    });
    // A report A filed on another member's profile (#50), with A's description: A's own record,
    // nobody else's. And a report the admin filed on A's post, pending: nobody but operators reads
    // it, A included (`NEVER_SHOWN`, #45-13).
    const reportText = `leak-report-${tag}`;
    const report = await createReport(t.db, {
      reporterId: a.id,
      reportedUserId: maker.user.id,
      reporterPhoneHash: phoneHash,
      reason: 'other',
      description: reportText,
    });
    const reportOnA = `leak-report-on-a-${tag}`;
    await createReport(t.db, {
      reporterId: admin.id,
      reportedUserId: a.id,
      postId: post.id,
      reason: 'other',
      description: reportOnA,
    });

    // A notice (#138) A operated, pinned, with A's image in it (its object in the test's store)
    // and an earlier version kept for operators: the notice routes are called with it, and
    // nothing of its operator — A — may ride on them. A is no admin; the records are written here
    // as the admin routes write them, so whatever a notice answer might read of its operator
    // would be A's.
    const noticeMedia = await createMedia(t.db, { ownerId: a.id, contentType: 'image/png' });
    await t.storage.put(
      noticeMedia.storageKey,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      'image/png',
    );
    const notice = await createNotice(t.db, {
      title: `운영 공지 ${tag}`,
      imageIds: [noticeMedia.id],
      editedAt: new Date(),
      pinSlot: 1,
    });
    const noticeRevisionText = `leak-notice-revision-${tag}`;
    await t.db.insert(schema.noticeRevisions).values({
      noticeId: notice.id,
      title: noticeRevisionText,
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: noticeRevisionText }] }],
      },
      bodyText: noticeRevisionText,
      imageIds: [],
      writtenAt: notice.createdAt,
    });
    await t.db.insert(schema.adminActions).values(
      (['notice_create', 'notice_update', 'notice_pin'] as const).map((type) => ({
        adminId: a.id,
        type,
        targetType: 'notice',
        targetId: notice.id,
      })),
    );
    // And a notice A wrote and never pinned: not public, so no answer may hold its words — the
    // fixed area lists the pinned one alone (owner decision 2026-10-21, ADR-0077).
    const unpinnedNoticeText = `leak-unpinned-notice-${tag}`;
    const unpinnedNotice = await createNotice(t.db, {
      title: unpinnedNoticeText,
      text: unpinnedNoticeText,
    });
    await t.db.insert(schema.adminActions).values({
      adminId: a.id,
      type: 'notice_create',
      targetType: 'notice',
      targetId: unpinnedNotice.id,
    });
    // 테마 (#81): a published theme holding A's market and a resolved one, with a notice, so
    // every theme route answers items rather than an empty page or a 404 — the theme page, its
    // market cards, its results, the link on A's market's detail and, first in the recommended
    // order (#409), the featured themes. Not the watched market: a closed one would be listed,
    // and its id is A's sentinel.
    const theme = await createTheme(t.db, {
      createdBy: admin.id,
      publishedAt: new Date(),
      featuredPosition: 1,
    });
    // 판정 (#152): the resolved market was judged as the routes leave it — A, holding no admin role
    // (the records are written as the routes write them), registered a VOID the admin rejected,
    // then a YES on the rules' fallback source the admin approved, which the worker confirmed at
    // its dispute deadline. #24 publishes approved grounds and instants, while rejected
    // registrations, approval reasons and identities stay private. Odd milliseconds make the
    // record-time privacy assertions independent of other public instants.
    const judgementText = {
      description: `leak-judgement-description-${tag}`,
      link: `https://example.com/leak-judgement-evidence-${tag}`,
      fallbackReason: `leak-judgement-fallback-reason-${tag}`,
      approval: `leak-judgement-approval-${tag}`,
      rejectedDescription: `leak-rejected-judgement-description-${tag}`,
      rejectedVoidReason: `leak-rejected-judgement-void-reason-${tag}`,
      rejection: `leak-judgement-rejection-${tag}`,
    };
    const judgementPublishedAt = new Date(Date.now() - 2 * 60 * 60 * 1000 - 333);
    const judgementCollectedAt = new Date(judgementPublishedAt.getTime() - 30 * 60 * 1000 - 444);
    const judgedClosed = await createMarket(t.db, {
      createdBy: admin.id,
      status: 'closed',
      closeAt: new Date(judgementPublishedAt.getTime() - 60 * 60 * 1000),
      fallbackSources: [{ name: '대체 출처', url: 'https://example.com/fallback' }],
    });
    await createJudgementRequest(t.db, {
      marketId: judgedClosed.id,
      result: 'VOID',
      voidReason: judgementText.rejectedVoidReason,
      description: judgementText.rejectedDescription,
      by: a.id,
      requestedAt: new Date(judgementPublishedAt.getTime() - 20 * 60 * 1000),
      rejected: { by: admin.id, reason: judgementText.rejection },
    });
    const { judgement } = await createProvisionalMarket(t.db, {
      marketId: judgedClosed.id,
      result: 'YES',
      source: { priority: 1 },
      fallbackReason: judgementText.fallbackReason,
      evidence: { links: [judgementText.link], collectedAt: judgementCollectedAt },
      description: judgementText.description,
      registeredBy: a.id,
      approvedBy: admin.id,
      approvalReason: judgementText.approval,
      publishedAt: judgementPublishedAt,
      disputeWindowMinutes: 60,
    });
    // 판정 이의 (#175): A, with a fill on the judged market, disputed its result within the hour
    // and the admin dismissed it with a reason — then the worker confirmed it. What A submitted is
    // A's and the operators' (#173 item 13); the decision's reason A reads (#173 item 7) and #24
    // will publish naming nobody — no public answer carries it yet; the decider is the operators'
    // alone ('moderator id', NEVER_SHOWN). Odd milliseconds, as above.
    const disputeText = {
      link: `https://example.com/leak-dispute-evidence-${tag}`,
      reason: `leak-dispute-reason-${tag}`,
      decidedLink: `https://example.com/leak-decided-dispute-evidence-${tag}`,
      decidedReason: `leak-decided-dispute-reason-${tag}`,
      decision: `leak-dispute-decision-${tag}`,
    };
    const decidedDisputeAt = new Date(judgementPublishedAt.getTime() + 10 * 60 * 1000 + 555);
    const { dispute: decidedDispute } = await createDispute(t.db, {
      marketId: judgedClosed.id,
      userId: a.id,
      links: [disputeText.decidedLink],
      reason: disputeText.decidedReason,
      status: 'dismissed',
      submittedAt: decidedDisputeAt,
      decidedBy: admin.id,
      decidedAt: new Date(decidedDisputeAt.getTime() + 10 * 60 * 1000 + 666),
      decisionReason: disputeText.decision,
    });
    const { market: judged } = await resolveMarketNow(t.db, judgedClosed.id);
    // And a PROVISIONAL market, its deadline a day ahead (the factory's window), judged by two
    // other admins, where A has a fill and a pending 판정 이의 — it holds the market, which reads
    // '이의 검토 중' on the theme's cards.
    const { dispute, market: disputed } = await createDispute(t.db, {
      market: { market: { createdBy: admin.id } },
      userId: a.id,
      links: [disputeText.link],
      reason: disputeText.reason,
    });
    // 판정 정정 (#176): a PROVISIONAL market in the same theme whose v1 — its evidence and
    // description — a correction A registered replaced with v2, with its 정정 사유 and new
    // grounds, another admin approving it (the records as the routes write them). The earlier
    // versions and correction reasons are public in #24; registration/approval identities
    // and approval reasons stay private (#173 item 13).
    const correctionText = {
      v1Description: `leak-corrected-v1-description-${tag}`,
      v1Link: `https://example.com/leak-corrected-v1-evidence-${tag}`,
      v1Approval: `leak-corrected-v1-approval-${tag}`,
      reason: `leak-correction-reason-${tag}`,
      description: `leak-correction-description-${tag}`,
      link: `https://example.com/leak-correction-evidence-${tag}`,
      approval: `leak-correction-approval-${tag}`,
    };
    const {
      market: corrected,
      previous: correctedV1,
      request: correction,
    } = await createCorrectedMarket(t.db, {
      provisional: {
        market: { createdBy: admin.id },
        disputeWindowMinutes: 137,
        description: correctionText.v1Description,
        evidence: { links: [correctionText.v1Link] },
        approvalReason: correctionText.v1Approval,
      },
      reason: correctionText.reason,
      description: correctionText.description,
      evidence: { links: [correctionText.link] },
      registeredBy: a.id,
      approvedBy: admin.id,
      approvalReason: correctionText.approval,
    });
    // 판정 지연 기록 (#142): a CLOSED market past its scheduled judgement (three days ago) with two
    // records A made (the records, as the fixture's, need no admin role of A's) — the earlier one
    // history, the newer one current — and a PROVISIONAL one a waiting 판정 정정 holds past its
    // deadline, with a record A made while it was CLOSED and one A made on its version. The current
    // records' reasons and next review times are public (decision 3 '#142 지연 사유'); who recorded
    // one, when, its id and every earlier record are operators' (#173 item 13; #24 decides any
    // public history). Odd milliseconds, as above.
    const clockAt = (ms: number) => new Date(Date.now() + ms);
    const delayText = {
      earlier: `leak-earlier-delay-reason-${tag}`,
      closedEra: `leak-closed-era-delay-reason-${tag}`,
      closed: `1차 출처의 발표가 미뤄져 판정을 미룬다 (${tag}).`,
      held: `판정 이의를 검토하느라 판정이 늦어진다 (${tag}).`,
    };
    const delayed = await createMarket(t.db, {
      createdBy: admin.id,
      status: 'closed',
      closeAt: clockAt(-5 * 24 * 60 * 60 * 1000),
    });
    const { delay: earlierDelay } = await createJudgementDelay(t.db, {
      marketId: delayed.id,
      by: a.id,
      reason: delayText.earlier,
      recordedAt: clockAt(-2 * 24 * 60 * 60 * 1000 - 111),
      nextReviewAt: clockAt(-24 * 60 * 60 * 1000 - 222),
    });
    const { delay: closedDelay } = await createJudgementDelay(t.db, {
      marketId: delayed.id,
      by: a.id,
      reason: delayText.closed,
      recordedAt: clockAt(-60 * 60 * 1000 - 333),
      nextReviewAt: clockAt(24 * 60 * 60 * 1000 + 444),
    });
    const heldClosed = await createMarket(t.db, {
      createdBy: admin.id,
      status: 'closed',
      closeAt: clockAt(-5 * 24 * 60 * 60 * 1000),
    });
    const { delay: closedEraDelay } = await createJudgementDelay(t.db, {
      marketId: heldClosed.id,
      by: a.id,
      reason: delayText.closedEra,
      recordedAt: clockAt(-2 * 24 * 60 * 60 * 1000 - 555),
      nextReviewAt: clockAt(-24 * 60 * 60 * 1000 - 666),
    });
    const { market: heldJudged } = await createProvisionalMarket(t.db, {
      marketId: heldClosed.id,
      publishedAt: clockAt(-24 * 60 * 60 * 1000 - 777),
      disputeWindowMinutes: 60,
    });
    await createCorrectionRequest(t.db, {
      marketId: heldJudged.id,
      by: admin.id,
      requestedAt: clockAt(-3 * 60 * 60 * 1000 - 888),
    });
    const { delay: heldDelay } = await createJudgementDelay(t.db, {
      marketId: heldJudged.id,
      by: a.id,
      reason: delayText.held,
      recordedAt: clockAt(-2 * 60 * 60 * 1000 - 999),
      nextReviewAt: clockAt(2 * 24 * 60 * 60 * 1000 + 123),
    });
    const [held] = await t.db
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.id, heldJudged.id));
    // The early-closed market too, so a card carrying its pause would carry its publication
    // instant, which only its detail may (#24, ADR-0223).
    for (const linked of [market, judged, disputed, corrected, delayed, held!, earlyClosed]) {
      await createThemeMarket(t.db, {
        themeId: theme.id,
        marketId: linked.id,
        createdBy: admin.id,
      });
    }
    await createThemeNotice(t.db, { themeId: theme.id, createdBy: admin.id });

    // A's search (#15): a term nobody else types, and no market's title holds it.
    const searchTerm = `leak-search-${tag}`;
    const search = await createSearch(t.db, { userId: a.id, query: searchTerm });

    // A's visits (#151, ADR-0170): a closed market's detail opened by A on two Korean dates long
    // past, through the table owner (buddha_app writes no date), and the collection's start. A
    // public or owner answer listing what A opened, or when, would carry the market's id or slug
    // or a date.
    const visited = await createMarket(t.db, { createdBy: admin.id, status: 'closed' });
    await setVisitCollectionStart(t.asOwner, new Date('2019-03-10T15:00:00.000Z'));
    for (const date of VISIT_DATES) {
      await createVisit(t.asOwner, { userId: a.id, marketId: visited.id, date });
    }

    // A's notifications (#53, ADR-0157): two unread, through the real write path with the tests'
    // own type (#53 ships none), about the open market every public call reads — a public answer
    // or a market-room event carrying an inbox would carry their labels or ids.
    const notificationLabel = `leak-notice-${tag}`;
    const notifiedAt = Date.now() - 60_000;
    const olderNotice = await createTestNotification(t.db, {
      userId: a.id,
      slug: market.slug,
      label: `${notificationLabel}-older`,
      occurredAt: new Date(notifiedAt - 1_000),
    });
    const newerNotice = await createTestNotification(t.db, {
      userId: a.id,
      slug: market.slug,
      label: notificationLabel,
      occurredAt: new Date(notifiedAt),
    });
    if (newerNotice.kind !== 'created' || olderNotice.kind !== 'created') {
      throw new Error(
        `A's notifications were not created: ${newerNotice.kind}, ${olderNotice.kind}`,
      );
    }

    // A's proposals (#77), counted by A's number's hash: one adopted into the open market every
    // public call reads — a public market answer naming who proposed it would carry A's id or
    // nickname, or the proposal's own words — with the operators' internal memo on it (nobody's
    // to see but theirs, A included), and one 접수, the one B's read and retract name.
    const proposalQuestion = `leak-proposal-${tag}`;
    const proposalCondition = `leak-condition-${tag}`;
    const adoptionMemo = `leak-adoption-${tag}`;
    const internalMemo = `leak-internal-${tag}`;
    const adoptedProposal = await createProposal(t.db, {
      userId: a.id,
      phoneHash,
      question: proposalQuestion,
      yesCondition: proposalCondition,
      status: 'adopted',
      adminId: admin.id,
      adoptionMemo,
      marketId: market.id,
      internalMemo,
    });
    const proposal = await createProposal(t.db, {
      userId: a.id,
      phoneHash,
      question: `${proposalQuestion}-2`,
      createdAt: new Date(adoptedProposal.createdAt.getTime() + 1_000),
    });

    const paymentKey = `leak-payment-${tag}`;
    const [payment] = await t.db
      .insert(schema.payments)
      .values({
        userId: a.id,
        amountCoin: 10_000n,
        priceKrw: 9_700,
        provider: 'mock',
        status: 'succeeded',
        approvedAt: new Date(),
        idempotencyKey: paymentKey,
      })
      .returning();

    const [session] = await t.db
      .select({ token: schema.session.token })
      .from(schema.session)
      .where(eq(schema.session.userId, a.id));
    const [account] = await t.db
      .select({ id: schema.account.id })
      .from(schema.account)
      .where(eq(schema.account.userId, a.id));

    const text = (label: string, value: string): Sentinel => ({ label, value, kind: 'text' });
    const amount = (label: string, value: bigint | number): Sentinel => ({
      label,
      value: String(value),
      kind: 'amount',
    });
    return {
      a,
      b,
      admin,
      market,
      watched,
      visited,
      relatedMarket: related,
      news: { id: news.id },
      post: { id: post.id, mediaId: media.id },
      comment: { id: comment.id },
      notice: { id: notice.id },
      publicId,
      bio,
      profileImageId: profileImage.id,
      theme,
      judgedMarket: judged,
      disputedMarket: disputed,
      disputeId: dispute.id,
      correctedMarket: corrected,
      delayedMarket: delayed,
      heldMarket: held!,
      earlyClosedMarket: earlyClosed,
      delays: {
        closed: { reason: delayText.closed, nextReviewAt: closedDelay.nextReviewAt.toISOString() },
        held: { reason: delayText.held, nextReviewAt: heldDelay.nextReviewAt.toISOString() },
      },
      watchedCategory: watchedCategory!.slug,
      searchId: search.id,
      notificationId: newerNotice.id,
      proposalId: proposal.id,
      phone,
      categoryId,
      paymentId: payment!.id,
      filledOrderId: filled.id,
      filledOrderKey: filledKey,
      regrantKey,
      openOrderId: open.id,
      soldFillId: String(sale.fill.id),
      tradedMarketId: tradedMarket.id,
      settledMarket,
      cursors: {
        ledger: cursorAfter(entry),
        // Past the later of A's two orders by arrival, so the page holds both.
        orders: encodeTupleCursor([], String(Math.max(open.arrivalSeq, filled.arrivalSeq) + 1)),
        // Past A's fill, so the page holds it.
        fills: encodeTupleCursor([], String(record.fill.id + 1)),
        // Past A's record: the next millisecond, so the page holds it.
        settlements: encodeTupleCursor(
          [String(settlement.settledAt.getTime() + 1), '1'],
          settledMarket.id,
        ),
        payments: cursorAfter(payment!),
        watchlist: cursorAfter({ createdAt: watch.watch.watchedAt, id: watched.id }),
        posts: cursorAfter(hiddenPost),
        comments: cursorAfter(hiddenComment),
        reports: cursorAfter(report),
        actions: cursorAfter(hiding),
        proposals: cursorAfter(proposal),
        disputes: cursorAfter({ createdAt: dispute.submittedAt, id: dispute.id }),
        notifications: cursorAfter({ createdAt: new Date(notifiedAt), id: newerNotice.id }),
      },
      sentinels: [
        text('user id', a.id),
        text('email', a.email),
        text('nickname', nickname),
        text('public id', publicId),
        text('profile image', profileImage.id),
        text('post revision', revisionText),
        text('deleted post', deletedText),
        text('comment revision', commentRevisionText),
        text('deleted comment', deletedCommentText),
        text('notice revision', noticeRevisionText),
        text('unpinned notice', unpinnedNoticeText),
        text('hidden post', hiddenPostText),
        text('hidden comment', hiddenCommentText),
        text('moderation note', moderationNote),
        text('restriction note', restrictionNote),
        text('lift reason', liftReason),
        text('account restriction note', accountNote),
        text('approver id', approver.id),
        text('approval reason', approvalReason),
        text('supplement settlement impact', supplementImpact),
        text('supplement approval reason', supplementApproval),
        text('supplement reject reason', supplementRejection),
        text('rejected supplement text', rejectedSupplement.text),
        text('rejected supplement reason', rejectedSupplement.reason),
        text('rejected supplement impact', rejectedSupplement.impact),
        text('pending supplement text', pendingSupplement.text),
        text('pending supplement reason', pendingSupplement.reason),
        text('pending supplement impact', pendingSupplement.impact),
        text('pause note', pauseText.note),
        text('second pause note', pauseText.secondNote),
        text('resume request reason', pauseText.resumeReason),
        text('resume approval reason', pauseText.resumeApproval),
        text('rejected pause decision reason', pauseText.rejectedReason),
        text('pause decision rejection', pauseText.rejection),
        text('second resume request reason', pauseText.secondResumeReason),
        text('result published at', resultPublishedAt.toISOString()),
        text('early result pause note', pauseText.earlyResultNote),
        text('early close request reason', pauseText.earlyCloseReason),
        text('early close approval reason', pauseText.earlyCloseApproval),
        text('pause review result', 'not_judgeable'),
        text('judgement description', judgementText.description),
        text('judgement evidence link', judgementText.link),
        text('judgement fallback reason', judgementText.fallbackReason),
        text('judgement approval reason', judgementText.approval),
        text('judgement collected at', judgementCollectedAt.toISOString()),
        text('judgement published at', judgement.publishedAt.toISOString()),
        text('judgement approval id', judgement.approvalId),
        text('dispute id', dispute.id),
        text('dispute link', disputeText.link),
        text('dispute reason', disputeText.reason),
        text('decided dispute id', decidedDispute.id),
        text('decided dispute link', disputeText.decidedLink),
        text('decided dispute reason', disputeText.decidedReason),
        text('dispute decision reason', disputeText.decision),
        text('corrected v1 description', correctionText.v1Description),
        text('corrected v1 evidence link', correctionText.v1Link),
        text('corrected v1 approval reason', correctionText.v1Approval),
        text('corrected v1 approval id', correctedV1.approvalId),
        text('correction reason', correctionText.reason),
        text('correction description', correctionText.description),
        text('correction evidence link', correctionText.link),
        text('correction approval reason', correctionText.approval),
        text('correction request id', correction.id),
        text('settlement last error', settlementText.lastError),
        text('settlement retry reason', settlementText.retryReason),
        text('earlier delay reason', delayText.earlier),
        text('earlier delay next review', earlierDelay.nextReviewAt.toISOString()),
        text('closed-era delay reason', delayText.closedEra),
        text('closed-era delay next review', closedEraDelay.nextReviewAt.toISOString()),
        ...[earlierDelay, closedDelay, closedEraDelay, heldDelay].flatMap((delay, index) => [
          text(`delay record id ${String(index)}`, delay.id),
          text(`delay recorded at ${String(index)}`, delay.recordedAt.toISOString()),
        ]),
        text('rejected judgement description', judgementText.rejectedDescription),
        text('rejected judgement void reason', judgementText.rejectedVoidReason),
        text('judgement rejection', judgementText.rejection),
        text('account lift reason', accountLiftReason),
        text('pending restriction request', pendingRestriction),
        text('account restriction memo', accountMemo),
        text('retracted restriction request', retractedRestriction),
        text('report description', reportText),
        text('report on A', reportOnA),
        text('moderator id', admin.id),
        text('time zone', timeZone),
        text('real name', realName),
        text('phone', phone),
        text('verification code hash', codeHash),
        text('verification client address', clientIp),
        text('consent client address', consentIp),
        text('consent user agent', consentAgent),
        text('released nickname', releasedNickname),
        text('password', a.password),
        text('session token', session!.token),
        text('account id', account!.id),
        text('ledger memo', memo),
        text('filled order id', filled.id),
        // A's order of its buy from B (#69): on A's ledger row of the fill, never on B's.
        text('traded order id', trade.incomingOrderId),
        text('open order id', open.id),
        text('filled order key', filledKey),
        text('open order key', openKey),
        text('other member user id', maker.user.id),
        text('other member email', maker.user.email),
        text('other member order id', resting.id),
        text('other member order key', makerKey),
        text('counterparty order id', counterpartyOrder.id),
        text('counterparty order key', counterpartyOrder.idempotencyKey),
        text('market maker account id', marketMaker),
        text('market liquidity reason', liquidityReason),
        text('market maker order id', makerBid.id),
        text('market maker order key', makerBidKey),
        // An account's type is recorded on a fill and never answered (결정 5 '#179·#119').
        text('market maker account type', 'market_maker'),
        text('payment id', payment!.id),
        text('payment key', paymentKey),
        text('watched market id', watched.id),
        text('watched market slug', watched.slug),
        text('search term', searchTerm),
        text('search id', search.id),
        text('visited market id', visited.id),
        text('visited market slug', visited.slug),
        ...VISIT_DATES.map((date, i) => text(`visit date ${String(i + 1)}`, date)),
        // Both of A's notifications: the newer's label is a prefix of the older's.
        text('notification label', notificationLabel),
        text('notification id', newerNotice.id),
        text('older notification id', olderNotice.id),
        text('proposal id', proposal.id),
        text('adopted proposal id', adoptedProposal.id),
        text('proposal question', proposalQuestion),
        text('proposal yes condition', proposalCondition),
        text('proposal adoption memo', adoptionMemo),
        text('proposal internal memo', internalMemo),
        text('start grant id', startGrant.id),
        text('phone hash', phoneHash),
        text('signup allowlist entry id', allowlistEntry.id),
        text('regrant id', regrantId),
        text('regrant key', regrantKey),
        amount('regrant amount', AMOUNTS.regrant),
        amount('start grant amount', AMOUNTS.startGrant),
        amount('available balance', AMOUNTS.available),
        amount('locked balance', AMOUNTS.locked),
        amount('position qty', AMOUNTS.positionQty),
        amount('cost basis', AMOUNTS.costBasis),
        amount('realized pnl', AMOUNTS.realizedPnl),
        amount('fill realized pnl', AMOUNTS.fillPnl),
        amount('settlement qty', AMOUNTS.settlementQty),
        amount('settlement cost', AMOUNTS.settlementCost),
      ],
    };
  }

  function call(
    route: DiscoveredRoute,
    input: {
      params?: Record<string, string>;
      query?: Record<string, string>;
      body?: unknown;
      /** The type of a body that is bytes (a Buffer); JSON otherwise. */
      contentType?: string;
      headers?: Record<string, string>;
      cookie?: string;
    },
  ) {
    const query = new URLSearchParams(input.query ?? {}).toString();
    const url = `${route.url.replaceAll(/:(\w+)/g, (_, name: string) => {
      const value = input.params?.[name];
      if (value === undefined) {
        throw new Error(`no value for :${name} of ${route.key}: add it to this file's cases`);
      }
      return encodeURIComponent(value);
    })}${query === '' ? '' : `?${query}`}`;
    const safe = SAFE_METHODS.has(route.method);
    if (!safe && input.body === undefined) {
      throw new Error(`no body for ${route.key}: add it to this file's cases`);
    }
    const bytes = Buffer.isBuffer(input.body) ? input.body : undefined;
    return t.app.inject({
      method: route.method as 'GET',
      url,
      headers: {
        origin: ORIGIN,
        ...(safe
          ? {}
          : {
              'content-type': bytes
                ? (input.contentType ?? 'application/octet-stream')
                : 'application/json',
            }),
        ...input.headers,
        ...(input.cookie ? { cookie: input.cookie } : {}),
      },
      ...(safe ? {} : { payload: bytes ?? JSON.stringify(input.body) }),
    });
  }

  /** The labels of A's values an answer holds. */
  const leaked = (body: string) => leakedValues(body, f.sentinels);

  // ---- public routes ----------------------------------------------------------------------

  it('shows the 운영 마켓메이커’s order in the public book and quote as quantity alone (ADR-0107 결정 5 #179·#119)', async () => {
    const book = parse(
      (await call(routeOf('GET /markets/:id/book'), { params: { id: f.market.id } })).body,
    ) as { data: { contracts: { outcome: string; asks: unknown[]; bids: unknown[] }[] } };
    const [yes, no] = book.data.contracts;
    // Its NO bid at 37 for 9: a NO bid level, and YES supply at 63 — counted, never named.
    expect(no!.bids).toContainEqual({ priceCoin: 37, qty: 9 });
    expect(yes!.asks).toContainEqual({ priceCoin: 63, qty: 9 });
    // Past the other member's 1,000 at 62, a quote for 1,005 reaches it.
    const quote = await call(routeOf('POST /markets/:id/quote'), {
      params: { id: f.market.id },
      body: { outcome: 'YES', side: 'buy', timeInForce: 'ioc', qty: 1_005 },
    });
    expect(parse(quote.body)).toMatchObject({
      data: { filledQty: 1_005, filledAmountCoin: String(1_000 * 62 + 5 * 63) },
    });
    for (const body of [JSON.stringify(book), quote.body]) {
      expect([...leaked(body), ...forbiddenFields(body)]).toEqual([]);
    }
  });

  it('shows a failed payout as `payoutDelayed` alone: no attempts, error or retry reason (#145, ADR-0121)', async () => {
    for (const cookie of [undefined, f.b.cookie, f.a.cookie]) {
      const res = await call(routeOf('GET /markets/:idOrSlug'), {
        params: { idOrSlug: f.settledMarket.slug },
        cookie,
      });
      expect(res.statusCode).toBe(200);
      expect(parse(res.body)).toMatchObject({ data: { judgingRecord: { payoutDelayed: true } } });
      expect([...leaked(res.body), ...forbiddenFields(res.body)]).toEqual([]);
    }
  });

  it('publishes a confirmed 판정 오류 사건’s 판정 정정 alone: no identity, reviewer’s reason or waiting incident (#144, ADR-0165)', async () => {
    // Two settled markets paid on a judgement two other admins made; the fixture's admin registers
    // an incident on each and a second admin confirms one. 오류 내용 and the evidence are public
    // once confirmed (#173 item 13); the waiting one's text, every admin and the reviewer's reason
    // are the operators' alone.
    const reviewer = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, reviewer.id));
    await completeOnboarding(t.db, { userId: reviewer.id });
    await t.app.get(AdminGuard).invalidate(reviewer.id);
    const tag = randomUUID().replaceAll('-', '').slice(0, 10);
    const text = {
      confirmed: `leak-incident-description-${tag}`,
      waiting: `leak-incident-waiting-${tag}`,
      reason: `leak-incident-review-reason-${tag}`,
      link: `https://example.com/leak-incident-${tag}`,
    };
    const paid = async () => {
      const { market, judgement } = await createProvisionalMarket(t.db, {
        market: { createdBy: f.admin.id },
      });
      await resolveMarketNow(t.db, market.id);
      await t.db
        .update(schema.markets)
        .set({ status: 'settled', settledAt: new Date() })
        .where(eq(schema.markets.id, market.id));
      return { market, judgement };
    };
    const write = (url: string, who: TestUser, body: Record<string, unknown>) =>
      t.app.inject({
        method: 'POST',
        url: `/api/v1/admin/markets/${url}`,
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: who.cookie },
        payload: { expectedAccountId: who.id, noConflictConfirmed: true, ...body },
      });
    const registration = (description: string) => ({
      correctedResult: 'NO',
      description,
      evidence: { links: [text.link], collectedAt: new Date(Date.now() - 60_000).toISOString() },
    });
    const confirmed = await paid();
    const waiting = await paid();
    const registered = await write(
      `${confirmed.market.id}/judgement-incidents`,
      f.admin,
      registration(text.confirmed),
    );
    expect(registered.statusCode, registered.body).toBe(200);
    const requestId = (
      parse(registered.body) as { data: { judgementIncident: { pending: { requestId: string } } } }
    ).data.judgementIncident.pending.requestId;
    const approved = await write(
      `${confirmed.market.id}/judgement-incidents/${requestId}/confirm`,
      reviewer,
      { reason: text.reason },
    );
    expect(approved.statusCode, approved.body).toBe(200);
    expect(
      (await write(`${waiting.market.id}/judgement-incidents`, f.admin, registration(text.waiting)))
        .statusCode,
    ).toBe(200);

    const hidden = [
      text.reason,
      text.waiting,
      f.admin.id,
      reviewer.id,
      confirmed.judgement.registeredBy,
      confirmed.judgement.approvedBy,
      requestId,
    ];
    for (const cookie of [undefined, f.b.cookie, f.a.cookie]) {
      for (const { market } of [confirmed, waiting]) {
        const res = await call(routeOf('GET /markets/:idOrSlug'), {
          params: { idOrSlug: market.slug },
          cookie,
        });
        expect(res.statusCode).toBe(200);
        expect(hidden.filter((value) => res.body.includes(value))).toEqual([]);
        expect([...leaked(res.body), ...forbiddenFields(res.body)]).toEqual([]);
        const { correction } = (
          parse(res.body) as { data: { judgingRecord: { correction: unknown } } }
        ).data.judgingRecord;
        if (market === confirmed.market) {
          expect(correction).toMatchObject({
            result: 'NO',
            originalResult: 'YES',
            description: text.confirmed,
            evidence: { links: [text.link] },
          });
          expect(Object.keys(correction as object).sort()).toEqual([
            'compensation',
            'confirmedAt',
            'description',
            'evidence',
            'judgementVersion',
            'originalResult',
            'result',
          ]);
        } else {
          expect(correction).toBeNull();
        }
      }
    }
  });

  it('publishes a 판정 오류 보상 as counts and a total alone: never A, A’s amount as such, or the members’ reason (#144, ADR-0166; 144-6)', async () => {
    // A held NO on a market paid YES; the confirmed correction to NO owes A 200, paid by another
    // admin's approval. A is the one recipient, so the public total is A's amount — 144-6
    // accepted publishing counts and totals (ADR-0166's privacy paragraph); nothing names A, and
    // the members' reason is A's wallet's alone.
    const reviewer = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, reviewer.id));
    await completeOnboarding(t.db, { userId: reviewer.id });
    await t.app.get(AdminGuard).invalidate(reviewer.id);
    const tag = randomUUID().replaceAll('-', '').slice(0, 10);
    const text = {
      userReason: `leak-compensation-user-reason-${tag}`,
      reason: `leak-compensation-request-reason-${tag}`,
      approval: `leak-compensation-approval-${tag}`,
    };
    const { market, judgement } = await createProvisionalMarket(t.db, {
      market: { createdBy: f.admin.id },
    });
    await resolveMarketNow(t.db, market.id);
    const { user: yesHolder } = await createUser(t.db);
    await createStartGrant(t.db, { userId: yesHolder.id, amountCoin: 10_000n });
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: yesHolder.id,
      noHolderId: f.a.id,
      qty: 2,
    });
    await t.db
      .update(schema.markets)
      .set({ status: 'settling' })
      .where(eq(schema.markets.id, market.id));
    await t.db.transaction((tx) => settleMarketPositions(tx, market.id));
    await t.db
      .update(schema.markets)
      .set({ status: 'settled', settledAt: new Date() })
      .where(eq(schema.markets.id, market.id));
    const write = (url: string, who: TestUser, body: Record<string, unknown>) =>
      t.app.inject({
        method: 'POST',
        url: `/api/v1/admin/markets/${market.id}/${url}`,
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: who.cookie },
        payload: { expectedAccountId: who.id, noConflictConfirmed: true, ...body },
      });
    const registered = await write('judgement-incidents', f.admin, {
      correctedResult: 'NO',
      description: '판정 기준 시각의 발표를 잘못 읽었다.',
      evidence: {
        links: ['https://example.com/compensation-evidence'],
        collectedAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    expect(registered.statusCode, registered.body).toBe(200);
    const incidentRequest = (
      parse(registered.body) as { data: { judgementIncident: { pending: { requestId: string } } } }
    ).data.judgementIncident.pending.requestId;
    const confirmed = await write(`judgement-incidents/${incidentRequest}/confirm`, reviewer, {
      reason: '원문을 다시 확인했다.',
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const requested = await write('judgement-compensations', f.admin, {
      reason: text.reason,
      userReason: text.userReason,
    });
    expect(requested.statusCode, requested.body).toBe(200);
    const requestId = (
      parse(requested.body) as {
        data: { judgementIncident: { compensation: { pending: { requestId: string } } } };
      }
    ).data.judgementIncident.compensation.pending.requestId;
    const approved = await write(`judgement-compensations/${requestId}/approve`, reviewer, {
      reason: text.approval,
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const [row] = await t.db
      .select()
      .from(schema.judgementCompensations)
      .where(eq(schema.judgementCompensations.marketId, market.id));
    expect(row).toMatchObject({ userId: f.a.id, amountCoin: 200n, outcome: 'paid' });

    const hidden = [
      text.userReason,
      text.reason,
      text.approval,
      f.a.id,
      f.admin.id,
      reviewer.id,
      judgement.registeredBy,
      row!.id,
      requestId,
    ];
    for (const cookie of [undefined, f.b.cookie, f.a.cookie]) {
      const res = await call(routeOf('GET /markets/:idOrSlug'), {
        params: { idOrSlug: market.slug },
        cookie,
      });
      expect(res.statusCode).toBe(200);
      expect(hidden.filter((value) => res.body.includes(value))).toEqual([]);
      expect([...leaked(res.body), ...forbiddenFields(res.body)]).toEqual([]);
      const { compensation } = (
        parse(res.body) as {
          data: { judgingRecord: { correction: { compensation: Record<string, unknown> } } };
        }
      ).data.judgingRecord.correction;
      // One recipient: the total is A's amount, under no name (144-6).
      expect(compensation).toEqual({
        status: 'paid',
        accountCount: 1,
        paidCount: 1,
        totalCoin: '200',
      });
    }
    // B's own wallet never carries A's compensation; A's does, with the members' reason only.
    const bLedger = await call(routeOf('GET /me/ledger'), { cookie: f.b.cookie });
    expect(bLedger.statusCode).toBe(200);
    expect(bLedger.body).not.toContain(text.userReason);
    const aLedger = await call(routeOf('GET /me/ledger'), { cookie: f.a.cookie });
    expect(aLedger.statusCode).toBe(200);
    expect(aLedger.body).toContain(text.userReason);
    for (const value of [text.reason, text.approval, requestId, f.admin.id, reviewer.id]) {
      expect(aLedger.body).not.toContain(value);
    }
  });

  it('answers every public route without A’s private data, whoever asks', async () => {
    const answers: { route: string; caller: string; status: number; leaks: string[] }[] = [];
    const bodies = new Map<string, string>();
    const persons: { route: string; caller: string; shown: string[] }[] = [];
    const callers = [
      ['anonymous', undefined],
      ['B', f.b.cookie],
      ['A', f.a.cookie],
    ] as const;
    for (const key of Object.keys(PUBLIC_ROUTES)) {
      // A route that shows a person (ADR-0069 decision 5) may hold A's nickname and public id as
      // the author it shows; every other value of A — the account id first — is still a leak.
      const personAllowed = PUBLIC_ROUTES[key]!.showsPerson === undefined ? [] : PERSON_LABELS;
      const allowed = [
        ...personAllowed,
        ...(key === 'GET /markets/:idOrSlug' ? JUDGING_RECORD_LABELS : []),
      ];
      for (const [caller, cookie] of callers) {
        const res = await call(routeOf(key), {
          params: valuesOf(publicParamsOf(key), f),
          body: PUBLIC_BODIES[key]?.(f),
          cookie,
        });
        if (caller === 'anonymous') bodies.set(key, res.body);
        const held = leaked(res.body);
        if (personAllowed.length > 0) {
          persons.push({
            route: key,
            caller,
            shown: held.filter((label) => personAllowed.includes(label)),
          });
        }
        answers.push({
          route: key,
          caller,
          // Kept paid code answers 404 while paid Coin is off; everything else answers, so
          // the check below read a real answer and not an error.
          status: res.statusCode,
          leaks: [
            ...held.filter((label) => !allowed.includes(label)),
            ...forbiddenFields(res.body),
          ],
        });
      }
    }
    // The early-closed market through every other public route about one market (its detail is
    // read below): its pause's publication instant is its detail's alone (#24, ADR-0223), so a
    // book, fills, ticks, quote, related markets, news, posts or themes carrying its pause would
    // hold it — and nothing else of A's either.
    const earlyClosedBodies = new Map<string, string>();
    for (const key of Object.keys(PUBLIC_ROUTES)) {
      if (
        key === 'GET /markets/:idOrSlug' ||
        PUBLIC_ROUTE_PARAMS[key] !== undefined ||
        !/:(?:id|idOrSlug)(?:\/|$)/.test(key)
      ) {
        continue;
      }
      for (const [caller, cookie] of callers) {
        const res = await call(routeOf(key), {
          params: {
            ...valuesOf(publicParamsOf(key), f),
            id: f.earlyClosedMarket.id,
            idOrSlug: f.earlyClosedMarket.slug,
          },
          body: PUBLIC_BODIES[key]?.(f),
          cookie,
        });
        if (caller === 'anonymous') earlyClosedBodies.set(key, res.body);
        answers.push({
          route: key,
          caller,
          status: res.statusCode,
          leaks: [...leaked(res.body), ...forbiddenFields(res.body)],
        });
      }
    }
    // Not vacuous: each was called, and the routes about its theme answered the theme.
    expect([...earlyClosedBodies.keys()].sort()).toEqual(
      [
        'GET /markets/:id/book',
        'GET /markets/:id/fills',
        'GET /markets/:id/news',
        'GET /markets/:id/posts',
        'GET /markets/:id/related',
        'GET /markets/:id/suggestions',
        'GET /markets/:id/themes',
        'GET /markets/:id/ticks',
        'POST /markets/:id/quote',
      ].sort(),
    );
    expect(
      (parse(earlyClosedBodies.get('GET /markets/:id/themes')!) as { data: { id: string }[] }).data,
    ).toEqual([expect.objectContaining({ id: f.theme.id })]);
    // #24 publishes approved versions and correction grounds, never either approval or its actors.
    const correctedDetail = routeOf('GET /markets/:idOrSlug');
    let correctedBody = '';
    for (const [caller, cookie] of callers) {
      const res = await call(correctedDetail, {
        params: { idOrSlug: f.correctedMarket.slug },
        cookie,
      });
      if (caller === 'anonymous') correctedBody = res.body;
      answers.push({
        route: correctedDetail.key,
        caller,
        status: res.statusCode,
        leaks: [
          ...leaked(res.body).filter((label) => !JUDGING_RECORD_LABELS.includes(label)),
          ...forbiddenFields(res.body),
        ],
      });
    }
    // #24 also publishes previous delay reasons and review times, without recorder, record time or
    // id, and an early result's publication instant with its pause, closed early (ADR-0223).
    const detailBodies = new Map<string, string>();
    for (const detailed of [f.delayedMarket, f.heldMarket, f.earlyClosedMarket]) {
      for (const [caller, cookie] of callers) {
        const res = await call(correctedDetail, {
          params: { idOrSlug: detailed.slug },
          cookie,
        });
        if (caller === 'anonymous') detailBodies.set(detailed.id, res.body);
        answers.push({
          route: correctedDetail.key,
          caller,
          status: res.statusCode,
          leaks: [
            ...leaked(res.body).filter((label) => !JUDGING_RECORD_LABELS.includes(label)),
            ...forbiddenFields(res.body),
          ],
        });
      }
    }
    expect(answers).toEqual(
      answers.map(({ route, caller }) => ({
        route,
        caller,
        status: PUBLIC_ROUTES[route]!.preservedPaid ? 404 : 200,
        leaks: [],
      })),
    );
    // The allowance is not vacuous: every route that may show a person showed A, the author of
    // the post it was called with, to everyone — the list and the post page (#46), the post's
    // comments and a comment's reply page (#48) and the 토론 of the market the post is on (#47) —
    // and A's profile showed A (#41), each with A's profile image (#141).
    expect(persons.map(({ route }) => route)).toEqual(
      expect.arrayContaining([
        'GET /posts',
        'GET /posts/:postId',
        'GET /posts/:postId/comments',
        'GET /comments/:commentId/replies',
        'GET /markets/:id/posts',
        'GET /profiles/:publicId',
        'GET /profiles/:publicId/posts',
        'GET /profiles/:publicId/comments',
      ]),
    );
    expect(persons).toEqual(
      persons.map(({ route, caller }) => ({ route, caller, shown: PERSON_LABELS })),
    );
    // The post routes answered A's post, and the image route served A's upload.
    const listed = parse(bodies.get('GET /posts')!) as { data: { id: string }[] };
    expect(listed.data.map((row) => row.id)).toEqual([f.post.id]);
    // The market's 토론 (#47) answered the same card and counted it alone: A's deleted post is in
    // neither its cards nor its count.
    const discussion = parse(bodies.get('GET /markets/:id/posts')!) as {
      data: { id: string }[];
      meta: { total: number };
    };
    expect(discussion.data.map((row) => row.id)).toEqual([f.post.id]);
    expect(discussion.meta.total).toBe(1);
    expect(parse(bodies.get('GET /posts/:postId')!)).toMatchObject({
      data: { state: 'published', id: f.post.id },
    });
    expect(bodies.get('GET /media/:mediaId')).toContain('PNG');
    // The notice routes answered the notice A operated (#138): the fixed area lists it and its
    // page shows it — with nothing of A, whose values the check above found in neither.
    const pinned = parse(bodies.get('GET /notices')!) as { data: { id: string }[] };
    expect(pinned.data.map((row) => row.id)).toEqual([f.notice.id]);
    expect(parse(bodies.get('GET /notices/:noticeId')!)).toMatchObject({
      data: { id: f.notice.id },
    });
    // A's profile image is served the same way, to anyone (#141).
    const profileImage = await t.app.inject({
      method: 'GET',
      url: `/api/v1/media/${f.profileImageId}`,
    });
    expect(profileImage.statusCode).toBe(200);
    expect(profileImage.body).toContain('PNG');
    // The comment route answered A's 댓글 with its 대댓글 and the placeholder of the deleted one.
    const threads = parse(bodies.get('GET /posts/:postId/comments')!) as {
      data: {
        comment: { state: string; id: string };
        replies: { state: string }[];
        repliesNextCursor: string | null;
      }[];
    };
    expect(
      threads.data.map(({ comment, replies, repliesNextCursor }) => ({
        state: comment.state,
        id: comment.id,
        replies: replies.map((reply) => reply.state),
        repliesNextCursor,
      })),
    ).toEqual([
      { state: 'published', id: f.comment.id, replies: ['published'], repliesNextCursor: null },
      {
        state: 'deleted',
        id: expect.any(String) as unknown,
        replies: ['published'],
        repliesNextCursor: null,
      },
    ]);
    // The reply page answered A's 대댓글 under A's 댓글, A named as its author (above).
    const replyPage = parse(bodies.get('GET /comments/:commentId/replies')!) as {
      data: { state: string; parentId: string }[];
    };
    expect(replyPage.data).toEqual([
      expect.objectContaining({ state: 'published', parentId: f.comment.id }),
    ]);
    // The placeholder object is its id alone, read off the raw answer: no author or time rides on
    // it. (A page cursor is the (time, id) of the page's last row, a placeholder's too when one
    // ends a page — ADR-0074 7-10; here none does.)
    expect(threads.data[1]?.comment).toEqual({
      state: 'deleted',
      id: expect.any(String) as unknown,
    });
    // The profile route answered A's profile with its public items (#41) — the 소개 and the
    // category — and counted A's visible posts (not the deleted one) and comments (the 댓글, its
    // 대댓글 and the 대댓글 under the deleted 댓글), so its field names were checked on a full answer.
    // The two likes they hold are A's own, which the total the member received leaves out (owner
    // decision 2026-10-21 answer 3).
    expect(parse(bodies.get('GET /profiles/:publicId')!)).toMatchObject({
      data: {
        member: {
          kind: 'member',
          publicId: f.publicId,
          imageUrl: `/api/v1/media/${f.profileImageId}`,
          isAdmin: false,
        },
        bio: f.bio,
        interestCategories: [expect.objectContaining({ slug: expect.any(String) as unknown })],
        postCount: 1,
        commentCount: 3,
        receivedLikeCount: 0,
      },
    });
    // The profile's lists (#51) answered A's post and A's three comments the profile counts — not
    // the deleted ones, nor the hidden post and comment — newest first, so their field names were
    // checked on full answers.
    const profilePosts = parse(bodies.get('GET /profiles/:publicId/posts')!) as {
      data: { id: string }[];
    };
    expect(profilePosts.data.map((row) => row.id)).toEqual([f.post.id]);
    const profileComments = parse(bodies.get('GET /profiles/:publicId/comments')!) as {
      data: { id: string; post: { state: string; id: string } }[];
    };
    expect(profileComments.data).toHaveLength(3);
    expect(profileComments.data.map(({ post }) => [post.state, post.id])).toEqual(
      Array.from({ length: 3 }, () => ['published', f.post.id]),
    );
    expect(profileComments.data.map((row) => row.id)).toContain(f.comment.id);
    // The answers held A's market, A's fill and the market linked to A's — anonymously — so there
    // was something to leak, and the 관련 시장 answer's item had its field names checked rather
    // than an empty page passing for one.
    expect(bodies.get('GET /markets')).toContain(f.market.id);
    expect(bodies.get('GET /markets')).not.toContain('disputeWindowMinutes');
    // The market's detail answered its rule version history (#80) — v2, the supplement A asked for
    // and an admin approved, then v1 — so the check read a history that could have named A or
    // carried a decision's reason, a 정산 영향 검토 or a request no one approved.
    const history = parse(bodies.get('GET /markets/:idOrSlug')!) as {
      data: { ruleVersions: { version: number; changedItems: string[] }[] };
    };
    expect(
      history.data.ruleVersions.map(({ version, changedItems }) => [version, changedItems]),
    ).toEqual([
      [2, ['description']],
      [1, []],
    ]);
    const related = parse(bodies.get('GET /markets/:id/related')!) as { data: { id: string }[] };
    expect(related.data.map((row) => row.id)).toEqual([f.relatedMarket.id]);
    const suggested = parse(bodies.get('GET /markets/:id/suggestions')!) as {
      data: { items: { id: string }[] };
    };
    // Exercise the fields on actual theme suggestions, including the early-closed
    // market's own route above. A manual link alone is not a representative peer.
    expect(suggested.data.items).toHaveLength(3);
    expect(suggested.data.items.map((row) => row.id)).not.toContain(f.relatedMarket.id);
    // The theme routes (#81) answered the theme, its two markets, its one result, the link on
    // A's market and the recommended order (#409) — so their items' field names were checked —
    // and none names the admin who made the theme, put the markets in, wrote the notice or set
    // the order.
    const ids = (key: string, field = 'id') =>
      (parse(bodies.get(key)!) as { data: Record<string, string>[] }).data.map((row) => row[field]);
    expect(ids('GET /themes')).toEqual([f.theme.id]);
    expect(ids('GET /markets/:id/themes')).toEqual([f.theme.id]);
    expect(ids('GET /featured-themes')).toEqual([f.theme.id]);
    // 관련 소식 (#82, ADR-0184): the admin's one item, exactly its id and four fields — no operator,
    // entry time or edit time — and (below) not the admin's account id.
    expect(ids('GET /markets/:id/news')).toEqual([f.news.id]);
    const [newsItem] = (parse(bodies.get('GET /markets/:id/news')!) as { data: object[] }).data;
    expect(Object.keys(newsItem!).sort()).toEqual([
      'id',
      'publishedAt',
      'sourceName',
      'sourceUrl',
      'title',
    ]);
    expect(ids('GET /themes/:id/markets').sort()).toEqual(
      [
        f.market.id,
        f.judgedMarket.id,
        f.disputedMarket.id,
        f.correctedMarket.id,
        f.delayedMarket.id,
        f.heldMarket.id,
        f.earlyClosedMarket.id,
      ].sort(),
    );
    // The disputed market's card carried its public deadline, its version and '이의 검토 중' (#175,
    // #173 items 6·12) — and none of A's dispute, which the check above found in no answer.
    const disputedCard = (
      parse(bodies.get('GET /themes/:id/markets')!) as { data: Record<string, unknown>[] }
    ).data.find((row) => row.id === f.disputedMarket.id);
    expect(disputedCard).toMatchObject({
      status: 'provisional',
      judgementVersion: 1,
      disputeDeadline: f.disputedMarket.disputeDeadline!.toISOString(),
      disputeOpen: true,
      disputeUnderReview: true,
      judgementDelayed: false,
    });
    // The corrected market's card carried v2 with its result and new deadline (#176) — and none of
    // the correction, which the check above found in no answer.
    const correctedCard = (
      parse(bodies.get('GET /themes/:id/markets')!) as { data: Record<string, unknown>[] }
    ).data.find((row) => row.id === f.correctedMarket.id);
    expect(correctedCard).toMatchObject({
      status: 'provisional',
      resolvedResult: f.correctedMarket.resolvedResult,
      judgementVersion: 2,
      disputeDeadline: f.correctedMarket.disputeDeadline!.toISOString(),
      disputeOpen: true,
    });
    expect(correctedCard).not.toHaveProperty('disputeWindowMinutes');
    // Its detail said the same, so the check above read the corrected market's judgement.
    expect(parse(correctedBody)).toMatchObject({
      data: {
        id: f.correctedMarket.id,
        status: 'provisional',
        resolvedResult: f.correctedMarket.resolvedResult,
        judgementVersion: 2,
        disputeWindowMinutes: 137,
        disputeDeadline: f.correctedMarket.disputeDeadline!.toISOString(),
        disputeOpen: true,
      },
    });
    // The delayed markets' cards read '판정 지연' (#22, #175) and carry no record (ADR-0095 8-6); their
    // details carried the current record, so the check above read a record that could have named A.
    const themeCards = (
      parse(bodies.get('GET /themes/:id/markets')!) as { data: Record<string, unknown>[] }
    ).data;
    for (const [delayedMarket, delay, status] of [
      [f.delayedMarket, f.delays.closed, 'closed'],
      [f.heldMarket, f.delays.held, 'provisional'],
    ] as const) {
      const card = themeCards.find((row) => row.id === delayedMarket.id);
      expect(card).toMatchObject({ status, judgementDelayed: true });
      expect(card).not.toHaveProperty('judgementDelay');
      expect(parse(detailBodies.get(delayedMarket.id)!)).toMatchObject({
        data: {
          id: delayedMarket.id,
          status,
          judgementDelayed: true,
          judgementDelay: { ...delay, nextReviewPassed: false },
        },
      });
    }
    // The early-closed market's card is a closed market's, without its pause — the check above
    // found its publication instant in no card — while its detail carried that pause with the
    // instant (#24), so the allowance for it is not vacuous — the note, entered as admin-only,
    // not (null).
    const earlyClosedCard = themeCards.find((row) => row.id === f.earlyClosedMarket.id);
    expect(earlyClosedCard).toMatchObject({ status: 'closed' });
    expect(earlyClosedCard).not.toHaveProperty('judgingRecord');
    expect(parse(detailBodies.get(f.earlyClosedMarket.id)!)).toMatchObject({
      data: {
        id: f.earlyClosedMarket.id,
        status: 'closed',
        judgingRecord: {
          pauses: [
            {
              reason: 'early_result',
              note: null,
              resultPublishedAt: f.sentinels.find((s) => s.label === 'result published at')!.value,
              reviewResult: null,
              endKind: 'early_closed',
            },
          ],
        },
      },
    });
    expect(ids('GET /themes/:id/results', 'marketId')).toEqual([f.judgedMarket.id]);
    const page = parse(bodies.get('GET /themes/:idOrSlug')!) as { data: { notices: object[] } };
    expect(page.data.notices).toHaveLength(1);
    for (const key of [
      ...Object.keys(PUBLIC_ROUTE_PARAMS),
      'GET /themes',
      'GET /markets/:id/themes',
      'GET /featured-themes',
      'GET /markets/:id/news',
    ]) {
      expect(bodies.get(key), key).not.toContain(f.admin.id);
    }
    // The public row (#121, ADR-0107 결정 6 '남은 것'의 #60 3·6·17·20항): the contract, its
    // price, the YES value, qty, amount and time — exactly those names, no side, order, owner or
    // account type.
    const fills = parse(bodies.get('GET /markets/:id/fills')!) as { data: object[] };
    expect(fills.data).toEqual([
      {
        id: expect.any(String) as string,
        outcome: 'YES',
        priceCoin: PUBLIC_FILL.priceCoin,
        yesPriceCoin: PUBLIC_FILL.priceCoin,
        qty: PUBLIC_FILL.qty,
        amountCoin: String(PUBLIC_FILL.amountCoin),
        createdAt: expect.any(String) as string,
      },
    ]);
  });

  // ---- better-auth ------------------------------------------------------------------------

  it('serves the better-auth routes AUTH_ROUTES registers, as the app is configured here', () => {
    // registry.test.ts lists them from an instance built like the app's; this is the app's own.
    expect(
      discoverAuthRoutes(t.app.get(AUTH))
        .map((route) => route.key)
        .sort(),
    ).toEqual(Object.keys(AUTH_ROUTES).sort());
  });

  /** A better-auth route, called the way the browser does: same origin, JSON. */
  function callAuth(key: string, request: AuthRequest, cookie?: string) {
    const [method, path] = key.split(' ') as [string, string];
    const query = new URLSearchParams(request.query ?? {}).toString();
    const safe = SAFE_METHODS.has(method);
    return t.app.inject({
      method: method as 'GET',
      url: `${AUTH_BASE_PATH}${path}${query === '' ? '' : `?${query}`}`,
      headers: {
        origin: ORIGIN,
        ...(safe ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
      },
      ...(safe ? {} : { payload: JSON.stringify(request.body ?? {}) }),
    });
  }

  it('never answers anyone but A with A’s data on a better-auth route, and A’s data is there', async () => {
    const answers: { route: string; caller: string; status: number; leaks: string[] }[] = [];
    const shown: { route: string; status: number; missing: string[]; shownAnyway: string[] }[] = [];
    for (const [key, authCase] of Object.entries(AUTH_CASES)) {
      const request = authCase.request?.(f) ?? {};
      for (const [caller, cookie] of [
        ['anonymous', undefined],
        ['B', f.b.cookie],
      ] as const) {
        const res = await callAuth(key, request, cookie);
        answers.push({ route: key, caller, status: res.statusCode, leaks: leaked(res.body) });
      }
      if (authCase.own) {
        const own = await callAuth(key, authCase.own.request?.(f) ?? request, f.a.cookie);
        const held = leaked(own.body);
        shown.push({
          route: key,
          status: own.statusCode,
          missing: authCase.own.labels.filter((label) => !held.includes(label)),
          shownAnyway: held.filter((label) => NEVER_SHOWN.includes(label)),
        });
      }
    }
    expect(answers).toEqual(
      answers.map(({ route, caller }) => ({
        route,
        caller,
        status: AUTH_CASES[route]!.status[caller as 'anonymous' | 'B'],
        leaks: [],
      })),
    );
    expect(shown).toEqual(
      shown.map(({ route }) => ({ route, status: 200, missing: [], shownAnyway: [] })),
    );
    // B's session read answered with B: the request reached a session at all.
    expect((await callAuth('GET /get-session', {}, f.b.cookie)).body).toContain(f.b.email);
  });

  // ---- owner-only routes ------------------------------------------------------------------

  it('never answers B with A’s data on an owner-only route, and A’s data is there', async () => {
    const password = () =>
      t.db
        .select({ hash: schema.account.password })
        .from(schema.account)
        .where(eq(schema.account.userId, f.a.id))
        .then((rows) => rows.map((row) => row.hash));
    const passwordBefore = await password();
    // #58: what B's refused onboarding writes would have written — consents, a nickname and its
    // hold, a start grant, interest categories — as it stands before them.
    const onboardingState = () =>
      Promise.all([
        t.db.select().from(schema.consentRecords).orderBy(schema.consentRecords.id),
        t.db
          .select({
            userId: schema.profiles.userId,
            nickname: schema.profiles.nickname,
            confirmed: schema.profiles.nicknameConfirmedAt,
            changed: schema.profiles.nicknameChangedAt,
            interests: schema.profiles.interestsAnsweredAt,
            bio: schema.profiles.bio,
            // #141: the image B's refused upload and deletion would have changed.
            image: schema.profiles.imageId,
          })
          .from(schema.profiles)
          .orderBy(schema.profiles.userId),
        t.db.select().from(schema.nicknameHolds).orderBy(schema.nicknameHolds.id),
        t.db.select().from(schema.startGrants).orderBy(schema.startGrants.id),
        t.db.select().from(schema.profileInterestCategories),
      ]);
    const onboardingBefore = await onboardingState();
    // #46: what B's refused post writes and upload would have written — posts, their history,
    // uploads and their objects — as it stands before them.
    const postState = async () => [
      ...(await Promise.all([
        t.db.select().from(schema.posts).orderBy(schema.posts.id),
        t.db.select().from(schema.postRevisions),
        t.db.select().from(schema.mediaObjects).orderBy(schema.mediaObjects.id),
        t.db.select().from(schema.postImages),
        // #48: the comments and their history B's refused comment writes would have written.
        t.db.select().from(schema.postComments).orderBy(schema.postComments.id),
        t.db.select().from(schema.postCommentRevisions),
        // #49: the likes B's refused unlikes would have taken back.
        t.db.select().from(schema.postLikes),
        t.db.select().from(schema.commentLikes),
        // #50: the reports B's refused reports would have written.
        t.db.select().from(schema.reports).orderBy(schema.reports.id),
        t.db.select().from(schema.moderationActions).orderBy(schema.moderationActions.id),
      ])),
      [...t.storage.objects.keys()].sort(),
    ];
    const postsBefore = await postState();
    const answers: { route: string; status: number; leaks: string[] }[] = [];
    const shown: { route: string; status: number; missing: string[]; shownAnyway: string[] }[] = [];
    for (const key of Object.keys(OWNER_ROUTES)) {
      const ownerCase = OWNER_CASES[key];
      if (!ownerCase) continue; // the case above names it
      const route = routeOf(key);
      const params = valuesOf(ownerCase.params, f);
      const query = valuesOf(ownerCase.query, f);
      const res = await call(route, {
        params,
        query,
        body: ownerCase.body?.(f),
        contentType: ownerCase.contentType,
        headers: ownerCase.headers?.(f),
        cookie: f.b.cookie,
      });
      answers.push({ route: key, status: res.statusCode, leaks: leaked(res.body) });
      if (ownerCase.own) {
        const own = await call(route, { params, query, cookie: f.a.cookie });
        const held = leaked(own.body);
        shown.push({
          route: key,
          status: own.statusCode,
          missing: ownerCase.own.filter((label) => !held.includes(label)),
          // GET /me reads the start grant (GET /me/ledger's unfiltered read is in the fill test
          // below): its amount and id are A's, its hash is nobody's.
          shownAnyway: held.filter((label) => NEVER_SHOWN.includes(label)),
        });
      }
    }
    expect(answers).toEqual(
      answers.map(({ route }) => ({ route, status: OWNER_CASES[route]!.status, leaks: [] })),
    );
    expect(shown).toEqual(
      shown.map(({ route }) => ({ route, status: 200, missing: [], shownAnyway: [] })),
    );

    // A's sale (#124): what it realised is on A's own line of the fill. B is the buyer of that
    // same fill, and reading its own fills — no order named, so the fill is there — reads the
    // line with no figure, and nothing else of A's: the figure is joined for the seller alone.
    const fillsAs = async (cookie: string) => {
      const res = await call(routeOf('GET /me/fills'), { query: { limit: LIMIT() }, cookie });
      const { data } = parse(res.body) as {
        data: { id: string; side: string; realizedPnlCoin: string | null }[];
      };
      const sale = data.find((fill) => fill.id === f.soldFillId);
      return {
        status: res.statusCode,
        leaks: leaked(res.body),
        sale: sale && { side: sale.side, realizedPnlCoin: sale.realizedPnlCoin },
      };
    };
    const aSale = await fillsAs(f.a.cookie);
    expect(aSale).toMatchObject({
      status: 200,
      sale: { side: 'sell', realizedPnlCoin: String(AMOUNTS.fillPnl) },
    });
    expect(aSale.leaks).toContain('fill realized pnl');
    expect(await fillsAs(f.b.cookie)).toEqual({
      status: 200,
      leaks: [],
      sale: { side: 'buy', realizedPnlCoin: null },
    });
    // B was paid nothing anywhere: its settlement records, with no filter at all, are none.
    const paidToB = await call(routeOf('GET /me/settlements'), { cookie: f.b.cookie });
    expect({ status: paidToB.statusCode, body: parse(paidToB.body) }).toMatchObject({
      status: 200,
      body: { data: [] },
    });

    // B's refused writes changed nothing of A's: A's record and code stay, B has no code (its
    // record is its own onboarding's, #58), and nobody was texted (ADR-0070).
    const sentinel = (label: string) => f.sentinels.find((s) => s.label === label)!.value;
    expect(
      await t.db
        .select({
          userId: schema.phoneVerifications.userId,
          realName: schema.phoneVerifications.realName,
          phone: schema.phoneVerifications.phone,
        })
        .from(schema.phoneVerifications)
        .where(eq(schema.phoneVerifications.userId, f.a.id)),
    ).toEqual([{ userId: f.a.id, realName: sentinel('real name'), phone: sentinel('phone') }]);
    // The admin's record is its own onboarding's too (ADR-0072: /admin asks for it).
    expect(
      (await t.db.select().from(schema.phoneVerifications)).map((row) => row.userId).sort(),
    ).toEqual([f.a.id, f.b.id, f.admin.id].sort());
    expect(
      await t.db
        .select({ userId: schema.phoneVerificationCodes.userId })
        .from(schema.phoneVerificationCodes),
    ).toEqual([{ userId: f.a.id }]);
    expect(t.sms.messages).toEqual([]);
    const [profile] = await t.db
      .select({ timeZone: schema.profiles.timeZone })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, f.a.id));
    expect(profile?.timeZone).toBe(sentinel('time zone'));
    // B's refused closure closed nobody (#140): every account is open.
    expect(
      await t.db
        .select({ userId: schema.profiles.userId })
        .from(schema.profiles)
        .where(isNotNull(schema.profiles.closedAt)),
    ).toEqual([]);
    // B's refused re-grant gave nobody anything (#74): A's request id names A's one re-grant. B
    // sending it as itself asks for B's own — refused for B's reasons (no start grant of B's),
    // with B's numbers alone, and nothing written either.
    const regrantRows = () =>
      t.db
        .select({ userId: schema.regrants.userId, requestId: schema.regrants.requestId })
        .from(schema.regrants);
    const aRegrant = { userId: f.a.id, requestId: sentinel('regrant key') };
    expect(await regrantRows()).toEqual([aRegrant]);
    const regrantAsB = await call(routeOf('POST /me/regrant'), {
      headers: { 'idempotency-key': f.regrantKey },
      body: { expectedAccountId: f.b.id },
      cookie: f.b.cookie,
    });
    expect({
      status: regrantAsB.statusCode,
      code: regrantAsB.json<{ error?: { code: string } }>().error?.code,
      leaks: leaked(regrantAsB.body),
    }).toEqual({ status: 409, code: 'REGRANT_NOT_ALLOWED', leaks: [] });
    expect(await regrantRows()).toEqual([aRegrant]);
    expect(passwordBefore).toHaveLength(1);
    expect(await password()).toEqual(passwordBefore);
    // B's refused consent, nickname, change, interests step and interest categories changed
    // nobody's (#58), nor did its 소개 (#41).
    expect(await onboardingState()).toEqual(onboardingBefore);

    // B's refused unwatch left A's watches and their `watch` events, and wrote nothing for B. B
    // asking about either market heard its own state, and A hears A's (#89) — on the open one
    // with the 가격 변동 알림 still on: B's refused switch-off naming A wrote nothing (#146). The
    // rule is null: no release setting is approved in this suite.
    const watches = await t.db
      .select()
      .from(schema.marketWatches)
      .orderBy(schema.marketWatches.watchedAt);
    expect(
      watches.map((row) => ({
        userId: row.userId,
        marketId: row.marketId,
        priceAlert: row.priceAlert,
      })),
    ).toEqual([
      { userId: f.a.id, marketId: f.watched.id, priceAlert: false },
      { userId: f.a.id, marketId: f.market.id, priceAlert: true },
    ]);
    const events = await t.db
      .select()
      .from(schema.marketWatchEvents)
      .orderBy(schema.marketWatchEvents.id);
    expect(
      events.map((row) => ({ userId: row.userId, marketId: row.marketId, action: row.action })),
    ).toEqual([
      { userId: f.a.id, marketId: f.watched.id, action: 'watch' },
      { userId: f.a.id, marketId: f.market.id, action: 'watch' },
    ]);
    // Both may name the same public market. Only its own star is visible to each account.
    for (const [account, watched] of [
      [f.a, true],
      [f.b, false],
    ] as const) {
      const batch = await call(routeOf('GET /me/watchlist/states'), {
        query: { ids: f.market.id, expectedAccountId: account.id },
        cookie: account.cookie,
      });
      expect(batch.json()).toEqual({ data: { items: [{ marketId: f.market.id, watched }] } });
    }
    const stateRoute = routeOf('GET /me/watchlist/:marketId');
    const stateOf = async (marketId: string, cookie: string) =>
      (await call(stateRoute, { params: { marketId }, cookie })).json<{ data: unknown }>().data;
    expect(await stateOf(f.watched.id, f.b.cookie)).toEqual({
      watched: false,
      priceAlert: false,
      priceAlertRule: null,
    });
    expect(await stateOf(f.watched.id, f.a.cookie)).toEqual({
      watched: true,
      priceAlert: false,
      priceAlertRule: null,
    });
    expect(await stateOf(f.market.id, f.b.cookie)).toEqual({
      watched: false,
      priceAlert: false,
      priceAlertRule: null,
    });
    expect(await stateOf(f.market.id, f.a.cookie)).toEqual({
      watched: true,
      priceAlert: true,
      priceAlertRule: null,
    });

    // B's refused unlikes left A's likes (in `postState` below), and B asking what it liked on A's
    // post heard its own nothing while A hears A's (#49).
    const likesRoute = routeOf('GET /me/likes/posts/:postId');
    const likesOf = async (cookie: string) =>
      (await call(likesRoute, { params: { postId: f.post.id }, cookie })).json<{ data: unknown }>()
        .data;
    expect(await likesOf(f.b.cookie)).toEqual({ postLiked: false, likedCommentIds: [] });
    expect(await likesOf(f.a.cookie)).toEqual({
      postLiked: true,
      likedCommentIds: [f.comment.id],
    });

    // B's refused visit wrote nothing — no row for B, none more for A — and A's two stay (#151).
    expect(await readVisits(t.db)).toEqual(
      VISIT_DATES.map((date) => ({ userId: f.a.id, marketId: f.visited.id, date })),
    );

    // B's refused writes left A's search and wrote nothing for B (#15). B's delete naming A's
    // entry as B itself is accepted and reaches nothing: the entry is looked up among B's rows.
    const searches = () =>
      t.db
        .select({ userId: schema.marketSearches.userId, query: schema.marketSearches.query })
        .from(schema.marketSearches);
    const aSearch = { userId: f.a.id, query: sentinel('search term') };
    expect(await searches()).toEqual([aSearch]);
    const asB = await call(routeOf('POST /me/search-history/:id/delete'), {
      params: { id: f.searchId },
      body: { expectedAccountId: f.b.id },
      cookie: f.b.cookie,
    });
    expect(asB.statusCode).toBe(200);
    expect(asB.json<{ data: unknown }>().data).toEqual([]);
    expect(await searches()).toEqual([aSearch]);

    // B's refused read marks left A's notifications unread (#53, ADR-0157). B naming itself on A's
    // notification is NOT_FOUND — the id is looked up among B's own — and B's '모두 읽음' reaches
    // B's inbox alone: both leave A's unread, and A's count is still A's two.
    const unreadOfA = async () =>
      (
        await t.db
          .select({ id: schema.notifications.id, readAt: schema.notifications.readAt })
          .from(schema.notifications)
          .where(eq(schema.notifications.userId, f.a.id))
      ).filter((row) => row.readAt === null).length;
    expect(await unreadOfA()).toBe(2);
    const readAsB = await call(routeOf('POST /me/notifications/:id/read'), {
      params: { id: f.notificationId },
      body: { expectedAccountId: f.b.id },
      cookie: f.b.cookie,
    });
    expect({ status: readAsB.statusCode, leaks: leaked(readAsB.body) }).toEqual({
      status: 404,
      leaks: [],
    });
    const allAsB = await call(routeOf('POST /me/notifications/read-all'), {
      body: { expectedAccountId: f.b.id },
      cookie: f.b.cookie,
    });
    expect(allAsB.statusCode).toBe(200);
    expect(allAsB.json<{ data: unknown }>().data).toEqual({ unreadCount: 0 });
    expect(await unreadOfA()).toBe(2);
    const countRoute = routeOf('GET /me/notifications/unread-count');
    const countOf = async (cookie: string) =>
      (await call(countRoute, { cookie })).json<{ data: unknown }>().data;
    expect(await countOf(f.b.cookie)).toEqual({ unreadCount: 0 });
    expect(await countOf(f.a.cookie)).toEqual({ unreadCount: 2 });

    // B's refused setting write left A's 수신 설정 all on (#56, ADR-0162). Each account's write
    // reaches its own settings alone, and each read answers the cookie's own: A's market off shows
    // to A and not to B, B's community off to B and not to A.
    const settingsRoute = routeOf('GET /me/notifications/settings');
    const settingsOf = async (cookie: string) =>
      (await call(settingsRoute, { cookie })).json<{ data: unknown }>().data;
    const switches = (off: readonly string[]) => ({
      categories: ['trade', 'market', 'community', 'price'].map((category) => ({
        category,
        enabled: !off.includes(category),
      })),
    });
    expect(await settingsOf(f.a.cookie)).toEqual(switches([]));
    const setRoute = routeOf('PUT /me/notifications/settings/:category');
    for (const [who, category] of [
      [f.a, 'market'],
      [f.b, 'community'],
    ] as const) {
      const res = await call(setRoute, {
        params: { category },
        body: { enabled: false, expectedAccountId: who.id },
        cookie: who.cookie,
      });
      expect({ status: res.statusCode, leaks: leaked(res.body) }).toEqual({
        status: 200,
        leaks: [],
      });
    }
    expect(await settingsOf(f.a.cookie)).toEqual(switches(['market']));
    expect(await settingsOf(f.b.cookie)).toEqual(switches(['community']));

    // B's refused post writes and upload wrote nothing (#46). B naming itself on A's post is
    // refused too — only its author changes a post — and A's post stays as it was.
    expect(await postState()).toEqual(postsBefore);
    for (const [key, body] of [
      [
        'PUT /posts/:postId',
        { title: 'B가 고친 글', body: B_POST_BODY, expectedAccountId: f.b.id },
      ],
      ['POST /posts/:postId/delete', { expectedAccountId: f.b.id }],
    ] as const) {
      const res = await call(routeOf(key), {
        params: { postId: f.post.id },
        body,
        cookie: f.b.cookie,
      });
      expect({ key, status: res.statusCode, leaks: leaked(res.body) }).toEqual({
        key,
        status: 403,
        leaks: [],
      });
    }
    // The same of A's comment (#48): only its author changes it.
    for (const [key, body] of [
      ['PUT /comments/:commentId', { body: 'B가 고친 댓글', expectedAccountId: f.b.id }],
      ['POST /comments/:commentId/delete', { expectedAccountId: f.b.id }],
    ] as const) {
      const res = await call(routeOf(key), {
        params: { commentId: f.comment.id },
        body,
        cookie: f.b.cookie,
      });
      expect({ key, status: res.statusCode, leaks: leaked(res.body) }).toEqual({
        key,
        status: 403,
        leaks: [],
      });
    }
    expect(await postState()).toEqual(postsBefore);

    // B reporting A's post as B itself is taken (#50), and its answer — B's own report — holds
    // nothing of A's but what the public reads of the post (its title and start, not sentinels).
    const reported = await call(routeOf('POST /posts/:postId/reports'), {
      params: { postId: f.post.id },
      body: { reason: 'spam', expectedAccountId: f.b.id },
      cookie: f.b.cookie,
    });
    expect({ status: reported.statusCode, leaks: leaked(reported.body) }).toEqual({
      status: 201,
      leaks: [],
    });
    const mine = await call(routeOf('GET /me/reports'), { cookie: f.b.cookie });
    expect({ status: mine.statusCode, leaks: leaked(mine.body) }).toEqual({
      status: 200,
      leaks: [],
    });

    // B cancelling A's resting order as B itself is NOT_FOUND, the same answer as an id naming no
    // order — nothing says A's exists (N04 §7, #178) — and A's order is as it was, as after B's
    // refused cancel naming A.
    const aOrder = async () =>
      (await t.db.select().from(schema.orders).where(eq(schema.orders.id, f.openOrderId)))[0];
    const aOrderBefore = await aOrder();
    expect(aOrderBefore).toMatchObject({ userId: f.a.id, status: 'open', cancelReason: null });
    const cancelAsB = (id: string) =>
      call(routeOf('POST /me/orders/:id/cancel'), {
        params: { id },
        body: { expectedAccountId: f.b.id },
        cookie: f.b.cookie,
      });
    const foreignCancel = await cancelAsB(f.openOrderId);
    const noneCancel = await cancelAsB(randomUUID());
    expect(foreignCancel.statusCode).toBe(404);
    expect(foreignCancel.body).toBe(noneCancel.body);
    expect(leaked(foreignCancel.body)).toEqual([]);
    expect(await aOrder()).toEqual(aOrderBefore);

    // B's refused proposal and retract left A's proposals as they were and wrote nothing for B
    // (#77). B retracting A's proposal as B itself is NOT_FOUND: it is looked up among B's own.
    const proposals = () =>
      t.db
        .select({
          id: schema.marketProposals.id,
          userId: schema.marketProposals.userId,
          status: schema.marketProposals.status,
        })
        .from(schema.marketProposals)
        .orderBy(schema.marketProposals.createdAt);
    const aProposals = [
      { id: sentinel('adopted proposal id'), userId: f.a.id, status: 'adopted' },
      { id: f.proposalId, userId: f.a.id, status: 'submitted' },
    ];
    expect(await proposals()).toEqual(aProposals);
    const retractAsB = await call(routeOf('POST /me/proposals/:id/retract'), {
      params: { id: f.proposalId },
      body: { expectedAccountId: f.b.id },
      cookie: f.b.cookie,
    });
    expect(retractAsB.statusCode).toBe(404);
    expect(await proposals()).toEqual(aProposals);

    // B's refused dispute and retract left A's disputes as they were — and the market's hold — and
    // wrote nothing for B (#175). B retracting A's dispute as B itself is NOT_FOUND: it is looked
    // up among B's own. B's standing on the market is B's (no fill), never A's dispute; A's is
    // A's, its dispute with it.
    const disputes = () =>
      t.db
        .select({
          id: schema.marketDisputes.id,
          userId: schema.marketDisputes.userId,
          status: schema.marketDisputes.status,
        })
        .from(schema.marketDisputes)
        .orderBy(schema.marketDisputes.submittedAt);
    const aDisputes = [
      { id: sentinel('decided dispute id'), userId: f.a.id, status: 'dismissed' },
      { id: f.disputeId, userId: f.a.id, status: 'pending' },
    ];
    const holdCount = async () =>
      (
        await t.db
          .select({ count: schema.markets.disputeHoldCount })
          .from(schema.markets)
          .where(eq(schema.markets.id, f.disputedMarket.id))
      )[0]?.count;
    expect(await disputes()).toEqual(aDisputes);
    expect(await holdCount()).toBe(1);
    const disputeRetractAsB = await call(routeOf('POST /me/disputes/:disputeId/retract'), {
      params: { disputeId: f.disputeId },
      body: { expectedAccountId: f.b.id },
      cookie: f.b.cookie,
    });
    expect({ status: disputeRetractAsB.statusCode, leaks: leaked(disputeRetractAsB.body) }).toEqual(
      { status: 404, leaks: [] },
    );
    expect(await disputes()).toEqual(aDisputes);
    expect(await holdCount()).toBe(1);
    // After a tab switches accounts a restarted page read can carry A's
    // cursor with B's cookie. Even an empty response must identify B.
    const switched = await call(routeOf('GET /me/disputes'), {
      query: { cursor: f.cursors.disputes, limit: LIMIT() },
      cookie: f.b.cookie,
    });
    expect(switched.json()).toEqual({ data: [], meta: { accountId: f.b.id, nextCursor: null } });
    const standing = routeOf('GET /me/disputes/markets/:marketId');
    const standingOf = async (cookie: string) =>
      (await call(standing, { params: { marketId: f.disputedMarket.id }, cookie })).json<{
        data: { accountId: string; eligibility: string; dispute: { id: string } | null };
      }>().data;
    expect(await standingOf(f.b.cookie)).toEqual({
      accountId: f.b.id,
      eligibility: 'no_fill',
      judgementVersion: 1,
      dispute: null,
    });
    expect(await standingOf(f.a.cookie)).toMatchObject({
      accountId: f.a.id,
      eligibility: 'duplicate',
      judgementVersion: 1,
      dispute: { id: f.disputeId, status: 'pending', retractable: true },
    });
  });

  it('lists the fill between A and B on both ledgers, each from its own side, naming no account', async () => {
    // One event, two readers (#116): `/me/ledger` reads either side of the caller's account and
    // signs the amount from it — A paid (−) and is left with its total, B was paid (+) and is
    // left with its own — and never names the other side's account or its owner. Each one's kind
    // is its side's (#69): A's a 매수 체결 with A's order, B's a 매도 체결 with B's, and neither
    // says the stored type nor the other side's order.
    const [fill] = await t.db
      .select()
      .from(schema.ledgerEntries)
      .where(eq(schema.ledgerEntries.type, 'TRADE_FILL'));
    const [orders] = await t.db
      .select({
        incoming: schema.fills.incomingOrderId,
        resting: schema.fills.restingOrderId,
      })
      .from(schema.fills)
      .where(eq(schema.fills.id, Number(fill!.refId)));
    const ledger = routeOf('GET /me/ledger');
    const readAs = async (cookie: string) => {
      const res = await call(ledger, { query: { limit: LIMIT() }, cookie });
      expect(res.statusCode).toBe(200);
      return res.body;
    };
    const fillIn = (body: string) => {
      const rows = (parse(body) as { data: { id: string }[] }).data.filter(
        (row) => row.id === String(fill!.id),
      );
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };
    const aBody = await readAs(f.a.cookie);
    const bBody = await readAs(f.b.cookie);
    const asA = fillIn(aBody);
    const asB = fillIn(bBody);
    expect(asA).toMatchObject({
      kind: 'BUY_FILL',
      amountCoin: '-1234',
      balanceAfterCoin: String(AMOUNTS.available + AMOUNTS.locked),
      marketId: f.tradedMarketId,
      orderId: orders!.incoming,
    });
    expect(asB).toMatchObject({
      kind: 'SELL_FILL',
      amountCoin: '1234',
      balanceAfterCoin: String(fill!.toBalanceAfterCoin),
      marketId: f.tradedMarketId,
      orderId: orders!.resting,
    });
    for (const seen of [asA, asB]) {
      expect(Object.keys(seen).sort()).toEqual([
        'amountCoin',
        'balanceAfterCoin',
        'correctionEffect',
        'createdAt',
        'id',
        'kind',
        'marketId',
        'marketSlug',
        'marketTitle',
        'memo',
        'orderId',
        'refId',
        'refType',
      ]);
      expect(JSON.stringify(seen)).not.toContain(f.a.id);
      expect(JSON.stringify(seen)).not.toContain(f.b.id);
    }
    // Neither answer says the stored type, and neither holds the other side's order.
    for (const body of [aBody, bBody]) {
      expect(body).not.toContain('TRADE_FILL');
      expect(body).not.toContain('PAIR_MINT');
    }
    expect(aBody).not.toContain(orders!.resting);
    expect(bBody).not.toContain(orders!.incoming);
    // Unfiltered, A's own read shows what the filtered case (OWNER_CASES) leaves out — the memo,
    // the start grant — and A's order; nothing nobody is shown. B's holds nothing of A's.
    const held = leaked(aBody);
    expect(held).toEqual(
      expect.arrayContaining([
        'ledger memo',
        'start grant id',
        'start grant amount',
        'traded order id',
      ]),
    );
    expect(held.filter((label) => NEVER_SHOWN.includes(label))).toEqual([]);
    expect(leaked(bBody)).toEqual([]);
  });

  // ---- the market room --------------------------------------------------------------------

  async function openSocket(cookie?: string): Promise<ClientSocket> {
    const socket = io(`${t.url!}${REALTIME_NAMESPACE}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      ...(cookie ? { extraHeaders: { cookie, origin: ORIGIN } } : {}),
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket did not connect')), 5_000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('connect_error', (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return socket;
  }

  /**
   * Subscribes and waits until the gateway has applied it: `marketIds: []` is refused, and the
   * gateway handles one socket's messages in order (market.gateway.test.ts `roundTrip`). The
   * refusal it waited for is returned: a direct send (REALTIME_EMITS), read like any answer.
   */
  async function subscribe(socket: ClientSocket, marketId: string): Promise<unknown> {
    socket.emit('subscribe', { marketIds: [marketId] });
    const refused = new Promise<unknown>((resolve) => {
      socket.once(REALTIME_EXCEPTION_EVENT, (payload: unknown) => resolve(payload));
    });
    socket.emit('subscribe', { marketIds: [] });
    return refused;
  }

  it('keeps the market room public: none of A’s events, values or fields reach it', async () => {
    // A CLOSED market whose judgement A registered (#152; the record, as the fixture's, needs no
    // admin role of A's), for the approval that publishes its provisional result below.
    const closed = await createMarket(t.db, { createdBy: f.admin.id, status: 'closed' });
    const registration = await createJudgementRequest(t.db, { marketId: closed.id, by: f.a.id });
    // And one of the early-closed market's, whose approval publishes its status while its pause
    // holds the publication instant only its detail may (#24, ADR-0223).
    const earlyClosedRegistration = await createJudgementRequest(t.db, {
      marketId: f.earlyClosedMarket.id,
      by: f.a.id,
    });
    // An open market a member orders in through the intake, for its `market:book` (#179), and
    // another fills against, for its `market:trade` and `market:tick` (#121).
    const booked = await createMarket(t.db, { createdBy: f.admin.id });
    const watchers = { anonymous: await openSocket(), B: await openSocket(f.b.cookie) };
    const received: { watcher: string; event: string; payload: unknown }[] = [];
    for (const [watcher, socket] of Object.entries(watchers)) {
      for (const marketId of [
        f.market.id,
        closed.id,
        f.disputedMarket.id,
        f.delayedMarket.id,
        f.earlyClosedMarket.id,
        booked.id,
      ]) {
        const refusal = JSON.stringify(await subscribe(socket, marketId));
        // The refusal envelope a socket is sent directly carries nothing of A's either.
        expect({
          watcher,
          refusal,
          leaks: [...leaked(refusal), ...forbiddenFields(refusal)],
        }).toEqual({
          watcher,
          refusal: expect.stringContaining('VALIDATION_ERROR') as string,
          leaks: [],
        });
      }
      socket.onAny((event: string, payload: unknown) => {
        received.push({ watcher, event, payload });
      });
    }

    // A's own events: published to A's room as the API does, and smuggled onto the market's.
    const ts = new Date().toISOString();
    const own = {
      'user:balance': {
        type: 'user:balance',
        availableCoin: String(AMOUNTS.available),
        lockedCoin: String(AMOUNTS.locked),
        ledgerEntryId: '1',
        ts,
      },
      'user:position': {
        type: 'user:position',
        marketId: f.market.id,
        outcome: 'YES',
        qty: AMOUNTS.positionQty,
        costBasisCoin: String(AMOUNTS.costBasis),
        realizedPnlCoin: String(AMOUNTS.realizedPnl),
        settled: false,
        version: 1,
        ts,
      },
      // A signal with no state (#53, ADR-0157): its absence from the market room is what counts.
      'user:notification': { type: 'user:notification', ts },
    } satisfies { [K in UserRealtimeEvent['type']]: Extract<UserRealtimeEvent, { type: K }> };
    const publisher = t.app.get(MarketPublisher);
    const raw = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    try {
      for (const event of Object.values(own)) {
        await publisher.publishUser(f.a.id, event);
        await raw.publish(marketChannel(f.market.id), JSON.stringify(event));
      }
    } finally {
      await raw.quit();
    }
    // Then a real public event, published after them: the admin pauses the market (#114) — the
    // one-admin transition — with a public note absent from the event itself.
    const paused = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${f.market.id}/pause`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: f.admin.cookie },
      payload: {
        reason: 'ledger_failure',
        note: f.sentinels.find((s) => s.label === 'pause note')!.value,
        publicNoticeConfirmed: true,
        nextNoticeAt: new Date(Date.now() + 3_600_000).toISOString(),
        expectedAccountId: f.admin.id,
      },
    });
    expect(paused.statusCode).toBe(200);
    // And the other path that publishes one (#152): the admin approves A's registration, with a
    // reason only operators read, and the provisional result goes public with its status.
    await setReleaseSetting(t.db, {
      adminId: f.admin.id,
      key: DISPUTE_WINDOW_SETTING.key,
      status: 'test',
      value: 60,
    });
    const approved = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${closed.id}/judgements/${registration.id}/approve`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: f.admin.cookie },
      payload: {
        reason: f.sentinels.find((s) => s.label === 'judgement approval reason')!.value,
        noConflictConfirmed: true,
        eventDeadlineConfirmed: true,
        expectedAccountId: f.admin.id,
      },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    // The same for the early-closed market: its provisional status goes out, never its pause.
    const earlyClosedApproved = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${f.earlyClosedMarket.id}/judgements/${earlyClosedRegistration.id}/approve`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: f.admin.cookie },
      payload: {
        reason: f.sentinels.find((s) => s.label === 'judgement approval reason')!.value,
        noConflictConfirmed: true,
        eventDeadlineConfirmed: true,
        expectedAccountId: f.admin.id,
      },
    });
    expect(earlyClosedApproved.statusCode, earlyClosedApproved.body).toBe(200);
    // And a 판정 이의's decision (#175): the admin dismisses A's pending dispute with a reason, and
    // the market's unchanged status is published again so open details refetch their labels and
    // public decision reason (#24). The event never carries that reason or the private submission.
    const dismissed = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${f.disputedMarket.id}/disputes/${f.disputeId}/dismiss`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: f.admin.cookie },
      payload: {
        reason: f.sentinels.find((s) => s.label === 'dispute decision reason')!.value,
        noConflictConfirmed: true,
        expectedAccountId: f.admin.id,
      },
    });
    expect(dismissed.statusCode, dismissed.body).toBe(200);
    // And a 판정 정정 (#176): A registers one of the judgement just published, with its 정정 사유
    // and grounds (the record, as the fixture's, needs no admin role of A's), and the admin
    // approves it with a reason — v2's result goes public under a new key. The detail has approved
    // grounds (#24); the event carries none of them, the registrant or the approval.
    const sentinel = (label: string) => f.sentinels.find((s) => s.label === label)!.value;
    const correction = await createCorrectionRequest(t.db, {
      marketId: closed.id,
      by: f.a.id,
      result: 'NO',
      reason: sentinel('correction reason'),
      description: sentinel('correction description'),
      evidence: { links: [sentinel('correction evidence link')] },
    });
    const corrected = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${closed.id}/judgements/${correction.id}/approve`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: f.admin.cookie },
      payload: {
        reason: sentinel('correction approval reason'),
        noConflictConfirmed: true,
        eventDeadlineConfirmed: true,
        expectedAccountId: f.admin.id,
      },
    });
    expect(corrected.statusCode, corrected.body).toBe(200);
    // And a 판정 지연 기록 (#142): the admin records the delayed market's reason and next review
    // time, and its unchanged status is published again so open details refetch the record —
    // never its id, when or who recorded it (#173 item 13: the admin is no sentinel of A's, so
    // they are looked for by name below), nor any record A made.
    const recorded = await t.app.inject({
      method: 'POST',
      url: `/api/v1/admin/markets/${f.delayedMarket.id}/judgement-delays`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: f.admin.cookie },
      payload: {
        reason: '발표가 다시 미뤄졌다.',
        nextReviewAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        expectedAccountId: f.admin.id,
      },
    });
    expect(recorded.statusCode, recorded.body).toBe(200);
    const delay = recorded.json<{ data: AdminMarket }>().data.judgementDelays[0]!;
    expect(delay.recordedBy).toEqual({ id: f.admin.id, nickname: expect.any(String) as string });
    /** The labels of the record's operator-only values an answer holds. */
    const delayLeaks = (body: string) =>
      Object.entries({
        'delay record id': delay.id,
        'delay recorded at': delay.recordedAt,
        'delay recorder id': delay.recordedBy.id,
        'delay recorder nickname': delay.recordedBy.nickname!,
      }).flatMap(([label, value]) => (body.includes(value) ? [label] : []));
    // The detail it is refetched for shows the record's reason and next review time alone.
    for (const cookie of [undefined, f.b.cookie]) {
      const res = await call(routeOf('GET /markets/:idOrSlug'), {
        params: { idOrSlug: f.delayedMarket.slug },
        cookie,
      });
      expect(parse(res.body)).toMatchObject({
        data: { judgementDelay: { reason: delay.reason, nextReviewAt: delay.nextReviewAt } },
      });
      expect(delayLeaks(res.body)).toEqual([]);
    }
    // A member's order rests through the real intake. Both watchers get public
    // aggregates, never the order, its owner or its account type (#431).
    const trader = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: trader.id });
    await createStartGrant(t.db, { userId: trader.id, amountCoin: 1_000n });
    await openOrderIntake(t.db, { adminId: f.admin.id });
    const ordered = await t.app.inject({
      method: 'POST',
      url: `/api/v1/markets/${booked.id}/orders`,
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
        cookie: trader.cookie,
      },
      payload: {
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'gtc',
        limitPriceCoin: 41,
        qty: 2,
        expectedAccountId: trader.id,
      },
    });
    expect(ordered.statusCode, ordered.body).toBe(200);
    const restingId = ordered.json<{ data: { order: { id: string } } }>().data.order.id;
    // Wait for both initial snapshots before changing the book. A burst of
    // signals can share a single read of the already updated depth.
    const count = (event: string) => received.filter((entry) => entry.event === event).length;
    const placedAt = Date.now();
    while (count('market:book') < 2) {
      if (Date.now() - placedAt > 5_000) throw new Error('missing initial book snapshots');
      await sleep(20);
    }
    // And a fill (#121): a second member's IOC NO buy meets that YES bid at 41 as NO at 59 — one
    // pair mint, published as one anonymous `market:trade` and one `market:tick` beside the book's
    // signal. Neither member's id, either order, a taker direction or an account type in them.
    const taker = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: taker.id });
    await createStartGrant(t.db, { userId: taker.id, amountCoin: 1_000n });
    const taken = await t.app.inject({
      method: 'POST',
      url: `/api/v1/markets/${booked.id}/orders`,
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
        cookie: taker.cookie,
      },
      payload: {
        outcome: 'NO',
        side: 'buy',
        timeInForce: 'ioc',
        limitPriceCoin: 99,
        qty: 1,
        expectedAccountId: taker.id,
      },
    });
    expect(taken.statusCode, taken.body).toBe(200);
    const takenId = taken.json<{ data: { order: { id: string } } }>().data.order.id;
    const started = Date.now();
    while (
      count('market:status') < 12 ||
      count('market:book') < 4 ||
      count('market:trade') < 2 ||
      count('market:tick') < 2
    ) {
      if (Date.now() - started > 5_000) throw new Error('the events did not reach both');
      await sleep(20);
    }

    // All the synchronous events and both asynchronously read books have arrived.
    expect(received.map(({ watcher, event }) => `${watcher} ${event}`).sort()).toEqual([
      'B market:book',
      'B market:book',
      ...Array.from({ length: 6 }, () => 'B market:status'),
      'B market:tick',
      'B market:trade',
      'anonymous market:book',
      'anonymous market:book',
      ...Array.from({ length: 6 }, () => 'anonymous market:status'),
      'anonymous market:tick',
      'anonymous market:trade',
    ]);
    const fillEvents = new Set(['market:book', 'market:trade', 'market:tick']);
    for (const { event, payload } of received.filter((entry) => fillEvents.has(entry.event))) {
      for (const value of [restingId, takenId, trader.id, taker.id, 'market_maker', 'human']) {
        expect({ event, leaked: JSON.stringify(payload).includes(value) }).toEqual({
          event,
          leaked: false,
        });
      }
    }
    for (const watcher of Object.keys(watchers)) {
      const books = received.filter(
        (entry) => entry.watcher === watcher && entry.event === 'market:book',
      );
      expect(books.map((entry) => entry.payload)).toEqual(
        [2, 1].map((qty) => ({
          type: 'market:book',
          marketId: booked.id,
          ts: expect.any(String) as string,
          confirmedAt: expect.any(String) as string,
          snapshot: {
            readStartedAt: expect.any(String) as string,
            asOf: expect.any(String) as string,
            marketId: booked.id,
            marketRejectReason: null,
            contracts: [
              {
                outcome: 'YES',
                bids: [{ priceCoin: 41, qty }],
                asks: [],
                bestBidCoin: 41,
                bestAskCoin: null,
              },
              {
                outcome: 'NO',
                bids: [],
                asks: [{ priceCoin: 59, qty }],
                bestBidCoin: null,
                bestAskCoin: 59,
              },
            ],
          },
        })),
      );
    }
    for (const { event, payload } of received.filter((entry) => entry.event === 'market:trade')) {
      expect({ event, payload }).toEqual({
        event,
        payload: {
          type: 'market:trade',
          marketId: booked.id,
          confirmedAt: expect.any(String) as string,
          fillId: expect.any(String) as string,
          outcome: 'NO',
          priceCoin: 59,
          yesPriceCoin: 41,
          qty: 1,
          amountCoin: '59',
          ts: expect.any(String) as string,
        },
      });
    }
    for (const { event, payload } of received.filter((entry) => entry.event === 'market:tick')) {
      expect({ event, payload }).toEqual({
        event,
        payload: {
          type: 'market:tick',
          marketId: booked.id,
          fillId: expect.any(String) as string,
          quantity: 1,
          lastPrice: 41,
          volumeCoin: '59',
          tradeCount: 1,
          traderCount: 2,
          statsRevision: '1',
          ts: expect.any(String) as string,
        },
      });
    }
    const payloadsOf = (marketId: string) =>
      received
        .map(
          ({ payload }) => payload as { marketId: string; status: string; resolvedResult: string },
        )
        .filter((payload) => payload.marketId === marketId);
    const statusesOf = (marketId: string) => payloadsOf(marketId).map(({ status }) => status);
    expect(statusesOf(closed.id)).toEqual(Array.from({ length: 4 }, () => 'provisional'));
    // Each watcher had the provisional YES and the corrected NO.
    expect(
      payloadsOf(closed.id)
        .map(({ resolvedResult }) => resolvedResult)
        .sort(),
    ).toEqual(['NO', 'NO', 'YES', 'YES']);
    expect(statusesOf(f.disputedMarket.id)).toEqual(['provisional', 'provisional']);
    expect(statusesOf(f.delayedMarket.id)).toEqual(['closed', 'closed']);
    expect(statusesOf(f.earlyClosedMarket.id)).toEqual(['provisional', 'provisional']);
    for (const { event, payload } of received) {
      const registered = REALTIME_EVENT_REGISTRY[event as keyof typeof REALTIME_EVENT_REGISTRY];
      expect({ event, channel: registered?.channel }).toEqual({ event, channel: 'market' });
      const body = JSON.stringify(payload);
      expect({
        event,
        leaks: [
          ...leaked(body),
          ...forbiddenFields(body),
          ...(body.includes(correction.id) ? ['correction request id'] : []),
          ...delayLeaks(body),
        ],
      }).toEqual({ event, leaks: [] });
    }
  });

  it('answers B’s reply notice with the replier’s public face alone, and none once the reply is hidden (#135, ADR-0161; 52-15)', async () => {
    // A third account replies — A's nickname and public id are sentinels of every B answer. The
    // comment goes through the real path, which writes B's notice in its transaction.
    const replier = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: replier.id });
    const bPost = await createPost(t.db, { marketId: f.market.id, authorId: f.b.id });
    const written = await t.app.inject({
      method: 'POST',
      url: `/api/v1/posts/${bPost.id}/comments`,
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: replier.cookie },
      payload: { body: '답글', expectedAccountId: replier.id },
    });
    expect(written.statusCode, written.body).toBe(201);
    const commentId = written.json<{ data: { id: string } }>().data.id;
    const [face] = await t.db
      .select({ publicId: schema.profiles.publicId, nickname: schema.profiles.nickname })
      .from(schema.profiles)
      .where(eq(schema.profiles.userId, replier.id));
    const inboxOfB = async () => {
      const res = await t.app.inject({
        method: 'GET',
        url: '/api/v1/me/notifications',
        headers: { cookie: f.b.cookie },
      });
      expect(res.statusCode, res.body).toBe(200);
      // Never the replier's account id, and none of A's values.
      expect({ replier: res.body.includes(replier.id), leaks: leaked(res.body) }).toEqual({
        replier: false,
        leaks: [],
      });
      const items = res.json<{ data: Notification[] }>().data;
      return items.filter((item) => item.type === 'post_replied');
    };
    expect(await inboxOfB()).toEqual([
      expect.objectContaining({
        params: { replyId: commentId, replyCreatedAt: expect.any(String) as unknown },
        target: { kind: 'post', postId: bPost.id },
        replyAuthor: {
          kind: 'member',
          publicId: face!.publicId,
          nickname: face!.nickname,
          imageUrl: null,
          isAdmin: false,
        },
      }),
    ]);
    await t.db
      .update(schema.postComments)
      .set({ hiddenAt: new Date() })
      .where(eq(schema.postComments.id, commentId));
    expect((await inboxOfB()).map((item) => item.replyAuthor)).toEqual([null]);
  });
});
