// Shared journey helpers: map database rows to @climbos/messaging types,
// check who a journey can reach, and build previews.
import { eligibility, render, type Contact, type Journey, type Step } from "@climbos/messaging";

export type { JourneyKind } from "./journey-templates";
export { TEMPLATE_CHOICES } from "./journey-templates";

export type { JourneyRow, StepRow } from "@climbos/journeys";
export { journeyFromRows } from "@climbos/journeys";

export type ContactRow = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  consent: Contact["consent"];
  kind: Contact["kind"];
  unsubscribed_at: string | null;
  /** Channels opted in to marketing (per-channel consent records); null for older contacts. */
  marketing_channels?: Contact["marketingChannels"];
  companies?: { country: string | null } | null;
};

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
    marketingChannels: c.marketing_channels ?? null,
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
  if (m.includes("{{address}}")) return "Add your postal address in the business profile: every marketing email has to show it.";
  if (m.includes("{{link}}")) return "This step uses your link. Add the link in the settings above.";
  if (m.includes("no subject")) return "Add a subject line.";
  return m;
}

export function waitLabel(hours: number): string {
  if (hours === 0) return "Straight away";
  if (hours % 24 === 0) return `${hours / 24} ${hours === 24 ? "day" : "days"} later`;
  return `${hours} ${hours === 1 ? "hour" : "hours"} later`;
}
