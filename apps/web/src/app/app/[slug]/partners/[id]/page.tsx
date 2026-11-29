import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { CommissionForm, LinkForm } from "./forms";
import { COMMISSION_LABEL, KIND_LABEL, STAGE_LABEL, label } from "../labels";

export const metadata: Metadata = { title: "Partner" };

export default function PartnerPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PartnerContent params={params} />
    </Suspense>
  );
}

const money = (c: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 2 }).format(c / 100);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

async function PartnerContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: p }, { data: links }, { data: ledger }] = await Promise.all([
    supabase.from("partners").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("tracked_links").select("id, code, destination, label, clicks, discount_code").eq("partner_id", id).order("created_at", { ascending: false }),
    supabase.from("commissions").select("id, amount_cents, kind, reference, note, created_at").eq("partner_id", id).order("created_at", { ascending: false }),
  ]);
  if (!p) notFound();
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const owed = (ledger ?? []).reduce((n, c) => n + Number(c.amount_cents), 0);
  const canEdit = ws.role !== "viewer";

  return (
    <div className="flex flex-col gap-6 p-6">
      <div>
        <Link href={`/app/${slug}/partners`} className="text-xs text-fg-3 hover:text-fg">Creators and partners /</Link>
        <h1 className="text-xl tracking-tight">{p.name}</h1>
        <p className="text-[13px] text-fg-2">{label(KIND_LABEL, p.kind)}{p.commission_rate != null ? ` · ${p.commission_rate}% commission` : ""} · {label(STAGE_LABEL, p.stage)}</p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Tracked links</p>
          <ul>
            {(links ?? []).map((l) => (
              <li key={l.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-0 hover:bg-hover">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs">{origin}/l/{l.code}</p>
                  <p className="truncate text-xs text-fg-3">→ {l.destination}{l.discount_code ? ` · code ${l.discount_code}` : ""}</p>
                </div>
                <span className="figure text-[15px]">{l.clicks}</span>
                <span className="text-xs text-fg-3">clicks</span>
              </li>
            ))}
            {!links?.length ? <li className="px-4 py-6 text-center text-[13px] text-fg-3">No links yet.</li> : null}
          </ul>
          {canEdit ? <div className="border-t border-line p-4"><LinkForm slug={slug} partnerId={p.id} /></div> : null}
        </Card>
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <p className="text-xs font-medium text-fg-2">Commission ledger</p>
            <p className="text-xs text-fg-3">Owed <span className="figure text-[13px] text-fg">{money(owed)}</span></p>
          </div>
          <ul>
            {(ledger ?? []).map((c) => (
              <li key={c.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-[13px] last:border-0 hover:bg-hover">
                <span className="w-14 text-xs text-fg-3">{day(c.created_at)}</span>
                <span className="flex-1">{label(COMMISSION_LABEL, c.kind)}{c.reference ? <span className="text-fg-3"> · {c.reference}</span> : null}</span>
                <span className={`figure ${Number(c.amount_cents) < 0 ? "text-fg-2" : "text-sage"}`}>{money(Number(c.amount_cents))}</span>
              </li>
            ))}
            {!ledger?.length ? <li className="px-4 py-6 text-center text-[13px] text-fg-3">Nothing recorded yet.</li> : null}
          </ul>
          {canEdit ? <div className="border-t border-line p-4"><CommissionForm slug={slug} partnerId={p.id} /></div> : null}
        </Card>
      </div>
      <p className="text-xs text-fg-3">climbOS records what you owe. You pay partners yourself; record each payment here so the balance stays right.</p>
    </div>
  );
}
