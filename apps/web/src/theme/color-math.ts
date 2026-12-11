/**
 * The colour arithmetic the design layer is measured with (#396, ADR-0217): WCAG 2.1 relative
 * luminance and contrast, a translucent colour painted over the ground behind it, and the search
 * M15-D35 asks for — a mockup colour that fails a contrast check moves to the nearest HSL lightness
 * at which it passes, keeping its hue and saturation. Pure functions on `#rrggbb` strings, so the
 * tests (contrast.test.ts, designs.test.ts) and a reader with a calculator get the same numbers.
 */

/** `#rrggbb` → its three 0..255 channels. */
export function channels(hex: string): [number, number, number] {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`not an #rrggbb colour: ${hex}`);
  return [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [
    number,
    number,
    number,
  ];
}

/** Three 0..255 channels (rounded and clamped) → `#rrggbb`, lower case. */
export function toHex([red, green, blue]: readonly [number, number, number]): string {
  const part = (value: number) =>
    Math.round(Math.min(255, Math.max(0, value)))
      .toString(16)
      .padStart(2, '0');
  return `#${part(red)}${part(green)}${part(blue)}`;
}

/** WCAG 2.1 relative luminance. */
export function luminance(hex: string): number {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [red, green, blue] = channels(hex);
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** WCAG 2.1 contrast ratio, 1..21. */
export function ratio(a: string, b: string): number {
  const one = luminance(a);
  const two = luminance(b);
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

/** `colour` at `alpha` over `behind`: what the browser paints for a translucent fill or a `/90`. */
export function over(colour: string, behind: string, alpha: number): string {
  const front = channels(colour);
  const back = channels(behind);
  return toHex([0, 1, 2].map((at) => front[at]! * alpha + back[at]! * (1 - alpha)) as never);
}

/** `to` mixed into `from` by `amount` (0 = `from`, 1 = `to`). */
export function mix(from: string, to: string, amount: number): string {
  return over(to, from, amount);
}

/**
 * A CSS colour as the theme writes it — `#rrggbb`, `white`/`black` (the keywords Chakra's own
 * `contrast` values use) or `rgba(r, g, b, a)` — painted over `behind`, as `#rrggbb`.
 */
export function paint(colour: string, behind: string): string {
  if (colour === 'white') return '#ffffff';
  if (colour === 'black') return '#000000';
  if (/^#[0-9a-f]{6}$/i.test(colour)) return colour.toLowerCase();
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(colour);
  if (rgba === null) throw new Error(`not a colour the theme writes: ${colour}`);
  const [, red, green, blue, alpha] = rgba;
  return over(toHex([Number(red), Number(green), Number(blue)]), behind, Number(alpha));
}

/** `#rrggbb` → HSL, each 0..1. */
function toHsl(hex: string): [number, number, number] {
  const [red, green, blue] = channels(hex).map((value) => value / 255) as [number, number, number];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  if (max === min) return [0, 0, lightness];
  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  const hue =
    max === red
      ? (green - blue) / delta + (green < blue ? 6 : 0)
      : max === green
        ? (blue - red) / delta + 2
        : (red - green) / delta + 4;
  return [hue / 6, saturation, lightness];
}

/** HSL, each 0..1 → `#rrggbb`. */
function fromHsl([hue, saturation, lightness]: readonly [number, number, number]): string {
  if (saturation === 0) return toHex([lightness * 255, lightness * 255, lightness * 255]);
  const q =
    lightness < 0.5
      ? lightness * (1 + saturation)
      : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (t: number) => {
    const at = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (at < 1 / 6) return p + (q - p) * 6 * at;
    if (at < 1 / 2) return q;
    if (at < 2 / 3) return p + (q - p) * (2 / 3 - at) * 6;
    return p;
  };
  return toHex([channel(hue + 1 / 3) * 255, channel(hue) * 255, channel(hue - 1 / 3) * 255]);
}

/**
 * The degrees between two colours' hues on the colour wheel, 0..180 — how far apart two palettes
 * read whatever their lightness. A grey has no hue: it is 180 from anything.
 */
export function hueDistance(a: string, b: string): number {
  const [hueA, saturationA] = toHsl(a);
  const [hueB, saturationB] = toHsl(b);
  if (saturationA === 0 || saturationB === 0) return 180;
  const degrees = Math.abs(hueA - hueB) * 360;
  return Math.min(degrees, 360 - degrees);
}

/** The HSL lightness steps the search takes: a tenth of a percent. */
const LIGHTNESS_STEPS = 1000;

/**
 * M15-D35: `hex` itself if it `passes`, otherwise the colour of the same hue and saturation at the
 * nearest HSL lightness that does — a tenth of a percent at a time, darker first when a darker and
 * a lighter step are equally near. Throws when no lightness passes.
 */
export function nearestPassingLightness(
  hex: string,
  passes: (candidate: string) => boolean,
): string {
  const start = hex.toLowerCase();
  if (passes(start)) return start;
  const [hue, saturation, lightness] = toHsl(start);
  for (let step = 1; step <= LIGHTNESS_STEPS; step += 1) {
    for (const candidate of [
      lightness - step / LIGHTNESS_STEPS,
      lightness + step / LIGHTNESS_STEPS,
    ]) {
      if (candidate < 0 || candidate > 1) continue;
      const colour = fromHsl([hue, saturation, candidate]);
      if (passes(colour)) return colour;
    }
  }
  throw new Error(`no lightness of ${hex} passes`);
}
