import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Pill } from "@/components/ui";
import { getWorkspaceSetup } from "@/lib/admin";
import { evaluate, INTEGRATIONS } from "@/lib/platform-status";
import { when } from "../../../format";
import { LoadError, PageSkeleton } from "../../../shell";

export const metadata: Metadata = { title: "Integrations" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
};

const statusTone = { connected: "good", error: "bad", revoked: "neutral" } as const;

export default function WorkspaceIntegrations({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <IntegrationsContent params={params} />
    </Suspense>
  );
}

async function IntegrationsContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return <LoadError message="Workspace not found." />;
  let setup;
  try {
    setup = await getWorkspaceSetup(id);
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const checks = new Map(INTEGRATIONS.flatMap((g) => g.checks).map((c) => [c.id, evaluate(c)]));

  return (
    <div className="flex flex-col gap-4 p-6">
      <div>
        <h2 className="text-[15px]">Connected accounts</h2>
        <p className="text-[13px] text-fg-2">
          What this workspace has connected, without any tokens. Customers connect stores, Google and social accounts themselves with one click; anything that needs
          platform setup shows “Coming soon” to them until it&apos;s configured (see <Link href="/admin/status" className="underline underline-offset-2 hover:text-fg">Platform status</Link>).
        </p>
      </div>
      <Card className="overflow-hidden">
        {setup.connections.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-fg-3">Nothing connected yet.</p>
        ) : (
          <ul>
            {setup.connections.map((c) => {
              const meta = PROVIDERS[c.provider];
              const platform = meta?.check ? checks.get(meta.check) : undefined;
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">
                      {meta?.label ?? c.provider}
                      {c.account_label ? <span className="font-normal text-fg-3"> · {c.account_label}</span> : null}
                    </p>
                    <p className="text-xs text-fg-3">
                      {c.connected_by_email ? `Connected by ${c.connected_by_email} · ` : ""}
                      {c.last_synced_at ? `Synced ${when(c.last_synced_at)}` : `Updated ${when(c.updated_at)}`}
                    </p>
                    {c.last_error ? <p className="mt-0.5 break-words text-xs text-red">{c.last_error}</p> : null}
                  </div>
                  {platform && platform.state !== "ok" ? <Pill tone="warn">Platform setup missing</Pill> : null}
                  <Pill tone={statusTone[c.status as keyof typeof statusTone] ?? "neutral"}>{c.status}</Pill>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
