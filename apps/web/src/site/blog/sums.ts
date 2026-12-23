// The arithmetic behind the free tools.
/** People needed so that at least one of them meets a problem that a share `p` of people meet, with certainty `sure`. */
export const testers = (p: number, sure: number) => Math.ceil(Math.log(1 - sure) / Math.log(1 - p) - 1e-9);
export const found = (p: number, n: number) => 1 - (1 - p) ** n;

export type Rgb = [number, number, number];
export function rgb(hex: string): Rgb | null {
  const h = hex.trim().replace(/^#/, ""), full = /^[0-9a-f]{3}$/i.test(h) ? [...h].map((c) => c + c).join("") : h;
  return /^[0-9a-f]{6}$/i.test(full) ? ([0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb) : null;
}
export const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
/** WCAG's relative luminance and contrast ratio. */
const light = (c: Rgb) => { const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: Rgb, b: Rgb) => { const x = light(a), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** The closest shade of `text` that reaches `ratio` on `back`, going darker or lighter, whichever changes it least. */
export function nearest(text: Rgb, back: Rgb, ratio: number): Rgb | null {
  for (let k = 0; k <= 100; k++) for (const to of [0, 255]) { const c = text.map((v) => Math.round(v + ((to - v) * k) / 100)) as Rgb; if (contrast(c, back) >= ratio) return c; }
  return null;
}
/** Visitors for each version of an A/B test: two-sided, 95% confidence, 80% power, the usual formula for two shares. */
export function abSize(base: number, lift: number) {
  const a = base, b = base * (1 + lift), m = (a + b) / 2, z = 1.959964, w = 0.841621;
  return b >= 1 ? null : Math.ceil((z * Math.sqrt(2 * m * (1 - m)) + w * Math.sqrt(a * (1 - a) + b * (1 - b))) ** 2 / (b - a) ** 2);
}
