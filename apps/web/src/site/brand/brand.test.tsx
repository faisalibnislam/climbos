// The brand page may only show the brand as it is: the paths that move are the logo file's own, every animation ends on it, and every section can be reached.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GREENS as MARK_GREENS, LETTERS, LOGO, MARK, WORD } from "./art";
import { GREENS, ratio } from "./colors";
import { LogoReveal } from "./reveal";
import { lengthOf, SCORE, type Kind } from "./score";

const web = join(import.meta.dirname, "../../.."), file = (name: string) => readFileSync(join(web, "public/brand", `${name}.svg`), "utf8");
const drawn = (svg: string) => [...svg.matchAll(/<path [^>]*?\bd="([^"]+)"[^>]*? fill="([^"]+)"/g)].map((m) => `${m[2]} ${m[1]}`).sort();
const ours = (m: typeof LOGO, letters: string[], ink: string) => [`${MARK_GREENS.lime} ${m.lime}`, `${MARK_GREENS.leaf} ${m.leaf}`, ...m.treads.map((d) => `${MARK_GREENS.leaf} ${d}`), ...letters.map((d) => `${ink} ${d}`)].sort();

describe("the logo that moves", () => {
  it("is drawn with the paths and colors of the logo files", () => {
    expect(ours(LOGO, LETTERS, "black")).toEqual(drawn(file("climbos-logo")));
    expect(ours(LOGO, LETTERS, WORD.dark)).toEqual(drawn(file("climbos-logo-dark")));
    expect(ours(MARK, [], "")).toEqual(drawn(file("climbos-mark")));
    for (const [m, name] of [[LOGO, "climbos-logo"], [MARK, "climbos-mark"]] as const) for (const v of [`width="${m.w}"`, `height="${m.h}"`, `rx="${m.r}"`, `width="${m.size}"`, `fill="${MARK_GREENS.tile}"`]) expect(file(name)).toContain(v);
  });
  it.each(["signature", "short"] as Kind[])("has every part the %s reveal moves, and is whole without scripts", (kind) => {
    const html = renderToStaticMarkup(<LogoReveal kind={kind} />), parts = [...html.matchAll(/data-part="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(parts).size).toBe(parts.length);
    for (const m of SCORE[kind].moves) expect(parts).toContain(m.part);
    expect(html).not.toMatch(/opacity|transform/);
  });
  it("is slow enough to follow", () => {
    expect(lengthOf("signature")).toBeGreaterThanOrEqual(4000); expect(lengthOf("signature")).toBeLessThanOrEqual(5500);
    expect(lengthOf("short")).toBeGreaterThanOrEqual(1500); expect(lengthOf("short")).toBeLessThanOrEqual(2200);
  });
});
describe("the brand page", () => {
  const page = readFileSync(join(web, "src/app/(site)/brand/page.tsx"), "utf8");
  it("has a heading for every entry of its menu, in the same order", () => {
    const menu = [...page.slice(0, page.indexOf("];")).matchAll(/\{ id: "([^"]+)"/g)].map((m) => m[1]), parts = [...page.matchAll(/<Part id="([^"]+)"/g)].map((m) => m[1]);
    expect(menu).toEqual(parts); expect(parts).toHaveLength(11);
  });
  it("shows only pictures that exist", () => {
    for (const [, file] of page.matchAll(/file: "([a-z]+)", name/g)) for (const end of [".webp", "-m.webp", "-s.webp"]) expect(existsSync(join(web, "public/site/goods", file + end)), file).toBe(true);
    for (const [, file] of page.matchAll(/"((?:post|ad)-[a-z0-9-]+|story|link)"/g)) if (file !== "link" || page.includes('file="link"')) expect(existsSync(join(web, "public/site/social", `${file}.webp`)), file).toBe(true);
    for (const file of ["week", "ready", "paused", "code", "invited", "mentioned", "changed"]) expect(existsSync(join(web, "public/site/mail", `${file}.webp`)) && page.includes(`"${file}"`), file).toBe(true);
    for (const [, path] of page.matchAll(/(?:src|light|dark|mono|mark)[=:] ?"(\/(?:site|brand)\/[^"]+)"/g)) expect(existsSync(join(web, "public", path!)), path).toBe(true);
  });
  it("mixes a color with an opacity into its ground before it measures the contrast", () => {
    expect(ratio("#ffffff", "#000000")).toBeCloseTo(21); expect(ratio("rgb(22 24 21 / 0.64)", "#ffffff")).toBeCloseTo(5.35, 1);
    expect(GREENS.map((g) => g.hex)).toContain("#c3ef88");
  });
});
