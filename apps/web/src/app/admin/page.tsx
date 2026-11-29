import type { Metadata } from "next";
import { Suspense } from "react";
import { Card } from "@/components/ui";
import { getOverview } from "@/lib/admin";
import { PLANS } from "./constants";
import { cap, num } from "./format";
import { LoadError, PageHeader, PageSkeleton, Stat } from "./shell";

export const metadata: Metadata = { title: "Overview" };

export default function AdminOverview() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <OverviewContent />
    </Suspense>
  );
}

async function OverviewContent() {
  let o;
  try {
    o = await getOverview();
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const plans = [...PLANS, ...Object.keys(o.plans).filter((p) => !(PLANS as readonly string[]).includes(p))];
  const max = Math.max(1, ...Object.values(o.plans).map(Number));

  return (
    <>
      <PageHeader title="Overview" subtitle="Everyone on climbOS at a glance." />
      <div className="flex flex-col gap-6 p-6">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Users" value={num(o.users)} note={`${num(o.users_new_7d)} joined in the last 7 days`} href="/admin/users" />
          <Stat label="Active in the last 7 days" value={num(o.users_active_7d)} note={o.users_suspended ? `${num(o.users_suspended)} suspended` : "None suspended"} />
          <Stat label="Workspaces" value={num(o.workspaces)} note={`${num(o.workspaces_new_7d)} created in the last 7 days`} href="/admin/workspaces" />
          <Stat label="Suspended workspaces" value={num(o.workspaces_suspended)} />
          <Stat label="Credits granted" value={num(o.credits_granted)} note={`${num(o.credits_granted_by_staff)} by staff`} />
          <Stat label="Credits used" value={num(o.credits_used)} />
          <Stat label="Site audits run" value={num(o.audits_run)} />
          <Stat label="Leads stored" value={num(o.leads_stored)} />
        </div>
        <Card className="flex flex-col gap-3 p-4">
          <p className="text-[13px] font-medium">Workspaces by plan</p>
          <ul className="flex flex-col gap-2">
            {plans.map((p) => {
              const n = Number(o.plans[p] ?? 0);
              return (
                <li key={p} className="group grid grid-cols-[80px_1fr_48px] items-center gap-3 rounded-md px-1 py-0.5 text-[13px] hover:bg-hover">
                  <span className="text-fg-2 group-hover:text-fg">{cap(p)}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-hover">
                    <span className="block h-full rounded-full bg-lime" style={{ width: `${(n / max) * 100}%` }} />
                  </span>
                  <span className="text-right tabular-nums">{num(n)}</span>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
    </>
  );
}
