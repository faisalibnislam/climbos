// Journeys actions: an email series drafted in the business's voice, the
// people it's for added in the database, and one approval before anything
// sends.
//
// Journeys send from climbOS's sending domain (or the business's own verified
// one) only to people who agreed to hear from the business: customers and
// people who opted in to email. enroll_journey_audience() applies the same
// rules as the Journeys page, and the send runner checks again before each
// email. A journey stays a draft until an owner or editor approves its exact
// content (request_journey_activation); changing it afterwards expires the
// approval.

import { z } from "zod";
import { render } from "@climbos/messaging";
import { DRAFT_CREDITS, SECONDS } from "../limits";
import { cleanText, count, flag, isUuid, line, oneOf, url } from "../schemas";
import type { AudienceCount, AudienceSpec, Draft, FileInputValue, JourneyDraftInput, JourneyKind, JourneyStepDraft } from "../types";
import { defineAction, outputOf, plural } from "./define";

export const JOURNEY_KINDS: readonly JourneyKind[] = ["welcome", "abandoned_cart", "replenishment", "win_back", "review_request", "custom"];
const SOURCES = ["customers", "enquiries", "lapsed", "all"] as const;

/** Emails in a journey, at most. */
export const MAX_JOURNEY_STEPS = 5;
/** Rows read from an uploaded file (lead_import_batches holds at most 5,000). */
export const MAX_FILE_ROWS = 5000;

// ---------------------------------------------------------------------------
// Param pieces (they clamp instead of failing)
// ---------------------------------------------------------------------------

/** Email text that keeps line breaks and {{placeholders}}, without control characters or markup. */
export function emailText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v
    .replace(/\r\n/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
    .replace(/[<>\\]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max)
    .trim();
}

export const audienceParam = z.unknown().optional().transform((v): AudienceSpec => {
  const a = (v ?? {}) as Record<string, unknown>;
  const sources = [...new Set((Array.isArray(a.sources) ? a.sources : []).filter((s): s is AudienceSpec["sources"][number] => (SOURCES as readonly unknown[]).includes(s)))];
  const days = typeof a.withinDays === "number" && Number.isFinite(a.withinDays) ? Math.max(1, Math.min(3650, Math.round(a.withinDays))) : null;
  return { sources, withinDays: days, excludeComplaints: a.excludeComplaints === true, excludeBooked: a.excludeBooked === true };
});

const CONDITIONS = ["always", "not_opened"] as const;

export const stepsParam = z.unknown().optional().transform((v): (JourneyStepDraft & { aim: string })[] =>
  (Array.isArray(v) ? v : [])
    .slice(0, MAX_JOURNEY_STEPS)
    .map((x) => {
      const s = (x ?? {}) as Record<string, unknown>;
      const wait = typeof s.waitHours === "number" && Number.isFinite(s.waitHours) ? Math.max(0, Math.min(8760, Math.round(s.waitHours))) : 0;
      return {
        waitHours: wait,
        subject: emailText(s.subject, 200).replace(/\s+/g, " "),
        body: emailText(s.body, 4000),
        condition: (CONDITIONS as readonly unknown[]).includes(s.condition) ? (s.condition as JourneyStepDraft["condition"]) : "always",
        aim: cleanText(s.aim, 300),
      };
    })
    .filter((s) => s.subject && s.body),
);

/** The owner's own words for the model and the templates (an offer, the one action), by key. */
const factsParam = z.unknown().optional().transform((v): Record<string, string> =>
  Object.fromEntries(
    Object.entries((v ?? {}) as Record<string, unknown>)
      .filter(([k, x]) => /^[a-z_]{1,30}$/.test(k) && typeof x === "string" && cleanText(x, 300))
      .slice(0, 6)
      .map(([k, x]) => [k, cleanText(x, 300)]),
  ),
);

export const countsParam = z.unknown().optional().transform((v): AudienceCount | null => {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.floor(x)) : 0);
  const store = c.store && typeof c.store === "object" ? (c.store as Record<string, unknown>) : null;
  return {
    matched: n(c.matched),
    eligible: n(c.eligible),
    already: n(c.already),
    complaints: n(c.complaints),
    booked: n(c.booked),
    blocked: (Array.isArray(c.blocked) ? c.blocked : []).slice(0, 6).map((b) => ({ reason: cleanText((b as { reason?: unknown })?.reason, 200), count: n((b as { count?: unknown })?.count) })).filter((b) => b.reason && b.count),
    store: store && typeof store.at === "string" ? { at: store.at.slice(0, 40), lapsed: n(store.lapsed) } : null,
  };
});

const realDay = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};

/** { email: YYYY-MM-DD } from an uploaded file's date column. */
export const datesParam = z.unknown().optional().transform((v): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, d] of Object.entries(v as Record<string, unknown>).slice(0, MAX_FILE_ROWS)) {
    const email = k.trim().toLowerCase();
    if (email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && realDay(d)) out[email] = d;
  }
  return out;
});

export const fileParam = z.unknown().optional().transform((v): FileInputValue | null => {
  const f = (v ?? {}) as Partial<FileInputValue>;
  return isUuid(f.batchId)
    ? { batchId: f.batchId, filename: String(f.filename ?? "people.csv").slice(0, 200), rows: Math.max(0, Math.min(MAX_FILE_ROWS, Math.floor(Number(f.rows) || 0))), columns: (Array.isArray(f.columns) ? f.columns : []).map((c) => String(c).slice(0, 80)).slice(0, 60) }
    : null;
});

const days = (hours: number) => Math.round(hours / 24);

// ---------------------------------------------------------------------------
// journeys.import: the owner's list of customers or clients
// ---------------------------------------------------------------------------

export type JourneyImportOutput = { emails: string[]; added: number; contactIds: string[] };

export const importPeople = defineAction({
  key: "journeys.import",
  title: "Import the owner's list of customers or clients for a journey",
  params: z.object({ file: fileParam }),
  estimate: (p) => ({
    credits: 0,
    aiCredits: 0,
    seconds: 5 + Math.ceil((p.file?.rows ?? 0) / 500),
    text: p.file ? `Import ${plural(p.file.rows, "person", "people")} from ${p.file.filename}, skipping duplicates and do-not-contact addresses` : "No file to import",
  }),
  async run(p, ctx) {
    if (!p.file) return { output: { emails: [], added: 0, contactIds: [] }, summary: "No file to import." };
    // Read the addresses first: the import removes the waiting file. People already in climbOS count too.
    const emails = [...new Set((await ctx.services.journeys.fileEmails(p.file.batchId)).map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@")))].slice(0, MAX_FILE_ROWS);
    ctx.progress("checking each row, skipping duplicates and do-not-contact addresses", 40);
    const r = await ctx.services.leads.importBatch(p.file.batchId);
    for (const id of r.companyIds) await ctx.record({ kind: "company", ref: id, label: "Imported company", link: `leads/companies/${id}` });
    for (const c of r.contacts) await ctx.record({ kind: "contact", ref: c.id, label: c.email ?? "Imported person", link: `leads/contacts/${c.id}` });
    const already = Math.max(0, emails.length - r.added);
    return {
      output: { emails, added: r.added, contactIds: r.contacts.map((c) => c.id) },
      summary: `Imported ${plural(r.added, "new person", "new people")}${already ? `; ${plural(already, "person was", "people were")} already in climbOS` : ""}.`,
    };
  },
});

// ---------------------------------------------------------------------------
// journeys.create: the journey, its emails written in the business's voice
// ---------------------------------------------------------------------------

export type JourneyCreateOutput = { journeyId: string; name: string; created: boolean; status: "draft" | "active" | "paused"; waiting: boolean; ai: number; templates: number };

/** Sample values for checking that an email renders (the same check as the journey page's preview). */
function renders(step: JourneyStepDraft, business: string, address: string, link: string | null): boolean {
  try {
    render({ id: "check", waitHours: step.waitHours, channel: "email", subject: step.subject, body: step.body, condition: step.condition }, {
      firstName: "Sam",
      business,
      address,
      unsubscribeUrl: "https://climbos.app/u/preview",
      ...(link ? { link } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

export const createJourney = defineAction({
  key: "journeys.create",
  title: "Create a draft journey with its emails written in the business's voice",
  params: z.object({
    /** The playbook, so a weekly repeat can find the journey it made. */
    playbook: line(80),
    name: line(120, "Journey"),
    kind: oneOf(JOURNEY_KINDS, "custom"),
    purpose: line(300),
    linkUrl: url(),
    linkLabel: line(120, "your website"),
    facts: factsParam,
    steps: stepsParam,
    stopWhenBooked: flag(false),
    /** Weekly repeats: use the journey an earlier run made, when it's still there. */
    reuse: flag(false),
  }),
  estimate(p) {
    const n = p.steps.length;
    return {
      credits: n * DRAFT_CREDITS,
      aiCredits: n * DRAFT_CREDITS,
      seconds: Math.ceil(n / SECONDS.draftParallel) * SECONDS.draftEach + SECONDS.write,
      text: p.reuse
        ? `Use your “${p.name}” journey (or write its ${plural(n, "email", "emails")} again if it was removed)`
        : `Write ${plural(n, "email", "emails")} in your voice for a “${p.name}” journey: ${p.steps.map((s, i) => (i === 0 ? (s.waitHours ? `the first after ${plural(days(s.waitHours), "day", "days")}` : "the first straight away") : `then ${plural(days(s.waitHours), "day", "days")} later`)).join(", ")}`,
      counts: { emails: n },
    };
  },
  async run(p, ctx) {
    if (!p.steps.length) throw new Error("This journey has no emails.");
    if (p.reuse && p.playbook) {
      const found = await ctx.services.journeys.madeBefore(p.playbook);
      if (found) {
        return {
          output: { journeyId: found.id, name: found.name, created: false, status: found.status, waiting: found.waiting, ai: 0, templates: 0 },
          summary: `Using your “${found.name}” journey.`,
        };
      }
    }
    const usesLink = p.steps.some((s) => /\{\{\s*link\s*\}\}/.test(`${s.subject} ${s.body}`));
    if (usesLink && !p.linkUrl) throw new Error(`Add the link to ${p.linkLabel} first.`);

    const sender = await ctx.services.journeys.sender();
    let postal = sender.postalAddress?.trim() || null;
    if (!postal) {
      const answer = ctx.ask<string>({
        key: "postalAddress",
        kind: "text",
        label: "Your business's postal address",
        help: "The law asks for it in every marketing email, so climbOS puts it in the footer of this journey's emails. Add it to Business profile to skip this next time.",
        required: true,
      });
      postal = cleanText(answer, 500);
      if (postal.length < 5) throw new Error("Add your business's postal address (in Business profile), then try again.");
    }

    const voice = await ctx.services.sender();
    const writer = ctx.services.drafts.journeyEmail?.bind(ctx.services.drafts);
    let ai = 0;
    let noCredits = false;
    const written: JourneyStepDraft[] = [];
    for (const [i, step] of p.steps.entries()) {
      const template: JourneyStepDraft = { waitHours: step.waitHours, subject: step.subject, body: step.body, condition: step.condition };
      let email: Draft | null = null;
      if (writer && !noCredits) {
        const input: JourneyDraftInput = {
          purpose: p.purpose,
          step: { index: i, total: p.steps.length, aim: step.aim },
          sender: voice,
          template: { subject: step.subject, body: step.body },
          linkLabel: p.linkLabel,
          facts: p.facts,
          kind: p.kind,
        };
        const out = await writer(input);
        if (out.ok) email = out.draft;
        else if (out.credits) noCredits = true;
      }
      const candidate: JourneyStepDraft = email ? { ...template, subject: emailText(email.subject, 200).replace(/\s+/g, " "), body: emailText(email.body, 4000) } : template;
      if (email && candidate.subject && renders(candidate, sender.business, postal, p.linkUrl)) {
        written.push(candidate);
        ai++;
      } else {
        if (!renders(template, sender.business, postal, p.linkUrl)) throw new Error(`Email ${i + 1} can't be shown yet. Check its link and subject.`);
        written.push(template);
      }
      ctx.progress(`${i + 1} of ${p.steps.length} written`, 10 + ((i + 1) / p.steps.length) * 75);
    }

    ctx.progress("saving the journey", 90);
    const { id } = await ctx.services.journeys.create({
      name: p.name,
      kind: p.kind,
      linkUrl: p.linkUrl,
      postalAddress: postal,
      stopWhenBooked: p.stopWhenBooked,
      steps: written,
    });
    await ctx.record({ kind: "journey", ref: id, label: p.name, link: `journeys/${id}` });
    const templates = written.length - ai;
    return {
      output: { journeyId: id, name: p.name, created: true, status: "draft", waiting: false, ai, templates },
      summary: `Wrote “${p.name}” with ${plural(written.length, "email", "emails")}; it stays a draft until you approve it.${templates ? ` ${templates} ${templates === 1 ? "is" : "are"} the starting template${noCredits ? " (the reserved credits ran out)" : ""}; read ${templates === 1 ? "it" : "them"} before approving.` : ""}`,
    };
  },
});

// ---------------------------------------------------------------------------
// journeys.enroll: the people it's for, in the database
// ---------------------------------------------------------------------------

export type JourneyEnrollOutput = { added: number; already: number; blocked: number; excluded: number; waitingUntilDue: number; noDate: number };

const todayPlus = (now: Date, n: number) => {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const datePlus = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The plain reason, lower case, for "can't get emails (…)". */
const reasonText = (r: string) => r.replace(/^This (contact|address) /, (_, w: string) => (w === "contact" ? "they " : "the address ")).replace(/\.$/, "").replace(/^they hasn't/, "they haven't").replace(/^they has /, "they have ").replace(/^they is /, "they are ");

export const enroll = defineAction({
  key: "journeys.enroll",
  title: "Add everyone the journey is for who can get emails (in the database, with consent and suppressions applied)",
  params: z.object({
    from: line(40, "journey"),
    audience: audienceParam,
    /** The journeys.import step whose emails are added too. */
    fileFrom: line(40, ""),
    fileRows: count(0, MAX_FILE_ROWS, 0),
    /** From the file's date column: { email: YYYY-MM-DD }. */
    dates: datesParam,
    /** Hold each person until their date plus this many days (rebooking). */
    dueAfterDays: count(0, 730, 0),
    /** Only file rows whose date is at least this many days ago (lapsed customers). 0: every row. */
    olderThanDays: count(0, 3650, 0),
    /** The file must have dates; without them, ask. */
    needsDates: flag(false),
    /** Plan-time numbers, for the preview. */
    counts: countsParam,
  }),
  estimate(p) {
    const c = p.counts;
    const parts: string[] = [];
    if (p.audience.sources.length) {
      const blocked = c ? c.blocked.reduce((n, b) => n + b.count, 0) : 0;
      if (!c) parts.push("Add everyone it's for who can get emails");
      else if (c.eligible) parts.push(`Add the ${plural(c.eligible, "person", "people")} who can get emails now`);
      else parts.push("Nobody can get these emails yet");
      if (c && blocked) parts.push(`${blocked.toLocaleString("en-US")} more can't (${reasonText(c.blocked[0]!.reason)})`);
      if (c && c.complaints + c.booked) parts.push(`leaving out ${plural(c.complaints + c.booked, "person", "people")} with ${c.complaints && c.booked ? "a complaint or a booking" : c.complaints ? "a complaint" : "a booking"}`);
    }
    if (p.fileFrom) {
      const phrase = `the people in your file who can get emails (${plural(p.fileRows, "row", "rows")})`;
      if (parts.length) parts[0] = `${parts[0]}, plus ${phrase}`;
      else parts.push(`Add ${phrase}`);
      if (p.dueAfterDays) parts.push(`each held until ${p.dueAfterDays} days after their last visit`);
      else if (p.olderThanDays) parts.push(`only those whose last order was over ${p.olderThanDays} days ago`);
    }
    return { credits: 0, aiCredits: 0, seconds: SECONDS.write * 2, text: parts.join("; ") || "Add the people this journey is for", counts: { people: c?.eligible ?? 0 } };
  },
  async run(p, ctx) {
    const journey = outputOf<JourneyCreateOutput>(ctx, p.from);
    const file = p.fileFrom ? outputOf<JourneyImportOutput>(ctx, p.fileFrom) : null;
    let emails = file?.emails ?? [];
    const starts: Record<string, string> = {};
    let noDate = 0;
    const today = todayPlus(ctx.now(), 0);
    const dated = emails.filter((e) => p.dates[e]);
    if (file && emails.length && p.needsDates && !dated.length) {
      const choice = ctx.ask<string>({
        key: "noDates",
        kind: "choice",
        label: "Your file has no last-visit dates",
        help: "climbOS times each reminder from the client's last visit. Without dates, it can only remind everyone now.",
        options: [
          { value: "now", label: "Remind everyone in the file now" },
          { value: "stop", label: "Stop, I'll upload a file with a “Last visit” column" },
        ],
        required: true,
        value: "stop",
      });
      if (choice !== "now") throw new Error("Stopped: upload your client list with a “Last visit” column, then make it happen again.");
    } else if (file && dated.length) {
      if (p.dueAfterDays) {
        noDate = emails.length - dated.length;
        emails = dated;
        for (const e of emails) starts[e] = datePlus(p.dates[e]!, p.dueAfterDays);
      } else if (p.olderThanDays) {
        const cutoff = todayPlus(ctx.now(), -p.olderThanDays);
        // Rows without a date stay: the owner chose them for this list.
        emails = emails.filter((e) => !p.dates[e] || p.dates[e]! <= cutoff);
      }
    }
    const spec: AudienceSpec = { ...p.audience, emails };
    if (!spec.sources.length && !emails.length) {
      return { output: { added: 0, already: 0, blocked: 0, excluded: 0, waitingUntilDue: 0, noDate }, summary: noDate ? `Nobody added: ${plural(noDate, "row has", "rows have")} no date.` : "Nobody to add." };
    }
    ctx.progress("checking consent and the do-not-contact list", 40);
    const r = await ctx.services.journeys.enroll(journey.journeyId, spec, Object.keys(starts).length ? starts : null);
    if (r.added) await ctx.record({ kind: "journey_enrollments", ref: journey.journeyId, label: `Added ${plural(r.added, "person", "people")} to “${journey.name}”`, link: `journeys/${journey.journeyId}` });
    const waiting = Object.values(starts).filter((d) => d > today).length;
    const bits = [r.added ? `Added ${plural(r.added, "person", "people")} to “${journey.name}”` : `Nobody new to add to “${journey.name}”`];
    if (r.already) bits.push(`${plural(r.already, "person was", "people were")} already in it`);
    if (r.blocked) bits.push(`${r.blocked.toLocaleString("en-US")} can't get emails${r.reasons[0] ? ` (mostly: ${reasonText(r.reasons[0].reason)})` : ""}`);
    if (r.excluded) bits.push(`left out ${plural(r.excluded, "person", "people")} with a complaint or a booking`);
    if (noDate) bits.push(`skipped ${plural(noDate, "row", "rows")} with no date`);
    if (waiting && r.added) bits.push(`those not due yet wait until their day`);
    return { output: { added: r.added, already: r.already, blocked: r.blocked, excluded: r.excluded, waitingUntilDue: waiting, noDate }, summary: `${bits.join("; ")}.` };
  },
});

// ---------------------------------------------------------------------------
// journeys.activate: one approval, nothing sends before it
// ---------------------------------------------------------------------------

export const activate = defineAction({
  key: "journeys.activate",
  title: "Ask for approval to turn the journey on (nothing sends until it's approved)",
  params: z.object({ from: line(40, "journey") }),
  estimate: () => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: "Send the journey to Approvals: nothing goes out until you approve it", approval: true }),
  async run(p, ctx) {
    const j = outputOf<JourneyCreateOutput>(ctx, p.from);
    if (!j.created) {
      const summary =
        j.status === "active"
          ? `“${j.name}” is on, so the people just added get its emails.`
          : j.status === "paused"
            ? `“${j.name}” is paused: the people just added wait until you turn it back on in Journeys.`
            : j.waiting
              ? `“${j.name}” still waits for approval in Approvals.`
              : `“${j.name}” is a draft: ask for approval in Journeys when it's ready.`;
      return { output: { approvalId: null as string | null }, summary };
    }
    const { approvalId } = await ctx.services.journeys.requestActivation(j.journeyId);
    return { output: { approvalId }, summary: `Sent “${j.name}” to Approvals. Nothing goes out until you approve it; you can change any email in Journeys first.` };
  },
});

export const journeyActions = [importPeople, createJourney, enroll, activate];

/** An audience as the database functions take it (journey_audience_count, enroll_journey_audience). */
export function audienceJson(spec: AudienceSpec & { q?: string; consent?: string; kind?: string }) {
  return {
    sources: spec.sources,
    ...(spec.withinDays ? { within_days: spec.withinDays } : {}),
    ...(spec.emails?.length ? { emails: spec.emails } : {}),
    ...(spec.excludeComplaints ? { exclude_complaints: true } : {}),
    ...(spec.excludeBooked ? { exclude_booked: true } : {}),
    ...(spec.q ? { q: spec.q } : {}),
    ...(spec.consent ? { consent: spec.consent } : {}),
    ...(spec.kind ? { kind: spec.kind } : {}),
  };
}

/** The database's answer as an AudienceCount. */
export const audienceCountOf = (v: unknown): AudienceCount => countsParam.parse(v) ?? { matched: 0, eligible: 0, already: 0, complaints: 0, booked: 0, blocked: [], store: null };
