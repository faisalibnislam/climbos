// A review by the marketing critics as one page: for a PDF, a file and a shared link. No scripts, nothing fetched.
import { criticOf, EFFORT_SAID, pageSaid, shortAddress, type Advice, type CriticPoint, type Review, type ReviewMaterial, type Shot } from "./critics.ts";
import type { Fate, CriticReply } from "./critics-after.ts";
import { escapeHtml as e, plural } from "./figures.ts";
import { initialsOf, ownColor, type OwnCritic } from "./review-parts.ts";
import { framedPage, pageDay, pageFirst, pagePart as section, pagePartOf, type PageOptions } from "./page-frame.ts";

export type CriticsOptions = PageOptions & { /** An address or data: for a screen, or nothing. */ picture?: (id: string) => string | undefined; /** A critic's portrait as data, or nothing. */ face?: (critic: string) => string | undefined };
/** Said wherever a review is read. */
export const CRITICS_NOTE = "These critics are simulated specialists. Their advice is opinion, not a forecast, so check important decisions with real customers.";
const css = `.cr-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:8px 0}.cr-two>div{border:1px solid var(--line);border-radius:10px;padding:12px 14px}.cr-two b{display:block;font-size:12px;color:var(--muted);font-weight:500}.rf .cr-reply{margin:10px 0 0;padding-top:10px;border-top:1px solid var(--line)}.cr-dis{margin-top:20px;break-inside:avoid}.rf .cr-dis h3{margin:0 0 4px}
.cr-who{display:flex;align-items:center;gap:8px}.rf .cr-face{width:28px;height:28px;border-radius:50%;flex:none}.rf h2 .cr-face{width:36px;height:36px}.cr-own{display:grid;place-items:center;color:#fff;font-size:11px;font-weight:600;-webkit-print-color-adjust:exact;print-color-adjust:exact}.cr-who small{display:block;font-size:12px;font-weight:500;letter-spacing:0;color:var(--muted);line-height:1.3}
.cr-shots{display:flex;flex-wrap:wrap;gap:16px;margin-top:14px;align-items:flex-start}.cr-shots figure{margin:0;max-width:300px}.cr-shots figure.phone{max-width:140px}.cr-shots img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:8px}.cr-shots figcaption{font-size:12px;color:var(--muted);margin-top:4px}
@media(max-width:720px){.cr-two{grid-template-columns:minmax(0,1fr)}}`;

/** What was reviewed, in a few words. */
export const reviewedWhat = (r: Pick<Review, "ask">): string => (r.ask.kind === "page" ? "Web page" : r.ask.kind === "question" ? "Question" : r.ask.kind === "picture" ? { ad: "Ad in pictures", post: "Post in pictures", other: "Pictures" }[r.ask.form] : { email: "Email", ad: "Ad", post: "Post", other: "Text" }[r.ask.form]);
/** What a screen or a picture is called: "Screen 3", "Picture 1". */
export const shotName = (s: Pick<Shot, "id" | "device">) => `${s.device === "picture" ? "Picture" : "Screen"} ${s.id.slice(1)}`;
/** The same with the page it is of and what it was seen on: "Screen 6, example.com/prices, computer". */
export const shotSaid = (s: Shot, m: Partial<ReviewMaterial>) => [shotName(s), ...(s.of ? [pageSaid(m, s.of) ?? []].flat() : []), ...(s.device === "picture" ? [] : [s.device === "phone" ? "phone" : "computer"])].join(", ");
/** What a critic is called in a sentence: "Kenji". One that a team made is called what the team calls them. */
export const calledShort = (id: string, own?: readonly OwnCritic[]): string => { const c = criticOf(id, own); return c ? (c.color === undefined ? c.name.split(" ")[0]! : c.name) : id; };
/** "Kenji stands by it", "Viktor changed their mind". */
export const replySaid = (r: Pick<CriticReply, "critic" | "moved">, own?: readonly OwnCritic[]): string => `${calledShort(r.critic, own)} ${r.moved ? "changed their mind" : "stands by it"}`;
/** What is said beside the advice once somebody has moved, or nothing: it was written before. */
export function movedSaid(v: Advice, replies: readonly CriticReply[], own?: readonly OwnCritic[]): string {
  const moved = replies.filter((r) => r.moved && v.disagreements[r.about]);
  return moved.length ? `After this was written, ${moved.map((r) => `${calledShort(r.critic, own)} changed their mind about “${v.disagreements[r.about]!.topic}”`).join(", and ")}.` : "";
}
type Own = readonly OwnCritic[] | undefined;
/** Who says it: the portrait when there is one, or initials on a color, the name and the field. */
const who = (id: string, o: CriticsOptions, own: Own) => { const src = o.face?.(id), c = criticOf(id, own); return `<span class=cr-who>${c?.color !== undefined ? `<span class="cr-face cr-own" style="background:${ownColor(c.color)}">${e(initialsOf(c.name))}</span>` : src ? `<img alt="" class=cr-face src="${e(src)}">` : ""}<span>${e(c?.name ?? id)}${c ? `<small>${e(c.title)}</small>` : ""}</span></span>`; };
/** Where a point can be looked up: its screen, its page when there are several, or both. */
const seenOn = (p: CriticPoint, m: ReviewMaterial) => {
  const shot = p.screen && shotName(m.shots.find((s) => s.id === p.screen) ?? { id: p.screen, device: "desktop" }).toLowerCase(), page = p.where && pageSaid(m, p.where);
  return shot || page ? `<p class=muted>${e(shot ? `Seen on ${[shot, page].filter(Boolean).join(", ")}` : `On ${page}`)}</p>` : "";
};
const points = (all: readonly CriticPoint[], m: ReviewMaterial) => all.map((p) => `<div class=cr-point><h3>${e(p.title)}<span class=cr-kind>${p.kind === "keep" ? "Keep" : "Change"}</span></h3><p>${e(p.why)}</p><p><b>${p.kind === "keep" ? "How to keep it" : "Do"}</b> ${e(p.do)}</p>${p.quote ? `<blockquote dir=auto>“${e(p.quote)}”</blockquote>` : ""}${seenOn(p, m)}${p.effort ? `<p class=muted>${EFFORT_SAID[p.effort]}, the critic’s guess</p>` : ""}${p.against ? `<blockquote><b>${e(pageSaid(m, p.against.rival) ?? "A rival")} says</b> <bdi>“${e(p.against.quote)}”</bdi></blockquote>` : ""}</div>`).join("");
/** What became of the points of the review before it. */
function since(r: Review, timeZone?: string): string {
  const c = r.compared; if (!c) return "";
  const list = (name: string, all: readonly { title: string; words?: string }[]) => (all.length ? `<h3>${name}</h3><ul class=dots>${all.map((p) => `<li>${e(p.title)}${p.words ? ` <bdi class=muted>“${e(p.words)}”</bdi>` : ""}</li>`).join("")}</ul>` : ""), now = (f: Fate) => c.points.filter((p) => p.now === f);
  const fresh = c.fresh.flatMap((ref) => { const [critic, n] = ref.split(" "), p = r.takes.find((t) => t.critic === critic)?.points[Number(n) - 1]; return p ? [p] : []; }).map((p) => ({ title: p.title }));
  return section("Since the review before", `<p class=muted>${e(`${c.title}, ${pageDay(c.date, timeZone)}`)}</p>${list("Fixed", now("fixed"))}${list("Still there", now("still"))}${list("Can’t tell", now("unclear"))}${list("New", fresh)}`);
}

export function criticsHtml(r: Review, o: CriticsOptions = {}): string {
  const v = r.verdict, own = r.ask.own;
  const m = r.material, shots = m.shots.flatMap((s) => { const src = o.picture?.(s.id); return src ? [`<figure class="${s.device}"><img alt="${e(shotSaid(s, m))}" src="${e(src)}"><figcaption>${e(shotSaid(s, m))}</figcaption></figure>`] : []; }).join("");
  // A rival's page is named and its words are quoted. Its screen stays with the team.
  const list = (name: string, all: readonly string[]) => (all.length ? `<p><b>${name}</b> ${e(all.join(", "))}</p>` : ""), besides = list(r.ask.kind === "page" ? "More pages" : "The page it leads to", (m.pages ?? []).map((p) => shortAddress(p.url))) + list("Rivals they compared it with", (m.rivals ?? []).map((p) => shortAddress(p.url))) + (m.missed ?? []).map((x) => `<p class=muted>${e(`${shortAddress(x.url)} couldn’t be read. ${x.why}`)}</p>`).join("");
  const text = r.ask.kind === "text" || r.ask.kind === "picture" ? r.ask.text?.trim() : "";
  return framedPage({ title: r.title, kind: "marketing review", date: r.date, css, under: [reviewedWhat(r), ...(r.ask.kind === "page" ? [r.ask.url] : []), pageDay(r.date, o.timeZone), plural(r.takes.length, "critic")].join(" · "), main: ({ maker, model }) => (v ? pageFirst(v) : "") + (v && movedSaid(v, r.replies ?? [], own) ? `<p class=muted>${e(movedSaid(v, r.replies ?? [], own))}</p>` : "") + since(r, o.timeZone)
    + `<p class=caution>${e(CRITICS_NOTE)}</p>`
    + (r.ask.kind === "question" ? section("The question", `<p dir=auto>${e(r.ask.question)}</p>`) : "")
    + (v ? section("Where they disagree", v.disagreements.length ? v.disagreements.map((d, n) => `<div class=cr-dis><h3>${e(d.topic)}</h3><div class=cr-two>${[d.first, d.second].map((s) => `<div><b>${who(s.critic, o, own)}</b>${e(s.says)}${(r.replies ?? []).filter((x) => x.about === n && x.critic === s.critic).map((x) => `<p class=cr-reply><b>${e(replySaid(x, own))}</b>${e(x.says)}</p>`).join("")}</div>`).join("")}</div>${d.settles ? `<p><b>What would settle it</b> ${e(d.settles)}</p>` : ""}</div>`).join("") : "<p>Nobody wanted something the others spoke against.</p>")
      + section("What they agree on", v.agree.length ? `<ul class=dots>${v.agree.map((a) => `<li>${e(a.what)} <span class=muted>${e(a.critics.map((c) => criticOf(c, own)?.name ?? c).join(", "))}</span></li>`).join("")}</ul>` : "") + section("Watch out for", v.watch.trim() ? `<p>${e(v.watch)}</p>` : "") : "")
    + r.takes.map((t) => pagePartOf(who(t.critic, o, own), `<p>${e(t.verdict)}</p><p class=fix><b>Would change first</b> ${e(t.first)}</p>${points(t.points, m)}`)).join("")
    + section("What they looked at", (text ? `<p dir=auto style="white-space:pre-wrap">${e(text)}</p>` : "") + besides + (shots ? `<div class=cr-shots>${shots}</div>` : ""))
    + section("How this was made", `<p>${e(`${model} played each critic in turn, and none of them saw what another said.${r.replies?.length ? " Those who disagreed then read each other once and answered." : ""} ${maker} checked that every point quotes the material or shows a screen of it.${r.ask.brief?.trim() ? " They also read the team’s business brief, which isn’t shown here." : ""}`)}</p>`) }, o);
}
