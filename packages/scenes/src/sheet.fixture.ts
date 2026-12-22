// What the tests of the slide and paper scenes share.
import { expect } from "vitest";
import type { Scene, SceneFile } from "./index.ts";

export const PIC = { svg: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>") };
export const json = (name: string, from: string, v: unknown): SceneFile => ({ name, mime: "application/json", from, bytes: new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v)) });
export const page = (s: Scene, path: string): string => {
  if (path === "/") return s.html;
  const f = s.files.get(path);
  if (f?.mime !== "text/html") throw new Error(`no page at ${path}`);
  return new TextDecoder().decode(f.bytes);
};
export const pages = (s: Scene) => ["/", ...[...s.files].filter(([, f]) => f.mime === "text/html").map(([p]) => p)];
export const titleOf = (html: string) => /<title>([^<]*)<\/title>/.exec(html)![1]!;
/** Every page is whole and quiet: one main part, one named set of links, no script, nothing from outside, and every link and picture leads somewhere in the scene. `typed` is for documents whose own words hold addresses. */
export function sound(s: Scene, typed = false) {
  for (const path of pages(s)) {
    const html = page(s, path);
    expect(html.match(/<main[ >]/g), path).toHaveLength(1);
    expect(html.match(/<nav /g), path).toHaveLength(1);
    expect(html, path).toMatch(/<nav aria-label="[^"]+"/);
    for (const [tag] of html.matchAll(/<[a-z][^>]*>/g)) expect(tag, path).not.toMatch(/^<(?:script|iframe|form|object|embed|link)\b|\son\w+=|href="javascript| title="/i);
    if (!typed) expect(html, path).not.toMatch(/https?:|@import|url\(/);
    for (const [img] of html.matchAll(/<img [^>]*>/g)) { expect(img, path).toMatch(/ alt="[^"]+"/); expect(img, path).toContain(`decoding="sync"`); }
    for (const [, r] of html.matchAll(/border-radius:([^;}]+)/g)) expect(parseFloat(r!), r).toBeLessThanOrEqual(12);
    for (const [, to] of html.matchAll(/ (?:href|src)="([^"]*)"/g)) expect(to === "/" || s.files.has(to!), `${path} -> ${to}`).toBe(true);
  }
}
