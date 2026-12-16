import {
  createSystem,
  defaultConfig,
  defineConfig,
  defineRecipe,
  defineSlotRecipe,
} from '@chakra-ui/react';
import { alertAnatomy, cardAnatomy, toastAnatomy } from '@chakra-ui/react/anatomy';
import {
  COLOR_MODES,
  type ColorMode,
  DEFAULT_DESIGN,
  DESIGN_ATTRIBUTE,
  DESIGN_COLOR_TOKENS,
  DESIGN_RADII,
  DESIGN_SETS,
  DESIGNS,
  type DesignSet,
  conditionName,
  designConditions,
} from './designs';

/**
 * 디자인 층 (#396, ADR-0217): the tokens a design sets (theme/designs.ts) are generated here, each
 * with the default design's values as its plain `_light`/`_dark` (or `base`) — what every member
 * is served, with no attribute anywhere — and each design's own under its `_design…` conditions,
 * which apply where an element carries `data-design`. The notes below on the brand, yes and no
 * palettes, the surfaces, strokes and row bars describe the `current` design's values (the look of
 * ADR-0041), which designs.ts keeps value for value; clean and 돌맹 are made by the rules written
 * there and measured by the same contrast pairs (design-checks.ts).
 */
function byMode(pick: (set: DesignSet, mode: ColorMode) => string) {
  const value: Record<string, string> = {
    _light: pick(DESIGN_SETS[DEFAULT_DESIGN], 'light'),
    _dark: pick(DESIGN_SETS[DEFAULT_DESIGN], 'dark'),
  };
  for (const design of DESIGNS) {
    for (const mode of COLOR_MODES) {
      value[`_${conditionName(design)}${mode === 'dark' ? 'Dark' : ''}`] = pick(
        DESIGN_SETS[design],
        mode,
      );
    }
  }
  return { value };
}

/** A token that does not change with the mode: the default design's as `base`, then each one's. */
function byDesign<T>(pick: (set: DesignSet) => T) {
  const value: Record<string, T> = { base: pick(DESIGN_SETS[DEFAULT_DESIGN]) };
  for (const design of DESIGNS) value[`_${conditionName(design)}`] = pick(DESIGN_SETS[design]);
  return { value };
}

/** `brand.solid` → `{ brand: { solid } }`, `bg` → `{ bg: { DEFAULT } }`, as Chakra nests them. */
function designColorTokens() {
  const tree: Record<string, Record<string, ReturnType<typeof byMode>>> = {};
  for (const token of DESIGN_COLOR_TOKENS) {
    const [group, key = 'DEFAULT'] = token.split('.') as [string, string?];
    (tree[group] ??= {})[key] = byMode((set, mode) => set.colors[mode][token]);
  }
  return tree;
}
const designColors = designColorTokens();

// 주의 안내는 노랑이다 (owner decision 2026-10-18, third round: 앱의 주의 안내를 모두 노란색으로,
// ADR-0070). Chakra paints its `warning` status orange — the alert recipe's `status: warning` sets
// `colorPalette: orange`, the toast recipe fills `[data-type=warning]` with `orange.solid` — so the
// two recipes are restated here, merged over Chakra's own, and every `<Alert.Root status="warning">`
// (and any warning toast) is yellow without a prop of its own: no screen picks the colour, the
// status does. The subtle alert every screen uses reads `yellow.fg` words and icon on
// `yellow.subtle` (light 800 on 100, dark 300 on 900); the toast `yellow.contrast` (black) on
// `yellow.solid` (300) in both modes, with black rather than Chakra's white strokes for its action
// button on that light fill (a white stroke is 1.1:1 there; black at 50% is 3.75:1). All measured
// in contrast.test.ts. No screen raises a warning toast today; the rule holds for the first one.
// The orange palette itself stays for what is no notice: the 마감 임박 badge, the statuses waiting
// on an admin, 미정 in the release settings, the admin's 재시도 button.
const WARNING_PALETTE = 'yellow';

// The `current` design (designs.ts), as ADR-0041 drew it. PLAN 11.2: brand = a green scale built
// around Kalshi's #28cc95 (the placeholder indigo of Q7 went with the Kalshi restyle, ADR-0041);
// yes = teal, no = red (Chakra's built-in scales).
// Labels always accompany colour so meaning never relies on colour alone.
//
// Each palette defines the same eight semantic keys a built-in palette defines. `border` is the
// one that is easy to miss and silently wrong when missed: the outline recipes read
// `colorPalette.border` through `var(--outline-color, var(--outline-color-legacy))`, and an
// undefined token makes the var invalid, so `variant="outline"` falls back to `colorPalette.muted`
// — a 100-level tint that is barely visible on white (AC 6, 대비 AA).
//
// The values are the 600/400 pair rather than the built-ins' 500/400. A border is a UI component
// boundary, so WCAG 1.4.11 asks for 3:1, and teal.500 on white is only 2.49:1; 600/400 clears it
// on every palette in both modes (light teal 3.74, red 4.83, brand 3.24; dark 11.3/7.6/9.48).
//
// `solid` is measured against `contrast`, never against the page: the button and the badge recipe
// both resolve `bg: colorPalette.solid` with `color: colorPalette.contrast`, so that pair carries
// label text (`size="lg"` is 16px, `size="sm"` 14px) and owes WCAG 1.4.3 its 4.5:1 — in the
// resting state AND under `_hover`, which the button recipe paints as `colorPalette.solid/90`
// composited over the page. A white label does not pay it on the 600 step (teal.600 3.74:1,
// red.600 4.83:1 dropping to 4.30:1 on hover), and the 500 step this file once used in dark
// mode was worse still (teal 2.49, red 3.76, and 4.47 for the indigo of the time).
//
// So light drops all three to the 700 step and keeps the white label — teal 7.73/6.07 rest/hover,
// red 8.37/6.95, brand green 5.80/4.74 (#067450, Kalshi's own light green-x50). Kalshi's light
// accent #0ac285 itself is 2.32:1 on white and cannot be a solid fill here; it survives as the
// card's first row bar below. One step for the three keeps the rule sayable and the family
// even, and 700 is `fg`'s step too. Dark cannot follow: teal.700 against the near-black page is
// 2.57:1, so the button stops reading as a control at all (1.4.11 again). Dark brightens `solid`
// to the 400 step and darkens the label instead — teal 11.28/9.24, red 7.59/6.31, brand
// 10.16/8.37 on `#0a0c0f` — which is the shape Chakra's own orange palette already uses, and for
// brand it is literally Kalshi's Sign-up button (#28cc95 under a black label). The fill never
// has to carry the meaning either way: YES/NO/매수 are written inside these buttons (PLAN 11.2).
//
// The rest of the page follows Kalshi's surfaces (ADR-0041, measured off kalshi.com): the dark
// page is #0a0c0f rather than pure black, borders are alpha strokes rather than gray steps so
// they read the same on every surface, and a card is a 2% tint with a 6-8% stroke. The literal
// rgba values in designs.ts are Kalshi's `--stroke-x*` / `--container-x*` / `--fill-x*` variables;
// the names keep their ladder (subtle < muted < emphasized < solid) rather than the x-numbers.
const config = defineConfig({
  conditions: designConditions(),
  globalCss: {
    html: { colorPalette: 'brand' },
    body: { fontVariantNumeric: 'tabular-nums' },
    // An element that draws another design than its root re-declares what Chakra sets once on the
    // root (`html`): a custom property is inherited as the value it computed where it was
    // declared, so the root's palette, font, text colour and page would otherwise follow the
    // root's design into it. On the root itself these restate what is already there.
    [`[${DESIGN_ATTRIBUTE}]`]: {
      colorPalette: 'brand',
      fontFamily: 'body',
      color: 'fg',
      bg: 'bg',
      '--mascot-display': 'none',
    },
    [`[${DESIGN_ATTRIBUTE}="dolmaeng"]`]: { '--mascot-display': 'block' },
  },
  theme: {
    recipes: {
      // A filled button takes the design's button shadow (the mockup's `--btn-shadow` on its `.btn`
      // and `.go`; none but in 돌맹). Its other variants have none, as the mockup's ghost and line
      // buttons have none.
      button: defineRecipe({ variants: { variant: { solid: { boxShadow: 'button' } } } }),
    },
    slotRecipes: {
      // A Chakra Card takes the design's card stroke and shadow (1px and none but in 돌맹); its
      // radius is `l3`, which the design sets too.
      card: defineSlotRecipe({
        slots: cardAnatomy.keys(),
        variants: {
          variant: { outline: { root: { borderWidth: 'card', boxShadow: 'card' } } },
        },
      }),
      alert: defineSlotRecipe({
        slots: alertAnatomy.keys(),
        variants: { status: { warning: { root: { colorPalette: WARNING_PALETTE } } } },
      }),
      toast: defineSlotRecipe({
        slots: toastAnatomy.keys(),
        base: {
          root: {
            '&[data-type=warning]': {
              bg: `${WARNING_PALETTE}.solid`,
              color: `${WARNING_PALETTE}.contrast`,
              '--toast-trigger-bg': '{black/10}',
              '--toast-border-color': '{black/50}',
            },
          },
        },
      }),
    },
    // Kalshi's type ladder (`typ-*` classes, measured): the card title, the overline above it,
    // the three body sizes and their medium-weight "emphasis" twins, and the page headline.
    // One `textStyle` per rung so a card, a nav item and a sidebar row cannot drift apart by a
    // pixel each. Sizes are px rather than Chakra's rem tokens because the ladder is not on
    // Chakra's 12/14/16 grid (13 and 15 are its two most-used steps).
    textStyles: {
      overline: {
        value: {
          fontSize: '11px',
          lineHeight: '18px',
          fontWeight: '600',
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
        },
      },
      overlineLg: {
        value: {
          fontSize: '13px',
          lineHeight: '20px',
          fontWeight: '600',
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
        },
      },
      bodyXs: { value: { fontSize: '12px', lineHeight: '18px', fontWeight: '400' } },
      bodySm: { value: { fontSize: '13px', lineHeight: '20px', fontWeight: '400' } },
      bodyMd: { value: { fontSize: '15px', lineHeight: '22px', fontWeight: '400' } },
      emphasisXs: { value: { fontSize: '12px', lineHeight: '18px', fontWeight: '500' } },
      emphasisSm: { value: { fontSize: '13px', lineHeight: '20px', fontWeight: '500' } },
      emphasisMd: { value: { fontSize: '15px', lineHeight: '22px', fontWeight: '500' } },
      title: { value: { fontSize: '15px', lineHeight: '22px', fontWeight: '600' } },
      titleLg: { value: { fontSize: '18px', lineHeight: '24px', fontWeight: '600' } },
      headline: {
        value: {
          fontSize: '30px',
          lineHeight: '36px',
          fontWeight: '600',
          letterSpacing: '-0.02em',
        },
      },
    },
    tokens: {
      colors: {
        // Kalshi's green family: 400 = dark-mode `--green-x10` / `--brand-primary` (#28cc95),
        // 500 = light-mode `--green-x10` (#0ac285), 600/700 = its light `--green-x40`/`x50`,
        // 300/200 = its dark `x40`/`x50`; the tints either side are interpolated.
        brand: {
          50: { value: '#e8faf3' },
          100: { value: '#c9f4e4' },
          200: { value: '#7ee0bf' },
          300: { value: '#5cd8ae' },
          400: { value: '#28cc95' },
          500: { value: '#0ac285' },
          600: { value: '#08a370' },
          700: { value: '#067450' },
          800: { value: '#05553b' },
          900: { value: '#043d2b' },
          950: { value: '#02261b' },
        },
      },
    },
    semanticTokens: {
      colors: {
        // The design's colours (designs.ts): the page and its layers, the strokes, the surfaces,
        // the card's row bars and the brand, yes and no palettes. In the `current` design:
        //
        // - brand's focus ring is a component boundary too (1.4.11, 3:1), painted on MORE grounds
        //   than a border: the page, a card, `bg.subtle`, and — for the search field's `inside`
        //   ring — `surface.input`. Light 500 is 2.32:1 on white and 600 only 2.77:1 on
        //   `surface.input`, so light takes the 700 step `solid` and `fg` already use (5.80 on
        //   white, 4.95 on the search ground); dark keeps 400 (9.48:1 on the page). Its border is
        //   600 on white, 3.24:1 (500 would be 2.32:1).
        // - The page and its layers are Kalshi's `--surface-x10/x20/x30`. Chakra's defaults are
        //   merged, not replaced, so `bg.emphasized`, `bg.inverted` and the status tints stay
        //   built-in. Light `bg.subtle` is Kalshi's `--surface-foreground-opaque`; it is a page
        //   LAYER (panels, skeletons, Chakra's own recipes read it), not a hover fill — the tile
        //   sits on `surface.card` and only its stroke changes under the pointer.
        // - The strokes are alpha (Kalshi `--stroke-x40 / x30 / x20`): a card's resting border, a
        //   divider, and the border a card gets under the pointer. `border.*` is what Chakra's own
        //   recipes read (`borderWidth="1px"` with no colour resolves to `border.DEFAULT`), so the
        //   header rule and every `borderWidth` in the app pick these up without an edit.
        // - The surfaces are not a page layer (Kalshi `--container-x40`, `--fill-x60`,
        //   `--fill-x50`): a card's 2% tint, the 3% wash a nav item takes on hover, the search
        //   field's ground — alpha, so they look the same on the page and on a panel.
        //   `surface.header` is the header's and the bottom tab bar's ground: the page's own here,
        //   white over 클린's grey page (`--head`).
        // - The card's two outcome rows are Kalshi's `--green-x10` and `--blue-x10`, with the
        //   green's `x20` 12% tint. Row accents, not the yes/no palettes: the rows are labelled
        //   YES/NO in words (PLAN 11.2), so the colour carries no meaning the label does not.
        //   Neither bar is measured for 1.4.11 (light `first` is 2.32:1 on white): the bar's
        //   length repeats the number beside it, so it is redundant with text, which is the one
        //   case 1.4.11 exempts.
        ...designColors,
        // The one BUILT-IN palette this app paints `variant="solid"` on: the 마감 임박 countdown
        // badge (12px in the detail header; the card draws the same words as `orange.fg` text
        // since ADR-0041) and the admin 마감 지남 badge. Chakra
        // pairs white with orange.600 there — 3.56:1, the same 1.4.3 miss as the three palettes
        // above — so light moves to the 700 step (7.88:1). Dark already pairs a black label with
        // orange.500 (7.49:1) and is restated unchanged; the config is merged rather than
        // replaced, so `fg`/`subtle`/`muted`/`emphasized`/`focusRing`/`border` stay built-in.
        orange: {
          solid: { value: { _light: '{colors.orange.700}', _dark: '{colors.orange.500}' } },
          contrast: { value: { _light: 'white', _dark: 'black' } },
        },
        // The palette of every warning notice (WARNING_PALETTE above). Most of those notices hold
        // a 다시 시도 button (`variant="outline"`, no palette of its own), so the button's stroke
        // and focus ring are `yellow.border` / `yellow.focusRing` painted on the notice's
        // `yellow.subtle` — a component boundary, 1.4.11's 3:1. Chakra's 500 step is 1.79:1 on
        // light `yellow.100`, so light takes the 700 step (6.13:1); dark keeps Chakra's 500 (7.60:1
        // on `yellow.900`). The config is merged, so `fg`/`subtle`/`solid`/`contrast` stay
        // built-in (their pairs measured in contrast.test.ts).
        yellow: {
          border: { value: { _light: '{colors.yellow.700}', _dark: '{colors.yellow.500}' } },
          focusRing: { value: { _light: '{colors.yellow.700}', _dark: '{colors.yellow.500}' } },
        },
        // A warning LINE of text, not a notice (#66, ADR-0140 결정 2-23): the order panel's block,
        // D8, D7, 잔액 부족 and refusal lines and the 버리기 warning. Chakra's own `fg.warning` is
        // orange.600 in light — 3.56:1 on white, the 1.4.3 miss the `orange.solid` note above
        // describes — so light takes the 700 step (5.18:1 on white); dark keeps Chakra's 300. The
        // notices themselves stay `<Alert status="warning">`, yellow (ADR-0070). Measured on the
        // page, the panel and a card in contrast.test.ts.
        fg: {
          ...designColors.fg,
          warning: { value: { _light: '{colors.orange.700}', _dark: '{colors.orange.300}' } },
        },
        // The six text colours a post's writer picks (#46, ADR-0073; owner decision 2026-10-18:
        // a fixed palette drawn with values readable in either theme). The document stores the
        // name; these are what it paints, on the page ground: the 700 step on white and the 300
        // step on Kalshi's near-black (gray one step softer, 600/400), every one at least 4.5:1
        // (1.4.3, body text) — measured in contrast.test.ts. Not `colorPalette` tokens: a post
        // colour is text on the page, never a fill with a label on it.
        postText: {
          red: { value: { _light: '{colors.red.700}', _dark: '{colors.red.300}' } },
          orange: { value: { _light: '{colors.orange.700}', _dark: '{colors.orange.300}' } },
          green: { value: { _light: '{colors.green.700}', _dark: '{colors.green.300}' } },
          blue: { value: { _light: '{colors.blue.700}', _dark: '{colors.blue.300}' } },
          purple: { value: { _light: '{colors.purple.700}', _dark: '{colors.purple.300}' } },
          gray: { value: { _light: '{colors.gray.600}', _dark: '{colors.gray.400}' } },
        },
      },
      // The card's shape and the fonts, by design (designs.ts): `card` and Chakra's `l3` the
      // card's corner, `row`/`icon` and Chakra's `l2` a button's, a field's and a tile's, `pill`
      // the search field's and a chip's (Kalshi's `rounded-x20 / x30 / x40 / x50` in `current`);
      // the card's stroke and shadow, and a filled button's shadow.
      radii: Object.fromEntries(
        DESIGN_RADII.map((radius) => [radius, byDesign((set) => set.radii[radius])]),
      ),
      borderWidths: { card: byDesign((set) => set.borderWidths.card) },
      shadows: {
        card: byMode((set, mode) => set.shadows.card[mode]),
        button: byDesign((set) => set.shadows.button),
      },
      fonts: {
        body: byDesign((set) => set.fonts.body),
        heading: byDesign((set) => set.fonts.heading),
      },
    },
  },
});

export const system = createSystem(defaultConfig, config);
