import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card, Pill } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { SettingsHeader, SettingsSkeleton } from "../section";
import { Avatar } from "@/components/avatar";
import { personName } from "@/lib/user-settings";
import { InviteForm } from "./invite-form";

export const metadata: Metadata = { title: "Team" };

export default function Team({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <TeamContent params={params} />
    </Suspense>
  );
}

const roleTone = { owner: "good", editor: "info", viewer: "neutral" } as const;

async function TeamContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const { data: memberRows } = await supabase
    .from("workspace_members")
    .select("role, user_id")
    .eq("workspace_id", ws.id)
    .order("created_at");
  const ids = (memberRows ?? []).map((m) => m.user_id);
  type ProfileRow = { id: string; email: string; full_name: string | null; avatar_path?: string | null; avatar_url: string | null };
  let { data: profileRows }: { data: ProfileRow[] | null } = ids.length
    ? await supabase.from("profiles").select("id, email, full_name, avatar_path, avatar_url").in("id", ids)
    : { data: [] };
  // Before migration 20261130190000 there's no avatar_path.
  if (!profileRows && ids.length) ({ data: profileRows } = await supabase.from("profiles").select("id, email, full_name, avatar_url").in("id", ids));
  const byId = new Map((profileRows ?? []).map((p) => [p.id, p]));
  const members = (memberRows ?? []).map((m) => ({ ...m, profiles: byId.get(m.user_id) ?? null }));
  const { data: invites } =
    ws.role === "owner"
      ? await supabase
          .from("workspace_invites")
          .select("id, email, role, expires_at")
          .eq("workspace_id", ws.id)
          .is("accepted_at", null)
          .gt("expires_at", new Date().toISOString())
      : { data: [] };

  return (
    <>
      <SettingsHeader title="Team" subtitle="Owners manage people and billing. Editors approve work. Viewers look." />
      <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
        <Card className="overflow-hidden">
          <ul>
            {(members ?? []).map((m) => {
              const p = m.profiles as unknown as { email: string; full_name: string | null; avatar_path: string | null; avatar_url: string | null } | null;
              const role = m.role as keyof typeof roleTone;
              return (
                <li key={m.user_id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <Avatar person={p} size={28} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{personName(p)}</p>
                    <p className="truncate text-xs text-fg-3">{p?.email}</p>
                  </div>
                  <Pill tone={roleTone[role]}>{role[0].toUpperCase() + role.slice(1)}</Pill>
                </li>
              );
            })}
            {(invites ?? []).map((i) => (
              <li key={i.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                <span className="grid size-7 place-items-center rounded-full border border-dashed border-line-3 text-xs text-fg-3">@</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px]">{i.email}</p>
                  <p className="text-xs text-fg-3">Invited as {i.role}</p>
                </div>
                <Pill tone="warn">Invite sent</Pill>
              </li>
            ))}
          </ul>
        </Card>
        <div className="flex flex-col gap-4">
          {ws.role === "owner" ? <InviteForm slug={slug} /> : null}
        </div>
      </div>
    </>
  );
}
