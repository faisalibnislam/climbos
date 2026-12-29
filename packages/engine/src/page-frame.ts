// The page around a result that is one page without scripts: for a PDF, a file and a shared link. The critics and the desk tools use it.
import { escapeHtml as e, figureCss, vars } from "./figures.ts";
import { MARK, pageLook } from "./look.ts";
import { brandCss, pageCss, type Brand } from "./report.ts";

export type PageOptions = { brand?: Brand | null; /** Printed: without the bar and on white. */ pdf?: boolean; timeZone?: string; /** Whose AI made it, when it wasn’t climbOS’s own Claude. */ model?: string };
/** The advice on top, points with quotes, and steps after the first. */
const css = `.rf .cr-first{background:var(--tint);border-radius:12px;padding:22px 24px;margin-top:22px}.rf .cr-first h2{margin:0 0 6px;font-size:13px;color:var(--muted);font-weight:500;letter-spacing:0}.cr-first>b{display:block;font-size:22px;line-height:1.3;font-weight:650;letter-spacing:-.01em;margin-bottom:8px}.rf .cr-next{padding-left:20px;list-style:decimal;margin:12px 0 0}.cr-next li{margin:4px 0}
.cr-point{margin-top:18px;break-inside:avoid}.rf .cr-point h3{margin:0 0 4px}.cr-kind{font-size:12px;font-weight:500;color:var(--muted);margin-left:8px}.cr-point blockquote{margin:8px 0 0;padding:0 0 0 12px;border-left:2px solid var(--line);color:var(--muted)}.cr-point blockquote+blockquote{border-top:0}
@media print{.rf .fix{break-after:avoid}.rf-block>h2+p{break-after:avoid}}`;

/** The day a result is from, as the page writes it. */
export const pageDay = (date: number, timeZone = "UTC") => new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone }).format(new Date(date));
/** One part of the page under a heading, or nothing when it is empty. */
export const pagePart = (heading: string, body: string) => pagePartOf(e(heading), body);
/** The same with a heading that is HTML already, such as a name with its portrait. */
export const pagePartOf = (heading: string, body: string) => (body ? `<section class="rf-block part"><h2>${heading}</h2>${body}</section>` : "");
/** What to do first, and what after it. */
export const pageFirst = (v: { do_first: string; why: string; next: readonly string[] }) => `<section class=cr-first><h2>Do this first</h2><b>${e(v.do_first)}</b><p>${e(v.why)}</p>${v.next.length ? `<ol class=cr-next start=2>${v.next.map((n) => `<li>${e(n)}</li>`).join("")}</ol>` : ""}</section>`;
/**
 * `main` is HTML that is safe already, and everything else is plain words. `under` is the line below the title, `kind` what the browser calls the page. With a team's branding on, the page names neither climbOS nor Claude:
 * `made` gets the names to use instead.
 */
export function framedPage(p: { title: string; kind: string; under: string; date: number; css?: string; main: (made: { maker: string; model: string }) => string }, o: PageOptions = {}): string {
  const { brand } = o, day = pageDay(p.date, o.timeZone), logo = brand ? (brand.logo ? `<img alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b>${e(brand.company)}</b>`) : "", bar = o.pdf ? "" : `<div class=rp-bar>${logo || `${MARK}<b>climbOS</b>`}<span>${e(p.title)}, ${day}</span></div>`;
  const main = `${brand && o.pdf ? `<div class=brand>${logo}</div>` : ""}<h1>${e(p.title)}</h1><p class=muted>${e(p.under)}</p>${p.main({ maker: brand?.company ?? "climbOS", model: brand ? "An AI model" : o.model ?? "Claude" })}`;
  const foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ") : `Made with climbOS · © ${new Date(p.date).getUTCFullYear()} Space Cherries LLC. All rights reserved.`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${e(`${p.title}: ${p.kind}`)}</title><style>${vars}${figureCss}${pageCss}${o.pdf ? "" : pageLook}${css}${p.css ?? ""}${brandCss(brand)}</style></head><body class=rp>${bar}<main class=rf>${main}<footer>${foot}</footer></main></body></html>`;
}
