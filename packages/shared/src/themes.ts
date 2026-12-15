import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { cursorQuerySchema } from './api/pagination.js';
import { uuidSchema } from './api/uuid.js';
import { marketResultSchema } from './enums.js';
import { expectedAccountIdSchema, namesAFieldBesideAccount } from './expected-account.js';
import { type PublicMarketStatus, marketSlugSchema, marketSummarySchema } from './market.js';

/**
 * 테마 (#81): the 주제별 시장 묶음과 운영 소개 페이지 of N05 §7 — markets an admin gathers under a
 * name, an introduction and a period, with notices of its own and the results of its markets.
 * Owner decisions (ADR-0069 decision 4, the #81 rows):
 *
 * - The name on screen is '테마'. There is no ranking, winner, entry fee, prize, Coin reward,
 *   badge or sign-up of any kind, and no page says so: the service guide (#136) does.
 * - Visitors reach a theme by the public list, by the market detail's links to the themes it is
 *   in, by the explore home and by its address alone; signed out as well.
 * - The period sorts a theme as 예정·진행 중·종료 (`ThemeStatus`).
 * - Composition is free: no cap on markets, a market may be in several themes, no category tie,
 *   markets that open or close outside the period may be in it, and it may be changed after the
 *   period. A DRAFT or REVIEW market is in no public answer.
 * - The notices are the theme page's own, written by admins (#45 item 8) — not the community's
 *   pinned notices (#138).
 * - The results list is the linked markets whose result is confirmed — 결과 확정·지급 중·지급
 *   완료 — with that result (YES·NO·무효); no one's performance or PnL. A provisional result is
 *   not in it, and a CANCELLED market has none (ADR-0093 decision 3, the #174 row).
 * - A published theme can be unpublished and never deleted.
 * - Creating, editing, linking or unlinking a market and publishing or unpublishing record the
 *   admin and the time; no reason and no second admin (as 관련 시장, ADR-0068).
 *
 * And the owner's answers of 2026-10-19 (ADR-0088): the period is Korean dates, both days in it;
 * a notice is plain text whose addresses become links, hidden and shown again but never deleted,
 * and marked 수정됨 once edited; the public list runs 진행 중 → 예정 → 종료; the address is a slug
 * the operator chooses at creation and cannot change once the theme has been published; a voided
 * market is among the theme's cards (since #174 a cancelled one, and one whose result is VOID);
 * a theme is published only with a market in it. And of the second round the same day: that
 * market must be a public one — a draft (or since #174 a REVIEW one) does not count; the slug
 * stays fixed from the first publish on, through an unpublish; the introduction's addresses are
 * links too; the dates lie within 2000-01-01 and 2100-12-31; the name and introduction bounds
 * stand.
 *
 * A theme changes nothing of its markets: no rule, status, order, fill, position or settlement
 * path reads `themes` or `theme_markets` (N05 §7 "개별 시장의 거래·정산 규칙은 바꾸지 않는다").
 *
 * #409 (ADR-0230, M15-D3 주제 묶음 모델) widens the theme into the plan's 주제 (N07 §2.1·§2.2: a
 * topic such as '수능' or 'AI' that gathers questions): the admin screens call it 주제 while the
 * member screens keep 테마 until the topic display (#445); the period is optional — a theme with
 * none (기간 없음) is 진행 중 for as long as it exists; a market in several themes has one
 * representative theme (대표 주제) an admin chooses; and an admin orders the recommended themes
 * (추천 주제 순서), which `GET /featured-themes` answers in that order. The addresses stay.
 */

/**
 * A theme's name: one line, as long as a notice's title. Chosen by this PR and kept by the owner
 * (2026-10-19, second round, ADR-0088).
 */
export const THEME_NAME_MAX = 100;
/**
 * A theme's introduction: plain text, line breaks kept and web addresses linked on the page, as
 * long as a market's description (`MARKET_TEXT_MAX`). Chosen by this PR and kept by the owner, as
 * the name's bound is.
 */
export const THEME_INTRO_MAX = 5_000;
/** A notice's title: one line, as long as a community post's title (owner decision 2026-10-18, #46). */
export const THEME_NOTICE_TITLE_MAX = 100;
/**
 * A notice's body: plain text, as long as a community notice's (ADR-0069 decision 4, #138); the
 * owner confirmed both bounds for theme notices on 2026-10-19.
 */
export const THEME_NOTICE_BODY_MAX = 5_000;

/**
 * A theme's address, `/themes/<slug>` (owner decision 2026-10-19): chosen by the operator when the
 * theme is made, in a market slug's alphabet and bounds — `a-z`, `0-9`, Korean syllables and `-`,
 * 3 to 80 characters, never uuid-shaped, NFC — so the two kinds of address read alike and `GET
 * /themes/:idOrSlug` can tell an id from a slug as `GET /markets/:idOrSlug` does. It changes until
 * the theme is first published and never after, unpublished or not (owner decision 2026-10-19,
 * second round): an address announced once keeps working.
 */
export const themeSlugSchema = marketSlugSchema;

/** Korea keeps no daylight saving since 1988: a Korean date is the UTC date nine hours on. */
const KST_OFFSET_MS = 9 * 60 * 60 * 1_000;

/** The Korean calendar date `now` falls on, `YYYY-MM-DD` — the day a theme's period is read at. */
export function koreanDateAt(now: Date | number): string {
  const at = typeof now === 'number' ? now : now.getTime();
  return new Date(at + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Where a theme stands in its period (ADR-0069 decision 4, #81 '진행 기간'), on screen 예정·진행
 * 중·종료. The period is two Korean dates, both days in it (owner decision 2026-10-19): 예정
 * before 00:00 KST of the start date, 진행 중 from then until the end date is over, 종료 from 00:00
 * KST of the day after the end date. The same wherever the reader is: a Korean midnight is 15:00
 * UTC the day before.
 */
export const THEME_STATUSES = ['upcoming', 'ongoing', 'ended'] as const;
export type ThemeStatus = (typeof THEME_STATUSES)[number];
export const themeStatusSchema = z.enum(THEME_STATUSES);

/**
 * The dates a period may use (owner decision 2026-10-19, second round, ADR-0088): 2000-01-01 to
 * 2100-12-31, both in. The API refuses a date outside them naming the field
 * (`THEME_DATE_OUT_OF_RANGE`), and the admin's date inputs carry both as `min`/`max`. The column
 * itself stores any date Postgres has; the range is the product's, not storage's — and it keeps
 * out the year 0000 `z.iso.date()` takes and Postgres does not (a 500 at the insert otherwise).
 */
export const THEME_DATE_MIN = '2000-01-01';
export const THEME_DATE_MAX = '2100-12-31';
/** The refusal of a date outside `THEME_DATE_MIN`…`THEME_DATE_MAX`, on the field that sent it. */
export const THEME_DATE_OUT_OF_RANGE = `must be between ${THEME_DATE_MIN} and ${THEME_DATE_MAX}`;

/** Whether a string is a real calendar date, `YYYY-MM-DD`: what `z.iso.date()` takes. */
const isCalendarDate = (value: string) => z.iso.date().safeParse(value).success;

/**
 * A period's date as a request sends it: a calendar date within the range. `YYYY-MM-DD` strings
 * order as the dates do. The range is checked on a real calendar date only, so a string that is
 * none — of another shape, or of the right shape but no such day (`2026-02-30`, `1999-02-30`,
 * `2101-13-01`) — is `z.iso.date()`'s one issue, never a second one about the range, whatever its
 * year (zod runs every check, the refinement too, after the date check failed).
 */
const themeDateSchema = z.iso
  .date()
  .refine(
    (value) => !isCalendarDate(value) || (value >= THEME_DATE_MIN && value <= THEME_DATE_MAX),
    { message: THEME_DATE_OUT_OF_RANGE },
  );

/**
 * A theme's period as stored and sent: Korean dates, `YYYY-MM-DD` — or none, both null (#409,
 * ADR-0230: 기간 없음, a topic such as 'AI' that has no end). The two are set together or not at
 * all (`themes_period_halves_check`, migration 0096).
 */
export interface ThemePeriod {
  startDate: string | null;
  endDate: string | null;
}

/**
 * A theme's status at `now`: the one rule every answer's label follows, and the one the API's
 * filters and order spell in SQL against the same Korean date (`koreanDateAt` of one clock read).
 * `YYYY-MM-DD` strings order as the dates do. A theme with no period is 진행 중 (ADR-0230 I-1): it
 * has started and does not end, so it is among the ongoing themes of the list, its filter and the
 * home's row, after the dated ones.
 */
export function themeStatusAt(period: ThemePeriod, now: Date | number): ThemeStatus {
  if (period.startDate === null || period.endDate === null) return 'ongoing';
  const today = koreanDateAt(now);
  if (today < period.startDate) return 'upcoming';
  if (today <= period.endDate) return 'ongoing';
  return 'ended';
}

/**
 * The order of the public list (owner decision 2026-10-19): 진행 중 first, the soonest to end
 * first; then 예정, the soonest to start first; then 종료, the most recently ended first. A
 * market detail's theme links follow it too. A theme with no period (#409) ends never, so it is
 * last among the 진행 중 ones (ADR-0230 I-1).
 */
export const THEME_LIST_STATUS_ORDER = [
  'ongoing',
  'upcoming',
  'ended',
] as const satisfies readonly ThemeStatus[];

/**
 * The statuses of a theme's results list (ADR-0069 decision 4, #81 '결과 목록', moved onto the new
 * statuses by ADR-0093 decision 3, the #174 row): the result is confirmed — 결과 확정·지급 중·지급
 * 완료 — and is YES, NO or VOID (무효). PROVISIONAL is left out: its result may still be corrected.
 */
export const THEME_RESULT_STATUSES = [
  'resolved',
  'settling',
  'settled',
] as const satisfies readonly PublicMarketStatus[];
export type ThemeResultStatus = (typeof THEME_RESULT_STATUSES)[number];

// ---- public shapes -----------------------------------------------------------------------

const themeSummaryFields = {
  id: z.uuid(),
  /** The page's address, `/themes/<slug>`. */
  slug: z.string(),
  name: z.string(),
  /**
   * The period's first Korean date, `YYYY-MM-DD`: 진행 중 from its 00:00 KST. Null for a theme
   * with no period (#409, ADR-0230), and then so is `endDate`.
   */
  startDate: z.iso.date().nullable(),
  /** The period's last Korean date, in it: 종료 from 00:00 KST of the day after. */
  endDate: z.iso.date().nullable(),
  /**
   * At the Korean date of the database clock of the read (`themeStatusAt`); 진행 중 with no
   * period.
   */
  status: themeStatusSchema,
};

/**
 * A theme in a list: the public list (`GET /themes`), the explore home's and a market detail's
 * links (`GET /markets/:id/themes`). Who made or published it is not public.
 */
export const themeSummarySchema = z.object(themeSummaryFields).meta({ id: 'ThemeSummary' });
export type ThemeSummary = z.infer<typeof themeSummarySchema>;

/**
 * One notice of a theme page, plain text whose web addresses the page turns into links (owner
 * decision 2026-10-19). No author: the admin who wrote it is an admin record, and the page speaks
 * for the operators. `editedAt` is the last time its title or body changed, null if never; the
 * page marks an edited notice 수정됨.
 */
export const themeNoticeSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    body: z.string(),
    createdAt: z.iso.datetime(),
    editedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'ThemeNotice' });
export type ThemeNotice = z.infer<typeof themeNoticeSchema>;

/**
 * A published theme's page (`GET /themes/:idOrSlug`): the list row, its introduction and the
 * notices it shows, newest first. Its markets and its results are pages of their own (`GET
 * /themes/:id/markets`, `GET /themes/:id/results`), as many as the admin linked.
 */
export const themeSchema = z
  .object({
    ...themeSummaryFields,
    /** All public members, including later pages. Draft and review markets stay private. */
    publicMarketCount: z.number().int().min(0),
    /** Only series with at least one public occurrence still linked to this theme. */
    series: z.array(
      z.object({ id: z.uuid(), name: z.string(), publicMarketCount: z.int().positive() }),
    ),
    intro: z.string(),
    notices: z.array(themeNoticeSchema),
  })
  .meta({ id: 'Theme' });
export type Theme = z.infer<typeof themeSchema>;

/**
 * One row of a theme's results list (`GET /themes/:id/results`): a linked market whose result is
 * confirmed (`THEME_RESULT_STATUSES`), that result — YES, NO or VOID — and when it was confirmed
 * (`resolved_at`). Nothing about anyone's trades in it.
 */
export const themeResultSchema = z
  .object({
    marketId: z.uuid(),
    slug: z.string(),
    title: z.string(),
    status: z.enum(THEME_RESULT_STATUSES),
    /**
     * The market's result as the public sees it: the corrected one when a 판정 오류 사건 was
     * confirmed (#144, 144-5), else the paid one.
     */
    result: marketResultSchema,
    /** Whether `result` is a 판정 정정's (#144, 144-5; 144-19 (가): the list marks it). */
    corrected: z.boolean(),
    decidedAt: z.iso.datetime(),
  })
  .meta({ id: 'ThemeResult' });
export type ThemeResult = z.infer<typeof themeResultSchema>;

/**
 * `GET /themes` (no `.meta`: query DTO, expanded per field like `marketListQuerySchema`): the
 * published themes in the list's order (`THEME_LIST_STATUS_ORDER`), or those of one status. The
 * explore home reads the first few of all of them and keeps the leading status's (ADR-0088).
 */
export const themeListQuerySchema = cursorQuerySchema.extend({
  status: themeStatusSchema.optional(),
});
export type ThemeListQuery = z.infer<typeof themeListQuerySchema>;

// ---- admin -------------------------------------------------------------------------------

const themeNameSchema = z.string().trim().min(1).max(THEME_NAME_MAX);
/** Line breaks inside are kept; the ends are trimmed. */
const themeIntroSchema = z.string().trim().min(1).max(THEME_INTRO_MAX);

/**
 * A period half as a write sends it: a date within the range, or null for no period (#409,
 * ADR-0230). Optional on a create too: a create without the two is a theme with no period.
 */
const themePeriodHalfSchema = themeDateSchema.nullable().optional();

const themeFields = {
  slug: themeSlugSchema,
  name: themeNameSchema,
  intro: themeIntroSchema,
  startDate: themePeriodHalfSchema,
  endDate: themePeriodHalfSchema,
};

/**
 * The refusals of the theme writes, as VALIDATION_ERROR details (`{ path: [field], message }`):
 * a slug another theme has, a slug change once the theme has been published, a publish of a
 * theme with no public market in it (owner decisions 2026-10-19: a theme goes public with one
 * market at least, and of the second round, a market that is not a draft — a draft is on no
 * public page, so a theme of drafts alone would be an empty page; since #174 a REVIEW market is
 * hidden as well; taking every market out afterwards is allowed), and a period that would end
 * before it starts, named by the half the request sent — the end when it sent both or the end
 * alone, the start when it sent the start alone (the end is then the stored one). The web reads
 * them to say which, in words that fit.
 */
export const THEME_REFUSALS = {
  slugTaken: { field: 'slug', message: 'already exists' },
  slugFixed: { field: 'slug', message: 'fixed once published' },
  noPublicMarket: {
    field: 'markets',
    message: 'at least one public market (not a draft or under review) is required to publish',
  },
  endBeforeStart: { field: 'endDate', message: 'must not be before startDate' },
  startAfterEnd: { field: 'startDate', message: 'must not be after endDate' },
  /**
   * #409 (ADR-0230): a period is both dates or none — the half that would be missing is named
   * (in a body that sends both, the null one; in an edit of one half, the stored half's
   * partner that the result would lack).
   */
  startDateWithEnd: { field: 'startDate', message: 'required with endDate' },
  endDateWithStart: { field: 'endDate', message: 'required with startDate' },
  /** 대표 주제 (#409): the market is not in this theme, so this theme cannot be its representative. */
  notInTheme: { field: 'marketId', message: 'not in this theme' },
  /**
   * 추천 주제 순서 (#409): the order the screen read (`expectedThemeIds`) is not the stored one —
   * another admin changed it since — so the write is refused rather than undoing that change.
   */
  featuredOrderChanged: {
    field: 'expectedThemeIds',
    message: 'the recommended order changed since it was read',
  },
} as const;

/**
 * The period may be one day — both days are in it — and never end before it starts. Only two real
 * calendar dates are compared: a date that is none is its own field's one issue (`themeDateSchema`),
 * and an order against it would be a second issue that means nothing.
 */
function periodInOrder(value: { startDate?: string | null; endDate?: string | null }): boolean {
  return (
    typeof value.startDate !== 'string' ||
    typeof value.endDate !== 'string' ||
    !isCalendarDate(value.startDate) ||
    !isCalendarDate(value.endDate) ||
    value.endDate >= value.startDate
  );
}
const PERIOD_ORDER = {
  message: THEME_REFUSALS.endBeforeStart.message,
  path: [THEME_REFUSALS.endBeforeStart.field],
};

/**
 * Both period halves or neither (#409, ADR-0230 I-2), over the halves a body sends: a create's
 * missing half counts as null (`absentIsNull`), an edit's is the stored one and the service
 * checks it. The missing half is named, so the form puts the words on the field to fill.
 */
function periodHalvesTogether(absentIsNull: boolean) {
  return (
    value: { startDate?: string | null; endDate?: string | null },
    ctx: z.RefinementCtx,
  ): void => {
    if (!absentIsNull && (value.startDate === undefined || value.endDate === undefined)) return;
    const start = value.startDate ?? null;
    const end = value.endDate ?? null;
    if ((start === null) === (end === null)) return;
    const missing =
      start === null ? THEME_REFUSALS.startDateWithEnd : THEME_REFUSALS.endDateWithStart;
    ctx.addIssue({ code: 'custom', message: missing.message, path: [missing.field] });
  };
}

/**
 * `POST /admin/themes` → an unpublished theme. The address, the name and the introduction are
 * required (owner decision 2026-10-19); the period is both dates or neither (#409, ADR-0230 — a
 * theme with no period, absent or null). And the admin on screen (`expectedAccountId`, ADR-0092 —
 * every admin write on a theme names it: the bodiless ones with `expectedAccountBodySchema`, the
 * market's removal in its query).
 */
export const createThemeBodySchema = z
  .object({ ...themeFields, expectedAccountId: expectedAccountIdSchema })
  .refine(periodInOrder, PERIOD_ORDER)
  .superRefine(periodHalvesTogether(true))
  .meta({ id: 'CreateThemeBody' });
export type CreateThemeBody = z.infer<typeof createThemeBodySchema>;

/**
 * `PATCH /admin/themes/:id`: any of the fields, at any time — before, during or after the period,
 * published or not — except the slug once the theme has been published (the service refuses it
 * naming `slug`; the same slug again is no change). A period half is checked against the other
 * half as stored, naming the half the body sent. Null clears a half (#409): both nulls make a
 * theme with no period, and a period that would keep one half alone is refused naming the
 * missing one. At least one field beside the account.
 */
export const updateThemeBodySchema = z
  .object(themeFields)
  .partial()
  .extend({ expectedAccountId: expectedAccountIdSchema })
  .refine(namesAFieldBesideAccount, 'at least one field is required')
  .refine(periodInOrder, PERIOD_ORDER)
  .superRefine(periodHalvesTogether(false))
  .meta({ id: 'UpdateThemeBody' });
export type UpdateThemeBody = z.infer<typeof updateThemeBodySchema>;

/**
 * `POST /admin/themes/:id/markets`: the market to put in the theme, in any status (a DRAFT or
 * REVIEW one too: it shows once it is public), lower-cased on the way in like every
 * request-supplied uuid.
 */
export const linkThemeMarketBodySchema = z
  .object({ marketId: uuidSchema, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'LinkThemeMarketBody' });
export type LinkThemeMarketBody = z.infer<typeof linkThemeMarketBodySchema>;

const themeNoticeFields = {
  title: z.string().trim().min(1).max(THEME_NOTICE_TITLE_MAX),
  /** Plain text, its web addresses linked on the page; line breaks inside kept, the ends trimmed. */
  body: z.string().trim().min(1).max(THEME_NOTICE_BODY_MAX),
};

/** `POST /admin/themes/:id/notices`: a notice the page shows at once (once the theme is public). */
export const createThemeNoticeBodySchema = z
  .object({ ...themeNoticeFields, expectedAccountId: expectedAccountIdSchema })
  .meta({ id: 'CreateThemeNoticeBody' });
export type CreateThemeNoticeBody = z.infer<typeof createThemeNoticeBodySchema>;

/** `PATCH /admin/themes/:id/notices/:noticeId`: the title, the body or both, and the account. */
export const updateThemeNoticeBodySchema = z
  .object(themeNoticeFields)
  .partial()
  .extend({ expectedAccountId: expectedAccountIdSchema })
  .refine(namesAFieldBesideAccount, 'at least one field is required')
  .meta({ id: 'UpdateThemeNoticeBody' });
export type UpdateThemeNoticeBody = z.infer<typeof updateThemeNoticeBodySchema>;

const adminThemeSummaryFields = {
  ...themeSummaryFields,
  /** When the theme was last made public; null while it is not (never published, or unpublished). */
  publishedAt: z.iso.datetime().nullable(),
  /** When it was first made public, kept through an unpublish: the slug is fixed from then. */
  firstPublishedAt: z.iso.datetime().nullable(),
  /**
   * Its place in the recommended order (추천 주제 순서, #409), 1 first; null when it is not in it.
   * In the order is not shown: `GET /featured-themes` leaves out an unpublished theme and one with
   * no public market.
   */
  featuredPosition: z.number().int().min(1).nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

/** A row of the admin's list (`GET /admin/themes`): every theme, published or not. */
export const adminThemeSummarySchema = z
  .object(adminThemeSummaryFields)
  .meta({ id: 'AdminThemeSummary' });
export type AdminThemeSummary = z.infer<typeof adminThemeSummarySchema>;

/**
 * A notice as the admin sees it: hidden ones too, and who wrote it (`AdminAccountActor`, the
 * nickname read with the answer). A hidden notice is off the public page and kept: a notice is
 * hidden and shown again, never deleted, as the theme itself is unpublished and never deleted.
 */
export const adminThemeNoticeSchema = themeNoticeSchema
  .extend({
    hiddenAt: z.iso.datetime().nullable(),
    createdBy: adminAccountActorSchema,
  })
  .meta({ id: 'AdminThemeNotice' });
export type AdminThemeNotice = z.infer<typeof adminThemeNoticeSchema>;

/**
 * One theme for the admin (`GET /admin/themes/:id` and the answer of every theme write but the
 * market links): the list row, the introduction, who made it and every notice, newest first.
 */
export const adminThemeSchema = z
  .object({
    ...adminThemeSummaryFields,
    intro: z.string(),
    createdBy: adminAccountActorSchema,
    notices: z.array(adminThemeNoticeSchema),
  })
  .meta({ id: 'AdminTheme' });
export type AdminTheme = z.infer<typeof adminThemeSchema>;

/**
 * One market of a theme for the admin (`GET /admin/themes/:id/markets` and the answer of a link
 * or an unlink): the list row every screen draws, in any status, and who linked it when — the
 * actor and the time, all that is recorded (as `AdminRelatedMarket`, ADR-0068).
 */
export const adminThemeMarketSchema = marketSummarySchema
  .extend({
    linkedBy: adminAccountActorSchema,
    linkedAt: z.iso.datetime(),
    /** How many themes the market is in, this one included, published or not (#409). */
    themeCount: z.number().int().min(1),
    /**
     * The market's representative theme as an admin set it (대표 주제, #409) — this theme or
     * another — with who set it and when; null while none is set. A market in one theme alone
     * has that theme for its representative without one (`representativeThemeId`).
     */
    representative: z
      .object({
        themeId: z.uuid(),
        themeName: z.string(),
        setBy: adminAccountActorSchema,
        setAt: z.iso.datetime(),
      })
      .nullable(),
  })
  .meta({ id: 'AdminThemeMarket' });
export type AdminThemeMarket = z.infer<typeof adminThemeMarketSchema>;

// ---- 대표 주제 and 추천 주제 순서 (#409, ADR-0230) ---------------------------------------------

/**
 * A market's representative theme (대표 주제, M15-D3: a market may be in several themes and has
 * one representative theme; the card and the path show it, #445): the theme an admin set, else
 * the market's one theme when it is in exactly one, else none — a market in several themes with
 * none set has no representative until an admin sets one (ADR-0230 I-4). `links` are the market's
 * `theme_markets` rows, to themes published or not (ADR-0230 I-10); at most one is set
 * (`theme_markets_representative_unique`).
 */
export function representativeThemeId(
  links: readonly { themeId: string; representative: boolean }[],
): string | null {
  const set = links.find((link) => link.representative);
  if (set) return set.themeId;
  return links.length === 1 ? links[0]!.themeId : null;
}

/**
 * How many themes one write of the recommended order may name: a bound on the request, not a
 * product rule — the plan and the owner set no number of recommended themes (ADR-0230 I-6), and
 * how many the home shows is #445's.
 */
export const FEATURED_THEMES_MAX = 50;

const featuredThemeIdsSchema = z
  .array(uuidSchema)
  .max(FEATURED_THEMES_MAX)
  .refine((ids) => new Set(ids).size === ids.length, 'ids must not repeat');

/**
 * `PUT /admin/themes/featured`: the whole recommended order, first to last (empty clears it) —
 * any theme, published or not; the public answer shows the published ones with a public market
 * (ADR-0230 I-5). `expectedThemeIds` is the order the screen read: when the stored one is no
 * longer it, the write is refused naming it (`THEME_REFUSALS.featuredOrderChanged`), so one
 * admin never undoes another's change unseen. One admin, no reason (ADR-0069 decision 4,
 * ADR-0230 I-3), recorded before and after (`theme_featured_order`).
 */
export const updateFeaturedThemesBodySchema = z
  .object({
    themeIds: featuredThemeIdsSchema,
    expectedThemeIds: featuredThemeIdsSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .meta({ id: 'UpdateFeaturedThemesBody' });
export type UpdateFeaturedThemesBody = z.infer<typeof updateFeaturedThemesBodySchema>;

/**
 * A theme in the recommended order as the admin sees it (`GET /admin/themes/featured` and the
 * answer of its write): the list row and how many of its markets are public, so the screen can
 * say which of them the public answer leaves out (unpublished, or no public market).
 */
export const adminFeaturedThemeSchema = adminThemeSummarySchema
  .extend({
    /** Its markets the public pages show (neither DRAFT nor REVIEW, `isPublicMarket`). */
    publicMarketCount: z.number().int().min(0),
  })
  .meta({ id: 'AdminFeaturedTheme' });
export type AdminFeaturedTheme = z.infer<typeof adminFeaturedThemeSchema>;

/**
 * Whether `GET /featured-themes` shows a theme of the recommended order: published, and with a
 * public market in it — the publish's own rule (owner decisions 2026-10-19), read again at every
 * answer, since a published theme may lose its markets (ADR-0230 I-5).
 */
export function featuredThemeShown(
  theme: Pick<AdminFeaturedTheme, 'publishedAt' | 'publicMarketCount'>,
): boolean {
  return theme.publishedAt !== null && theme.publicMarketCount > 0;
}
