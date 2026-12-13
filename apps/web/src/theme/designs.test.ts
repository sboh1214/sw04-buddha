import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POST_TEXT_COLORS } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { ORDER_STATUS_PALETTE } from '@/components/history/order-history-list';
import { CATEGORY_PALETTE } from '@/components/market/category-icon';
import { ADMIN_ROLE_CHANGE_PALETTE } from '@/lib/admin-accounts';
import { MARKET_STATUS_PALETTE, PAYMENT_STATUS_PALETTE } from '@/lib/market-admin';
import { CATEGORY_ITEM_OPACITY } from '@/lib/nav';
import { PROPOSAL_STATUS_PALETTE } from '@/lib/proposals';
import { RELEASE_SETTING_STATUS_BADGE } from '@/lib/release-settings';
import { channels, hueDistance, mix, nearestPassingLightness, paint } from './color-math';
import { DESIGN_PALETTES, contrastChecks } from './design-checks';
import { DARK_BASE, MOCKUP, type MockupDesign } from './design-sources';
import {
  COLOR_MODES,
  type ColorMode,
  DEFAULT_DESIGN,
  DESIGN_ATTRIBUTE,
  DESIGN_COLOR_TOKENS,
  DESIGN_RADII,
  DESIGN_SETS,
  DESIGNS,
  type Design,
  type DesignColorToken,
  conditionName,
  designConditions,
  isDesign,
} from './designs';
import { system } from './system';

/**
 * 디자인 층 (#396, ADR-0217): the three designs hold what designs.ts says they hold — `current`
 * the look before it, clean and 돌맹 the mockup by the written rules, moved by M15-D35 only where a
 * pair fails and only as far as the nearest passing lightness — and the system draws the default
 * with no attribute and each design under its own.
 */

const MOCKUP_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../docs/plan/07-beta-operations/buddha-ui.html',
);

/** `_designClean` or `_designCleanDark`: where a design's value for a mode sits in a token. */
const conditionOf = (design: Design, mode: ColorMode) =>
  `_${conditionName(design)}${mode === 'dark' ? 'Dark' : ''}`;

/** A colour token's value under a condition, with a `{colors.…}` reference resolved. */
function resolved(token: string, condition: string): string {
  const raw: unknown = system.tokens.getByName(`colors.${token}`)?.extensions.conditions?.[
    condition
  ];
  if (typeof raw !== 'string') throw new Error(`colors.${token} has no ${condition} value`);
  const value: unknown = raw.startsWith('{') ? system.token(raw.slice(1, -1)) : raw;
  if (typeof value !== 'string') throw new Error(`colors.${token} is unresolvable: ${raw}`);
  return value;
}

/**
 * What theme/system.ts painted before #396 (at c7de8b62), each token resolved as Chakra resolved
 * it then, light and dark. `surface.header` is new: the header and the tab bar drew `bg`.
 */
const BEFORE: Readonly<Record<DesignColorToken, readonly [string, string]>> = {
  bg: ['#ffffff', '#0a0c0f'],
  'bg.subtle': ['#f7f7f7', '#13161a'],
  'bg.muted': ['#f4f4f5', '#1b2029'],
  'bg.panel': ['#ffffff', '#13161a'],
  fg: ['#09090B', '#fafafa'],
  'fg.muted': ['#52525b', '#a1a1aa'],
  border: ['rgba(0, 0, 0, 0.10)', 'rgba(255, 255, 255, 0.14)'],
  'border.subtle': ['rgba(0, 0, 0, 0.06)', 'rgba(255, 255, 255, 0.08)'],
  'border.muted': ['rgba(0, 0, 0, 0.10)', 'rgba(255, 255, 255, 0.14)'],
  'border.emphasized': ['rgba(0, 0, 0, 0.20)', 'rgba(255, 255, 255, 0.25)'],
  'surface.card': ['rgba(128, 128, 128, 0.02)', 'rgba(255, 255, 255, 0.02)'],
  'surface.hover': ['rgba(0, 0, 0, 0.03)', 'rgba(255, 255, 255, 0.05)'],
  'surface.input': ['rgba(0, 0, 0, 0.07)', 'rgba(255, 255, 255, 0.12)'],
  'surface.header': ['#ffffff', '#0a0c0f'],
  'row.first': ['#0ac285', '#28cc95'],
  'row.firstTint': ['rgba(10, 194, 133, 0.12)', 'rgba(40, 204, 149, 0.12)'],
  'row.second': ['#265cff', '#408fff'],
  'brand.solid': ['#067450', '#28cc95'],
  'brand.contrast': ['white', 'black'],
  'brand.fg': ['#067450', '#5cd8ae'],
  'brand.muted': ['#c9f4e4', '#043d2b'],
  'brand.subtle': ['#e8faf3', '#02261b'],
  'brand.emphasized': ['#7ee0bf', '#05553b'],
  'brand.focusRing': ['#067450', '#28cc95'],
  'brand.border': ['#08a370', '#28cc95'],
  'yes.solid': ['#0c5d56', '#2dd4bf'],
  'yes.contrast': ['white', 'black'],
  'yes.fg': ['#0c5d56', '#5eead4'],
  'yes.muted': ['#ccfbf1', '#032726'],
  'yes.subtle': ['#f0fdfa', '#021716'],
  'yes.emphasized': ['#99f6e4', '#114240'],
  'yes.focusRing': ['#14b8a6', '#2dd4bf'],
  'yes.border': ['#0d9488', '#2dd4bf'],
  'no.solid': ['#991919', '#f87171'],
  'no.contrast': ['white', 'black'],
  'no.fg': ['#991919', '#fca5a5'],
  'no.muted': ['#fee2e2', '#300c0c'],
  'no.subtle': ['#fef2f2', '#1f0808'],
  'no.emphasized': ['#fecaca', '#511111'],
  'no.focusRing': ['#ef4444', '#f87171'],
  'no.border': ['#dc2626', '#f87171'],
};

/** The font stack before #396, both fonts. */
const BEFORE_FONT =
  'Pretendard Variable, Pretendard, -apple-system, BlinkMacSystemFont, system-ui, Roboto, ' +
  'Helvetica Neue, Segoe UI, Apple SD Gothic Neo, Noto Sans KR, Malgun Gothic, sans-serif';

/** `#fff` → `#ffffff`, lower case: the mockup writes both spellings. */
const hex = (value: string) =>
  (value.length === 4
    ? `#${[1, 2, 3].map((at) => value[at]!.repeat(2)).join('')}`
    : value
  ).toLowerCase();

/** The mockup's variables in one `body[data-theme]` block, or `:root`, as the file writes them. */
function mockupBlock(selector: string): Record<string, string> {
  const html = readFileSync(MOCKUP_FILE, 'utf8');
  const start = html.indexOf(`${selector}{`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const body = html.slice(start + selector.length + 1, html.indexOf('}', start));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]),
  );
}

/** The design as the rules in designs.ts make it from the mockup, before any M15-D35 move. */
function derive(design: MockupDesign, mode: ColorMode): Record<string, string> {
  const m = MOCKUP[design];
  const ground =
    mode === 'light'
      ? {
          bg: hex(m.bg),
          card: hex(m.card),
          ink: hex(m.ink),
          sub: hex(m.sub),
          line: hex(m.line),
          soft: hex(m.soft),
          tag: hex(m.tag),
          head: hex(m.head),
        }
      : DARK_BASE[design];
  const set: Record<string, string> = {
    bg: ground.bg,
    'bg.subtle': ground.soft,
    'bg.muted': ground.tag,
    'bg.panel': ground.card,
    'surface.card': ground.card,
    'surface.hover': ground.soft,
    'surface.input': ground.soft,
    'surface.header': ground.head,
    border: ground.line,
    'border.subtle': ground.line,
    'border.muted': ground.line,
    'border.emphasized': mix(ground.line, ground.sub, 0.3),
    fg: ground.ink,
    'fg.muted': ground.sub,
  };
  const palettes = {
    brand: { main: m.acc, label: m['acc-ink'], tint: m['acc-soft'], line: null },
    yes: { main: m.yes, label: '#fff', tint: m['yes-bg'], line: m['yes-line'] },
    no: { main: m.no, label: '#fff', tint: m['no-bg'], line: m['no-line'] },
  };
  for (const [palette, source] of Object.entries(palettes)) {
    const main = hex(source.main);
    const subtle = mode === 'light' ? hex(source.tint) : mix(ground.card, main, 0.16);
    const emphasized =
      mode === 'light'
        ? source.line === null
          ? mix(subtle, main, 0.25)
          : hex(source.line)
        : mix(ground.card, main, 0.4);
    Object.assign(set, {
      [`${palette}.solid`]: main,
      [`${palette}.contrast`]: hex(source.label),
      [`${palette}.fg`]: main,
      [`${palette}.subtle`]: subtle,
      [`${palette}.muted`]: mix(subtle, emphasized, 0.5),
      [`${palette}.emphasized`]: emphasized,
      [`${palette}.focusRing`]: main,
      [`${palette}.border`]: main,
    });
  }
  return set;
}

/** The card's row bars: the YES and NO strokes as they end up, and the YES one at 12%. */
function rowBars(set: Record<string, string>) {
  const [red, green, blue] = channels(set['yes.border']!);
  return {
    'row.first': set['yes.border']!,
    'row.second': set['no.border']!,
    'row.firstTint': `rgba(${String(red)}, ${String(green)}, ${String(blue)}, 0.12)`,
  };
}

const CHECKS = contrastChecks({
  categoryOpacity: CATEGORY_ITEM_OPACITY,
  postTextColors: POST_TEXT_COLORS,
});

/**
 * Every colour M15-D35 moved, from the mockup's (or the dark reading's) value to the nearest
 * lightness that passes its pairs — ADR-0217 결정 7 lists the same moves.
 */
const MOVES = [
  'clean light fg.muted #667085 → #60697d',
  'clean light brand.solid #3182f6 → #0a63e3',
  'clean light brand.fg #3182f6 → #095dd6',
  'clean light yes.solid #1b64da → #1b63d9',
  'clean light yes.fg #1b64da → #195ece',
  'clean light no.solid #e5484d → #d91f25',
  'clean light no.fg #e5484d → #c21c21',
  'clean dark brand.solid #3182f6 → #1470f5',
  'clean dark brand.fg #3182f6 → #69a4f8',
  'clean dark yes.fg #1b64da → #679aec',
  'clean dark yes.focusRing #1b64da → #1f6ae3',
  'clean dark no.solid #e5484d → #e12f35',
  'clean dark no.fg #e5484d → #ed7d81',
  'dolmaeng light fg #3b3226 → #201b15',
  'dolmaeng light fg.muted #8e7f68 → #746755',
  'dolmaeng light brand.solid #e8833a → #a75214',
  'dolmaeng light brand.fg #e8833a → #a04e13',
  'dolmaeng light brand.focusRing #e8833a → #de6c1a',
  'dolmaeng light brand.border #e8833a → #e46f1b',
  'dolmaeng light yes.solid #1f9a63 → #18774d',
  'dolmaeng light yes.fg #1f9a63 → #17734a',
  'dolmaeng light no.solid #e0504e → #d42825',
  'dolmaeng light no.fg #e0504e → #b72220',
  'dolmaeng dark brand.solid #e8833a → #bc5b16',
  'dolmaeng dark brand.fg #e8833a → #ec975a',
  'dolmaeng dark yes.solid #1f9a63 → #1b8757',
  'dolmaeng dark yes.fg #1f9a63 → #25b876',
  'dolmaeng dark no.solid #e0504e → #dc3836',
  'dolmaeng dark no.fg #e0504e → #e98280',
];

describe('the designs', () => {
  it('are three, the members’ default clean (M15-Q10), on the data-design attribute', () => {
    expect(DESIGNS).toEqual(['current', 'clean', 'dolmaeng']);
    expect(DEFAULT_DESIGN).toBe('clean');
    expect(DESIGN_ATTRIBUTE).toBe('data-design');
    expect(DESIGNS.every(isDesign)).toBe(true);
    for (const value of ['', 'Clean', 'kalshi', null, undefined, 1]) {
      expect(isDesign(value)).toBe(false);
    }
  });

  it('keeps the look before #396 as `current`, value for value', () => {
    for (const token of DESIGN_COLOR_TOKENS) {
      COLOR_MODES.forEach((mode, index) => {
        expect(resolved(token, conditionOf('current', mode)), `${token} ${mode}`).toBe(
          BEFORE[token][index],
        );
      });
    }
    const current = DESIGN_SETS.current;
    expect(current.radii).toEqual({
      icon: '6px',
      row: '8px',
      card: '16px',
      pill: '100px',
      // Chakra's own l2/l3, which the look before #396 never changed.
      l2: '{radii.sm}',
      l3: '{radii.md}',
    });
    expect(current.fonts.body.join(', ')).toBe(BEFORE_FONT);
    expect(current.fonts.heading.join(', ')).toBe(BEFORE_FONT);
    expect(current.borderWidths.card).toBe('1px');
    expect(current.shadows.card).toEqual({ light: 'none', dark: 'none' });
    expect(current.shadows.button).toBe('none');
  });

  it('copies the mockup’s variables as the file writes them', () => {
    for (const design of ['clean', 'dolmaeng'] as const) {
      expect(mockupBlock(`body[data-theme="${design}"]`), design).toEqual(MOCKUP[design]);
    }
    expect(mockupBlock(':root').font).toBe(MOCKUP.font);
  });

  it('makes clean and 돌맹 from the mockup by the written rules, moving only failing colours', () => {
    const moves: string[] = [];
    for (const design of ['clean', 'dolmaeng'] as const) {
      for (const mode of COLOR_MODES) {
        const derived = derive(design, mode);
        const ours = DESIGN_SETS[design].colors[mode];
        // Every token not set by a design reads Chakra's value for the mode.
        const colourOf =
          (set: Record<string, string>) =>
          (token: string): string => {
            const value = set[token] ?? resolved(token, `_${mode}`);
            return paint(value === 'white' ? '#ffffff' : value, set.bg!);
          };
        const final: Record<string, string> = { ...derived };
        for (const [token, value] of Object.entries(derived)) {
          const pairs = CHECKS.filter((check) => check.subject === token);
          const passes = (candidate: string) =>
            pairs.every(
              (check) => check.measure(colourOf({ ...derived, [token]: candidate })) >= check.min,
            );
          if (passes(value)) continue;
          final[token] = nearestPassingLightness(value, passes);
          moves.push(`${design} ${mode} ${token} ${value} → ${final[token]}`);
        }
        Object.assign(final, rowBars(final));
        expect(ours, `${design} ${mode}`).toEqual(final);
      }
    }
    expect(moves).toEqual(MOVES);
  });

  it('takes the card’s shape and the font from the mockup', () => {
    const font = MOCKUP.font.split(',').map((name) => name.replace(/"/g, '').trim());
    // Before the mockup's `Pretendard`, the bundled font's name; after `-apple-system`, Chromium's
    // name for the same Mac system font (designs.ts).
    const withBundled = font.flatMap((name) =>
      name === 'Pretendard'
        ? ['Pretendard Variable', name]
        : name === '-apple-system'
          ? [name, 'BlinkMacSystemFont']
          : [name],
    );
    for (const design of ['clean', 'dolmaeng'] as const) {
      const m = MOCKUP[design];
      const set = DESIGN_SETS[design];
      expect(set.radii).toEqual({
        card: m.r,
        l3: m.r,
        row: m['r-sm'],
        icon: m['r-sm'],
        l2: m['r-sm'],
        pill: m['r-pill'],
      });
      expect(set.borderWidths.card).toBe(m.bw);
      for (const mode of COLOR_MODES) {
        const line = mode === 'light' ? hex(m.line) : DARK_BASE[design].line;
        expect(set.shadows.card[mode]).toBe(m.shadow.replace('var(--line)', line));
      }
      expect(set.shadows.button).toBe(m['btn-shadow']);
      expect(set.fonts.body).toEqual(withBundled);
      expect(set.fonts.heading).toEqual(withBundled);
    }
  });

  it('reaches a font with tabular digits on a Mac before Apple SD Gothic Neo, in every browser', () => {
    // Apple SD Gothic Neo's digits are proportional and it has no `tnum`, so the body's
    // `tabular-nums` (ADR-0009) holds on a Mac only if the system font comes first: WebKit and
    // Firefox know it as `-apple-system`, Chromium only as `BlinkMacSystemFont`.
    for (const design of DESIGNS) {
      for (const font of ['body', 'heading'] as const) {
        const stack = DESIGN_SETS[design].fonts[font];
        const gothic = stack.indexOf('Apple SD Gothic Neo');
        for (const system of ['-apple-system', 'BlinkMacSystemFont']) {
          const at = stack.indexOf(system);
          expect(at, `${design} ${font} ${system}`).toBeGreaterThanOrEqual(0);
          expect(at, `${design} ${font} ${system}`).toBeLessThan(gothic);
        }
      }
    }
  });
});

describe('the system', () => {
  /** The token CSS: each selector Chakra writes in `@layer tokens` and its declarations. */
  const tokenCss = (system.getTokenCss() as Record<string, Record<string, Record<string, string>>>)[
    '@layer tokens'
  ]!;
  const selectorsOf = (variable: string) =>
    Object.fromEntries(
      Object.entries(tokenCss).flatMap(([selector, declarations]) =>
        variable in declarations ? [[selector, declarations[variable]!]] : [],
      ),
    );

  it('draws the default design with no attribute, and each design under its own', () => {
    expect(designConditions()).toEqual({
      designCurrent: ':root[data-design=current], [data-design=current]',
      designCurrentDark: ':root.dark[data-design=current], .dark [data-design=current]',
      designClean: ':root[data-design=clean], [data-design=clean]',
      designCleanDark: ':root.dark[data-design=clean], .dark [data-design=clean]',
      designDolmaeng: ':root[data-design=dolmaeng], [data-design=dolmaeng]',
      designDolmaengDark: ':root.dark[data-design=dolmaeng], .dark [data-design=dolmaeng]',
    });
    // Chakra drops the `&` of a top-level token rule: `:root, .light` and `.dark` hold the
    // default design (what a member gets), each `[data-design]` rule its design — on the root
    // one step more specific than `:root`/`.dark`, so an admin's preview wins there.
    expect(selectorsOf('--chakra-colors-bg')).toEqual({
      ':root &, .light &': '#f4f6f8',
      '.dark &, .dark .chakra-theme:not(.light) &': '#0f1216',
      '&:root[data-design=current], &[data-design=current]': '#ffffff',
      '&:root.dark[data-design=current], &.dark [data-design=current]': '#0a0c0f',
      '&:root[data-design=clean], &[data-design=clean]': '#f4f6f8',
      '&:root.dark[data-design=clean], &.dark [data-design=clean]': '#0f1216',
      '&:root[data-design=dolmaeng], &[data-design=dolmaeng]': '#fff8ec',
      '&:root.dark[data-design=dolmaeng], &.dark [data-design=dolmaeng]': '#16120d',
    });
  });

  it('sets the radii, the card stroke and shadow, the button shadow and the fonts by design', () => {
    for (const radius of DESIGN_RADII) {
      const conditions = system.tokens.getByName(`radii.${radius}`)?.extensions.conditions;
      expect(conditions, radius).toEqual({
        base: DESIGN_SETS[DEFAULT_DESIGN].radii[radius],
        ...Object.fromEntries(
          DESIGNS.map((design) => [`_${conditionName(design)}`, DESIGN_SETS[design].radii[radius]]),
        ),
      });
    }
    for (const font of ['body', 'heading'] as const) {
      expect(system.tokens.getByName(`fonts.${font}`)?.extensions.conditions, font).toEqual({
        base: DESIGN_SETS[DEFAULT_DESIGN].fonts[font].join(', '),
        ...Object.fromEntries(
          DESIGNS.map((design) => [
            `_${conditionName(design)}`,
            DESIGN_SETS[design].fonts[font].join(', '),
          ]),
        ),
      });
    }
    expect(system.tokens.getByName('borderWidths.card')?.extensions.conditions).toMatchObject({
      base: '1px',
      _designDolmaeng: '3px',
    });
    expect(system.tokens.getByName('shadows.card')?.extensions.conditions).toMatchObject({
      _light: 'none',
      _designDolmaeng: '0 5px 0 #f0dfbc',
      _designDolmaengDark: '0 5px 0 #3a3128',
    });
    expect(system.tokens.getByName('shadows.button')?.extensions.conditions).toEqual({
      base: 'none',
      _designCurrent: 'none',
      _designClean: 'none',
      _designDolmaeng: '0 4px 0 rgba(0,0,0,.14)',
    });
  });

  it('gives Chakra’s outline Card the design’s stroke and shadow', () => {
    const card = system.getSlotRecipe('card') as {
      variants?: { variant?: { outline?: { root?: Record<string, unknown> } } };
    };
    expect(card.variants?.variant?.outline?.root).toMatchObject({
      borderWidth: 'card',
      boxShadow: 'card',
    });
  });

  it('gives a filled button, and no other, the design’s button shadow', () => {
    const button = system.getRecipe('button') as {
      variants?: { variant?: Record<string, Record<string, unknown>> };
    };
    const variants = button.variants?.variant ?? {};
    expect(variants.solid).toMatchObject({ boxShadow: 'button' });
    for (const [name, styles] of Object.entries(variants)) {
      if (name !== 'solid') expect(styles, name).not.toHaveProperty('boxShadow');
    }
  });
});

/**
 * A screen that sets brand beside a palette of Chakra's own keeps them apart by colour only while
 * their hues differ — and brand's hue is the design's: green, clean's blue, 돌맹's orange. Clean
 * made it blue, the hue 시험값's badge and 테크's tile had (ADR-0217 I-15).
 */
describe('the palettes beside brand', () => {
  /** At least this many degrees apart on the colour wheel: a neighbouring family, not a shade. */
  const APART = 45;

  it('keep 설계 제안 and 시험값 apart from 승인됨 in every design and mode (ADR-0055)', () => {
    const { approved, proposal, test: testValue } = RELEASE_SETTING_STATUS_BADGE;
    expect(approved.palette).toBe('brand');
    for (const mode of COLOR_MODES) {
      const own = (palette: string, key: string) => resolved(`${palette}.${key}`, `_${mode}`);
      for (const key of ['fg', 'subtle']) {
        // The two that are not the release value, apart from each other too.
        expect(
          hueDistance(own(proposal.palette, key), own(testValue.palette, key)),
          `${mode} ${key}`,
        ).toBeGreaterThanOrEqual(APART);
        for (const design of DESIGNS) {
          const brand = resolved(`brand.${key}`, conditionOf(design, mode));
          for (const { palette } of [proposal, testValue]) {
            expect(
              hueDistance(brand, own(palette, key)),
              `${design} ${mode} ${palette}.${key}`,
            ).toBeGreaterThanOrEqual(APART);
          }
        }
      }
    }
  });

  /**
   * The status maps that set brand beside a hued palette — Chakra's orange and red, the design's
   * `no` — with the label always inside the badge (PLAN 11.2), the colour only reinforcing it.
   * Brand keeps its distance from them in the members' clean and in the old look. 돌맹's brand is
   * orange, so there it meets them: a reading (ADR-0217 I-15) this list pins, to be settled before
   * 돌맹 could become a default. Order detail's badge (components/orders/order-detail.tsx) is the
   * order list's colours written inline: 체결 brand, 부분 체결 orange, 거절 `no`.
   */
  it('keep brand apart from the other status palettes, but in 돌맹 (pinned)', () => {
    const maps: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      order: ORDER_STATUS_PALETTE,
      market: MARKET_STATUS_PALETTE,
      payment: PAYMENT_STATUS_PALETTE,
      proposal: PROPOSAL_STATUS_PALETTE,
      'admin role': ADMIN_ROLE_CHANGE_PALETTE,
      'release setting': Object.fromEntries(
        Object.entries(RELEASE_SETTING_STATUS_BADGE).map(([status, { palette }]) => [
          status,
          palette,
        ]),
      ),
    };
    const designOwn = new Set<string>(DESIGN_PALETTES);
    const near = new Set<string>();
    for (const [name, map] of Object.entries(maps)) {
      const palettes = new Set(Object.values(map));
      expect(palettes.has('brand'), name).toBe(true);
      // Gray has no hue to share: it is told apart by having none.
      for (const palette of [...palettes].filter((p) => p !== 'brand' && p !== 'gray')) {
        for (const design of DESIGNS) {
          for (const mode of COLOR_MODES) {
            const of = (p: string, key: string) =>
              resolved(`${p}.${key}`, designOwn.has(p) ? conditionOf(design, mode) : `_${mode}`);
            for (const key of ['fg', 'subtle']) {
              if (hueDistance(of('brand', key), of(palette, key)) < APART) {
                near.add(`${design} ${name}: brand ~ ${palette}`);
              }
            }
          }
        }
      }
    }
    expect([...near]).toEqual([
      'dolmaeng order: brand ~ orange',
      'dolmaeng order: brand ~ no',
      'dolmaeng market: brand ~ orange',
      'dolmaeng payment: brand ~ orange',
      'dolmaeng payment: brand ~ no',
      'dolmaeng proposal: brand ~ orange',
      'dolmaeng proposal: brand ~ no',
      'dolmaeng admin role: brand ~ red',
      'dolmaeng release setting: brand ~ orange',
    ]);
  });

  it('give no category tile brand’s tint, which another category’s would match', () => {
    expect(Object.values(CATEGORY_PALETTE)).not.toContain('brand');
    expect(CATEGORY_PALETTE.economy).toBe('green');
    // The seed's five (ADR-0231) are told apart by their tints.
    const five = (['politics', 'economy', 'society', 'tech', 'culture'] as const).map(
      (slug) => CATEGORY_PALETTE[slug],
    );
    expect(new Set(five).size).toBe(five.length);
  });
});
