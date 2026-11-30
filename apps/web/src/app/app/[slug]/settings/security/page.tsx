import type { Metadata } from "next";
import { Suspense } from "react";
import { Card } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { DeleteAccount } from "../danger/danger-zone";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { SignOutEverywhere } from "./sign-out-everywhere";

export const metadata: Metadata = { title: "Sign-in & security" };

const PROVIDERS: Record<string, string> = { google: "Google", azure: "Microsoft", email: "Email link" };

export default function SecurityPage() {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) return null;
  const methods = [...new Set((user.identities ?? []).map((i) => PROVIDERS[i.provider] ?? i.provider))];
  const method = methods.length ? methods.join(", ") : PROVIDERS[String(user.app_metadata?.provider ?? "")] ?? "Google";

  return (
    <>
      <SettingsHeader title="Sign-in & security" subtitle="How you sign in, and your account." />
      <div className="flex max-w-2xl flex-col gap-4 p-6 pt-4">
        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-fg-3">Sign-in email</span>
            <span className="truncate text-[13px] font-medium">{user.email}</span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-fg-3">Signs in with</span>
            <span className="text-[13px] font-medium">{method}</span>
          </div>
          <p className="text-xs text-fg-3 sm:col-span-2">To use a different email, sign in with that Google account and ask an owner to invite it.</p>
        </Card>
        <Card className="p-5">
          <SignOutEverywhere />
        </Card>
        <Card className="p-5">
          <DeleteAccount />
        </Card>
      </div>
    </>
  );
}
