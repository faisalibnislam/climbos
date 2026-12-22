// Banners under test, in the ad places of a made-up article, always with at least two made-up ads beside them. The pages' paths say which ad each
// reader clicked (ARTICLE in the engine). The article has two links of its own, to a topic and to another story, so a reader can also click elsewhere.
import { ARTICLE, BANNER_PLACES, bannersPlaced, readBanner, slotOf, type AdPlace, type Device, type Subject } from "@climbos/engine";
import BANK from "./article-bank.json" with { type: "json" };
import { doc, opens, pageFile } from "./doc.ts";
import { hash, mulberry32 } from "./fillers.ts";
import { escape } from "./html.ts";
import type { Scene, SceneFile } from "./index.ts";
import { pictureSize } from "./picture.ts";

const shuffled = <T>(from: readonly T[], rand: () => number): T[] => {
  const all = [...from];
  for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [all[i], all[j]] = [all[j]!, all[i]!]; }
  return all;
};

/** A made-up ad as a picture, as a tested banner is one, so neither is easier to read, find or click. Only the bank's own words and shapes go into it. */
function drawn(ad: (typeof BANK.ads)[number], slot: string): SceneFile {
  const [w, h] = slot.split("x").map(Number) as [number, number], [one, two] = ad.lines as [string, string], [s1, s2] = ad.sub as [string, string];
  const say = (x: number, y: number, size: number, text: string, more: string) => `<text x="${x}" y="${y}" font-size="${size}" ${more}>${escape(text)}</text>`;
  const bold = `font-weight="700" letter-spacing="-.3"`, name = `font-weight="600"`, soft = `opacity=".85"`, mid = `text-anchor="middle"`;
  const art = (x: number, y: number, size: number) => `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 100 100">${ad.art}</svg>`;
  const button = (x: number, y: number, bw: number, bh: number, size: number) => `<rect class="a" x="${x}" y="${y}" width="${bw}" height="${bh}" rx="6"/>${say(x + bw / 2, y + bh / 2 + size * 0.36, size, ad.cta, `${mid} font-weight="600" fill="${ad.on}"`)}`;
  let body: string;
  if (slot === "728x90") body = art(14, 8, 74) + say(106, 25, 13, ad.name, name) + say(106, 52, 24, `${one} ${two}`, bold) + say(106, 74, 13, `${s1} ${s2}`, soft) + button(578, 25, 132, 40, 13.5);
  else if (slot === "970x250") body = say(48, 52, 20, ad.name, name) + say(48, 112, 46, `${one} ${two}`, bold) + say(48, 148, 20, `${s1} ${s2}`, soft) + button(48, 176, 172, 46, 17) + art(730, 30, 190);
  else if (slot === "320x50") body = art(8, 5, 40) + say(58, 24, 16, `${one} ${two}`, bold) + say(58, 40, 11, ad.name, name);
  else if (slot === "320x100") body = art(8, 14, 72) + say(92, 22, 12, ad.name, name) + say(92, 46, 19, one, bold) + say(92, 67, 19, two, bold) + say(92, 87, 10, `${s1} ${s2}`, soft);
  else if (h === 600) {
    const c = w / 2, big = w === 300, y = big ? 390 : 330, line = big ? 36 : 20, small = big ? 16 : 11.5;
    body = say(c, 48, big ? 20 : 16, ad.name, `${mid} ${name}`) + art(c - (big ? 100 : 60), big ? 110 : 120, big ? 200 : 120)
      + say(c, y, line, one, `${mid} ${bold}`) + say(c, y + line * 1.15, line, two, `${mid} ${bold}`)
      + say(c, y + (big ? 80 : 56), small, s1, `${mid} ${soft}`) + say(c, y + (big ? 102 : 72), small, s2, `${mid} ${soft}`) + button(c - (big ? 80 : 62), 528, big ? 160 : 124, 42, big ? 16 : 13);
  } else body = `<g transform="scale(${w / 300})">${say(20, 34, 14, ad.name, name)}${say(20, 72, 27, one, bold)}${say(20, 102, 27, two, bold)}${say(20, 128, 13, s1, soft)}${say(20, 146, 13, s2, soft)}${button(20, 194, 128, 36, 13.5)}${art(188, 142, 94)}</g>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif" fill="${ad.ink}"><style>.a{fill:${ad.accent}}.i{fill:${ad.ink}}.b{fill:${ad.bg}}.t,.r,.l{fill:none;stroke-width:5;stroke-linecap:round;stroke-linejoin:round}.t{stroke:${ad.ink}}.r{stroke:${ad.accent}}.l{stroke:${ad.bg};stroke-width:4}</style><rect class="b" width="${w}" height="${h}"/>${body}</svg>`;
  return { name: "ad.svg", mime: "image/svg+xml", bytes: new TextEncoder().encode(svg) };
}

const SERIF = `Georgia,"Times New Roman",serif`;
// The tested banner has a class of its own for the audit to find; no rule may use it.
const CSS = `.bar{border-bottom:1px solid #dcdfe4;padding:14px 20px}
.bar b{display:block;max-width:1028px;margin:0 auto;font:700 22px/1.3 ${SERIF}}
.wrap{max-width:1068px;margin:0 auto;padding:0 20px}
.cols{display:grid;grid-template-columns:minmax(0,680px) 300px;justify-content:space-between;gap:32px;padding:12px 0 24px}
.side{display:flex;flex-direction:column;justify-content:space-between;gap:32px}
.ad{margin:24px 0}
.ad small{display:block;margin:0 0 6px;color:#666b73;font-size:11px;line-height:1.3;text-align:center}
.ad a{display:block;position:relative;width:fit-content;max-width:100%;margin:0 auto}
.side .ad{margin:0}
.heard{position:absolute;top:0;left:0;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.kind{margin:0 0 8px;color:#5b6068;font-size:14px;font-weight:600}
h1{margin:0 0 12px;font:700 38px/1.18 ${SERIF};letter-spacing:-.01em}
.stand{margin:0 0 14px;color:#3a3d42;font-size:19px;line-height:1.45}
.by{margin:0 0 24px;color:#5b6068;font-size:14px}
.text>p:not([class]){margin:0 0 20px;font:18px/1.65 ${SERIF}}
h2{margin:32px 0 12px;font:700 23px/1.3 ${SERIF}}
.kind a{color:inherit}
.next{margin:28px 0 0;padding-top:16px;border-top:1px solid #dcdfe4;font-size:16px}
.next b{display:block;color:#5b6068;font-size:14px}
.end{border-top:1px solid #dcdfe4;padding:20px;color:#5b6068;font-size:13px;text-align:center}
/* Zoomed to 150% a computer is 853 wide and keeps its side column, so its ads stay beside the article. */
@media(max-width:800px){.cols{display:block}.side{margin-top:32px}}
`;
const PHONE = `.wrap{padding:0 16px}
.bar{padding:12px 16px}
.bar b{font-size:19px}
.cols{display:block;padding:4px 0 16px}
h1{font-size:28px}
.stand{font-size:17px}
.text>p:not([class]){font-size:17px;line-height:1.6}
`;

/** `turn` is which of the test's people is reading: it decides where the tested banners sit (bannersPlaced in the engine, which the report counts by too). */
export function articleScene(subject: Subject, files: SceneFile[], device: Device, turn = 0): Scene {
  const { finalUrl, seed } = readBanner(subject), rand = mulberry32(hash(`article:${seed}`)), out = new Map<string, SceneFile>();
  const story = BANK.articles[Math.floor(rand() * BANK.articles.length)]!, tested = bannersPlaced(subject, device, turn);
  // A made-up name that turns out to be the tested advertiser's never sits beside its banner.
  const host = opens(finalUrl), called = `${host} ${subject.fields.brand ?? ""}`.toLowerCase(), houses = shuffled(BANK.ads.filter((a) => !called.includes(a.name.toLowerCase())), rand);
  const others = BANK.articles.filter((a) => a !== story), next = others[Math.floor(rand() * others.length)]!;
  const stop = (path: string, to: string, what = "ad") => out.set(path, pageFile(doc(what === "ad" ? "Ad" : BANK.paper, "", `<main class="done"><p>This ${what} opens ${escape(to)}. In this study it goes no further.</p><a class="btn" href="${ARTICLE.read}">Back to the article</a></main>`)));
  /** A banner's picture, when it arrived and its own bytes are a picture of the size it was taken for. */
  const fileOf = (n: number, slot: string) => files.find((x) => {
    const size = x.name === subject.files[n - 1]!.name && x.from === undefined && !x.late && pictureSize(x.bytes, x.mime);
    return size && slotOf([size.width, size.height]) === slot;
  });

  const ads: Partial<Record<AdPlace, string>> = {};
  let other = 0;
  for (const [place, sizes] of BANNER_PLACES[device]) {
    const usual = sizes[Math.floor(rand() * sizes.length)]!, own = tested.find((b) => b.place === place), file = own && fileOf(own.n, own.slot), slot = own && file ? own.slot : usual, [w, h] = slot.split("x");
    let href: string, src: string;
    if (own && file) {
      href = `${ARTICLE.go}${own.n}`; src = `/f/i/${own.n}`;
      out.set(src, file);
      stop(href, host || "the advertiser’s website");
    } else {
      const house = houses[other++]!;
      href = `${ARTICLE.other}${other}`; src = `/f/a/${other}`;
      out.set(src, drawn(house, slot));
      stop(href, house.host);
    }
    ads[place] = `<aside class="ad" data-at="${place}"><small>Advertisement</small><a${own && file ? ` class="own"` : ""} href="${href}"><img decoding="sync" src="${src}" alt="" width="${w}" height="${h}"><span class="heard">Banner ${w} × ${h}</span></a></aside>`;
  }

  const said = (from: number, to: number) => story.paragraphs.slice(from, to).map((p) => `<p>${escape(p)}</p>`).join("");
  stop(`${ARTICLE.more}1`, `more stories about ${story.section.toLowerCase()}`, "link");
  stop(`${ARTICLE.more}2`, "another story", "link");
  const minutes = Math.max(2, Math.round(story.paragraphs.join(" ").split(" ").length / 200));
  const text = `<article class="text"><p class="kind"><a href="${ARTICLE.more}1">${escape(story.section)}</a></p><h1>${escape(story.headline)}</h1><p class="stand">${escape(story.standfirst)}</p><p class="by">By ${escape(story.writer)} · ${escape(story.when)} · ${minutes} minute read</p>${said(0, 3)}${ads.third}<h2>${escape(story.subhead)}</h2>${said(3, 6)}${ads.sixth}${said(6, 8)}<p class="next"><b>Read next</b><a href="${ARTICLE.more}2">${escape(next.headline)}</a></p></article>`;
  const side = ads.side ? `<div class="side">${ads.side}${ads.low}</div>` : "";
  const body = `<header class="bar"><b>${escape(BANK.paper)}</b></header><main class="wrap">${ads.top}<div class="cols">${text}${side}</div>${ads.foot}</main><footer class="end">${escape(BANK.paper)}</footer>`;
  return { html: doc(`${story.headline} - ${BANK.paper}`, CSS + (device === "phone" ? PHONE : ""), body), files: out, read: ARTICLE.read, message: ".own" };
}
