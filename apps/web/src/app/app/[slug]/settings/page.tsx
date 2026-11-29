import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, Eyebrow } from "@/components/ui";
import { aiStatus } from "@/lib/ai";
import { DEFAULT_DAILY_CAP, isOwnKeyProvider, OWN_KEY_PROVIDERS } from "@/lib/ai-features";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "../page-header";
import { DailyCapForm, OwnKeyForm } from "./ai-settings";
import { ProfileForm } from "./profile-form";

export const metadata: Metadata = { title: "Business profile" };

export default function Settings({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SettingsContent params={params} />
    </Suspense>
  );
}

async function SettingsContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data } = await supabase
    .from("business_profiles")
    .select("website_url, business_model, offerings, customers, locations, channels, goal")
    .eq("workspace_id", ws.id)
    .maybeSingle();
  const [ai, { data: aiSettings }, { data: ownKey }] = await Promise.all([
    aiStatus(supabase, ws.id),
    supabase.from("workspace_ai_settings").select("daily_credit_cap").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("connections").select("provider, settings").eq("workspace_id", ws.id).in("provider", Object.keys(OWN_KEY_PROVIDERS)).limit(1).maybeSingle(),
  ]);
  const isOwner = ws.role === "owner";
  const current = ownKey && isOwnKeyProvider(ownKey.provider) ? { provider: ownKey.provider, last4: (ownKey.settings as { last4?: string } | null)?.last4 ?? null } : null;

  return (
    <>
      <PageHeader title="Business profile" subtitle="The first thing climbOS reads. The more specific, the better the plan." />
      <div className="p-6">
        <ProfileForm
          slug={slug}
          readOnly={ws.role === "viewer"}
          initial={{
            website: data?.website_url ?? "",
            business_model: data?.business_model ?? "",
            offerings: data?.offerings ?? "",
            customers: data?.customers ?? "",
            locations: (data?.locations ?? []).join(", "),
            channels: (data?.channels ?? []).join(", "),
            goal: data?.goal ?? "",
          }}
        />
        <Card className="mt-6 flex max-w-2xl flex-col gap-5 p-4">
          <div className="flex flex-col gap-1">
            <h2 className="text-[13px] font-medium">AI</h2>
            <p className="text-xs text-fg-3">
              {ai.access.kind === "own"
                ? `AI runs on your own ${ai.access.label} key, so it uses no credits.`
                : ai.access.kind === "included"
                  ? "AI is included and paid with credits. Each button shows its cost before it runs."
                  : "AI is off: climbOS has no AI key set up yet. You can add your own key below."}{" "}
              Today: {ai.usedToday.toLocaleString("en-GB")} of {ai.cap.toLocaleString("en-GB")} credits&apos; worth used · {ai.balance.toLocaleString("en-GB")} credits left.
            </p>
          </div>
          {isOwner ? (
            <>
              <div className="flex flex-col gap-2">
                <Eyebrow>Your own AI key (advanced)</Eyebrow>
                <p className="text-xs text-fg-3">Optional. With your own Anthropic or OpenAI key, AI runs are billed by that provider instead of using credits.</p>
                <OwnKeyForm slug={slug} current={current} />
              </div>
              <div className="border-t border-line pt-4">
                <DailyCapForm slug={slug} cap={ai.cap} isDefault={aiSettings?.daily_credit_cap == null} defaultCap={DEFAULT_DAILY_CAP} />
              </div>
            </>
          ) : (
            <p className="text-xs text-fg-3">Only owners can add an AI key or change the daily limit.</p>
          )}
        </Card>
      </div>
    </>
  );
}
