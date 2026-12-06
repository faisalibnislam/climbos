import type { Metadata } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Pill, PageBody, Section, Stat, StatGrid } from "@/components/ui";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { formatDate } from "@/lib/format";
import { PageHeader, PageSkeleton } from "../../page-header";
import { CommissionForm, LinkForm } from "./forms";
import { COMMISSION_LABEL, KIND_LABEL, STAGE_LABEL, label } from "../labels";

export const metadata: Metadata = { title: "Partner" };

type Props = {
  params: Promise<{ slug: string; id: string }>;
  /** False in the Mac app: its address is this Mac's, so a link built from it opens nowhere for anyone else. */
  publicLinks?: boolean;
};

export default function PartnerPage({ params, publicLinks = true }: Props) {
  return (
    <Suspense fallback={<PageSkeleton tiles={4} />}>
      <PartnerContent params={params} publicLinks={publicLinks} />
    </Suspense>
  );
}

const UUID = /^[0-9a-f-]{36}$/i;
const money = (c: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 2 }).format(c / 100);
const stageTone = { prospect: "neutral", contacted: "info", negotiating: "warn", active: "good", paused: "neutral", ended: "neutral" } as const;
// The newest links and ledger lines; the totals above them come from the database and count every row.
const SHOWN = 200;

type Totals = { partner_id: string; clicks: number; earned_cents: number; paid_cents: number; balance_cents: number };

async function PartnerContent({ params, publicLinks }: Required<Props>) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws || !UUID.test(id)) notFound();
  const supabase = await createClient();
  const [partnerRes, linksRes, ledgerRes, totalsRes, h] = await Promise.all([
    supabase.from("partners").select("id, name, kind, stage, commission_rate").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("tracked_links").select("id, code, destination, clicks, discount_code").eq("partner_id", id).eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(SHOWN),
    supabase.from("commissions").select("id, amount_cents, kind, reference, created_at").eq("partner_id", id).eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(SHOWN),
    supabase.rpc("partner_totals", { ws: ws.id }),
    headers(),
  ]);
  const p = must(partnerRes, "this partner", null);
  if (!p) notFound();
  const links = mustRows(linksRes, "tracked links");
  const ledger = mustRows(ledgerRes, "the commission ledger");
  const t = (must(totalsRes, "partner totals", []) as Totals[]).find((x) => x.partner_id === id);
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const canEdit = ws.role !== "viewer";

  return (
    <>
      <PageHeader
        breadcrumb={[{ label: "Partners", href: `/app/${slug}/partners` }]}
        title={p.name}
        tags={<Pill tone={stageTone[p.stage as keyof typeof stageTone] ?? "neutral"}>{label(STAGE_LABEL, p.stage)}</Pill>}
        description={`${label(KIND_LABEL, p.kind)}${p.commission_rate != null ? `, ${p.commission_rate}% commission` : ""}`}
      />
      <PageBody width="dashboard">
        <StatGrid count={4}>
          <Stat label="Clicks" value={Number(t?.clicks ?? 0).toLocaleString("en-GB")} />
          <Stat label="Earned" value={money(Number(t?.earned_cents ?? 0))} />
          <Stat label="Paid" value={money(Number(t?.paid_cents ?? 0))} />
          <Stat label="You owe" value={money(Number(t?.balance_cents ?? 0))} />
        </StatGrid>
        <div className="grid items-start gap-section lg:grid-cols-2">
          <Section
            card
            flush
            title="Tracked links"
            description={publicLinks ? "Each link counts its clicks." : "Links can't be shared yet: climbOS needs a public address to count their clicks."}
          >
            <ul className="flex flex-col border-t border-line">
              {links.map((l) => (
                <li key={l.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0">
                  <div className="flex min-w-0 flex-1 flex-col">
                    {publicLinks ? (
                      <p className="truncate font-mono text-code">
                        {origin}/l/{l.code}
                      </p>
                    ) : null}
                    <p className="truncate text-meta text-fg-2">
                      Opens {l.destination.replace(/^https?:\/\//, "")}
                      {l.discount_code ? `, code ${l.discount_code}` : ""}
                    </p>
                  </div>
                  <span className="tnum shrink-0 text-ui">
                    <span className="font-medium">{Number(l.clicks).toLocaleString("en-GB")}</span> <span className="text-fg-2">clicks</span>
                  </span>
                </li>
              ))}
              {!links.length ? <li className="px-4 py-6 text-center text-ui text-fg-2">No links yet. Create one below and share it with them.</li> : null}
            </ul>
            {canEdit ? (
              <div className="border-t border-line p-4">
                <LinkForm slug={slug} partnerId={p.id} />
              </div>
            ) : null}
          </Section>
          <Section card flush title="Commission ledger" description="You pay partners yourself. Record each payment here so the balance stays right.">
            <ul className="flex flex-col border-t border-line">
              {ledger.map((c) => (
                <li key={c.id} className="flex items-center gap-3 border-b border-line px-4 py-3 text-ui last:border-0">
                  <span className="tnum w-24 shrink-0 text-meta text-fg-2">{formatDate(c.created_at)}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {label(COMMISSION_LABEL, c.kind)}
                    {c.reference ? <span className="text-fg-2">, {c.reference}</span> : null}
                  </span>
                  <span className={`tnum shrink-0 font-medium ${Number(c.amount_cents) < 0 ? "text-fg-2" : "text-sage"}`}>{money(Number(c.amount_cents))}</span>
                </li>
              ))}
              {!ledger.length ? <li className="px-4 py-6 text-center text-ui text-fg-2">Nothing recorded yet.</li> : null}
            </ul>
            {canEdit ? (
              <div className="border-t border-line p-4">
                <CommissionForm slug={slug} partnerId={p.id} />
              </div>
            ) : null}
          </Section>
        </div>
      </PageBody>
    </>
  );
}
