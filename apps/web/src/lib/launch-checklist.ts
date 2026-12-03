// A campaign's pre-launch checklist (docs/ux-audit-1.5.md section 4, idea 6): what has to be right before anything
// goes out, each with what's wrong and the one place that fixes it, ending in a test send to yourself and the
// approval. Nothing here changes a campaign: the checks read what the campaign, its mailboxes, their domains and the
// business profile already say, and the database checks the same things again when the campaign is sent for approval.

import { FREE_MAIL_DOMAINS } from "@climbos/leads/clean";
import { renderEmail, resolveSettings, type CampaignSettings, type CampaignStep } from "@climbos/outreach";
import type { OutreachVars, PersonalMessage } from "@climbos/leads/outreach";

export type LaunchState = "done" | "todo" | "warn";

export type LaunchItem = {
  key: "emails" | "people" | "mailbox" | "domain" | "schedule" | "address" | "preview" | "test" | "approval";
  title: string;
  /** What's wrong, or what's right, in one line. */
  detail: string;
  state: LaunchState;
  href?: string;
  action?: string;
};

export type DomainCheck = { key: string; status: "pass" | "warn" | "fail" };

export type LaunchFacts = {
  status: "draft" | "pending" | "approved" | "sending" | "done" | "cancelled";
  steps: CampaignStep[];
  /** stepsProblem() for the steps (null when they can be sent). */
  stepsProblem: string | null;
  settings: CampaignSettings;
  people: number;
  /** The first people in the campaign, to check every merge field the emails use is filled in for them. */
  sample: { id: string; email: string; vars: OutreachVars | null; message: PersonalMessage | null }[];
  /** Sending mailboxes this campaign can use: the ones it chose, or every sending mailbox while it chose none. */
  mailboxes: { address: string; status: string }[];
  /** The latest checks of the domains those mailboxes send from. */
  domains: { domain: string; checks: DomainCheck[] | null; checked_at: string | null }[];
  sender: { sender_name: string | null; postal_address: string | null; time_zone: string | null };
  /** The latest test send to yourself, if any. */
  test: { status: "queued" | "running" | "done" | "failed"; error: string | null; result: { sent_to?: string; message?: string } | null } | null;
};

const DAY = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const clock = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

/** "Mon–Fri", "Mon, Wed, Fri" or "Every day". */
export function daysLabel(days: readonly number[]): string {
  const d = [...new Set(days)].filter((x) => x >= 1 && x <= 7).sort((a, b) => a - b);
  if (d.length === 7) return "Every day";
  if (!d.length) return "No days";
  const run = d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1]! + 1);
  return run ? `${DAY[d[0]!]}–${DAY[d[d.length - 1]!]}` : d.map((x) => DAY[x]).join(", ");
}

/** People in the sample with a merge field the emails use but their details don't have, and which fields. */
export function missingFields(f: Pick<LaunchFacts, "steps" | "sample" | "sender">): { people: number; fields: string[] } {
  const footer = { senderName: f.sender.sender_name || "Your name", postalAddress: f.sender.postal_address || "Your postal address" };
  const fields = new Set<string>();
  let people = 0;
  for (const p of f.sample) {
    let short = false;
    for (let step = 0; step < f.steps.length; step++) {
      const r = renderEmail({ steps: f.steps, message: p.message, step, variant: "A", vars: p.vars ?? {}, footer, seed: p.id, unsubscribeUrl: "https://climbos.app/u/preview" });
      if ("missing" in r) {
        short = true;
        for (const m of r.missing) fields.add(m);
      }
    }
    if (short) people++;
  }
  return { people, fields: [...fields] };
}

const isFree = (domain: string) => FREE_MAIL_DOMAINS.has(domain.toLowerCase());

/** The checklist, in the order to work through it. */
export function launchChecklist(slug: string, id: string, f: LaunchFacts): LaunchItem[] {
  const root = `/app/${slug}`;
  const base = `${root}/outreach/campaigns/${id}`;
  const n = (x: number, one: string, many: string) => `${x.toLocaleString("en-GB")} ${x === 1 ? one : many}`;
  const items: LaunchItem[] = [];

  items.push(
    f.stepsProblem
      ? { key: "emails", title: "Write the emails", detail: f.stepsProblem, state: "todo", href: `${base}/sequence`, action: "Open Sequence" }
      : { key: "emails", title: "Write the emails", detail: `${n(f.steps.length, "email", "emails")} written.`, state: "done" },
  );

  items.push(
    f.people > 0
      ? { key: "people", title: "Add people", detail: `${n(f.people, "person", "people")} in this campaign.`, state: "done" }
      : { key: "people", title: "Add people", detail: "No one is in this campaign yet.", state: "todo", href: `${base}/people`, action: "Add people" },
  );

  const active = f.mailboxes.filter((m) => m.status === "active");
  const paused = f.mailboxes.filter((m) => m.status === "paused");
  items.push(
    active.length
      ? {
          key: "mailbox",
          title: "Mailbox to send from",
          detail: `Sends from ${active.length <= 2 ? active.map((m) => m.address).join(" and ") : `${active[0]!.address} and ${active.length - 1} more`}${paused.length ? `. ${n(paused.length, "mailbox is", "mailboxes are")} paused.` : "."}`,
          state: paused.length ? "warn" : "done",
          ...(paused.length ? { href: `${root}/outreach/mailboxes`, action: "Open Mailboxes" } : {}),
        }
      : {
          key: "mailbox",
          title: "Mailbox to send from",
          detail: paused.length ? `${paused[0]!.address} is paused. Resume it, or connect another.` : "No mailbox is connected for sending yet.",
          state: "todo",
          href: `${root}/outreach/mailboxes`,
          action: paused.length ? "Open Mailboxes" : "Connect a mailbox",
        },
  );

  // Domain records: only the domains the team owns (the big free-mail providers keep their own).
  const own = [...new Set(active.map((m) => m.address.split("@")[1]?.toLowerCase() ?? "").filter((d) => d && !isFree(d)))];
  if (active.length) {
    const unchecked = own.filter((d) => !f.domains.find((x) => x.domain === d)?.checked_at);
    const records = (d: string) => (f.domains.find((x) => x.domain === d)?.checks ?? []).filter((c) => ["spf", "dkim", "dmarc"].includes(c.key));
    const failing = own.filter((d) => records(d).some((c) => c.status === "fail"));
    const weak = own.filter((d) => records(d).some((c) => c.status === "warn"));
    const deliverability = `${root}/outreach/deliverability`;
    if (!own.length) items.push({ key: "domain", title: "Domain records", detail: "Your mailbox's provider keeps these records for you.", state: "done" });
    else if (failing.length) items.push({ key: "domain", title: "Domain records", detail: `${failing.join(", ")}: a record mail servers look for is missing or wrong, so emails may land in spam.`, state: "todo", href: deliverability, action: "See how to fix it" });
    else if (unchecked.length) items.push({ key: "domain", title: "Domain records", detail: `${unchecked.join(", ")} hasn't been checked yet.`, state: "warn", href: deliverability, action: "Check domains" });
    else if (weak.length) items.push({ key: "domain", title: "Domain records", detail: `${weak.join(", ")}: the records work, with something worth tightening.`, state: "warn", href: deliverability, action: "See details" });
    else items.push({ key: "domain", title: "Domain records", detail: `SPF, DKIM and DMARC pass for ${own.join(", ")}.`, state: "done" });
  }

  const s = resolveSettings(f.settings, f.sender.time_zone);
  const w = s.window;
  const zone = w.timeZone ?? null;
  const when = `${daysLabel(w.days)}, ${clock(w.startMinute)}–${clock(w.endMinute)}`;
  items.push(
    !w.days.length
      ? { key: "schedule", title: "Schedule and time zone", detail: "No sending days are chosen.", state: "todo", href: `${base}/schedule`, action: "Open Schedule" }
      : !zone
        ? { key: "schedule", title: "Schedule and time zone", detail: `${when}, but with no time zone to count the hours in.`, state: "warn", href: `${base}/schedule`, action: "Set a time zone" }
        : { key: "schedule", title: "Schedule and time zone", detail: `${when}, ${w.recipientTime ? `in each person's own time zone when known, else ${zone}` : zone}.`, state: "done" },
  );

  items.push(
    f.sender.postal_address?.trim()
      ? { key: "address", title: "Postal address", detail: "Every email ends with it, as the law asks.", state: "done" }
      : { key: "address", title: "Postal address", detail: "The law asks for one in every outreach email.", state: "todo", href: `${root}/settings/business`, action: "Add it in Business profile" },
  );

  if (f.people > 0 && !f.stepsProblem) {
    const miss = missingFields(f);
    items.push(
      miss.people
        ? {
            key: "preview",
            title: "Preview with real people",
            detail: `${n(miss.people, "person has", "people have")} no ${miss.fields.join(", ")}, which the emails use. They'd be skipped.`,
            state: "warn",
            href: `${base}/sequence`,
            action: "Preview on Sequence",
          }
        : { key: "preview", title: "Preview with real people", detail: `Every merge field is filled in for the first ${n(f.sample.length, "person", "people")}.`, state: "done", href: `${base}/sequence`, action: "Preview on Sequence" },
    );
  }

  const t = f.test;
  items.push(
    t?.status === "done"
      ? { key: "test", title: "Send a test to yourself", detail: t.result?.message ?? "Sent. Check your inbox.", state: "done" }
      : t?.status === "failed"
        ? { key: "test", title: "Send a test to yourself", detail: `The last test wasn't sent: ${t.error ?? "something went wrong"}`, state: "warn" }
        : { key: "test", title: "Send a test to yourself", detail: "The first email, written for the first person, goes to your own address only.", state: "todo" },
  );

  items.push(
    f.status === "draft"
      ? { key: "approval", title: "Approval", detail: "Send it for approval at the top of the page. Nothing goes out until an Owner or Admin approves it.", state: "todo" }
      : f.status === "pending"
        ? { key: "approval", title: "Approval", detail: "Waiting for an Owner or Admin to approve it.", state: "warn" }
        : { key: "approval", title: "Approval", detail: "Approved. Emails go out in the sending hours.", state: "done" },
  );
  return items;
}
