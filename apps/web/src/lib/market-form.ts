import {
  CONTENT_VERSION_ITEMS,
  DEFAULT_JUDGEMENT_TIME_ZONE,
  MARKET_BACKGROUND_LINKS_MAX,
  MARKET_FALLBACK_SOURCES_MAX,
  MARKET_IMAGE_URL_MAX,
  MARKET_LONG_DELAY_DAYS_MAX,
  MARKET_LONG_DELAY_DAYS_MIN,
  MARKET_SOURCE_MAX,
  MARKET_SOURCE_URL_MAX,
  MARKET_TAGS_MAX,
  MARKET_TEXT_MAX,
  MARKET_TITLE_MAX,
  type MarketRuleItems,
  type MarketSource,
  type MarketStatus,
  PAUSED_SUPPLEMENT_ITEMS,
  type RuleItem,
  TAG_NAME_MAX,
  TAG_NAME_PATTERN,
  TIME_ORDER_RULES,
  TIME_RULE_FIELDS,
  type TimeOrderRule,
  type TimeRuleField,
  type TimeRuleInput,
  changedRuleItems,
  isBackgroundLink,
  isKnownTimeZone,
  marketSlugSchema,
  missingRuleItems,
  normalizeTagName,
  storableInstantSchema,
  supplementChanges,
  tagKey,
  timeRuleViolations,
} from '@buddha/shared';
import type { KeepStateOptions, UseFormReturn } from 'react-hook-form';
import * as z from 'zod';
import { copy } from '@/copy';
import {
  type AdminMarket,
  type Category,
  type CreateMarketFields,
  type MarketRuleContent,
  type MarketSupplementChanges,
  type UpdateMarketFields,
} from './api';
import { isoToKstLocal, kstLocalToIso } from './datetime';
import { leadCloseMessage } from './market-admin';

/**
 * The admin market form (PLAN 12, design §4), shared by create and edit. Field values are the
 * strings the inputs hold. Conversion to the API body happens once, in `toCreateMarketBody` /
 * `toUpdateMarketBody`, so the two screens cannot disagree about it. There is no initial
 * probability or liquidity: the direct AMM those set up is gone (#125), and a market is made
 * without either.
 */
export interface MarketFormValues {
  title: string;
  /**
   * The rule items (#23, ADR-0097), in the form's order, which is OPEN_ITEMS': 배경 (the market's
   * `description`) and its 근거 링크 (#401), the YES and NO 쉬운 설명 (#400), the YES and NO
   * conditions, the event deadline,
   * the primary source as its two inputs, the fallbacks, the switch condition, 판정 기준 시점
   * (#400), the long-delay deadline and 취소·연기·자료 미발표 처리. A draft may be saved with any of
   * them blank; the open-items check names what is.
   */
  description: string;
  /**
   * 배경 근거 링크 (#401, ADR-0222): the textarea's text, one address per line, in order
   * (`backgroundLinksOf`); blank lines are no link.
   */
  backgroundLinks: string;
  yesExplanation: string;
  noExplanation: string;
  yesCondition: string;
  noCondition: string;
  /** 사건 기한, `datetime-local` in KST (lib/datetime); '' for none. */
  eventDeadline: string;
  /** 1차 출처: both blank is no source (`primarySource: null`). */
  primarySourceName: string;
  primarySourceUrl: string;
  /** 대체 출처 in priority order, at most MARKET_FALLBACK_SOURCES_MAX; [] is '없음'. */
  fallbackSources: MarketSource[];
  /** 대체 출처로 넘어가는 조건: blank, and cleared, while there is no fallback. */
  fallbackCondition: string;
  judgementAsOf: string;
  /** 장기 지연 기한 in whole days as the number input holds them; '' for none. */
  longDelayDays: string;
  delayHandling: string;
  /** The category's id as the `<select>` holds it; '' until one is chosen. */
  categoryId: string;
  /**
   * The tags in entry order (#17, ADR-0093 decision 2 #172 item 2), each as `normalizeTagName` left
   * it when it went in (`addTags`); [] until one is added, and a draft may be saved so. A name some
   * tag already has in another case is linked to that tag's first spelling by the API, which the
   * form shows once the answer comes back.
   */
  tags: string[];
  /**
   * What the tag box holds and has not added: never sent. The box adds on Enter and 넣기 only,
   * and a save with a name still in it is refused (`errMarketTagPending`) rather than dropping
   * the name.
   */
  tagInput: string;
  imageUrl: string;
  /**
   * The times (#22, ADR-0098; ADR-0093 decision 2 #172 items 11–14), in the form's order after the
   * rule items, which is OPEN_ITEMS': 예정 개장, 거래 마감, 발표 예정 and 예정 판정 시각, each a
   * `datetime-local` in KST (lib/datetime) — '' for none, and for the announcement '' is '없음' — and
   * 판정 기준 시간대, an IANA name. A draft may be saved with any of them blank but the close; the
   * open-items check names what is.
   */
  scheduledOpenAt: string;
  closeAt: string;
  scheduledAnnouncementAt: string;
  scheduledJudgementAt: string;
  /**
   * The zone's select. A new market starts with DEFAULT_JUDGEMENT_TIME_ZONE for the operator to
   * confirm (#172 item 11); '' is a stored market's zone not filled in (`marketToFormValues`),
   * which the edit form's input shows pre-filled the same way (`withJudgementTimeZonePrefilled`).
   */
  judgementTimeZone: string;
  /** Blank asks the server to derive one from the title (create only). */
  slug: string;
  /**
   * 담당 관리자 (#401, ADR-0222; M15-D14): the admin account's id as the select holds it; '' for
   * none. A draft's input: past the draft it changes with a reason, on the detail.
   */
  assignedAdminId: string;
}

/**
 * The form's inputs of the version items (#80, ADR-0101; ADR-0093 decision 2 #172 item 7: the
 * title, the rule items and the times) — every input but the category, the tags, the image and
 * the slug. What the 규칙 보충 form (`supplementFormSchema`) checks and sends.
 */
export type VersionFormValues = Omit<
  MarketFormValues,
  'categoryId' | 'tags' | 'tagInput' | 'imageUrl' | 'slug' | 'assignedAdminId'
>;

export const EMPTY_MARKET_FORM: MarketFormValues = {
  title: '',
  description: '',
  backgroundLinks: '',
  yesExplanation: '',
  noExplanation: '',
  yesCondition: '',
  noCondition: '',
  eventDeadline: '',
  primarySourceName: '',
  primarySourceUrl: '',
  fallbackSources: [],
  fallbackCondition: '',
  judgementAsOf: '',
  longDelayDays: '',
  delayHandling: '',
  categoryId: '',
  tags: [],
  tagInput: '',
  imageUrl: '',
  scheduledOpenAt: '',
  closeAt: '',
  scheduledAnnouncementAt: '',
  scheduledJudgementAt: '',
  judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
  slug: '',
  assignedAdminId: '',
};

/**
 * The edit form's input values for a stored market (`marketToFormValues`): a zone not filled in —
 * a draft from before #22 or from an adopted proposal — shows DEFAULT_JUDGEMENT_TIME_ZONE, as a
 * new market's does, for the operator to confirm (#172 item 11). The diff is still taken against
 * the stored values, where the zone is '', so saving the form sends it: the save is the
 * confirmation (`judgementTimeZoneUnconfirmed` keeps the save enabled with nothing else touched).
 */
export function withJudgementTimeZonePrefilled(values: MarketFormValues): MarketFormValues {
  return values.judgementTimeZone === ''
    ? { ...values, judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE }
    : values;
}

/**
 * Whether the stored market `original` (`marketToFormValues`) has no judgement time zone, so its
 * form starts with one pre-filled that a save would send (`withJudgementTimeZonePrefilled`): the
 * edit form may be saved with nothing else changed.
 */
export function judgementTimeZoneUnconfirmed(original: MarketFormValues): boolean {
  return original.judgementTimeZone === '';
}

/** The API's `z.url({ protocol: /^https?$/ })`, restated only as far as the form needs it. */
export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

const CATEGORY_ID_PATTERN = /^\d+$/;

/**
 * Why `name` (normalised) cannot join `tags`, or `undefined` when it can: the shared rules of
 * `marketTagsSchema` — at most MARKET_TAGS_MAX, TAG_NAME_MAX characters (zod's count, UTF-16 units,
 * as the API's), TAG_NAME_PATTERN, and no second name of one tag (`tagKey`: case and spacing aside)
 * — in Korean, so the box says which rule it was.
 */
function tagRefusal(tags: readonly string[], name: string): string | undefined {
  if (tags.length >= MARKET_TAGS_MAX) return copy.errMarketTagsMax;
  if (name.length > TAG_NAME_MAX) return copy.errMarketTagLength;
  if (!TAG_NAME_PATTERN.test(name)) return copy.errMarketTagFormat;
  const key = tagKey(name);
  if (tags.some((tag) => tagKey(tag) === key)) return copy.errMarketTagDuplicate;
  return undefined;
}

/** What adding the tag box's text did (`addTags`). */
export interface TagAddition {
  /** The tags after it, in entry order: the names that went in are at the end. */
  tags: string[];
  /** What stays in the box: '' once everything went in, else the refused name and those after. */
  rest: string;
  /** Why the first name left in the box was refused; absent when nothing was. */
  error?: string;
}

/**
 * The tag box's text added to `tags` (#17, ADR-0093 decision 2 #172 item 2), on Enter or 넣기:
 * split on commas, so a pasted '서울, 기상청' is two names, each normalised (`normalizeTagName`) and
 * blanks skipped. The names go in in order until one is refused (`tagRefusal`); that one and the
 * text after it stay in the box as typed, with the reason, so nothing typed is lost and what goes
 * in is what the API would take. A comma is never part of a name (TAG_NAME_PATTERN).
 */
export function addTags(tags: readonly string[], input: string): TagAddition {
  const pieces = input.split(',');
  const next = [...tags];
  for (const [index, piece] of pieces.entries()) {
    const name = normalizeTagName(piece);
    if (name === '') continue;
    const error = tagRefusal(next, name);
    if (error !== undefined) {
      return { tags: next, rest: pieces.slice(index).join(',').trim(), error };
    }
    next.push(name);
  }
  return { tags: next, rest: '' };
}

/**
 * The catalogue keeps each tag's first spelling (#17). Even in a pending list, only
 * proposed names can still establish that spelling on approval (#441).
 */
export function sameTags(
  a: readonly string[],
  b: readonly string[],
  proposedTags: readonly string[] = [],
): boolean {
  if (a.length !== b.length) return false;
  const proposed = new Set(proposedTags.map(tagKey));
  return a.every((name, index) => {
    const key = proposed.has(tagKey(name)) ? normalizeTagName : tagKey;
    return key(name) === key(b[index] ?? '');
  });
}

/** A trimmed text, or null for a blank one. */
const orNull = (value: string): string | null => (value.trim() === '' ? null : value.trim());

/** 배경 근거 링크 from the textarea (#401): each line trimmed, in order, blank lines left out. */
export function backgroundLinksOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The textarea's text of stored links: one per line. */
export function backgroundLinksText(links: readonly string[] | undefined): string {
  return (links ?? []).join('\n');
}

/**
 * Why the 근거 링크 cannot be sent as typed, or undefined: the API's rules (`backgroundLinksSchema`)
 * in the form's words — each an absolute http(s) address with no credentials, at most
 * MARKET_BACKGROUND_LINKS_MAX, none twice.
 */
function backgroundLinksRefusal(text: string): string | undefined {
  const links = backgroundLinksOf(text);
  if (links.some((link) => !isBackgroundLink(link))) return copy.errMarketBackgroundLink;
  if (links.length > MARKET_BACKGROUND_LINKS_MAX) return copy.errMarketBackgroundLinksMax;
  if (new Set(links).size !== links.length) return copy.errMarketBackgroundLinkDuplicate;
  return undefined;
}

/** Whole days as the number input holds them: digits only (the API takes an integer). */
const DAYS_PATTERN = /^\d+$/;

/**
 * 장기 지연 기한 as the API takes it: null for a blank input, and for one that is no whole number
 * in MARKET_LONG_DELAY_DAYS_MIN..MAX — which `marketFormSchema` refuses before any body is sent,
 * so only the 미리보기 meets that null, and draws the item as not filled in.
 */
function longDelayDaysOf(input: string): number | null {
  const typed = input.trim();
  if (!DAYS_PATTERN.test(typed)) return null;
  const days = Number(typed);
  return days >= MARKET_LONG_DELAY_DAYS_MIN && days <= MARKET_LONG_DELAY_DAYS_MAX ? days : null;
}

const trimSource = (source: MarketSource): MarketSource => ({
  name: source.name.trim(),
  url: source.url.trim(),
});

/** 1차 출처 from its two inputs, trimmed; null when both are blank (no source to store). */
function primarySourceOf(values: VersionFormValues): MarketSource | null {
  const source = trimSource({ name: values.primarySourceName, url: values.primarySourceUrl });
  return source.name === '' && source.url === '' ? null : source;
}

/**
 * The rule items the form holds, as the API would store them (#23): texts trimmed, a blank 배경
 * null, the event deadline read as KST, the primary source null when both its inputs are blank,
 * the fallbacks trimmed in order. Total, so a half-typed form is safe to hand it: the supplement's
 * rule below compares two of these (#80), the bodies are made of one, and the 미리보기 draws one.
 */
export function formRuleItems(values: VersionFormValues): MarketRuleItems {
  return {
    description: orNull(values.description),
    backgroundLinks: backgroundLinksOf(values.backgroundLinks),
    yesExplanation: values.yesExplanation.trim(),
    noExplanation: values.noExplanation.trim(),
    yesCondition: values.yesCondition.trim(),
    noCondition: values.noCondition.trim(),
    eventDeadline: kstLocalToIso(values.eventDeadline),
    primarySource: primarySourceOf(values),
    fallbackSources: values.fallbackSources.map(trimSource),
    fallbackCondition: values.fallbackCondition.trim(),
    judgementAsOf: values.judgementAsOf.trim(),
    longDelayDays: longDelayDaysOf(values.longDelayDays),
    delayHandling: values.delayHandling.trim(),
  };
}

/**
 * The times the form holds, as the API would store them (#22): each instant read as KST, null for
 * a blank (or unparseable) input — '없음' for the announcement — and the zone null while blank;
 * with 사건 기한 (a rule item, #23), so the time rules (`timeRuleViolations`) can read them. Total,
 * like `formRuleItems`: the order mirror below, the bodies and the 미리보기 take a half-typed form.
 */
export function formTimes(values: VersionFormValues): TimeRuleInput {
  return {
    scheduledOpenAt: kstLocalToIso(values.scheduledOpenAt),
    closeAt: kstLocalToIso(values.closeAt),
    scheduledAnnouncementAt: kstLocalToIso(values.scheduledAnnouncementAt),
    scheduledJudgementAt: kstLocalToIso(values.scheduledJudgementAt),
    judgementTimeZone: orNull(values.judgementTimeZone),
    eventDeadline: kstLocalToIso(values.eventDeadline),
  };
}

/**
 * The inputs that share a time rule with `field` (#22, TIME_RULE_FIELDS), for react-hook-form's
 * `deps`: after a submit, a change to one end of a rule re-checks its other ends, so a rule mended
 * from one side does not leave its message under the other input until the next 저장.
 */
export function timeRuleDeps(field: TimeRuleField): TimeRuleField[] {
  const deps = new Set<TimeRuleField>();
  for (const ends of Object.values(TIME_RULE_FIELDS)) {
    if (!(ends as readonly TimeRuleField[]).includes(field)) continue;
    for (const end of ends) if (end !== field) deps.add(end);
  }
  return [...deps];
}

/** What each order rule says under both of its inputs (#172 item 12, owner answer A1). */
const TIME_ORDER_MESSAGE: { readonly [R in TimeOrderRule]: string } = {
  openBeforeClose: copy.errMarketTimeOpenBeforeClose,
  closeByJudgement: copy.errMarketTimeCloseByJudgement,
  deadlineByJudgement: copy.errMarketTimeDeadlineByJudgement,
};

/** Whether a `datetime-local` input holds an instant the API stores and reads back, or nothing. */
const storableOrBlank = (value: string) =>
  value === '' || storableInstantSchema.safeParse(kstLocalToIso(value)).success;

/**
 * Where on the form a rule item that counts as missing (`missingRuleItems`) is filled in, as zod
 * issue paths: the field of the same name, but for a source its blank input — the primary's name
 * or address, a listed fallback's name or address.
 */
function missingItemPaths(item: RuleItem, values: VersionFormValues): (string | number)[][] {
  const blank = (text: string) => text.trim() === '';
  switch (item) {
    case 'primarySource':
      return [
        ...(blank(values.primarySourceName) ? [['primarySourceName']] : []),
        ...(blank(values.primarySourceUrl) ? [['primarySourceUrl']] : []),
      ];
    case 'fallbackSources':
      return values.fallbackSources.flatMap((source, index) => [
        ...(blank(source.name) ? [['fallbackSources', index, 'name']] : []),
        ...(blank(source.url) ? [['fallbackSources', index, 'url']] : []),
      ]);
    default:
      return [[item]];
  }
}

/** A source's address: blank while not filled in, or http(s) within MARKET_SOURCE_URL_MAX. */
const sourceUrlField = z
  .string()
  .trim()
  .refine(
    (value) => value === '' || (value.length <= MARKET_SOURCE_URL_MAX && isHttpUrl(value)),
    copy.errMarketSourceUrl,
  );
const sourceNameField = z.string().trim().max(MARKET_SOURCE_MAX, copy.errMarketSourceName);

/**
 * `original` is the prefilled edit form: a close time the admin did not touch is exempt from
 * the "must be in the future" rule, so a draft whose close time has passed can still have its
 * title fixed (the PATCH body omits an unchanged `closeAt`, and the API checks only what is
 * sent). A category prefilled as '' — retired since the market was made — is exempt the same
 * way while it stays untouched: `toUpdateMarketBody` never sends the blank, and the API
 * accepts a PATCH without `categoryId`.
 *
 * The rule items (#23, ADR-0097) are each the API's entry rule (`marketSourceSchema`, the
 * 5,000-character texts, 1..365 days): a draft may hold any of them blank, a source with one of
 * its two inputs blank included, but not a fallback row with both blank (it says nothing; 빼기
 * removes it), more than MARKET_FALLBACK_SOURCES_MAX fallbacks, or a switch condition with no
 * fallback to switch to (the fallback field clears it as the last one goes).
 *
 * `openMarket` is the edit form of an open market — or a paused one since #114 (ADR-0102:
 * `editsAfterOpen`) — which since #80 (ADR-0101; ADR-0093 decision 2 #172 item 14) saves only the
 * category, the tags and the image — its version items change by a supplement alone
 * (`supplementFormSchema`), and their inputs are off. It mirrors the API's one
 * refusal left there: the tags may not be edited down to none (#17; the API names `tags`,
 * 'required while open'). Tags already missing in `original` block nothing: a market opened before
 * #17 has none, and its other fields must stay editable — the form sends no unchanged field, which
 * the API takes. The tags' own rules are the box's (`addTags`), checked again here as a backstop; a
 * name left in the box is refused (`tagInput`). `now` is injectable for tests.
 *
 * The times (#22, ADR-0098) are each blank or an instant the API stores (`storableInstantSchema`),
 * and the zone blank, the stored one, or an IANA name this browser knows (`isKnownTimeZone`, the
 * API's own check; the select offers only those). The order rules mirror the API's
 * (`timeRuleViolations`, whole minutes): scheduled open < close ≤ scheduled judgement and 사건 기한
 * ≤ scheduled judgement (#172 item 12, owner answer 2026-10-31 A1), each broken one said under
 * BOTH its inputs. The lead close (선행 마감) is never refused on a draft — the open-items check
 * names it (`leadClose`) — so the create form, which knows no gap, does not check it.
 */
export function marketFormSchema(
  options: {
    original?: MarketFormValues;
    now?: () => number;
    openMarket?: boolean;
  } = {},
) {
  return marketFormFields(options).superRefine((values, ctx) => {
    versionItemIssues(values, ctx);
  });
}

/**
 * The 규칙 보충 request form (#80, ADR-0101; ADR-0093 decision 2 #172 items 14·15, owner answer
 * 2026-10-31 A2): the version items of an OPEN or PAUSED market, prefilled from `original` (the
 * market as the form opened on it), each checked as `marketFormSchema` checks it and as the API
 * checks a supplement's changed items — the inputs it does not draw (the category, the tags, the
 * image, the slug) are not checked at all:
 * - every rule item `original` had filled in stays filled in (RULES_REQUIRED names each one a
 *   supplement would newly leave missing, `missingRuleItems`), said under the input that empties
 *   it; an item already missing in `original` blocks nothing;
 * - the close only moves later — an instant earlier than `original`'s is an early close, which is
 *   마감 — in the future, at or before the unchanged scheduled judgement (the order rule), and not
 *   at all while PAUSED (`paused`, `supplementCloseFixed`: SUPPLEMENT_CLOSE_FIXED_WHILE_PAUSED);
 * - the scheduled open and judgement are fixed (their inputs are locked, and a change is refused
 *   here too); the zone may not be cleared (RULES_REQUIRED);
 * - a change of the close or of the announcement of a market with an announcement has the lead
 *   close checked again with `leadCloseGapMinutes`, the gap the market is held to
 *   (`AdminMarket.leadCloseGapMinutes`) — or, while that is null (the release setting undecided),
 *   is refused as the API refuses it, in the form's words (it asks for the request again).
 * Each compares with `original`: an input left as it was is never sent (`toSupplementChanges`), so
 * never refused.
 */
export function supplementFormSchema(options: {
  original: MarketFormValues;
  paused: boolean;
  leadCloseGapMinutes: number | null;
  now?: () => number;
}) {
  const { original } = options;
  const missingBefore = missingRuleItems(formRuleItems(original));
  return marketFormFields({ original, now: options.now, versionItemsOnly: true }).superRefine(
    (values, ctx) => {
      versionItemIssues(values, ctx);
      for (const item of missingRuleItems(formRuleItems(values))) {
        if (missingBefore.includes(item)) continue;
        for (const path of missingItemPaths(item, values)) {
          ctx.addIssue({ code: 'custom', message: copy.errMarketRulesOpen, path });
        }
      }
      supplementTimeIssues(values, options, ctx);
    },
  );
}

/**
 * Whether a 규칙 보충 leaves the close as it is (#172 item 14): on a PAUSED market (`paused`), whose
 * supplement takes PAUSED_SUPPLEMENT_ITEMS alone and the close is not one — the API refuses it
 * (SUPPLEMENT_CLOSE_FIXED_WHILE_PAUSED). The request form locks the close's input then
 * (`MarketTimeFields`' `closeLocked`) and puts back the close it opened on (`restoreFixedClose`).
 */
export function supplementCloseFixed(paused: boolean): boolean {
  return paused && !PAUSED_SUPPLEMENT_ITEMS.includes('closeAt');
}

/**
 * The 규칙 보충 form once the close is fixed (`supplementCloseFixed`, the market is or becomes
 * PAUSED): a close edited before goes back to `original`'s — the close the form opened on — so
 * nothing is sent behind the locked input (`toSupplementChanges` finds no change there). Once the
 * form has been sent (`sent`) what the edited close was refused for is checked again, with every
 * time rule on the close (`timeRuleDeps`); before, nothing has been said under it.
 */
export function restoreFixedClose(
  form: Pick<UseFormReturn<MarketFormValues>, 'getValues' | 'setValue' | 'trigger'>,
  original: Pick<MarketFormValues, 'closeAt'>,
  sent: boolean,
): void {
  if (form.getValues('closeAt') === original.closeAt) return;
  form.setValue('closeAt', original.closeAt);
  if (sent) void form.trigger(['closeAt', ...timeRuleDeps('closeAt')]);
}

/**
 * The edit form of an approved 개장 예정 market (#404, M15-D10·D11), whose scheduled open moves by
 * the 검수 칸's 예정 개장 시각 변경 alone (`MarketTimeFields`' `openFixed`): a scheduled open edited
 * while the market was still in review goes back to `original`'s — the server's — so nothing is
 * sent behind the locked input (`toUpdateMarketBody` finds no change there, and the field is no
 * longer dirty, so a later refetch moves it). Once the form has been sent (`sent`) what it was
 * refused for is checked again, with the time rule on it (`timeRuleDeps`); before, it is cleared.
 */
export function restoreFixedOpen(
  form: Pick<UseFormReturn<MarketFormValues>, 'getValues' | 'setValue' | 'trigger' | 'clearErrors'>,
  original: Pick<MarketFormValues, 'scheduledOpenAt'>,
  sent: boolean,
): void {
  if (form.getValues('scheduledOpenAt') === original.scheduledOpenAt) return;
  form.setValue('scheduledOpenAt', original.scheduledOpenAt, { shouldDirty: true });
  if (sent) void form.trigger(['scheduledOpenAt', ...timeRuleDeps('scheduledOpenAt')]);
  else form.clearErrors('scheduledOpenAt');
}

/**
 * The edit form of a market past its draft (#404; ADR-0222 결정 2·6): the 담당 관리자 is drawn on a
 * draft alone (`showAssignedAdmin`) and changes after the submission by the 운영 설정's change with
 * a reason, so a pick made in the draft and left unsaved when it was submitted goes back to
 * `original`'s — the server's. Else the hidden input, kept by FOLLOW_SERVER_RESET, would go with
 * every save (`toUpdateMarketBody`) and be refused (ASSIGNED_ADMIN_CHANGE_WITH_REASON) under a
 * field no one sees. It is no longer dirty, so a later refetch moves it; its refusal goes too.
 */
export function restoreHiddenAssignee(
  form: Pick<UseFormReturn<MarketFormValues>, 'getValues' | 'setValue' | 'clearErrors'>,
  original: Pick<MarketFormValues, 'assignedAdminId'>,
): void {
  if (form.getValues('assignedAdminId') === original.assignedAdminId) return;
  form.setValue('assignedAdminId', original.assignedAdminId, { shouldDirty: true });
  form.clearErrors('assignedAdminId');
}

/**
 * The fields of the market form, each with its entry rule (`marketFormSchema`). `versionItemsOnly`
 * (the supplement's form, `supplementFormSchema`) checks the version items alone and takes the
 * category, the tags, the image and the slug as they are: it neither draws nor sends them.
 */
function marketFormFields(options: {
  original?: MarketFormValues;
  now?: () => number;
  openMarket?: boolean;
  versionItemsOnly?: boolean;
}) {
  const now = options.now ?? Date.now;
  const tags = z.array(z.string()).superRefine((names, ctx) => {
    const kept: string[] = [];
    for (const name of names) {
      const refusal = tagRefusal(kept, normalizeTagName(name));
      if (refusal !== undefined) {
        ctx.addIssue({ code: 'custom', message: refusal });
        return;
      }
      kept.push(name);
    }
    // Edited down to none: the original had tags (an edit form always passes `original`).
    if (options.openMarket && names.length === 0 && (options.original?.tags.length ?? 1) > 0) {
      ctx.addIssue({ code: 'custom', message: copy.errMarketTagsOpen });
    }
  });
  const text = z.string().trim().max(MARKET_TEXT_MAX, copy.errMarketText);
  const rest = options.versionItemsOnly
    ? {
        categoryId: z.string(),
        tags: z.array(z.string()),
        tagInput: z.string(),
        imageUrl: z.string(),
        slug: z.string(),
        assignedAdminId: z.string(),
      }
    : {
        assignedAdminId: z.string(),
        categoryId: z
          .string()
          .refine(
            (value) =>
              (options.original !== undefined &&
                value === '' &&
                options.original.categoryId === '') ||
              CATEGORY_ID_PATTERN.test(value),
            copy.errMarketCategory,
          ),
        tags,
        tagInput: z.string().refine((value) => value.trim() === '', copy.errMarketTagPending),
        imageUrl: z
          .string()
          .trim()
          .refine(
            (value) => value === '' || (value.length <= MARKET_IMAGE_URL_MAX && isHttpUrl(value)),
            copy.errMarketImageUrl,
          ),
        slug: z
          .string()
          .trim()
          .refine(
            (value) => value === '' || marketSlugSchema.safeParse(value).success,
            copy.errMarketSlug,
          ),
      };
  return z.object({
    title: z.string().trim().min(1, copy.errMarketTitle).max(MARKET_TITLE_MAX, copy.errMarketTitle),
    description: text,
    backgroundLinks: z.string().superRefine((value, ctx) => {
      const refusal = backgroundLinksRefusal(value);
      if (refusal !== undefined) ctx.addIssue({ code: 'custom', message: refusal });
    }),
    yesExplanation: text,
    noExplanation: text,
    yesCondition: text,
    noCondition: text,
    // Blank, or a KST time the API stores and reads back (`storableInstantSchema`, ADR-0097):
    // from 0100-01-01 09:00 KST on. 0001-01-01 00:00 KST is year 0000 in UTC.
    eventDeadline: z.string().refine(storableOrBlank, copy.errMarketEventDeadline),
    primarySourceName: sourceNameField,
    primarySourceUrl: sourceUrlField,
    fallbackSources: z
      .array(
        z
          .object({ name: sourceNameField, url: sourceUrlField })
          .refine((source) => source.name !== '' || source.url !== '', copy.errMarketSourceEmpty),
      )
      .max(MARKET_FALLBACK_SOURCES_MAX, copy.errMarketFallbackSourcesMax),
    fallbackCondition: text,
    judgementAsOf: text,
    longDelayDays: z
      .string()
      .trim()
      .refine(
        (value) => value === '' || longDelayDaysOf(value) !== null,
        copy.errMarketLongDelayDays,
      ),
    delayHandling: text,
    scheduledOpenAt: z.string().refine(storableOrBlank, copy.errMarketScheduledTime),
    closeAt: z.string().refine((value) => {
      if (options.original !== undefined && value === options.original.closeAt) return true;
      const iso = kstLocalToIso(value);
      return iso !== null && new Date(iso).getTime() > now();
    }, copy.errMarketCloseAt),
    scheduledAnnouncementAt: z.string().refine(storableOrBlank, copy.errMarketScheduledTime),
    scheduledJudgementAt: z.string().refine(storableOrBlank, copy.errMarketScheduledTime),
    judgementTimeZone: z
      .string()
      .refine(
        (value) =>
          value === '' || value === options.original?.judgementTimeZone || isKnownTimeZone(value),
        copy.errMarketTimeZone,
      ),
    ...rest,
  });
}

/**
 * What both forms refuse across the version items: a switch condition with no fallback (the API's
 * 'no fallback source'; the fallback field clears it with the last one) and each broken order rule
 * under both its inputs.
 */
function versionItemIssues(values: VersionFormValues, ctx: z.RefinementCtx): void {
  if (values.fallbackSources.length === 0 && values.fallbackCondition !== '') {
    ctx.addIssue({
      code: 'custom',
      message: copy.errMarketFallbackConditionNoSource,
      path: ['fallbackCondition'],
    });
  }
  for (const { rule, fields } of timeRuleViolations(formTimes(values), null)) {
    if (!(TIME_ORDER_RULES as readonly string[]).includes(rule)) continue;
    const message = TIME_ORDER_MESSAGE[rule as TimeOrderRule];
    for (const field of fields) ctx.addIssue({ code: 'custom', message, path: [field] });
  }
}

/**
 * A supplement's time rules (#172 item 14, owner answer 2026-10-31 A2; ADR-0098), as the API
 * checks a supplement's changed times: see `supplementFormSchema`. Each compares with `original`,
 * the stored values the form started from: an input left as it was is never sent, so never
 * refused.
 */
function supplementTimeIssues(
  values: VersionFormValues,
  options: { original: MarketFormValues; paused: boolean; leadCloseGapMinutes: number | null },
  ctx: z.RefinementCtx,
): void {
  const { original } = options;
  const closeFixed = supplementCloseFixed(options.paused);
  const times = formTimes(values);
  for (const field of ['scheduledOpenAt', 'scheduledJudgementAt'] as const) {
    if (values[field] !== original[field]) {
      ctx.addIssue({ code: 'custom', message: copy.errMarketTimeFixed, path: [field] });
    }
  }
  const closeChanged = values.closeAt !== original.closeAt;
  if (closeChanged && closeFixed) {
    ctx.addIssue({
      code: 'custom',
      message: copy.errMarketSupplementClosePaused,
      path: ['closeAt'],
    });
  }
  // A close refused while PAUSED is checked no further: no other rule of it is the one to fix.
  const closeMoved = closeChanged && !closeFixed;
  const before = kstLocalToIso(original.closeAt);
  // An instant, as the API compares it: any earlier close is an early close (#173 item 4).
  if (
    closeMoved &&
    times.closeAt !== null &&
    before !== null &&
    Date.parse(times.closeAt) < Date.parse(before)
  ) {
    ctx.addIssue({ code: 'custom', message: copy.errMarketCloseEarlier, path: ['closeAt'] });
  }
  if (original.judgementTimeZone !== '' && values.judgementTimeZone.trim() === '') {
    ctx.addIssue({
      code: 'custom',
      message: copy.errMarketRulesOpen,
      path: ['judgementTimeZone'],
    });
  }
  const announcementMoved = values.scheduledAnnouncementAt !== original.scheduledAnnouncementAt;
  if (times.scheduledAnnouncementAt === null || (!closeMoved && !announcementMoved)) return;
  const sent = TIME_RULE_FIELDS.leadClose.filter((field) =>
    field === 'closeAt' ? closeMoved : announcementMoved,
  );
  const gapMinutes = options.leadCloseGapMinutes;
  if (gapMinutes === null) {
    // The gap is undecided and the market has none of its own: the API cannot check it.
    for (const field of sent) {
      ctx.addIssue({
        code: 'custom',
        message: copy.errMarketSupplementLeadCloseUndecided,
        path: [field],
      });
    }
    return;
  }
  const lead = timeRuleViolations(times, gapMinutes).find(({ rule }) => rule === 'leadClose');
  if (lead === undefined) return;
  const message = leadCloseMessage(gapMinutes);
  for (const field of lead.fields) ctx.addIssue({ code: 'custom', message, path: [field] });
}

/**
 * Reset policies of the edit form. `useForm({ resetOptions })` governs the reset the `values`
 * prop performs when the server's values change, and react-hook-form merges the same options
 * under every explicit `reset()` — so a reset that must NOT keep edits has to say so.
 */
/**
 * A refetch in the background (a window focus past staleTime, another admin's write, a socket
 * update): fields the admin has edited keep their input, the rest follow the server, and the
 * form stays dirty — nothing typed is lost, and the diff on save is taken against the newest
 * server values.
 */
export const FOLLOW_SERVER_RESET = {
  keepDirtyValues: true,
  keepDirty: true,
} satisfies KeepStateOptions;
/**
 * After a save: a clean restart on the row the API answered with (trimmed, normalised). The
 * saved fields are still marked dirty at that point, so the follow-server policy would keep
 * the untrimmed input and leave the form dirty. `keepFieldsRef` keeps the registered inputs
 * bound across the reset, so a keystroke before the next render is not dropped.
 */
export const AFTER_SAVE_RESET = {
  keepDirtyValues: false,
  keepDirty: false,
  keepFieldsRef: true,
} satisfies KeepStateOptions;

/**
 * Only for values `marketFormSchema` accepted: `closeAt` parses and `categoryId` is digits. The
 * fields alone — the 미리보기 draws them too; the press adds the admin on screen (ADR-0092). The
 * tags always go, in entry order: none makes a draft without tags (#17), which the open-items
 * check then names. So does every rule item (`formRuleItems`, #23), blank or not: a draft may be
 * made with any of them blank, and the open-items check names those too — and every time (#22,
 * `formTimes`): a blank one null ('없음' for the announcement), the zone as picked. The 담당 관리자
 * (#401) goes when one is picked.
 */
export function toCreateMarketBody(values: MarketFormValues): CreateMarketFields {
  const times = formTimes(values);
  return {
    title: values.title.trim(),
    ...formRuleItems(values),
    categoryId: Number(values.categoryId),
    tags: [...values.tags],
    imageUrl: orNull(values.imageUrl),
    scheduledOpenAt: times.scheduledOpenAt,
    closeAt: times.closeAt ?? '',
    scheduledAnnouncementAt: times.scheduledAnnouncementAt,
    scheduledJudgementAt: times.scheduledJudgementAt,
    judgementTimeZone: times.judgementTimeZone,
    ...(values.assignedAdminId === '' ? {} : { assignedAdminId: values.assignedAdminId }),
    ...(values.slug.trim() ? { slug: values.slug.trim() } : {}),
  };
}

/** The time inputs, each sent when it changed (`toUpdateMarketBody`). */
const TIME_INPUTS = [
  'scheduledOpenAt',
  'closeAt',
  'scheduledAnnouncementAt',
  'scheduledJudgementAt',
  'judgementTimeZone',
] as const satisfies readonly (keyof MarketFormValues & keyof CreateMarketFields)[];

/**
 * The PATCH body: only the fields that differ from the prefilled `original`, so an unchanged
 * close time in the past is never sent and the API's per-status refusals (design 3.4) are
 * only met by a field the admin actually touched. The slug is not editable here. The tags go as
 * the whole ordered set when it differs (`sameTags`), including case-only changes to pending
 * suggestions. A rule item goes when its value changed as the API
 * compares it (`changedRuleItems`, #23): a text by its trimmed value, the event deadline by its
 * instant, a source by name and address. The fallbacks go as the whole ordered list (the API
 * replaces the set), and always with the switch condition, so a list emptied goes with the
 * condition the field cleared and the API never meets a condition without a fallback.
 * A time goes when its input changed (#22) — compared as the inputs hold them, so a stored close
 * with seconds the input does not show is never sent back as a different instant — and the zone
 * when it differs from the stored one: a market with none, whose input shows the pre-filled
 * Asia/Seoul (`withJudgementTimeZonePrefilled`), sends it on its next save (#172 item 11).
 * `{}` when nothing changed; the caller must not send that (the API refuses an update that names no
 * field beside the admin, which the press adds — ADR-0092).
 */
export function toUpdateMarketBody(
  values: MarketFormValues,
  original: MarketFormValues,
  proposedTags?: readonly string[],
): UpdateMarketFields {
  const next = toCreateMarketBody(values);
  const before = toCreateMarketBody(original);
  const body: UpdateMarketFields = {};
  if (next.title !== before.title) body.title = next.title;
  const items = formRuleItems(values);
  const changed = changedRuleItems(formRuleItems(original), items);
  for (const item of changed) Object.assign(body, { [item]: items[item] });
  if (changed.includes('fallbackSources')) body.fallbackCondition = items.fallbackCondition;
  if (values.categoryId !== original.categoryId && values.categoryId !== '') {
    body.categoryId = next.categoryId;
  }
  if (!sameTags(values.tags, original.tags, proposedTags)) {
    body.tags = proposedTags ? values.tags.map(normalizeTagName) : [...values.tags];
  }
  if (next.imageUrl !== before.imageUrl) body.imageUrl = next.imageUrl;
  for (const field of TIME_INPUTS) {
    if (values[field] !== original[field]) Object.assign(body, { [field]: next[field] });
  }
  // The 담당 관리자 (#401): a draft's pick, '' clearing it.
  if (values.assignedAdminId !== original.assignedAdminId) {
    body.assignedAdminId = values.assignedAdminId === '' ? null : values.assignedAdminId;
  }
  return body;
}

/**
 * Whether an approved 개장 예정 market's edit releases its approval (#404, ADR-0226 결정 3·I-10), so
 * its confirmation asks a reason: the body names a 내용 버전 item (CONTENT_VERSION_ITEMS), which
 * `toUpdateMarketBody` does only when its value changed as the API compares it. The category, the
 * tags and the image release nothing and ask none, as the API asks none.
 */
export function releasesApproval(body: UpdateMarketFields): boolean {
  const items: readonly string[] = CONTENT_VERSION_ITEMS;
  return Object.keys(body).some((key) => items.includes(key));
}

/**
 * Whether an edit asks a reason (#404, ADR-0226 I-10; ADR-0093 decision 3 '#78 검수 제출 뒤의 변경에는
 * 사유가 필수'), as the API asks it: in REVIEW one that makes the next 내용 버전 or moves the
 * scheduled open (M15-D10 '예정 개장 시각과 담당자는 사유를 남기고'), on an approved 개장 예정 market
 * one that releases its approval (`releasesApproval`). A draft's, an open market's and a change of
 * the category, the tags, the image or the slug alone ask none.
 */
export function asksEditReason(status: MarketStatus, body: UpdateMarketFields): boolean {
  if (status === 'scheduled') return releasesApproval(body);
  return status === 'review' && (releasesApproval(body) || 'scheduledOpenAt' in body);
}

/**
 * A rule version's full text as the form holds it (`MarketRuleContent`, #80, ADR-0101): the title
 * trimmed, the rule items as `formRuleItems` reads them and the times as `formTimes` does — so two
 * of these, both read from the inputs, compare as the API compares a supplement's items, and a
 * stored close with seconds the input does not show is the same instant on both sides.
 */
export function formRuleContent(values: VersionFormValues): MarketRuleContent {
  const times = formTimes(values);
  return {
    title: values.title.trim(),
    ...formRuleItems(values),
    scheduledOpenAt: times.scheduledOpenAt,
    closeAt: times.closeAt ?? '',
    scheduledAnnouncementAt: times.scheduledAnnouncementAt,
    scheduledJudgementAt: times.scheduledJudgementAt,
    judgementTimeZone: times.judgementTimeZone,
  };
}

/**
 * A supplement's 보충 문구 (`changes`, #80, ADR-0101): the SUPPLEMENT_ITEMS whose value the form
 * changed from `original` — the market as the form opened on it — each with its new value
 * (`supplementChanges`, the shared comparison: a text by its trimmed value, an instant by its
 * moment, a source by name and address). An item typed back to what it was is no change, so a
 * request holds only what it changes; the scheduled open and judgement are never in it. `{}` when
 * nothing changed, which the caller must not send (the API refuses it, 'at least one item').
 */
export function toSupplementChanges(
  values: VersionFormValues,
  original: VersionFormValues,
): MarketSupplementChanges {
  return supplementChanges(formRuleContent(original), formRuleContent(values));
}

/** A stored instant as its `datetime-local` input in KST; '' for none. */
const localOrBlank = (iso: string | null): string => (iso === null ? '' : isoToKstLocal(iso));

/**
 * The edit form's starting values. `AdminMarket` carries the category by slug, not id, so the
 * id is looked up in the active list; a market whose category has since been retired starts
 * with '' (the select shows the placeholder, and the unchanged value is never sent). The tags
 * are the stored spellings, in order. The rule items are `formRuleItems`' inverse: a null as a
 * blank input, the event deadline in KST, the sources as their name and address inputs. So are the
 * times (`formTimes`): each instant in KST to the minute, a null as blank, the zone as stored —
 * '' when there is none, which the edit form's input shows pre-filled
 * (`withJudgementTimeZonePrefilled`) and the diff against these values then sends.
 */
export function marketToFormValues(market: AdminMarket, categories: Category[]): MarketFormValues {
  const category = categories.find((c) => c.slug === market.category.slug);
  return {
    title: market.title,
    description: market.description ?? '',
    backgroundLinks: backgroundLinksText(market.backgroundLinks),
    yesExplanation: market.yesExplanation ?? '',
    noExplanation: market.noExplanation ?? '',
    yesCondition: market.yesCondition,
    noCondition: market.noCondition,
    eventDeadline: localOrBlank(market.eventDeadline),
    primarySourceName: market.primarySource?.name ?? '',
    primarySourceUrl: market.primarySource?.url ?? '',
    fallbackSources: market.fallbackSources.map((source) => ({
      name: source.name,
      url: source.url,
    })),
    fallbackCondition: market.fallbackCondition,
    judgementAsOf: market.judgementAsOf ?? '',
    longDelayDays: market.longDelayDays === null ? '' : String(market.longDelayDays),
    delayHandling: market.delayHandling,
    categoryId: category === undefined ? '' : String(category.id),
    tags: [...market.tags],
    tagInput: '',
    imageUrl: market.imageUrl ?? '',
    scheduledOpenAt: localOrBlank(market.scheduledOpenAt),
    closeAt: isoToKstLocal(market.closeAt),
    scheduledAnnouncementAt: localOrBlank(market.scheduledAnnouncementAt),
    scheduledJudgementAt: localOrBlank(market.scheduledJudgementAt),
    judgementTimeZone: market.judgementTimeZone ?? '',
    slug: market.slug,
    // The stored one alone: an approver read for a market that stores none is no input.
    assignedAdminId: market.assignedAdmin?.source === 'assigned' ? market.assignedAdmin.id : '',
  };
}
