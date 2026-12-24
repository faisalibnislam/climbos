// Starting a whole campaign: an ad, the page it opens and the emails that follow, as three tests of one pair with the same people. All three parts are
// checked first, for free. Only then is the backend asked, the ad's page read and the results page written, and the three are made in one call.
import "server-only";
import { randomUUID } from "node:crypto";
import type { Args, Result } from "@climbos/cloud/client";
import { DOLLAR } from "@climbos/cloud/money";
import { hostOf, newRun, type Setup } from "@climbos/engine";
import { SCENE_URL } from "@climbos/scenes";
import { costsOf } from "@/lib/costs";
import { campaignShares, FEW, LEAST_PEOPLE, limitWhy, SERVERS } from "@/lib/campaign-limits";
import { cloud, CloudError } from "./cloud";
import { address } from "./link";
import { sharedDevices, socialChecked, socialFetched } from "./social-start";
import { AdRun, adStart, OTHER_PAGE, placed, prepare, seriesChecked, seriesPictured, standIn, subjectShape, teamOf, type Noted, type Start, type StartInput, type Who } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
export type CampaignInput = { ad: StartInput; page: { url: string }; emails: StartInput; /** Hundreds of credits for all three together. */ limit: number };
const ONE_GROUP = "A campaign uses one group of people.", ONLY = "A campaign is an ad, the page it opens and an email sequence, and nothing else.";
/** What one test may be asked for and a campaign can't do. */
const EXTRAS = ["versions", "landing", "other", "confirm", "condition", "translated", "watch", "goal", "polite"] as const;

/** What can be said without looking anything up. */
function refused(who: Who, { ad, emails, limit }: CampaignInput, start: Start): void {
  if (who.place === "mac" || who.chat) return bad(SERVERS);
  if (start.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start tests. Ask a member to do it.");
  if (who.signedIn) return bad("A campaign can’t sign in to the website.");
  const parts = [ad, emails], one = (values: unknown[]) => new Set(values.filter((v) => v !== undefined)).size <= 1;
  if (parts.some((p) => p.panel) || !one(parts.flatMap((p) => [p.set, ...(p.sets ?? [])])) || !one(parts.map((p) => p.count))) return bad(ONE_GROUP);
  if (parts.some((p) => p.quick)) return bad("A campaign can’t be a quick check: too few people would reach the emails.");
  const extra = (p: StartInput) => p.mode === "task" || EXTRAS.some((k) => { const v = p[k]; return Array.isArray(v) ? v.length > 0 : Boolean(v); });
  if (!["searchAd", "socialAd"].includes(ad.subject?.type ?? "") || emails.subject?.type !== "sequence" || parts.some(extra)) return bad(ONLY);
  const why = limitWhy(typeof limit === "number" ? limit : NaN);
  if (why) return bad(why);
}

/** Starts the three tests, or says why it can't. With a `key`, a second press or a lost answer finds the same campaign and pays for nothing. */
export async function campaignStart(who: Who & { source: Args<"web", "runs.create">["source"]; key?: string }, input: CampaignInput, start: Start): Promise<Result<"web", "runs.create"> & Noted> {
  refused(who, input, start);
  const set = input.ad.set ?? input.ad.sets?.[0] ?? input.emails.set ?? input.emails.sets?.[0], count = input.ad.count ?? input.emails.count ?? start.defaults.visitorCount;
  if (count < LEAST_PEOPLE) return bad(FEW);
  const run = new AdRun(who, input);
  return await run.whole(async () => {
    const here = { token: who.token, team: await teamOf(who) }, type = input.ad.subject!.type, asked: StartInput = { ...input.ad, sets: undefined, set, count, spendLimit: input.limit };
    // The ad first, then its page, then the emails: whoever fixes one thing at a time goes from the top of the form down.
    const p = await prepare(who, asked, start, standIn(input.ad.subject!)), { subject: stand, ...site } = p.setup;
    if (site.personas.length < LEAST_PEOPLE) return bad(FEW);
    const shape = subjectShape(input.ad.subject)!, social = type === "socialAd" ? await socialChecked(here, asked, shape, { mac: false }) : null;
    const opens = address((social?.fields ?? shape.s.fields).finalUrl!), page = address(input.page.url);
    if (page !== opens) return bad("The page is the one the ad opens. Change the ad’s address to test another page.");
    // They come from the brand in the ad, whatever was typed for the emails.
    const letters = subjectShape(input.emails.subject)!, series = await seriesChecked(here, { ...input.emails, url: input.ad.url }, letters);
    // What these people really cost, also when the team chose other models.
    const use = { ...start.use, visitors: site.visitorModel, report: site.reportModel }, shared = campaignShares({ costs: costsOf(use) }, input.limit, { type, people: site.personas.length, emails: letters.ids.length });

    let ad = social ?? stand!, sequence = series.subject, limits = shared.limits, note: string | undefined;
    // When this start's campaign exists already, `create` answers with it, so nothing is read, written or stored again.
    if (await run.ready({ host: p.host, tests: 3, needs: ["sequence"] })) {
      const read = social ? socialFetched(social, { mac: false }).then((subject) => ({ subject, called: false, unread: false })) : adStart(who, asked, shared.writes ? use.prepare : undefined, run);
      const [got, pictured] = await Promise.all([read, seriesPictured(here, series)]);
      ad = got.subject;
      sequence = pictured;
      // A page that was free leaves the whole limit to the tests.
      if (!got.called) limits = shared.whole;
      if (got.unread) note = OTHER_PAGE;
    }
    const first: Setup = { ...site, spendLimit: limits[0]! };
    placed(first, ad, social ? sharedDevices([social], asked.devices ?? "mixed") : site.devices);
    const later: Setup = { ...site, devices: first.devices };
    const side = (setup: Setup, host: string) => { const uuid = randomUUID(); return { uuid, host, body: JSON.stringify({ ...newRun(uuid, setup), visits: [] }), limit: Math.round(setup.spendLimit * DOLLAR) }; };
    const args: Args<"web", "runs.create"> = {
      token: who.token, team: who.team, ...side(first, p.host), visitors: site.personas.length, date: Date.now(), source: who.source, place: "cloud", key: who.key, kind: "full", audience: p.audience,
      other: { ...side({ ...later, url: page, spendLimit: limits[1]! }, hostOf(page)), relation: "campaign" }, more: [side({ ...later, url: SCENE_URL, subject: sequence, spendLimit: limits[2]! }, p.host)],
    };
    const made = await run.create(() => cloud("runs.create", args));
    return { ...made, ...(note ? { note } : {}) };
  });
}
