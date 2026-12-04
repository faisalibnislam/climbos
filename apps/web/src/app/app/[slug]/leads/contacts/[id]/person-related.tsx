// The person page's Related card: their company, the lists they're on (lists of people) and the lists their company
// is on, the campaigns they're in with where they got to, their deals and the opportunities they're the
// decision-maker for.

import Link from "next/link";
import type { createClient } from "@/lib/supabase/server";
import { mustRows } from "@/lib/must";

type Db = Awaited<ReturnType<typeof createClient>>;

export type PersonRelatedData = {
  /** Lists of people they're on (`own`), then lists of companies their company is on. */
  lists: { id: string; name: string; own?: boolean }[];
  campaigns: { id: string; name: string; status: string }[];
  deals: { id: string; title: string; stage: string }[];
  opportunities: { id: string; problem: string; status: string }[];
};

export async function loadPersonRelated(db: Db, workspaceId: string, contactId: string): Promise<PersonRelatedData> {
  const person = await db.from("contacts").select("company_id").eq("workspace_id", workspaceId).eq("id", contactId).maybeSingle();
  const companyId = (person.data?.company_id as string | null) ?? null;
  const [own, lists, items, deals, opps] = await Promise.all([
    db.from("lead_list_people").select("lead_lists(id, name)").eq("workspace_id", workspaceId).eq("contact_id", contactId).limit(30),
    companyId ? db.from("lead_list_members").select("lead_lists(id, name)").eq("workspace_id", workspaceId).eq("company_id", companyId).limit(30) : Promise.resolve({ data: [], error: null }),
    db.from("outreach_items").select("status, outreach_batches(id, name)").eq("workspace_id", workspaceId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(30),
    db.from("deals").select("id, title, stage").eq("workspace_id", workspaceId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(30),
    db.from("opportunities").select("id, problem, status").eq("workspace_id", workspaceId).eq("contact_id", contactId).order("last_updated_at", { ascending: false }).limit(30),
  ]);
  type ListRow = { lead_lists: { id: string; name: string } | null };
  type ItemRow = { status: string; outreach_batches: { id: string; name: string } | null };
  return {
    lists: [
      ...mustRows(own as unknown as { data: ListRow[] | null; error: null }, "the person's lists").flatMap((r) => (r.lead_lists ? [{ ...r.lead_lists, own: true }] : [])),
      ...mustRows(lists as { data: ListRow[] | null; error: null }, "their company's lists").flatMap((r) => (r.lead_lists ? [r.lead_lists] : [])),
    ],
    campaigns: mustRows(items as unknown as { data: ItemRow[] | null; error: null }, "the person's campaigns").flatMap((r) => (r.outreach_batches ? [{ ...r.outreach_batches, status: r.status }] : [])),
    deals: mustRows(deals, "the person's deals") as PersonRelatedData["deals"],
    opportunities: mustRows(opps, "the person's opportunities") as PersonRelatedData["opportunities"],
  };
}

const ITEM_STATUS: Record<string, string> = {
  queued: "Waiting",
  pushed: "Queued to send",
  emailed: "Emailed",
  replied: "Replied",
  opted_out: "Opted out",
  bounced: "Bounced",
  finished: "Finished",
  stopped: "Stopped",
  skipped: "Skipped",
};
const STAGE: Record<string, string> = { lead: "Lead", qualified: "Qualified", booked: "Meeting booked", won: "Won", lost: "Lost" };
const OPP: Record<string, string> = { new: "New", saved: "Saved", reviewed: "Reviewed", dismissed: "Dismissed", won: "Won", lost: "Lost" };

function Group({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-meta font-medium text-fg-2">{title}</h3>
      {children.length ? <ul className="flex flex-col gap-1 text-ui">{children}</ul> : <p className="text-ui text-fg-3">{empty}</p>}
    </div>
  );
}

function Row({ href, label, note }: { href: string; label: string; note?: string }) {
  return (
    <li className="flex min-w-0 items-baseline justify-between gap-3">
      <Link href={href} className="min-w-0 truncate text-sage hover:underline">
        {label}
      </Link>
      {note ? <span className="shrink-0 text-meta text-fg-2">{note}</span> : null}
    </li>
  );
}

export function PersonRelated({ slug, companyId, companyName, related }: { slug: string; companyId: string | null; companyName: string | null; related: PersonRelatedData }) {
  const base = `/app/${slug}`;
  return (
    <div className="flex flex-col gap-4">
      <Group title="Company" empty="No company. Edit the person to pick one.">
        {companyId && companyName ? [<Row key="c" href={`${base}/leads/companies/${companyId}`} label={companyName} />] : []}
      </Group>
      <Group title="Lists" empty="Not on a list yet.">
        {related.lists.map((l) =>
          l.own ? (
            <Row key={l.id} href={`${base}/leads/contacts?list=${l.id}`} label={l.name} />
          ) : (
            <Row key={l.id} href={`${base}/leads/companies?list=${l.id}`} label={l.name} note="Via their company" />
          ),
        )}
      </Group>
      <Group title="Campaigns" empty="Not in a campaign.">
        {related.campaigns.map((c) => (
          <Row key={c.id} href={`${base}/outreach/campaigns/${c.id}`} label={c.name} note={ITEM_STATUS[c.status] ?? c.status} />
        ))}
      </Group>
      <Group title="Deals" empty="No deals.">
        {related.deals.map((d) => (
          <Row key={d.id} href={`${base}/leads/pipeline/${d.id}`} label={d.title} note={STAGE[d.stage] ?? d.stage} />
        ))}
      </Group>
      <Group title="Opportunities" empty="No opportunities name them.">
        {related.opportunities.map((o) => (
          <Row key={o.id} href={`${base}/leads/opportunities/${o.id}`} label={o.problem} note={OPP[o.status] ?? o.status} />
        ))}
      </Group>
    </div>
  );
}
