import { describe, expect, it } from 'vitest';
import {
  PRIVATE_DATA,
  PRIVATE_DATA_IDS,
  type PrivateDataId,
  findPrivateField,
} from './private-data.js';

const items = (name: string) => [...new Set(findPrivateField(name).map((hit) => hit.item))];

describe('PRIVATE_DATA (#113)', () => {
  it('lists each item once, in the order of its ids, with a basis and fields', () => {
    expect(PRIVATE_DATA.map((item) => item.id)).toEqual([...PRIVATE_DATA_IDS]);
    for (const item of PRIVATE_DATA) {
      expect(item.name.trim(), item.id).not.toBe('');
      expect(item.basis.trim(), item.id).not.toBe('');
      // Something names it: a run of words, or a thing and whose it is.
      if (item.owned === undefined) expect(item.fields.length, item.id).toBeGreaterThan(0);
      else {
        expect(item.owned.words.length, item.id).toBeGreaterThan(0);
        expect(item.owned.whose.length, item.id).toBeGreaterThan(0);
      }
      for (const run of item.fields) {
        expect(run.length, item.id).toBeGreaterThan(0);
        // Lower case, as identifierWords gives them: a digit may follow a letter (`p90` of
        // `p90Ms`, `observation-metrics`), never start a word.
        for (const word of run) expect(word, item.id).toMatch(/^[a-z][a-z0-9]*$/);
      }
      for (const word of [...(item.owned?.words ?? []), ...(item.owned?.whose ?? [])]) {
        expect(word, item.id).toMatch(/^[a-z]+$/);
      }
      if (item.pending !== undefined) expect(item.pending.trim(), item.id).not.toBe('');
    }
  });

  it('names the items #113 lists, the ones nothing stores yet included', () => {
    expect(PRIVATE_DATA_IDS).toEqual(
      expect.arrayContaining([
        'email',
        'real-name',
        'phone',
        'time-zone',
        'watchlist',
        'search-history',
        'likers',
        'identity-verification',
        'consent',
        'former-nickname',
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
      ]),
    );
    expect(
      PRIVATE_DATA.filter((item) => item.pending !== undefined).map((item) => item.id),
    ).toEqual([]);
  });
});

describe('findPrivateField', () => {
  it.each<[string, PrivateDataId]>([
    ['balance', 'balance'],
    ['availableCoin', 'balance'],
    ['locked_coin', 'balance'],
    ['startGrant', 'balance'],
    ['start_grants', 'balance'],
    ['start_grant_numbers', 'balance'],
    ['regrant', 'balance'],
    ['regrantStatus', 'balance'],
    ['regrants', 'balance'],
    ['ledgerAccount', 'balance'],
    ['ledgerAccounts', 'balance'],
    ['ledger_accounts', 'balance'],
    ['ledgerAccountId', 'balance'],
    ['ledgerCoin', 'balance'],
    ['ledger_coin', 'balance'],
    ['orderId', 'orders'],
    ['counterparty_order_id', 'orders'],
    ['orders', 'orders'],
    ['idempotencyKey', 'orders'],
    ['position', 'holdings'],
    ['holdings', 'holdings'],
    ['costBasisCoin', 'holdings'],
    ['realizedPnlCoin', 'pnl'],
    ['unrealizedProfit', 'pnl'],
    ['myFills', 'fills'],
    ['userFills', 'fills'],
    ['accountFills', 'fills'],
    ['fillsByUser', 'fills'],
    ['fills_by_account', 'fills'],
    ['traderFills', 'fills'],
    ['ownFills', 'fills'],
    ['memberTradeHistory', 'fills'],
    ['userTrades', 'fills'],
    ['userId', 'counterparty'],
    ['accountId', 'counterparty'],
    ['counterpartyType', 'counterparty'],
    ['makerOrderId', 'counterparty'],
    ['traderId', 'counterparty'],
    ['email', 'email'],
    ['realName', 'real-name'],
    ['buyer_full_name', 'real-name'],
    ['phone', 'phone'],
    ['mobileNumber', 'phone'],
    ['userTimeZone', 'time-zone'],
    ['profileTimeZone', 'time-zone'],
    ['memberZone', 'time-zone'],
    ['myTimeZone', 'time-zone'],
    ['viewer_tz', 'time-zone'],
    ['timeZoneOfAccount', 'time-zone'],
    ['traderTimezone', 'time-zone'],
    ['watchCount', 'watchlist'],
    ['watcherCount', 'watchlist'],
    ['isWatched', 'watchlist'],
    ['myWatchlist', 'watchlist'],
    ['isInterested', 'watchlist'],
    ['recentSearches', 'search-history'],
    ['searchHistory', 'search-history'],
    ['lastSearchedAt', 'search-history'],
    ['userQueries', 'search-history'],
    ['mySearch', 'search-history'],
    ['notifications', 'notifications'],
    ['unreadCount', 'notifications'],
    ['userInbox', 'notifications'],
    ['likedByMe', 'likers'],
    ['isLiked', 'likers'],
    ['liked_by', 'likers'],
    ['likerIds', 'likers'],
    ['likers', 'likers'],
    ['identityVerification', 'identity-verification'],
    ['verification', 'identity-verification'],
    ['verifiedAt', 'identity-verification'],
    ['phoneVerified', 'identity-verification'],
    ['otpSentAt', 'identity-verification'],
    ['ci', 'identity-verification'],
    ['birthDate', 'identity-verification'],
    ['clientIp', 'identity-verification'],
    ['ip_address', 'identity-verification'],
    ['consents', 'consent'],
    ['consentedAt', 'consent'],
    ['marketingConsent', 'consent'],
    ['agreedAt', 'consent'],
    ['userAgent', 'consent'],
    ['user_agent', 'consent'],
    ['previousNickname', 'former-nickname'],
    ['nicknameHistory', 'former-nickname'],
    ['nickname_changed_at', 'former-nickname'],
    ['nicknameChangeAvailableAt', 'former-nickname'],
    ['releasedNickname', 'former-nickname'],
    ['nickname_holds', 'former-nickname'],
    ['proposal', 'proposal'],
    ['proposalId', 'proposal'],
    ['market_proposals', 'proposal'],
    ['proposer', 'proposal'],
    ['proposerNickname', 'proposal'],
    ['proposedBy', 'proposal'],
    ['submitter', 'dispute'],
    ['submittedBy', 'dispute'],
    ['disputeReason', 'dispute'],
    ['dispute_links', 'dispute'],
    ['myDispute', 'dispute'],
    ['userDisputes', 'dispute'],
    ['passwordHash', 'auth-secret'],
    ['sessionToken', 'auth-secret'],
    ['riskFlags', 'risk-flag'],
    ['needsReview', 'risk-flag'],
    ['linkFlags', 'risk-flag'],
    ['flaggedAt', 'risk-flag'],
    ['repeatedLink', 'risk-flag'],
    ['isSuspended', 'risk-flag'],
    ['sanctionEndsAt', 'risk-flag'],
    ['activeSanctions', 'risk-flag'],
    ['warningCount', 'risk-flag'],
    ['warned_at', 'risk-flag'],
    ['authorPosition', 'author-holding'],
    ['author_side', 'author-holding'],
    ['hidden', 'moderation'],
    ['hiddenAt', 'moderation'],
    ['isHidden', 'moderation'],
    ['hiddenReason', 'moderation'],
    ['hide_reason', 'moderation'],
    ['hidingReason', 'moderation'],
    ['moderationStatus', 'moderation'],
    ['moderations', 'moderation'],
    ['moderatedAt', 'moderation'],
    ['moderatorId', 'moderation'],
    ['moderators', 'moderation'],
    ['reportCount', 'reports'],
    ['reports', 'reports'],
    ['reporterId', 'reports'],
    ['reported_by', 'reports'],
    ['isReported', 'reports'],
    ['reportingUsers', 'reports'],
    ['hasBot', 'market-maker'],
    ['bot_status', 'market-maker'],
    ['controlGeneration', 'market-maker'],
    ['demandSnapshot', 'market-maker'],
    ['beforeDesiredEnabled', 'market-maker'],
    ['marketMakerInventory', 'market-maker'],
    ['liquidityB', 'market-maker'],
    ['liquiditySettings', 'market-maker'],
    ['maxLossCoin', 'market-maker'],
    ['reservedWorstLossCoin', 'market-maker'],
    ['capital', 'market-maker'],
    ['investedCoin', 'market-maker'],
    ['recoveredCoin', 'market-maker'],
    ['fundsCoin', 'market-maker'],
    ['safetyTicks', 'market-maker'],
    ['utilizationBp', 'market-maker'],
    ['allocatedCoin', 'market-maker'],
    ['vaultBalance', 'market-maker'],
    ['topHolderConcentration', 'market-maker'],
    ['accountType', 'account-type'],
    ['account_type', 'account-type'],
    ['counterpartyAccountTypes', 'account-type'],
    ['accountKind', 'account-type'],
    ['isHuman', 'account-type'],
    ['humanAccount', 'account-type'],
    ['humans', 'account-type'],
    ['settlementLastError', 'operation-records'],
    ['settlementAttempts', 'operation-records'],
    ['recallAttempts', 'operation-records'],
    ['reasonBasis', 'operation-records'],
    ['retryOutcome', 'operation-records'],
    ['medianMs', 'observation-metrics'],
    ['p90Ms', 'observation-metrics'],
    ['pendingTargets', 'observation-metrics'],
    ['pendingTargetsEarlier', 'observation-metrics'],
    ['reportHandling', 'observation-metrics'],
    ['afterSettlement', 'observation-metrics'],
    ['resultView', 'observation-metrics'],
    ['visitsSince', 'observation-metrics'],
    ['visitsPurgedThrough', 'observation-metrics'],
    ['visitedAt', 'market-visits'],
    ['lastVisit', 'market-visits'],
    ['visitors', 'market-visits'],
    ['revisitCount', 'market-visits'],
    ['signupAllowlist', 'signup-allowlist'],
    ['allowlisted', 'signup-allowlist'],
    ['allowListEntries', 'signup-allowlist'],
  ])('finds %s (%s)', (name, item) => {
    expect(items(name)).toContain(item);
  });

  it.each([
    'id',
    'marketId',
    'nameKo',
    'title',
    'lastPrice',
    'volumeCoin',
    'tradeCount',
    'traderCount',
    'participantCount',
    'fills',
    'recentFills',
    'fillCount',
    'lastFill',
    'lastFillAt',
    'lastPrice24hAgo',
    'priceCoin',
    'yesPriceCoin',
    'marketFills',
    'trades',
    'outcome',
    'side',
    'qty',
    'priceAvgBp',
    'amountCoin',
    'orderBook',
    'statusEventId',
    'resolvedResult',
    'resolution',
    'uptimeSeconds',
    'latencyMs',
    // A public market's first fill and a settlement's own words are not the observation metrics
    // (#96): only their admin answer's runs are private.
    'firstFillAt',
    'settledAt',
    'pending',
    'medianPriceCoin',
    'sortOrder',
    'parentId',
    'nextCursor',
    'myriad',
    'bottom',
    'robot',
    'limit',
    'liquid',
    // A market's judgement time zone (#22): a zone with no whose-word is public, and so are the
    // market's times, the gap its lead close is checked against and its '판정 지연' display.
    'judgementTimeZone',
    'scheduledOpenAt',
    'scheduledAnnouncementAt',
    'scheduledJudgementAt',
    'leadCloseGapMinutes',
    'judgementDelayed',
    'timeZone',
    'time_zone',
    'timezone',
    'tz',
    'zone',
    'judgingTimeZone',
    'resolutionTimeZone',
    'judging_zone',
    'marketTimeZone',
    'closeAtTz',
    // A market's open interest is a trading figure, not a watch (ADR-0064), in the plural too;
    // a stopwatch is one word; the realtime room message is a subscription, not a watch.
    'openInterest',
    'openInterests',
    'stopwatch',
    'subscribe',
    // A search's own words with nobody's beside them (ADR-0066): the request's `q` is the caller's,
    // and a word that only starts like one is another word.
    'q',
    'query',
    'search',
    'searchable',
    'keyword',
    'research',
    // A nickname on its own is public (an author's, #37-5's profile); only a former one is not.
    'nickname',
    'authorNickname',
    // A like's count is public beside a post and a comment (#49); only who liked is not.
    'likeCount',
    'like_count',
    'likes',
    // A post's state says a placeholder is one (#45-5), and a reason on its own is a refusal's
    // (`details.reason`): only a hiding's mark and reason are the author's (ADR-0080).
    'state',
    'reason',
    'commentCount',
    'excerpt',
    // The form's words are a market's too (#77): a YES condition, sources, a background, a date.
    'yesCondition',
    'expectedSources',
    'background',
    'deadline',
    // A market's rule items are public (#23, N02 §2): a deadline, a source's name and address and
    // a delay are the market's, with no whose-word.
    'description',
    'noCondition',
    'eventDeadline',
    'primarySource',
    'fallbackSources',
    'fallbackCondition',
    'longDelayDays',
    'delayHandling',
    'name',
    'url',
    // A market's own dispute fields are public (#175, #173 items 6·12·13): the version a dispute
    // names, its deadline, whether disputes are taken and whether one is under review; so are a
    // decision's reason (#24) and a judgement's evidence links, with no dispute word beside them.
    'judgementVersion',
    'disputeDeadline',
    'disputeOpen',
    'disputeUnderReview',
    'disputeWindowMinutes',
    'decisionReason',
    'links',
    // A market's 판정 지연 기록 is public as its reason and next review time (#142, decision 3
    // '#142 지연 사유'), with no whose-word beside them (#173 item 13).
    'judgementDelay',
    'nextReviewAt',
    'nextReviewPassed',
    // An author's `kind` (member or closed, ADR-0069 decision 5) is a profile's state, and a bare
    // `type` or `kind` is an item's: only an account's type is the account's (#115, ADR-0108).
    'kind',
    'authorKind',
    'type',
    'targetType',
    // A review, a preview and an overview are their own words, and a view with nobody's beside it
    // is a screen's, not a visit (#151, ADR-0170).
    'review',
    'reviewedAt',
    'reviewNote',
    'preview',
    'previewUrl',
    'overview',
    'view',
    'viewCount',
  ])('lets %s through', (name) => {
    expect(findPrivateField(name)).toEqual([]);
  });

  // Each run of the market-maker item, by a name only that run catches (ADR-0058 결정 1의 20).
  it.each<[string, string]>([
    ['botStatus', 'bot'],
    ['bots', 'bots'],
    ['isMarketMaker', 'market maker'],
    ['market_makers', 'market makers'],
    ['liquidity', 'liquidity'],
    ['currentLiquidityVersion', 'current liquidity version'],
    ['openedLiquidityVersion', 'opened liquidity version'],
    ['budgetCoin', 'budget coin'],
    ['liquidityB', 'liquidity b'],
    ['liquiditySetting', 'liquidity setting'],
    ['liquiditySettings', 'liquidity settings'],
    ['liquidityConfig', 'liquidity config'],
    ['maxLossCoin', 'max loss'],
    ['reservedWorstLossCoin', 'worst loss'],
    ['capital', 'capital'],
    ['investedCoin', 'invested coin'],
    ['recoveredCoin', 'recovered coin'],
    ['fundsCoin', 'funds coin'],
    ['safetyTicks', 'safety ticks'],
    ['safetySpreadCoin', 'safety spread'],
    ['inventoryQty', 'inventory'],
    ['utilizationBp', 'utilization'],
    ['allocatedCoin', 'allocated'],
    ['allocation', 'allocation'],
    ['recall', 'recall'],
    ['recallAttempt', 'recall'],
    ['vaultBalance', 'vault'],
    ['treasuryCoin', 'treasury'],
    ['holderConcentration', 'concentration'],
    ['postedQty', 'posted qty'],
    ['fillBp', 'fill bp'],
    ['combinedGapMs', 'combined gap'],
    ['openMs', 'open ms'],

    ['controlGeneration', 'control generation'],
    ['demandSnapshot', 'demand snapshot'],
    ['beforeDesiredEnabled', 'before desired enabled'],
  ])('keeps %s private as a market-maker field (%s)', (name, words) => {
    expect(
      findPrivateField(name)
        .filter((hit) => hit.item === 'market-maker')
        .map((hit) => hit.words),
    ).toEqual(name !== 'liquidity' && /liquidity/i.test(name) ? ['liquidity', words] : [words]);
  });

  // The watchlist item, by a name only that run catches (#37 for #89, ADR-0061 decision 3,
  // ADR-0064). A run of the item without an example here fails the test below.
  const WATCHLIST_RUNS: readonly [string, string][] = [
    ['watchCount', 'watch'],
    ['market_watches', 'watches'],
    ['isWatched', 'watched'],
    ['watchingSince', 'watching'],
    ['topWatcher', 'watcher'],
    ['watchersCount', 'watchers'],
    ['userWatchlist', 'watchlist'],
    ['watchlists', 'watchlists'],
    ['interestedCount', 'interested'],
    ['favoriteCount', 'favorite'],
    ['favorites', 'favorites'],
    ['favouriteCount', 'favourite'],
    ['favourites', 'favourites'],
    ['bookmarkCount', 'bookmark'],
    ['bookmarks', 'bookmarks'],
    ['isBookmarked', 'bookmarked'],
    // #146 (ADR-0183): a watch's 가격 변동 알림 switch.
    ['priceAlert', 'price alert'],
    ['priceAlerts', 'price alerts'],
  ];

  it.each(WATCHLIST_RUNS)('keeps %s private as a watchlist field (%s)', (name, words) => {
    expect(
      findPrivateField(name)
        .filter((hit) => hit.item === 'watchlist')
        .map((hit) => hit.words),
    ).toEqual([words]);
  });

  it('has an example above for every run of the watchlist item', () => {
    const watchlist = PRIVATE_DATA.find((item) => item.id === 'watchlist')!;
    expect(watchlist.fields.map((run) => run.join(' ')).sort()).toEqual(
      WATCHLIST_RUNS.map(([, words]) => words).sort(),
    );
  });

  // The dispute item, by a name only that run catches (#175, ADR-0093 decision 1 #173 item 13), and
  // each word it takes beside a whose-word. A run or a word without an example here fails the test
  // below.
  const DISPUTE_RUNS: readonly [string, string][] = [
    ['submitter', 'submitter'],
    ['submitters', 'submitters'],
    ['submittedBy', 'submitted by'],
    ['disputerNickname', 'disputer'],
    ['disputers', 'disputers'],
    ['disputantId', 'disputant'],
    ['disputants', 'disputants'],
    ['disputed_by', 'disputed by'],
    ['disputeReason', 'dispute reason'],
    ['disputeReasons', 'dispute reasons'],
    ['disputeLink', 'dispute link'],
    ['disputeLinks', 'dispute links'],
    ['disputeBody', 'dispute body'],
    ['disputeText', 'dispute text'],
    ['disputeContent', 'dispute content'],
    ['viewerDispute', 'viewer dispute'],
    ['accountDisputes', 'account disputes'],
  ];
  const disputeHits = (name: string) =>
    findPrivateField(name)
      .filter((hit) => hit.item === 'dispute')
      .map((hit) => hit.words);

  it.each(DISPUTE_RUNS)('keeps %s private as a dispute field (%s)', (name, words) => {
    expect(disputeHits(name)).toEqual([words]);
  });

  it('has an example above for every run and every word of the dispute item', () => {
    const dispute = PRIVATE_DATA.find((item) => item.id === 'dispute')!;
    const examples = DISPUTE_RUNS.map(([, words]) => words);
    for (const run of dispute.fields) expect(examples, run.join(' ')).toContain(run.join(' '));
    for (const word of dispute.owned!.words) {
      expect(
        examples.some((words) => words.split(' ').includes(word)),
        word,
      ).toBe(true);
    }
  });

  // The market-visits item (#151, ADR-0170; ADR-0167 결정 6, 95-10): that an account visited or
  // revisited a market, its visitors, and views said to be somebody's. A run or a word without an
  // example here fails the test below.
  const MARKET_VISIT_RUNS: readonly [string, string][] = [
    ['visit', 'visit'],
    ['lastVisit', 'visit'],
    ['visits', 'visits'],
    ['marketVisits', 'visits'],
    ['visited', 'visited'],
    ['visitedAt', 'visited'],
    ['visitor', 'visitor'],
    ['visitorCount', 'visitor'],
    ['visitors', 'visitors'],
    ['revisit', 'revisit'],
    ['revisitCount', 'revisit'],
    ['revisited', 'revisited'],
    ['userViews', 'user views'],
    ['myView', 'my view'],
    ['viewerViews', 'viewer views'],
    ['accountView', 'account view'],
  ];
  const marketVisitHits = (name: string) =>
    findPrivateField(name)
      .filter((hit) => hit.item === 'market-visits')
      .map((hit) => hit.words);

  it.each(MARKET_VISIT_RUNS)('keeps %s private as a market-visits field (%s)', (name, words) => {
    expect(marketVisitHits(name)).toContain(words);
  });

  it('has an example above for every run and every word of the market-visits item', () => {
    const visits = PRIVATE_DATA.find((item) => item.id === 'market-visits')!;
    const examples = MARKET_VISIT_RUNS.map(([, words]) => words);
    for (const run of visits.fields) expect(examples, run.join(' ')).toContain(run.join(' '));
    for (const word of visits.owned!.words) {
      expect(
        examples.some((words) => words.split(' ').includes(word)),
        word,
      ).toBe(true);
    }
  });

  // The search-history item, by a name only that run catches (#15, ADR-0061 decision 3,
  // ADR-0066), and each word it takes beside a whose-word. A run or a word without an example
  // here fails the test below.
  const SEARCH_HISTORY_RUNS: readonly [string, string][] = [
    ['popularSearches', 'searches'],
    ['searchedAt', 'searched'],
    ['recentSearch', 'recent search'],
    ['searchHistory', 'search history'],
    ['searchHistories', 'search histories'],
    ['searchLog', 'search log'],
    ['search_logs', 'search logs'],
    ['searchQuery', 'search query'],
    ['searchQueries', 'search queries'],
    ['searchTerm', 'search term'],
    ['searchTerms', 'search terms'],
    ['viewerSearch', 'viewer search'],
    ['userQuery', 'user query'],
    ['accountQueries', 'account queries'],
    ['memberKeyword', 'member keyword'],
    ['myKeywords', 'my keywords'],
  ];
  const searchHistoryHits = (name: string) =>
    findPrivateField(name)
      .filter((hit) => hit.item === 'search-history')
      .map((hit) => hit.words);

  it.each(SEARCH_HISTORY_RUNS)('keeps %s private as a search-history field (%s)', (name, words) => {
    expect(searchHistoryHits(name)).toEqual([words]);
  });

  it('has an example above for every run and every word of the search-history item', () => {
    const searchHistory = PRIVATE_DATA.find((item) => item.id === 'search-history')!;
    const examples = SEARCH_HISTORY_RUNS.map(([, words]) => words);
    for (const run of searchHistory.fields)
      expect(examples, run.join(' ')).toContain(run.join(' '));
    for (const word of searchHistory.owned!.words) {
      expect(
        examples.some((words) => words.split(' ').includes(word)),
        word,
      ).toBe(true);
    }
  });

  // The notifications item (#53, ADR-0157): a notification, an unread count, and an inbox or
  // alerts said to be somebody's. A run or a word without an example here fails the test below.
  const NOTIFICATION_RUNS: readonly [string, string][] = [
    ['notification', 'notification'],
    ['lastNotification', 'notification'],
    ['notifications', 'notifications'],
    ['notification_count', 'notification'],
    ['unread', 'unread'],
    ['hasUnread', 'unread'],
    ['unreadCount', 'unread count'],
    ['unread_count', 'unread count'],
    ['userInbox', 'user inbox'],
    ['memberInboxes', 'member inboxes'],
    ['myAlerts', 'my alerts'],
    ['viewerAlert', 'viewer alert'],
  ];
  const notificationHits = (name: string) =>
    findPrivateField(name)
      .filter((hit) => hit.item === 'notifications')
      .map((hit) => hit.words);

  it.each(NOTIFICATION_RUNS)('keeps %s private as a notifications field (%s)', (name, words) => {
    expect(notificationHits(name)).toContain(words);
  });

  it('has an example above for every run and every word of the notifications item', () => {
    const notifications = PRIVATE_DATA.find((item) => item.id === 'notifications')!;
    const examples = NOTIFICATION_RUNS.map(([, words]) => words);
    for (const run of notifications.fields) {
      expect(examples, run.join(' ')).toContain(run.join(' '));
    }
    for (const word of notifications.owned!.words) {
      expect(
        examples.some((words) => words.split(' ').includes(word)),
        word,
      ).toBe(true);
    }
  });

  it('leaves a read time, an alert and an inbox with nobody beside them alone (#53)', () => {
    // Words the owner-only answer shares with public ones: a time a thing was read, a market's own
    // notice; only a whose-word makes an inbox or alerts a person's.
    for (const name of ['readAt', 'read', 'alert', 'alerts', 'inbox', 'occurredAt', 'eventCount']) {
      expect(notificationHits(name), name).toEqual([]);
    }
  });

  // The time-zone item, by a name only that word catches (owner decision 2026-10-16, ADR-0063):
  // each zone word beside one whose-word, and each whose-word it adds to WHOSE.
  const timeZone = PRIVATE_DATA.find((item) => item.id === 'time-zone')!;
  const timeZoneHits = (name: string) =>
    findPrivateField(name)
      .filter((hit) => hit.item === 'time-zone')
      .map((hit) => hit.words);
  const TIME_ZONE_WORDS: readonly [string, string][] = [
    ['userTimeZone', 'user zone'],
    ['member_zones', 'member zones'],
    ['accountTimezone', 'account timezone'],
    ['profileTimezones', 'profile timezones'],
    ['ownerTz', 'owner tz'],
    ['myZone', 'my zone'],
    ['mineTz', 'mine tz'],
    ['viewerTimeZone', 'viewer zone'],
    ['viewersZones', 'viewers zones'],
  ];

  it.each(TIME_ZONE_WORDS)('keeps %s private as a time-zone field (%s)', (name, words) => {
    expect(timeZoneHits(name)).toEqual([words]);
  });

  const fillsWhose = PRIVATE_DATA.find((item) => item.id === 'fills')!.owned!.whose;

  it('has an example above for every zone word and every whose-word it adds', () => {
    const example = (word: string) =>
      TIME_ZONE_WORDS.some(([, words]) => words.split(' ').includes(word));
    expect(timeZone.owned!.words.filter((word) => !example(word))).toEqual([]);
    expect(
      timeZone.owned!.whose.filter((word) => !fillsWhose.includes(word) && !example(word)),
    ).toEqual([]);
  });

  it('takes every whose-word of the fills item as whose a time zone is', () => {
    for (const word of fillsWhose) {
      expect(timeZoneHits(`${word}TimeZone`), word).toEqual([`${word} zone`]);
    }
  });

  it('reports the item and the words that matched', () => {
    expect(findPrivateField('userRealName')).toEqual([{ item: 'real-name', words: 'real name' }]);
    expect(findPrivateField('fillsByUser')).toEqual([{ item: 'fills', words: 'user fills' }]);
    expect(findPrivateField('myBalance')).toEqual([
      { item: 'balance', words: 'balance' },
      { item: 'fills', words: 'my' },
    ]);
  });
});
