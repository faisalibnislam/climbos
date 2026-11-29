import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { enrichCompany } from "@/app/leads-actions";
import { Button, Card, Pill } from "@/components/ui";
import { IconArrowUpRight, IconSpark } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../../page-header";

export const metadata: Metadata = { title: "Company" };
export const maxDuration = 60;

export default function CompanyPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CompanyContent params={params} />
    </Suspense>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function CompanyContent({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: c }, { data: people }, { data: timeline }] = await Promise.all([
    supabase.from("companies").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("contacts").select("id, full_name, role, email, email_status, enrichment").eq("company_id", id).order("created_at"),
    supabase.from("activities").select("id, title, kind, created_at").eq("company_id", id).order("created_at", { ascending: false }).limit(30),
  ]);
  if (!c) notFound();
  const tech = (c.tech as { name: string; category: string }[]) ?? [];
  const socials = (c.socials as { network: string; url: string }[]) ?? [];
  const enrichment = (c.enrichment ?? {}) as Record<string, { source: string }>;
  const fields: [string, string | null, string][] = [
    ["Website", c.website, "website"],
    ["Email", c.email, "email"],
    ["Phone", c.phone, "phone"],
    ["Address", c.address ?? c.city, "address"],
    ["Category", c.category, "category"],
  ];

  return (
    <div className="grid gap-6 p-6 lg:grid-cols-[1fr_320px]">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link href={`/app/${slug}/leads/companies`} className="text-xs text-fg-3 hover:text-fg">Companies /</Link>
            <h2 className="text-lg">{c.name}</h2>
          </div>
          {ws.role !== "viewer" && c.website ? (
            <form action={enrichCompany}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={c.id} />
              <Button variant={c.enriched_at ? "secondary" : "primary"} type="submit"><IconSpark /> {c.enriched_at ? "Enrich again" : "Enrich from website"}</Button>
            </form>
          ) : null}
        </div>

        <Card className="overflow-hidden">
          <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">People <span className="tnum text-fg-3">{people?.length ?? 0}</span></p>
          {people?.length ? (
            <ul>
              {people.map((p) => {
                const guess = (p.enrichment as Record<string, { source?: string; confidence?: string }>)?.email;
                return (
                  <li key={p.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-0 hover:bg-hover">
                    <span className="grid size-7 place-items-center rounded-full bg-sage-soft text-xs font-semibold text-sage">{(p.full_name ?? "?").slice(0, 1)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">{p.full_name}</p>
                      <p className="truncate text-xs text-fg-3">{p.role ?? "Role unknown"}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono text-xs">{p.email ?? "–"}</p>
                      {guess?.source === "pattern-guess" ? <p className="text-[11px] text-amber">Guessed ({guess.confidence}) · verify before sending</p> : p.email ? <p className="text-[11px] text-fg-3">From their website</p> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-4 py-6 text-center text-[13px] text-fg-3">No people yet. Enrich from the website to find the team.</p>
          )}
        </Card>

        <Card className="overflow-hidden">
          <p className="border-b border-line px-4 py-2.5 text-xs font-medium text-fg-2">Timeline</p>
          <ul>
            {(timeline ?? []).map((a) => (
              <li key={a.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 text-[13px] last:border-0">
                <span className="size-1.5 rounded-full bg-leaf" />
                <span className="flex-1">{a.title}</span>
                <span className="text-xs text-fg-3">{when(a.created_at)}</span>
              </li>
            ))}
            {!timeline?.length ? <li className="px-4 py-6 text-center text-[13px] text-fg-3">Nothing yet.</li> : null}
          </ul>
        </Card>
      </div>

      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          {fields.map(([label, value, key]) => (
            <div key={label} className="flex flex-col gap-0.5">
              <span className="text-[11px] text-fg-3">{label}{enrichment[key] ? ` · from ${enrichment[key].source}` : ""}</span>
              {value && key === "website" ? (
                <a href={value} target="_blank" rel="noreferrer" className="flex items-center gap-1 truncate text-[13px] text-sage hover:underline">{value.replace(/^https?:\/\//, "")} <IconArrowUpRight width={12} height={12} /></a>
              ) : (
                <span className="truncate text-[13px]">{value ?? "–"}</span>
              )}
            </div>
          ))}
        </Card>
        {tech.length ? (
          <Card className="flex flex-col gap-2 p-4">
            <p className="text-xs text-fg-3">Tools on their website</p>
            <div className="flex flex-wrap gap-1.5">{tech.map((t) => <Pill key={t.name} tone="info">{t.name}</Pill>)}</div>
          </Card>
        ) : null}
        {socials.length ? (
          <Card className="flex flex-col gap-1 p-4">
            <p className="text-xs text-fg-3">Profiles linked from their website</p>
            {socials.map((s) => (
              <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className="truncate rounded-md px-1 py-1 text-[13px] capitalize hover:bg-hover">{s.network}</a>
            ))}
          </Card>
        ) : null}
      </div>
    </div>
  );
}
