import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { networkForProvider, RULES, type Network, type OAuthNetwork } from "@climbos/social";
import { disconnectSocial, makeSocialPrimary } from "@/app/social-actions";
import { Button, buttonClass, Card, Eyebrow, Pill } from "@/components/ui";
import { IconArrowRight } from "@/components/icons";
import { oauthConfigured, oauthEnvNames } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../../page-header";
import { BlueskyForm } from "./bluesky-form";

export const metadata: Metadata = { title: "Social connections" };

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export default function SocialConnections({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content params={params} searchParams={searchParams} />
    </Suspense>
  );
}

// The networks in the order shown, and the sign-in flow each one uses.
const SECTIONS: { network: Network; flow: OAuthNetwork | "bluesky"; note: string }[] = [
  { network: "bluesky", flow: "bluesky", note: "Connect with your handle and an app password." },
  { network: "linkedin", flow: "linkedin", note: "Posts as you. Posting as a company Page needs LinkedIn's Community Management access." },
  { network: "x", flow: "x", note: "Posts text and images to your X account." },
  { network: "facebook", flow: "facebook", note: "Pick the Pages to connect. Instagram accounts linked to those Pages connect too." },
  { network: "instagram", flow: "facebook", note: "Instagram professional accounts linked to a Facebook Page. Every post needs an image or video." },
  { network: "threads", flow: "threads", note: "Posts text, images and videos to your Threads profile." },
];

const DEVELOPER: Record<OAuthNetwork, string> = { linkedin: "LinkedIn", x: "X", facebook: "Meta", threads: "Meta (a Threads app)" };

const ERRORS: Record<string, string> = {
  expired: "The sign-in took too long or was opened twice. Try again.",
  cancelled: "Connecting was cancelled.",
  permission: "Only owners and editors can connect accounts.",
  "not-configured": "That network isn't set up on this server yet.",
  "no-accounts": "That login didn't give access to any account climbOS can post to.",
  failed: "We couldn't finish connecting. Try again.",
  unknown: "Unknown network.",
};

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v ?? "").slice(0, 40);

type Conn = { id: string; provider: string; account_label: string | null; status: string; last_error: string | null; settings: Record<string, unknown>; updated_at: string };

async function Content({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase
    .from("connections")
    .select("id, provider, account_label, status, last_error, settings, updated_at")
    .eq("workspace_id", ws.id)
    .like("provider", "social_%")
    .order("updated_at", { ascending: false });
  const byNetwork = new Map<Network, Conn[]>();
  for (const c of (data ?? []) as Conn[]) {
    const n = networkForProvider(c.provider);
    if (n) byNetwork.set(n, [...(byNetwork.get(n) ?? []), c]);
  }
  const canEdit = ws.role !== "viewer";
  const keySet = Boolean(process.env.CONNECTIONS_KEY);
  const error = ERRORS[one(sp.error)];
  const connected = one(sp.connected);

  return (
    <>
      <PageHeader
        title="Social connections"
        subtitle="The accounts approved posts go out to. climbOS posts only what an owner or editor approved, at the approved time."
        actions={
          <Link href={`/app/${slug}/calendar`} className="flex items-center gap-1 text-[13px] text-fg-2 hover:text-fg">
            Calendar <IconArrowRight />
          </Link>
        }
      />
      <div className="flex max-w-3xl flex-col gap-4 p-6">
        {error ? <p className="rounded-md bg-red-soft px-3 py-2 text-[13px] text-red">{error}</p> : null}
        {connected ? <p className="rounded-md bg-lime-soft px-3 py-2 text-[13px] text-sage">Connected.</p> : null}
        {!keySet ? (
          <p className="rounded-md bg-amber-soft px-3 py-2 text-[13px] text-amber">
            Connections are switched off on this server until CONNECTIONS_KEY is set.
          </p>
        ) : null}

        {SECTIONS.map(({ network, flow, note }) => {
          const conns = byNetwork.get(network) ?? [];
          const configured = flow === "bluesky" ? keySet : oauthConfigured(flow);
          const primaryId = (conns.find((c) => c.settings?.primary === true) ?? conns.find((c) => c.status === "connected"))?.id;
          return (
            <Card key={network} className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-[15px]">{RULES[network].label}</h2>
                  <p className="text-xs text-fg-2">{note}</p>
                </div>
                {canEdit && flow !== "bluesky" && network !== "instagram" ? (
                  configured ? (
                    <a href={`/api/connections/social/${flow}/start?ws=${encodeURIComponent(slug)}`} className={buttonClass(conns.length ? "secondary" : "primary", "sm")}>
                      {conns.length ? "Connect another" : `Connect ${RULES[network].label}`}
                    </a>
                  ) : (
                    <Pill tone="neutral">Needs setup</Pill>
                  )
                ) : null}
              </div>

              {!configured && flow !== "bluesky" && network !== "instagram" ? (
                <p className="text-xs text-fg-3">
                  The server owner registers a developer app with {DEVELOPER[flow]} and sets {oauthEnvNames(flow).join(" and ")}.
                </p>
              ) : null}

              {network === "instagram" && !conns.length ? (
                <p className="text-xs text-fg-3">Connect Facebook above; linked Instagram accounts appear here.</p>
              ) : null}

              {conns.length ? (
                <ul className="flex flex-col divide-y divide-line border-t border-line">
                  {conns.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 pt-2 [&:not(:first-child)]:pt-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[13px] font-medium">{c.account_label ?? "Account"}</span>
                        {c.status === "connected" ? <Pill tone="good">Connected</Pill> : <Pill tone="bad">Needs reconnecting</Pill>}
                        {conns.length > 1 && c.id === primaryId ? <Pill tone="info">Posts go here</Pill> : null}
                      </span>
                      {canEdit ? (
                        <span className="flex items-center gap-1">
                          {conns.length > 1 && c.id !== primaryId ? (
                            <form action={makeSocialPrimary}>
                              <input type="hidden" name="slug" value={slug} />
                              <input type="hidden" name="id" value={c.id} />
                              <Button type="submit" variant="ghost" size="sm">Post here</Button>
                            </form>
                          ) : null}
                          <form action={disconnectSocial}>
                            <input type="hidden" name="slug" value={slug} />
                            <input type="hidden" name="id" value={c.id} />
                            <Button type="submit" variant="danger" size="sm">Disconnect</Button>
                          </form>
                        </span>
                      ) : null}
                      {c.status !== "connected" && c.last_error ? <p className="w-full text-xs text-red">{c.last_error}</p> : null}
                    </li>
                  ))}
                </ul>
              ) : null}

              {network === "bluesky" && canEdit && keySet ? <BlueskyForm slug={slug} /> : null}
            </Card>
          );
        })}

        <Card className="p-4">
          <Eyebrow>No account connected?</Eyebrow>
          <p className="mt-1 text-xs text-fg-2">
            Approved posts for a network with no account are recorded as skipped (&quot;not connected&quot;) and nothing is sent. Connect the account, then unschedule and approve the post again.
          </p>
        </Card>
      </div>
    </>
  );
}
