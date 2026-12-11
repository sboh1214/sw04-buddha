import { over, ratio } from './color-math';

/**
 * The contrast pairs every design is held to (#396, ADR-0217; AC 6 대비 AA, PLAN 11.2), in one
 * place so that contrast.test.ts measures them and designs.test.ts proves each M15-D35 adjustment
 * is the nearest lightness that passes them. A pair names its `subject` — the colour of the pair a
 * failing check moves (the text, the fill, the stroke; never the ground it sits on) — and measures
 * itself through `colour`, the opaque `#rrggbb` a token paints in one design and mode (an `rgba`
 * token painted over the page, as the browser does).
 *
 * The thresholds are the ones theme/system.ts has always quoted: WCAG 1.4.3's 4.5:1 for text —
 * every label here is 16px or smaller — and 1.4.11's 3:1 for a control's boundary, a focus ring and
 * a fill that must not dissolve into the page. What is deliberately NOT a pair: the alpha card and
 * divider strokes (`border.*`, a card is not a control — 1.4.11 asks nothing of it), the card's two
 * row bars (`row.*`, redundant with the number beside them), and Chakra's own status tokens
 * (`fg.error` and the like), which no design sets.
 */

/** WCAG 1.4.3 for text: every label in the app is at most 16px. */
export const TEXT_MIN = 4.5;

/** WCAG 1.4.11 for a graphical object that is not text — a control's boundary, a focus ring. */
export const GRAPHIC_MIN = 3;

/** `_hover` on the solid button recipe is `colorPalette.solid/90` over whatever is behind it. */
export const HOVER_ALPHA = 0.9;

/** The palettes a design sets, each with Chakra's eight keys. */
export const DESIGN_PALETTES = ['brand', 'yes', 'no'] as const;

/** The palettes painted `variant="solid"`: the design's three and the 마감 임박 badge's orange. */
const SOLID_PALETTES = [...DESIGN_PALETTES, 'orange'] as const;

/**
 * The grounds body text is drawn on: the page, its layers, a card, the search field's ground, the
 * hover wash of a nav row and the header. `fg.muted` is the app's most used colour (500-odd uses).
 */
const TEXT_GROUNDS = [
  'bg',
  'bg.subtle',
  'bg.muted',
  'bg.panel',
  'surface.card',
  'surface.input',
  'surface.hover',
  'surface.header',
] as const;

/**
 * The tints body text is drawn on too: brand's (the header's balance chip, whose 잔액 is
 * `fg.muted`, and MY's chosen charge package) and an alert's of each status — `info`, `success`,
 * the yellow `warning` (ADR-0070) and `error` — since an alert may hold a DataList, whose labels
 * are `fg.muted` (the market detail's status notice). Chakra's tints are no design's, but the text
 * on them is.
 */
const TINTED_TEXT_GROUNDS = [
  'brand.subtle',
  'blue.subtle',
  'green.subtle',
  'yellow.subtle',
  'red.subtle',
] as const;

/** Where a palette's `fg` is text: outline and ghost controls, links, and its own subtle fills. */
const paletteTextGrounds = (palette: string) => [
  'bg',
  'bg.panel',
  'surface.card',
  'bg.subtle',
  `${palette}.subtle`,
  `${palette}.muted`,
];

/**
 * Where a solid fill sits: the page, a panel or a card (the login form, a dialog, the order panel)
 * and the header's ground (its 회원가입, the 매수 bar's YES·NO). `/90` lets the ground show through,
 * so the hovered label is measured over each.
 */
const SOLID_GROUNDS = ['bg', 'bg.panel', 'surface.card', 'surface.header'] as const;

/** Where an outline control's stroke sits: the page, a panel, a card. */
const BORDER_GROUNDS = ['bg', 'bg.panel', 'surface.card'] as const;

/** Where a focus ring is drawn: those, a page layer, and flush inside the search field. */
const RING_GROUNDS = ['bg', 'bg.subtle', 'bg.panel', 'surface.card', 'surface.input'] as const;

/** A warning line (`fg.warning`, #66 ADR-0140 결정 2-23): the order panel, its sheet, the page. */
const WARNING_GROUNDS = ['bg', 'bg.panel', 'bg.subtle', 'surface.card'] as const;

/** A post's text colours (#46, ADR-0073): the post page's body, and a card that may hold one. */
const POST_GROUNDS = ['bg', 'bg.subtle', 'surface.card'] as const;

export interface ContrastCheck {
  /** The token the check measures: the one M15-D35 moves when the pair fails. */
  subject: string;
  /** `brand.fg on bg.panel`: with the design and mode, the one line a failure needs. */
  label: string;
  min: number;
  measure: (colour: (token: string) => string) => number;
}

const on = (subject: string, ground: string, min: number): ContrastCheck => ({
  subject,
  label: `${subject} on ${ground}`,
  min,
  measure: (colour) => ratio(colour(subject), colour(ground)),
});

export interface CheckOptions {
  /** How opaque nav.tsx rests the header's inactive category items (`CATEGORY_ITEM_OPACITY`). */
  categoryOpacity: number;
  /** The post text colour names (`POST_TEXT_COLORS`). */
  postTextColors: readonly string[];
}

/** Every pair one design is measured on in one mode. */
export function contrastChecks({ categoryOpacity, postTextColors }: CheckOptions): ContrastCheck[] {
  return [
    // Body text on the grounds and on the tints, and the header's dimmed category items (Kalshi's,
    // ADR-0041) on the header's ground, the only place nav.tsx draws them.
    ...['fg', 'fg.muted'].flatMap((text) =>
      [...TEXT_GROUNDS, ...TINTED_TEXT_GROUNDS].map((ground) => on(text, ground, TEXT_MIN)),
    ),
    {
      subject: 'fg',
      label: `fg at ${String(categoryOpacity)} on surface.header`,
      min: TEXT_MIN,
      measure: (colour) =>
        ratio(
          over(colour('fg'), colour('surface.header'), categoryOpacity),
          colour('surface.header'),
        ),
    },
    ...DESIGN_PALETTES.flatMap((palette) =>
      paletteTextGrounds(palette).map((ground) => on(`${palette}.fg`, ground, TEXT_MIN)),
    ),
    // The label a solid fill carries — YES/NO, 매수/매도, 마감 임박 — at rest and hovered, and the
    // fill against each ground it sits on. The button and badge recipes pair `solid` with
    // `contrast`.
    ...SOLID_PALETTES.flatMap((palette) => [
      {
        subject: `${palette}.solid`,
        label: `${palette}.contrast on ${palette}.solid`,
        min: TEXT_MIN,
        measure: (colour: (token: string) => string) =>
          ratio(colour(`${palette}.contrast`), colour(`${palette}.solid`)),
      },
      ...SOLID_GROUNDS.map((ground) => on(`${palette}.solid`, ground, GRAPHIC_MIN)),
    ]),
    ...DESIGN_PALETTES.flatMap((palette) =>
      SOLID_GROUNDS.map((ground) => ({
        subject: `${palette}.solid`,
        label: `${palette}.contrast on ${palette}.solid/90 over ${ground}`,
        min: TEXT_MIN,
        measure: (colour: (token: string) => string) =>
          ratio(
            colour(`${palette}.contrast`),
            over(colour(`${palette}.solid`), colour(ground), HOVER_ALPHA),
          ),
      })),
    ),
    ...DESIGN_PALETTES.flatMap((palette) => [
      ...BORDER_GROUNDS.map((ground) => on(`${palette}.border`, ground, GRAPHIC_MIN)),
      ...RING_GROUNDS.map((ground) => on(`${palette}.focusRing`, ground, GRAPHIC_MIN)),
    ]),
    ...WARNING_GROUNDS.map((ground) => on('fg.warning', ground, TEXT_MIN)),
    ...postTextColors.flatMap((name) =>
      POST_GROUNDS.map((ground) => on(`postText.${name}`, ground, TEXT_MIN)),
    ),
    // Every 주의 안내 is yellow (ADR-0070): its words, a toast's label, the 다시 시도 button's
    // stroke and ring on the notice, and that toast button's black/50 stroke on the fill.
    on('yellow.fg', 'yellow.subtle', TEXT_MIN),
    on('yellow.contrast', 'yellow.solid', TEXT_MIN),
    on('yellow.border', 'yellow.subtle', GRAPHIC_MIN),
    on('yellow.focusRing', 'yellow.subtle', GRAPHIC_MIN),
    {
      subject: 'yellow.solid',
      label: 'black/50 stroke on yellow.solid',
      min: GRAPHIC_MIN,
      measure: (colour) =>
        ratio(over('#000000', colour('yellow.solid'), 0.5), colour('yellow.solid')),
    },
  ];
}

/** `label 3.74:1 < 4.5:1` for each check below its threshold. */
export function shortfalls(
  checks: readonly ContrastCheck[],
  colour: (token: string) => string,
  prefix = '',
): string[] {
  return checks.flatMap((check) => {
    const value = check.measure(colour);
    return value >= check.min
      ? []
      : [`${prefix}${check.label}: ${value.toFixed(2)}:1 < ${String(check.min)}:1`];
  });
}
