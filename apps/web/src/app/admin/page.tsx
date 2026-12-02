import type { Metadata } from "next";
import { Suspense } from "react";
import { PageBody, PageHeader, PageSkeleton, Section, Stat, StatGrid } from "@/components/ui";
import { IconBuilding, IconUsers } from "@/components/icons";
import { getOverview } from "@/lib/admin";
import { PLANS } from "./constants";
import { cap, num } from "./format";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";

export const metadata: Metadata = { title: "Overview" };

export default function AdminOverview() {
  return (
    <>
      <PageHeader title="Overview" description={CLIMBOS_LOCAL ? "Your team and its workspaces at a glance." : "Everyone on climbOS at a glance."} />
      <Suspense fallback={<PageSkeleton tiles={4} rows={5} />}>
        <OverviewContent />
      </Suspense>
    </>
  );
}

const week = (n: number) => (n ? { label: `+${num(n)} this week`, tone: "neutral" as const } : undefined);

async function OverviewContent() {
  // A failure throws to admin/error.tsx, so it never looks like an empty platform.
  const o = await getOverview();
  const plans = [...PLANS, ...Object.keys(o.plans).filter((p) => !(PLANS as readonly string[]).includes(p))];
  const max = Math.max(1, ...Object.values(o.plans).map(Number));

  return (
    <PageBody width="dashboard">
      {/* The Mac app (docs/ux-audit.md, decision 5): the team's own app, so no plans, credits or sign-up list. */}
      <Section title={CLIMBOS_LOCAL ? "Team and workspaces" : "People and workspaces"}>
        <StatGrid count={4}>
          <Stat icon={<IconUsers />} label={CLIMBOS_LOCAL ? "People" : "Users"} value={num(o.users)} delta={week(o.users_new_7d)} href={CLIMBOS_LOCAL ? "/admin/admins" : "/admin/users"} />
          <Stat label="Active in the last 7 days" value={num(o.users_active_7d)} delta={o.users_suspended ? { label: `${num(o.users_suspended)} suspended`, tone: "bad" } : undefined} />
          <Stat icon={<IconBuilding />} label="Workspaces" value={num(o.workspaces)} delta={week(o.workspaces_new_7d)} href="/admin/workspaces" />
          <Stat label="Suspended workspaces" value={num(o.workspaces_suspended)} />
        </StatGrid>
      </Section>
      <Section title="Usage">
        <StatGrid count={CLIMBOS_LOCAL ? 2 : 4}>
          {CLIMBOS_LOCAL ? null : (
            <>
              <Stat label="Credits granted" value={num(o.credits_granted)} delta={o.credits_granted_by_staff ? { label: `${num(o.credits_granted_by_staff)} by staff`, tone: "neutral" } : undefined} />
              <Stat label="Credits used" value={num(o.credits_used)} />
            </>
          )}
          <Stat label="Site audits run" value={num(o.audits_run)} />
          <Stat label="Leads stored" value={num(o.leads_stored)} />
        </StatGrid>
      </Section>
      {CLIMBOS_LOCAL ? null : (
        <Section title="Workspaces by plan" card>
          <ul className="flex flex-col gap-1">
            {plans.map((p) => {
              const n = Number(o.plans[p] ?? 0);
              return (
                <li key={p} className="grid h-8 grid-cols-[88px_minmax(0,1fr)_56px] items-center gap-3 text-ui">
                  <span className="text-fg-2">{cap(p)}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                    <span className="block h-full rounded-full bg-leaf" style={{ width: `${(n / max) * 100}%` }} />
                  </span>
                  <span className="tnum text-right font-medium">{num(n)}</span>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
    </PageBody>
  );
}
