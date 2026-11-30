import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { setPartnerStage } from "@/app/partner-actions";
import { Card, EmptyState, Pill, Select } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { AddPartnerForm } from "./add-partner-form";
import { KIND_LABEL, NETWORK_LABEL, STAGE_LABEL, label } from "./labels";

export const metadata: Metadata = { title: "Partners" };

export default function Partners({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PartnersContent params={params} />
    </Suspense>
  );
}

const STAGES = ["prospect", "contacted", "negotiating", "active", "paused", "ended"] as const;
const stageTone = { prospect: "neutral", contacted: "info", negotiating: "warn", active: "good", paused: "neutral", ended: "neutral" } as const;
const money = (c: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(c / 100);

async function PartnersContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: partners }, { data: links }, { data: ledger }] = await Promise.all([
    supabase.from("partners").select("id, name, kind, niche, stage, channels, commission_rate").eq("workspace_id", ws.id).order("created_at", { ascending: false }),
    supabase.from("tracked_links").select("partner_id, clicks").eq("workspace_id", ws.id),
    supabase.from("commissions").select("partner_id, amount_cents, kind").eq("workspace_id", ws.id),
  ]);
  const clicks = new Map<string, number>();
  for (const l of links ?? []) if (l.partner_id) clicks.set(l.partner_id, (clicks.get(l.partner_id) ?? 0) + l.clicks);
  const owed = new Map<string, number>();
  const earned = new Map<string, number>();
  for (const c of ledger ?? []) {
    owed.set(c.partner_id, (owed.get(c.partner_id) ?? 0) + Number(c.amount_cents));
    if (c.kind === "sale" || c.kind === "lead") earned.set(c.partner_id, (earned.get(c.partner_id) ?? 0) + Number(c.amount_cents));
  }
  const canEdit = ws.role !== "viewer";

  return (
    <>
      <PageHeader title="Creators and partners" subtitle="Creators, affiliates and referrers, their tracked links, and what you owe each one." />
      <div className="flex flex-col gap-4 p-6">
        {canEdit ? <AddPartnerForm slug={slug} /> : null}
        {!partners?.length ? (
          <EmptyState icon={<IconUsers />} title="No partners yet" body="Add a creator or affiliate above, give them a tracked link, and climbOS counts the clicks and keeps track of what you owe them." />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-4 py-2 font-medium">Partner</th>
                  <th className="px-4 py-2 font-medium">Stage</th>
                  <th className="px-4 py-2 text-right font-medium">Clicks</th>
                  <th className="px-4 py-2 text-right font-medium">Earned</th>
                  <th className="px-4 py-2 text-right font-medium">Owed</th>
                </tr>
              </thead>
              <tbody>
                {partners.map((p) => {
                  const ch = (p.channels as { network: string; handle: string }[])[0];
                  return (
                    <tr key={p.id} className="group border-b border-line last:border-0 hover:bg-hover">
                      <td className="px-4 py-2.5">
                        <Link href={`/app/${slug}/partners/${p.id}`} className="font-medium hover:underline">{p.name}</Link>
                        <p className="text-xs text-fg-2">{[label(KIND_LABEL, p.kind), ch ? `${label(NETWORK_LABEL, ch.network)} ${ch.handle}`.trim() : null, p.niche].filter(Boolean).join(" · ")}</p>
                      </td>
                      <td className="px-4 py-2.5">
                        {canEdit ? (
                          <form action={setPartnerStage} className="flex items-center gap-1">
                            <input type="hidden" name="id" value={p.id} />
                            <Select
                              name="stage"
                              aria-label={`Stage for ${p.name}`}
                              defaultValue={p.stage}
                              size="sm"
                              className="w-36"
                              options={STAGES.map((st) => ({ value: st, label: STAGE_LABEL[st] }))}
                            />
                            <button className="h-7 rounded-md px-2 text-xs text-sage opacity-0 hover:bg-lime-soft focus-visible:opacity-100 group-hover:opacity-100" type="submit">Save</button>
                          </form>
                        ) : (
                          <Pill tone={stageTone[p.stage as keyof typeof stageTone]}>{label(STAGE_LABEL, p.stage)}</Pill>
                        )}
                      </td>
                      <td className="tnum px-4 py-2.5 text-right">{clicks.get(p.id) ?? 0}</td>
                      <td className="figure px-4 py-2.5 text-right">{money(earned.get(p.id) ?? 0)}</td>
                      <td className="figure px-4 py-2.5 text-right">{money(owed.get(p.id) ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </>
  );
}
