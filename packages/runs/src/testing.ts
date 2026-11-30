// An in-memory workspace implementing RunServices, PlanData and RunStore, for
// tests of actions and recipes (here and in the worker). Not for production.

import type { Company } from "@climbos/leads";
import { eligibility } from "@climbos/messaging";
import type { RunState } from "./state";
import type { AudienceCount, AudienceSpec, BatchItem, CompanySummary, DealSummary, DraftInput, JourneyDraftInput, JourneyKind, JourneyStepDraft, NewItem, PlanData, PlanFacts, RunInfo, RunServices } from "./types";
import type { RunStore } from "./engine";
import { fakePages } from "./testing-pages";
import { fakeSiteServices, fakeSiteWorld, type FakeSiteWorld } from "./testing-site";
import type { AdAccountSummary, ContentDraft, CopyInput, FeedbackItem, FeedbackQuery, LandingPageDoc, NewExperiment, SocialNetwork } from "./content-types";

let counter = 0;
export const fakeId = () => `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, "0")}`;

export type FakeContact = {
  id: string;
  email: string | null;
  firstName: string | null;
  role: string | null;
  companyId: string | null;
  /** Journeys: consent (default "none"), kind (default "business"), unsubscribed, where they came from and how long ago they were added. */
  consent?: "opted_in" | "customer" | "legitimate_interest" | "none";
  kind?: "business" | "consumer";
  unsubscribed?: boolean;
  marketingChannels?: ("email" | "sms" | "whatsapp")[] | null;
  source?: string;
  addedDaysAgo?: number;
};

export type FakeJourney = {
  name: string;
  kind: JourneyKind;
  linkUrl: string | null;
  postalAddress: string | null;
  stopWhenBooked: boolean;
  steps: JourneyStepDraft[];
  status: "draft" | "active" | "paused";
  approvalId: string | null;
  /** contact id -> the day they're held until (null: now), and the run that added them. */
  people: Map<string, { startsOn: string | null; runId: string }>;
};
export type FakeCompany = { id: string; name: string; domain: string | null; website: string | null; category: string | null; city: string | null; fitScore: number | null; intentScore?: number | null; intentReasons?: string | null; enriched: boolean; createdByRun?: boolean };

export type FakeWorld = {
  companies: Map<string, FakeCompany>;
  contacts: Map<string, FakeContact>;
  lists: Map<string, { name: string; members: Set<string> }>;
  deals: Map<string, DealSummary>;
  batches: Map<string, { name: string; items: BatchItem[]; steps: { subject: string; body: string }[]; messages: Map<string, { subject: string; body: string; sendAfter: string | null }>; approvalId: string | null }>;
  partners: Map<string, { name: string }>;
  links: Map<string, { partnerId: string; code: string; url: string }>;
  imports: Map<string, { companies: { name: string; domain: string | null }[]; contacts: { email: string; company: string | null; consent?: FakeContact["consent"]; kind?: FakeContact["kind"] }[] }>;
  journeys: Map<string, FakeJourney>;
  /** Do-not-contact addresses. */
  suppressions: Set<string>;
  /** Contact ids with a complaint or low rating. */
  complaints: Set<string>;
  /** Emails the store segments list as lapsed. */
  lapsed: Set<string>;
  /** The store segments' date, when there are any. */
  storeAt: string | null;
  /** The business profile's postal address. */
  postalAddress: string | null;
  journeyDrafts: JourneyDraftInput[];
  mailbox: { provider: "gmail" | "outlook"; status: string; address: string | null } | null;
  /** What each search returns. */
  search: (category: string, place: string) => Company[];
  /** ok: AI drafts; fail: AI drafts fail the checks; credits: the reservation ran out. */
  drafting: "ok" | "fail" | "credits";
  drafts: DraftInput[];
  enriched: string[];
  log: string[];
  /** The website, landing pages and Search Console (./testing-site.ts). */
  site: FakeSiteWorld;
  // Content, ads, experiments and insights playbooks.
  feedback: Map<string, FeedbackItem>;
  posts: Map<string, ContentDraft & { status: "draft" | "pending"; approvalId: string | null }>;
  social: SocialNetwork[];
  timeZone: string | null;
  adAccounts: AdAccountSummary[];
  adCap: { minor: number; currency: string } | null;
  /** The person running is the workspace owner (only owners set or raise the cap). */
  isOwner: boolean;
  adAlerts: { email: boolean; push: boolean };
  pages: Map<string, LandingPageDoc & { approvalId: string | null }>;
  experiments: Map<string, NewExperiment & { approvalId: string | null }>;
  /** ok: AI copy; fail: it fails the checks; credits: the reservation ran out. */
  copying: "ok" | "fail" | "credits";
  copies: CopyInput[];
};

export function company(name: string, over: Partial<Company> = {}): Company {
  const domain = over.domain ?? `${name.toLowerCase().replace(/[^a-z0-9]+/g, "")}.example`;
  return {
    name,
    website: `https://${domain}`,
    domain,
    phone: "+1 512 555 0100",
    email: `info@${domain}`,
    address: null,
    city: "Austin",
    postcode: null,
    country: "US",
    lat: null,
    lon: null,
    category: "dentist",
    source: { kind: "openstreetmap", id: name, url: "https://www.openstreetmap.org/" },
    ...over,
  };
}

export function fakeWorld(seed: Partial<FakeWorld> = {}) {
  const w: FakeWorld = {
    companies: new Map(),
    contacts: new Map(),
    lists: new Map(),
    deals: new Map(),
    batches: new Map(),
    partners: new Map(),
    links: new Map(),
    imports: new Map(),
    journeys: new Map(),
    suppressions: new Set(),
    complaints: new Set(),
    lapsed: new Set(),
    storeAt: null,
    postalAddress: "1 Congress Ave, Austin TX",
    journeyDrafts: [],
    mailbox: { provider: "gmail", status: "connected", address: "owner@clinic.example" },
    search: (category, place) => [1, 2, 3].map((i) => company(`${category} ${place} ${i}`, { category, city: place })),
    drafting: "ok",
    drafts: [],
    enriched: [],
    log: [],
    site: fakeSiteWorld(),
    feedback: new Map(),
    posts: new Map(),
    social: ["linkedin", "facebook"],
    timeZone: "America/Chicago",
    adAccounts: [],
    adCap: null,
    isOwner: true,
    adAlerts: { email: false, push: true },
    pages: new Map(),
    experiments: new Map(),
    copying: "ok",
    copies: [],
    ...seed,
  };

  const positive = (f: FeedbackItem) => (f.rating !== null ? f.rating >= 4 : (f.sentiment ?? 0) >= 0.05);
  const negative = (f: FeedbackItem) => (f.rating !== null ? f.rating <= 2 : (f.sentiment ?? 0) <= -0.05);
  const feedbackOf = (q: FeedbackQuery) =>
    [...w.feedback.values()]
      .filter((f) => !q.ids || q.ids.includes(f.id))
      .filter((f) => !q.days || Date.parse(f.createdAt) >= Date.parse("2026-11-30T12:00:00Z") - q.days * 86_400_000)
      .filter((f) => (q.kind === "positive" ? positive(f) : q.kind === "negative" ? negative(f) : q.kind === "reviews" ? f.source === "review" : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, q.limit);
  const adsOverview = async () => ({ accounts: w.adAccounts, cap: w.adCap, live: { count: 0, dailyMinor: {} }, spendUnknown: null });

  const summary = (c: FakeCompany): CompanySummary => ({
    id: c.id,
    name: c.name,
    website: c.website,
    domain: c.domain,
    category: c.category,
    city: c.city,
    fitScore: c.fitScore,
    intentScore: c.intentScore ?? null,
    enriched: c.enriched,
    hasDetails: !!c.website,
    contactsWithEmail: [...w.contacts.values()].filter((p) => p.companyId === c.id && p.email).length,
  });
  const findCompany = (domain: string | null, name: string) =>
    [...w.companies.values()].find((c) => (domain && c.domain === domain) || c.name.toLowerCase() === name.toLowerCase());

  // Landing pages, website, feedback and store (pages and money recipes).
  const pm = fakePages();
  /** The fake of journey_audience_rows(): who an audience matches and why each can't get emails. */
  const audienceRows = (spec: AudienceSpec & { emails?: string[] }) => {
    const deals = [...w.deals.values()];
    const within = (days: number | undefined) => spec.withinDays == null || (days ?? 0) <= spec.withinDays;
    const emails = new Set((spec.emails ?? []).map((e) => e.toLowerCase()));
    return [...w.contacts.values()]
      .filter((c) => {
        const e = c.email?.toLowerCase() ?? "";
        if (e && emails.has(e)) return true;
        const s = spec.sources;
        if (s.includes("all") && within(c.addedDaysAgo)) return true;
        if (s.includes("customers") && ((c.consent === "customer" && within(c.addedDaysAgo)) || deals.some((d) => d.contactId === c.id && d.stage === "won"))) return true;
        if (s.includes("enquiries") && (((c.source === "livoform" || c.source === "landing_page") && within(c.addedDaysAgo)) || deals.some((d) => d.contactId === c.id && (d.stage === "lead" || d.stage === "qualified")))) return true;
        return s.includes("lapsed") && !!e && w.lapsed.has(e);
      })
      .map((c) => {
        const r = eligibility(
          { id: c.id, email: c.email, phone: null, firstName: c.firstName, consent: c.consent ?? "none", kind: c.kind ?? "business", country: null, unsubscribed: !!c.unsubscribed, marketingChannels: c.marketingChannels ?? null },
          "email",
          { suppressed: !!c.email && w.suppressions.has(c.email.toLowerCase()) },
        );
        const excluded = spec.excludeComplaints && w.complaints.has(c.id) ? "complaint" : spec.excludeBooked && deals.some((d) => d.contactId === c.id && d.stage === "booked") ? "booked" : null;
        return { contact: c, blocked: r.ok ? null : r.reason, excluded };
      });
  };
  const countAudience = (spec: AudienceSpec, journeyId?: string | null): AudienceCount => {
    const rows = audienceRows(spec);
    const inJourney = journeyId ? w.journeys.get(journeyId)?.people : undefined;
    const fresh = rows.filter((r) => !inJourney?.has(r.contact.id));
    const blocked = new Map<string, number>();
    for (const r of fresh) if (!r.excluded && r.blocked) blocked.set(r.blocked, (blocked.get(r.blocked) ?? 0) + 1);
    return {
      matched: rows.length,
      eligible: fresh.filter((r) => !r.excluded && !r.blocked).length,
      already: rows.length - fresh.length,
      complaints: fresh.filter((r) => r.excluded === "complaint").length,
      booked: fresh.filter((r) => r.excluded === "booked").length,
      blocked: [...blocked.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      store: w.storeAt ? { at: w.storeAt, lapsed: w.lapsed.size } : null,
    };
  };
  let runOf = RUN_ID;

  const services: RunServices = {
    leads: {
      scoreProfile: async () => ({ categories: [], locations: [], tech: [] }),
      search: async (q) => {
        w.log.push(`search:${q.category}@${q.place}`);
        return { companies: w.search(q.category, q.place).slice(0, q.limit) };
      },
      existing: async (cands) => cands.map((c) => !!findCompany(c.domain, c.name)),
      addCompanies: async (rows) =>
        rows.map((r) => {
          const found = findCompany(r.domain, r.name);
          if (found) return { id: found.id, created: false };
          const id = fakeId();
          w.companies.set(id, { id, name: r.name, domain: r.domain, website: r.website, category: r.category, city: r.city, fitScore: null, enriched: false, createdByRun: true });
          return { id, created: true };
        }),
      list: async (name) => {
        const found = [...w.lists.entries()].find(([, l]) => l.name === name);
        if (found) return { id: found[0], created: false };
        const id = fakeId();
        w.lists.set(id, { name, members: new Set() });
        return { id, created: true };
      },
      addToList: async (listId, ids) => {
        const l = w.lists.get(listId)!;
        const added = ids.filter((id) => !l.members.has(id));
        added.forEach((id) => l.members.add(id));
        return added;
      },
      enrich: async (ids, onProgress) => {
        ids.forEach((id, i) => {
          const c = w.companies.get(id);
          if (c) {
            c.enriched = true;
            if (![...w.contacts.values()].some((p) => p.companyId === id)) {
              const pid = fakeId();
              w.contacts.set(pid, { id: pid, email: `ann@${c.domain ?? "example.com"}`, firstName: "Ann", role: "Owner", companyId: id });
            }
          }
          w.enriched.push(id);
          onProgress?.(i + 1, ids.length);
        });
        return { done: ids.length, failed: 0, skipped: 0 };
      },
      rescore: async (ids) => {
        for (const id of ids) {
          const c = w.companies.get(id);
          if (c) c.fitScore = 50 + (c.name.length % 40);
        }
      },
      companies: async (ids) => ids.map((id) => w.companies.get(id)).filter((c): c is FakeCompany => !!c).map(summary),
      importBatch: async (batchId) => {
        const b = w.imports.get(batchId);
        if (!b) throw new Error("This import has already run or was removed.");
        w.imports.delete(batchId);
        const companyIds: string[] = [];
        const byName = new Map<string, string>();
        for (const c of b.companies) {
          const id = fakeId();
          w.companies.set(id, { id, name: c.name, domain: c.domain, website: c.domain ? `https://${c.domain}` : null, category: null, city: null, fitScore: null, enriched: false });
          companyIds.push(id);
          byName.set(c.name, id);
        }
        const contacts = b.contacts.map((p) => {
          const id = fakeId();
          const companyId = p.company ? (byName.get(p.company) ?? null) : null;
          w.contacts.set(id, { id, email: p.email, firstName: p.email.split("@")[0]!, role: null, companyId, ...(p.consent ? { consent: p.consent } : {}), ...(p.kind ? { kind: p.kind } : {}), source: "csv" });
          return { id, email: p.email, companyId };
        });
        return { importId: fakeId(), added: contacts.length, skipped: 0, companyIds, contacts };
      },
      mergeDuplicates: async ({ companyIds }) => {
        const out: { keep: string; merged: string[]; kind: "company" | "contact"; label: string }[] = [];
        for (const id of companyIds) {
          const c = w.companies.get(id);
          if (!c?.domain) continue;
          const older = [...w.companies.values()].find((o) => o.id !== id && o.domain === c.domain && !companyIds.includes(o.id));
          if (!older) continue;
          for (const p of w.contacts.values()) if (p.companyId === id) p.companyId = older.id;
          w.companies.delete(id);
          out.push({ keep: older.id, merged: [id], kind: "company", label: `Merged ${c.name} into ${older.name}` });
        }
        return out;
      },
    },
    pipeline: {
      openDeals: async (ids) => new Set([...w.deals.values()].filter((d) => d.companyId && ids.includes(d.companyId) && d.stage !== "won" && d.stage !== "lost").map((d) => d.companyId!)),
      createDeals: async (rows) =>
        rows.map((r) => {
          const id = fakeId();
          w.deals.set(id, { id, title: r.title, stage: "lead", companyId: r.companyId, companyName: r.title, contactId: r.contactId ?? null, contactName: null, email: null, idleDays: 0, closeOn: null });
          return { id, companyId: r.companyId, title: r.title };
        }),
      deals: async (ids) => ids.map((id) => w.deals.get(id)).filter((d): d is DealSummary => !!d),
      setStage: async (id, stage) => {
        const d = w.deals.get(id);
        if (!d) return null;
        const previous = d.stage;
        d.stage = stage;
        return { previous };
      },
    },
    outreach: {
      sendingProblem: async () => (w.mailbox?.status === "connected" ? null : "Connect your Gmail or Outlook first, then try again."),
      createBatch: async ({ name, companies }) => {
        const items: BatchItem[] = [];
        for (const t of companies) {
          const p = t.contactId ? w.contacts.get(t.contactId) : [...w.contacts.values()].find((c) => c.companyId === t.companyId && c.email);
          if (!p?.email) continue;
          items.push({ itemId: fakeId(), contactId: p.id, companyId: t.companyId, email: p.email, name: p.firstName, firstName: p.firstName, role: p.role });
        }
        if (!items.length) return null;
        const batchId = fakeId();
        const listId = fakeId();
        w.lists.set(listId, { name: `People for ${name}`, members: new Set(companies.map((c) => c.companyId)) });
        w.batches.set(batchId, { name, items, steps: [], messages: new Map(), approvalId: null });
        return { batchId, listId, items };
      },
      setSteps: async (batchId, steps) => {
        w.batches.get(batchId)!.steps = steps;
      },
      setMessage: async (itemId, m, sendAfter) => {
        for (const b of w.batches.values()) if (b.items.some((i) => i.itemId === itemId)) b.messages.set(itemId, { ...m, sendAfter: sendAfter ?? null });
      },
      requestApproval: async (batchId) => {
        const approvalId = fakeId();
        w.batches.get(batchId)!.approvalId = approvalId;
        return { approvalId };
      },
      companyFacts: async (ids) =>
        ids.map((id) => {
          const c = w.companies.get(id)!;
          return { companyId: id, name: c.name, website: c.website, category: c.category, city: c.city, facts: [`${c.name} offers emergency appointments`] };
        }),
    },
    partners: {
      createPartner: async (input) => {
        const id = fakeId();
        w.partners.set(id, { name: input.name });
        return { id };
      },
      createReferralLink: async ({ partnerId, prefix }) => {
        const id = fakeId();
        const code = `${prefix}-${id.slice(-4)}`;
        const url = `https://climbos.app/l/${code}`;
        w.links.set(id, { partnerId, code, url });
        return { id, code, url };
      },
    },
    journeys: {
      sender: async () => ({ business: "Bright Smile Agency", postalAddress: w.postalAddress, timezone: "America/Chicago" }),
      create: async (input) => {
        const id = fakeId();
        w.journeys.set(id, { name: input.name, kind: input.kind, linkUrl: input.linkUrl, postalAddress: input.postalAddress, stopWhenBooked: input.stopWhenBooked, steps: input.steps, status: "draft", approvalId: null, people: new Map() });
        return { id };
      },
      madeBefore: async (key) => {
        // The fake keeps no run history: the newest journey with the playbook's own default name.
        const names: Record<string, string> = { "welcome-new-customers": "Welcome new customers", "ask-for-reviews-after-visit": "Ask for a review", "follow-up-unbooked-enquiries": "Follow up enquiries" };
        const found = [...w.journeys.entries()].reverse().find(([, j]) => j.name === names[key]);
        return found ? { id: found[0], name: found[1].name, status: found[1].status, waiting: !!found[1].approvalId && found[1].status === "draft" } : null;
      },
      audience: async (spec, journeyId) => countAudience(spec, journeyId),
      enroll: async (journeyId, spec, starts) => {
        const j = w.journeys.get(journeyId);
        if (!j) throw new Error("Journey not found.");
        const rows = audienceRows(spec);
        let added = 0;
        let already = 0;
        let excluded = 0;
        const reasons = new Map<string, number>();
        for (const r of rows) {
          if (j.people.has(r.contact.id)) already++;
          else if (r.excluded) excluded++;
          else if (r.blocked) reasons.set(r.blocked, (reasons.get(r.blocked) ?? 0) + 1);
          else {
            j.people.set(r.contact.id, { startsOn: (r.contact.email && starts?.[r.contact.email.toLowerCase()]) || null, runId: runOf });
            added++;
          }
        }
        const list = [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
        return { matched: rows.length, added, already, excluded, blocked: list.reduce((n, b) => n + b.count, 0), reasons: list };
      },
      requestActivation: async (journeyId) => {
        const j = w.journeys.get(journeyId);
        if (!j) throw new Error("Journey not found.");
        if (!j.postalAddress) throw new Error("Add your postal address: every marketing email has to show it.");
        j.approvalId = fakeId();
        return { approvalId: j.approvalId };
      },
      fileEmails: async (batchId) => (w.imports.get(batchId)?.contacts ?? []).map((c) => c.email.toLowerCase()),
    },
    drafts: {
      journeyEmail: async (input) => {
        w.journeyDrafts.push(input);
        if (w.drafting === "credits") return { ok: false, reason: "Not enough credits reserved.", credits: true };
        if (w.drafting === "fail") return { ok: false, reason: "writes a link" };
        return { ok: true, draft: { subject: `${input.template.subject}`.slice(0, 90), body: input.template.body.replace("Hi {{firstName}},", "Hi {{firstName}},\n\nA note from all of us."), ai: true } };
      },
      draft: async (input) => {
        w.drafts.push(input);
        if (w.drafting === "credits") return { ok: false, reason: "Not enough credits reserved.", credits: true };
        if (w.drafting === "fail") return { ok: false, reason: "nothing specific" };
        return { ok: true, draft: { subject: `About ${input.recipient.company.name}`, body: `Hi ${input.recipient.firstName ?? "there"}, I saw ${input.recipient.company.facts[0]}.`, ai: true } };
      },
    },
    pages: pm.pages,
    commerce: pm.commerce,
    content: {
      channels: async () => w.social.map((network) => ({ network, status: "connected" as const })),
      timeZone: async () => w.timeZone,
      taken: async (from, to) => [...w.posts.values()].map((x) => x.scheduledAt).filter((t): t is string => !!t && t >= from && t < to),
      create: async (post) => {
        const id = fakeId();
        w.posts.set(id, { ...post, status: "draft", approvalId: null });
        return { id };
      },
      requestPublish: async (id) => {
        const post = w.posts.get(id);
        if (!post) throw new Error("Post not found.");
        if (!post.channels.length) throw new Error("Pick at least one channel first.");
        const approvalId = fakeId();
        post.status = "pending";
        post.approvalId = approvalId;
        return { approvalId };
      },
    },
    insights: {
      stats: async () => {
        const all = [...w.feedback.values()];
        return { total: all.length, reviews: all.filter((f) => f.source === "review").length, positive: all.filter(positive).length, negative: all.filter(negative).length, latest: all.map((f) => f.createdAt).sort().pop() ?? null };
      },
      feedback: async (q) => feedbackOf(q),
      // Themes: words of five or more letters that two or more complaints share.
      analyse: async (days) => {
        const all = feedbackOf({ kind: "all", limit: 5000 });
        const recent = feedbackOf({ kind: "all", limit: 5000, days });
        const words = new Map<string, FeedbackItem[]>();
        for (const f of recent) for (const word of new Set(f.text.toLowerCase().match(/[a-z]{5,}/g) ?? [])) words.set(word, [...(words.get(word) ?? []), f]);
        const themes = [...words.entries()]
          .filter(([, fs]) => fs.filter(negative).length >= 2)
          .map(([key, fs]) => ({ key, label: key, count: fs.length, negative: fs.filter(negative).length, share: fs.length / Math.max(1, recent.length), sentiment: -0.5, quotes: fs.filter(negative).map((f) => ({ id: f.id, text: f.text.slice(0, 120) })) }))
          .sort((a, b) => b.negative - a.negative || a.key.localeCompare(b.key));
        return { analysed: all.length, negative: recent.filter(negative).length, themes, questions: [] };
      },
    },
    ads: {
      overview: adsOverview,
      setCap: async (minor, currency) => {
        const previous = w.adCap;
        if (!w.isOwner && (!previous || currency !== previous.currency || minor > previous.minor)) throw new Error("Only the workspace owner can set or raise the monthly ad cap.");
        w.adCap = { minor, currency };
        return { previous };
      },
      alerts: async () => ({ ...w.adAlerts }),
      setAlerts: async (on) => {
        w.adAlerts = { ...on };
      },
    },
    experiments: {
      pages: async () => [...w.pages.values()].map(({ id, slug, title, status, views, responses, offer }) => ({ id, slug, title, status, views, responses, offer })),
      page: async (id) => w.pages.get(id) ?? null,
      pagePrefix: async () => "/p/clinic",
      createPage: async (input) => {
        let slug = input.slug;
        for (let n = 2; [...w.pages.values()].some((x) => x.slug === slug); n++) slug = `${input.slug}-${n}`;
        const id = fakeId();
        w.pages.set(id, { id, slug, title: input.title, status: "draft", views: 0, responses: 0, offer: null, data: input.data, seoTitle: input.seoTitle, seoDescription: input.seoDescription, themeColor: input.themeColor, approvalId: null });
        return { id, slug };
      },
      requestPagePublish: async (id) => {
        const approvalId = fakeId();
        w.pages.get(id)!.approvalId = approvalId;
        return { approvalId };
      },
      createExperiment: async (input) => {
        const id = fakeId();
        w.experiments.set(id, { ...input, approvalId: null });
        return { id };
      },
      requestStart: async (id) => {
        const approvalId = fakeId();
        w.experiments.get(id)!.approvalId = approvalId;
        return { approvalId };
      },
    },
    copy: {
      write: async (input) => {
        w.copies.push(input);
        if (w.copying === "credits") return { ok: false, reason: "Not enough credits reserved.", credits: true };
        if (w.copying === "fail") return { ok: false, reason: "invented 50%" };
        const body =
          input.kind === "story"
            ? "One of our customers told us what it was like to work with us."
            : input.kind === "review_reply"
              ? `Thank you for your review. We read every word about ${input.topic.toLowerCase()}.`
              : `Here is a plain answer about ${input.topic.replace(/\?$/, "")}, from the team at ${input.sender.business}.`;
        return { ok: true, copy: { title: input.kind === "offer_headline" ? `Now: ${input.topic}` : `About ${input.topic}`.slice(0, 80), body, ai: true } };
      },
    },
    sender: async () => ({ business: "Bright Smile Agency", offerings: "patient booking websites", customers: "dental clinics", website: "https://brightsmile.example" }),
    ...fakeSiteServices(w.site),
  };

  const items: NewItem[] = [];
  const states: RunState[] = [];
  const store: RunStore & { items: NewItem[]; states: RunState[] } = {
    items,
    states,
    save: async (s) => {
      states.push(structuredClone(s));
    },
    record: async (i) => {
      items.push(i);
    },
  };

  const data: PlanData = {
    stalledDeals: async (idle, limit) => [...w.deals.values()].filter((d) => d.stage !== "won" && d.stage !== "lost" && d.idleDays >= idle).sort((a, b) => b.idleDays - a.idleDays).slice(0, limit),
    prospects: async (limit) =>
      [...w.companies.values()].slice(0, limit).map((c) => ({
        companyId: c.id,
        name: c.name,
        website: c.website,
        fitScore: c.fitScore,
        intentScore: c.intentScore ?? null,
        intentReasons: c.intentReasons ?? null,
        stage: [...w.deals.values()].find((d) => d.companyId === c.id)?.stage ?? null,
        enriched: c.enriched,
        contactsWithEmail: [...w.contacts.values()].filter((p) => p.companyId === c.id && p.email).length,
      })),
    clients: async (limit) => [...w.deals.values()].filter((d) => d.stage === "won").slice(0, limit),
    journeyAudience: async (spec) => countAudience(spec),
    pages: pm.planPages,
    money: pm.planMoney,
    insights: { stats: () => services.insights.stats(), feedback: (q) => services.insights.feedback(q) },
    ads: { overview: adsOverview },
    experiments: { pages: () => services.experiments.pages() },
  };

  /** Which run the journey fakes say added people (undo tests). */
  const asRun = (id: string) => {
    runOf = id;
  };

  return { world: w, services, store, data, asRun, pm: pm.world, undoDraft: pm.undoDraft };
}

const RUN_ID = "00000000-0000-4000-8000-00000000ffff";

export const RUN: RunInfo = { id: "00000000-0000-4000-8000-00000000ffff", workspaceId: "00000000-0000-4000-8000-00000000fffe", slug: "clinic", startedBy: "00000000-0000-4000-8000-00000000fffd", recommendationId: null, scheduled: false };

export function planFacts(over: Partial<PlanFacts> = {}): PlanFacts {
  return {
    workspace: { id: RUN.workspaceId, name: "Bright Smile Agency", slug: "clinic" },
    profile: { website: "https://brightsmile.example", businessModel: "agency", offerings: "patient booking websites", customers: "dental clinics, law firms", locations: ["Austin, TX"], goal: "more clients" },
    leadTargets: { categories: [], locations: [] },
    connections: { gmail: "connected" },
    ownAiKey: false,
    recommendation: null,
    auditItems: [],
    counts: { companies: 0, contactsWithEmail: 0, openDeals: 0 },
    ...over,
  };
}
