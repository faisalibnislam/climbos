// Recipes for the leads playbooks: build-nearby-business-list,
// import-existing-contacts, clear-stalled-deals, check-in-before-renewal and
// personal-outreach-to-best-fit.

import { priorityScore } from "@climbos/leads/intent";
import { z } from "zod";
import { RELATIONSHIP_LISTS } from "../actions/leads";
import { LIMITS, clamp } from "../limits";
import { cleanText, count, day, decisions, flag, isUuid, line, oneOf, phrases, prose } from "../schemas";
import type { DealSummary, FileInputValue, InputSpec, ProspectSummary } from "../types";
import { MAILBOX_INPUT, aiPhrases, aiText, applyStrings, defineRecipe, kindsFrom, optionsOf, placesFrom } from "./define";

// ---------------------------------------------------------------------------
// build-nearby-business-list
// ---------------------------------------------------------------------------

const nearbyParams = z
  .object({
    kinds: phrases(LIMITS.kinds),
    places: phrases(LIMITS.places, 120),
    total: count(10, LIMITS.found, 150),
    keep: count(1, LIMITS.keep, 50),
    enrich: count(0, LIMITS.enrich, 50),
    pipeline: count(0, LIMITS.pipeline, 20),
    listName: line(LIMITS.name, "Prospects"),
    onlyNew: flag(false),
  })
  .transform((p) => {
    const keep = Math.min(p.keep, p.total);
    return { ...p, keep, enrich: Math.min(p.enrich, keep), pipeline: Math.min(p.pipeline, keep) };
  });
export type NearbyParams = z.output<typeof nearbyParams>;

/** Results to ask of each search so all of them together find about `total`. */
export const perSearch = (total: number, searches: number) => clamp(Math.ceil(total / Math.max(1, searches)), 5, LIMITS.perSearch);

export const buildNearbyBusinessList = defineRecipe<NearbyParams>({
  key: "build-nearby-business-list",
  title: "Build a list of nearby businesses that need you",
  params: nearbyParams,
  async defaults({ facts }) {
    const kinds = kindsFrom(facts);
    return nearbyParams.parse({ kinds, places: placesFrom(facts), listName: kinds.length ? `${titleCase(kinds[0]!)} prospects` : "Prospects" });
  },
  planner: {
    schema: z.object({
      kinds: aiPhrases(LIMITS.kinds, "Two to four kinds of local business this company sells to, as a person would type them into a map search (e.g. 'dental clinic', 'law firm'). Plural or singular, no adjectives."),
      places: aiPhrases(LIMITS.places, "One to three towns or cities to search, from where the business works (e.g. 'Austin, TX')."),
      listName: aiText("A short name for the list, under 40 characters, e.g. 'Agency prospects'."),
    }),
    instructions: "Fill the search for a prospect list: the kinds of business this company serves, the places it works in and a name for the list.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["kinds", "places", "listName"]),
  },
  inputs(p, facts, guessed) {
    return [
      { key: "kinds", kind: "multi", label: "Kinds of business you serve", help: "Find searches maps and the web for each one.", options: optionsOf(p.kinds, facts.leadTargets.categories), allowAdd: true, max: LIMITS.kinds, required: true, guessed: guessed.includes("kinds") },
      { key: "places", kind: "multi", label: "Where to look", options: optionsOf(p.places, [...facts.leadTargets.locations, ...facts.profile.locations]), allowAdd: true, max: LIMITS.places, required: true, guessed: guessed.includes("places") },
      { key: "total", kind: "number", label: "Businesses to find", min: 10, max: LIMITS.found },
      { key: "keep", kind: "number", label: "Best fits to keep", min: 1, max: LIMITS.keep },
      { key: "enrich", kind: "number", label: "Of those, enrich", min: 0, max: LIMITS.enrich },
      { key: "pipeline", kind: "number", label: "Add to the pipeline", min: 0, max: LIMITS.pipeline },
      { key: "listName", kind: "text", label: "List name", required: true, guessed: guessed.includes("listName") },
    ];
  },
  steps: (p) => [
    { id: "find", action: "leads.find", params: { kinds: p.kinds, places: p.places, perSearch: perSearch(p.total, p.kinds.length * p.places.length), max: p.total, onlyNew: p.onlyNew } },
    { id: "save", action: "leads.save", params: { from: "find", keep: p.keep, listName: p.listName } },
    { id: "enrich", action: "leads.enrich", params: { from: "save", top: p.enrich } },
    { id: "pipeline", action: "leads.pipeline", params: { from: "enrich", top: p.pipeline } },
  ],
  repeatable: true,
  weekly: (p) => ({ ...p, onlyNew: true }),
  weeklyNote: "Same plan every week, only businesses not already in your leads.",
});

// ---------------------------------------------------------------------------
// import-existing-contacts
// ---------------------------------------------------------------------------

const fileParam = z.unknown().optional().transform((v): FileInputValue | null => {
  const f = (v ?? {}) as Partial<FileInputValue>;
  if (!isUuid(f.batchId)) return null;
  return { batchId: f.batchId.toLowerCase(), filename: cleanText(f.filename, 200) || "contacts.csv", rows: Math.max(0, Math.floor(Number(f.rows) || 0)), columns: (Array.isArray(f.columns) ? f.columns : []).map((c) => cleanText(c, 80)).slice(0, 60) };
});
const tagsParam = z.unknown().optional().transform((v) => {
  const out: Record<string, "p" | "w" | "c"> = {};
  if (v && typeof v === "object") for (const [k, t] of Object.entries(v as Record<string, unknown>).slice(0, 5000)) if (k.includes("@") && (t === "p" || t === "w" || t === "c")) out[k.toLowerCase()] = t;
  return out;
});

const importParams = z.object({
  file: fileParam,
  /** The file's column that says who's a past customer, warm or cold (picked when uploading). */
  column: line(80, ""),
  tags: tagsParam,
  mode: oneOf(["column", "past_customer", "warm", "cold"] as const, "warm"),
  enrichMissing: count(0, LIMITS.enrich, 25),
  pipelineWarm: count(0, LIMITS.pipeline, 25),
});
export type ImportParams = z.output<typeof importParams>;

export const importExistingContacts = defineRecipe<ImportParams>({
  key: "import-existing-contacts",
  title: "Bring your existing contacts into one place",
  params: importParams,
  defaults: async () => importParams.parse({}),
  inputs(p) {
    const modes = [
      ...(p.column ? [{ value: "column", label: `Use the “${p.column}” column`, detail: "Customer or client means past customer; lead, prospect or met means warm; anything else cold." }] : []),
      { value: "past_customer", label: `They're all ${RELATIONSHIP_LISTS.past_customer.toLowerCase()}` },
      { value: "warm", label: "They're all warm contacts" },
      { value: "cold", label: "They're all cold prospects" },
    ];
    return [
      { key: "file", kind: "file", label: "Your contacts (CSV)", help: "Export them from your spreadsheet or old CRM. One person per row, with an email column.", accept: "csv", required: true },
      { key: "mode", kind: "choice", label: "Who are they?", options: modes, required: true },
      { key: "enrichMissing", kind: "number", label: "Fill in missing company details for up to", min: 0, max: LIMITS.enrich, unit: "companies" },
      { key: "pipelineWarm", kind: "number", label: "Add warm contacts to the pipeline, up to", min: 0, max: LIMITS.pipeline },
    ];
  },
  steps: (p) => [
    { id: "import", action: "leads.import", params: { file: p.file } },
    { id: "merge", action: "leads.merge", params: { from: "import" } },
    { id: "enrich", action: "leads.enrich", params: { from: "merge", top: p.enrichMissing, onlyMissing: true } },
    { id: "tag", action: "leads.tag", params: { from: "merge", mode: p.mode === "column" && !p.column ? "warm" : p.mode, tags: p.tags } },
    { id: "pipeline", action: "leads.pipeline", params: { from: "tag", top: p.pipelineWarm } },
  ],
});

// ---------------------------------------------------------------------------
// Shared: deal rows read while planning
// ---------------------------------------------------------------------------

const STAGES = ["lead", "qualified", "booked", "won", "lost"] as const;
const dealRows = (max: number) =>
  z.unknown().optional().transform((v): DealSummary[] =>
    (Array.isArray(v) ? v : [])
      .map((d) => (d ?? {}) as Record<string, unknown>)
      .filter((d) => isUuid(d.id))
      .slice(0, max)
      .map((d) => ({
        id: String(d.id).toLowerCase(),
        title: cleanText(d.title, 200) || "Deal",
        stage: (STAGES as readonly string[]).includes(String(d.stage)) ? (d.stage as DealSummary["stage"]) : "lead",
        companyId: isUuid(d.companyId) ? String(d.companyId).toLowerCase() : null,
        companyName: cleanText(d.companyName, 200) || null,
        contactId: isUuid(d.contactId) ? String(d.contactId).toLowerCase() : null,
        contactName: cleanText(d.contactName, 200) || null,
        email: typeof d.email === "string" && d.email.includes("@") ? d.email.slice(0, 254) : null,
        idleDays: clamp(Number(d.idleDays) || 0, 0, 10000),
        closeOn: typeof d.closeOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.closeOn) ? d.closeOn : null,
      })),
  );

const dealLabel = (d: DealSummary) => (d.companyName && d.companyName !== d.title ? `${d.title} · ${d.companyName}` : d.title);

// ---------------------------------------------------------------------------
// clear-stalled-deals
// ---------------------------------------------------------------------------

const DEAL_ACTIONS = ["follow_up", "lost", "keep"] as const;
type DealAction = (typeof DEAL_ACTIONS)[number];

const stalledParams = z.object({
  idleDays: count(7, 180, 30),
  deals: dealRows(LIMITS.deals),
  decisions: decisions(DEAL_ACTIONS, LIMITS.deals),
  angle: prose(LIMITS.angle),
});
export type StalledParams = z.output<typeof stalledParams>;

/** climbOS's suggestion for a stalled deal: follow up when someone can be emailed, close the very old ones. */
export function suggestDeal(d: DealSummary): DealAction {
  if (d.email && d.companyId && d.idleDays < 120) return "follow_up";
  return d.idleDays >= 90 ? "lost" : "keep";
}

const followUps = (p: StalledParams) => p.deals.filter((d) => p.decisions[d.id] === "follow_up" && d.companyId);

export const clearStalledDeals = defineRecipe<StalledParams>({
  key: "clear-stalled-deals",
  title: "Clear out stalled deals on your pipeline board",
  params: stalledParams,
  async defaults({ data }) {
    const deals = await data.stalledDeals(30, LIMITS.deals);
    return stalledParams.parse({ idleDays: 30, deals, decisions: Object.fromEntries(deals.map((d) => [d.id, suggestDeal(d)])) });
  },
  async refresh(p, { data }) {
    const deals = await data.stalledDeals(p.idleDays, LIMITS.deals);
    return stalledParams.parse({ ...p, deals, decisions: Object.fromEntries(deals.map((d) => [d.id, p.decisions[d.id] ?? suggestDeal(d)])) });
  },
  planner: {
    schema: z.object({ angle: aiText("One sentence the follow-up emails can build on: a useful reason to pick the conversation up again, in the business's own terms. No numbers, prices or promises.") }),
    instructions: "Suggest the angle for short follow-up emails to prospects who went quiet.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["angle"]),
  },
  inputs(p, _facts, guessed) {
    const specs: InputSpec[] = [
      { key: "idleDays", kind: "number", label: "Stalled means no change for", min: 7, max: 180, unit: "days" },
      {
        key: "decisions",
        kind: "rows",
        label: p.deals.length ? `What to do with each stalled deal (${p.deals.length})` : "No deals have stalled that long",
        rows: p.deals.map((d) => ({ id: d.id, label: dealLabel(d), detail: `${d.idleDays} days in ${d.stage}${d.email ? ` · ${d.contactName ?? d.email}` : " · no email on file"}` })),
        rowOptions: [
          { value: "follow_up", label: "Follow up" },
          { value: "lost", label: "Mark lost" },
          { value: "keep", label: "Leave" },
        ],
        rowKind: "choice",
        required: true,
      },
      { key: "angle", kind: "longtext", label: "What the follow-ups should say", help: "climbOS writes each email around this, mentioning the deal.", guessed: guessed.includes("angle") },
    ];
    if (followUps(p).length) specs.push(MAILBOX_INPUT);
    return specs;
  },
  steps: (p) => [
    {
      id: "follow_up",
      action: "outreach.draft",
      params: {
        kind: "follow_up",
        targets: followUps(p).slice(0, LIMITS.emails).map((d) => ({ companyId: d.companyId, contactId: d.contactId, extra: { deal: d.title } })),
        max: Math.max(1, Math.min(LIMITS.emails, followUps(p).length)),
        angle: p.angle,
        batchName: "Follow-ups on stalled deals",
      },
    },
    { id: "lost", action: "pipeline.lost", params: { dealIds: p.deals.filter((d) => p.decisions[d.id] === "lost").map((d) => d.id) } },
  ],
});

// ---------------------------------------------------------------------------
// check-in-before-renewal
// ---------------------------------------------------------------------------

const renewalParams = z.object({
  clients: dealRows(LIMITS.clients),
  /** Deal id -> renewal date (YYYY-MM-DD). Clients without a date are skipped. */
  dates: z.unknown().optional().transform((v) => {
    const out: Record<string, string> = {};
    if (v && typeof v === "object")
      for (const [k, d] of Object.entries(v as Record<string, unknown>).slice(0, LIMITS.clients)) {
        const ok = day().parse(d);
        if (isUuid(k) && ok) out[k.toLowerCase()] = ok;
      }
    return out;
  }),
  daysBefore: count(7, 90, 30),
  angle: prose(LIMITS.angle),
});
export type RenewalParams = z.output<typeof renewalParams>;

const dated = (p: RenewalParams) => p.clients.filter((c) => p.dates[c.id] && c.companyId);

export const checkInBeforeRenewal = defineRecipe<RenewalParams>({
  key: "check-in-before-renewal",
  title: "Check in with clients before their contract ends",
  params: renewalParams,
  async defaults({ data, now }) {
    const clients = await data.clients(LIMITS.clients);
    const today = now.toISOString().slice(0, 10);
    // A close date still ahead is most likely the renewal; otherwise the owner fills it in.
    return renewalParams.parse({ clients, dates: Object.fromEntries(clients.filter((c) => c.closeOn && c.closeOn > today).map((c) => [c.id, c.closeOn])) });
  },
  planner: {
    schema: z.object({ angle: aiText("One sentence the check-in emails build on: what the business can offer a current client before renewal (a review of results, ideas for next period). No numbers, prices or promises.") }),
    instructions: "Suggest the angle for check-in emails to current clients before their contracts renew.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["angle"]),
  },
  inputs(p, _facts, guessed) {
    return [
      {
        key: "dates",
        kind: "rows",
        rowKind: "date",
        label: p.clients.length ? "When does each client renew?" : "No won deals on your pipeline yet",
        help: "Leave a date empty to skip that client. Clients come from the deals you won on your pipeline board.",
        rows: p.clients.map((c) => ({ id: c.id, label: dealLabel(c), detail: c.email ? (c.contactName ?? c.email) : "no email on file" })),
        required: true,
      },
      { key: "daysBefore", kind: "number", label: "Send the check-in this long before", min: 7, max: 90, unit: "days" },
      { key: "angle", kind: "longtext", label: "What the check-ins should offer", guessed: guessed.includes("angle") },
      MAILBOX_INPUT,
    ];
  },
  steps: (p) => [
    {
      id: "check_in",
      action: "outreach.draft",
      params: {
        kind: "check_in",
        targets: dated(p).map((c) => ({ companyId: c.companyId, contactId: c.contactId, extra: { renewal_on: p.dates[c.id]!, deal: c.title } })),
        max: Math.max(1, Math.min(LIMITS.emails, dated(p).length)),
        daysBefore: p.daysBefore,
        angle: p.angle,
        batchName: "Renewal check-ins",
      },
    },
  ],
});

// ---------------------------------------------------------------------------
// personal-outreach-to-best-fit
// ---------------------------------------------------------------------------

const prospectRows = z.unknown().optional().transform((v): ProspectSummary[] =>
  (Array.isArray(v) ? v : [])
    .map((x) => (x ?? {}) as Record<string, unknown>)
    .filter((x) => isUuid(x.companyId))
    .slice(0, LIMITS.emails)
    .map((x) => ({
      companyId: String(x.companyId).toLowerCase(),
      name: cleanText(x.name, 200) || "Company",
      website: typeof x.website === "string" ? x.website.slice(0, 300) : null,
      fitScore: Number.isFinite(Number(x.fitScore)) && x.fitScore !== null ? clamp(Number(x.fitScore), 0, 100) : null,
      stage: (STAGES as readonly string[]).includes(String(x.stage)) ? (x.stage as ProspectSummary["stage"]) : null,
      enriched: x.enriched === true,
      contactsWithEmail: clamp(Number(x.contactsWithEmail) || 0, 0, 10000),
      intentScore: Number.isFinite(Number(x.intentScore)) && x.intentScore !== null && x.intentScore !== undefined ? clamp(Number(x.intentScore), 0, 100) : null,
      intentReasons: cleanText(x.intentReasons, 300) || null,
    })),
);

const outreachParams = z
  .object({
    count: count(1, LIMITS.emails, 10),
    prospects: prospectRows,
    include: decisions(["yes", "no"] as const, LIMITS.emails),
    angle: prose(LIMITS.angle),
  })
  .transform((p) => p);
export type OutreachParams = z.output<typeof outreachParams>;

const STAGE_WEIGHT: Record<string, number> = { qualified: 30, booked: 20, lead: 10 };
/**
 * Best first: fit x intent (100 x (0.55 intent + 0.45 fit), a missing fit
 * counting as neutral; see @climbos/leads/intent), plus a little for being
 * further along the pipeline and for having an email.
 */
export const prospectRank = (x: ProspectSummary) => fitIntentRank(x.fitScore, x.intentScore ?? null) + (x.stage ? (STAGE_WEIGHT[x.stage] ?? 0) : 0) + (x.contactsWithEmail ? 5 : 0);

const chosen = (p: OutreachParams) => p.prospects.filter((x) => p.include[x.companyId] === "yes").slice(0, p.count);

export const personalOutreachToBestFit = defineRecipe<OutreachParams>({
  key: "personal-outreach-to-best-fit",
  title: "Reach out personally to your best-fit prospects",
  params: outreachParams,
  async defaults({ data }) {
    const all = (await data.prospects(LIMITS.emails * 2)).filter((x) => x.stage !== "won" && x.stage !== "lost");
    const prospects = all.sort((a, b) => prospectRank(b) - prospectRank(a)).slice(0, LIMITS.emails);
    return outreachParams.parse({ count: 10, prospects, include: Object.fromEntries(prospects.map((x, i) => [x.companyId, i < 10 ? "yes" : "no"])) });
  },
  planner: {
    schema: z.object({ angle: aiText("One sentence the emails build on: the specific problem this business solves for companies like these, in plain words. No numbers, prices or promises.") }),
    instructions: "Suggest the angle for short, personal first emails to best-fit prospects.",
    apply: (answer, defaults) => applyStrings(answer, defaults, ["angle"]),
  },
  inputs(p, _facts, guessed) {
    return [
      { key: "count", kind: "number", label: "Prospects to write to", min: 1, max: LIMITS.emails },
      {
        key: "include",
        kind: "rows",
        rowKind: "choice",
        label: p.prospects.length ? "Your best-fit prospects" : "No prospects in your leads yet",
        help: "Ranked by fit, buying signals and pipeline stage. climbOS finds the right person and their email first when it can.",
        rows: p.prospects.map((x) => ({
          id: x.companyId,
          label: x.name,
          detail: [x.fitScore !== null ? `fit ${x.fitScore}` : null, x.intentScore ? `intent ${x.intentScore}` : null, x.stage ? `in ${x.stage}` : null, x.contactsWithEmail ? null : "no email yet", x.intentReasons || null].filter(Boolean).join(" · "),
        })),
        rowOptions: [
          { value: "yes", label: "Write" },
          { value: "no", label: "Skip" },
        ],
        required: true,
      },
      { key: "angle", kind: "longtext", label: "What every email should get across", help: "Each email also mentions something specific about the company.", guessed: guessed.includes("angle") },
      MAILBOX_INPUT,
    ];
  },
  steps: (p) => [
    { id: "pick", action: "leads.pick", params: { companyIds: chosen(p).map((x) => x.companyId), label: `Pick your ${chosen(p).length} best-fit prospects` } },
    { id: "enrich", action: "leads.enrich", params: { from: "pick", top: chosen(p).filter((x) => !x.enriched || !x.contactsWithEmail).length, onlyMissing: true } },
    { id: "draft", action: "outreach.draft", params: { kind: "prospect", from: "pick", max: Math.max(1, chosen(p).length), angle: p.angle, batchName: "Personal outreach" } },
  ],
});

/** Fit x intent on 0..100 (intent null: no signals yet). */
export const fitIntentRank = (fit: number | null, intent: number | null) => priorityScore(intent === null ? null : intent / 100, fit);

const titleCase = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

export const leadsRecipes = [buildNearbyBusinessList, importExistingContacts, clearStalledDeals, checkInBeforeRenewal, personalOutreachToBestFit];
