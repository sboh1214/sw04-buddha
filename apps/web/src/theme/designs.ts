/**
 * 디자인 층 (#396, ADR-0217; N07 §10.1, M15-Q10, M15-D35): the colours, card shape and fonts of a
 * screen, apart from what the screen says and does. Every screen reads semantic tokens — `bg`,
 * `fg.muted`, `brand.solid`, `yes.fg`, the `card` radius — and a design is one set of values for
 * them. theme/system.ts turns the three sets below into those tokens; nothing else reads them.
 *
 * - `current` — the look before M15 (ADR-0041's Kalshi-derived theme), value for value: the
 *   colours are today's references and literals, and designs.test.ts holds every one of them to
 *   the colour it painted before this layer existed.
 * - `clean` — the mockup's 클린 (docs/plan/07-beta-operations/buddha-ui.html), the members'
 *   design: M15-Q10 '시안 clean을 기본 디자인으로'.
 * - `dolmaeng` — the mockup's 돌맹, a candidate an admin can preview.
 *
 * Members get `DEFAULT_DESIGN` and nothing else: the other two are drawn only where an element
 * carries `data-design` — the root, which an admin's preview sets (lib/design-preview.ts), or a
 * part of a page. Light and dark are a second, independent axis (MY's dark-mode switch, the header
 * button): each design has both.
 *
 * How clean and 돌맹 are made from the mockup (designs.test.ts derives each value by these rules
 * from design-sources.ts and fails on any other):
 *
 * - The page `bg` is the mockup's `--bg`; `bg.subtle`, `surface.hover` and `surface.input` its
 *   `--soft`; `bg.muted` its `--tag`; `bg.panel` and `surface.card` its `--card`; `surface.header`
 *   its `--head`. Every `border.*` is its `--line`, `border.emphasized` (a hovered card) that line
 *   with 30% of `--sub` mixed in. `fg` is `--ink`, `fg.muted` `--sub`.
 * - A palette (`brand` from `--acc`, `yes` from `--yes`, `no` from `--no`) takes the main colour
 *   as `solid`, `fg`, `border` and `focusRing`, the mockup's label colour (`--acc-ink`; white on
 *   `.go`) as `contrast`, its `-bg`/`-soft` tint as `subtle`, its `-line` as `emphasized` (brand
 *   has no line: its tint with 25% of `--acc`, which is how far the yes and no lines sit), and
 *   `muted` halfway between `subtle` and `emphasized`.
 * - The card's two row bars are the YES and NO strokes (`yes.border`, `no.border`) — the mockup's
 *   card is YES in `--yes` and NO in `--no` — and `firstTint` the YES one at 12%.
 * - Dark: the grounds are `DARK_BASE` (a reading — the mockup is light only), the accents the
 *   mockup's own, a palette's `subtle` the accent at 16% over the dark card and `emphasized` at
 *   40%.
 * - M15-D35: a colour that fails one of its pairs in theme/design-checks.ts moves to the nearest
 *   HSL lightness that passes all of them (theme/color-math.ts). The grounds never move; the
 *   text, fill or stroke on them does. ADR-0217 lists every move.
 * - Card shape: `--r` is the `card` radius and Chakra's `l3` (its Card, dialogs, alerts), `--r-sm`
 *   the `row` and `icon` radii and Chakra's `l2` (buttons, fields, badges), `--r-pill` the `pill`
 *   radius, `--bw` the card's stroke width and `--shadow` its shadow, `var(--line)` in it read as
 *   the mode's line, and `--btn-shadow` the shadow under a filled button (the mockup's `.btn` and
 *   `.go`). The mockup's `--font` is both fonts, with the bundled Pretendard's family name
 *   (`Pretendard Variable`, app/layout.tsx) before its own `Pretendard`.
 */

export const DESIGNS = ['current', 'clean', 'dolmaeng'] as const;
export type Design = (typeof DESIGNS)[number];

/** The members' design (M15-Q10: 시안 clean을 기본 디자인으로). */
export const DEFAULT_DESIGN: Design = 'clean';

/** The attribute that draws a design other than the default on an element and what it holds. */
export const DESIGN_ATTRIBUTE = 'data-design';

export type ColorMode = 'light' | 'dark';
export const COLOR_MODES: readonly ColorMode[] = ['light', 'dark'];

/** The colour tokens a design sets, in the dotted names screens use (`bg` is `bg.DEFAULT`). */
export const DESIGN_COLOR_TOKENS = [
  'bg',
  'bg.subtle',
  'bg.muted',
  'bg.panel',
  'fg',
  'fg.muted',
  'border',
  'border.subtle',
  'border.muted',
  'border.emphasized',
  'surface.card',
  'surface.hover',
  'surface.input',
  'surface.header',
  'row.first',
  'row.firstTint',
  'row.second',
  ...(['brand', 'yes', 'no'] as const).flatMap(
    (palette) =>
      [
        `${palette}.solid`,
        `${palette}.contrast`,
        `${palette}.fg`,
        `${palette}.muted`,
        `${palette}.subtle`,
        `${palette}.emphasized`,
        `${palette}.focusRing`,
        `${palette}.border`,
      ] as const,
  ),
] as const;
export type DesignColorToken = (typeof DESIGN_COLOR_TOKENS)[number];

/** The radii a design sets: the app's four (ADR-0041) and Chakra's `l2`/`l3`. */
export const DESIGN_RADII = ['icon', 'row', 'card', 'pill', 'l2', 'l3'] as const;
export type DesignRadius = (typeof DESIGN_RADII)[number];

export interface DesignSet {
  /** Each colour token, per mode: `#rrggbb`, `rgba(…)`, `white`/`black`, or a `{colors.…}` step. */
  colors: Readonly<Record<ColorMode, Readonly<Record<DesignColorToken, string>>>>;
  radii: Readonly<Record<DesignRadius, string>>;
  /** The stroke of a card: the app's tiles and Chakra's outline Card. */
  borderWidths: Readonly<{ card: string }>;
  /**
   * The shadow under a card, per mode (it is drawn in the mode's line colour), and under a filled
   * (`solid`) button — the mockup's `--btn-shadow`, the same in both modes.
   */
  shadows: Readonly<{ card: Readonly<Record<ColorMode, string>>; button: string }>;
  fonts: Readonly<{ body: readonly string[]; heading: readonly string[] }>;
}

/** Pretendard Variable is loaded via the CSS import in app/layout.tsx (ADR-0041). */
const CURRENT_FONT = [
  'Pretendard Variable',
  'Pretendard',
  '-apple-system',
  'BlinkMacSystemFont',
  'system-ui',
  'Roboto',
  'Helvetica Neue',
  'Segoe UI',
  'Apple SD Gothic Neo',
  'Noto Sans KR',
  'Malgun Gothic',
  'sans-serif',
];

/**
 * The mockup's `--font`, with the bundled Pretendard's family name before the one it writes. It
 * loads nothing: an Apple system font where there is one, the bundled Pretendard everywhere else.
 * `BlinkMacSystemFont` is Chromium's name for the Mac system font, which only WebKit and Firefox
 * know as `-apple-system`: without it Chromium on a Mac draws Latin text and digits in Apple SD
 * Gothic Neo, whose digits are proportional with no `tnum`, so the body's `tabular-nums` (and
 * RollingNumber's fixed digit cells) would do nothing there. Other platforms ignore both names.
 */
const MOCKUP_FONT = [
  '-apple-system',
  'BlinkMacSystemFont',
  'Apple SD Gothic Neo',
  'Pretendard Variable',
  'Pretendard',
  'Noto Sans KR',
  'sans-serif',
];

/**
 * The look before M15, as theme/system.ts wrote it (ADR-0041 and the notes there): Kalshi's
 * surfaces and alpha strokes, the brand green, teal for YES and red for NO, Chakra's `fg` and
 * `fg.muted`. Its YES focus ring is teal.500, 2.49:1 on white — a miss contrast.test.ts lists
 * rather than mends, since this set must paint what it painted.
 */
const CURRENT: DesignSet = {
  colors: {
    light: {
      bg: '#ffffff',
      'bg.subtle': '#f7f7f7',
      'bg.muted': '{colors.gray.100}',
      'bg.panel': '#ffffff',
      fg: '{colors.black}',
      'fg.muted': '{colors.gray.600}',
      border: 'rgba(0, 0, 0, 0.10)',
      'border.subtle': 'rgba(0, 0, 0, 0.06)',
      'border.muted': 'rgba(0, 0, 0, 0.10)',
      'border.emphasized': 'rgba(0, 0, 0, 0.20)',
      'surface.card': 'rgba(128, 128, 128, 0.02)',
      'surface.hover': 'rgba(0, 0, 0, 0.03)',
      'surface.input': 'rgba(0, 0, 0, 0.07)',
      'surface.header': '#ffffff',
      'row.first': '#0ac285',
      'row.firstTint': 'rgba(10, 194, 133, 0.12)',
      'row.second': '#265cff',
      'brand.solid': '{colors.brand.700}',
      'brand.contrast': 'white',
      'brand.fg': '{colors.brand.700}',
      'brand.muted': '{colors.brand.100}',
      'brand.subtle': '{colors.brand.50}',
      'brand.emphasized': '{colors.brand.200}',
      'brand.focusRing': '{colors.brand.700}',
      'brand.border': '{colors.brand.600}',
      'yes.solid': '{colors.teal.700}',
      'yes.contrast': 'white',
      'yes.fg': '{colors.teal.700}',
      'yes.muted': '{colors.teal.100}',
      'yes.subtle': '{colors.teal.50}',
      'yes.emphasized': '{colors.teal.200}',
      'yes.focusRing': '{colors.teal.500}',
      'yes.border': '{colors.teal.600}',
      'no.solid': '{colors.red.700}',
      'no.contrast': 'white',
      'no.fg': '{colors.red.700}',
      'no.muted': '{colors.red.100}',
      'no.subtle': '{colors.red.50}',
      'no.emphasized': '{colors.red.200}',
      'no.focusRing': '{colors.red.500}',
      'no.border': '{colors.red.600}',
    },
    dark: {
      bg: '#0a0c0f',
      'bg.subtle': '#13161a',
      'bg.muted': '#1b2029',
      'bg.panel': '#13161a',
      fg: '{colors.gray.50}',
      'fg.muted': '{colors.gray.400}',
      border: 'rgba(255, 255, 255, 0.14)',
      'border.subtle': 'rgba(255, 255, 255, 0.08)',
      'border.muted': 'rgba(255, 255, 255, 0.14)',
      'border.emphasized': 'rgba(255, 255, 255, 0.25)',
      'surface.card': 'rgba(255, 255, 255, 0.02)',
      'surface.hover': 'rgba(255, 255, 255, 0.05)',
      'surface.input': 'rgba(255, 255, 255, 0.12)',
      'surface.header': '#0a0c0f',
      'row.first': '#28cc95',
      'row.firstTint': 'rgba(40, 204, 149, 0.12)',
      'row.second': '#408fff',
      'brand.solid': '{colors.brand.400}',
      'brand.contrast': 'black',
      'brand.fg': '{colors.brand.300}',
      'brand.muted': '{colors.brand.900}',
      'brand.subtle': '{colors.brand.950}',
      'brand.emphasized': '{colors.brand.800}',
      'brand.focusRing': '{colors.brand.400}',
      'brand.border': '{colors.brand.400}',
      'yes.solid': '{colors.teal.400}',
      'yes.contrast': 'black',
      'yes.fg': '{colors.teal.300}',
      'yes.muted': '{colors.teal.900}',
      'yes.subtle': '{colors.teal.950}',
      'yes.emphasized': '{colors.teal.800}',
      'yes.focusRing': '{colors.teal.400}',
      'yes.border': '{colors.teal.400}',
      'no.solid': '{colors.red.400}',
      'no.contrast': 'black',
      'no.fg': '{colors.red.300}',
      'no.muted': '{colors.red.900}',
      'no.subtle': '{colors.red.950}',
      'no.emphasized': '{colors.red.800}',
      'no.focusRing': '{colors.red.400}',
      'no.border': '{colors.red.400}',
    },
  },
  radii: {
    icon: '6px',
    row: '8px',
    card: '16px',
    pill: '100px',
    l2: '{radii.sm}',
    l3: '{radii.md}',
  },
  borderWidths: { card: '1px' },
  shadows: { card: { light: 'none', dark: 'none' }, button: 'none' },
  fonts: { body: CURRENT_FONT, heading: CURRENT_FONT },
};

/** The mockup's 클린 (M15-Q10's choice). Values the M15-D35 search moved: ADR-0217 결정 7. */
const CLEAN: DesignSet = {
  colors: {
    light: {
      bg: '#f4f6f8',
      'bg.subtle': '#f0f3f6',
      'bg.muted': '#eef1f5',
      'bg.panel': '#ffffff',
      fg: '#17191c',
      'fg.muted': '#60697d',
      border: '#e3e7ec',
      'border.subtle': '#e3e7ec',
      'border.muted': '#e3e7ec',
      'border.emphasized': '#bdc3cd',
      'surface.card': '#ffffff',
      'surface.hover': '#f0f3f6',
      'surface.input': '#f0f3f6',
      'surface.header': '#ffffff',
      'row.first': '#1b64da',
      'row.firstTint': 'rgba(27, 100, 218, 0.12)',
      'row.second': '#e5484d',
      'brand.solid': '#0a63e3',
      'brand.contrast': '#ffffff',
      'brand.fg': '#095dd6',
      'brand.muted': '#d1e3fd',
      'brand.subtle': '#e8f1fe',
      'brand.emphasized': '#bad5fc',
      'brand.focusRing': '#3182f6',
      'brand.border': '#3182f6',
      'yes.solid': '#1b63d9',
      'yes.contrast': '#ffffff',
      'yes.fg': '#195ece',
      'yes.muted': '#d2e2fb',
      'yes.subtle': '#e8f1fe',
      'yes.emphasized': '#bbd3f8',
      'yes.focusRing': '#1b64da',
      'yes.border': '#1b64da',
      'no.solid': '#d91f25',
      'no.contrast': '#ffffff',
      'no.fg': '#c21c21',
      'no.muted': '#f9d7d8',
      'no.subtle': '#fdecec',
      'no.emphasized': '#f5c2c4',
      'no.focusRing': '#e5484d',
      'no.border': '#e5484d',
    },
    dark: {
      bg: '#0f1216',
      'bg.subtle': '#22272e',
      'bg.muted': '#262c34',
      'bg.panel': '#1a1e24',
      fg: '#eceff3',
      'fg.muted': '#9aa4b2',
      border: '#2e353e',
      'border.subtle': '#2e353e',
      'border.muted': '#2e353e',
      'border.emphasized': '#4e5661',
      'surface.card': '#1a1e24',
      'surface.hover': '#22272e',
      'surface.input': '#22272e',
      'surface.header': '#1a1e24',
      'row.first': '#1b64da',
      'row.firstTint': 'rgba(27, 100, 218, 0.12)',
      'row.second': '#e5484d',
      'brand.solid': '#1470f5',
      'brand.contrast': '#ffffff',
      'brand.fg': '#69a4f8',
      'brand.muted': '#213a5f',
      'brand.subtle': '#1e2e46',
      'brand.emphasized': '#234678',
      'brand.focusRing': '#3182f6',
      'brand.border': '#3182f6',
      'yes.solid': '#1b64da',
      'yes.contrast': '#ffffff',
      'yes.fg': '#679aec',
      'yes.muted': '#1a3257',
      'yes.subtle': '#1a2941',
      'yes.emphasized': '#1a3a6d',
      'yes.focusRing': '#1f6ae3',
      'yes.border': '#1b64da',
      'no.solid': '#e12f35',
      'no.contrast': '#ffffff',
      'no.fg': '#ed7d81',
      'no.muted': '#532a30',
      'no.subtle': '#3a252b',
      'no.emphasized': '#6b2f34',
      'no.focusRing': '#e5484d',
      'no.border': '#e5484d',
    },
  },
  radii: { icon: '7px', row: '7px', card: '10px', pill: '7px', l2: '7px', l3: '10px' },
  borderWidths: { card: '1px' },
  shadows: { card: { light: 'none', dark: 'none' }, button: 'none' },
  fonts: { body: MOCKUP_FONT, heading: MOCKUP_FONT },
};

/** The mockup's 돌맹, a candidate for the admin's preview. Moved values: ADR-0217 결정 7. */
const DOLMAENG: DesignSet = {
  colors: {
    light: {
      bg: '#fff8ec',
      'bg.subtle': '#fff1d6',
      'bg.muted': '#fff1d6',
      'bg.panel': '#ffffff',
      fg: '#201b15',
      'fg.muted': '#746755',
      border: '#f0dfbc',
      'border.subtle': '#f0dfbc',
      'border.muted': '#f0dfbc',
      'border.emphasized': '#d3c2a3',
      'surface.card': '#ffffff',
      'surface.hover': '#fff1d6',
      'surface.input': '#fff1d6',
      'surface.header': '#ffffff',
      'row.first': '#1f9a63',
      'row.firstTint': 'rgba(31, 154, 99, 0.12)',
      'row.second': '#e0504e',
      'brand.solid': '#a75214',
      'brand.contrast': '#ffffff',
      'brand.fg': '#a04e13',
      'brand.muted': '#fcddbf',
      'brand.subtle': '#ffe9d2',
      'brand.emphasized': '#f9d0ac',
      'brand.focusRing': '#de6c1a',
      'brand.border': '#e46f1b',
      'yes.solid': '#18774d',
      'yes.contrast': '#ffffff',
      'yes.fg': '#17734a',
      'yes.muted': '#c3ecd6',
      'yes.subtle': '#ddf5e8',
      'yes.emphasized': '#a9e3c4',
      'yes.focusRing': '#1f9a63',
      'yes.border': '#1f9a63',
      'no.solid': '#d42825',
      'no.contrast': '#ffffff',
      'no.fg': '#b72220',
      'no.muted': '#facecc',
      'no.subtle': '#ffe3e1',
      'no.emphasized': '#f5b8b6',
      'no.focusRing': '#e0504e',
      'no.border': '#e0504e',
    },
    dark: {
      bg: '#16120d',
      'bg.subtle': '#2a231b',
      'bg.muted': '#2a231b',
      'bg.panel': '#211b15',
      fg: '#f5ecdd',
      'fg.muted': '#b8a890',
      border: '#3a3128',
      'border.subtle': '#3a3128',
      'border.muted': '#3a3128',
      'border.emphasized': '#605547',
      'surface.card': '#211b15',
      'surface.hover': '#2a231b',
      'surface.input': '#2a231b',
      'surface.header': '#211b15',
      'row.first': '#1f9a63',
      'row.firstTint': 'rgba(31, 154, 99, 0.12)',
      'row.second': '#e0504e',
      'brand.solid': '#bc5b16',
      'brand.contrast': '#ffffff',
      'brand.fg': '#ec975a',
      'brand.muted': '#593920',
      'brand.subtle': '#412c1b',
      'brand.emphasized': '#714524',
      'brand.focusRing': '#e8833a',
      'brand.border': '#e8833a',
      'yes.solid': '#1b8757',
      'yes.contrast': '#ffffff',
      'yes.fg': '#25b876',
      'yes.muted': '#213f2b',
      'yes.subtle': '#212f21',
      'yes.emphasized': '#204e34',
      'yes.focusRing': '#1f9a63',
      'yes.border': '#1f9a63',
      'no.solid': '#dc3836',
      'no.contrast': '#ffffff',
      'no.fg': '#e98280',
      'no.muted': '#572a25',
      'no.subtle': '#40231e',
      'no.emphasized': '#6d302c',
      'no.focusRing': '#e0504e',
      'no.border': '#e0504e',
    },
  },
  radii: { icon: '14px', row: '14px', card: '24px', pill: '99px', l2: '14px', l3: '24px' },
  borderWidths: { card: '3px' },
  shadows: {
    card: { light: '0 5px 0 #f0dfbc', dark: '0 5px 0 #3a3128' },
    button: '0 4px 0 rgba(0,0,0,.14)',
  },
  fonts: { body: MOCKUP_FONT, heading: MOCKUP_FONT },
};

export const DESIGN_SETS: Readonly<Record<Design, DesignSet>> = {
  current: CURRENT,
  clean: CLEAN,
  dolmaeng: DOLMAENG,
};

/** A value that is one of `DESIGNS`, and so safe to put on `data-design`. */
export function isDesign(value: unknown): value is Design {
  return typeof value === 'string' && (DESIGNS as readonly string[]).includes(value);
}

/**
 * The Chakra conditions a design is drawn under, `_design<Name>` and `_design<Name>Dark`. Each
 * matches the root when it carries the attribute (`:root[…]`, more specific than Chakra's own
 * `:root`/`.light`/`.dark`, so it wins there) and any element below the root that carries it; the
 * dark one adds the `dark` class next-themes puts on the root, one step more specific again. So a
 * part of a page can show another design than its root, in either mode.
 */
export function designConditions(): Record<string, string> {
  return Object.fromEntries(
    DESIGNS.flatMap((design) => {
      const name = conditionName(design);
      const attribute = `[${DESIGN_ATTRIBUTE}=${design}]`;
      return [
        [name, `:root${attribute}, ${attribute}`],
        [`${name}Dark`, `:root.dark${attribute}, .dark ${attribute}`],
      ];
    }),
  );
}

/** `current` → `designCurrent`: the condition's key (Chakra adds the `_`). */
export function conditionName(design: Design): string {
  return `design${design[0]!.toUpperCase()}${design.slice(1)}`;
}
