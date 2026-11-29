import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, ErrorText, Pill } from "@/components/ui";
import { googleAdsConfigured, metaAdsConfigured } from "@/lib/ads-connect";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PLATFORM_LABEL } from "@/lib/ads";
import { PageHeader, PageSkeleton } from "../../page-header";
import { AdAccountForm, SpendCapForm } from "../forms";

export const metadata: Metadata = { title: "Ad accounts" };

const ERRORS: Record<string, string> = {
  "meta-not-configured": "Connecting Meta isn't switched on for this copy of climbOS: it needs a Meta app with advanced access (META_APP_ID and META_APP_SECRET).",
  "meta-pending": "Meta sign-in is waiting on Meta's app review. Add the account by id below for now; launches stay dry runs.",
  "google-not-configured": "Connecting Google Ads isn't switched on for this copy of climbOS: it needs a Google Ads developer token (GOOGLE_ADS_DEVELOPER_TOKEN).",
  "google-pending": "Google Ads sign-in is waiting on Google's developer token and scope review. Add the account by id below for now; launches stay dry runs.",
};

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ error?: string }> };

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
  const [{ data: accounts }, { data: cap }] = await Promise.all([
    supabase.from("ad_accounts").select("id, platform, name, external_account_id, currency, status, connection_id").eq("workspace_id", ws.id).order("created_at"),
    supabase.from("ad_spend_caps").select("monthly_cap_minor, currency").eq("workspace_id", ws.id).maybeSingle(),
  ]);
  const canEdit = ws.role !== "viewer";
  const meta = metaAdsConfigured();
  const google = googleAdsConfigured();

  return (
    <>
      <PageHeader title="Ad accounts and cap" subtitle="Your own Meta and Google ad accounts, and the most climbOS may spend on ads in a month." actions={<ButtonLink href={`/app/${slug}/ads`} variant="secondary">Back to ads</ButtonLink>} />
      <div className="flex flex-col gap-6 p-6">
        <ErrorText>{sp.error ? ERRORS[sp.error] ?? "Something went wrong." : null}</ErrorText>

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
            Creating and running ads through climbOS needs approval from each platform for climbOS itself, not just your account. Until it&apos;s granted, add your
            account by id below: you can build campaigns and get them approved, and launches are dry runs that show exactly what would be sent.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-2 rounded-md border border-line p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-medium">Meta (Facebook and Instagram)</p>
                <Pill tone={meta ? "info" : "neutral"}>{meta ? "Waiting on Meta review" : "Not switched on"}</Pill>
              </div>
              <p className="text-xs text-fg-3">Needs a verified Meta business and Marketing API advanced access for ads_management and ads_read, through Meta app review.</p>
              {canEdit ? <ButtonLink href={`/api/connections/meta-ads/start?ws=${slug}`} variant="secondary" size="sm">Connect Meta</ButtonLink> : null}
            </div>
            <div className="flex flex-col gap-2 rounded-md border border-line p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-medium">Google Ads</p>
                <Pill tone={google ? "info" : "neutral"}>{google ? "Waiting on Google review" : "Not switched on"}</Pill>
              </div>
              <p className="text-xs text-fg-3">Needs a Google Ads developer token with Basic or Standard access and Google&apos;s review of the AdWords sign-in scope.</p>
              {canEdit ? <ButtonLink href={`/api/connections/google-ads/start?ws=${slug}`} variant="secondary" size="sm">Connect Google Ads</ButtonLink> : null}
            </div>
          </div>
        </Card>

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
                  <Pill tone={a.connection_id ? "good" : "neutral"}>{a.connection_id ? "Connected" : "Dry run"}</Pill>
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
