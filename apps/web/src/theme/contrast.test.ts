import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { POST_TEXT_COLORS } from '@buddha/shared';
import { CATEGORY_ITEM_OPACITY } from '@/lib/nav';
import { SRC, scriptKindOf, screenSources } from '@/test/screen-text';
import { paint } from './color-math';
import { contrastChecks, shortfalls } from './design-checks';
import {
  type ColorMode,
  DEFAULT_DESIGN,
  DESIGN_COLOR_TOKENS,
  DESIGNS,
  type Design,
  conditionName,
} from './designs';
import { system } from './system';

/**
 * AC 6 (대비 AA), measured rather than eyeballed. A type-checker cannot see a colour and the
 * Playwright specs assert no ratio, so the pairs the screens actually paint are computed here from
 * the values Chakra resolves at run time — the same numbers the comments in theme/system.ts quote.
 * A palette edit that drops one of them below its threshold fails the suite instead of waiting for
 * a Lighthouse run.
 *
 * Since #396 (ADR-0217) every design is measured, in both modes, on the one list of pairs in
 * design-checks.ts: the members' clean, the candidate 돌맹, and the look before it (`current`).
 */

/** The two modes; a design paints each under its own condition (theme/designs.ts). */
const MODES = ['light', 'dark'] as const satisfies readonly ColorMode[];

/** A `contrast` value is a CSS keyword rather than a scale reference, here and in Chakra's own. */
const KEYWORDS: Record<string, string | undefined> = { white: '#ffffff', black: '#000000' };

/** The tokens a design sets; every other colour (orange, yellow, `fg.warning`, …) is shared. */
const DESIGN_TOKENS = new Set<string>(DESIGN_COLOR_TOKENS);

/**
 * The value Chakra holds for a colour token under one condition, as written: `{colors.teal.700}`,
 * `white`, `#0a0c0f` or `rgba(0, 0, 0, 0.07)`.
 */
function rawValue(token: string, condition: string): string {
  const raw: unknown = system.tokens.getByName(`colors.${token}`)?.extensions.conditions?.[
    condition
  ];
  if (typeof raw !== 'string') throw new Error(`colors.${token} has no ${condition} value`);
  return raw;
}

/**
 * The `#rrggbb` a colour token paints in one design and mode. A token the design sets is read
 * under the design's own condition (`_designClean`, `_designCleanDark`, …) — what an element with
 * `data-design` draws — and any other under `_light`/`_dark`. Three spellings reach here:
 * `{colors.teal.700}` is a reference into a scale, `white`/`black` are the keywords Chakra's own
 * `contrast` values use, and `#0a0c0f` is a literal. An alpha fill (`rgba(...)`, the `current`
 * design's surfaces) is composited over the page, as the browser paints it.
 */
function colourIn(design: Design, mode: ColorMode): (token: string) => string {
  const condition = (token: string): string =>
    DESIGN_TOKENS.has(token)
      ? `_${conditionName(design)}${mode === 'dark' ? 'Dark' : ''}`
      : `_${mode}`;
  const literal = (token: string): string => {
    const raw = rawValue(token, condition(token));
    const value: unknown = raw.startsWith('{') ? system.token(raw.slice(1, -1)) : raw;
    if (typeof value !== 'string') throw new Error(`colors.${token} is unresolvable: ${raw}`);
    return KEYWORDS[value] ?? value;
  };
  const page = literal('bg');
  return (token) => paint(literal(token), page);
}

const CHECKS = contrastChecks({
  categoryOpacity: CATEGORY_ITEM_OPACITY,
  postTextColors: POST_TEXT_COLORS,
});

/**
 * The one set of misses the suite keeps: the `current` design's YES focus ring, teal.500 in light
 * mode, which the look before #396 drew and this design must go on drawing value for value. The
 * ring was never measured before (only brand's was); M15-D35 moves the members' clean and 돌맹,
 * whose rings pass, and leaves the old look as it was.
 */
const KNOWN_MISSES = [
  'current light yes.focusRing on bg: 2.49:1 < 3:1',
  'current light yes.focusRing on bg.subtle: 2.32:1 < 3:1',
  'current light yes.focusRing on bg.panel: 2.49:1 < 3:1',
  'current light yes.focusRing on surface.card: 2.43:1 < 3:1',
  'current light yes.focusRing on surface.input: 2.13:1 < 3:1',
];

describe('palette contrast', () => {
  it('measures a pair for every text, fill, stroke and ring the screens paint', () => {
    const labels = CHECKS.map((check) => check.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const palette of ['brand', 'yes', 'no']) {
      expect(labels).toContain(`${palette}.contrast on ${palette}.solid`);
      for (const ground of ['bg', 'bg.panel', 'surface.card', 'surface.header']) {
        expect(labels).toContain(`${palette}.contrast on ${palette}.solid/90 over ${ground}`);
        expect(labels).toContain(`${palette}.solid on ${ground}`);
      }
      expect(labels).toContain(`${palette}.fg on ${palette}.subtle`);
      expect(labels).toContain(`${palette}.border on surface.card`);
      expect(labels).toContain(`${palette}.focusRing on surface.input`);
    }
    expect(labels).toContain('orange.contrast on orange.solid');
    expect(labels).toContain(`fg at ${String(CATEGORY_ITEM_OPACITY)} on surface.header`);
    expect(labels).toContain('fg.muted on surface.header');
    expect(labels).toContain('yellow.fg on yellow.subtle');
    expect(labels).toContain('black/50 stroke on yellow.solid');
    for (const color of POST_TEXT_COLORS) expect(labels).toContain(`postText.${color} on bg`);
  });

  it('passes every pair in every design and mode, but the old look’s YES ring', () => {
    // The label on a solid fill (YES/NO, 매수/매도, 마감 임박) at 4.5:1 at rest and under `/90`
    // over each ground the fill sits on, the fill against those grounds at 3:1, body and palette
    // text at 4.5:1 on every ground, the header's dimmed category items on its ground, control
    // strokes and focus rings at 3:1 (1.4.11), the warning line, post colours and every 주의 안내
    // in yellow (ADR-0070) — in each design, light and dark.
    const failures = DESIGNS.flatMap((design) =>
      MODES.flatMap((mode) => shortfalls(CHECKS, colourIn(design, mode), `${design} ${mode} `)),
    );
    expect(failures).toEqual(KNOWN_MISSES);
  });

  it('draws the members the default design: the plain conditions hold its values', () => {
    // What a member is served carries no `data-design`: `_light`/`_dark` must be clean's.
    for (const token of DESIGN_COLOR_TOKENS) {
      for (const mode of MODES) {
        expect(rawValue(token, `_${mode}`), `${token} ${mode}`).toBe(
          rawValue(token, `_${conditionName(DEFAULT_DESIGN)}${mode === 'dark' ? 'Dark' : ''}`),
        );
      }
    }
  });

  it('keeps the warning line the theme’s own orange.700, not Chakra’s orange.600', () => {
    // The order panel's block, D8, D7, 잔액 부족 and refusal lines (#66, ADR-0140 결정 2-23);
    // Chakra's own orange.600 was 3.56:1 on white. No design sets it.
    expect(rawValue('fg.warning', '_light')).toBe('{colors.orange.700}');
    expect(DESIGN_TOKENS.has('fg.warning')).toBe(false);
  });
});

/**
 * 주의 안내는 노랑이다 (owner decision 2026-10-18, third round, ADR-0070): the theme, not each
 * screen, decides it. Chakra's own recipes paint `warning` orange; theme/system.ts restates the
 * alert's `status: warning` and the toast's `[data-type=warning]` in yellow, and nothing else.
 */
describe('warning notices', () => {
  type Styles = Record<string, unknown>;
  /** The parts of a merged slot recipe read here (Chakra types `getSlotRecipe` as `any`). */
  interface MergedRecipe {
    base?: Record<string, Styles | undefined>;
    variants?: Record<string, Record<string, Record<string, Styles | undefined>> | undefined>;
  }
  const alert = system.getSlotRecipe('alert') as MergedRecipe | undefined;
  const toast = system.getSlotRecipe('toast') as MergedRecipe | undefined;

  it('draw every alert of the warning status in the yellow palette, and no other status', () => {
    const status = alert?.variants?.status;
    expect(status?.warning?.root).toEqual({ colorPalette: 'yellow' });
    // The rest stay Chakra's own.
    expect(status?.info?.root).toEqual({ colorPalette: 'blue' });
    expect(status?.success?.root).toEqual({ colorPalette: 'green' });
    expect(status?.error?.root).toEqual({ colorPalette: 'red' });
    // Merged over Chakra's recipe, not in place of it: its base and its other variants remain.
    expect(alert?.base?.root).toMatchObject({ display: 'flex', borderRadius: 'l3' });
    expect(Object.keys(alert?.variants ?? {})).toEqual(
      expect.arrayContaining(['status', 'variant', 'size', 'inline']),
    );
    // As a screen gets it: `<Alert.Root status="warning">` with no palette of its own. At run
    // time the slot styles are style objects, whatever the declared class-name type.
    const slots = system.sva(alert as never)({ status: 'warning' }) as unknown as Record<
      string,
      Record<string, Styles | undefined> | undefined
    >;
    const root = slots.root?.['@layer recipes'];
    expect(root?.['--chakra-colors-color-palette-subtle']).toBe(
      'var(--chakra-colors-yellow-subtle)',
    );
    expect(root?.['--chakra-colors-color-palette-fg']).toBe('var(--chakra-colors-yellow-fg)');
  });

  it('fill a warning toast yellow too', () => {
    const root = toast?.base?.root;
    expect(root?.['&[data-type=warning]']).toMatchObject({
      bg: 'yellow.solid',
      color: 'yellow.contrast',
    });
    expect(root?.['&[data-type=error]']).toMatchObject({ bg: 'red.solid' });
  });

  /**
   * The recipe decides only while no screen paints over it: a `colorPalette` (or a colour, a
   * background, raw styles) on a notice's part beats the recipe's `status` variant, which is how
   * the verification notice used to pick its own palette. So no part of an alert or a toast —
   * `Alert.Root`, `Alert.Indicator`, …, `Toast.Root`, … — carries one, nor a spread that could
   * hand it one: the status alone decides its colours, on every screen and not only on the three
   * the e2e suite measures in a browser (`expectYellowWarning`).
   */
  const NOTICE_PART = /^(Alert|Toast)\.[A-Z]\w*$/;
  const PAINT_PROPS = new Set([
    'colorPalette',
    'color',
    'bg',
    'bgColor',
    'background',
    'backgroundColor',
    'borderColor',
    'css',
    'style',
  ]);

  /** Every notice part in `source` and, as `file:line <Part prop>`, each prop that paints it. */
  function noticeParts(fileName: string, source: string): { parts: string[]; painted: string[] } {
    const file = ts.createSourceFile(
      fileName,
      source,
      ts.ScriptTarget.Latest,
      true,
      scriptKindOf(fileName),
    );
    const parts: string[] = [];
    const painted: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(file);
        if (NOTICE_PART.test(tag)) {
          parts.push(tag);
          for (const attribute of node.attributes.properties) {
            const spread = ts.isJsxSpreadAttribute(attribute);
            const name = spread ? '{...}' : attribute.name.getText(file);
            if (spread || PAINT_PROPS.has(name)) {
              const { line } = file.getLineAndCharacterOfPosition(attribute.getStart(file));
              painted.push(`${path.relative(SRC, fileName)}:${String(line + 1)} <${tag} ${name}>`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return { parts, painted };
  }

  it('let no screen paint an alert or a toast over its status', () => {
    const found = screenSources().map((file) => ({
      file: path.relative(SRC, file),
      ...noticeParts(file, readFileSync(file, 'utf8')),
    }));
    // The walk reaches the screens: warning notices of every area, and the one toast.
    const holding = (tag: string) => found.filter((f) => f.parts.includes(tag)).map((f) => f.file);
    expect(holding('Alert.Root')).toEqual(
      expect.arrayContaining([
        'app/onboarding/verification-step.tsx',
        'app/markets/[slug]/market-detail.tsx',
        'app/my/portfolio.tsx',
        'app/search/market-search.tsx',
        'app/admin/admins/admin-accounts.tsx',
      ]),
    );
    expect(holding('Toast.Root')).toEqual(['components/ui/toaster.tsx']);
    expect(found.flatMap((f) => f.painted)).toEqual([]);
  });

  it('would catch a screen that paints its warning another colour', () => {
    const screen = path.join(SRC, 'app', 'example.tsx');
    const tsx = (props: string) =>
      `export const N = () => (\n  <Alert.Root\n    status="warning"${props}\n  >\n    <Alert.Indicator />\n  </Alert.Root>\n);\n`;
    expect(noticeParts(screen, tsx('')).painted).toEqual([]);
    expect(noticeParts(screen, tsx('\n    colorPalette="orange"')).painted).toEqual([
      'app/example.tsx:4 <Alert.Root colorPalette>',
    ]);
    expect(noticeParts(screen, tsx(' bg="orange.subtle" {...rest}')).painted).toEqual([
      'app/example.tsx:3 <Alert.Root bg>',
      'app/example.tsx:3 <Alert.Root {...}>',
    ]);
    expect(
      noticeParts(screen, '<Toast.Root colorPalette="orange"><Toast.Title /></Toast.Root>').painted,
    ).toEqual(['app/example.tsx:1 <Toast.Root colorPalette>']);
  });
});
