// The public site says only what holds: every link leads somewhere, search results show whole titles, and the list of tests is the app's own.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TYPES } from "@/lib/test-types";
import sitemap from "../app/sitemap";
import { GUIDES } from "./guides";
import { EVERYTHING, KINDS } from "./kinds";
import { PAGES, picture } from "./pages";
import { asked, crumbs, meta } from "./seo";

const web = join(import.meta.dirname, "../.."), files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !f.includes(".test.") ? [p] : []; });
const source = [...files(join(web, "src/site")), ...files(join(web, "src/app/(site)"))].map((p) => [p.slice(web.length + 1), readFileSync(p, "utf8")] as const);
const paths = new Set<string>([...PAGES.map((p) => p.path), "/sample", "/sign-in", "/app"]);

describe("public pages", () => {
  it.each(PAGES.map((p) => [p.path, p] as const))("%s has a title and description that fit a search result, and a picture", (path, p) => {
    const title = (meta(path).title as { absolute: string }).absolute;
    expect(title.length).toBeLessThanOrEqual(60);
    expect(p.description.length).toBeGreaterThanOrEqual(65);
    expect(p.description.length).toBeLessThanOrEqual(160);
    expect(existsSync(join(web, "public", picture(path)))).toBe(true);
    expect(meta(path).alternates?.canonical).toBe(path);
  });
  it("has no title or description twice", () => {
    for (const k of ["path", "title", "description", "name"] as const) expect(new Set(PAGES.map((p) => p[k])).size).toBe(PAGES.length);
  });
  it("has a page for every address, and lists all of them for search engines", () => {
    for (const { path } of PAGES) {
      const made = path.startsWith("/guides/") ? GUIDES.some((g) => g.path === path) : path.startsWith("/test/") ? KINDS.some((k) => k.path === path) : existsSync(join(web, "src/app/(site)", path, "page.tsx"));
      expect(made, path).toBe(true);
    }
    expect(sitemap().map((s) => new URL(s.url).pathname).sort()).toEqual([...PAGES.map((p) => p.path), "/sample"].sort());
  });
  it("links only to pages that exist", () => {
    let seen = 0;
    for (const [file, text] of source) for (const [, to] of text.matchAll(/(?:href=|href: |path: |, )"(\/[a-z][^"#?]*)/g)) if (!to!.startsWith("/site/")) { seen++; expect(paths.has(to!) || to!.startsWith("/app/") || to!.startsWith("/.well-known"), `${file} links to ${to}`).toBe(true); }
    expect(seen).toBeGreaterThan(40);
  });
  it("names every type of test the app has, and no other", () => {
    expect(EVERYTHING.flatMap((g) => g.types.map(([n]) => n)).sort()).toEqual(TYPES.map((t) => t.title).sort());
  });
  it("never mentions the Mac app, local MCP or a model by name", () => {
    for (const [file, text] of source) for (const bad of [/mac app/i, /macOS/, /local MCP/i, /\b(Opus|Sonnet|Haiku|Fable)\b/, /webgrade/i, /Climbos|ClimbOS/]) expect(text.match(bad)?.[0], file).toBeUndefined();
  });
  it("tells search engines the facts in the form they read", () => {
    expect(asked([["Q?", "A."]]).mainEntity[0]).toEqual({ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } });
    expect(crumbs([["Guides", "/guides"]]).itemListElement.map((i) => i.position)).toEqual([1, 2]);
  });
});
