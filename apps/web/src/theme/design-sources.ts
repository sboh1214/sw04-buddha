/**
 * Where the clean and 돌맹 designs come from (#396, ADR-0217): read by designs.test.ts, which
 * derives every value of `DESIGN_SETS` (designs.ts) from these by the rules written there and
 * proves each M15-D35 adjustment. Not imported by the app.
 */

/**
 * The mockup's CSS variables (docs/plan/07-beta-operations/buddha-ui.html, the two
 * `body[data-theme]` blocks and the `:root` fonts), spelled as the file spells them — a test reads
 * the file and holds these to it. The mockup is light only.
 */
export const MOCKUP = {
  font: '-apple-system,"Apple SD Gothic Neo","Pretendard","Noto Sans KR",sans-serif',
  clean: {
    bg: '#F4F6F8',
    card: '#fff',
    ink: '#17191C',
    sub: '#667085',
    line: '#E3E7EC',
    soft: '#F0F3F6',
    acc: '#3182F6',
    'acc-ink': '#fff',
    'acc-soft': '#E8F1FE',
    yes: '#1B64DA',
    'yes-bg': '#E8F1FE',
    'yes-line': '#BBD3F8',
    no: '#E5484D',
    'no-bg': '#FDECEC',
    'no-line': '#F5C2C4',
    warn: '#B7791F',
    'warn-bg': '#FDF4E3',
    r: '10px',
    'r-sm': '7px',
    'r-pill': '7px',
    bw: '1px',
    shadow: 'none',
    'btn-shadow': 'none',
    head: '#fff',
    tag: '#EEF1F5',
    tagink: '#51596A',
  },
  dolmaeng: {
    bg: '#FFF8EC',
    card: '#fff',
    ink: '#3B3226',
    sub: '#8E7F68',
    line: '#F0DFBC',
    soft: '#FFF1D6',
    acc: '#E8833A',
    'acc-ink': '#fff',
    'acc-soft': '#FFE9D2',
    yes: '#1F9A63',
    'yes-bg': '#DDF5E8',
    'yes-line': '#A9E3C4',
    no: '#E0504E',
    'no-bg': '#FFE3E1',
    'no-line': '#F5B8B6',
    warn: '#B7791F',
    'warn-bg': '#FFF0CC',
    r: '24px',
    'r-sm': '14px',
    'r-pill': '99px',
    bw: '3px',
    shadow: '0 5px 0 var(--line)',
    'btn-shadow': '0 4px 0 rgba(0,0,0,.14)',
    head: '#fff',
    tag: '#FFF1D6',
    tagink: '#C0651E',
  },
} as const;

export type MockupDesign = 'clean' | 'dolmaeng';

/**
 * The dark grounds of each design — a reading (ADR-0217, 오너 결정 아님), since the mockup has no
 * dark variant and M15-D35 asks both to have one. Each keeps its light set's hue family at the
 * lightness of today's dark (ADR-0041: a near-black page, a lighter panel and card, a lighter
 * field, light text): clean a cool gray, 돌맹 a warm brown. Named as the mockup names its light
 * variables; the accents and their labels are the mockup's own in both modes.
 */
export const DARK_BASE: Readonly<
  Record<
    MockupDesign,
    Readonly<Record<'bg' | 'card' | 'ink' | 'sub' | 'line' | 'soft' | 'tag' | 'head', string>>
  >
> = {
  clean: {
    bg: '#0f1216',
    card: '#1a1e24',
    ink: '#eceff3',
    sub: '#9aa4b2',
    line: '#2e353e',
    soft: '#22272e',
    tag: '#262c34',
    head: '#1a1e24',
  },
  dolmaeng: {
    bg: '#16120d',
    card: '#211b15',
    ink: '#f5ecdd',
    sub: '#b8a890',
    line: '#3a3128',
    soft: '#2a231b',
    tag: '#2a231b',
    head: '#211b15',
  },
};
