// The public site says only what holds: every link leads somewhere, search results show whole titles, and the list of tests is the app's own.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TYPES } from "@/lib/test-types";
import sitemap from "../app/sitemap";
import { GUIDES } from "./guides";
import { made } from "../../content/build.mjs";
import { LISTS } from "./blog/lists";
import posts from "./blog/posts.json";
import { abSize, contrast, found, hex, nearest, rgb, testers } from "./blog/sums";
import { EVERYTHING, KINDS } from "./kinds";
import { PAGES, picture } from "./pages";
import { asked, crumbs, meta as metaOf } from "./seo";
// The lists are read as they are while the API is open to everyone.
vi.mock("server-only", () => ({}));
vi.mock("@/site/state", () => ({ openings: async () => ({ signUp: true, buying: true, api: true }) }));

const web = join(import.meta.dirname, "../.."), files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !f.includes(".test.") ? [p] : []; });
const source = [...files(join(web, "src/site")), ...files(join(web, "src/app/(site)"))].map((p) => [p.slice(web.length + 1), readFileSync(p, "utf8")] as const);
const more = [...posts.posts.map((p) => `/blog/${p.slug}`), ...posts.compare.map((p) => `/compare/${p.slug}`), ...LISTS.map((l) => `/checklists/${l.slug}`)];
const paths = new Set<string>([...more, ...PAGES.map((p) => p.path), "/sign-in", "/app"]);

describe("public pages", () => {
  it.each(PAGES.map((p) => [p.path, p] as const))("%s has a title and description that fit a search result, and a picture", (path, p) => {
    const title = (metaOf(path).title as { absolute: string }).absolute;
    expect(title.length).toBeLessThanOrEqual(60);
    expect(p.description.length).toBeGreaterThanOrEqual(65);
    expect(p.description.length).toBeLessThanOrEqual(160);
    expect(existsSync(join(web, "public", picture(path)))).toBe(true);
    expect(metaOf(path).alternates?.canonical).toBe(path);
  });
  it("has no title or description twice", () => {
    for (const k of ["path", "title", "description", "name"] as const) expect(new Set(PAGES.map((p) => p[k])).size).toBe(PAGES.length);
  });
  it("has a page for every address, and lists all of them for search engines", async () => {
    for (const { path } of PAGES) {
      const made = path.startsWith("/guides/") ? GUIDES.some((g) => g.path === path) : path.startsWith("/test/") ? KINDS.some((k) => k.path === path) : path.startsWith("/tools/") ? readFileSync(join(web, "src/site/blog/toolbox.tsx"), "utf8").includes(`path: "${path}"`) : existsSync(join(web, "src/app/(site)", path, "page.tsx"));
      expect(made, path).toBe(true);
    }
    expect((await sitemap()).map((s) => new URL(s.url).pathname).sort()).toEqual([...PAGES.map((p) => p.path), ...more].sort());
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

describe("the blog and its resources", () => {
  it("shows the posts as they are written in content/", () => expect(posts, "run node content/build.mjs").toEqual(JSON.parse(JSON.stringify(made()))));
  it("has 50 posts, each with a title that fits, its pictures and real posts to read next", () => {
    expect(posts.posts).toHaveLength(50);
    const slugs = new Set(posts.posts.map((p) => p.slug));
    for (const p of [...posts.posts, ...posts.compare]) {
      expect(`${p.title} · climbOS`.length, p.slug).toBeLessThanOrEqual(65);
      for (const n of p.next) expect(slugs.has(n) && n !== p.slug, `${p.slug} → ${n}`).toBe(true);
    }
    for (const s of slugs) for (const end of [".webp", "-s.webp", ".jpg"]) expect(existsSync(join(web, "public/blog", s + end)), s + end).toBe(true);
    expect(new Set([...posts.posts, ...posts.compare].map((p) => p.description)).size).toBe(55);
  });
  it("links only to our own pages that exist, and never names what we don't", () => {
    for (const p of [...posts.posts, ...posts.compare]) {
      for (const [, to] of p.body.matchAll(/\]\((\/[^)#]*)/g)) expect(paths.has(to!), `${p.slug} → ${to}`).toBe(true);
      expect(p.body, p.slug).not.toMatch(/mac app|local mcp|webgrade|\b(Opus|Sonnet|Haiku|Fable)\b|Climbos|ClimbOS/);
    }
  });
  it("gets the sums of the free tools right", () => {
    expect([testers(0.31, 0.84), testers(0.31, 0.85), testers(0.1, 0.9)]).toEqual([5, 6, 22]);
    expect(found(0.31, 5)).toBeCloseTo(0.8436, 4);
    expect(contrast(rgb("#000")!, rgb("#ffffff")!)).toBeCloseTo(21, 5); expect(contrast(rgb("767676")!, rgb("#fff")!)).toBeCloseTo(4.54, 2); expect(rgb("#12345")).toBeNull();
    const c = nearest(rgb("#94c256")!, rgb("#fff")!, 4.5)!; expect(contrast(c, rgb("#fff")!)).toBeGreaterThanOrEqual(4.5); expect(hex(c)).toMatch(/^#[0-9a-f]{6}$/);
    expect(abSize(0.05, 0.2)).toBe(8158); expect(abSize(0.02, 1)).toBe(1141); expect(abSize(0.6, 0.9)).toBeNull();
  });
});
