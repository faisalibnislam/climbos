import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { networkForProvider, RULES, type Network, type OAuthNetwork } from "@climbos/social";
import { disconnectSocial, makeSocialPrimary } from "@/app/social-actions";
import { buttonClass, Card, Eyebrow, Pill } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconArrowRight } from "@/components/icons";
import { blueskyConfigured } from "@/lib/bluesky-oauth";
import { oauthConfigured } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../../page-header";
import { BlueskyConnect } from "./bluesky-form";

export const metadata: Metadata = { title: "Social accounts" };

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
  { network: "linkedin", flow: "linkedin", note: "Post to your LinkedIn profile." },
  { network: "x", flow: "x", note: "Post text and images to your X account." },
  { network: "facebook", flow: "facebook", note: "Pick the Facebook Pages to post to." },
  { network: "instagram", flow: "facebook", note: "Business and creator accounts. Every post needs an image or video." },
  { network: "threads", flow: "threads", note: "Post text, images and videos to your Threads profile." },
  { network: "bluesky", flow: "bluesky", note: "Sign in with Bluesky and approve climbOS." },
];

const ERRORS: Record<string, string> = {
  expired: "The sign-in took too long or was opened twice. Try again.",
  cancelled: "Connecting was cancelled.",
  permission: "Only owners and editors can connect accounts.",
  "not-configured": "That network isn't available right now. Try again later.",
  "bluesky-handle": "We couldn't find that Bluesky account. Check the handle, or leave it empty to sign in on bsky.social.",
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
  const errorKey = one(sp.error);
  const error = Object.hasOwn(ERRORS, errorKey) ? ERRORS[errorKey] : undefined;
  const connected = one(sp.connected);
  const anyConfigured = SECTIONS.some(({ flow }) => (flow === "bluesky" ? blueskyConfigured() : oauthConfigured(flow)));

  return (
    <>
      <PageHeader
        title="Social accounts"
        subtitle="Connect an account in one click. climbOS only posts what you approve, at the time you approve."
        actions={
          <Link href={`/app/${slug}/calendar`} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
            <IconArrowRight className="rotate-180" /> Content
          </Link>
        }
      />
      <div className="flex max-w-3xl flex-col gap-4 p-6">
        {error ? <p className="rounded-md bg-red-soft px-3 py-2 text-[13px] text-red">{error}</p> : null}
        {connected ? <p className="rounded-md bg-lime-soft px-3 py-2 text-[13px] text-sage">Connected.</p> : null}

        {SECTIONS.map(({ network, flow, note }) => {
          const conns = byNetwork.get(network) ?? [];
          const configured = flow === "bluesky" ? blueskyConfigured() : oauthConfigured(flow);
          const primaryId = (conns.find((c) => c.settings?.primary === true) ?? conns.find((c) => c.status === "connected"))?.id;
          return (
            <Card key={network} className={`flex flex-col gap-3 p-4 ${!configured && !conns.length ? "bg-surface-2" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className={`flex flex-wrap items-center gap-2 text-[15px] ${!configured && !conns.length ? "text-fg-2" : ""}`}>
                    {RULES[network].label}
                    {!configured ? <Pill>Coming soon</Pill> : null}
                  </h2>
                  <p className="text-xs text-fg-2">{note}</p>
                </div>
                {canEdit && configured && flow !== "bluesky" && network !== "instagram" ? (
                  <a href={`/api/connections/social/${flow}/start?ws=${encodeURIComponent(slug)}`} className={buttonClass(conns.length ? "secondary" : "primary", "sm")}>
                    {conns.length ? "Connect another" : `Connect ${RULES[network].label}`}
                  </a>
                ) : null}
              </div>

              {network === "instagram" && configured && !conns.length ? (
                <p className="text-xs text-fg-2">Instagram connects through Facebook: press Connect Facebook above and your linked Instagram accounts appear here.</p>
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
                              <SubmitButton variant="ghost" size="sm">Post here</SubmitButton>
                            </form>
                          ) : null}
                          <form action={disconnectSocial}>
                            <input type="hidden" name="slug" value={slug} />
                            <input type="hidden" name="id" value={c.id} />
                            <SubmitButton variant="danger" size="sm">Disconnect</SubmitButton>
                          </form>
                        </span>
                      ) : null}
                      {c.status !== "connected" && c.last_error ? <p className="w-full text-xs text-red">{c.last_error}</p> : null}
                    </li>
                  ))}
                </ul>
              ) : null}

              {network === "bluesky" && canEdit && configured ? <BlueskyConnect slug={slug} again={conns.length > 0} /> : null}
            </Card>
          );
        })}

        {anyConfigured ? (
        <Card className="p-4">
          <Eyebrow>Posted before you connected?</Eyebrow>
          <p className="mt-1 text-xs text-fg-2">
            Posts approved for a network with no account connected are skipped, so nothing goes out by mistake. Connect the account here, then open the post in{" "}
            <Link href={`/app/${slug}/calendar`} className="text-sage underline-offset-2 hover:underline">Content</Link> and approve it again.
          </p>
        </Card>
        ) : (
          <p className="text-xs text-fg-2">Until these open, you can still plan and approve posts in Content and copy them out by hand.</p>
        )}
      </div>
    </>
  );
}
