import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Card } from "@/components/ui";
import { settingsHref } from "@/lib/settings-routes";
import { workspaceBySlug } from "@/lib/workspaces";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { WorkspaceDangerZone } from "./danger-zone";

export const metadata: Metadata = { title: "Danger zone" };

export default function DangerPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <Content params={params} />
    </Suspense>
  );
}

async function Content({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  return (
    <>
      <SettingsHeader title="Danger zone" subtitle="Export this workspace, or delete it for good." />
      <div className="p-6 pt-4">
        {ws.role === "owner" ? (
          <WorkspaceDangerZone slug={slug} name={ws.name} />
        ) : (
          <Card className="max-w-2xl p-5">
            <p className="text-ui text-fg-2">Only an Owner or Admin can export or delete this workspace.</p>
            <p className="mt-1 text-xs text-fg-2">
              To delete your own account, go to{" "}
              <Link href={settingsHref(slug, "security")} className="text-sage underline">
                Sign-in &amp; security
              </Link>
              .
            </p>
          </Card>
        )}
      </div>
    </>
  );
}
