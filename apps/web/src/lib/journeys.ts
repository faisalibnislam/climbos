// Shared journey helpers: map database rows to @climbos/messaging types,
// check who a journey can reach, and build previews.
import { eligibility, render, type Contact, type Journey, type Step } from "@climbos/messaging";

import type { JourneyKind } from "./journey-templates";

export type { JourneyKind } from "./journey-templates";
export { TEMPLATE_CHOICES } from "./journey-templates";

export type JourneyRow = {
  id: string;
  workspace_id: string;
  name: string;
  kind: JourneyKind;
  channel: "email" | "sms" | "whatsapp";
  status: "draft" | "active" | "paused";
  quiet_start: number | null;
  quiet_end: number | null;
  timezone: string;
  from_name: string | null;
  reply_to: string | null;
  postal_address: string | null;
  link_url: string | null;
  activation_approval_id: string | null;
  paused_reason: string | null;
};

export type StepRow = {
  id: string;
  position: number;
  wait_hours: number;
  subject: string | null;
  body: string;
  condition: "always" | "not_purchased" | "not_opened";
};

export type ContactRow = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  consent: Contact["consent"];
  kind: Contact["kind"];
  unsubscribed_at: string | null;
  companies?: { country: string | null } | null;
};

export function journeyFromRows(j: JourneyRow, steps: StepRow[], business: string) {
  const ordered = [...steps].sort((a, b) => a.position - b.position);
  return {
    id: j.id,
    kind: j.kind,
    name: j.name,
    steps: ordered.map(
      (s): Step => ({
        id: s.id,
        waitHours: s.wait_hours,
        channel: j.channel,
        subject: s.subject ?? undefined,
        body: s.body,
        condition: s.condition,
      }),
    ),
    quietHours: j.quiet_start !== null && j.quiet_end !== null ? { start: j.quiet_start, end: j.quiet_end, tz: j.timezone } : undefined,
    workspaceId: j.workspace_id,
    status: j.status,
    channel: j.channel,
    business: j.from_name?.trim() || business,
    fromName: j.from_name,
    replyTo: j.reply_to,
    postalAddress: j.postal_address,
    linkUrl: j.link_url,
  };
}

export function contactFromRow(c: ContactRow): Contact {
  return {
    id: c.id,
    email: c.email,
    phone: c.phone,
    firstName: c.full_name?.trim().split(/\s+/)[0] ?? null,
    consent: c.consent,
    kind: c.kind,
    country: c.companies?.country ?? null,
    unsubscribed: c.unsubscribed_at !== null,
  };
}

/** True when an email or its domain is on the suppression list. */
export function isSuppressed(email: string | null, suppressions: Set<string>): boolean {
  if (!email) return false;
  const e = email.trim().toLowerCase();
  return suppressions.has(e) || suppressions.has(e.split("@")[1] ?? "");
}

/** Who a journey can reach out of these contacts, and why the others are blocked. */
export function audience(
  contacts: ContactRow[],
  channel: Journey["steps"][number]["channel"],
  suppressions: Set<string>,
  alreadyEnrolled: Set<string> = new Set(),
) {
  const eligible: string[] = [];
  const blocked = new Map<string, number>();
  let enrolled = 0;
  for (const c of contacts) {
    if (alreadyEnrolled.has(c.id)) {
      enrolled++;
      continue;
    }
    const r = eligibility(contactFromRow(c), channel, { suppressed: isSuppressed(c.email, suppressions) });
    if (r.ok) eligible.push(c.id);
    else blocked.set(r.reason, (blocked.get(r.reason) ?? 0) + 1);
  }
  return {
    eligible,
    enrolled,
    blocked: [...blocked.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  };
}

export type PeopleFilter = { q: string; consent: string; kind: string };

export function filterPeople(contacts: ContactRow[], f: PeopleFilter): ContactRow[] {
  const q = f.q.trim().toLowerCase();
  return contacts.filter(
    (c) =>
      (!f.consent || c.consent === f.consent) &&
      (!f.kind || c.kind === f.kind) &&
      (!q || `${c.full_name ?? ""} ${c.email ?? ""}`.toLowerCase().includes(q)),
  );
}

/** Steps that use {{link}} need the journey's link set. */
export function needsLink(steps: { body: string; subject?: string | null }[]): boolean {
  return steps.some((s) => /\{\{\s*link\s*\}\}/.test(`${s.subject ?? ""} ${s.body}`));
}

/** Renders a step for a sample contact, or returns why it can't be rendered yet. */
export function preview(
  step: Step,
  vars: { business: string; address: string | null; link: string | null; firstName?: string; appUrl: string },
): { ok: true; subject?: string; text: string; html?: string } | { ok: false; error: string } {
  try {
    const out = render(step, {
      firstName: vars.firstName ?? "Sam",
      business: vars.business,
      address: vars.address?.trim() || "",
      unsubscribeUrl: `${vars.appUrl.replace(/\/+$/, "")}/u/preview`,
      ...(vars.link ? { link: vars.link } : {}),
    });
    return { ok: true, ...out };
  } catch (err) {
    const m = err instanceof Error ? err.message : "This step can't be shown yet.";
    return { ok: false, error: friendly(m) };
  }
}

function friendly(m: string): string {
  if (m.includes("{{address}}")) return "Add your postal address in the settings: every marketing email has to show it.";
  if (m.includes("{{link}}")) return "This step uses {{link}}. Add the link in the settings.";
  if (m.includes("no subject")) return "Add a subject line.";
  return m;
}

export function waitLabel(hours: number): string {
  if (hours === 0) return "Straight away";
  if (hours % 24 === 0) return `${hours / 24} ${hours === 24 ? "day" : "days"} later`;
  return `${hours} ${hours === 1 ? "hour" : "hours"} later`;
}
