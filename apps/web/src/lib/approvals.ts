// Approval cards from approval rows: what will happen (verb first), who it
// reaches, what it costs, and a real preview with the merge fields filled in
// for one real recipient. Used by Approvals, the run screen and the Overview,
// so every place shows the same card (components/ui/approval-card.tsx).
import { TASK_STEP_LABEL, composeEmails, isTaskStep, itemSteps, replySubject, waitLabel as outreachWait, type OutreachStep, type OutreachVars, type PersonalMessage } from "@climbos/leads/outreach";
import { formatMoney } from "@climbos/ads";
import type { ApprovalCardData, ApprovalPreview, ApprovalStatus } from "@/components/ui/approval-card";
import { formatDate, formatDateTime } from "@/lib/format";
import { waitLabel as journeyWait } from "@/lib/journeys";
import { allBlocks, isPageData } from "@/lib/landing";
import { journeyValues, mergeParts } from "@/lib/merge-fields";
import { mustRows } from "@/lib/must";
import type { createClient } from "@/lib/supabase/server";
import { personName, type Person } from "@/lib/user-settings";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type ApprovalRow = {
  id: string;
  kind: string;
  title: string;
  summary: string | null;
  estimated_cost_cents: number;
  status: ApprovalStatus;
  created_at: string;
  decided_at: string | null;
  requested_by: string | null;
  decided_by: string | null;
  payload?: Record<string, unknown> | null;
};

/** Columns for a waiting approval (with the payload its preview needs). */
export const PENDING_COLUMNS = "id, kind, title, summary, estimated_cost_cents, status, created_at, decided_at, requested_by, decided_by, payload";
/** Columns for a decided approval (no payload: its card is collapsed). */
export const DECIDED_COLUMNS = "id, kind, title, summary, estimated_cost_cents, status, created_at, decided_at, requested_by, decided_by";

/** One person's first email in a waiting outreach batch, to read, edit or remove before approving. */
export type OutreachPerson = { id: string; name: string; email: string; company: string | null; subject: string; body: string; own: boolean; sendAfter: string | null };

export type ApprovalCards = { cards: ApprovalCardData[]; outreach: Map<string, OutreachPerson[]> };

const TYPE_LABELS: Record<string, string> = {
  "journey.activate": "Journey",
  "content.publish": "Post",
  "page.publish": "Page",
  "ads.launch": "Ads",
  "ads.budget": "Ads",
  "outreach.email": "Outreach",
  "experiment.start": "Experiment",
  // Asked for from Claude (Connect Claude, G37) or anywhere else that can't send or spend by itself.
  "outreach.reply": "Reply",
  "leads.paid_lookup": "Paid lookups",
};

const APPROVE_LABELS: Record<string, string> = {
  "journey.activate": "Approve and turn on",
  "content.publish": "Approve and schedule",
  "page.publish": "Approve and publish",
  "ads.launch": "Approve and launch",
  "ads.budget": "Approve the new budget",
  "outreach.email": "Approve and send",
  "experiment.start": "Approve and start",
  "outreach.reply": "Approve and send",
  "leads.paid_lookup": "Approve and run",
};

const CHANNEL_LABELS: Record<string, string> = { linkedin: "LinkedIn", bluesky: "Bluesky", x: "X", facebook: "Facebook", instagram: "Instagram", threads: "Threads", mastodon: "Mastodon", email: "Email" };
const channelLabel = (c: string) => CHANNEL_LABELS[c] ?? c.charAt(0).toUpperCase() + c.slice(1);

const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const titleAfterColon = (t: string) => t.replace(/^[^:]{1,40}:\s*/, "").trim() || t;
const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export const typeLabel = (kind: string) => TYPE_LABELS[kind] ?? "Change";
export const approveLabel = (kind: string) => APPROVE_LABELS[kind] ?? "Approve";

/** Where each approval came from, and where Edit goes. */
export function sourceOf(slug: string, a: Pick<ApprovalRow, "kind" | "payload">): { href: string; label: string; edit: string | null } | null {
  const p = a.payload ?? {};
  const base = `/app/${slug}`;
  const id = (k: string) => str(p[k]);
  switch (a.kind) {
    case "content.publish":
      return id("content_id") ? { href: `${base}/calendar/${id("content_id")}`, label: "Open post", edit: `${base}/calendar/${id("content_id")}` } : null;
    case "journey.activate":
      return id("journey_id") ? { href: `${base}/journeys/${id("journey_id")}`, label: "Open journey", edit: `${base}/journeys/${id("journey_id")}` } : null;
    case "page.publish":
      return id("page_id") ? { href: `${base}/pages/${id("page_id")}`, label: "Open page", edit: `${base}/pages/${id("page_id")}/edit` } : null;
    case "ads.launch":
    case "ads.budget":
      return id("campaign_id") ? { href: `${base}/ads/${id("campaign_id")}`, label: "Open campaign", edit: `${base}/ads/${id("campaign_id")}` } : null;
    case "outreach.email":
      // The emails are edited right on the card, person by person.
      return id("batch_id") ? { href: `${base}/outreach/campaigns/${id("batch_id")}`, label: "Open campaign", edit: null } : null;
    case "experiment.start":
      return id("experiment_id") ? { href: `${base}/experiments/${id("experiment_id")}`, label: "Open experiment", edit: `${base}/experiments/${id("experiment_id")}` } : null;
    case "outreach.reply":
      return id("thread_id") ? { href: `${base}/outreach/unibox?thread=${id("thread_id")}`, label: "Open conversation", edit: `${base}/outreach/unibox?thread=${id("thread_id")}` } : null;
    default:
      return null;
  }
}

/** The money an approval can spend, in words. Ads only; everything else is free to approve. */
export function costOf(a: Pick<ApprovalRow, "kind" | "payload" | "estimated_cost_cents">): string | null {
  const p = a.payload ?? {};
  const currency = str(p.currency);
  if (a.kind === "ads.launch" && currency) {
    const daily = num(p.daily_budget_minor);
    const cap = num(p.lifetime_cap_minor);
    if (daily !== null && cap !== null) return `Up to ${formatMoney(daily, currency)} a day, ${formatMoney(cap, currency)} in total`;
  }
  if (a.kind === "ads.budget" && currency) {
    const daily = num(p.daily_budget_minor);
    const before = num(p.previous_daily_budget_minor);
    if (daily !== null && before !== null) return `${formatMoney(before, currency)} to ${formatMoney(daily, currency)} a day`;
  }
  if (a.kind.startsWith("ads.") && a.estimated_cost_cents > 0) return `Up to ${(a.estimated_cost_cents / 100).toFixed(2)} in total`;
  return "No spend";
}

/** Plain summary text from the database, without vendor or time-zone jargon. */
export function plainSummary(s: string | null, tz: string | undefined): string | null {
  if (!s) return null;
  return s
    .replace(/ from your own mailbox through OpenOutreach/g, " from your own mailbox")
    .replace(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/g, (_, d: string, t: string) => formatDateTime(`${d}T${t}:00Z`, { timeZone: tz }))
    .replace(/(\d{4}-\d{2}-\d{2})/g, (d: string) => formatDate(`${d}T12:00:00Z`, { timeZone: "UTC" }));
}

type JourneyBits = {
  name: string;
  link: string | null;
  business: string;
  steps: { subject: string | null; body: string; wait_hours: number }[];
  people: number;
  sample: { full_name: string | null; email: string | null } | null;
};
type OutreachItem = { id: string; batch_id: string; email: string; vars: OutreachVars; message: PersonalMessage | null; send_after: string | null; pending_approval?: boolean };

/** The headline, reach and preview of one waiting approval, from its payload and what was loaded for it. */
export function describe(
  a: ApprovalRow,
  ctx: { slug: string; tz: string | undefined; journey?: JourneyBits; outreach?: OutreachItem[]; page?: { title: string; slug: string } },
): Pick<ApprovalCardData, "headline" | "reach" | "preview" | "note"> {
  const p = a.payload ?? {};
  const name = titleAfterColon(a.title);
  const summary = plainSummary(a.summary, ctx.tz);
  switch (a.kind) {
    case "journey.activate": {
      const j = ctx.journey;
      const steps = j?.steps ?? [];
      const n = steps.length || num(p.steps) || 0;
      const people = j?.people ?? 0;
      const values = journeyValues(j?.sample ? { name: j.sample.full_name } : { name: "Sam" }, j?.business ?? "", j?.link ?? null);
      const shown = steps.slice(0, 3);
      return {
        headline: people
          ? `Turn on ${name}: ${plural(n, "email")} to ${plural(people, "person", "people")}`
          : `Turn on ${name}: ${plural(n, "email")}, for people you add`,
        reach: people ? `${plural(people, "person", "people")} in this journey` : "No one in it yet",
        note: "Each person gets the next email only while they can still be emailed.",
        preview: shown.length
          ? {
              type: "email",
              sample: j?.sample
                ? { name: j.sample.full_name?.trim() || j.sample.email || "Someone", detail: j.sample.full_name && j.sample.email ? j.sample.email : null, real: true }
                : { name: "Sam", detail: null, real: false },
              emails: shown.map((s, i) => ({
                label: `Email ${i + 1}, ${journeyWait(s.wait_hours).toLowerCase()}`,
                subject: mergeParts(s.subject || "(no subject)", values),
                body: mergeParts(s.body, values),
              })),
              more: steps.length > shown.length ? steps.length - shown.length : undefined,
            }
          : null,
      };
    }
    case "outreach.email": {
      const steps = (Array.isArray(p.steps) ? p.steps : []) as OutreachStep[];
      const items = ctx.outreach ?? [];
      const people = num(p.people) ?? items.length;
      const first = items[0];
      const vars = first?.vars ?? {};
      const own = itemSteps(steps, first?.message);
      const s0 = own[0];
      const stepLabel = (i: number, s: OutreachStep) =>
        i === 0 ? "First email" : isTaskStep(s) ? `Task for the person's owner: ${TASK_STEP_LABEL[s.task ?? "other"]}, ${outreachWait(s)} later if there's no reply` : `Follow-up ${i}, ${outreachWait(s)} later if there's no reply`;
      const subjectOf = (i: number, subject: string | null | undefined) => (i === 0 ? (subject ?? "") : subject?.trim() ? subject : replySubject(s0?.subject ?? ""));
      // Campaigns (the outreach engine) test other versions of a step; each version is shown after its step.
      const emails = own.slice(0, 3).flatMap((s, i) => {
        const variants = (s as OutreachStep & { variants?: { key: string; subject?: string | null; body: string }[] }).variants ?? [];
        return [
          { label: variants.length ? `${stepLabel(i, s)}, version A` : stepLabel(i, s), subject: isTaskStep(s) ? [] : mergeParts(subjectOf(i, s.subject), vars), body: mergeParts(s.body ?? "", vars) },
          ...variants.map((v) => ({ label: `${stepLabel(i, s)}, version ${v.key}`, subject: mergeParts(subjectOf(i, v.subject?.trim() ? v.subject : s.subject), vars), body: mergeParts(v.body ?? "", vars) })),
        ];
      });
      const boxes = (Array.isArray(p.mailboxes) ? p.mailboxes : []).filter((b): b is string => typeof b === "string");
      // Changes to a running campaign (gap G7): what changed, and the new emails only when they changed.
      if (p.revision === true) {
        const changes = (Array.isArray(p.changes) ? p.changes : []).filter((c): c is string => typeof c === "string");
        return {
          headline: `Change ${name}: ${list(changes) || "no changes"}`,
          reach: people ? `${plural(people, "new person", "new people")}` : "No new people",
          note: "The approved version keeps sending until you approve. People already emailed get the new follow-ups.",
          preview: emails.length && (p.steps_changed === true || people > 0)
            ? {
                type: "email",
                sample: first ? { name: vars.full_name?.trim() || first.email, detail: vars.company ?? (vars.full_name ? first.email : null), real: true } : null,
                emails,
                more: own.length > emails.length ? own.length - emails.length : undefined,
              }
            : null,
        };
      }
      const from = boxes.length === 1 ? ` Sends from ${boxes[0]}.` : boxes.length > 1 ? ` Sends from ${boxes.length} mailboxes in turn: ${list(boxes)}.` : "";
      return {
        headline: `Send ${plural(steps.filter((s) => !isTaskStep(s)).length || 1, "email")}${steps.some(isTaskStep) ? ` and ${plural(steps.filter(isTaskStep).length, "task")}` : ""} to ${plural(people, "person", "people")}: ${name}`,
        reach: `${plural(people, "business contact")}${num(p.daily_limit) ? `, at most ${num(p.daily_limit)} new a day` : ""}`,
        note: `Follow-ups stop as soon as someone replies, bounces or opts out.${from}`,
        preview: emails.length
          ? {
              type: "email",
              sample: first ? { name: vars.full_name?.trim() || first.email, detail: vars.company ?? (vars.full_name ? first.email : null), real: true } : null,
              emails,
              more: own.length > emails.length ? own.length - emails.length : undefined,
            }
          : null,
      };
    }
    case "content.publish": {
      const channels = (Array.isArray(p.channels) ? p.channels : []).filter((c): c is string => typeof c === "string");
      const texts = (p.texts && typeof p.texts === "object" ? p.texts : {}) as Record<string, unknown>;
      const media = Array.isArray(p.media) ? p.media.length : 0;
      const when = str(p.scheduled_at) ? formatDateTime(str(p.scheduled_at), { timeZone: ctx.tz }) : null;
      const labels = channels.map(channelLabel);
      return {
        headline: `Post ${name} to ${list(labels) || "your accounts"}`,
        reach: labels.length ? `${plural(labels.length, "account")}: ${list(labels)}` : null,
        note: null,
        preview: channels.length
          ? { type: "post", when, media, posts: channels.map((c) => ({ channel: channelLabel(c), body: mergeParts(str(texts[c]) ?? "") })) }
          : summary
            ? { type: "facts", items: [{ label: "What", value: summary }] }
            : null,
      };
    }
    case "page.publish": {
      const data = isPageData(p.blocks) ? p.blocks : null;
      const blocks = allBlocks(data).map((b) => {
        const props = (b.props ?? {}) as Record<string, unknown>;
        const text = [props.headline, props.heading, props.title, props.text].map(str).find((t) => t && t.trim()) ?? null;
        return { label: b.type.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^Faq$/, "FAQ"), text: text ? text.replace(/<[^>]+>/g, "").slice(0, 120) : null };
      });
      const slug = ctx.page?.slug ?? str(p.slug) ?? "";
      const url = `/p/${ctx.slug}/${slug}`;
      return {
        headline: `Publish ${ctx.page?.title ?? name}`,
        reach: "Anyone with the link",
        note: null,
        preview: { type: "page", title: ctx.page?.title ?? name, url, blocks },
      };
    }
    case "ads.launch": {
      const creatives = (Array.isArray(p.creatives) ? p.creatives : []) as { headlines?: string[]; descriptions?: string[]; primaryTexts?: string[]; imageUrl?: string }[];
      const platform = str(p.platform) === "meta" ? "Meta (Facebook and Instagram)" : "Google";
      const start = str(p.start_at);
      const end = str(p.end_at);
      return {
        headline: `Launch ${name} on ${str(p.platform) === "meta" ? "Meta" : "Google"}`,
        reach: start && end ? `Runs ${formatDate(start, { timeZone: ctx.tz })} to ${formatDate(end, { timeZone: ctx.tz })}` : null,
        note: "Spend goes on your own ad account, and never past the limit you set.",
        preview: creatives.length
          ? {
              type: "ad",
              platform,
              url: str(p.landing_url),
              ads: creatives.slice(0, 3).map((c) => ({
                headline: c.headlines?.find((h) => h?.trim()) ?? "",
                description: c.descriptions?.find((d) => d?.trim()) ?? "",
                text: c.primaryTexts?.find((t) => t?.trim()) ?? null,
                image: typeof c.imageUrl === "string" && /^https:\/\//.test(c.imageUrl) ? c.imageUrl : null,
              })),
            }
          : null,
      };
    }
    case "ads.budget": {
      const currency = str(p.currency);
      const items: { label: string; value: string }[] = [];
      if (currency && num(p.daily_budget_minor) !== null && num(p.previous_daily_budget_minor) !== null)
        items.push({ label: "A day", value: `${formatMoney(num(p.previous_daily_budget_minor)!, currency)} to ${formatMoney(num(p.daily_budget_minor)!, currency)}` });
      if (currency && num(p.lifetime_cap_minor) !== null && num(p.previous_lifetime_cap_minor) !== null)
        items.push({ label: "In total", value: `${formatMoney(num(p.previous_lifetime_cap_minor)!, currency)} to ${formatMoney(num(p.lifetime_cap_minor)!, currency)}` });
      return { headline: `Raise the budget for ${name}`, reach: null, note: null, preview: items.length ? { type: "facts", items } : null };
    }
    case "experiment.start": {
      const variations = (Array.isArray(p.variations) ? p.variations : []) as { key?: string; name?: string; label?: string }[];
      const names = variations.map((v) => v.name ?? v.label ?? v.key ?? "").filter(Boolean);
      const items: { label: string; value: string }[] = [];
      if (names.length) items.push({ label: "Versions", value: list(names) });
      if (str(p.metric)) items.push({ label: "Measures", value: str(p.metric)! });
      if (num(p.planned_days)) items.push({ label: "Runs for", value: plural(num(p.planned_days)!, "day") });
      if (summary) items.push({ label: "The idea", value: summary });
      return {
        headline: `Start ${name}${names.length ? `: ${plural(names.length, "version")}` : ""}`,
        reach: names.length ? `Visitors split between ${plural(names.length, "version")}` : null,
        note: null,
        preview: items.length ? { type: "facts", items } : null,
      };
    }
    default:
      return { headline: a.title, reach: null, note: summary, preview: null };
  }
}

/** The preview type a card would have, for grouping. */
export const previewKind = (p: ApprovalPreview | null) => p?.type ?? "none";

/**
 * Cards for these approvals. Waiting ones get their full preview (one round
 * of reads for all of them); decided ones are collapsed and need no reads.
 */
export async function loadApprovalCards(
  supabase: Supabase,
  ws: { id: string; name: string; slug: string },
  rows: ApprovalRow[],
  view: { tz: string | undefined; people: Map<string, Person>; me?: string | null },
): Promise<ApprovalCards> {
  const pending = rows.filter((r) => r.status === "pending");
  const ids = (kind: string, key: string) => [...new Set(pending.filter((a) => a.kind === kind).map((a) => str(a.payload?.[key])).filter((v): v is string => !!v))];
  const journeyIds = ids("journey.activate", "journey_id");
  const batchIds = ids("outreach.email", "batch_id");
  const pageIds = ids("page.publish", "page_id");
  const none = Promise.resolve({ data: [] as never[], error: null });

  const [journeys, items, pages, ...enrolled] = await Promise.all([
    journeyIds.length
      ? supabase.from("journeys").select("id, name, link_url, from_name, journey_steps(position, subject, body, wait_hours)").eq("workspace_id", ws.id).in("id", journeyIds)
      : none,
    batchIds.length
      ? supabase.from("outreach_items").select("id, batch_id, email, vars, message, send_after, pending_approval").eq("workspace_id", ws.id).in("batch_id", batchIds).order("created_at").limit(600)
      : none,
    pageIds.length ? supabase.from("landing_pages").select("id, title, slug").eq("workspace_id", ws.id).in("id", pageIds) : none,
    // Who each journey reaches (its active people) and one of them for the preview, in one query each.
    ...journeyIds.map((id) =>
      supabase.from("journey_enrollments").select("contacts(full_name, email)", { count: "exact" }).eq("journey_id", id).eq("state", "active").order("created_at").limit(1),
    ),
  ]);

  const journeyBy = new Map<string, JourneyBits>();
  mustRows(journeys as { data: unknown[] | null; error: null }, "the journeys waiting for approval").forEach((raw) => {
    const j = raw as { id: string; name: string; link_url: string | null; from_name: string | null; journey_steps: { position: number; subject: string | null; body: string; wait_hours: number }[] | null };
    const i = journeyIds.indexOf(j.id);
    const e = enrolled[i] as { data: { contacts: { full_name: string | null; email: string | null } | null }[] | null; count: number | null } | undefined;
    journeyBy.set(j.id, {
      name: j.name,
      link: j.link_url,
      business: j.from_name?.trim() || ws.name,
      steps: [...(j.journey_steps ?? [])].sort((a, b) => a.position - b.position),
      people: e?.count ?? 0,
      sample: e?.data?.[0]?.contacts ?? null,
    });
  });
  const itemsBy = new Map<string, OutreachItem[]>();
  for (const it of mustRows(items as { data: OutreachItem[] | null; error: null }, "the outreach emails")) itemsBy.set(it.batch_id, [...(itemsBy.get(it.batch_id) ?? []), it]);
  const pageBy = new Map(mustRows(pages as { data: { id: string; title: string; slug: string }[] | null; error: null }, "the pages waiting").map((pg) => [pg.id, pg]));

  const who = (id: string | null) => (id ? (id === view.me ? "you" : personName(view.people.get(id))) : null);
  const when = (iso: string) => formatDateTime(iso, { timeZone: view.tz });
  const outreach = new Map<string, OutreachPerson[]>();

  const cards = rows.map((a): ApprovalCardData => {
    const src = sourceOf(ws.slug, a);
    const base: Omit<ApprovalCardData, "headline" | "reach" | "preview" | "note"> = {
      id: a.id,
      kind: a.kind,
      typeLabel: typeLabel(a.kind),
      approveLabel: approveLabel(a.kind),
      status: a.status,
      asked: who(a.requested_by) ? `Asked by ${who(a.requested_by)}, ${when(a.created_at)}` : `Asked ${when(a.created_at)}`,
      decided: a.status === "pending" ? null : [who(a.decided_by), a.decided_at ? when(a.decided_at) : null].filter(Boolean).join(", ") || null,
      cost: a.status === "pending" ? costOf(a) : null,
      source: src ? { href: src.href, label: src.label } : null,
      editHref: src?.edit ?? null,
    };
    if (a.status !== "pending") return { ...base, headline: a.title, reach: null, preview: null, note: null };
    const p = a.payload ?? {};
    const batch = str(p.batch_id);
    // A request for changes covers only the people waiting; a first request covers everyone.
    const batchItems = batch ? (itemsBy.get(batch) ?? []).filter((i) => (p.revision === true ? i.pending_approval === true : !i.pending_approval)) : undefined;
    const d = describe(a, {
      slug: ws.slug,
      tz: view.tz,
      journey: journeyBy.get(str(p.journey_id) ?? ""),
      outreach: batchItems,
      page: pageBy.get(str(p.page_id) ?? ""),
    });
    if (a.kind === "outreach.email" && batch) {
      const steps = (Array.isArray(p.steps) ? p.steps : []) as OutreachStep[];
      const footer = { senderName: str(p.sender_name) ?? "", postalAddress: str(p.postal_address) ?? "" };
      outreach.set(
        a.id,
        (batchItems ?? []).map((i) => {
          const own = !!i.message;
          const mail = composeEmails(itemSteps(steps, i.message), i.vars ?? {}, footer);
          const subject = "missing" in mail ? (i.message?.subject ?? steps[0]?.subject ?? "") : mail.subject;
          const body = own ? (i.message?.body ?? "") : "missing" in mail ? (steps[0]?.body ?? "") : (mail.bodies[0] ?? "").split("\n\n--\n")[0]!;
          return { id: i.id, name: i.vars?.full_name ?? i.email, email: i.email, company: i.vars?.company ?? null, subject, body, own, sendAfter: i.send_after };
        }),
      );
    }
    return { ...base, ...d };
  });
  return { cards, outreach };
}
