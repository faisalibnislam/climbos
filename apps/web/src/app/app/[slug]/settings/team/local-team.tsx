"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button, Card, DropdownMenu, ErrorText, Field, MenuItem, MenuSeparator, buttonClass, inputClass, toast, useConfirm } from "@/components/ui";
import { Segmented } from "@/components/ui/segmented";
import { PendingProgress, ProgressBar } from "@/components/progress";
import { MoreGlyph } from "../../leads/toolbar";
import { Tag } from "../section";
import { ROLE_LABEL, type TeamRole } from "./roles";

// Settings › Team in the Mac app: the team comes from climbOS's sign-in
// service (Google sign-in, apps/auth) through the engine's /__climbos/team
// API, which uses this computer's session. The service decides who may do
// what; its messages are shown as they are. People join by being added here
// and signing in with Google. The Owner can hand the team to someone active on
// it (Make Owner…); they become an Admin.

type Person = { email: string; role: TeamRole; status: "invited" | "active"; name: string | null };
type TeamView = { me: { email: string; role: TeamRole }; canManage: boolean; people: Person[] };

const ROLE_TONE = { owner: "good", admin: "info", member: "neutral" } as const;

async function call(path: string, body?: object): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const r = await fetch(path, body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : { cache: "no-store" });
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: r.ok, status: r.status, data };
}

export function LocalTeam({ aside }: { aside: ReactNode }) {
  const [team, setTeam] = useState<TeamView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await call("/__climbos/team").catch(() => null);
    if (r?.ok) {
      setTeam(r.data as unknown as TeamView);
      setProblem(null);
    } else setProblem((r?.data.message as string | undefined) ?? "Couldn't load the team. Try again.");
  }, []);

  useEffect(() => {
    // First load right after mount, not synchronously in the effect.
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  /** Runs one change through the engine and reloads the list; the service's message becomes the toast. */
  const change = useCallback(
    async (what: string, path: string, body: object): Promise<boolean> => {
      setBusy(what);
      try {
        const r = await call(path, body).catch(() => ({ ok: false, status: 0, data: { message: "climbOS couldn't reach its engine. Try again." } }));
        const message = (r.data.message as string | undefined) ?? (r.ok ? "Done" : "That didn't work. Try again.");
        toast(message, { tone: r.ok ? "success" : "error" });
        if (r.ok) await load();
        return r.ok;
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  return (
    <div className="grid items-start gap-6 p-6 lg:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-3">
        {busy ? <PendingProgress pending stages={[busy]} expectedMs={3000} /> : null}
        <Card className="overflow-hidden">
          {team ? (
            <ul>
              {team.people.map((p) => (
                <PersonRow key={p.email} person={p} me={team.me.email} myRole={team.me.role} canManage={team.canManage && !busy} change={change} />
              ))}
            </ul>
          ) : problem ? (
            <div className="flex flex-col items-start gap-3 p-4">
              <p className="text-meta text-red">{problem}</p>
              <Button size="sm" variant="secondary" onClick={() => void load()}>
                Try again
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 p-4">
              <ProgressBar label="Loading the team" />
              <p className="text-meta text-fg-2">Loading the team from climbOS&apos;s sign-in service</p>
            </div>
          )}
        </Card>
        {team && problem ? <p className="text-meta text-red">{problem}</p> : null}
      </div>
      <div className="flex flex-col gap-4">
        {team?.canManage ? <InviteForm busy={busy !== null} change={change} /> : null}
        {aside}
        {team && !team.canManage ? <p className="text-meta text-fg-2">Ask an Owner or Admin to add people or change roles.</p> : null}
      </div>
    </div>
  );
}

function initials(p: Person): string {
  const from = p.name?.trim() || p.email;
  return from.slice(0, 1).toUpperCase();
}

function PersonRow({ person: p, me, myRole, canManage, change }: { person: Person; me: string; myRole: TeamRole; canManage: boolean; change: (what: string, path: string, body: object) => Promise<boolean> }) {
  const ask = useConfirm();
  const isMe = p.email === me;
  const name = p.name || p.email;
  const remove = async () => {
    const invited = p.status === "invited";
    const ok = await ask(
      invited
        ? { title: `Cancel ${p.email}'s invite?`, body: "They won't be able to sign in to climbOS.", confirmLabel: "Cancel invite", destructive: true }
        : {
            title: isMe ? "Leave the team?" : `Remove ${name} from the team?`,
            body: isMe ? "You'll be signed out on every computer." : "They're signed out on every computer and can't sign in again. Their work stays.",
            confirmLabel: isMe ? "Leave" : "Remove",
            destructive: true,
          },
    );
    if (ok) await change(invited ? `Cancelling ${p.email}'s invite` : `Removing ${p.email}`, "/__climbos/team/remove", { email: p.email });
  };
  const handOver = async () => {
    const ok = await ask({
      title: `Make ${name} the Owner?`,
      body: "They get everything, including handing ownership on. You become an Admin, and only the new Owner can undo this.",
      confirmLabel: "Hand over ownership",
      destructive: true,
    });
    if (ok) await change(`Handing ownership to ${p.email}`, "/__climbos/team/transfer", { email: p.email });
  };
  const canHandOver = myRole === "owner" && !isMe && p.status === "active";
  return (
    <li className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0 hover:bg-hover">
      <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-full text-xs ${p.status === "invited" ? "border border-dashed border-line-3 text-fg-2" : "bg-surface-2 text-fg"}`}>
        {initials(p)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-ui font-medium">
          {name}
          {isMe ? <span className="font-normal text-fg-2"> (you)</span> : null}
        </p>
        <p className="truncate text-xs text-fg-2">{p.status === "invited" ? `Joins as ${ROLE_LABEL[p.role]} when they sign in with Google` : p.email}</p>
      </div>
      <Tag tone={p.status === "invited" ? "warn" : "neutral"}>{p.status === "invited" ? "Invited" : "Active"}</Tag>
      <Tag tone={ROLE_TONE[p.role]}>{ROLE_LABEL[p.role]}</Tag>
      {canManage && p.role !== "owner" ? (
        <DropdownMenu align="end" trigger={<button type="button" aria-label={`Actions for ${name}`} className={buttonClass("ghost", "md", "w-8 px-0")}><MoreGlyph /></button>}>
          {p.role === "member" ? (
            <MenuItem onClick={() => void change(`Making ${p.email} an Admin`, "/__climbos/team/role", { email: p.email, role: "admin" })}>Make Admin</MenuItem>
          ) : (
            <MenuItem onClick={() => void change(`Making ${p.email} a Member`, "/__climbos/team/role", { email: p.email, role: "member" })}>Make Member</MenuItem>
          )}
          {canHandOver ? <MenuItem onClick={() => void handOver()}>Make Owner…</MenuItem> : null}
          <MenuSeparator />
          <MenuItem tone="danger" onClick={() => void remove()}>
            {p.status === "invited" ? "Cancel invite" : isMe ? "Leave the team" : "Remove from team"}
          </MenuItem>
        </DropdownMenu>
      ) : null}
    </li>
  );
}

/** Adds someone by their Google email (Owners and Admins). */
function InviteForm({ busy, change }: { busy: boolean; change: (what: string, path: string, body: object) => Promise<boolean> }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return setError("Enter their Google email address.");
    setError(null);
    if (await change(`Inviting ${clean}`, "/__climbos/team/invite", { email: clean, role })) setEmail("");
  };
  return (
    <Card className="flex h-fit flex-col gap-4 p-4">
      <div>
        <h2 className="text-section-title">Invite someone</h2>
        <p className="text-meta text-fg-2">They sign in to climbOS with this Google account.</p>
      </div>
      <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-3">
        <Field label="Google email">
          <input name="email" type="email" autoComplete="off" placeholder="sam@example.com" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">Role</span>
          <Segmented
            name="role"
            aria-label="Role"
            value={role}
            onValueChange={(v) => setRole(v as "member" | "admin")}
            options={[
              { value: "member", label: "Member" },
              { value: "admin", label: "Admin" },
            ]}
          />
          <span className="text-meta text-fg-2">{role === "admin" ? "Can approve, manage people and use Admin." : "Can do the work and ask for approval."}</span>
        </div>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" pending={busy}>
          Invite
        </Button>
      </form>
    </Card>
  );
}
