// A team's own look on every page it shares: reports, comparisons, reviews, slides and the files of them. One place for what stands around a result, so no page has a copy of its own.
// A page carries its fonts and pictures inside and fetches nothing. Without a look all of this is what it was before there was one, to the letter.
import { escapeHtml as e } from "./bits.ts";
import { cleanLook, contrast, type Drawn, fontName, FONTS, logoOn, type Look, mix, type Picture, quietOn, readable, stack, usualLook } from "./brand.ts";
import { palette } from "./figures.ts";
import { MARK } from "./look.ts";

/** A font's name, and its file as a data: address. */
export type BrandFont = { name: string; src: string; /** Its bold, when that is a file of its own. */ bold?: string };
/** A team's own name and look on its reports, instead of climbOS's. */
export type Brand = {
  company: string; color: string; website: string; footer: string; /** The logo as a data: address. */ logo?: string;
  /** Null for a team that never changed anything. The rest counts only with a look, but for the icon and the preview picture. */
  look?: Look | null;
  /** The logos and the banner, as data: addresses. */ logos?: Partial<Record<Picture, string>>;
  /** Their sizes and colors, where they are known. */ drawn?: Partial<Record<Picture, Drawn>>;
  /** The files of the fonts in use. One without its file falls back to a font every computer has. */ fonts?: Partial<Record<"heading" | "text", BrandFont>>;
  /** For the browser's tab: a data: address in a file, and on a shared page one of its own host, since Safari shows no other. */ icon?: string;
  /** For the preview in a message: a full address, so only a shared page has one. */ preview?: string;
};
const HEX = /^#[0-9a-fA-F]{6}$/;
/** The team's color, when it is one. `land` is the hill at the top of a report. */
export const brandCss = (brand?: Brand | null, land = true) => (brand && HEX.test(brand.color) ? `:root{--accent:light-dark(${brand.color},color-mix(in oklab,${brand.color} 55%,#fff));--wash:${brand.color}${land ? `;--land:${brand.color}` : ""}}` : "");

export type BrandParts = {
  /** What the page may load, for its own rule: a font only when there is one. */ rule: string;
  /** For the page's head: the icon and what a message shows of the page. */ meta(title: string): string;
  /** The page's title. With a look it always says whose page it is. */ title(usual: string): string;
  /** The page's own styles with the team's behind them, and its corners. */ styles(css: string): string;
  /** The same corners for what is drawn with styles of its own. */ shape(html: string): string;
  /** The team's styles alone. */ css: string;
  /** What stands over the page: the logo or name with the page's own words beside it. */ bar: string;
  /** What stands first on a page without a bar. */ head: string;
  intro: string; button: string; foot: string;
};
export type BrandOn = { /** Beside the logo in the bar. */ beside?: string; /** Without a look, the page has a bar only when this is set. */ bar?: boolean; /** The foot of a page without branding, as HTML. */ made: string; /** The page has the hill of a report. */ land?: boolean; /** Slides are paper: they don't turn dark with the reader's screen. */ slides?: boolean };

/** The look a page is drawn in, or null for today's page: a team that set nothing, or only what stands under its emails. A logo for dark backgrounds is enough, since today's page knows none. */
export function lookOn(brand: Brand | null | undefined): Look | null {
  // Both go the same way through cleanLook, so their parts stand in the same order.
  const look = brand?.look, onPages = (l: Look) => { const { email: _, ...rest } = cleanLook({}, l); return JSON.stringify(rest); };
  return look && (brand.logos?.wideDark || onPages(look) !== onPages(usualLook(brand.color))) ? look : null;
}

const RULE = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
/** A page that stands alone. `body` is the whole tag. */
export const standAlone = (title: string, css: string, body: string, b: BrandParts) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${b.rule}">${b.meta(b.title(title))}<title>${e(b.title(title))}</title><style>${b.styles(css)}</style></head>${b.shape(body)}</html>`;

export function brandParts(brand: Brand | null | undefined, o: BrandOn): BrandParts {
  const foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ") : o.made, look = lookOn(brand);
  const icon = brand?.icon ?? (look ? "data:," : ""); // The browser would look for one at climbOS's address.
  const meta = (title: string) => `${icon ? `<link rel="icon" href="${e(icon)}">` : ""}${brand?.preview ? [["og:type", "website"], ["og:site_name", brand.company], ["og:title", title], ["og:image", brand.preview]].map(([k, v]) => `<meta property="${k}" content="${e(v!)}">`).join("") + `<meta name="twitter:card" content="summary_large_image">` : ""}`;
  if (brand && look) return { ...dressed(brand, look, o), meta, foot };
  const logo = brand ? (brand.logo ? `<img${o.slides ? " class=logo" : ""} alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b${o.slides ? " class=logo" : ""}>${e(brand.company)}</b>`) : "";
  const css = o.slides ? (brand && HEX.test(brand.color) ? `:root{--accent:${brand.color}}` : "") : brandCss(brand, o.land ?? false);
  return {
    rule: RULE, meta, title: (t) => t, css, styles: (s) => s + css, shape: (html) => html, intro: "", button: "", foot,
    bar: o.bar ? `<div class=rp-bar>${logo || `${MARK}<b>climbOS</b>`}<span>${e(o.beside ?? "")}</span></div>` : "", head: o.slides ? logo : brand && !o.bar ? `<div class=brand>${logo}</div>` : "",
  };
}
/** The parts of a page in the team's order. One that the order leaves out stays at its usual place, and a name the page doesn't know is passed over. */
export function partsInOrder<T extends string>(usual: readonly T[], brand: Brand | null | undefined): T[] {
  const moved = (lookOn(brand)?.report.order ?? []).filter((p): p is T => (usual as readonly string[]).includes(p)), next = [...new Set(moved)], places = new Set<string>(next);
  return usual.map((p) => (places.has(p) ? next.shift()! : p));
}

// A page in a team's own look

type Shade = keyof typeof palette;
/** The first shade of a color that reads this well on a ground, from the color itself to black or white. */
const legible = (color: string, ground: string, least = 4.5) => { for (let share = 0; share < 1; share += 0.1) { const c = mix(color, readable(ground), share); if (contrast(c, ground) >= least) return c; } return readable(ground); };
const long = (hex: string) => (hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex);
/** A page's own colors in the usual look, on a light page (0) or a dark one (1). */
const usualOf = (name: Shade, side: 0 | 1) => long(palette[name][side]!);
type Side = Record<Shade | "br-ground" | "br-words" | "br-soft" | "br-line", string>;

/** Every color of a light page or of a dark one. What nobody chose stays the page's own, as with fonts. */
function sideOf(look: Look, usual: Look, side: 0 | 1, own: boolean): Side {
  const chose = (key: keyof Look["color"]) => look.color[key] !== usual.color[key], bg = own && chose("paper") ? look.color.paper : usualOf("bg", side), text = own && chose("ink") ? look.color.ink : usualOf("text", side);
  const plain = bg === usualOf("bg", side) && text === usualOf("text", side), { header, button } = look.color;
  const quiet = (name: Shade, share: number) => (plain ? usualOf(name, side) : mix(text, bg, share)), kept = (name: Shade) => legible(usualOf(name, side), bg, 3);
  return {
    text, bg, muted: plain ? usualOf("muted", side) : quietOn(bg, text), line: quiet("line", 0.86), fill: quiet("fill", 0.95), accent: legible(button, bg),
    // The hill has to stand out from a dark page.
    wash: side ? legible(header, bg, 2.5) : header, land: side ? legible(header, bg, 2.5) : header,
    good: kept("good"), mid: kept("mid"), bad: kept("bad"), warn: kept("warn"), on: usualOf("on", side), ...topOf(look, bg, text, side === 1 && !own),
  };
}
/** The colors of the bar, on its own ground. */
function topOf(look: Look, bg: string, text: string, night: boolean) {
  const own = look.header === "color", ground = own ? look.color.header : look.header === "white" && !night ? "#ffffff" : bg, words = !own && contrast(text, ground) >= 4.5 ? text : readable(ground);
  return { "br-ground": ground, "br-words": words, "br-soft": quietOn(ground, words), "br-line": mix(words, ground, own ? 0.8 : 0.86) };
}

/** What a data: address of a font may hold, since it goes into a style. */
const FILE = /^data:(?:font|application)\/[\w.+-]+;base64,[\w+/]+=*$/, INTER = `Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`;
function fontsOf(brand: Brand, look: Look) {
  const own = { heading: fontName(brand.fonts?.heading?.name ?? ""), text: fontName(brand.fonts?.text?.name ?? "") };
  // Two files that go by one name would be one font.
  if (look.heading === "own" && look.text === "own" && own.heading === own.text) own.text += " 2";
  const face = (part: "heading" | "text") => (Object.hasOwn(FONTS, look[part]) ? FONTS[look[part]]! : null), rules = new Set<string>();
  for (const part of ["heading", "text"] as const) {
    const f = face(part), src = brand.fonts?.[part]?.src, name = f?.name ?? own[part];
    if (look[part] !== "usual" && name && src && FILE.test(src)) {
      const bold = brand.fonts?.[part]?.bold, two = bold !== undefined && FILE.test(bold);
      rules.add(`@font-face{font-family:'${name}';${two ? "font-weight:400 500;" : f ? "font-weight:400 700;" : ""}src:url(${src})}`);
      if (two) rules.add(`@font-face{font-family:'${name}';font-weight:600 700;src:url(${bold})}`);
    }
  }
  const kind = face("heading")?.fallback;
  return {
    rules: [...rules].join(""), any: rules.size > 0,
    css: `body,body.rp{font-family:${stack(look.text, INTER, own.text)}}h1,h2,h3,.cr-first>b{font-family:${stack(look.heading, INTER, own.heading)}}`
      // Letters with feet are heavy enough as they are, and those of one width take a third more room.
      + (kind === "serif" ? ".rf h1,.rf .rf-hero h1,.slide h1,.slide h2,.rf .rf-block h2{font-weight:500;letter-spacing:-.01em}" : kind === "mono" ? ".rf h1,.rf .rf-hero h1{font-size:26px;letter-spacing:-.03em}.slide h1{font-size:2.6em}.slide h2{font-size:1.6em}" : ""),
  };
}

const words = (text: string) => text.split(/\n{2,}/).map((x) => `<p dir=auto>${e(x).replace(/\n/g, "<br>")}</p>`).join("");
const WIDEST = 420;

function dressed(brand: Brand, look: Look, o: BrandOn): Omit<BrandParts, "meta" | "foot"> {
  const usual = usualLook(brand.color), { corners: c, header, logo: { height, align } } = look, banner = header === "banner" ? brand.logos?.banner : undefined, small = Math.min(8, c);
  // A header with a banner stands on the paper. Without the picture it has its color.
  const shown: Look = { ...look, header: header === "banner" && !banner ? "color" : header }, own = shown.header === "color";
  // Dark paper is dark for everyone, and in print paper is light. So a page has the team's paper on one side and the usual one on the other.
  const night = readable(look.color.paper) === "#ffffff", light = sideOf(shown, usual, 0, !night), dark = sideOf(shown, usual, 1, night);
  if (night && header === "white") Object.assign(dark, topOf(shown, "#ffffff", usualOf("text", 0), false));
  const paged = look.color.page !== usual.color.page, page = paged ? { light: night ? "#ffffff" : look.color.page, dark: night ? look.color.page : "#0d0f0b" } : null;
  // Named outright, and so are the colors of slides: WebKit takes the dark one of a light-dark() on a dark screen, whatever color-scheme says.
  const both = (a: string, b: string) => (o.slides ? (night ? b : a) : `light-dark(${a},${b})`), { bg: _, ...rest } = light, print = { bg: "#ffffff", ...rest, ...(light.bg === "#ffffff" ? {} : { text: contrast(light.text, "#ffffff") >= 4.5 ? light.text : usualOf("text", 0), ...(own ? {} : { "br-ground": "#ffffff" }) }) };
  // The top of a report is a lighter shade of the header's color, as light as its words need it.
  const soft = [0.46, 0.36, 0.26, 0.16, 0.08, 0].find((share) => { const ground = mix("#ffffff", look.color.header, share); return contrast(mix(light.text, ground, 0.18), ground) >= 4.5; }) ?? 0, sky = soft === 0.46 ? "" : `;--day:${mix("#ffffff", look.color.header, soft)}`;
  const list = (x: object) => Object.entries(x).map(([k, v]) => `--${k}:${v}`).join(";");
  const colors = `:root{color-scheme:${night ? "dark" : o.slides ? "light" : "light dark"};${list(Object.fromEntries((Object.keys(light) as (keyof Side)[]).map((k) => [k, both(light[k], dark[k])])))}${page ? `;--br-page:${both(page.light, page.dark)}` : ""}${sky};--logo:${o.slides ? `${Math.round((height / 12) * 100) / 100}em` : `${height}px`}}@media print{:root{color-scheme:light;${list(print)}}}`;
  const font = fontsOf(brand, look), press = look.color.button;

  // The logo that shows on each side. Where both are the same, it is there once.
  const mark = (ground: string) => {
    const l = logoOn({ pictures: brand.logos ?? {}, drawn: brand.drawn ?? {} }, look, ground, own), k = l?.known;
    return l ? `<span class="br-logo${l.plate ? " br-plate" : ""}"${k ? ` style="--ratio:${Math.round((k.width / k.height) * 1000) / 1000}"` : ""}><img alt="${e(brand.company)}" src="${e(l.src)}"></span>` : `<b>${e(brand.company)}</b>`;
  };
  const day = mark(light["br-ground"]), evening = mark(dark["br-ground"]), logo = day === evening ? `<div class=br-mark>${day}</div>` : `<div class="br-mark br-light">${day}</div><div class="br-mark br-dark">${evening}</div>`;
  const over = banner ? `<div class=br-banner><img alt="" src="${e(banner)}"></div>` : "", button = look.report.button;
  const top = Math.max(60, height + (own && look.logo.plate ? 30 : 18)), css = `${font.rules}${colors}${font.css}${logoCss(night, Boolean(o.slides))}${sky && !o.slides ? ".rf .rf-hero,.rf-hero{--sky:light-dark(var(--day),color-mix(in oklab,var(--land) 17%,#10140e))}" : ""}${o.slides ? slideCss(own, Boolean(banner)) : barCss(top, height, own)}${page ? (o.slides ? "html{background:var(--br-page)}" : sheetCss(page.light, page.dark, light.line, dark.line)) : ""}
.br-go a{display:inline-block;background:${press};color:${readable(press)};border-radius:8px;font-weight:600;text-decoration:none}`;
  const round = (s: string) => s.replace(/border-radius:([^;}"]+)/g, (_, r: string) => `border-radius:${r.replace(/(\d+)px/g, (_, n: string) => `${Math.min(Number(n), Number(n) > 8 ? c : small)}px`)}`).replace(/border-radius:0px(?=[;}"])/g, "border-radius:0");
  return {
    rule: `${RULE}${font.any ? "; font-src data:" : ""}`, title: (t) => (t.includes(brand.company) ? t : `${t} · ${brand.company}`), css: round(css), styles: (s) => round(s + css), shape: (html) => html.replace(/<style>[\s\S]*?<\/style>| style="[^"]*"/g, round),
    bar: o.slides ? "" : `${over}<div class="br-bar${align === "center" ? " br-middle" : ""}">${logo}<span class=br-beside>${e(o.beside ?? "")}</span></div>`, head: o.slides ? over + logo : "",
    intro: look.report.intro ? `<div class=br-intro>${words(look.report.intro)}</div>` : "",
    button: button ? `<p class=br-go><a href="${e(button.url)}" target=_blank rel="noopener noreferrer">${e(button.label)}</a> <small>${e(button.url.replace(/^https:\/\//, "").replace(/\/$/, ""))}</small></p>` : "",
  };
}

/** The logo at its height, in its own shape. One whose size isn't known keeps its shape within the same bounds. */
const logoCss = (night: boolean, slides: boolean) => `.br-logo{display:block;width:fit-content;max-width:100%}.br-logo img{display:block;height:auto;max-height:var(--logo);max-width:100%}.br-logo[style] img{width:min(${slides ? "26em" : `${WIDEST}px`},calc(var(--logo)*var(--ratio)));max-height:none}.br-plate{background:#fff;border-radius:8px;padding:6px 10px}.br-mark{min-width:0}.br-mark b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;font-size:16px;line-height:21px;font-weight:650;letter-spacing:-.01em}
${night ? ".br-light{display:none}@media print{.br-light{display:block}.br-dark{display:none}}" : `.br-dark{display:none}${slides ? "" : "@media screen and (prefers-color-scheme:dark){.br-light{display:none}.br-dark{display:block}}"}`}`;

/** The bar, the introduction and the button of a page. In print the bar is a block at the top, with nothing beside the logo since the title says it. */
const barCss = (top: number, height: number, own: boolean) => `
.br-bar{position:sticky;top:0;z-index:20;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr);align-items:center;gap:20px;min-height:${top}px;padding:8px 24px;background:var(--br-ground);color:var(--br-words);border-bottom:1px solid var(--br-line);font-size:14px;line-height:20px}.br-bar *{box-sizing:border-box}.br-middle{grid-template-columns:minmax(0,1fr) minmax(0,auto) minmax(0,1fr)}.br-middle .br-mark{grid-column:2;text-align:center}.br-middle .br-logo{margin:0 auto}.br-beside{min-width:0;text-align:right;color:var(--br-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.br-banner{background:var(--bg)}.br-banner img{display:block;width:100%;height:auto;max-height:260px;object-fit:cover}
.rf .br-intro{margin:0 0 28px;max-width:68ch;font-size:16px;line-height:1.6;overflow-wrap:anywhere}.rf .br-intro p{margin:0}.rf .br-intro p+p{margin-top:12px}
.rf .br-go{margin:44px 0 0}.rf .br-go a{padding:12px 20px;font-size:15px;line-height:20px}.br-go a:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.rf .br-go small{display:none;margin-left:10px;overflow-wrap:anywhere}
main.rf{overflow-wrap:break-word}.rf footer{overflow-wrap:anywhere}
.rp-side{top:${top + 24}px;max-height:calc(100dvh - ${top + 48}px)}.rf-block,.finding,.visit,.steps li{scroll-margin-top:${top + 24}px}
@media(max-width:1000px){.rp-side{top:${top}px}.rf-block,.rp-page .part{scroll-margin-top:${top + 68}px}}
@media(max-width:720px){:root{--logo:${Math.min(32, height)}px}.br-bar{min-height:60px;padding:7px 16px}.rp-side{top:60px}.rf-block,.rp-page .part{scroll-margin-top:128px}}
@media(max-width:560px){.br-bar{grid-template-columns:minmax(0,1fr)}.br-middle .br-mark{grid-column:1;justify-self:center}.br-beside{display:none}}
@media print{.br-bar{position:static;min-height:0;margin:0 0 20px;-webkit-print-color-adjust:exact;print-color-adjust:exact;${own ? "padding:12px 16px;border:0;border-radius:12px" : "padding:0 0 12px"}}.br-beside{display:none}.br-banner{margin:0 0 14px}.br-banner img{max-height:150px;border-radius:12px}.rf .br-intro{font-size:12.5px;margin-bottom:18px}.rf .br-go{margin-top:24px;break-inside:avoid}.rf .br-go a{font-size:12px;padding:9px 14px}.rf .br-go small{display:inline}}`;

/** Paper on a page of its own color. The words beside it stand on that color. */
const sheetCss = (day: string, night: string, line: string, dim: string) => { const pair = (of: (ground: string) => string) => `light-dark(${of(day)},${of(night)})`; return `
@media screen{body,body.rp{background:var(--br-page)}main.rf{background:var(--bg);border:1px solid light-dark(${line},${dim});border-radius:12px;padding:32px 36px 40px}body>main.rf{margin:28px auto}.rp-side{--text:${pair(readable)};--muted:${pair((g) => quietOn(g, readable(g)))};background:var(--br-page)}}
@media screen and (max-width:1096px){body>main.rf{margin:20px}}
@media screen and (max-width:720px){main.rf,body>main.rf{margin:0 -16px;padding:22px 16px 32px;border-width:1px 0;border-radius:0}body>main.rf{margin:0}.rp-side{margin-bottom:0}}`; };

/** Slides in the team's colors: the first one stands on the header's, the others have a line of it. */
const slideCss = (own: boolean, banner: boolean) => `
.slide{background:var(--bg);color:var(--text)}.slide .muted,.note,.slide .figures span,.slide blockquote span,.slide .works p,.rf-dial span{color:var(--muted)}.slide footer{color:var(--muted)}.slide .bar,.face{background:var(--fill)}.slide .fix{background:var(--fill)}.rf-track{stroke:var(--line)}.slide .shot{border-color:var(--line)}.slide footer{gap:2em}.slide footer span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.slide footer span:last-child{flex:none}
.cover{background:var(--br-ground);color:var(--br-words)}.cover .kicker,.cover .meta{color:var(--br-soft)}.cover .rf-dial{background:var(--bg);color:var(--text);border-radius:12px;padding:1em}.cover footer{color:var(--br-soft)}${own ? `.slide:not(.cover)::before{content:"";position:absolute;inset:0 0 auto;height:.5em;background:var(--br-ground)}` : ""}
.slide .br-logo{width:fit-content;font-size:1em}.slide{overflow-wrap:break-word}.br-mark{margin-bottom:1.6em;max-width:76%}.slide .br-mark b{font-size:1.3em;line-height:1.3}.slide .br-plate{padding:.5em .8em}
${banner ? ".cover{justify-content:flex-start;padding-top:15.5%}.cover .br-banner{position:absolute;inset:0 0 auto;height:22%}.cover .br-banner img{display:block;width:100%;height:100%;object-fit:cover}.cover .rf-dial{top:60%}.cover .br-mark{margin-bottom:1em}.cover h1{flex:none;font-size:2.2em;line-height:1.15;margin:.2em 0 .35em;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;padding-bottom:.08em}" : ""}
.br-intro{font-size:1.25em;line-height:1.5;overflow-wrap:anywhere}.slide .br-intro p{max-width:none}.slide .br-go{margin:1.4em 0 0}.br-go a{padding:.6em 1.1em}.br-go small{color:var(--muted);margin-left:.8em}`;
