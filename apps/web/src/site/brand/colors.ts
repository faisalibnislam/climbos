// The colors as the design tokens have them, so the page can't say something else than the site.
import { tokens } from "@climbos/design-tokens";
import { contrast, rgb } from "../blog/sums";

const { light, dark } = tokens.color as unknown as Record<"light" | "dark", Record<string, string>>;
/** A token's value in one theme. A few stay the same in the dark, and are only listed once. */
export const value = (name: string, theme: "light" | "dark" = "light") => (theme === "dark" ? dark![name] : undefined) ?? light![name]!;
export const GREENS: { name: string; token: string; hex: string; use: string }[] = [
  { name: "Spring lime", token: "lime", hex: value("lime"), use: "The sky behind headlines, and the button for the next step" },
  { name: "Leaf", token: "leaf", hex: value("leaf"), use: "Steps and treads in the logo, progress lines, dots. Not for text" },
  { name: "Logo green", token: "brand.green", hex: tokens.brand.green, use: "The upper corner of the mark, and the darker hills" },
  { name: "Sage", token: "sage", hex: value("sage"), use: "Links, good news and the focus ring" },
  { name: "Pine", token: "pine", hex: value("pine"), use: "The darkest hill in front" },
  { name: "Lime ink", token: "lime-ink", hex: value("lime-ink"), use: "Words on lime, and the dark button" },
  { name: "Night green", token: "ink", hex: "#171f13", use: "The footer and the dark bands of the site" },
];
export const NEUTRALS: [name: string, token: string, use: string][] = [
  ["Ink", "fg", "Headlines, text, figures"], ["Second ink", "fg-2", "Descriptions and helper text"], ["Third ink", "fg-3", "Placeholders and small icons"],
  ["Surface", "surface", "Pages, cards and menus"], ["Sunken surface", "surface-2", "Panels inside a page"], ["Shell", "shell", "Behind the app’s page"], ["Line", "line-2", "Borders of cards and buttons"],
];
export const SIGNALS: [name: string, token: string, wash: string, use: string][] = [
  ["Good", "sage", "lime-soft", "Grades A and B, what works"], ["Careful", "amber", "amber-soft", "Grades C and D, medium problems"], ["Bad", "red", "red-soft", "Grade F, critical problems, errors"], ["For information", "blue", "blue-soft", "Neutral notes"],
];
/** "#c3ef88" as "195, 239, 136". */
export const triple = (hex: string) => rgb(hex)!.join(", ");
/** The contrast of words on a ground. A color with an opacity is mixed with the ground first, as the screen does it. */
export function ratio(words: string, ground: string) {
  const g = rgb(ground)!, m = words.match(/^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/), a = m ? Number(m[4]) : 1, c = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : rgb(words)!;
  return contrast(c.map((v, n) => Math.round(v * a + g[n]! * (1 - a))) as [number, number, number], g);
}
