import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ButtonLink, Card, Logo, Pill } from "@/components/ui";
import { IconArrowRight, IconInbox, IconPlus, IconTarget, IconTrend } from "@/components/icons";
import { createClient, currentUser } from "@/lib/supabase/server";
import { myWorkspaces } from "@/lib/workspaces";
import { logoUrl } from "@/lib/business-profile";
import { WorkspaceTile } from "@/components/workspace-tile";

export const metadata: Metadata = { title: "All workspaces" };

// Agency mode: every workspace the user belongs to, with the numbers that say
// where to look first, and one click to switch.
export default function Workspaces() {
  return (
    <main className="flex flex-1 justify-center bg-shell px-4 py-8 sm:py-12">
      <div className="flex w-full max-w-4xl flex-col gap-6">
        <div className="flex items-center justify-between gap-3">
          <Logo href="/app" />
          <ButtonLink href="/onboarding" variant="secondary" size="sm">
            <IconPlus /> New workspace
          </ButtonLink>
        </div>
        <div className="flex flex-col gap-1">
          <h1 className="text-xl tracking-tight">All workspaces</h1>
          <p className="text-[13px] text-fg-2">Visits and new leads over the last 30 days, and what&apos;s waiting for approval, for every business you work on.</p>
        </div>
        <Suspense fallback={<ListSkeleton />}>
          <WorkspaceList />
        </Suspense>
      </div>
    </main>
  );
}

type Summary = { workspace_id: string; visits_30d: number | string; leads_30d: number; pending_approvals: number };
const fmt = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

async function WorkspaceList() {
  const user = await currentUser();
  if (!user) redirect("/sign-in?next=/workspaces");
  const [workspaces, supabase] = await Promise.all([myWorkspaces(), createClient()]);
  if (!workspaces.length) redirect("/onboarding");
  const { data, error } = await supabase.rpc("my_workspace_summaries");
  // Without the numbers (say, before the migration is applied) show dashes, not zeros.
  const n = (v: number | string | undefined) => (error ? "–" : fmt.format(Number(v ?? 0)));
  const byId = new Map(((data ?? []) as Summary[]).map((s) => [s.workspace_id, s]));
  const totals = workspaces.reduce(
    (t, w) => {
      const s = byId.get(w.id);
      return { visits: t.visits + Number(s?.visits_30d ?? 0), leads: t.leads + (s?.leads_30d ?? 0), pending: t.pending + (s?.pending_approvals ?? 0) };
    },
    { visits: 0, leads: 0, pending: 0 },
  );

  return (
    <>
      {workspaces.length > 1 ? (
        <section aria-label="Totals" className="grid grid-cols-3 gap-2 sm:gap-3">
          <Total label="Visits" value={n(totals.visits)} />
          <Total label="New leads" value={n(totals.leads)} />
          <Total label="Waiting" value={n(totals.pending)} />
        </section>
      ) : null}
      <ul className="grid gap-2 sm:grid-cols-2">
        {workspaces.map((w) => {
          const s = byId.get(w.id);
          const pending = s?.pending_approvals ?? 0;
          return (
            <li key={w.id}>
              <Link href={`/app/${w.slug}`} className="group block rounded-lg focus-visible:outline-offset-2">
                <Card interactive className="flex flex-col gap-3 p-4">
                  <div className="flex items-center gap-2.5">
                    <WorkspaceTile name={w.name} logo={logoUrl(w.logo_path)} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{w.name}</span>
                      <span className="block text-xs capitalize text-fg-3">
                        {w.role} · {w.plan}
                      </span>
                    </span>
                    {pending ? <Pill tone="warn">{pending} waiting</Pill> : null}
                    <IconArrowRight className="shrink-0 text-fg-3 transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />
                  </div>
                  <dl className="grid grid-cols-3 gap-2 border-t border-line pt-3 text-xs">
                    <Stat icon={<IconTrend />} label="Visits" value={n(s?.visits_30d)} />
                    <Stat icon={<IconTarget />} label="New leads" value={n(s?.leads_30d)} />
                    <Stat icon={<IconInbox />} label="Approvals" value={n(pending)} />
                  </dl>
                </Card>
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <Card className="flex flex-col gap-0.5 px-3 py-2.5 sm:px-4 sm:py-3">
      <span className="text-xs text-fg-3">{label}</span>
      <span className="figure text-lg">{value}</span>
    </Card>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="flex items-center gap-1 text-fg-3 [&_svg]:size-3">{icon} {label}</dt>
      <dd className="figure text-[15px] text-fg">{value}</dd>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="grid gap-2 sm:grid-cols-2" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-32 animate-pulse rounded-lg bg-hover" />
      ))}
    </div>
  );
}
