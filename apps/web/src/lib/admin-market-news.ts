import {
  MARKET_NEWS_EDITABLE_STATUSES,
  MARKET_NEWS_REFUSALS,
  type MarketStatus,
  marketNewsExcludedWords,
  marketNewsPublishedAtSchema,
  marketNewsSourceNameSchema,
  marketNewsSourceUrlSchema,
  marketNewsTitleSchema,
  marketNewsWriteRefusal,
} from '@buddha/shared';
import { copy } from '@/copy';
import {
  type AdminMarketNewsItem,
  type CreateMarketNewsBody,
  type UpdateMarketNewsBody,
  isApiError,
  isForAnotherAccount,
  validationField,
  validationMessage,
} from './api';
import { isoToKstLocal, kstLocalToIso } from './datetime';
import { MARKET_STATUS_LABEL } from './market-admin';

/**
 * 관련 소식 (#82, ADR-0184), the admin half: what the admin detail's 관련 소식 panel decides — when
 * it takes a write, what its hint says, what its form sends, what it says under a field before
 * sending and what a refusal says — kept out of the component so the node test runner reaches it.
 * Admin code only (excluded-features.test.ts reads it as an admin screen's): the member's section
 * decides nothing of its own. No KST formatting here (time-zone.test.ts): the panel formats.
 *
 * Owner answers (#82 comment '오너 답 1'): one admin adds, edits and deletes, recording the actor
 * and the time only (82-6); only while the market is 개장 예정, 거래 중 or 거래 일시 중단 and before
 * its close, and after that the items are shown only (82-7); a title holding a D21 or D22 word is
 * refused by the server and the operator rewrites it (82-10).
 */

/** The form's four fields by the API's names: what a draft error or a refusal is under. */
export type MarketNewsFormField = 'title' | 'sourceName' | 'sourceUrl' | 'publishedAt';

/** The form as typed: the three texts, and the publish time as a KST `datetime-local`. */
export interface MarketNewsFormValues {
  title: string;
  sourceName: string;
  sourceUrl: string;
  publishedLocal: string;
}

export const EMPTY_MARKET_NEWS_FORM: MarketNewsFormValues = {
  title: '',
  sourceName: '',
  sourceUrl: '',
  publishedLocal: '',
};

/** An item as its edit form opens: its values, the publish time in KST to the minute. */
export function marketNewsFormValues(item: AdminMarketNewsItem): MarketNewsFormValues {
  return {
    title: item.title,
    sourceName: item.sourceName,
    sourceUrl: item.sourceUrl,
    publishedLocal: isoToKstLocal(item.publishedAt),
  };
}

/** Why the panel offers no write: the market is not public yet, or its window has ended. */
export type MarketNewsUnavailable = 'not_public' | 'ended';

/**
 * Whether the panel takes a write on `market` as read at `readAt` (82-7): 'not_public' for a draft
 * or a market in review, 'ended' once the shared window refuses it — any other status than 개장
 * 예정·거래 중·거래 일시 중단, or its close come by that read (`marketNewsWriteRefusal`, the server's
 * own rule) — and null while it does. The server decides at its own clock under the market's lock;
 * a stale read can leave the form on at the close, and the refusal then says why.
 */
export function newsUnavailable(
  market: { status: MarketStatus; closeAt: string },
  readAt: number,
): MarketNewsUnavailable | null {
  if (market.status === 'draft' || market.status === 'review') return 'not_public';
  return marketNewsWriteRefusal(market, readAt) === null ? null : 'ended';
}

/** The line in place of the form, for each reason the panel takes no write. */
export const MARKET_NEWS_UNAVAILABLE_TEXT: Readonly<Record<MarketNewsUnavailable, string>> = {
  not_public: copy.adminMarketNewsNotPublic,
  ended: copy.adminMarketNewsEnded,
};

/**
 * What a refusal for the market's status or close says once the panel has read the market again
 * (`reread: 'window'`): the line that read puts in the form's place, so the toast and the line
 * agree — 'not_public' for a market another admin sent back to draft (scheduled → draft, #78,
 * #172 item 6), or on to review, while the panel was open; 'ended' after the close or a cancel.
 * 'ended' too when there is no fresh read (the read failed) or the read still takes a write by this
 * clock — the client and database clocks can differ, and the server's refusal is the rule
 * (ADR-0184 I-18).
 */
export function marketNewsWindowText(
  fresh: { status: MarketStatus; closeAt: string } | undefined,
  nowMs: number,
): string {
  return MARKET_NEWS_UNAVAILABLE_TEXT[
    (fresh === undefined ? null : newsUnavailable(fresh, nowMs)) ?? 'ended'
  ];
}

/**
 * The panel's first hint line: where the items show, and in which statuses they are written —
 * named by the labels the detail's status badge reads (`MARKET_STATUS_LABEL`), taken from the
 * shared list the API checks (`MARKET_NEWS_EDITABLE_STATUSES`), so the hint follows the rule, as
 * `relatedHint` does.
 */
export function newsHint(): string {
  const editable = MARKET_NEWS_EDITABLE_STATUSES.map((status) => MARKET_STATUS_LABEL[status]).join(
    '·',
  );
  return `${copy.adminMarketNewsHint} ${editable}${copy.adminMarketNewsHintEditableTail}`;
}

/** A text field as sent: trimmed and NFC, what the API stores (the shared schema's own steps). */
const textAsSent = (text: string) => text.trim().normalize('NFC');

/**
 * `POST /admin/markets/:id/news`'s fields (the caller adds `expectedAccountId`): the texts trimmed,
 * the publish time as the UTC instant of the KST minute typed. Sent only once the draft has no
 * error (`marketNewsDraftErrors`), so the time is readable.
 */
export function toCreateMarketNewsBody(
  values: MarketNewsFormValues,
): Omit<CreateMarketNewsBody, 'expectedAccountId'> {
  return {
    title: textAsSent(values.title),
    sourceName: textAsSent(values.sourceName),
    sourceUrl: values.sourceUrl.trim(),
    publishedAt: kstLocalToIso(values.publishedLocal) ?? '',
  };
}

/**
 * `PATCH`'s fields: only those that differ from `item` (ADR-0184 I-6) — none is no request. The
 * publish time is compared to the minute, as the form shows it (`isoToKstLocal` drops seconds): an
 * item stored at :37 seconds whose time was not touched sends no `publishedAt`, which would move
 * it to :00.
 */
export function toUpdateMarketNewsBody(
  values: MarketNewsFormValues,
  item: AdminMarketNewsItem,
): Omit<UpdateMarketNewsBody, 'expectedAccountId'> {
  const title = textAsSent(values.title);
  const sourceName = textAsSent(values.sourceName);
  const sourceUrl = values.sourceUrl.trim();
  return {
    ...(title === item.title ? {} : { title }),
    ...(sourceName === item.sourceName ? {} : { sourceName }),
    ...(sourceUrl === item.sourceUrl ? {} : { sourceUrl }),
    ...(values.publishedLocal === isoToKstLocal(item.publishedAt)
      ? {}
      : { publishedAt: kstLocalToIso(values.publishedLocal) ?? '' }),
  };
}

/**
 * 82-10's refusal in words: the words found, joined with '·', and — when '예측' is among them — the
 * sentence that the genre name '예측시장' may stay. The words are the operator's own input, echoed
 * (ADR-0184 I-25).
 */
export function excludedWordsMessage(words: readonly string[]): string {
  const genre = words.some((word) => word.includes('예측'));
  return (
    copy.errMarketNewsTitleExcluded.replace('{words}', words.join('·')) +
    (genre ? copy.errMarketNewsTitleGenreTail : '')
  );
}

/**
 * What the form says under each field before sending, by the API's own field schemas: the title
 * (required and visible, one line, at most 100 characters — or, past that, the D21/D22 words it
 * holds, named), the source name, the address (http or https, at most 500), and the publish time
 * (required, a readable instant, not after `nowMs` — 82-5). The server's checks are the rule; the
 * client and database clocks can differ, so 'after now' here lifts once the minute typed has come
 * (the panel draws again then) and the server's answer decides.
 */
export function marketNewsDraftErrors(
  values: MarketNewsFormValues,
  nowMs: number = Date.now(),
): Partial<Record<MarketNewsFormField, string>> {
  const errors: Partial<Record<MarketNewsFormField, string>> = {};
  const title = marketNewsTitleSchema.safeParse(values.title);
  if (!title.success) {
    const onlyWords = title.error.issues.every(
      (issue) => issue.message === MARKET_NEWS_REFUSALS.title.excludedWord,
    );
    const words = marketNewsExcludedWords(textAsSent(values.title));
    errors.title =
      onlyWords && words.length > 0 ? excludedWordsMessage(words) : copy.errMarketNewsTitle;
  }
  if (!marketNewsSourceNameSchema.safeParse(values.sourceName).success) {
    errors.sourceName = copy.errMarketNewsSourceName;
  }
  if (!marketNewsSourceUrlSchema.safeParse(values.sourceUrl).success) {
    errors.sourceUrl = copy.errMarketNewsSourceUrl;
  }
  const publishedAt = publishedAtError(values.publishedLocal, nowMs);
  if (publishedAt !== null) errors.publishedAt = publishedAt;
  return errors;
}

function publishedAtError(publishedLocal: string, nowMs: number): string | null {
  if (publishedLocal === '') return copy.errMarketNewsPublishedAtRequired;
  const iso = kstLocalToIso(publishedLocal);
  if (iso === null || !marketNewsPublishedAtSchema.safeParse(iso).success) {
    return copy.errMarketNewsPublishedAtTime;
  }
  return Date.parse(iso) > nowMs ? copy.errMarketNewsPublishedAtAfter : null;
}

/**
 * An edit's draft errors: only for the fields it sends (`toUpdateMarketNewsBody`, ADR-0184 I-6).
 * The server checks only those (`updateMarketNewsBodySchema` is partial), and a stored value is
 * not checked again (excluded.ts 'Stored titles are not re-checked'). So a stored title that a
 * later D21/D22 word or allowance change refuses, or an untouched time the client clock reads as
 * after now, does not hold back an edit of another field. An add checks every field
 * (`marketNewsDraftErrors`).
 */
export function marketNewsEditErrors(
  values: MarketNewsFormValues,
  item: AdminMarketNewsItem,
  nowMs: number = Date.now(),
): Partial<Record<MarketNewsFormField, string>> {
  // The error keys and the PATCH body's keys are the same four names.
  const sent = toUpdateMarketNewsBody(values, item);
  const errors = marketNewsDraftErrors(values, nowMs);
  return Object.fromEntries(Object.entries(errors).filter(([field]) => field in sent));
}

/** A refused write as the panel says it: the words, the field they go under, what to read again. */
export interface MarketNewsRefusal {
  /** What the toast says — for `reread: 'window'`, until the market read again says why. */
  message: string;
  /** The field the sentence goes under; null for none — a toast alone. */
  field: MarketNewsFormField | null;
  /**
   * What to read again: the market (it was not found), the market's window (its status or close
   * refused the write — the toast waits for that read, `marketNewsWindowText`), the list (the item
   * is gone), or nothing.
   */
  reread: 'market' | 'window' | 'list' | null;
}

/**
 * A refused write in words (ADR-0184 I-10), the field it is under and what to read again: the
 * market, when its status or close refused it (the panel then shows why it takes no write, and the
 * toast says the same, `marketNewsWindowText`), or the list, when the item was deleted meanwhile
 * (NOT_FOUND on `newsId`).
 * - `title` 'excluded word' (82-10): the words, worked out here from what was sent — the server
 *   does not name them (I-25);
 * - `publishedAt` 'after now': later than the server's clock (82-5);
 * - `status` 'not editable' and `closeAt` 'closed': the window has ended (82-7);
 * - FORBIDDEN on `expectedAccountId`: the cookie is another admin's (ADR-0092);
 * - any other field: that field's sentence.
 */
export function marketNewsRefusal(
  error: unknown,
  values: MarketNewsFormValues | null,
): MarketNewsRefusal {
  const plain = (message: string): MarketNewsRefusal => ({ message, field: null, reread: null });
  if (isForAnotherAccount(error)) return plain(copy.sessionChanged);
  if (isApiError(error, 'NOT_FOUND')) {
    return validationField(error) === 'newsId'
      ? { message: copy.errMarketNewsGone, field: null, reread: 'list' }
      : { message: copy.adminMarketNotFound, field: null, reread: 'market' };
  }
  if (!isApiError(error, 'VALIDATION_ERROR')) return plain(copy.errUnknown);
  const field = validationField(error);
  const message = validationMessage(error);
  switch (field) {
    case 'status':
    case 'closeAt':
      return { message: copy.adminMarketNewsEnded, field: null, reread: 'window' };
    case 'title': {
      const words =
        message === MARKET_NEWS_REFUSALS.title.excludedWord && values !== null
          ? marketNewsExcludedWords(textAsSent(values.title))
          : [];
      return {
        message: words.length > 0 ? excludedWordsMessage(words) : copy.errMarketNewsTitle,
        field: 'title',
        reread: null,
      };
    }
    case 'sourceName':
      return { message: copy.errMarketNewsSourceName, field: 'sourceName', reread: null };
    case 'sourceUrl':
      return { message: copy.errMarketNewsSourceUrl, field: 'sourceUrl', reread: null };
    case 'publishedAt':
      return {
        message:
          message === MARKET_NEWS_REFUSALS.publishedAt.afterNow
            ? copy.errMarketNewsPublishedAtAfter
            : copy.errMarketNewsPublishedAtTime,
        field: 'publishedAt',
        reread: null,
      };
    default:
      return plain(copy.errUnknown);
  }
}
