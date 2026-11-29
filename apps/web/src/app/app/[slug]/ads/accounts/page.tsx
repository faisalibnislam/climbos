import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, ErrorText, Pill } from "@/components/ui";
import { isAdCurrency, type GoogleAdsCustomer, type MetaAdAccount } from "@climbos/ads";
import { googleAdsConfigured, metaAdsConfigured, type GoogleConnectionSettings, type MetaConnectionSettings } from "@/lib/ads-connect";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PLATFORM_LABEL } from "@/lib/ads";
import { PageHeader, PageSkeleton } from "../../page-header";
import { AdAccountForm, ConnectedAccountForm, ConnectionActions, SpendCapForm, type ConnectedChoice } from "../forms";

export const metadata: Metadata = { title: "Ad accounts" };

const ERRORS: Record<string, string> = {
  "meta-not-configured": "Connecting Meta isn't switched on for this copy of climbOS: it needs a Meta app (META_APP_ID and META_APP_SECRET) and CONNECTIONS_KEY.",
  "meta-cancelled": "Meta sign-in was cancelled. Nothing was connected.",
  "meta-failed": "We couldn't finish connecting Meta. Check that you allowed access to your ad accounts and Pages, then try again.",
  "google-not-configured": "Connecting Google Ads isn't switched on for this copy of climbOS: it needs GOOGLE_ADS_DEVELOPER_TOKEN, the Google OAuth client and CONNECTIONS_KEY.",
  "google-cancelled": "Google sign-in was cancelled. Nothing was connected.",
  "google-no-refresh": "Google didn't give climbOS lasting access. Remove climbOS from your Google account's third-party access, then connect again.",
  "google-scope": "Google Ads access wasn't granted. Connect again and allow climbOS to manage your Google Ads campaigns.",
  "google-failed": "We couldn't finish connecting Google Ads. Please try again.",
  permission: "Only owners and editors can connect ad accounts.",
};

const CONNECTED: Record<string, string> = {
  meta: "Meta connected. Pick the ad accounts to add below.",
  google: "Google Ads connected. Pick the accounts to add below.",
};

const META_STATUS: Record<number, string> = {
  2: "Disabled at Meta.",
  3: "Unsettled: there's an unpaid balance at Meta.",
  7: "Under risk review at Meta.",
  8: "Pending settlement at Meta.",
  9: "In a grace period at Meta.",
  100: "Closing at Meta.",
  101: "Closed at Meta.",
};

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string; connected?: string }> };

type ConnRow = { id: string; provider: string; account_label: string | null; settings: Record<string, unknown>; status: string; updated_at: string };

export default function AdAccounts(props: Props) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AccountsContent {...props} />
    </Suspense>
  );
}

async function AccountsContent({ params, searchParams }: Props) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: accounts }, { data: cap }, { data: conns }] = await Promise.all([
    supabase.from("ad_accounts").select("id, platform, name, external_account_id, currency, status, connection_id").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("connections").select("id, provider, account_label, settings, status, updated_at").eq("workspace_id", ws.id).in("provider", ["meta_ads", "google_ads"]).order("created_at"),
  ]);
  const added = new Map((accounts ?? []).map((a) => [`${a.platform}:${a.external_account_id}`, a.connection_id as string | null]));
  const connections = (conns ?? []) as ConnRow[];
  const connLabel = new Map(connections.map((c) => [c.id, c.account_label ?? ""]));
  const canEdit = ws.role !== "viewer";
  const meta = metaAdsConfigured();
  const google = googleAdsConfigured();

  return (
    <>
      <PageHeader title="Ad accounts and cap" subtitle="Your own Meta and Google ad accounts, and the most climbOS may spend on ads in a month." actions={<ButtonLink href={`/app/${slug}/ads`} variant="secondary">Back to ads</ButtonLink>} />
      <div className="flex flex-col gap-6 p-6">
        <ErrorText>{sp.error ? ERRORS[sp.error] ?? "Something went wrong." : null}</ErrorText>
        {sp.connected && CONNECTED[sp.connected] ? <p className="text-[13px] text-sage">{CONNECTED[sp.connected]}</p> : null}

        <Card className="flex flex-col gap-3 p-5">
          <h2 className="text-[15px]">Monthly ad cap</h2>
          <p className="text-[13px] text-fg-2">
            A hard limit across every campaign. Nothing launches without it, and climbOS pauses campaigns before this month&apos;s spend could pass it.
          </p>
          {canEdit ? <SpendCapForm slug={slug} cap={cap ? { minor: Number(cap.monthly_cap_minor), currency: String(cap.currency) } : null} isOwner={ws.role === "owner"} /> : (
            <p className="text-[13px]">{cap ? `${cap.currency} ${(Number(cap.monthly_cap_minor) / 100).toFixed(2)} a month` : "Not set"}</p>
          )}
        </Card>

        <Card className="flex flex-col gap-4 p-5">
          <h2 className="text-[15px]">Connect</h2>
          <p className="text-[13px] text-fg-2">
            Sign in with Meta or Google to pick the ad accounts climbOS may manage. Without a connection you can still add an account by id below: you can build
            campaigns and get them approved, and launches are dry runs that show exactly what would be sent. Nothing spends until the owner approves a campaign.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-2 rounded-md border border-line p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-medium">Meta (Facebook and Instagram)</p>
                <Pill tone={meta ? "good" : "neutral"}>{meta ? "Ready" : "Not switched on"}</Pill>
              </div>
              <p className="text-xs text-fg-3">
                {meta
                  ? "Sign in with Facebook and choose the business, ad accounts and Pages to share with climbOS."
                  : "Needs a Meta app with Marketing API access (ads_management), set up by whoever runs this copy of climbOS."}
              </p>
              {canEdit && meta ? <ButtonLink href={`/api/connections/meta-ads/start?ws=${slug}`} variant="secondary" size="sm">Connect Meta</ButtonLink> : null}
            </div>
            <div className="flex flex-col gap-2 rounded-md border border-line p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-medium">Google Ads</p>
                <Pill tone={google ? "good" : "neutral"}>{google ? "Ready" : "Not switched on"}</Pill>
              </div>
              <p className="text-xs text-fg-3">
                {google
                  ? "Sign in with the Google account that can manage your Google Ads accounts, including through a manager account."
                  : "Needs a Google Ads developer token and the Google sign-in client, set up by whoever runs this copy of climbOS."}
              </p>
              {canEdit && google ? <ButtonLink href={`/api/connections/google-ads/start?ws=${slug}`} variant="secondary" size="sm">Connect Google Ads</ButtonLink> : null}
            </div>
          </div>
        </Card>

        {connections.map((c) => (
          <ConnectionCard key={c.id} slug={slug} conn={c} canEdit={canEdit} added={added} />
        ))}

        <Card className="flex flex-col gap-4 p-5">
          <h2 className="text-[15px]">Your ad accounts</h2>
          {accounts?.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13px]">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{a.name}</span>
                    <span className="text-fg-3"> · {PLATFORM_LABEL[a.platform as "meta" | "google"]} · {a.external_account_id} · {a.currency}</span>
                  </span>
                  <Pill tone={a.connection_id ? "good" : "neutral"}>{a.connection_id ? `Connected${connLabel.get(a.connection_id) ? ` as ${connLabel.get(a.connection_id)}` : ""}` : "Dry run"}</Pill>
                  {a.status !== "active" ? <Pill tone="warn">Switched off</Pill> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-fg-3">None yet.</p>
          )}
          {canEdit ? <AdAccountForm slug={slug} /> : null}
        </Card>
      </div>
    </>
  );
}

function ConnectionCard({ slug, conn, canEdit, added }: { slug: string; conn: ConnRow; canEdit: boolean; added: Map<string, string | null> }) {
  const isMeta = conn.provider === "meta_ads";
  const platform = isMeta ? "meta" : "google";
  const label = conn.account_label ?? (isMeta ? "Meta" : "Google Ads");
  let choices: ConnectedChoice[];
  let pages: { id: string; name: string }[] = [];
  let note: string | null | undefined;
  let expires: string | null | undefined;
  if (isMeta) {
    const s = conn.settings as MetaConnectionSettings;
    pages = s.pages ?? [];
    note = s.discoveryError;
    expires = s.tokenExpiresAt;
    choices = (s.adAccounts ?? []).map((a: MetaAdAccount) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      pixels: a.pixels,
      instagramAccounts: a.instagramAccounts,
      added: added.has(`meta:${a.id}`),
      blocked:
        added.get(`meta:${a.id}`) === conn.id
          ? "Added and connected."
          : a.status !== 1
            ? (META_STATUS[a.status] ?? "Meta says this account can't run ads right now.")
            : !isAdCurrency(a.currency)
              ? `climbOS can't run ads in ${a.currency} yet.`
              : undefined,
    }));
  } else {
    const s = conn.settings as GoogleConnectionSettings;
    note = s.discoveryError;
    choices = (s.customers ?? []).map((c: GoogleAdsCustomer) => ({
      id: c.id,
      name: c.testAccount ? `${c.name} (test account)` : c.name,
      currency: c.currency,
      via: c.loginCustomerId || undefined,
      added: added.has(`google:${c.id}`),
      blocked:
        added.get(`google:${c.id}`) === conn.id ? "Added and connected." : !isAdCurrency(c.currency) ? `climbOS can't run ads in ${c.currency || "this currency"} yet.` : undefined,
    }));
  }
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-[15px]">
            {isMeta ? "Meta" : "Google Ads"} · {label}
          </h2>
          <p className="text-xs text-fg-3">
            {conn.status === "connected" ? "Connected" : "Needs reconnecting"}
            {expires ? ` · sign-in lasts until ${new Date(expires).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}; connect again before then` : ""}
          </p>
        </div>
        {canEdit ? <ConnectionActions slug={slug} id={conn.id} label={label} /> : null}
      </div>
      {note ? <p className="text-[13px] text-fg-2">The platform didn&apos;t list any accounts: {note}</p> : null}
      {choices.length ? (
        <div className="flex flex-col divide-y divide-line">
          {choices.map((c) =>
            canEdit ? (
              <ConnectedAccountForm key={c.id} slug={slug} connectionId={conn.id} platform={platform} choice={c} pages={pages} />
            ) : (
              <p key={c.id} className="py-2 text-[13px]">
                {c.name} <span className="text-fg-3">· {c.id} · {c.currency}</span>
              </p>
            ),
          )}
        </div>
      ) : !note ? (
        <p className="text-[13px] text-fg-3">
          {isMeta ? "This sign-in can't manage any ad accounts. Connect again and share an ad account." : "This Google account can't reach any Google Ads accounts that can hold campaigns."}
        </p>
      ) : null}
    </Card>
  );
}
