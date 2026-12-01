import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui";
import { createClient, currentUser } from "@/lib/supabase/server";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { workspaceBySlug } from "@/lib/workspaces";
import { SettingsHeader, SettingsSkeleton, Tag } from "../section";
import { Avatar } from "@/components/avatar";
import { personName } from "@/lib/user-settings";
import { mustRows } from "@/lib/must";
import { AddPersonForm, TeamRowMenu } from "./team-ui";
import { LocalTeam } from "./local-team";
import { ROLE_LABEL, type TeamRole } from "./roles";

export const metadata: Metadata = { title: "Team" };

export default function Team({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <TeamContent params={params} />
    </Suspense>
  );
}

const ROLE_TONE = { owner: "good", admin: "info", member: "neutral" } as const;

/** What each role can do, in the owner's words (decision 2026-11-30). */
const ROLES: { role: TeamRole; can: string }[] = [
  // The Mac app can't hand ownership over yet (its sign-in service doesn't support it).
  { role: "owner", can: CLIMBOS_LOCAL ? "Everything. There is one Owner." : "Everything, including handing ownership to someone else. There is one Owner." },
  {
    role: "admin",
    can: "Everything else: approves what goes out or spends money, adds and removes people, creates workspaces, and uses Admin (directory, Macs, keys, settings). Can't change the Owner.",
  },
  {
    role: "member",
    can: "Works in every workspace: leads, outreach drafts, plans, content and experiments. Asks an Owner or Admin to approve anything that goes out or spends money.",
  },
];

type TeamRow = {
  user_id: string | null;
  email: string | null;
  full_name: string | null;
  avatar_path: string | null;
  avatar_url: string | null;
  role: TeamRole;
  suspended_at: string | null;
};

function RolesCard({ manages }: { manages: boolean | null }) {
  return (
    <Card className="flex h-fit flex-col gap-3 p-4">
      <h2 className="text-section-title">What each role can do</h2>
      <dl className="flex flex-col gap-3">
        {ROLES.map((r) => (
          <div key={r.role} className="flex flex-col gap-1">
            <dt>
              <Tag tone={ROLE_TONE[r.role]}>{ROLE_LABEL[r.role]}</Tag>
            </dt>
            <dd className="text-meta text-fg-2">{r.can}</dd>
          </div>
        ))}
      </dl>
      {manages === false ? <p className="text-meta text-fg-2">Ask an Owner or Admin to add people or change roles.</p> : null}
    </Card>
  );
}

async function TeamContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  if (CLIMBOS_LOCAL) {
    // The Mac app: the team is whoever climbOS's Google sign-in service lets in (local-team.tsx).
    return (
      <>
        <SettingsHeader title="Team" subtitle="People sign in with the Google account you invite. One role each." />
        <LocalTeam aside={<RolesCard manages={null} />} />
      </>
    );
  }
  const supabase = await createClient();
  const [team_, me] = await Promise.all([supabase.rpc("team_list"), currentUser()]);
  const rows = mustRows(team_, "the team") as TeamRow[];
  const myRole = ws.teamRole;
  const manages = myRole === "owner" || myRole === "admin";
  const order: Record<TeamRole, number> = { owner: 0, admin: 1, member: 2 };
  const people = rows.filter((r) => r.user_id).sort((a, b) => order[a.role] - order[b.role]);
  const waiting = rows.filter((r) => !r.user_id);

  return (
    <>
      <SettingsHeader title="Team" subtitle="Everyone on the team works in every workspace. One role each." />
      <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
        <Card className="overflow-hidden">
          <ul>
            {people.map((p) => {
              const person = { email: p.email ?? "", full_name: p.full_name, avatar_path: p.avatar_path, avatar_url: p.avatar_url };
              const name = personName(person);
              return (
                <li key={p.user_id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                  <Avatar person={person} size={28} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">
                      {name}
                      {p.user_id === me?.id ? <span className="font-normal text-fg-2"> (you)</span> : null}
                    </p>
                    <p className="truncate text-xs text-fg-2">{p.email}</p>
                  </div>
                  {p.suspended_at ? <Tag tone="bad">Suspended</Tag> : null}
                  <Tag tone={ROLE_TONE[p.role]}>{ROLE_LABEL[p.role]}</Tag>
                  {manages && me ? (
                    <TeamRowMenu row={{ userId: p.user_id, email: p.email ?? "", name, role: p.role }} me={me.id} myRole={myRole} />
                  ) : null}
                </li>
              );
            })}
            {waiting.map((i) => (
              <li key={i.email} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
                <span className="grid size-7 place-items-center rounded-full border border-dashed border-line-3 text-xs text-fg-2">@</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px]">{i.email}</p>
                  <p className="text-xs text-fg-2">Joins as {ROLE_LABEL[i.role]} when they first sign in</p>
                </div>
                <Tag tone="warn">Not signed in yet</Tag>
                {manages && me ? <TeamRowMenu row={{ userId: null, email: i.email ?? "", name: i.email ?? "", role: i.role }} me={me.id} myRole={myRole} /> : null}
              </li>
            ))}
          </ul>
        </Card>
        <div className="flex flex-col gap-4">
          {manages ? <AddPersonForm /> : null}
          <RolesCard manages={manages} />
        </div>
      </div>
    </>
  );
}
