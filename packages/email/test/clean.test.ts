import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clean, type Cleaned, type CleanOptions, type Email } from "../src/index.ts";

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
    expect(r.css).toMatch(/@media \(max-width:600px\)\s*\{\s*\.mail \.m-col\s*\{\s*width:100%/);
    expect(r.css).toContain(".mail .m-sticky{");
    expect(r.css).toMatch(/\.mail \.m-box\s*\{[^}]*position:\s*static/);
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
    expect(r.html).toContain('<span class="blocked" style="display:inline-block;overflow:hidden;width:600px;height:100px">Image not shown: Logo</span>');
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
    expect(r.css).toContain(".mail .m-a");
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
  it("asks the caller about a relative picture too, so a web version's pictures can be found", () => {
    const asked: string[] = [];
    const r = clean(email(`<img src="img/hero.png" alt="Hero"><img src="data:image/png;base64,AAAA" alt="Data">`), { ...o, image: (src) => { asked.push(src); return src === "img/hero.png" ? "/f/r/1" : null; } });
    expect(asked).toContain("img/hero.png");
    expect(r.html).toContain(`src="/f/r/1"`);
    expect(r.html).not.toContain("data:");
    expect(r.blocked).toBe(1);
  });
  it("shows a text-only email with links", () => {
    const r = clean(email(null, "Hi <you>\n\nSee https://a.example/x?y=1 now.\n"), o);
    expect(r.html).toContain("Hi &lt;you&gt;");
    expect(r.html).toContain('href="/email/link/1"');
    expect(r.links).toEqual([{ href: "https://a.example/x?y=1", text: "https://a.example/x?y=1" }]);
    // A mail app makes a link of a bare address too, and of nothing that only looks like one.
    const bare = clean(email(null, "See www.lark.example/work, samlee.design or github.com/sam. Mail sam@lark.example. Node.js, e.g. v1.2.3 and file.pdf, 9.30am."), o);
    expect(bare.links.map((l) => [l.href, l.text])).toEqual([["https://www.lark.example/work", "www.lark.example/work"], ["https://samlee.design", "samlee.design"], ["https://github.com/sam", "github.com/sam"], ["mailto:sam@lark.example", "sam@lark.example"]]);
  });
  it("leaves an empty email empty", () => {
    expect(clean(email(null, null), o)).toMatchObject({ html: "", blocked: 0, links: [] });
  });
});

describe("clean: fix round 1", () => {
  const css = (c: string) => clean(email(`<style>${c}</style><p>x</p>`), o).css;
  const inline = (st: string) => clean(email(`<div style="${st}">x</div>`), o).html;

  it("keeps position only when it is plainly static, relative or absolute", () => {
    for (const c of [".a{--p:fixed;position:var(--p);top:0}", ".a{position:env(nope, fixed)}", "body{--p:fixed;position:var(--p)}", ".a{position:sticky}", ".a{position:inherit}", ".a{position:var(--x,fixed)!important}"]) {
      const out = css(c);
      expect(out, c).toMatch(/position:static/);
      expect(out, c).not.toMatch(/position:(?:var|env|fixed|sticky|inherit)/);
    }
    expect(inline("--q:fixed;position:var(--q)")).toMatch(/position:static/);
    expect(inline("position:env(x,fixed)")).not.toMatch(/fixed|env/);
    expect(css(".a{position:relative}")).toContain("position:relative");
    expect(css(".a{position:ABSOLUTE !important}")).toMatch(/position:ABSOLUTE !important/i);
  });
  it("never lets a selector reach siblings of the message", () => {
    const out = css("body ~ *{display:none} body + .bar{opacity:0} ~ .toolbar{visibility:hidden} + div{color:red} > p{x:y} html > body ~ i{a:b} .ok ~ .fine{color:red}");
    expect(out).not.toMatch(/display:none|opacity:0|visibility|color:red}.*color:red/);
    expect(out).not.toMatch(/\.mail\s*[~+]/);
    expect(out).toContain(".mail .m-ok ~ .m-fine");
  });
  it("drops nested rules in CSS and inline styles", () => {
    expect(css(".a{color:red; & ~ .b{color:blue} :root &{color:green}}")).toBe(".mail .m-a{color:red}");
    const h = inline("color:red; .x{position:absolute}");
    expect(h).toContain("color:red");
    expect(h).not.toMatch(/undefined|\.x|absolute/);
  });
  it("prefixes classes and ids so the email can't reuse the scene's names", () => {
    const r = clean(email(`<style>.reply-btn,#bar .x{background:red} [class~=reply]{a:b} .sm\\:w{c:d}</style><a href="https://a" class="reply-btn sm:w" id="bar">go</a>`), o);
    expect(r.html).toContain('class="m-reply-btn m-sm:w"');
    expect(r.html).toContain('id="m-bar"');
    expect(r.css).toContain(".mail .m-reply-btn");
    expect(r.css).toContain(".mail #m-bar .m-x");
    expect(r.css).toContain(".m-sm\\:w");
    expect(r.css).not.toMatch(/\.reply-btn|#bar /);
  });
  it("keeps link text with its link when anchors nest or stay open", () => {
    const n = clean(email(`<a href="https://a">A<a href="https://b">B</a></a><a href="https://c">C</a>`), o);
    expect(n.links.map((l) => [l.href, l.text])).toEqual([["https://a", "A"], ["https://b", "B"], ["https://c", "C"]]);
    const u = clean(email(`<head><a href="https://h">Head</a></head><a href="https://one">One &amp; two</a><template><a href="https://t">T</a></template><a href="https://two">Two`), o);
    expect(u.links.map((l) => [l.href, l.text])).toEqual(u.html.match(/\/email\/link\/\d+/g)!.map((p, i) => [u.links[i]!.href, expect.any(String)]));
    const one = u.links.find((l) => l.href === "https://one");
    expect(one?.text).toBe("One & two");
    expect(u.links.find((l) => l.href === "https://two")?.text).toBe("Two");
  });
  it("prefixes keyframe names and the animations that use them", () => {
    const r = clean(email(`<style>@keyframes spin{to{opacity:0}} .a{animation:spin 1s infinite;animation-name:spin}</style><i style="animation:spin 2s">x</i>`), o);
    expect(r.css).toContain("@keyframes m-spin");
    expect(r.css).toContain("animation:m-spin 1s infinite");
    expect(r.css).toContain("animation-name:m-spin");
    expect(r.html).toContain("animation:m-spin 2s");
  });
  it("keeps font names that contain the word binding", () => {
    expect(css('.a{font-family:"Binding Sans";color:red}')).toContain('font-family:"Binding Sans"');
    expect(css(".a{-moz-binding:url(x);behavior:foo}")).toBe("");
  });
  it("exports its types", () => {
    const opts: CleanOptions = o;
    const r: Cleaned = clean(email("<p>x</p>"), opts);
    expect(r.html).toContain("x");
  });
});

describe("clean: fix round 2", () => {
  const css = (c: string) => clean(email(`<style>${c}</style><p>x</p>`), o).css;

  it("drops sibling selectors behind a compound root or a comment", () => {
    for (const sel of [
      "body:not(.x) ~ *", "body[class] + *", "body/**/~*", "body/* */+div", "body:is(*) ~ div", ":root.x ~ *", "body#a ~ *", "body.a+*",
      "html > body ~ *", "body\n~ *",
    ]) {
      const out = css(`${sel}{display:none}`);
      expect(out, sel).toBe("");
      expect(css(`@media screen{${sel}{display:none}}`), `media ${sel}`).toBe("");
      expect(css(`.ok, ${sel}{display:none}`), `list ${sel}`).toBe(".mail .m-ok{display:none}");
    }
  });
  it("keeps the harmless root forms", () => {
    expect(css("html > body > p{c:red}")).toBe(".mail > p{c:red}");
    expect(css("body:not(.x){c:red}")).toBe(".mail:not(.m-x){c:red}");
    expect(css(":root > *{c:red}")).toBe(".mail > *{c:red}");
    expect(css(":has(~ *){c:red}")).toBe(".mail :has(~ *){c:red}");
    expect(css("body .a ~ .b{c:red}")).toBe(".mail .m-a ~ .m-b{c:red}");
    expect(css("body\\7e *{c:red}")).toBe(".mail body\\7e *{c:red}");
    expect(css("html > head + body{c:red}")).toBe(".mail > head + body{c:red}");
  });
  it("leaves the blocked box's class alone but prefixes the email's own", () => {
    const r = clean(email(`<img src="https://x/y.png" alt="A"><p class="blocked">mine</p>`), o);
    expect(r.html).toContain('<span class="blocked" style=');
    expect(r.html).toContain('<p class="m-blocked">');
    const f = clean(email(`<div data-b="1" class="blocked">x</div>`), o);
    expect(f.html).toContain('class="m-blocked"');
  });
  it("prefixes quoted and escaped keyframe names", () => {
    const r = css('@keyframes "pulse"{to{opacity:0}} @keyframes \\70ulse2{to{opacity:0}} .a{animation:"pulse" 1s;animation-name:\\70ulse2}');
    expect(r).toContain("@keyframes m-pulse{");
    expect(r).toContain("@keyframes m-pulse2{");
    expect(r).toContain("animation:m-pulse 1s");
    expect(r).toContain("animation-name:m-pulse2");
  });
  it("matches link text to links when a discarded anchor closes", () => {
    const r = clean(email(`<a href="https://one">One <noscript><a href="https://h">x</a></noscript> tail</a><a href="https://two">Two</a>`), o);
    expect(r.links.map((l) => l.text)).toEqual(["One tail", "Two"]);
    const s = clean(email(`<head></a></head><a href="https://one">One</a> after <a href="https://two">Two</a>`), o);
    expect(s.links.map((l) => l.text)).toEqual(["One", "Two"]);
  });
  it("gives a link with only a blocked image its alt text", () => {
    const r = clean(email(`<a href="https://a"><img src="https://x/y.png" alt="Shop"></a><a href="https://b">B</a>`), o);
    expect(r.links.map((l) => l.text)).toEqual(["Shop", "B"]);
    expect(r.html).toContain("Image not shown: Shop");
  });
});

describe("clean: small fixes", () => {
  const run = (h: string) => clean(email(h), o);

  it("ignores a <style> inside an HTML comment", () => {
    const r = run(`<!-- <style>.a{color:red}</style> --><!--[if mso]><style>.b{color:red}</style><![endif]--><!--[if !mso]><!--><style>.c{color:red}</style><!--<![endif]--><style><!-- .d{color:red} --></style><p>x</p>`);
    expect(r.css).toBe(".mail .m-c{color:red}\n.mail .m-d{color:red}");
  });
  it("still ignores a <style> that never closes", () => {
    expect(run(`<p>x</p><style>.a{color:red}`).css).toBe("");
  });
  it("keeps percentage sizes on a blocked picture's box", () => {
    expect(run(`<img src="https://x/y.png" width="100%" height="50 %">`).html).toContain("width:100%;height:50%");
    expect(run(`<img src="https://x/y.png" width="900%">`).html).toContain("width:100%;height:60px");
    expect(run(`<img src="https://x/y.png" width="100%;position:fixed">`).html).toContain("width:160px");
  });
  it("labels a link that is only a picture with no alt text", () => {
    const r = run(`<a href="https://www.shop.example/a?b=1"><img src="cid:hero@mail"></a><a href="mailto:hi@shop.example"><img src="https://x/y.png" alt=""></a><a href="#top"><img src="https://x/y.png"></a><a href="https://a.example">Read <img src="https://x/y.png"></a><a href="https://b.example"></a>`);
    expect(r.links.map((l) => l.text)).toEqual(["Link to shop.example", "Email to hi@shop.example", "Link", "Read", ""]);
  });
});

describe("clean: a colour behind a picture (E16)", () => {
  // White words on a dark band were left white on white when the band's picture was taken out together with its colour.
  const style = (css: string) => /style="([^"]*)"/.exec(clean(email(`<div style="${css}">Hi</div>`), o).html)?.[1] ?? "";
  it("keeps the colour and never the picture", () => {
    expect(style("background:#123456 url(https://evil.example/a.png) no-repeat center;color:#fff")).toBe("background:#123456;color:#fff");
    expect(style("background:url('https://evil.example/a.png') navy")).toBe("background:navy");
    expect(style("background:url(&quot;https://evil.example/a(1).png&quot;) center / cover, rgb(10, 20, 30)")).toBe("background:rgb(10, 20, 30)");
    expect(clean(email("<style>.a{background:#0a0 url(//evil.example/x)}</style><p class=a>Hi</p>"), o).css).toContain("background:#0a0");
  });
  it("still drops the whole line when it has no colour, or hides something else", () => {
    for (const css of ["background:url(//evil.example/x)", "background:url(//evil.example/x) no-repeat center top / cover", "background-image:url(//evil.example/x)", "background:#123 image-set(url(//evil.example/x) 1x)", "background:#123 expression(alert(1))", "background:u\\72l(//evil.example/x)"])
      expect([css, style(css)]).toEqual([css, ""]);
    expect(style("background:#123 u\\72l(//evil.example/x)")).toBe("background:#123");
  });
});
