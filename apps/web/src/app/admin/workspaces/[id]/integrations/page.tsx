import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DataTable, EmptyState, PageSkeleton, Pill, Section, type Column } from "@/components/ui";
import { IconGlobe } from "@/components/icons";
import { getWorkspaceSetup } from "@/lib/admin";
import { evaluate, INTEGRATIONS } from "@/lib/platform-status";
import { when } from "../../../format";
import { orNotFound, workspaceId } from "../../../shell";

export const metadata: Metadata = { title: "Integrations" };


// What each connection provider is called, and which platform check it needs.
const PROVIDERS: Record<string, { label: string; check?: string }> = {
  google: { label: "Google Search Console and Analytics", check: "google" },
  shopify: { label: "Shopify" },
  woocommerce: { label: "WooCommerce" },
  stripe: { label: "Stripe" },
  livoform: { label: "Livoform", check: "livoform" },
  meta_ads: { label: "Meta ads", check: "meta" },
  google_ads: { label: "Google Ads", check: "google_ads" },
  bluesky: { label: "Bluesky" },
  linkedin: { label: "LinkedIn", check: "linkedin" },
  x: { label: "X", check: "x" },
  facebook: { label: "Facebook and Instagram", check: "meta" },
  instagram: { label: "Instagram", check: "meta" },
  threads: { label: "Threads", check: "threads" },
  ai_anthropic: { label: "Own AI key (Anthropic)" },
  ai_openai: { label: "Own AI key (OpenAI)" },
  ai_google: { label: "Own AI key (Gemini)" },
};

const statusTone = { connected: "good", error: "bad", revoked: "neutral" } as const;

export default function WorkspaceIntegrations({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <IntegrationsContent params={params} />
    </Suspense>
  );
}

async function IntegrationsContent({ params }: { params: Promise<{ id: string }> }) {
  const id = workspaceId((await params).id);
  // Not found shows the not-found page; any other failure throws to admin/error.tsx.
  const setup = await orNotFound(getWorkspaceSetup(id));
  const checks = new Map(INTEGRATIONS.flatMap((g) => g.checks).map((c) => [c.id, evaluate(c)]));
  type Conn = (typeof setup.connections)[number];
  const columns: Column<Conn>[] = [
    {
      key: "what",
      header: "Account",
      cell: (c) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{PROVIDERS[c.provider]?.label ?? c.provider}</span>
          {c.account_label ? <span className="truncate text-meta font-normal text-fg-2">{c.account_label}</span> : null}
          {c.last_error ? <span className="whitespace-normal break-words text-meta font-normal text-red">{c.last_error}</span> : null}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (c) => {
        const meta = PROVIDERS[c.provider];
        const platform = meta?.check ? checks.get(meta.check) : undefined;
        return (
          <span className="flex flex-wrap gap-1">
            <Pill tone={statusTone[c.status as keyof typeof statusTone] ?? "neutral"}>{c.status[0]?.toUpperCase()}{c.status.slice(1)}</Pill>
            {platform && platform.state !== "ok" ? <Pill tone="warn">Platform setup missing</Pill> : null}
          </span>
        );
      },
    },
    { key: "by", header: "Connected by", priority: 3, cell: (c) => c.connected_by_email },
    { key: "synced", header: "Last synced", priority: 2, cell: (c) => (c.last_synced_at ? when(c.last_synced_at) : `Updated ${when(c.updated_at)}`) },
  ];

  return (
    <div className="p-gutter">
      <Section
        title="Connected accounts"
        description={
          <>
            What this workspace connected, without any tokens. Anything that needs platform setup shows as coming soon to customers (see{" "}
            <Link href="/admin/status" className="text-sage hover:underline">
              Platform status
            </Link>
            ).
          </>
        }
      >
        <DataTable dense caption="Connected accounts" columns={columns} rows={setup.connections} rowKey={(c) => c.id} empty={<EmptyState icon={<IconGlobe />} title="Nothing connected yet" />} />
      </Section>
    </div>
  );
}
