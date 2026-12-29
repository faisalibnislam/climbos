// A review by the marketing critics as one page: for a PDF, a file and a shared link. No scripts, nothing fetched.
import { criticOf, type CriticPoint, type Review } from "./critics.ts";
import { escapeHtml as e, figureCss, plural, vars } from "./figures.ts";
import { MARK, pageLook } from "./look.ts";
import { brandCss, pageCss, type Brand } from "./report.ts";

export type CriticsOptions = { brand?: Brand | null; /** Printed: without the bar and on white. */ pdf?: boolean; timeZone?: string; /** An address or data: for a screen, or nothing. */ picture?: (id: string) => string | undefined; /** A critic's portrait as data, or nothing. */ face?: (critic: string) => string | undefined };
/** Said wherever a review is read. */
export const CRITICS_NOTE = "These critics are simulated specialists. Their advice is opinion, not a forecast, so check important decisions with real customers.";
const css = `.rf .cr-first{background:var(--tint);border-radius:12px;padding:22px 24px;margin-top:22px}.rf .cr-first h2{margin:0 0 6px;font-size:13px;color:var(--muted);font-weight:500;letter-spacing:0}.cr-first>b{display:block;font-size:22px;line-height:1.3;font-weight:650;letter-spacing:-.01em;margin-bottom:8px}.rf .cr-next{padding-left:20px;list-style:decimal;margin:12px 0 0}.cr-next li{margin:4px 0}
.cr-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:8px 0}.cr-two>div{border:1px solid var(--line);border-radius:10px;padding:12px 14px}.cr-two b{display:block;font-size:12px;color:var(--muted);font-weight:500}.cr-dis{margin-top:20px;break-inside:avoid}.rf .cr-dis h3{margin:0 0 4px}
.cr-who{display:flex;align-items:center;gap:8px}.rf .cr-face{width:28px;height:28px;border-radius:50%;flex:none}.rf h2 .cr-face{width:36px;height:36px}.cr-who small{display:block;font-size:12px;font-weight:500;letter-spacing:0;color:var(--muted);line-height:1.3}
.cr-point{margin-top:18px;break-inside:avoid}.rf .cr-point h3{margin:0 0 4px}.cr-kind{font-size:12px;font-weight:500;color:var(--muted);margin-left:8px}.cr-point blockquote{margin:8px 0 0;padding:0 0 0 12px;border-left:2px solid var(--line);color:var(--muted)}.cr-shots{display:flex;flex-wrap:wrap;gap:16px;margin-top:14px;align-items:flex-start}.cr-shots figure{margin:0;max-width:300px}.cr-shots figure.phone{max-width:140px}.cr-shots img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:8px}.cr-shots figcaption{font-size:12px;color:var(--muted);margin-top:4px}
@media print{.rf .fix{break-after:avoid}.rf-block>h2+p{break-after:avoid}}@media(max-width:720px){.cr-two{grid-template-columns:minmax(0,1fr)}}`;

/** What was reviewed, in a few words. */
export const reviewedWhat = (r: Pick<Review, "ask">): string => (r.ask.kind === "page" ? "Web page" : r.ask.kind === "question" ? "Question" : { email: "Email", ad: "Ad", post: "Post", other: "Text" }[r.ask.form]);
const title = (id: string) => criticOf(id)?.title ?? id;
/** Who says it: the portrait when there is one, the name and the field. */
const who = (id: string, o: CriticsOptions) => { const src = o.face?.(id); return `<span class=cr-who>${src ? `<img alt="" class=cr-face src="${e(src)}">` : ""}<span>${e(criticOf(id)?.name ?? id)}${criticOf(id) ? `<small>${e(title(id))}</small>` : ""}</span></span>`; };
const points = (all: readonly CriticPoint[]) => all.map((p) => `<div class=cr-point><h3>${e(p.title)}<span class=cr-kind>${p.kind === "keep" ? "Keep" : "Change"}</span></h3><p>${e(p.why)}</p><p><b>${p.kind === "keep" ? "How to keep it" : "Do"}</b> ${e(p.do)}</p>${p.quote ? `<blockquote>“${e(p.quote)}”</blockquote>` : ""}${p.screen ? `<p class=muted>Seen on screen ${e(p.screen.slice(1))}</p>` : ""}</div>`).join("");

export function criticsHtml(r: Review, o: CriticsOptions = {}): string {
  const { brand } = o, v = r.verdict, maker = brand?.company ?? "climbOS", day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: o.timeZone ?? "UTC" }).format(new Date(r.date)), part = (heading: string, body: string) => (body ? `<section class="rf-block part"><h2>${heading}</h2>${body}</section>` : ""), section = (heading: string, body: string) => part(e(heading), body);
  const shots = r.material.shots.flatMap((s) => { const src = o.picture?.(s.id); return src ? [`<figure class="${s.device}"><img alt="${e(`Screen ${s.id.slice(1)}, ${s.device === "phone" ? "on a phone" : "on a computer"}`)}" src="${e(src)}"><figcaption>Screen ${e(s.id.slice(1))}, ${s.device === "phone" ? "phone" : "computer"}</figcaption></figure>`] : []; }).join("");
  const logo = brand ? (brand.logo ? `<img alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b>${e(brand.company)}</b>`) : "", bar = o.pdf ? "" : `<div class=rp-bar>${logo || `${MARK}<b>climbOS</b>`}<span>${e(r.title)}, ${day}</span></div>`;
  const main = `${brand && o.pdf ? `<div class=brand>${logo}</div>` : ""}<h1>${e(r.title)}</h1><p class=muted>${e(reviewedWhat(r))}${r.ask.kind === "page" ? ` · ${e(r.ask.url)}` : ""} · ${day} · ${plural(r.takes.length, "critic")}</p>`
    + (v ? `<section class=cr-first><h2>Do this first</h2><b>${e(v.do_first)}</b><p>${e(v.why)}</p>${v.next.length ? `<ol class=cr-next start=2>${v.next.map((n) => `<li>${e(n)}</li>`).join("")}</ol>` : ""}</section>` : "")
    + `<p class=caution>${e(CRITICS_NOTE)}</p>`
    + (r.ask.kind === "question" ? section("The question", `<p>${e(r.ask.question)}</p>`) : "")
    + (v ? section("Where they disagree", v.disagreements.length ? v.disagreements.map((d) => `<div class=cr-dis><h3>${e(d.topic)}</h3><div class=cr-two>${[d.first, d.second].map((s) => `<div><b>${who(s.critic, o)}</b>${e(s.says)}</div>`).join("")}</div>${d.settles ? `<p><b>What would settle it</b> ${e(d.settles)}</p>` : ""}</div>`).join("") : "<p>Nobody wanted something the others spoke against.</p>")
      + section("What they agree on", v.agree.length ? `<ul class=dots>${v.agree.map((a) => `<li>${e(a.what)} <span class=muted>${e(a.critics.map((c) => criticOf(c)?.name ?? c).join(", "))}</span></li>`).join("")}</ul>` : "") + section("Watch out for", v.watch.trim() ? `<p>${e(v.watch)}</p>` : "") : "")
    + r.takes.map((t) => part(who(t.critic, o), `<p>${e(t.verdict)}</p><p class=fix><b>Would change first</b> ${e(t.first)}</p>${points(t.points)}`)).join("")
    + section("What they looked at", shots ? `<div class=cr-shots>${shots}</div>` : r.ask.kind === "text" ? `<p style="white-space:pre-wrap">${e(r.ask.text)}</p>` : "")
    + section("How this was made", `<p>${e(`${brand ? "An AI model" : "Claude"} played each critic in turn, and none of them saw what another said. ${maker} checked that every point quotes the material or shows a screen of it.${r.ask.brief?.trim() ? " They also read the team’s business brief, which isn’t shown here." : ""}`)}</p>`);
  const foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ") : `Made with climbOS · © ${new Date(r.date).getUTCFullYear()} Space Cherries LLC. All rights reserved.`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${e(`${r.title}: marketing review`)}</title><style>${vars}${figureCss}${pageCss}${o.pdf ? "" : pageLook}${css}${brandCss(brand)}</style></head><body class=rp>${bar}<main class=rf>${main}<footer>${foot}</footer></main></body></html>`;
}
