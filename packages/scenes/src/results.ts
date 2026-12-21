// A search ad under test, shown on a plain made-up results page among other ads and results. The pages' paths say what
// each searcher did (SERP in the engine), so nothing is asked of them. No script, no logo, system fonts, grey and one blue.
import { adShown, hostOf, readAd, SERP, webAddress, type Device, type Setup, type Shown, type Subject } from "@climbos/engine";
import { escape } from "./html.ts";
import { bankResults, beside, fitResults, type Results } from "./results-bank.ts";
import type { Scene, SceneFile } from "./index.ts";

const BLUE = "#1a5fd0";

// Every card and every line in it clips what is inside, so no text (stacked accents, a turned reading direction) can
// reach the search bar, another card or its own "Ad" label. The tested ad has a class of its own for the audit to find; no rule may use it.
const CSS = `*{box-sizing:border-box}
html{color-scheme:light}
body{margin:0;background:#f4f5f7;color:#1d1f23;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%}
a{color:${BLUE};text-decoration:none}
a:hover{text-decoration:underline}
.wrap{width:100%;max-width:680px;margin:0 auto}
.top{background:#fff;border-bottom:1px solid #e4e6ea;padding:14px 0}
.top .wrap{display:flex;align-items:center;gap:16px}
.name{flex:none;font-size:17px;font-weight:600}
.search{flex:1;min-width:0;display:flex;gap:8px;margin:0}
.search input{flex:1;min-width:0;width:100%;height:40px;border:1px solid #cfd3d9;border-radius:8px;background:#fff;padding:0 12px;font:inherit;color:inherit;overflow:hidden;text-overflow:ellipsis}
.search button{flex:none;height:40px;padding:0 16px;border:0;border-radius:8px;background:${BLUE};color:#fff;font:inherit;font-weight:600;cursor:pointer}
main{padding:16px 0 40px}
.card{margin:0 0 10px;padding:14px 16px;background:#fff;border:1px solid #e4e6ea;border-radius:10px;overflow:hidden;contain:paint;overflow-wrap:anywhere}
.from{display:flex;align-items:baseline;gap:8px;min-width:0;font-size:13px;color:#5b6068}
.from b{flex:0 1 auto;min-width:0;font-weight:600;color:#1d1f23}
.addr{flex:0 1 auto;min-width:0}
.tag{flex:none;padding:0 6px;border-radius:4px;background:#e4e7ec;color:#3a3d42;font-size:12px;line-height:18px;font-weight:600}
.card h2{margin:4px 0;font-size:18px;line-height:1.35;font-weight:600}
.card p{margin:0;color:#3a3d42}
.links{display:flex;flex-wrap:wrap;gap:4px 20px;margin-top:8px}
.links a{min-width:0}
.from b,.addr,.card h2,.card p,.links{overflow:hidden}
.more{margin:24px 0 10px;font-size:15px;font-weight:600}
.done{padding:48px 20px;text-align:center}
.done p{margin:0 0 16px;font-size:17px;overflow-wrap:anywhere}
.btn{display:inline-block;padding:8px 16px;border-radius:8px;background:${BLUE};color:#fff;font-weight:600}
`;
// A phone: the word, then the box under it, and everything as wide as the screen allows.
const PHONE = `.top{padding:12px}
.top .wrap{flex-direction:column;align-items:stretch;gap:8px}
main{padding:10px 8px 32px}
.card{padding:14px}
.from{flex-wrap:wrap;gap:2px 8px}
.from b{flex:1}
.addr{flex:1 0 100%}
.links a{padding:6px 0}
`;

/** The host of the address the ad opens, or nothing when it isn't an address. */
const opens = (finalUrl: string) => { const url = webAddress(finalUrl); return url ? hostOf(url) : ""; };

/** The other ads and results: the ones written at start when they can be used, else made-up ones. The tested website's host covers its subdomains, wherever the ad itself opens. */
export function resultsFor(subject: Subject): Results {
  const ad = readAd(subject), own = { host: subject.fields.brand?.trim() || opens(ad.finalUrl), business: ad.business };
  let raw: unknown = null;
  try { raw = JSON.parse(subject.fields.results ?? ""); } catch { /* none written, or cut off */ }
  return fitResults(raw, own, ad.term) ?? bankResults(ad.term, ad.seed || ad.term, own);
}

type Line = { cls: string; tag?: boolean; name: string; address: string; href: string; title: string; words: string; links?: string[] };
/** One ad or result. The tested ad and the others are drawn by this same code, so nothing but the words tells them apart. */
function card(l: Line): string {
  const links = l.links?.length ? `<div class="links">${l.links.map((t, i) => `<a href="${l.href}/site/${i + 1}" dir="auto">${escape(t)}</a>`).join("")}</div>` : "";
  return `<article class="card ${l.cls}"><div class="from">${l.tag ? `<span class="tag">Ad</span>` : ""}<b dir="auto">${escape(l.name)}</b><span class="addr" dir="auto">${escape(l.address)}</span></div><h2><a href="${l.href}" dir="auto">${escape(l.title)}</a></h2><p dir="auto">${escape(l.words)}</p>${links}</article>`;
}

/** The results page: four ads, 8 results and related searches, then the page each click ends on. `shown` is the words this searcher sees; without it, the first person's. */
export function resultsScene(subject: Subject, device: Device, shown?: Shown): Scene {
  const ad = readAd(subject), others = resultsFor(subject), host = opens(ad.finalUrl), path = ad.path.filter(Boolean);
  const mine = shown ?? adShown({ subject, personas: [] } as unknown as Setup, "", device);
  const rivals = others.ads.map((a, i) => beside(a, i, { headlines: mine.headlines.length, descriptions: mine.descriptions.length, links: mine.sitelinks.length, path: path.length }, device));
  const address = (at: string, words: string[]) => [at, ...words].filter(Boolean).join(" › ");
  const css = CSS + (device === "phone" ? PHONE : "");
  const doc = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style>${css}</style></head><body>${body}</body></html>`;
  const out = new Map<string, SceneFile>();
  const stop = (path: string, title: string, words: string) => out.set(path, { name: "page.html", mime: "text/html", bytes: new TextEncoder().encode(doc(title, `<main class="wrap done"><p>${escape(words)}</p><a class="btn" href="${SERP.list}">Back to results</a></main>`)) });

  const lines: Line[] = rivals.map((a, i) => ({ cls: "ad", tag: true, name: a.business, address: address(a.host, a.path), href: `${SERP.ad}${i + 1}`, title: a.headline, words: a.description, links: a.links }));
  lines.splice(mine.position - 1, 0, {
    cls: "ad own", tag: true, name: ad.business || host || "Advertiser", address: address(host, path),
    href: SERP.own, title: mine.headlines.join(" | "), words: mine.descriptions.join(" "), links: mine.sitelinks,
  });
  const found = others.organic.map((o, i) => card({ cls: "res", name: o.site, address: o.host, href: `${SERP.result}${i + 1}`, title: o.title, words: o.snippet })).join("");
  const related = others.related.length ? `<h2 class="more">Related searches</h2><nav class="card links" aria-label="Related searches">${others.related.map((r) => `<a href="${SERP.search}?q=${encodeURIComponent(r)}" dir="auto">${escape(r)}</a>`).join("")}</nav>` : "";
  const bar = `<header class="top"><div class="wrap"><span class="name">Search</span><form class="search" action="${SERP.search}" method="get" role="search"><input name="q" type="text" value="${escape(ad.term)}" aria-label="Search" autocomplete="off" dir="auto"><button type="submit">Search</button></form></div></header>`;

  const goes = (what: "ad" | "result", to: string) => `This ${what} opens ${to || "the advertiser’s website"}. In this study it goes no further.`;
  stop(SERP.own, "Ad", goes("ad", host));
  mine.sitelinks.forEach((_, i) => stop(`${SERP.sitelink}${i + 1}`, "Ad", goes("ad", host)));
  rivals.forEach((a, i) => ["", ...a.links.map((_, k) => `/site/${k + 1}`)].forEach((at) => stop(`${SERP.ad}${i + 1}${at}`, "Ad", goes("ad", a.host))));
  others.organic.forEach((o, i) => stop(`${SERP.result}${i + 1}`, "Result", goes("result", o.host)));
  stop(SERP.search, "Search", "This study has one results page.");
  return { html: doc(ad.term ? `${ad.term} - Search` : "Search", `${bar}<main class="wrap">${lines.map(card).join("")}${found}${related}</main>`), files: out, read: SERP.list, message: ".own" };
}
