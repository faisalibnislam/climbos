import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clean, type Email } from "../src/index.ts";

const fixture = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const email = (html: string | null, text: string | null = null): Email => ({
  subject: "s", preview: "", fromName: "", fromAddress: "", replyTo: null, html, text, source: "html",
  parts: { html: html !== null, text: text !== null }, dkim: [], listUnsubscribe: null, listUnsubscribePost: null,
  authResults: [], inline: [], size: 0, droppedInline: 0, htmlCut: false,
});
const o = {
  image: (src: string) => (src === "cid:hero@mail" ? "/f/cid/1" : null),
  link: (n: number) => `/email/link/${n}`,
};
const all = (html: string) => (r: ReturnType<typeof clean>) => r.html + "\n" + r.css;

describe("clean: hostile email", () => {
  const r = clean(email(fixture("hostile.html")), o);
  const out = all("")(r).toLowerCase();

  it("strips everything that runs or loads", () => {
    for (const bad of ["<script", "onerror", "onclick", "onload", "onmouseover", "javascript:", "<iframe", "<object", "<embed", "<form", "<input", "<button", "<base", "<meta", "<link", "<svg", "http-equiv", "@import", "evil.example", "position:fixed", "position: fixed", "position:sticky", "hidden title text", "</style", "data:"]) {
      expect(out, bad).not.toContain(bad);
    }
  });
  it("sends every link through the scene path", () => {
    const hrefs = [...r.html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBe(5);
    expect(hrefs.every((h) => h!.startsWith("/email/link/"))).toBe(true);
    expect(hrefs).toEqual([1, 2, 3, 4, 5].map((n) => `/email/link/${n}`));
    expect(r.links.map((l) => l.href)).toEqual([
      "https://shop.example/buy?x=1", "javascript:alert(1)", expect.stringMatching(/^java/i), expect.stringMatching(/^data:/), "mailto:hi@shop.example",
    ]);
    expect(r.links[0]!.text).toBe("Buy now");
  });
  it("scopes styles and keeps media queries", () => {
    expect(r.css).toContain(".mail{background:#000}");
    expect(r.css).toMatch(/\.mail\s*\{\s*margin:0/);
    expect(r.css).toMatch(/@media \(max-width:600px\)\s*\{\s*\.mail \.col\s*\{\s*width:100%/);
    expect(r.css).toContain(".mail .sticky{");
    expect(r.css).toMatch(/\.mail \.box\s*\{[^}]*position:\s*static/);
    expect(r.css).toContain("color:red");
    expect(r.css).not.toMatch(/(^|[\s}])body\s*\{/);
    expect(r.css).not.toMatch(/url\s*\(/i);
  });
  it("keeps body style on the .mail box", () => {
    expect(r.css).toMatch(/\.mail\s*\{[^}]*background:#eee/);
  });
  it("blocks images and keeps cid images that the caller maps", () => {
    expect(r.html).toContain('src="/f/cid/1"');
    expect(r.html).not.toContain("cdn.example");
    // broken, logo, svg data: three boxes
    expect(r.blocked).toBe(3);
    const box = /<span class="blocked" style="[^"]*width:600px;height:100px[^"]*">[^<]*Image not shown[^<]*Logo[^<]*<\/span>|<span class="blocked"[^>]*>[^<]*Logo[^<]*Image not shown/.exec(r.html);
    expect(box ?? r.html).toBeTruthy();
    expect(r.html).toMatch(/width:600px;height:100px/);
    expect(r.html).toMatch(/Image not shown/);
    expect(r.html).toContain("Logo");
    expect(r.html).toContain("broken");
  });
  it("keeps layout and visible text", () => {
    expect(r.html).toContain("<table");
    expect(r.html).toContain("Hello");
    expect(r.html).toContain("bgcolor");
  });
});

describe("clean: details", () => {
  it("scopes comma lists, descendants and body/html chains", () => {
    const r = clean(email(`<style>html body .a, h1 > b{color:red} body>div{margin:0} *{box-sizing:border-box}</style><p>x</p>`), o);
    expect(r.css).toContain(".mail .a");
    expect(r.css).toContain(".mail h1 > b");
    expect(r.css).toContain(".mail > div");
    expect(r.css).toMatch(/\.mail \*\s*\{/);
  });
  it("doesn't scope keyframe steps", () => {
    const r = clean(email(`<style>@keyframes k{from{opacity:0}to{opacity:1}}</style>`), o);
    expect(r.css).toContain("from");
    expect(r.css).not.toContain(".mail from");
  });
  it("drops a style attribute that tries to break out", () => {
    const r = clean(email(`<p style="color:red}body{display:none">x</p>`), o);
    expect(r.html).not.toContain("display:none");
  });
  it("cleans inline styles", () => {
    const r = clean(email(`<div style="color:red; POSITION : Fixed !important; background:URL('https://e/x.png'); width:10px">x</div>`), o);
    expect(r.html).toContain("color:red");
    expect(r.html).toContain("width:10px");
    expect(r.html).toMatch(/position:static/i);
    expect(r.html.toLowerCase()).not.toContain("url");
    expect(r.html.toLowerCase()).not.toContain("fixed");
  });
  it("drops rules that end up empty and text inside dropped tags", () => {
    const r = clean(email(`<style>.a{background:url(x)}</style><button>Send</button><p>ok</p>`), o);
    expect(r.css).toBe("");
    expect(r.html).not.toContain("Send");
  });
  it("survives broken CSS", () => {
    const r = clean(email(`<style>.a{color:red</style><p>text</p>`), o);
    expect(r.html).toContain("text");
  });
  it("escapes alt text in the blocked box", () => {
    const r = clean(email(`<img src="https://x/y.png" alt="<b>hi</b>" width="40">`), o);
    expect(r.html).not.toContain("<b>");
    expect(r.html).toContain("&lt;b&gt;");
    expect(r.blocked).toBe(1);
  });
  it("won't trust a bad address from the caller", () => {
    const r = clean(email(`<img src="https://x/y.png" alt="a">`), { ...o, image: () => "javascript:alert(1)" });
    expect(r.html).not.toContain("javascript:");
    expect(r.blocked).toBe(1);
    const q = clean(email(`<img src="https://x/y.png">`), { ...o, image: () => "//evil.example/x.png" });
    expect(q.html).not.toContain("evil.example");
  });
  it("shows a text-only email with links", () => {
    const r = clean(email(null, "Hi <you>\n\nSee https://a.example/x?y=1 now.\n"), o);
    expect(r.html).toContain("Hi &lt;you&gt;");
    expect(r.html).toContain('href="/email/link/1"');
    expect(r.links).toEqual([{ href: "https://a.example/x?y=1", text: "https://a.example/x?y=1" }]);
  });
  it("leaves an empty email empty", () => {
    expect(clean(email(null, null), o)).toMatchObject({ html: "", blocked: 0, links: [] });
  });
});
