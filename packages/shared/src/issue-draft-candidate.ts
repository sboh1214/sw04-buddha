import * as z from 'zod';
import { isFeedCredentialParam } from './allowed-sources.js';
import { INT4_MAX, MARKET_TEXT_MAX, MARKET_TITLE_MAX } from './constants.js';
import { marketLongDelayDaysSchema, storableInstantSchema } from './market-rules.js';
import { timeRuleViolations } from './market-times.js';
import { MARKET_TAGS_MIN, marketTagsSchema } from './tags.js';

// M15-D1. Check category aliases and the generated content even when the
// selected category is allowed. Keep Latin abbreviations out of longer words.
const sportsTerms =
  /(?:^|[^a-z])(?:(?:e-?)?sports?|athletics|football|soccer|baseball|basketball|volleyball|tennis|golf|hockey|badminton|cricket|rugby|boxing|olympics?|paralympics?)(?![a-z])/iu;
const sportsCodes =
  /(?:^|[^a-z])(?:mma|ufc|fifa|uefa|kbo|kbl|wkbl|kovo|epl|ucl|nba|wnba|mlb|nfl|nhl|mls|wbc|lck|lpga|pga|f1|psg)(?![a-z])/iu;
const sportsSubjects = [
  /스포츠|생활체육|체육대회|전국체전|야구|축구|농구|배구|배드민턴|테니스|탁구|골프|아이스하키|핸드볼|럭비|풋살/u,
  /태권도|복싱|격투기|피겨스케이팅|쇼트트랙|스피드스케이팅|스노보드|양궁|도핑검사|역도선수/u,
  /올림픽(?!대로|공원|홀)|패럴림픽|월드컵(?!공원|대교|경기장)|아시안게임|아시안컵|슈퍼볼|포뮬러원/u,
  /[kvw]리그|프로리그|정규리그|프리미어리그|메이저리그|챔피언스리그|분데스리가|라리가|세리에a/u,
  /한국시리즈|월드시리즈|플레이오프|포스트시즌|worldcup|superbowl|kleague|premierleague|championsleague|bundesliga|laliga|worldseries/u,
  // Club names include sponsors. Sponsors alone are common economic subjects.
  /한화이글스|(?:기아|kia)타이거즈|lg트윈스|삼성라이온즈|롯데자이언츠|두산베어스|ssg랜더스|nc다이노스|kt위즈|키움히어로즈/u,
  /fc서울|전북현대모터스|울산hd|포항스틸러스|수원삼성블루윙즈|토트넘|손흥민|오타니쇼헤이|맨유|맨시티|맨체스터(?:시티|유나이티드)/u,
  /아스날|아스널|레알마드리드|바이에른뮌헨|파리생제르맹|la다저스|뉴욕양키스|리버풀fc|fc바르셀로나/u,
  /tottenham|manchester(?:city|united)|realmadrid|parissaintgermain|liverpoolfc|fcbarcelona|dodgers|yankees|hanwhaeagles|kiatigers/u,
  // 경기 can mean economic activity. 선수 and 시즌 can occur in finance or entertainment.
  /^(?:체육|육상|수영|유도|스키|레슬링|선수|국가대표|리그|마라톤|olympicgames)$/u,
  /국가대표팀|선수권|결승전|(?:32|16|8|4)강(?:진출|전)|득점왕|해트트릭|홈런|골키퍼|선발투수|골든글러브/u,
  /(?:대표팀|선수|구단|리그|시즌|경기|수영|육상|스키|유도|레슬링).{0,20}(?:우승|결승|출전|승점|승리|득점|승패|메달|진출|이적)/u,
];

/** Use separately on each slug/name, including the parent, and on each output field. */
export function isSportsText(text: string): boolean {
  const normalized = text.normalize('NFKC').replaceAll(/\p{Cf}/gu, '');
  const words = normalized.replace(/([a-z])([A-Z])/g, '$1 $2');
  if (sportsTerms.test(words) || sportsCodes.test(words)) return true;
  const compact = normalized.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, '');
  return sportsSubjects.some((pattern) => pattern.test(compact));
}

// URLs and sources come only from the server's observed evidence. Reject
// pasted addresses and secrets instead of rewriting any part of the question.
const link =
  /(?:https?|ftp|javascript|mailto|tel|data)\s*:|\/\/|www[.。]|@|[\p{L}\d-]\.(?:[a-z]{2,63}|한국)(?![a-z\d-])|(?:\d{1,3}\.){3}\d{1,3}|\[[a-f\d:]*::[a-f\d:]*\]|(?:href|src)\s*=|\]\s*\(/iu;
const credential = /(?:pwd|authorization|비밀번호|인증키)\s*[:=]|bearer\s+\S|sk-(?:ant|proj)-/iu;
function hasCredential(text: string): boolean {
  if (credential.test(text)) return true;
  // Pasted query and JSON fragments use the same keys as feed URLs.
  for (const [, name] of text.matchAll(/(?<![a-z\d_-])([a-z\d_-]+)\s*[:=]/giu)) {
    if (name && isFeedCredentialParam(name)) return true;
  }
  return false;
}

const phone = /(?:^|\D)(?:0|\+82 ?(?:0 ?)?)(?:1[016789]|2|[3-6]\d|70) ?\d{3,4} ?\d{4}(?!\d)/u;
const addressNumber =
  /(?:[가-힣]{1,15}(?:구|군|시)\s+[가-힣\d]{1,15}(?:동|리)|[가-힣\d]{1,30}(?:로|길))\s+\d{1,5}(?:-\d+)?(?!\d)/gu;
// Korean particles, building details and punctuation can touch the number.
const addressEnd =
  /^(?:$|[\s\p{P}]|[은는이가을를의와과에도로]|으로|부터|까지|번지|번길|동|호|층|앞|근처|부근|일대|건물|빌딩|입니다)/u;

// Both 종가 기준으로 and 공시 기준금리 can look like address prefixes.
// Check the context after the number in both cases. Keep comma-separated
// building and apartment numbers (테헤란로 123,101호) protected.
function hasAddress(text: string): boolean {
  for (const match of text.matchAll(addressNumber)) {
    const tail = text.slice(match.index + match[0].length);
    if (!addressEnd.test(tail) || /^\.\d/u.test(tail)) continue;
    if (/^(?:,\d{3})+(?!\d|\s*(?:동|층|호|번지))/u.test(tail)) continue;
    if (
      /^\s*(?:이상|이하|초과|미만|%|(?:을|를)\s*(?:넘|초과|돌파|밑돌|웃돌|하회|상회)|(?:원|달러|엔|유로|위안|점|명|건|개|배|포인트)(?=\s|$))/u.test(
        tail,
      )
    )
      continue;
    return true;
  }
  return false;
}

/** Inspection copy for the field checks and the worker's article-copy check. */
export function normalizeIssueDraftText(value: string): string | null {
  if (!value.isWellFormed()) return null;
  let text = value;
  for (let depth = 0; ; depth++) {
    if (text.includes('\0')) return null;
    text = text
      .normalize('NFKC')
      // U+FEFF is both a format character and JS whitespace. Never let
      // decoding turn an invisible separator inside a credential into a space.
      .replaceAll(/\p{Cf}/gu, '')
      .replaceAll(/\s+/gu, ' ')
      .replaceAll(/[\p{Cc}\p{Quotation_Mark}\\]/gu, '');
    if (!/%[\da-f]{2}/iu.test(text)) return text;
    if (depth === 3) return null;
    try {
      text = text.replaceAll(/(?:%[\da-f]{2})+/giu, (s) => decodeURIComponent(s));
    } catch {
      return null;
    }
  }
}

function suitable(value: string) {
  if (/\p{Cf}/u.test(value)) return false;
  const text = normalizeIssueDraftText(value);
  return (
    text !== null &&
    !link.test(text) &&
    !hasCredential(text) &&
    !hasAddress(text) &&
    !phone.test(text.replaceAll(/[()]/gu, '').replaceAll(/[.\s\p{Pd}−]+/gu, ' ')) &&
    !isSportsText(text)
  );
}

const field = (limit: number) =>
  z.string().trim().min(1).max(limit).refine(suitable, 'unsupported draft text');
const rule = field(MARKET_TEXT_MAX);
const oneLine = (limit: number) => field(limit).refine((text) => !/[\r\n\u2028\u2029]/u.test(text));
const instant = storableInstantSchema.max(30);
const sourceId = z.int().positive().max(INT4_MAX);

/** The most fallback sources a generated question names. */
export const DRAFT_FALLBACK_SOURCES_MAX = 2;

// Keep the suggestion a single name, within THEME_NAME_MAX. Importing the
// theme DTOs here would also load the market DTOs that render suggestions.
const fields = z.strictObject({
  title: oneLine(MARKET_TITLE_MAX),
  description: rule,
  yesExplanation: rule,
  noExplanation: rule,
  yesCondition: rule,
  noCondition: rule,
  judgementAsOf: rule,
  delayHandling: rule,
  // The judgement sources by their id in the list the request offered. Never the article itself:
  // null when no offered body publishes the result, and an admin names the source.
  primarySourceId: sourceId.nullable(),
  fallbackSourceIds: z.array(sourceId).max(DRAFT_FALLBACK_SOURCES_MAX),
  fallbackCondition: rule.nullable(),
  themeSuggestion: oneLine(100).nullable(),
  tags: marketTagsSchema.min(MARKET_TAGS_MIN).refine((tags) => tags.every(suitable)),
  categoryId: z.int().positive().max(INT4_MAX),
  closeAt: instant,
  eventDeadline: instant,
  scheduledAnnouncementAt: instant.nullable(),
  scheduledJudgementAt: instant,
  longDelayDays: marketLongDelayDaysSchema,
});

export const issueDraftCandidateSchema = fields.superRefine((draft, ctx) => {
  // Zero is the minimum legal lead close. The writer rechecks the actual
  // setting, current clock and permitted category IDs inside its transaction.
  const times = { ...draft, scheduledOpenAt: null, judgementTimeZone: 'Asia/Seoul' };
  for (const violation of timeRuleViolations(times, 0)) {
    ctx.addIssue({ code: 'custom', path: [violation.fields[0]], message: violation.rule });
  }
});
export type IssueDraftCandidate = z.infer<typeof issueDraftCandidateSchema>;

// The provider accepts only the structural subset. All bounds, normalization
// and policy checks above are applied locally, even for a fake response.
const string = { type: 'string' } as const;
const nullable = { anyOf: [string, { type: 'null' }] } as const;
const properties = {
  title: string,
  description: string,
  yesExplanation: string,
  noExplanation: string,
  yesCondition: string,
  noCondition: string,
  judgementAsOf: string,
  delayHandling: string,
  primarySourceId: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
  fallbackSourceIds: { type: 'array', items: { type: 'integer' } },
  fallbackCondition: nullable,
  themeSuggestion: nullable,
  tags: { type: 'array', items: string },
  categoryId: { type: 'integer' },
  closeAt: string,
  eventDeadline: string,
  scheduledAnnouncementAt: nullable,
  scheduledJudgementAt: string,
  longDelayDays: { type: 'integer' },
} as const satisfies Record<keyof IssueDraftCandidate, unknown>;

export const issueDraftOutputSchema = {
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
} as const;
