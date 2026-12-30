// The public site says only what holds: every link leads somewhere, search results show whole titles, and the list of tests is the app's own.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { COMING } from "@climbos/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { typeLook, TYPES } from "@/lib/test-types";
import sitemap from "../app/sitemap";
import { GUIDES } from "./guides";
import { made } from "../../content/build.mjs";
import { LISTS } from "./blog/lists";
import posts from "./blog/posts.json";
import { abSize, contrast, found, hex, nearest, rgb, testers } from "./blog/sums";
import { arrived, isOpen, now, openPages } from "./coming";
import { everything, KINDS, SOON } from "./kinds";
import { creditRows, USUAL } from "./made/credits";
import { sample } from "./made/sample";
import { toast } from "./made/samples";
import { MADE } from "./made/words";
import { page, PAGES, picture, type Path } from "./pages";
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
      const made = path.startsWith("/guides/") ? GUIDES.some((g) => g.path === path) : path.startsWith("/test/") ? [...KINDS, ...MADE].some((k) => k.path === path) : path.startsWith("/tools/") ? readFileSync(join(web, "src/site/blog/toolbox.tsx"), "utf8").includes(`path: "${path}"`) : existsSync(join(web, "src/app/(site)", path, "page.tsx"));
      expect(made, path).toBe(true);
    }
    expect((await sitemap()).map((s) => new URL(s.url).pathname).sort()).toEqual([...openPages().map((p) => p.path), ...more].sort());
  });
  it("links only to pages that exist", () => {
    let seen = 0;
    for (const [file, text] of source) for (const [, to] of text.matchAll(/(?:href=|href: |path: |, )"(\/[a-z][^"#?]*)/g)) if (!to!.startsWith("/site/")) { seen++; expect(paths.has(to!) || to!.startsWith("/app/") || to!.startsWith("/.well-known"), `${file} links to ${to}`).toBe(true); }
    expect(seen).toBeGreaterThan(40);
  });
  it("starts nothing for people who ask for less motion", () => {
    // Whatever a stylesheet says for them may stop or fade things, and never sets one moving.
    for (const file of ["src/site/home/home.css", "src/site/brand/brand.css", "src/site/mock/mock.css"]) {
      const css = readFileSync(join(web, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const { index } of css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{/g)) {
        let depth = 1, end = css.indexOf("{", index) + 1; const from = end;
        while (depth) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0, end++;
        const rules = css.slice(from, end - 1);
        expect(rules, file).not.toMatch(/@keyframes/);
        for (const [, how] of rules.matchAll(/animation:\s*([^;}]+)/g)) expect(how!.trim(), file).toBe("none");
      }
    }
  });
  it("names every type of test the app has, and no other", () => {
    expect(everything().flatMap((g) => g.types.map(([n]) => n)).sort()).toEqual(TYPES.map((t) => t.title).sort());
  });
  it("never mentions the Mac app, local MCP or a model by name", () => {
    for (const [file, text] of source) for (const bad of [/mac app/i, /macOS/, /local MCP/i, /\b(Opus|Sonnet|Haiku|Fable)\b/, /webgrade/i, /Climbos|ClimbOS/, ...(file.startsWith("src/site/made/") ? [/gemini|google|convex/i] : [])]) expect(text.match(bad)?.[0], file).toBeUndefined();
  });
  it("tells search engines the facts in the form they read", () => {
    expect(asked([["Q?", "A."]]).mainEntity[0]).toEqual({ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } });
    expect(crumbs([["Guides", "/guides"]]).itemListElement.map((i) => i.position)).toEqual([1, 2]);
  });
});

describe("pages about types that aren't open yet", () => {
  const LATER = ["/test/videos", "/test/music-and-audio", "/test/writing", "/test/ideas-and-names", "/test/competitors", "/test/jobs-and-career", "/test/everyday"], address = async () => (await sitemap()).map((s) => new URL(s.url).pathname);
  const params = async () => { vi.resetModules(); const { generateStaticParams } = await import("../app/(site)/test/[kind]/page"); return generateStaticParams().map((p) => `/test/${p.kind}`); };
  afterEach(() => vi.unstubAllEnvs());
  it("don't exist while a type they are about is coming, and the site is as it was", async () => {
    vi.stubEnv("CLIMBOS_COMING", "");
    // Once the types are out of COMING there is nothing left to hide.
    if (!COMING.length) return;
    expect(arrived()).toEqual([]);
    for (const path of LATER) expect([isOpen(page(path as Path)), (await address()).includes(path), (await params()).includes(path)], path).toEqual([false, false, false]);
    expect(await params()).toEqual(KINDS.map((k) => k.path));
    expect(everything()).toHaveLength(7);
    expect(now("/test")).toBe(page("/test"));
  });
  it("are all there once the types can be started, with an address, a line in the sitemap and every type in the list", async () => {
    vi.stubEnv("CLIMBOS_COMING", "1");
    expect(arrived()).toEqual(LATER);
    for (const path of LATER) expect([(await address()).includes(path), (await params()).includes(path)], path).toEqual([true, true]);
    expect(now("/test").description).toBe(page("/test").later!.description);
    expect(now("/test").description.length).toBeLessThanOrEqual(160);
    // Each group of them has a page, which waits for the very types the list names.
    for (const [group, path] of [["Jobs and career", "/test/jobs-and-career"], ["Everyday", "/test/everyday"]] as const) expect(page(path).waits).toEqual(SOON.find((g) => g.group === group)!.types.map(([id]) => id));
    // Every type that is still coming is named by the app's own name.
    expect(SOON.flatMap((g) => g.types.map(([id]) => id)).sort()).toEqual(expect.arrayContaining([...COMING].sort()));
    for (const [id, name] of SOON.flatMap((g) => g.types)) expect(name).toBe(typeLook(id).title);
  });
  it("are each reached from the menus, the list of kinds and the page about everything", () => {
    for (const path of LATER) for (const file of ["src/site/chrome.tsx", "src/site/home/tests.tsx"]) expect(source.find(([f]) => f === file)![1], `${file} leads to ${path}`).toContain(`"${path}"`);
  });
});

describe("the pages about jobs and everyday life", () => {
  const all = (path: string) => JSON.stringify(MADE.find((m) => m.path === path));
  it("never promise a job, a guest or a gift", () => {
    expect(all("/test/jobs-and-career")).not.toMatch(/get (?:you )?(?:hired|the job|more interviews)|land (?:a|the) job|dream job|stand out|better than other/i);
    expect(MADE.find((m) => m.path === "/test/jobs-and-career")!.limit.text).toMatch(/don’t predict/);
    expect(MADE.find((m) => m.path === "/test/everyday")!.limit.text).toMatch(/don’t predict/);
  });
  it("draw what the made-up tests counted", () => {
    const cv = sample("cv").run.visits.map((v) => v.interview!.intent), left = sample("speech").run.visits.map((v) => v.steps.length);
    expect([cv.filter((i) => i === "act_now").length, cv.filter((i) => i === "maybe_later").length, cv.filter((i) => i === "unlikely").length]).toEqual([3, 2, 1]);
    // The engine cut the toast into these parts itself.
    expect(toast.map((p) => p.title)).toEqual(["Opening", "Thank you", "The goat", "Ida"]);
    expect([1, 2, 3, 4].map((part) => left.filter((n) => n >= part).length)).toEqual([6, 6, 4, 3]);
  });
});

describe("what the pages about new types show", () => {
  it("are parts of real reports, with every part there", () => {
    for (const m of MADE) for (const s of m.shown) {
      const { html, run } = sample(s);
      expect(html.length, m.path).toBeGreaterThan(800);
      // Nothing leads to a report that isn't there, and nobody is a customer.
      expect(html).not.toMatch(/href="#/);
      expect(run.visits).toHaveLength(6);
    }
  });
  it("say what the test can't tell, and that the work is made up", () => {
    for (const m of MADE) { expect(m.limit.text.length, m.path).toBeGreaterThan(120); expect(m.madeUp).toMatch(/made up|we made/i); expect(m.asked.length).toBeGreaterThanOrEqual(3); expect(m.story.length).toBeGreaterThanOrEqual(3); }
  });
  it("take their credits from the estimates, never from a typed number", () => {
    const rows = creditRows(USUAL);
    expect(Object.keys(rows).sort()).toEqual(MADE.map((m) => m.path).sort());
    for (const all of Object.values(rows)) for (const r of all) { expect(r.credits[0]).toBeGreaterThan(0); expect(r.credits[1]).toBeGreaterThan(r.credits[0]); }
    for (const [file, text] of source) if (file.startsWith("src/site/made/")) expect(text.match(/\d+ credits/)?.[0], file).toBeUndefined();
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
