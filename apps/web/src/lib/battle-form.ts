// What New test's form for a Competitor battle holds, what is missing in it, and what it sends. The server (server/battle-start.ts) checks the same things in the same words.
import { hostOf, isPrivate, namesMissing, namesOnly, sameTwice, webAddress, type BattleSite, type Setup } from "@climbos/engine";
import type { Draft } from "@/screens/app";

/** The most competitors, and buyers: how many to start with, the fewest and the most. */
export const MOST_OTHERS = 5, BUYERS = { least: 3, usual: 10, most: 25 };
export const MOST_GOAL = 500, MOST_TERMS = 120, MOST_SITE_NAME = 40;
/** A website as it is typed. `read` is the name found on its page and `leads` where its address leads, both for the address in `at`. */
export type SiteDraft = { key: string; address: string; name: string; at?: string; read?: string; leads?: string };
/** The team's own address is the draft's `address`, as for a test of a website. */
export type BattleDraft = { own: Omit<SiteDraft, "address">; others: SiteDraft[]; goal: string; budget: string; deadline: string };

export const EXAMPLES = ["A birthday present for a friend who loves to cook. It should feel personal.", "An accountant for a small shop who answers quickly and explains things."];
export const MANNERS = "Competitors’ sites are visited gently: one buyer at a time, no forms, and only where they allow it.";
export const CANT_TELL = "It shows why people choose, but it can’t tell how many real customers would. Nobody can use a search box.";
/** How long it will take, to ten minutes. One buyer at a time on each website means that others wait, most of all with only two. */
export const battleTime = (sites: number, buyers: number) => `About ${Math.max(1, Math.round((buyers * (sites < 3 ? 3.7 : 3.1)) / 10)) * 10} minutes`;
export const NO_CHAT = "A chat app can’t play a battle. Run it on climbOS servers, or on this Mac with climbOS’s own Claude.";
export const WHAT = "Buyers choose between you and rivals";

let made = 0;
export const newSite = (): SiteDraft => ({ key: `s${++made}`, address: "", name: "" });
export const newBattle = (): BattleDraft => ({ own: { key: "own", name: "" }, others: [newSite()], goal: "", budget: "", deadline: "" });
/** The draft with the battle's form shown. What was typed there before is still there. */
export const asBattle = (d: Draft): Draft => ({ ...d, type: "website", campaign: undefined, again: undefined, signedIn: false, battle: d.battle ?? newBattle(), battling: true });
/** The form after the battle started. */
export const afterBattle = (d: Draft): Draft => ({ ...d, address: "", battle: undefined, battling: undefined, limit: null, place: undefined });

/** An address the way people say it. */
export const said = (url: string) => { const u = webAddress(url); return u ? `${hostOf(u)}${new URL(u).pathname.replace(/\/+$/, "")}` : url.trim(); };
/** A name as it stands on the buyers' list: one line, whatever was pasted. */
export const oneLine = (name: string) => name.replace(/[\s\p{Cc}]+/gu, " ").trim();
/** The websites of a battle, the team's own first. Their ids say nothing about them, since buyers' records carry them. */
export const battleSites = (own: { url: string; name?: string }, others: readonly { url: string; name?: string }[]): BattleSite[] => [own, ...others].map((s, i) => ({ id: i ? `c${i}` : "own", name: oneLine(s.name ?? ""), url: s.url, own: i === 0 }));
/** Which website is given twice, in one sentence, or null. `leads` is where an address really goes, by the website's id. */
export function twice(sites: readonly BattleSite[], leads: ReadonlyMap<string, string> = new Map()): string | null {
  const as = sites.map((s) => ({ ...s, ...(leads.has(s.id) ? { landed: leads.get(s.id)! } : {}) })), hit = sameTwice(as)[0];
  if (!hit) return null;
  const one = sites.find((s) => s.id === hit.site)!, plain = sameTwice(sites).some((x) => x.site === hit.site), rest = as.filter((s) => s.id !== hit.site), twin = rest.find((s) => sameTwice([{ ...s, own: true }, { ...as.find((x) => x.id === hit.site)!, own: false }]).length)!;
  const how = plain ? "" : `${said(one.url)} leads to ${said(leads.get(one.id) ?? leads.get(twin.id) ?? twin.url)}. `;
  return twin.own ? `${how}${plain ? `${said(one.url)} is your own website.` : "That is your own website."} Choose another competitor.` : `${how}${plain ? `${said(twin.url)} and ${said(one.url)} are the same website.` : "They are the same website."} Keep one of them.`;
}

/** What is still missing, in the order of the form, each with the field where it is put right. `mac`: it plays on this Mac, which reaches private addresses too. */
export function battleWhy(d: Draft, mac = false): { text: string; at: string }[] {
  const b = d.battle!, own = webAddress(d.address), typed = b.others.filter((o) => o.address.trim()), all = typed.map((o) => ({ o, url: webAddress(o.address) })), out: { text: string; at: string }[] = [];
  if (!own) out.push({ text: "Type your website’s address.", at: "address" });
  else if (!mac && isPrivate(own)) out.push({ text: "Your address isn’t open to the internet.", at: "address" });
  if (!typed.length) out.push({ text: "Add a competitor.", at: b.others[0]?.key ?? "add" });
  for (const { o, url } of all) if (!url) out.push({ text: `“${o.address.trim().slice(0, 60)}” isn’t a web address.`, at: o.key }); else if (!mac && isPrivate(url)) out.push({ text: `${said(url)} isn’t open to the internet.`, at: o.key });
  if (own && all.every((x) => x.url)) {
    const sites = battleSites({ url: own }, all.map((x) => ({ url: x.url! }))), leads = new Map(sites.flatMap((s, i) => { const from = i ? typed[i - 1]! : { ...b.own, address: d.address }; return from.leads && from.at === s.url ? [[s.id, from.leads] as const] : []; })), same = twice(sites, leads);
    const named = battleSites({ url: own, name: b.own.name }, all.map((x) => ({ url: x.url!, name: x.o.name })));
    // An address that has to change anyway comes first.
    if (!out.length) for (const { site, why } of namesMissing(named)) out.push({ text: why, at: typed[Number(site.slice(1)) - 1]?.key ?? "address" });
    if (same) { const at = sameTwice(sites.map((s) => ({ ...s, ...(leads.has(s.id) ? { landed: leads.get(s.id)! } : {}) })))[0]!.site; out.push({ text: same, at: typed[Number(at.slice(1)) - 1]?.key ?? "address" }); }
  }
  if (!b.goal.trim()) out.push({ text: "Say what the buyer wants.", at: "goal" });
  return out;
}
/** Whether buyers will see names only, as far as the addresses typed so far say. */
export const byName = (d: Draft): boolean => namesOnly(battleSites({ url: webAddress(d.address) ?? "" }, d.battle!.others.map((o) => ({ url: webAddress(o.address) ?? "" }))));
/** What a start sends of the form. */
export function battleSent(d: Draft): { name?: string; others: { url: string; name?: string }[]; goal: string; budget?: string; deadline?: string } {
  const b = d.battle!, named = (n: string) => (n.trim() ? { name: n.trim() } : {});
  return { ...named(b.own.name), others: b.others.filter((o) => o.address.trim()).map((o) => ({ url: o.address.trim(), ...named(o.name) })), goal: b.goal.trim(), ...(b.budget.trim() ? { budget: b.budget.trim() } : {}), ...(b.deadline.trim() ? { deadline: b.deadline.trim() } : {}) };
}
/** "Test again": the same websites and the same wish. */
export function battleAgain({ battle }: Pick<Setup, "battle">): Pick<Draft, "address" | "battle" | "battling"> {
  const own = battle!.sites.find((s) => s.own)!;
  return { address: own.url, battling: true, battle: { own: { key: "own", name: own.name }, others: battle!.sites.filter((s) => !s.own).map((s) => ({ ...newSite(), address: s.url, name: s.name })), goal: battle!.goal, budget: battle!.budget ?? "", deadline: battle!.deadline ?? "" } };
}
/** A field after its page was read: the name goes in where nobody typed one, and takes the place of one that was read before. An answer for an address that was changed meanwhile is dropped. */
export function withName<T extends Omit<SiteDraft, "address">>(s: T, address: string, got: { url: string; name: string; leads: string | null }): T {
  if (webAddress(address) !== got.url) return s;
  return { ...s, at: got.url, read: got.name, leads: got.leads ?? undefined, ...(!s.name.trim() || s.name === s.read ? { name: got.name } : {}) };
}
