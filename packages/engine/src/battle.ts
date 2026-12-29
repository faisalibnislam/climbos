// A battle: buyers with one goal, a budget and a deadline see a neutral list of the team's own website and its competitors, open the ones they care to,
// and choose one or none. It is one website test with one visit for each buyer. Nobody may be steered: buyers never learn which website is the team's,
// each one has the list in an order of their own, and choosing nothing counts as much as any choice.
import { fnv1a } from "./hash.ts";
import { completed, isPrivate, text, webAddress, type Act, type Battle, type BattleSite, type Interview, type NotVisited, type Reason, type Run, type Setup, type Site, type Step, type Visit } from "./types.ts";
import type { Kind } from "./kinds/index.ts";

/** Where the list is served: the scenes' private host, which is on no network. The same address as SCENE_URL in @climbos/scenes. */
export const CHOICES = "https://scene.climbos.invalid/";
/** Where a name on the list leads, followed by its place on this buyer's list. The host opens the website there, so no address says which one it is. */
export const CHOICE_PATH = "/go/";
/** The most actions one buyer takes in all, over every website and the list. */
export const BATTLE_STEPS = 60;
/** The title of the page a buyer meets where a website keeps one closed to automated visits. */
export const CLOSED_TITLE = "Not opened by the study";
/** Stands for choosing nothing in `results`. */
export const NOTHING = "";
/** A website of a battle as it can be visited. `landed` is where its address really leads, such as a country's own page. */
export type OpenSite = BattleSite & { landed?: string };

/**
 * The patience someone brings to each new website, as a share of a whole one, by how many they have seen before it. The rules on each are the usual ones, but comparing
 * is tiring. Someone of middling patience takes about 14 steps on one website, so on these they take 14, 12, 10, 8, 7 and 6: 57 of the 60 for all six, and nobody is cut off for being thorough.
 */
export const FRESH = [100, 85, 70, 60, 50, 45] as const;
/** What someone has at least when they come back to a website they had enough of: two or three looks, to check a price again. */
export const SECOND_LOOK = 20;

// Whose page it is

const hostAt = (u: URL) => u.host.toLowerCase().replace(/^www\./, "");
const pathAt = (u: URL) => u.pathname.replace(/(?<!\/)\/+$/, "");
const onList = (url: string) => url.startsWith(CHOICES);
/** The addresses a website goes by. */
const homes = (s: OpenSite): URL[] => [s.url, s.landed].flatMap((u) => (u && URL.canParse(u) ? [new URL(u)] : []));
/**
 * The website an address belongs to, or null on the list and for an address of nobody's. `from` is the website someone was on: a page outside all of them, such as a checkout on
 * another domain, stays with the one that opened it. Two that share a domain are told apart by their part of it, and a page of neither is taken for a competitor's, whose rules are the careful ones.
 */
export function siteAt(url: string, sites: readonly OpenSite[], from: string | null = null): string | null {
  if (onList(url)) return null;
  if (!URL.canParse(url)) return from;
  const at = new URL(url), here = sites.flatMap((s) => homes(s).filter((h) => hostAt(h) === hostAt(at)).map((h) => ({ s, path: pathAt(h) })));
  const inside = here.filter((x) => `${at.pathname}/`.startsWith(`${x.path}/`)).sort((a, b) => b.path.length - a.path.length);
  if (new Set(here.map((x) => x.s.id)).size < 2) return here[0]?.s.id ?? from;
  if (inside.length) return (inside.find((x) => x.s.id === from && x.path === inside[0]!.path) ?? inside[0]!).s.id;
  return (here.find((x) => x.s.id === from) ?? here.find((x) => !x.s.own) ?? here[0]!).s.id;
}
/** The website a step was on, or null on the list. The visit writes it down, since a checkout on another domain can't be told from its address. */
export const siteOf = (step: Pick<Step, "url" | "site">, setup: Pick<Setup, "battle">): string | null => step.site ?? (setup.battle ? siteAt(step.url, setup.battle.sites) : null);
/** What a step's page is called where addresses alone would confuse: the website and its page, or the list. */
export const battlePage = (setup: Pick<Setup, "battle">) => (s: Step): string | null => {
  const id = siteOf(s, setup), name = setup.battle && id ? namesOf(setup.battle.sites).get(id) : undefined;
  if (!name) return onList(s.url) ? "the list" : null;
  let path = s.url;
  try { const u = new URL(s.url), own = setup.battle!.sites.find((x) => x.id === id)!; path = `${siteAt(s.url, [own]) ? "" : u.host}${decodeURI(u.pathname).replace(/(.)\/$/, "$1") || "/"}`; } catch { /* keep the address */ }
  return `“${name}” ${path}`;
};

// The list

/** An address as people see it, for a list that has no other way to tell two names apart. */
const bare = (url: string) => (URL.canParse(url) ? `${hostAt(new URL(url))}${pathAt(new URL(url))}` : url);
/** An address nobody else has, or a bare number. Beside a rival's own domain it says whose website that is. */
const givesAway = (url: string) => URL.canParse(url) && (isPrivate(url) || /^(?:[\d.]+|\[.*)$/.test(new URL(url).hostname));
/** Whether buyers see names and no address at all, because one of them would give its website away. */
export const namesOnly = (sites: readonly BattleSite[]) => sites.some((s) => givesAway(s.url));
export const NAME_IT = "Give every website a name. Buyers see no addresses in this battle, because one of them would show whose website it is.";
/** What still keeps a battle from having a list of names only, each with the website where it is put right. Nothing where addresses may be shown. */
export function namesMissing(sites: readonly BattleSite[]): { site: string; why: string }[] {
  if (!namesOnly(sites)) return [];
  const seen = new Set<string>();
  return sites.flatMap((s) => {
    const name = s.name.replace(/\s+/g, " ").trim(), key = name.toLowerCase(), as = webAddress(name);
    if (!name || (as && givesAway(as))) return [{ site: s.id, why: NAME_IT }];
    if (seen.has(key)) return [{ site: s.id, why: `Two websites are called “${name}”. Give each a name of its own.` }];
    seen.add(key);
    return [];
  });
}
/** The longest name on the list, in characters. */
const MOST_NAME = 80;
/** What each website is called on the list: its name, or its address when it has none. Two of the same name have their address behind it. */
export function namesOf(sites: readonly BattleSite[]): Map<string, string> {
  const plain = (s: BattleSite) => [...(s.name.replace(/\s+/g, " ").trim() || bare(s.url))].slice(0, MOST_NAME).join(""), many = Map.groupBy(sites, (s) => plain(s).toLowerCase());
  return new Map(sites.map((s) => [s.id, many.get(plain(s).toLowerCase())!.length > 1 ? `${plain(s)} (${bare(s.url)})` : plain(s)]));
}
/**
 * The list as one buyer gets it; `visitor` counts from 0. Every website stands in each place equally often, give or take one, and as far as that goes nobody always comes behind the same one.
 * Where the turns start comes from the addresses alone. So the team's own, which is typed first, is no better off when the turns don't come out even.
 * The turns shift with every round, because groups often take turns themselves: every second person a phone, or a woman.
 */
export function placed<T extends BattleSite>(sites: readonly T[], visitor: number): T[] {
  const n = sites.length, all = sites.map((s) => s.url).sort().join(" "), dealt = [...sites].sort((a, b) => fnv1a(`${a.url} ${all}`) - fnv1a(`${b.url} ${all}`) || (a.url < b.url ? -1 : 1));
  const round = Math.floor(visitor / n), shift = (visitor + round) % n;
  // 0, last, 1, last but one…: moved on by one each time, neighbours change too.
  const turns = Array.from({ length: n }, (_, i) => (i % 2 ? n - (i + 1) / 2 : i / 2));
  // An odd number needs the same rows backwards as well for that.
  if (n % 2 && round % 2) turns.reverse();
  return turns.map((t) => dealt[(t + shift) % n]!);
}
/**
 * How many buyers go at once, when `asked` could. Every website takes one buyer at a time, the team's own too, or people would drift to it whenever a competitor is taken. One buyer
 * fewer than there are websites means that one is always free, and the waits stay short. With two websites that is one buyer after another.
 */
export const buyersAtOnce = (sites: number, asked: number) => Math.max(1, Math.min(asked, sites - 1));
/** Which buyer a visit is, counted from 0, from its id such as V03. */
export const buyerNo = (visit: Pick<Visit, "id">) => Math.max(0, Number(/\d+$/.exec(visit.id)?.[0] ?? 1) - 1);

// Who can take part

/** The part of an address that says which website it is: the same one in another language isn't a second one. */
const pathOf = (u: URL) => pathAt(u).replace(/^\/[a-z]{2}(?:[-_][a-z]{2})?(?=\/|$)/i, "");
/** Websites that are given twice, by address or by where they lead, also when one is a part of another or the same one in another language. The first one stays, and the team's own before any. */
export function sameTwice(sites: readonly OpenSite[]): NotVisited[] {
  const kept: OpenSite[] = [], out: NotVisited[] = [];
  for (const s of [...sites].sort((a, b) => Number(b.own) - Number(a.own))) {
    const twin = kept.find((k) => homes(k).some((x) => homes(s).some((y) => hostAt(x) === hostAt(y) && (`${pathOf(y)}/`.startsWith(`${pathOf(x)}/`) || `${pathOf(x)}/`.startsWith(`${pathOf(y)}/`)))));
    if (twin) out.push({ site: s.id, why: `It is the same website as ${namesOf(sites).get(twin.id)}.` }); else kept.push(s);
  }
  return out;
}
/** Why there is no battle: the team's own website is gone, or fewer than two are left. Null when it can go on. */
export function tooFew({ sites }: Pick<Battle, "sites">, out: readonly NotVisited[]): string | null {
  const names = namesOf(sites), gone = new Map(out.map((x) => [x.site, x.why])), left = sites.filter((s) => !gone.has(s.id)), own = sites.find((s) => s.own);
  if (!own) return "This battle has no website of your own, so there was nothing to compare the others with.";
  if (gone.has(own.id)) return `Your website ${names.get(own.id)} couldn’t be visited, so there was nothing to compare the others with. ${gone.get(own.id)}`;
  return left.length > 1 ? null : `Only ${names.get(own.id)} could be visited, so buyers had nothing to choose between.${out.map((x) => ` ${names.get(x.site)}: ${x.why}`).join("")}`;
}
/** The websites buyers get, with where each one leads. Whoever couldn't be visited isn't among them. */
export function openSites(run: Pick<Run, "setup" | "audit">): OpenSite[] {
  const out = new Set(run.audit?.notVisited?.map((x) => x.site)), led = new Map(run.audit?.pages.map((p) => [p.site, p.url]));
  return (run.setup.battle?.sites ?? []).filter((s) => !out.has(s.id)).map((s) => { const landed = led.get(s.id); return landed ? { ...s, landed } : s; });
}
/** The websites at least one buyer could choose: those that are open, and those that closed after somebody had chosen or been there. Their choices count, or the numbers wouldn't add up. */
export function metSites(run: Run): OpenSite[] {
  const all = choicesIn(run), shut = new Map(run.audit?.notVisited?.map((x) => [x.site, x]));
  return openSites({ setup: run.setup, audit: run.audit && { ...run.audit, notVisited: [] } }).filter((s) => !shut.has(s.id) || shut.get(s.id)!.after || all.some((x) => x.chose.site === s.id || x.saw.has(s.id)));
}
/** Who couldn't be visited by anybody. */
export const neverMet = (run: Run): NotVisited[] => { const met = new Set(metSites(run).map((s) => s.id)); return (run.audit?.notVisited ?? []).filter((x) => !met.has(x.site)); };
/** What the test is about, in the place of an answer key. Nobody describes the team's own website for it: that would be one side's words, and buyers' understanding isn't graded here. */
export const battleSite = ({ sites, goal }: Battle): Site => ({ name: namesOf(sites).get(sites.find((s) => s.own)?.id ?? "") ?? "", purpose: goal, audience: "", features: [] });

// What buyers are told

/** The act tool with the way back to the list, which is then the only thing called a list. It works on the tool of someone who hears the page too. */
export const listed = (act: typeof text.act): typeof text.act => {
  const p = act.input_schema.properties, words = text.battle.act;
  return { ...act, description: words.description, input_schema: { ...act.input_schema, properties: { ...p,
    action: { ...p.action, description: p.action.description.replace("from the list at", "from the menu at").replace(/ leave: [^.]*/, () => ` ${words.action}`), enum: [...p.action.enum, "list"] },
    leave_reason: { ...p.leave_reason, description: words.leave_reason },
  } } };
};
const ended = (t: string) => (/[.!?…]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
export const onYourList = "This is your list of businesses.";
export const hadEnough = (wornOut: boolean) => `You've ${wornOut ? "had" : "seen"} enough of that website and went back to your list.`;
export const nothingRead = "The screen reader found nothing to read on that website, so you went back to your list.";
export const busyNow = "That website is busy for a moment. That says nothing about it. Open another one, or try it again later.";
/** What ends the search, when they didn't. */
export const searchOver = "Your time for looking is over.";
export const chooseNow = "The search is over. Now use the choose tool once and say, as the same person, which one they go with. Go by what they actually saw. One of them or none: both are normal answers.";
/** `bare` is for a list without addresses. */
export const neverOpened = (name: string, bare = false) => `You never opened “${name}”, so all this person knows of it is its name${bare ? "" : " and address"}. Use the choose tool again and say which one they go with. It can be the same one, another one or none.`;
export const notListed = (name: string) => `“${name}” isn't on the list. Use the choose tool again, with a name exactly as on the list, or none.`;
export const decided = "They have decided.";

/** What `choose` is answered with. */
export type Choice = { site: string; why: string; almost: string; better: { site: string; what: string }[] };
/** The website a buyer means: null for none, undefined when it isn't on the list. */
export function meant(sites: readonly BattleSite[], said: string): string | null | undefined {
  const names = namesOf(sites), plain = (t: string) => t.toLowerCase().replace(/^[\s“"'‘]+|[\s”"'’.]+$/g, "").replace(/\s+/g, " "), t = plain(said);
  const hit = sites.find((s) => plain(names.get(s.id)!) === t) ?? sites.find((s) => plain(s.name) === t) ?? sites.find((s) => t !== "" && plain(bare(s.url)) === plain(bare(/^https?:/.test(t) ? t : `https://${t}`)));
  return hit ? hit.id : t === "" || t === "none" || t === "nothing" || t === "none of them" ? null : undefined;
}
/** The choice as it is kept. What they say of a website they never opened is left out, and so is the one they chose among what was better elsewhere. */
export function choiceOf(sites: readonly BattleSite[], opened: ReadonlySet<string>, said: Choice): NonNullable<Visit["chose"]> {
  const site = meant(sites, said.site) ?? null, almost = meant(sites, said.almost), better = said.better.flatMap((b) => { const id = meant(sites, b.site); return id && id !== site && opened.has(id) && b.what.trim() ? [{ site: id, what: b.what.trim() }] : []; });
  return { site, why: said.why.trim(), ...(almost && almost !== site ? { almost } : {}), ...(better.length ? { better } : {}), ...(site && !opened.has(site) ? { unseen: true as const } : {}) };
}

/** A website test's words for a battle. Its kind stays a website, so everything that is told of websites holds. It takes nothing from the other kinds, which load this file. */
export const battleKind: Kind = {
  type: "website", noun: "website", plural: "websites", reader: "buyer", readers: "buyers",
  study: text.battle.study, studyName: "study of how people choose", act: listed(text.act), choose: text.battle.choose, interview: text.battle.interview as typeof text.interview, wants: [], steps: BATTLE_STEPS,
  opening: ({ battle }) => `${[["You want this", battle?.goal], ["Your budget", battle?.budget], ["You need it by", battle?.deadline]].flatMap(([what, said]) => (said?.trim() ? [`${what}: ${ended(said)}`] : [])).join("\n")}\n\nThese are the businesses you could go with. Open the ones you'd care to look at, the way you normally would, and leave when you've made up your mind or had enough.`,
  describe: "You describe websites for a study of how people choose.",
  checks: () => [],
  shows: () => false,
};

// What came of it

/** A row of the result. `site` is NOTHING for choosing none of them. `reasons` say why people chose it, and `better` what it did better, by people who went with another one or with none. */
export type Row = { site: string; chosen: number; /** Opened it. In the row for nothing, everyone who chose. */ visited: number; reasons: string[]; better: string[]; /** Tried to open it, never did, and was told that it was busy. That is the study's doing. */ busy?: number; /** It could be visited only until so many had chosen. */ closed?: { after: number; why: string } };
const once = (all: string[]) => [...new Set(all.map((t) => t.trim()).filter(Boolean))];
/** Who chose, and the websites each of them opened. */
export const choicesIn = (run: Run) => completed(run).flatMap((v) => (v.chose ? [{ v, chose: v.chose, saw: openedBy(run.setup, v) }] : []));
/** The websites someone really opened. */
export const openedBy = (setup: Pick<Setup, "battle">, v: Pick<Visit, "steps">): Set<string> => new Set(v.steps.flatMap((s) => siteOf(s, setup) ?? []));
/** The writer's groups for one website, the largest first. */
const grouped = (all: readonly Reason[] | undefined, site: string | null) => (all ?? []).filter((r) => r.site === site).sort((a, b) => b.visitors.length - a.visitors.length).map((r) => r.text);
/** Who was chosen, how often and why: one row for each website that somebody could choose, the most chosen first, and one for nothing. The numbers are counted here from the visits. Only the words of the reasons are the writer's, once there is a report. */
export function results(run: Run): Row[] {
  if (!run.setup.battle) return [];
  const all = choicesIn(run), told = run.analysis?.battle, reasons = (id: string | null) => { const g = grouped(told?.reasons, id); return g.length ? g : once(all.filter((x) => x.chose.site === id).map((x) => x.chose.why)); };
  const rows = metSites(run).map((s): Row => {
    const shut = run.audit?.notVisited?.find((x) => x.site === s.id), g = grouped(told?.better, s.id), busy = all.filter((x) => !x.saw.has(s.id) && x.v.steps.some((y) => y.busy === s.id)).length;
    return { site: s.id, chosen: all.filter((x) => x.chose.site === s.id).length, visited: all.filter((x) => x.saw.has(s.id)).length, reasons: reasons(s.id), better: g.length ? g : once(all.flatMap((x) => (x.chose.better ?? []).filter((b) => b.site === s.id).map((b) => b.what))), ...(busy ? { busy } : {}), ...(shut?.after ? { closed: { after: shut.after, why: shut.why } } : {}) };
  });
  return [...rows.sort((a, b) => b.chosen - a.chosen), { site: NOTHING, chosen: all.filter((x) => x.chose.site === null).length, visited: all.length, reasons: reasons(null), better: [] }];
}

/** The groups the writer made, kept only for buyers whose record bears them out: a reason for a website comes from who chose it, and what it did better from who opened it and went elsewhere. Each buyer has one reason for their choice. */
export function reasonsOf(run: Run, said: { reasons: { site: string; reason: string; buyers: string[] }[]; better: { site: string; what: string; buyers: string[] }[] }): { reasons: Reason[]; better: Reason[] } {
  const { sites } = run.setup.battle!, all = new Map(choicesIn(run).map((x) => [x.v.id, x])), counted = new Set<string>();
  const keep = (site: string, words: string, buyers: string[], fits: (id: string, site: string | null) => boolean): Reason[] => {
    const id = meant(sites, site), who = id === undefined ? [] : [...new Set(buyers)].filter((b) => all.has(b) && fits(b, id)).sort();
    return who.length && words.trim() ? [{ site: id!, text: words.trim(), visitors: who }] : [];
  };
  return {
    reasons: said.reasons.flatMap((r) => keep(r.site, r.reason, r.buyers, (b, id) => all.get(b)!.chose.site === id && !counted.has(b) && !!counted.add(b))),
    better: said.better.flatMap((r) => keep(r.site, r.what, r.buyers, (b, id) => id !== null && all.get(b)!.saw.has(id) && all.get(b)!.chose.site !== id)),
  };
}
/** A buyer's choice in one line, for whoever writes the report. */
export function choiceLine(setup: Pick<Setup, "battle">, v: Visit): string | undefined {
  if (!setup.battle || !v.chose) return undefined;
  const names = namesOf(setup.battle.sites), call = (id: string | null | undefined) => (id ? `“${names.get(id) ?? id}”` : "none"), { site, why, almost, better, unseen } = v.chose;
  return `  chose: ${call(site)}${unseen ? ", which they never opened" : ""}. Why: “${why}”${almost ? ` Came close: ${call(almost)}.` : ""}${better?.length ? ` Better elsewhere: ${better.map((b) => `${call(b.site)}: “${b.what}”`).join("; ")}.` : ""}`;
}
