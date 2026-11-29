import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { networkForProvider, RULES } from "@climbos/social";
import { Card, EmptyState, Pill } from "@/components/ui";
import { IconArrowRight, IconGlobe } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";

export const metadata: Metadata = { title: "Connected accounts" };

type Params = Promise<{ slug: string }>;

export default function Connections({ params }: { params: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

type Group = "Social" | "Ads" | "Store and payments" | "Email" | "Website and search" | "Customer feedback";

// What each kind of connection is called, what it's for, and where it's managed.
const KINDS: Record<string, { name: string; group: Group; does: string; path: string }> = {
  meta_ads: { name: "Facebook and Instagram ads", group: "Ads", does: "Runs and measures your ads", path: "/ads/accounts" },
  google_ads: { name: "Google Ads", group: "Ads", does: "Runs and measures your ads", path: "/ads/accounts" },
  shopify: { name: "Shopify", group: "Store and payments", does: "Orders and revenue", path: "/money" },
  woocommerce: { name: "WooCommerce", group: "Store and payments", does: "Orders and revenue", path: "/money" },
  stripe: { name: "Stripe", group: "Store and payments", does: "Payments and subscriptions", path: "/money" },
  gmail: { name: "Gmail", group: "Email", does: "Sends outreach from your mailbox", path: "/leads/outreach" },
  outlook: { name: "Outlook", group: "Email", does: "Sends outreach from your mailbox", path: "/leads/outreach" },
  google: { name: "Google Search Console and Analytics", group: "Website and search", does: "Search results and website visits", path: "/measure" },
  livoform: { name: "Livoform", group: "Customer feedback", does: "Feedback from your forms", path: "/insights" },
};

const GROUP_ORDER: Group[] = ["Social", "Ads", "Store and payments", "Email", "Website and search", "Customer feedback"];

type Row = { id: string; name: string; account: string | null; group: Group; does: string; path: string; status: "connected" | "attention" | "off"; since: string | null };

const STATUS = {
  connected: { tone: "good", label: "Connected" },
  attention: { tone: "bad", label: "Needs reconnecting" },
  off: { tone: "neutral", label: "Disconnected" },
} as const;

async function Content({ params }: { params: Params }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: conns }, { data: domains }] = await Promise.all([
    supabase.from("connections").select("id, provider, account_label, status, last_synced_at, created_at").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("sending_domains").select("id, domain, from_local, verified_at").eq("workspace_id", ws.id).eq("status", "verified"),
  ]);

  const rows: Row[] = [];
  for (const c of conns ?? []) {
    const status = c.status === "connected" ? "connected" : c.status === "error" ? "attention" : "off";
    const network = networkForProvider(c.provider);
    if (network) {
      rows.push({ id: c.id, name: RULES[network].label, account: c.account_label, group: "Social", does: "Posts your approved content", path: "/calendar/connections", status, since: c.created_at });
      continue;
    }
    const kind = KINDS[c.provider];
    // Anything else (such as AI settings) isn't an account the customer connected.
    if (kind) rows.push({ id: c.id, ...kind, account: c.account_label, status, since: c.created_at });
  }
  for (const d of domains ?? []) {
    rows.push({ id: d.id, name: "Your email address", account: `${d.from_local}@${d.domain}`, group: "Email", does: "Journey emails come from your own address", path: "/journeys", status: "connected", since: d.verified_at });
  }

  const groups = GROUP_ORDER.map((g) => ({ g, items: rows.filter((r) => r.group === g) })).filter((x) => x.items.length);
  const needsAttention = rows.filter((r) => r.status === "attention").length;

  return (
    <>
      <PageHeader
        title="Connected accounts"
        subtitle="Every account your workspace is connected to, in one place. Open one to change or disconnect it."
        actions={
          <Link href={`/app/${slug}/settings`} className="flex items-center gap-1 text-[13px] text-fg-2 hover:text-fg">
            Business profile <IconArrowRight />
          </Link>
        }
      />
      <div className="flex max-w-3xl flex-col gap-5 p-6">
        {needsAttention ? (
          <p className="rounded-md bg-red-soft px-3 py-2 text-[13px] text-red">
            {needsAttention === 1 ? "One account needs" : `${needsAttention} accounts need`} reconnecting. Open it and connect it again.
          </p>
        ) : null}

        {!groups.length ? (
          <Card>
            <EmptyState
              icon={<IconGlobe />}
              title="Nothing connected yet"
              body="Connect your social accounts, store, ads or website and they'll all show up here."
              action={<ConnectLinks slug={slug} center />}
            />
          </Card>
        ) : (
          groups.map(({ g, items }) => (
            <section key={g} className="flex flex-col gap-2">
              <h2 className="text-[13px] font-medium text-fg-2">{g}</h2>
              <Card className="divide-y divide-line">
                {items.map((r) => (
                  <Link
                    key={r.id}
                    href={`/app/${slug}${r.path}`}
                    className="group flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 first:rounded-t-lg last:rounded-b-lg hover:bg-hover"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-medium">{r.name}</span>
                        <Pill tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Pill>
                      </span>
                      <span className="truncate text-xs text-fg-3">
                        {[r.account, r.does, r.since ? `since ${formatDate(r.since)}` : null].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <span className="flex items-center gap-1 text-xs text-fg-3 group-hover:text-fg">
                      Manage <IconArrowRight />
                    </span>
                  </Link>
                ))}
              </Card>
            </section>
          ))
        )}

        {groups.length ? (
          <Card className="flex flex-col gap-2 p-4">
            <h2 className="text-[13px] font-medium">Connect something else</h2>
            <ConnectLinks slug={slug} />
          </Card>
        ) : null}
      </div>
    </>
  );
}

function ConnectLinks({ slug, center = false }: { slug: string; center?: boolean }) {
  const links = [
    ["Social accounts", "/calendar/connections"],
    ["Ads", "/ads/accounts"],
    ["Store", "/money"],
    ["Website and search", "/measure"],
    ["Mailbox for outreach", "/leads/outreach"],
  ] as const;
  return (
    <div className={`flex flex-wrap gap-1.5 ${center ? "justify-center" : ""}`}>
      {links.map(([label, path]) => (
        <Link key={path} href={`/app/${slug}${path}`} className="rounded-full border border-line-2 px-2.5 py-1 text-xs text-fg-2 hover:border-line-3 hover:bg-hover hover:text-fg">
          {label}
        </Link>
      ))}
    </div>
  );
}
