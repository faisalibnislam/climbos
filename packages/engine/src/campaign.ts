// A whole campaign: an ad, the page it opens and the emails that follow, met by the same people one after the other. Each step is a test of its own; only who meets it, and why, comes from the step before.
import { adActs, judged } from "./ad.ts";
import { stoppedByLimit } from "./docActs.ts";
import { block, escapeHtml as e, portrait, type FaceSource } from "./figures.ts";
import { asideNote, landingSetup, noClicks, wentAside } from "./journey.ts";
import { kindOf } from "./kinds/index.ts";
import { readSeries } from "./more.ts";
import { outOfPatience, seriesActs } from "./moreActs.ts";
import { cutText, graphemes, PLACE, POST_LIMITS, readPost } from "./post.ts";
import type { Brand } from "./brand-page.ts";
import { feedActs } from "./social.ts";
import { completed, hostOf, isComplete, madeSince, pagesSeen, type Persona, type Run, type Setup, type Visit } from "./types.ts";
import { pairFile } from "./versus.ts";

const typeOf = (setup: Setup) => kindOf(setup).type;
const isAd = (setup: Setup) => typeOf(setup) === "searchAd" || typeOf(setup) === "socialAd";
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const sentence = (s: string) => (/[.!?…。！？]$/.test(s) ? s : `${s}.`);

/** Whether this person went to the page of the ad they were shown. */
export const clickedAd = (ad: Run, v: Visit): boolean => (typeOf(ad.setup) === "socialAd" ? feedActs(v).clicked : adActs(v).clicked);
/** Whether someone went on from the page: they finished, and reached its goal, pressed its final button or said they would act now. The cloud's `wentOn` counts the same, and a stored visit can hold null for nothing. */
export const wentOn = (v: Visit): boolean => isComplete(v) && (v.reachedAt != null || v.steps.some((s) => s.stoppedAt != null) || v.interview!.intent === "act_now");

const HERE = "You are now on the page it opened.";
/** Why a viewer is on the page: their own reason, and the post in the words they saw. Someone who never opened the whole post knows only its start. */
function tapped(ad: Run, v: Visit): string {
  const post = readPost(ad.setup.subject!), { cut } = POST_LIMITS[post.style], short = graphemes(post.text) > cut && !feedActs(v).more;
  const said = [short ? `${cutText(post.text, cut).trimEnd()}…` : post.text, post.headline].map(oneLine).filter(Boolean).map(sentence).join(" ");
  return `${v.situation.trim()} You were scrolling ${PLACE[post.style]} and tapped ${said ? `this: “${said}”` : `an ad${post.name ? ` from ${oneLine(post.name)}` : ""}.`} ${HERE}`.trim();
}
/** Someone's own reason, without what they were told on their way from the ad to the page. */
const ownReason = (situation: string) => { const s = situation.trim(), at = s.search(/You (?:typed “|were scrolling )/); return s.endsWith(HERE) && at >= 0 ? s.slice(0, at).trim() : s; };
/** The end of “signed up there”: the button they pressed, and what the page offers as they understood it, or else as its test did. Without it readers judge the emails as if they never knew. */
function signedUpFor(page: Run, v: Visit): string {
  const button = oneLine(v.steps.find((s) => s.stoppedAt)?.stoppedAt ?? ""), what = cutText(oneLine(v.interview?.purpose || "") || oneLine(page.site?.purpose ?? ""), 300);
  return `${button ? ` with “${cutText(button, 60)}”` : ""}.${what ? ` What you signed up for, as you understood it: “${what}”${/[.!?…]$/.test(what) ? "" : "."}` : ""}`;
}
/** Only these people, in this order, each for their own reason. A second group would be people who never came this way, so none comes along. */
function only(setup: Setup, before: Run, went: Visit[], why: (v: Visit) => string): Setup {
  const { confirm: _, ...rest } = setup;
  return { ...rest, mode: "motivation", devices: before.setup.devices, personas: went.map((v) => v.persona), situations: Object.fromEntries(went.map((v, n) => [`V${String(n + 1).padStart(2, "0")}`, why(v)])) };
}

/**
 * A later step of a campaign, cut down to the people who went on from the step before it: the page to whoever clicked the ad, the emails to whoever signed up on the page.
 * Everything about them comes from `before`, so a restart, which begins from the setup saved here, gives the same people again. Any other test is left as it is.
 */
export function campaignSetup(setup: Setup, before: Run): Setup {
  if (!setup.subject && typeOf(before.setup) === "searchAd") return landingSetup(setup, before);
  if (!setup.subject && typeOf(before.setup) === "socialAd") return only(setup, before, completed(before).filter((v) => clickedAd(before, v)), (v) => tapped(before, v));
  if (setup.subject?.type !== "sequence" || before.setup.subject) return setup;
  const { brand, fromName } = setup.subject.fields, from = oneLine(brand ?? "") || oneLine(fromName ?? "") || hostOf(before.setup.url);
  return only(setup, before, before.visits.filter(wentOn), (v) => `${ownReason(v.situation)} You saw an ad from ${from}, opened its page and signed up there${signedUpFor(before, v)} What follows arrives over the next days.`.trim());
}

/**
 * `noticed` saw the ad. `aside` of those who clicked chose only a link under it, which has a page of its own. `arrived` clicked and finished a visit to the page, and `stayed` of them went past its first screen or signed up on it. `readers` signed up and finished the emails, and `stillThere` of them got the last one and didn't leave the list.
 * Nobody is counted in a stage they didn't reach. In a row, null means that they didn't, or that the stage has no report yet. `where` says how far they got, and `stopped` is the first thing they said at the stage where they stopped.
 */
export type Campaign = {
  people: number; noticed: number; clicked: number; aside: number; arrived: number; stayed: number; signed: number; readers: number; emails: { n: number; opened: number }[]; stillThere: number;
  rows: { persona: Persona; clicked: boolean; signed: boolean | null; lastOpened: number | null; where: string; stopped: string | null }[];
};
/** What became of everyone who was shown the ad. Null when `ad` isn't a search ad's or a social ad's test. */
export function campaign(ad: Run, page: Run | null, emails: Run | null): Campaign | null {
  if (!isAd(ad.setup)) return null;
  const by = (visits: Visit[]) => new Map(visits.map((v) => [v.persona.id, v])), finished = (r: Run | null) => (r?.analysis ? completed(r) : []), saw = new Set(judged(ad).map((v) => v.id));
  const people = completed(ad), clicked = new Set(people.filter((v) => clickedAd(ad, v)).map((v) => v.persona.id)), aside = new Set(people.filter((v) => typeOf(ad.setup) === "searchAd" && wentAside(ad, v, page)).map((v) => v.persona.id));
  const on = by(finished(page).filter((v) => clicked.has(v.persona.id))), signed = new Set([...on.values()].filter(wentOn).map((v) => v.persona.id));
  const got = by(finished(emails).filter((v) => signed.has(v.persona.id))), count = emails && typeOf(emails.setup) === "sequence" ? readSeries(emails.setup.subject!).gaps.length : 0;
  const acts = new Map([...got].map(([id, v]) => [id, seriesActs(v, count)])), there = (id: string) => { const a = acts.get(id); return Boolean(a?.days.at(-1)?.shown && !a.stopped); };
  const first = (v: Visit) => v.steps[0]?.act.comment.trim() || null;
  const reading = (v: Visit): [where: string, stopped: string | null] => {
    const a = acts.get(v.persona.id)!, last = a.lastOpened;
    if (a.stopped) return [a.stopped.how === "spam" ? `Reported email ${a.stopped.day} as spam` : `Unsubscribed at email ${a.stopped.day}`, first(v)];
    if (there(v.persona.id)) return [last ? "Still on the list after the last email" : "Still on the list, but opened no email", null];
    if (outOfPatience(v, count)) return [last ? `Stopped opening after email ${last}` : "Stopped before opening an email", first(v)];
    // The study's own limit isn't somebody giving up.
    if (stoppedByLimit(emails!.setup, v)) return [`The study’s step limit ended the visit ${last ? `after email ${last}` : "before they opened an email"}`, null];
    return [last ? `Left after email ${last}` : "Left before opening an email", first(v)];
  };
  const far = (v: Visit): [where: string, stopped: string | null] => {
    const id = v.persona.id, visit = on.get(id), read = got.get(id);
    if (!clicked.has(id)) return [saw.has(v.id) ? "Saw the ad and didn’t click" : "Didn’t notice the ad", first(v)];
    if (aside.has(id)) return ["Chose a link under the ad, which has a page of its own", null];
    if (!page?.analysis) return ["Clicked the ad", null];
    if (!visit) return ["Clicked, but didn’t finish the visit to the page", null];
    if (!signed.has(id)) return ["Opened the page and didn’t sign up", first(visit)];
    if (!emails?.analysis) return ["Signed up", null];
    return read ? reading(read) : ["Signed up, but didn’t finish the emails", null];
  };
  return {
    people: people.length, noticed: saw.size, clicked: clicked.size, aside: aside.size, arrived: on.size,
    stayed: [...on.values()].filter((v) => wentOn(v) || pagesSeen(v) > 1 || v.steps.some((s) => (s.scrolled ?? 0) > 0)).length,
    signed: signed.size, readers: got.size, stillThere: [...got.keys()].filter(there).length,
    emails: Array.from({ length: count }, (_, i) => ({ n: i + 1, opened: [...acts.values()].filter((a) => a.days[i]!.opened).length })),
    rows: people.map((v) => { const id = v.persona.id, [where, stopped] = far(v); return { persona: v.persona, clicked: clicked.has(id), signed: on.has(id) ? signed.has(id) : null, lastOpened: acts.get(id)?.lastOpened ?? null, where, stopped }; }),
  };
}

/** The way from the ad to the last email. The ad's steps are out of everyone, the page's out of those who finished a visit to it, and the emails' out of those who got them. Null when nobody got that far, or nobody can say yet. */
export function campaignSteps(c: Campaign): { title: string; n: number | null; of: number }[] {
  const at = (title: string, n: number, of: number) => ({ title, n: of ? n : null, of });
  return [
    at("Saw the ad", c.noticed, c.people), at("Clicked", c.clicked, c.people), at("Stayed on the page", c.stayed, c.arrived), at("Signed up", c.signed, c.arrived),
    ...c.emails.map((m) => at(`Opened email ${m.n}`, m.opened, c.readers)), at("Still on the list at the end", c.stillThere, c.readers),
  ];
}
/** What it means when people came to the page and nobody signed up: with so few, nothing against it. `arrived` is how many came, or null when nobody can say. Reports from before engine 4 called it the finding. */
export function noSignups(ad: Run | null, arrived: number | null): string {
  if (ad && !madeSince(ad, 4)) return "That is the finding: the page didn’t turn a click into a sign-up for these people.";
  return `With ${!arrived ? "so few people" : arrived === 1 ? "1 person" : `${arrived} people`} on the page, no sign-ups is normal even for a good page. Read why they left.`;
}
/** What a campaign's test can't tell. */
export const CAMPAIGN_CAVEAT = "Simulated people are good at finding where a campaign loses them. They don’t predict click-through, sign-ups or sales.";
/** What “Signed up” counts, since nobody submits a real form. Said once under the figures. */
export const SIGNED_UP = "“Signed up” also counts people who only said they would act now.";
const unfinished = (went: number, came: number, did: string, what: string) => (went > came ? `${went - came} of the ${went} ${went === 1 ? "person" : "people"} who ${did} didn’t finish ${what}.` : "");

/** Who went on to a later step and isn't in its numbers, because they didn't finish it. */
export const campaignMissed = (c: Campaign, page: Run | null, emails: Run | null): string[] =>
  [page?.analysis ? unfinished(c.clicked - c.aside, c.arrived, c.aside ? "clicked the ad itself" : "clicked", "the visit to the page") : "", asideNote(c) ?? "", emails?.analysis ? unfinished(c.signed, c.readers, "signed up", "the emails") : ""].filter(Boolean);

/** Why the numbers end where they do. `broke` says why a later step ended without a report. */
export function campaignNote(c: Campaign, ad: Run, page: Run | null, emails: Run | null, broke: { page?: string; emails?: string } = {}): string {
  if (!c.clicked) return `Nobody clicked the ad, so nobody reached the page. ${noClicks(ad)}`;
  if (c.aside === c.clicked) return asideNote(c)!;
  if (!page?.analysis) return broke.page || "The page has no report yet.";
  const missed = [broke.page, unfinished(c.clicked - c.aside, c.arrived, c.aside ? "clicked the ad itself" : "clicked", "the visit to the page"), asideNote(c)];
  if (!c.arrived) return missed.filter(Boolean).join(" ");
  if (!c.signed) return [...missed, `Nobody signed up on the page, so nobody got the emails. ${noSignups(ad, c.arrived)}`].filter(Boolean).join(" ");
  return [...missed, broke.emails, emails?.analysis ? unfinished(c.signed, c.readers, "signed up", "the emails") : !broke.emails && "The emails have no report yet."].filter(Boolean).join(" ");
}
/** The way from the ad to the last email in one line, then everyone with how far they got, ending with what a campaign's test can't tell. `broke` says why a later step ended without a report. */
export function campaignFigures(ad: Run, page: Run | null, emails: Run | null, from?: FaceSource, broke: { page?: string; emails?: string } = {}): string {
  const c = campaign(ad, page, emails);
  if (!c || !c.people) return "";
  const way = [`<b>${c.people}</b> ${c.people === 1 ? "person" : "people"}`, ...campaignSteps(c).flatMap((s) => (s.n === null ? [] : [`<b>${s.n} of ${s.of}</b> ${s.title.charAt(0).toLowerCase()}${s.title.slice(1)}`]))];
  const rows = c.rows.map((r) => `<li>${portrait(r.persona, from, "rf-small-face")}<div><b>${e(r.persona.name)}</b> <small>${e(r.where)}</small>${r.stopped ? `<span style="display:block;overflow-wrap:anywhere">“${e(r.stopped)}”</span>` : ""}</div></li>`).join("");
  return block("From the ad to the last email", campaignNote(c, ad, page, emails, broke), `<p class=rf-said>${way.join(" → ")}</p><h3>How far each person got, and their first words where they stopped</h3><ul class=rf-out>${rows}</ul>${c.arrived ? `<p class=rf-note>${e(SIGNED_UP)}</p>` : ""}<p class=rf-note>${e(CAMPAIGN_CAVEAT)}</p>`);
}
/** The campaign as a file of its own. */
export function campaignHtml(ad: Run, page: Run | null, emails: Run | null, o: { host: string; brand?: Brand | null; face?: FaceSource; /** Why a later step ended without a report. */ broke?: { page?: string; emails?: string } }): string {
  const name = `${o.host}, whole campaign`;
  return pairFile(ad, `: ${name}`, `<header class=rf-versus><h1>${e(name)}</h1><p class=rf-lead>${e("Whoever clicked the ad went on to the page it opens, and whoever signed up there got the emails.")}</p></header>${campaignFigures(ad, page, emails, o.face, o.broke)}`, o.brand);
}
