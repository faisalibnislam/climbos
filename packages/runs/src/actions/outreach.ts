// Outreach and pipeline actions: personal emails drafted into one outreach
// batch that waits in Approvals (every email visible, editable and removable
// there), and deals moved to Lost.
//
// Emails only ever go out from the owner's own Gmail or Outlook, after an
// owner or editor approves the batch: create_outreach_batch and
// request_outreach_approval apply every existing safeguard (suppressions,
// free-mail, 90-day repeat rule, footer, opt-out, daily limits).

import { z } from "zod";
import { DRAFT_CREDITS, LIMITS, SECONDS } from "../limits";
import { count, ids, isUuid, line, oneOf, prose, cleanText } from "../schemas";
import type { CompanyFacts, Draft, DraftInput } from "../types";
import { defineAction, mapLimit, plural, type CompaniesOutput } from "./define";

export type DraftKind = DraftInput["kind"];
export const DRAFT_KINDS: readonly DraftKind[] = ["prospect", "follow_up", "check_in", "partner_intro"];

/** One person to write to: a company, optionally a known contact, and per-email context. */
export type DraftTarget = { companyId: string; contactId?: string | null; extra?: Record<string, string>; sendAfter?: string | null };

const targets = z.unknown().optional().transform((v): DraftTarget[] =>
  (Array.isArray(v) ? v : [])
    .map((t) => (t ?? {}) as Record<string, unknown>)
    .filter((t) => isUuid(t.companyId))
    .slice(0, LIMITS.emails)
    .map((t) => ({
      companyId: String(t.companyId).toLowerCase(),
      contactId: isUuid(t.contactId) ? String(t.contactId).toLowerCase() : null,
      sendAfter: typeof t.sendAfter === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.sendAfter) ? t.sendAfter : null,
      extra: Object.fromEntries(
        Object.entries((t.extra ?? {}) as Record<string, unknown>)
          .filter(([k, x]) => /^[a-z_]{1,30}$/.test(k) && typeof x === "string")
          .slice(0, 6)
          .map(([k, x]) => [k, String(x).slice(0, 300)]),
      ),
    })),
);

const WHAT: Record<DraftKind, string> = {
  prospect: "personal emails",
  follow_up: "follow-up emails",
  check_in: "check-in emails",
  partner_intro: "partner intro emails",
};

// ---------------------------------------------------------------------------
// Template emails (no AI, or the AI draft failed its checks)
// ---------------------------------------------------------------------------

/** A plain email written by code from what climbOS knows. Used when AI isn't available. */
export function templateDraft(input: DraftInput): Draft {
  const c = input.recipient.company;
  const hi = `Hi ${input.recipient.firstName?.trim() || "there"},`;
  const me = input.sender.business;
  const fact = c.facts[0] ? ` I noticed ${lowerFirst(c.facts[0]).replace(/\.$/, "")}.` : "";
  const angle = input.angle ? ` ${upperFirst(input.angle).replace(/\.?$/, ".")}` : "";
  const sign = `\n\nBest,\n${me}`;
  switch (input.kind) {
    case "follow_up":
      return { ai: false, subject: `Following up: ${input.extra?.deal ?? c.name}`, body: `${hi}\n\nI wanted to follow up on our conversation about ${input.extra?.deal ?? "working together"}.${angle} Is this still something you're thinking about? If the timing isn't right, just say and I'll check back later.${sign}` };
    case "check_in":
      return { ai: false, subject: `Checking in before ${input.extra?.renewal_on ? "your renewal" : "our next period"}`, body: `${hi}\n\nBefore ${input.extra?.renewal_on ? `your renewal on ${input.extra.renewal_on}` : "our next period"}, I'd like to hear how things are going at ${c.name} and what you need next.${angle} Could we find twenty minutes for a call in the next couple of weeks?${sign}` };
    case "partner_intro":
      return { ai: false, subject: `Referring clients to each other`, body: `${hi}\n\nI run ${me}${input.sender.customers ? `, and we work with ${input.sender.customers}` : ""}. ${c.name} serves the same people without competing with us, so I think we could send each other clients.${fact}${angle}${input.extra?.referral_link ? ` Here's a link you can share when someone needs us: ${input.extra.referral_link}` : ""}\n\nWould you be open to a short call?${sign}` };
    default:
      return { ai: false, subject: `A quick idea for ${c.name}`, body: `${hi}\n\nI came across ${c.name}${c.city ? ` in ${c.city}` : ""}.${fact} At ${me} we help ${input.sender.customers || "businesses like yours"}${input.sender.offerings ? ` with ${input.sender.offerings}` : ""}.${angle}\n\nWould a short call next week be useful?${sign}` };
  }
}

const lowerFirst = (s: string) => (s ? s[0]!.toLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** The batch's own template (outreach_batches.steps). Every person has their own email, so it's only a fallback. */
export const BATCH_TEMPLATE = [{ subject: "A quick note for {{company|you}}", body: "Hi {{first_name|there}},\n\nI'd like to tell you about what we do for businesses like {{company|yours}}. Would a short call be useful?" }];

/** "2026-12-01" minus n days, not before today. */
export function sendDate(renewOn: string, daysBefore: number, today: Date): string {
  const d = new Date(`${renewOn}T09:00:00Z`);
  d.setUTCDate(d.getUTCDate() - daysBefore);
  const t = today.toISOString().slice(0, 10);
  const s = d.toISOString().slice(0, 10);
  return s < t ? t : s;
}

// ---------------------------------------------------------------------------
// outreach.draft
// ---------------------------------------------------------------------------

export type DraftOutput = { batchId: string | null; approvalId: string | null; drafted: number; ai: number; templates: number };

export const draft = defineAction({
  key: "outreach.draft",
  title: "Draft a personal email per person into one outreach batch, sent for approval",
  params: z.object({
    kind: oneOf(DRAFT_KINDS, "prospect"),
    /** A step whose output has companyIds (or targets); else `targets`. */
    from: line(40, ""),
    targets,
    max: count(1, LIMITS.emails, 10),
    angle: prose(LIMITS.angle),
    batchName: line(120, "Personal outreach"),
    /** check_in: days before the renewal date to send. */
    daysBefore: count(0, 90, 30),
  }),
  estimate(p) {
    const n = p.from ? p.max : Math.min(p.max, p.targets.length);
    return {
      credits: n * DRAFT_CREDITS,
      aiCredits: n * DRAFT_CREDITS,
      seconds: Math.ceil(n / SECONDS.draftParallel) * SECONDS.draftEach + SECONDS.write,
      approval: n > 0,
      text: n
        ? p.kind === "check_in"
          ? `Draft ${plural(n, "check-in email", "check-in emails")}, each sent ${p.daysBefore} days before the renewal, which wait in Approvals`
          : `Draft ${n} ${n === 1 ? WHAT[p.kind].replace(/s$/, "") : WHAT[p.kind]}, which wait in Approvals`
        : `No ${WHAT[p.kind]} to draft`,
      counts: { emails: n },
    };
  },
  async run(p, ctx) {
    let list: DraftTarget[] = p.targets;
    if (p.from) {
      const prev = ctx.outputs[p.from] as (CompaniesOutput & { targets?: DraftTarget[] }) | undefined;
      list = prev?.targets ?? (prev?.companyIds ?? []).map((companyId) => ({ companyId }));
    }
    list = list.slice(0, p.max);
    const none: DraftOutput = { batchId: null, approvalId: null, drafted: 0, ai: 0, templates: 0 };
    if (!list.length) return { output: none, summary: `No ${WHAT[p.kind]} to draft.` };

    const mailbox = await ctx.services.outreach.mailbox();
    if (!mailbox || mailbox.status !== "connected") throw new Error("Connect your Gmail or Outlook first, then try again.");

    ctx.progress("building the batch", 5);
    const batch = await ctx.services.outreach.createBatch({ name: p.batchName, companies: list.map((t) => ({ companyId: t.companyId, contactId: t.contactId ?? null })) });
    if (!batch || !batch.items.length) {
      return { output: none, summary: "Nobody here has a work email climbOS can use yet, so no emails were drafted." };
    }
    await ctx.record({ kind: "list", ref: batch.listId, label: `People for “${p.batchName}”`, link: `leads/companies?list=${batch.listId}` });
    await ctx.record({ kind: "outreach_batch", ref: batch.batchId, label: p.batchName, link: `leads/outreach/${batch.batchId}` });
    await ctx.services.outreach.setSteps(batch.batchId, BATCH_TEMPLATE);

    const facts = new Map((await ctx.services.outreach.companyFacts([...new Set(batch.items.map((i) => i.companyId).filter((x): x is string => !!x))])).map((f) => [f.companyId, f]));
    const sender = await ctx.services.sender();
    const byCompany = new Map(list.map((t) => [t.companyId, t]));
    let done = 0;
    let ai = 0;
    let noCredits = false;
    await mapLimit(batch.items, SECONDS.draftParallel, async (item) => {
      const company: CompanyFacts = (item.companyId && facts.get(item.companyId)) || { companyId: item.companyId ?? "", name: item.name ?? "your company", website: null, category: null, city: null, facts: [] };
      const target = item.companyId ? byCompany.get(item.companyId) : undefined;
      const input: DraftInput = { kind: p.kind, sender, recipient: { firstName: item.firstName, role: item.role, company }, angle: p.angle, ...(target?.extra && Object.keys(target.extra).length ? { extra: target.extra } : {}) };
      let email: Draft;
      const out = noCredits ? null : await ctx.services.drafts.draft(input);
      if (out?.ok) {
        email = out.draft;
        ai++;
      } else {
        if (out && !out.ok && out.credits) noCredits = true;
        email = templateDraft(input);
      }
      const sendAfter = p.kind === "check_in" && target?.extra?.renewal_on ? sendDate(target.extra.renewal_on, p.daysBefore, ctx.now()) : (target?.sendAfter ?? null);
      await ctx.services.outreach.setMessage(item.itemId, { subject: cleanText(email.subject, 200) || templateDraft(input).subject, body: email.body.slice(0, 5000) }, sendAfter);
      done++;
      ctx.progress(`${done} of ${batch.items.length} written`, 10 + (done / batch.items.length) * 80);
    });

    ctx.progress("sending for approval", 95);
    const { approvalId } = await ctx.services.outreach.requestApproval(batch.batchId);
    const templates = done - ai;
    return {
      output: { batchId: batch.batchId, approvalId, drafted: done, ai, templates },
      summary: `Drafted ${done} ${done === 1 ? WHAT[p.kind].replace(/s$/, "") : WHAT[p.kind]}; they wait in Approvals.${templates ? ` ${templates} ${templates === 1 ? "was" : "were"} written from a template${noCredits ? " (the reserved credits ran out)" : ""}; check ${templates === 1 ? "it" : "them"} before approving.` : ""}`,
    };
  },
});

// ---------------------------------------------------------------------------
// pipeline.lost
// ---------------------------------------------------------------------------

export const markLost = defineAction({
  key: "pipeline.lost",
  title: "Move deals to Lost (undo moves them back)",
  params: z.object({ dealIds: ids(LIMITS.deals) }),
  estimate: (p) => ({ credits: 0, aiCredits: 0, seconds: SECONDS.write, text: p.dealIds.length ? `Move ${plural(p.dealIds.length, "deal", "deals")} to Lost` : "Don't close any deals" }),
  async run(p, ctx) {
    const deals = new Map((await ctx.services.pipeline.deals(p.dealIds)).map((d) => [d.id, d]));
    let moved = 0;
    for (const id of p.dealIds) {
      const d = deals.get(id);
      if (!d || d.stage === "won" || d.stage === "lost") continue;
      const r = await ctx.services.pipeline.setStage(id, "lost");
      if (!r) continue;
      moved++;
      await ctx.record({ kind: "deal_stage", ref: id, label: `${d.title}: moved to Lost`, link: `leads/pipeline/${id}`, undo: { previous: r.previous, to: "lost" } });
    }
    return { output: { moved }, summary: moved ? `Moved ${plural(moved, "deal", "deals")} to Lost.` : "No deals moved." };
  },
});

export const outreachActions = [draft, markLost];
