import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ButtonLink, Logo, Pill } from "@/components/ui";
import type { ReactNode } from "react";
import { IconArrowRight, IconInbox, IconPlus, IconTarget, IconTrend } from "@/components/icons";
import { createClient, currentUser } from "@/lib/supabase/server";
import { myWorkspaces, type TeamRole } from "@/lib/workspaces";
import { logoUrl } from "@/lib/business-profile";
import { WorkspaceTile } from "@/components/workspace-tile";

export const metadata: Metadata = { title: "All workspaces" };

// Agency mode: every workspace the user belongs to, with the numbers that say
// where to look first, and one click to switch.
export default function Workspaces() {
  return (
    <main className="flex flex-1 justify-center bg-shell px-4 py-6 sm:px-6 sm:py-10">
      <div className="flex w-full max-w-dashboard flex-col gap-6">
        <div className="flex items-center justify-between gap-3">
          <Logo href="/app" />
          <ButtonLink href="/onboarding" variant="secondary">
            <IconPlus /> New workspace
          </ButtonLink>
        </div>
        <header className="flex flex-col gap-1">
          <h1 className="text-page-title">All workspaces</h1>
          <p className="text-body text-fg-2">Visits, new leads and approvals waiting, over the last 30 days.</p>
        </header>
        <Suspense fallback={<ListSkeleton />}>
          <WorkspaceList />
        </Suspense>
      </div>
    </main>
  );
}

type Summary = { workspace_id: string; visits_30d: number | string; leads_30d: number; pending_approvals: number };
const fmt = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);
const ROLE: Record<TeamRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };

async function summaries() {
  // Signed out: nothing to read (the list redirects to sign-in).
  if (!(await currentUser())) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_workspace_summaries");
  // Before the migration is applied the numbers show as dashes; any other failure goes to the error view.
  if (error && !MISSING_FUNCTION.has(error.code ?? "")) throw new Error(`Couldn't load the workspace numbers (${error.code ?? "unknown"}).`);
  return error ? null : ((data ?? []) as Summary[]);
}

async function WorkspaceList() {
  // The user (a local check), the workspaces and their numbers, all at once.
  const [user, workspaces, rows] = await Promise.all([currentUser(), myWorkspaces(), summaries()]);
  if (!user) redirect("/sign-in?next=/workspaces");
  if (!workspaces.length) redirect("/onboarding");
  const n = (v: number | string | undefined) => (rows ? fmt.format(Number(v ?? 0)) : "-");
  const byId = new Map((rows ?? []).map((s) => [s.workspace_id, s]));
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
        <section aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-3 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
          <Total icon={<IconTrend />} label="Visits" value={n(totals.visits)} />
          <Total icon={<IconTarget />} label="New leads" value={n(totals.leads)} />
          <Total icon={<IconInbox />} label="Waiting for approval" value={n(totals.pending)} />
        </section>
      ) : null}
      <ul className="grid gap-3 md:grid-cols-2">
        {workspaces.map((w) => {
          const s = byId.get(w.id);
          const pending = s?.pending_approvals ?? 0;
          return (
            <li key={w.id}>
              <Link
                href={`/app/${w.slug}`}
                className="group flex flex-col gap-4 rounded-card border border-line bg-surface p-4 [@media(hover:hover)]:hover:border-line-3 [@media(hover:hover)]:hover:shadow-sm"
              >
                <span className="flex items-center gap-3">
                  <WorkspaceTile name={w.name} logo={logoUrl(w.logo_path)} size={32} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-section-title">{w.name}</span>
                    <span className="text-meta text-fg-2">
                      {ROLE[w.teamRole]}, {w.plan[0]?.toUpperCase()}
                      {w.plan.slice(1)} plan
                    </span>
                  </span>
                  {pending ? <Pill tone="info">{pending} waiting</Pill> : null}
                  <IconArrowRight className="shrink-0 text-fg-3 group-hover:text-fg" />
                </span>
                <dl className="grid grid-cols-3 gap-3 border-t border-line pt-3">
                  <Figure label="Visits" value={n(s?.visits_30d)} />
                  <Figure label="New leads" value={n(s?.leads_30d)} />
                  <Figure label="Approvals" value={n(pending)} />
                </dl>
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/*
  The shared Stat and Skeleton look, drawn here: importing them from
  components/ui/page also pulls its Tooltip (and a second copy of next/link)
  into this page's first load, about 5 KB.
*/
function Total({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-card border border-line bg-surface p-4">
      <span className="flex items-center gap-1.5 text-meta text-fg-2 [&_svg]:size-3.5 [&_svg]:text-fg-3">
        {icon}
        {label}
      </span>
      <span className="figure text-figure">{value}</span>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-meta text-fg-2">{label}</dt>
      <dd className="figure text-title">{value}</dd>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="grid gap-3 md:grid-cols-2" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="skeleton motion-loop h-32 rounded-card" />
      ))}
    </div>
  );
}
