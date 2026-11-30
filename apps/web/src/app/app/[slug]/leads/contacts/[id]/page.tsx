import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, Pill, Tooltip } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { CONSENT_LABEL, emailBadge } from "../../companies/score-tone";
import { PageSkeleton } from "../../../page-header";
import { ErasePersonForm } from "../erase-person-form";
import { EVIDENCE_COLUMNS, EvidencePanel, type EvidenceSignal } from "../../intent/evidence-panel";
import { IntentBadge } from "../../intent/intent-badge";

export const metadata: Metadata = { title: "Person" };

export default function PersonPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PersonContent params={params} />
    </Suspense>
  );
}

async function PersonContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: p }, { data: signals }] = await Promise.all([
    supabase
      .from("contacts")
      .select("id, full_name, role, email, email_status, email_check, phone, linkedin_url, enrichment, consent, company_id, intent_score, intent_reasons, companies(name)")
      .eq("workspace_id", ws.id)
      .eq("id", id)
      .maybeSingle(),
    supabase.from("company_signals").select(EVIDENCE_COLUMNS).eq("workspace_id", ws.id).eq("contact_id", id).order("detected_at", { ascending: false }).limit(30),
  ]);
  if (!p) notFound();
  const company = p.companies as unknown as { name: string } | null;
  const badge = p.email ? emailBadge(p.email_status, p.email_check) : null;
  const name = p.full_name || p.email || "Unnamed";
  // erase_contact allows owners and editors (can_edit_workspace); viewers see no danger zone.
  const canErase = ws.role === "owner" || ws.role === "editor";

  return (
    <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[1fr_320px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div>
          <Link href={`/app/${slug}/leads/contacts`} className="text-xs text-fg-3 hover:text-fg">People /</Link>
          <h2 className="flex flex-wrap items-center gap-2 text-lg">{name} <IntentBadge score={p.intent_score} reasons={p.intent_reasons} /></h2>
          {p.role ? <p className="text-[13px] text-fg-2">{p.role}</p> : null}
        </div>
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] text-fg-2">Company</span>
            {company && p.company_id ? (
              <Link href={`/app/${slug}/leads/companies/${p.company_id}`} className="text-[13px] text-sage hover:underline">{company.name}</Link>
            ) : (
              <span className="text-[13px]">–</span>
            )}
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] text-fg-2">Email</span>
            <span className="flex items-center gap-1.5 text-[13px]">
              <span className="font-mono text-xs">{p.email ?? "–"}</span>
              {badge ? <Tooltip content={badge.title}><span><Pill tone={badge.tone}>{badge.label}</Pill></span></Tooltip> : null}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] text-fg-2">Phone</span>
            <span className="text-[13px]">{p.phone ?? "–"}</span>
          </div>
          {p.linkedin_url ? (
            (p.enrichment as { linkedin_url?: { source?: string } } | null)?.linkedin_url?.source === "web_search" ? (
              <span className="flex flex-wrap items-center gap-1.5 text-[13px]">
                <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="text-blue hover:underline">LinkedIn</a>
                <Pill tone="warn">Likely</Pill>
                <span className="text-xs text-fg-2">Found by web search. Check it&apos;s them before you rely on it.</span>
              </span>
            ) : (
              <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="text-[13px] text-blue hover:underline">LinkedIn</a>
            )
          ) : null}
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] text-fg-2">Permission to email</span>
            <span className="text-[13px]">{CONSENT_LABEL[p.consent] ?? p.consent}</span>
          </div>
        </Card>
        <EvidencePanel slug={slug} title="Engagement" score={p.intent_score} reasons={p.intent_reasons} signals={(signals ?? []) as EvidenceSignal[]} canEdit={false} />
      </div>
      {canErase ? (
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-3 border-red/40 p-4">
            <p className="text-[13px] font-medium text-red">Danger zone</p>
            <ErasePersonForm slug={slug} people={[{ id: p.id, name }]} />
          </Card>
        </div>
      ) : null}
    </div>
  );
}
