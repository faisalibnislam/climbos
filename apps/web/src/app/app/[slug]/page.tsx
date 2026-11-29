import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { IconArrowUpRight, IconCoins, IconGlobe, IconInbox, IconSpark, IconTarget } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { BUSINESS_MODELS, workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "./page-header";

export default function Overview({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <OverviewContent params={params} />
    </Suspense>
  );
}

async function OverviewContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: profile }, { count: pending }, { data: balance }] = await Promise.all([
    supabase.from("business_profiles").select("website_url, business_model, goal").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("approvals").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("status", "pending"),
    supabase.rpc("credit_balance", { ws: ws.id }),
  ]);
  const model = BUSINESS_MODELS.find((m) => m.value === profile?.business_model)?.label ?? "Not set";
  const site = profile?.website_url?.replace(/^https?:\/\//, "");

  const stats = [
    { label: "Waiting for approval", value: String(pending ?? 0), icon: IconInbox, href: `/app/${slug}/approvals` },
    { label: "Credits", value: Number(balance ?? 0).toLocaleString("en-GB"), icon: IconCoins, href: `/app/${slug}/settings` },
    { label: "Website", value: site ?? "Not added", icon: IconGlobe, href: `/app/${slug}/settings`, small: true },
  ];

  return (
    <>
      <PageHeader title={`Good to see you`} subtitle={`${ws.name} · ${model}${profile?.goal ? ` · Goal: ${profile.goal}` : ""}`} />
      <div className="flex flex-col gap-6 p-6">
        <div className="grid gap-3 sm:grid-cols-3">
          {stats.map(({ label, value, icon: Icon, href, small }) => (
            <Link key={label} href={href} className="group">
              <Card interactive className="flex h-full flex-col gap-3 p-4">
                <div className="flex items-center justify-between text-fg-3">
                  <span className="flex items-center gap-1.5 text-xs"><Icon /> {label}</span>
                  <IconArrowUpRight className="opacity-0 group-hover:opacity-100" />
                </div>
                <span className={small ? "truncate text-[15px] font-medium" : "figure text-[28px] leading-none"}>{value}</span>
              </Card>
            </Link>
          ))}
        </div>

        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <div>
              <p className="text-[13px] font-medium">Your first growth plan</p>
              <p className="text-xs text-fg-3">Run an audit of your website to build it.</p>
            </div>
            <Link href={`/app/${slug}/plan`} className="text-[13px] font-medium text-sage hover:underline">Open growth plan →</Link>
          </div>
          <ul>
            {[
              { icon: IconGlobe, title: "SEO and AI-search audit of your site" },
              { icon: IconTarget, title: "Snapshot of your top competitors" },
              { icon: IconSpark, title: "A ranked plan, with cost, effort and expected impact" },
            ].map(({ icon: Icon, title }) => (
              <li key={title} className="flex items-center gap-3 border-b border-line px-4 py-3 text-[13px] last:border-0 hover:bg-hover">
                <span className="grid size-7 place-items-center rounded-md bg-lime-soft text-sage"><Icon /></span>
                {title}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
