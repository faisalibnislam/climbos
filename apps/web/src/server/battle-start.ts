// Starting a Competitor battle: the websites, the wish and the buyers are checked here again, whoever sends them, and each address is opened once to see where it leads.
import "server-only";
import { DOLLAR } from "@climbos/cloud/money";
import { battleReady, hostOf, isPrivate, likelyVisit, namesMissing, testPeople, webAddress, withFaces, type Devices, type Persona, type Setup } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import { decodeHtml, htmlInCharset, pageFacts } from "@climbos/email";
import { z } from "zod";
import { BUYERS, battleSites, MOST_GOAL, MOST_OTHERS, MOST_SITE_NAME, MOST_TERMS, NO_CHAT, oneLine, twice } from "@/lib/battle-form";
import { costsOf } from "@/lib/costs";
import { roomFor, siteCost } from "@/lib/more-cost";
import { CloudError } from "./cloud";
import { address, fetchPublic, robotsAllow, robotsAt } from "./link";
import type { Start, StartInput, Who } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** A text whose refusal is a whole sentence. */
const text = (most: number, why: string) => z.string().trim().refine((t) => t.length <= most, why), name = text(MOST_SITE_NAME, `Keep each name to ${MOST_SITE_NAME} characters.`).optional(), term = (what: string) => text(MOST_TERMS, `Keep the ${what} to ${MOST_TERMS} characters.`).optional();
/** What a battle is started with besides the team's own address, which is `url`. */
export const battleInput = z.object({
  /** What the team's own website is called on the buyers' list. Its address without one, as for the others. */ name,
  others: z.array(z.object({ url: z.string().max(2000), name })).refine((o) => o.length > 0, "Add a competitor.").refine((o) => o.length <= MOST_OTHERS, "A battle can have up to five competitors."),
  goal: text(MOST_GOAL, `Say what the buyer wants in ${MOST_GOAL} characters or fewer.`).refine((t) => t !== "", "Say what the buyer wants."), budget: term("budget"), deadline: term("deadline"),
});
export const BATTLE_ONE_GROUP = "A battle uses one group of buyers.";
const ALONE = "A battle is a test of its own, with one group and one wish. Leave out everything else.";
const NOT_ON_MAC = "This Mac can’t play battles yet. Update climbOS, or run the battle on climbOS servers.";

const MOST_PAGE = 2 * 1024 * 1024, SECONDS = 8;
/** What stands between a page's own title and the name of its website. */
const BETWEEN = /\s+[|·•–—-]\s+|\s*\|\s*|:\s+/;
/** The part of a title that is the website's name: the one its address says too, or a short title without parts. */
function nameIn(title: string, host: string): string {
  const parts = title.split(BETWEEN).map((x) => x.trim()).filter(Boolean), flat = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), label = flat(host.split(".").at(-2) ?? host);
  return parts.find((x) => flat(x) && (flat(x) === label || (x.length <= 40 && (flat(x).includes(label) || (flat(x).length > 3 && label.includes(flat(x))))))) ?? (parts.length === 1 && title.length <= 30 && !/^(?:home|welcome|index)\b/i.test(title) ? title : "");
}
/** Words that praise, and numbers: a claim, unless the website's address says the same, as with 7-eleven.com or bestbuy.com. */
const CLAIMS = /#|№|\p{N}+|(?<!\p{L})(?:best|official|leading|rated|trusted|top|cheapest|award|number one)(?!\p{L})/giu;
/** Where a slogan begins behind a name. A hyphen inside a word, as in Coca-Cola, isn't one. */
const SLOGAN = /\s*[,|·•:–—]|\s+-|-\s/;
/**
 * What a page calls itself, cut down to a name: buyers read it on their list, so a rival's “Quill, rated #1” would steer them there. Only the part before a slogan or a claim stays,
 * in at most 40 letters and without half a word. Nothing when no name is left. The person can still write another one.
 */
function plainName(said: string, host: string): string {
  const flat = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), first = oneLine(said).split(SLOGAN)[0]!, claim = [...first.matchAll(CLAIMS)].find((m) => !flat(m[0]) || !flat(host).includes(flat(m[0])));
  const name = (claim ? first.slice(0, claim.index) : first).replace(/[^\p{L}\p{N}\p{M}.!?)+&’']+$/u, "").trim(), letters = [...name];
  if (/^(?:the|an?|our|your)?$/i.test(name)) return "";
  return letters.length <= MOST_SITE_NAME ? name : letters.slice(0, MOST_SITE_NAME + 1).join("").replace(/\s+\S*$|\S$/, "");
}
/** A name and its ending, such as quill.com or quill.co.uk, without anything in front. */
const BARE = /^[^.]+\.(?:[^.]{2,}|(?:co|com|org|net|gov|edu|ac)\.[^.]{2})$/i;
/** What a website calls itself, and where its address leads when that is somewhere else. Its robots.txt is asked before each address on the way, and it is opened once. Whatever goes wrong, the name is left to the person. */
export async function siteNamed(typed: string, signal: AbortSignal): Promise<{ name: string; leads: string | null; /** Nothing answers at the typed address, and the website is found with www in front. */ instead?: true }> {
  const none = { name: "", leads: null }, from = webAddress(typed);
  if (!from || isPrivate(from)) return none;
  let at = from;
  try {
    const says = await robotsAt(from, signal);
    if (says === "silent" && BARE.test(new URL(from).hostname)) {
      const url = new URL(from);
      url.hostname = `www.${url.hostname}`;
      if ((await robotsAt(url.href, signal)) === "silent") return none;
      const { name, leads } = await siteNamed(url.href, signal);
      return { name, leads: leads ?? url.href, instead: true };
    }
    if (says !== "yes") return none;
    const page = await fetchPublic(from, { allowed: (m) => m === "text/html", most: MOST_PAGE, seconds: SECONDS, accept: "text/html", signal, before: async (next) => { at = next; if (!(await robotsAllow(next, signal))) throw new CloudError("invalid", ""); } });
    const { title, meta } = pageFacts(decodeHtml(htmlInCharset(page.bytes, page.charset)));
    const host = hostOf(at), names = [meta["og:site_name"], meta["application-name"], nameIn(oneLine(title), host)].map((t) => plainName(t ?? "", host));
    return { name: names.find(Boolean) ?? "", leads: at === from ? null : at };
  } catch { return at === from ? none : { name: "", leads: at }; }
}

/** What `prepare` answers for a battle. `group` reads a group of people, and `misses` says why a Mac can't play them. */
export async function battlePrepared(who: Who, i: StartInput & { battle: z.infer<typeof battleInput> }, start: Start, group: (id: string) => Promise<{ id: string; name: string; people: Persona[] }>, misses: (people: Persona[]) => string | null, everyday: string) {
  const mac = who.place === "mac", { battle: b, count = BUYERS.usual } = i, { defaults, use } = start;
  if (!battleReady()) return bad("Competitor battles can’t be started yet.");
  if (start.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
  if (who.chat) return bad(NO_CHAT);
  if (who.signedIn) return bad("Nobody signs in in a battle: buyers would see whose website it is.");
  if (mac && !who.macBattles) return bad(NOT_ON_MAC);
  if (new Set(i.sets).size > 1) return bad(BATTLE_ONE_GROUP);
  if (i.subject || i.other || i.versions?.length || i.panel || i.quick || i.confirm || i.landing || i.condition || i.translated || i.goal || i.mode === "task") return bad(ALONE);
  if (count < BUYERS.least || count > BUYERS.most) return bad(`A battle has ${BUYERS.least} to ${BUYERS.most} buyers.`);
  const sites = battleSites({ url: address(i.url ?? "", mac), name: b.name }, b.others.map((o) => ({ url: address(o.url, mac), name: o.name }))), plain = twice(sites);
  if (plain) return bad(plain);
  const unnamed = namesMissing(sites)[0];
  if (unnamed) return bad(unnamed.why);
  const from = await group(i.set ?? everyday);
  if (from.people.length < BUYERS.least) return bad(`“${from.name}” has fewer than ${BUYERS.least} people. Choose a bigger group.`);
  const people = withFaces(testPeople(from.people, count, false)), missed = mac ? misses(people) : null;
  if (missed) return bad(missed);
  if (!start.models && (i.visitorModel || i.reportModel)) return bad("This team can’t choose the AI model. Leave visitor_model and report_model out.");
  // Last, since it opens the websites: two addresses can lead to one website. One that doesn't answer now is left to the check before the first buyer.
  const signal = AbortSignal.timeout(12_000), found = await Promise.all(sites.map(async (s) => ({ s, at: await siteNamed(s.url, signal) }))), led = new Map(found.flatMap(({ s, at }) => (at.leads ? [[s.id, at.leads] as const] : []))), same = twice(sites, led);
  for (const { s, at } of found) if (at.instead) s.url = at.leads!;
  if (same) return bad(same);
  // Several websites take more than one, so the usual limit makes room for it, as on the form.
  const limit = i.spendLimit ?? Math.max(defaults.spendLimit / DOLLAR, roomFor(siteCost(costsOf(use, mac), people.length, likelyVisit({ battle: { sites } })))), audience = { set: from.id, name: cut(from.name, 80) };
  const setup: Setup = {
    // Nobody is given a reason to come: buyers have their wish.
    url: sites[0]!.url, mode: "blind", task: "", devices: (i.devices ?? "mixed") as Devices, personas: people, signedIn: false, spendLimit: limit,
    visitorModel: i.visitorModel ?? use.visitors, reportModel: i.reportModel ?? use.report, prepareModel: use.prepare, situationModel: use.situations, checkModel: i.reportModel ?? use.check, parallelVisitors: i.parallel ?? defaults.parallel,
    ...(i.ownLanguage ? { ownLanguage: true } : {}), audience, battle: { sites, goal: b.goal, ...(b.budget ? { budget: b.budget } : {}), ...(b.deadline ? { deadline: b.deadline } : {}) },
  };
  return { setup, host: hostOf(setup.url), limit: Math.round(limit * DOLLAR), kind: "full" as const, other: undefined, versions: [], audience, note: undefined, panel: undefined, watch: undefined, again: undefined };
}
